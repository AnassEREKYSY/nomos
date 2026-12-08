import { Injectable } from "@nestjs/common";
import { type ReminderSettings, type ReminderTone } from "@nomos/shared";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { type Transaction } from "../../database/client.js";
import {
  auditLog,
  clients,
  companies,
  countries,
  invoices,
  memberships,
  reminderSettings,
  reminders,
  users,
} from "../../database/schema/index.js";

export type ReminderRow = typeof reminders.$inferSelect;

export interface Candidate {
  companyId: string;
  invoiceId: string;
  daysLate: number;
}

@Injectable()
export class RemindersRepository {
  async settings(tx: Transaction, companyId: string) {
    const [row] = await tx.select().from(reminderSettings).where(eq(reminderSettings.companyId, companyId));
    return row;
  }

  async saveSettings(tx: Transaction, companyId: string, settings: ReminderSettings): Promise<void> {
    await tx
      .insert(reminderSettings)
      .values({ companyId, enabled: settings.enabled, steps: settings.steps })
      .onConflictDoUpdate({
        target: reminderSettings.companyId,
        set: { enabled: settings.enabled, steps: settings.steps, updatedAt: new Date() },
      });
  }

  history(tx: Transaction, companyId: string, invoiceId: string): Promise<ReminderRow[]> {
    return tx
      .select()
      .from(reminders)
      .where(and(eq(reminders.companyId, companyId), eq(reminders.invoiceId, invoiceId)))
      .orderBy(desc(reminders.createdAt));
  }

  /** Invoices across companies that are due a reminder, with how late each one is. Ids only (see migration 0009). */
  async candidates(tx: Transaction, now: Date): Promise<Candidate[]> {
    const rows = await tx.execute<{ company_id: string; invoice_id: string; days_late: number }>(
      sql`SELECT company_id, invoice_id, days_late FROM reminder_candidates(${now.toISOString()}::timestamptz)`,
    );
    return rows.rows.map((r) => ({
      companyId: r.company_id,
      invoiceId: r.invoice_id,
      daysLate: Number(r.days_late),
    }));
  }

  async failStale(tx: Transaction, before: Date): Promise<number> {
    const rows = await tx.execute<{ n: number }>(
      sql`SELECT fail_stale_reminders(${before.toISOString()}::timestamptz) AS n`,
    );
    return Number(rows.rows[0]?.n ?? 0);
  }

  /** Locks the invoice, so a payment being recorded at the same moment either lands first or waits. */
  /**
   * Serialises reminder sends within one company until the transaction ends, so the daily allowance is counted
   * one send at a time: parallel requests would otherwise each count only the claims already committed. Always
   * taken before the invoice lock, in that order everywhere.
   */
  async lockCompanySends(tx: Transaction, companyId: string): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`reminders:${companyId}`}, 0))`);
  }

  async lockInvoice(tx: Transaction, companyId: string, invoiceId: string): Promise<void> {
    await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)))
      .for("update");
  }

  async contacts(tx: Transaction, companyId: string, clientId: string) {
    const [client] = await tx
      .select({ email: clients.email })
      .from(clients)
      .where(and(eq(clients.companyId, companyId), eq(clients.id, clientId)));
    const [company] = await tx
      .select({ email: companies.email, timeZone: countries.timeZone, createdAt: companies.createdAt })
      .from(companies)
      .innerJoin(countries, eq(countries.code, companies.countryCode))
      .where(eq(companies.id, companyId));
    // The owner's own address, once confirmed: the only reply-to Nomos will put on a reminder.
    const [owner] = await tx
      .select({ email: users.email, verifiedAt: users.emailVerifiedAt })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.companyId, companyId), eq(memberships.role, "owner")))
      .limit(1);
    return {
      clientEmail: client?.email?.trim() || null,
      companyEmail: company?.email?.trim() || null,
      ownerVerifiedEmail: owner?.verifiedAt ? owner.email : null,
      timeZone: company?.timeZone ?? "UTC",
      companyCreatedAt: company?.createdAt ?? new Date(),
    };
  }

  /** Emails handed to the provider (or being handed) by this company since `since`, every invoice together. */
  async emailsSince(tx: Transaction, companyId: string, since: Date): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(reminders)
      .where(
        and(
          eq(reminders.companyId, companyId),
          inArray(reminders.status, ["sending", "sent"]),
          gte(reminders.createdAt, since),
        ),
      );
    return row?.count ?? 0;
  }

  /**
   * Claims one step of one invoice: inserts the reminder, or returns undefined if that step was already claimed
   * (by an earlier run, another worker, a retry). A manual reminder (step null) is never deduplicated here.
   */
  async claim(
    tx: Transaction,
    values: {
      companyId: string;
      invoiceId: string;
      step: number | null;
      tone: ReminderTone;
      status: ReminderRow["status"];
      toEmail: string | null;
      subject: string;
      body: string;
      error?: string | null;
      createdBy: string | null;
    },
  ): Promise<string | undefined> {
    const [row] = await tx
      .insert(reminders)
      .values({ ...values, error: values.error ?? null })
      .onConflictDoNothing({
        target: [reminders.invoiceId, reminders.step],
        where: sql`${reminders.step} IS NOT NULL`,
      })
      .returning({ id: reminders.id });
    return row?.id;
  }

  async finish(
    tx: Transaction,
    companyId: string,
    id: string,
    outcome: { status: "sent" | "failed"; error?: string },
  ) {
    const [row] = await tx
      .update(reminders)
      .set({
        status: outcome.status,
        error: outcome.error ?? null,
        sentAt: outcome.status === "sent" ? new Date() : null,
      })
      .where(and(eq(reminders.companyId, companyId), eq(reminders.id, id)))
      .returning();
    return row as ReminderRow;
  }

  async find(tx: Transaction, companyId: string, id: string): Promise<ReminderRow | undefined> {
    const [row] = await tx
      .select()
      .from(reminders)
      .where(and(eq(reminders.companyId, companyId), eq(reminders.id, id)));
    return row;
  }

  async audit(
    tx: Transaction,
    entry: { companyId: string; userId: string | null; action: string; entityId: string; metadata: object },
  ): Promise<void> {
    await tx
      .insert(auditLog)
      .values({ ...entry, entity: "invoice", metadata: entry.metadata as Record<string, unknown> });
  }
}
