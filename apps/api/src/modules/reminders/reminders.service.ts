import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from "@nestjs/common";
import { safeErrorText } from "../../common/safe-error.js";
import {
  DEFAULT_REMINDER_STEPS,
  type Invoice,
  type Reminder,
  type ReminderSettings,
  type ReminderTone,
  todayIn,
} from "@nomos/shared";
import { type DatabaseHandle, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { type Scope } from "../catalog/scope.js";
import { InvoicesService } from "../documents/invoices.service.js";
import { renderDocumentPdf } from "../documents/pdf/document-pdf.js";
import { MAILER, Mailer } from "../../common/mail/mailer.js";
import { reminderEmail } from "./reminder-email.js";
import { type Candidate, type ReminderRow, RemindersRepository } from "./reminders.repository.js";

/** A reminder claimed this long ago and never confirmed was interrupted: it is marked failed, never resent. */
const STALE_AFTER_MS = 60 * 60 * 1000;
/** A hand-sent reminder at most this often per invoice, so a double click or an impatient user can't spam a client. */
const MANUAL_GAP_MS = 24 * 60 * 60 * 1000;

/**
 * Emails a company may send in any 24 hours, all invoices together. Reminders go out under Nomos's sender with a
 * PDF the user wrote, to addresses the user typed: without a cap, one new account could use Nomos to mass-mail
 * strangers and burn the sender's reputation for everyone. A real business chasing its late invoices stays far
 * below; a company younger than a week gets a smaller allowance.
 */
export const DAILY_EMAILS = 30;
export const NEW_COMPANY_DAILY_EMAILS = 5;
const NEW_COMPANY_MS = 7 * 24 * 60 * 60 * 1000;

const OPEN = new Set(["issued", "partially_paid"]);

export interface ScanResult {
  candidates: number;
  sent: number;
  notSent: number;
  failed: number;
  skipped: number;
  stale: number;
}

/**
 * Chases unpaid invoices. The rules that matter:
 * - Off until the company turns it on.
 * - One step of one invoice is claimed once (unique index): never sent twice, whatever runs at the same time.
 * - Checked again right before sending, with the invoice locked: a paid invoice is never chased.
 * - Only the latest step that is due goes out: a company turning reminders on late doesn't fire three at once.
 * - Never reported as sent unless the email provider accepted it.
 */
@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);

  constructor(
    @Inject(DATABASE) private readonly db: DatabaseHandle,
    private readonly repo: RemindersRepository,
    private readonly invoices: InvoicesService,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  async settings(scope: Scope): Promise<ReminderSettings & { emailReady: boolean }> {
    const row = await withTenant(this.db.db, scope, (tx) => this.repo.settings(tx, scope.companyId));
    return {
      enabled: row?.enabled ?? false,
      steps: row?.steps ?? DEFAULT_REMINDER_STEPS,
      emailReady: this.mailer.ready,
    };
  }

  async saveSettings(
    scope: Scope,
    input: ReminderSettings,
  ): Promise<ReminderSettings & { emailReady: boolean }> {
    await withTenant(this.db.db, scope, async (tx) => {
      await this.repo.saveSettings(tx, scope.companyId, input);
      await this.repo.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: "reminders.settings",
        entityId: scope.companyId,
        metadata: input,
      });
    });
    return this.settings(scope);
  }

  async history(scope: Scope, invoiceId: string): Promise<Reminder[]> {
    await this.invoices.get(scope, invoiceId); // 404 for another company's invoice
    const rows = await withTenant(this.db.db, scope, (tx) =>
      this.repo.history(tx, scope.companyId, invoiceId),
    );
    return rows.map(toReminder);
  }

  /**
   * Sends a reminder now, by hand: friendly the first time, firm after that. At most once a day per invoice; that
   * rule is checked with the invoice locked, so a double click can't send two.
   */
  async sendNow(scope: Scope, invoiceId: string): Promise<Reminder> {
    const invoice = await this.invoices.get(scope, invoiceId); // 404 for another company's invoice
    if (invoice.kind === "credit_note" || !OPEN.has(invoice.status) || invoice.amountDueMinor === 0) {
      throw new ConflictException("Only an issued invoice with something left to pay can be chased");
    }
    const row = await this.deliver(scope, invoiceId, null, null, null, { manual: true });
    if (!row) throw new ConflictException("This invoice can't be chased any more");
    return toReminder(row);
  }

  /**
   * One pass of the worker: marks interrupted sends as failed, then sends what is due. Safe to run any number of
   * times, at the same time, on several machines.
   */
  async scan(now: Date): Promise<ScanResult> {
    const result: ScanResult = { candidates: 0, sent: 0, notSent: 0, failed: 0, skipped: 0, stale: 0 };
    const system = { companyId: null, userId: null };
    result.stale = await withTenant(this.db.db, system, (tx) =>
      this.repo.failStale(tx, new Date(now.getTime() - STALE_AFTER_MS)),
    );
    const candidates = await withTenant(this.db.db, system, (tx) => this.repo.candidates(tx, now));
    result.candidates = candidates.length;
    for (const candidate of candidates) {
      try {
        const row = await this.chase(candidate);
        if (!row) result.skipped += 1;
        else if (row.status === "sent") result.sent += 1;
        else if (row.status === "not_sent") result.notSent += 1;
        else result.failed += 1;
      } catch (error) {
        // One company's problem never stops the others.
        result.failed += 1;
        this.logger.error(`Reminder for invoice ${candidate.invoiceId} failed: ${safeErrorText(error)}`);
      }
    }
    return result;
  }

  /** Picks the step that is due for one invoice, if any, and sends it. */
  private async chase({ companyId, invoiceId, daysLate }: Candidate): Promise<ReminderRow | null> {
    const scope = { companyId, userId: "" };
    const { steps, enabled } = await this.settings(scope);
    if (!enabled) return null;
    const due = steps.map((s, i) => ({ ...s, i })).filter((s) => s.afterDays <= daysLate);
    const step = due.at(-1);
    if (!step) return null;
    const past = await withTenant(this.db.db, scope, (tx) => this.repo.history(tx, companyId, invoiceId));
    // This step or a later one already went out (or was tried): nothing more to send now.
    if (past.some((r) => r.step !== null && r.step >= step.i)) return null;
    return this.deliver(scope, invoiceId, step.i, step.tone, daysLate, { manual: false });
  }

  /**
   * Claims, sends, and records the outcome. The claim is committed before the email goes out, so a crash can
   * leave a reminder unconfirmed (then marked failed) but can never send it twice.
   */
  private async deliver(
    scope: Scope,
    invoiceId: string,
    step: number | null,
    scheduledTone: ReminderTone | null,
    scheduledDaysLate: number | null,
    { manual }: { manual: boolean },
  ): Promise<ReminderRow | null> {
    let invoice!: Invoice;
    let toEmail: string | null = null;
    let replyTo: string | null = null;
    let tone: ReminderTone = scheduledTone ?? "friendly";
    const claimed = await withTenant(this.db.db, scope, async (tx) => {
      // Company, then invoice, then read in the same transaction: the daily allowance is counted one send at a
      // time, and a payment either lands first or waits.
      await this.repo.lockCompanySends(tx, scope.companyId);
      await this.repo.lockInvoice(tx, scope.companyId, invoiceId);
      invoice = await this.invoices.read(tx, scope, invoiceId);
      if (invoice.kind === "credit_note" || !OPEN.has(invoice.status) || invoice.amountDueMinor === 0) {
        return null;
      }
      const contacts = await this.repo.contacts(tx, scope.companyId, invoice.clientId);
      toEmail = contacts.clientEmail;
      // Replies go to an address someone proved they own, never to one typed into a form.
      replyTo = contacts.ownerVerifiedEmail;
      if (!toEmail) {
        if (manual) throw new UnprocessableEntityException("Add an email address to this client first");
        return null; // Checked again next hour: the user may add the address.
      }
      const past = await this.repo.history(tx, scope.companyId, invoiceId);
      const sentBefore = past.filter((r) => r.status === "sent").length;
      if (manual) {
        // Under the lock: a second click waits for the first claim, then sees it.
        const recent = past.find((r) => r.status === "sent" || r.status === "sending");
        if (recent && Date.now() - recent.createdAt.getTime() < MANUAL_GAP_MS) {
          throw new ConflictException("A reminder already went out for this invoice in the last 24 hours");
        }
        tone = sentBefore > 0 ? "firm" : "friendly";
      }
      const ready = this.mailer.ready;
      if (ready && !contacts.ownerVerifiedEmail) {
        // Nomos emails clients for a company only once its owner has confirmed their own address.
        if (manual) {
          throw new ForbiddenException(
            "Confirm your email address first: Nomos sends reminders only for confirmed accounts",
          );
        }
        return null; // Tried again at the next scan.
      }
      if (ready) {
        const allowance =
          Date.now() - contacts.companyCreatedAt.getTime() < NEW_COMPANY_MS
            ? NEW_COMPANY_DAILY_EMAILS
            : DAILY_EMAILS;
        const used = await this.repo.emailsSince(tx, scope.companyId, new Date(Date.now() - MANUAL_GAP_MS));
        if (used >= allowance) {
          if (manual) {
            throw new HttpException(
              `This company has sent its ${allowance} reminder emails for the last 24 hours. Try again later.`,
              HttpStatus.TOO_MANY_REQUESTS,
            );
          }
          return null; // The hourly scan tries again once the window has moved.
        }
      }
      const today = todayIn(contacts.timeZone);
      const daysLate =
        scheduledDaysLate ?? (invoice.dueDate ? Math.max(0, daysBetweenDays(invoice.dueDate, today)) : 0);
      const email = reminderEmail(invoice, tone, daysLate, sentBefore);
      const id = await this.repo.claim(tx, {
        companyId: scope.companyId,
        invoiceId,
        step,
        tone,
        status: ready ? "sending" : "not_sent",
        toEmail,
        subject: email.subject,
        body: email.text,
        error: ready ? null : "Email sending isn't set up yet",
        createdBy: scope.userId || null,
      });
      if (!id) return null; // Claimed by someone else: they send it.
      return { id, email, ready };
    });
    if (!claimed) return null;
    if (!claimed.ready) {
      return withTenant(
        this.db.db,
        scope,
        async (tx) => (await this.repo.find(tx, scope.companyId, claimed.id)) ?? null,
      );
    }

    let outcome: { status: "sent" | "failed"; error?: string };
    try {
      const pdf = await renderDocumentPdf({ ...invoice, type: "invoice" });
      await this.mailer.send({
        to: toEmail as unknown as string,
        fromName: `${invoice.company?.name ?? "Nomos"} via Nomos`,
        replyTo,
        subject: claimed.email.subject,
        text: claimed.email.text,
        html: claimed.email.html,
        attachments: [
          {
            filename: `${(invoice.number ?? "facture").replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`,
            content: pdf,
            contentType: "application/pdf",
          },
        ],
      });
      outcome = { status: "sent" };
    } catch (error) {
      outcome = { status: "failed", error: providerMessage(error) };
    }
    return withTenant(this.db.db, scope, async (tx) => {
      const row = await this.repo.finish(tx, scope.companyId, claimed.id, outcome);
      await this.repo.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId || null,
        action: outcome.status === "sent" ? "reminder.sent" : "reminder.failed",
        entityId: invoiceId,
        metadata: {
          reminderId: claimed.id,
          step,
          tone,
          manual,
          ...(outcome.error ? { error: outcome.error } : {}),
        },
      });
      return row;
    });
  }
}

function toReminder(row: ReminderRow): Reminder {
  return {
    id: row.id,
    step: row.step,
    tone: row.tone,
    status: row.status,
    toEmail: row.toEmail,
    subject: row.subject,
    error: row.error,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Whole days from one calendar day to another, both "YYYY-MM-DD". */
function daysBetweenDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The provider's reason, short, without anything that could hold a credential. */
function providerMessage(error: unknown): string {
  return safeErrorText(error);
}
