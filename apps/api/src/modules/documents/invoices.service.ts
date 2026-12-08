import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  type CreditNoteInput,
  type DepositDeduction,
  type DocumentParty,
  type DocumentSummary,
  type Invoice,
  type InvoiceDraftInput,
  type Payment,
  type PaymentData,
  type InvoiceListQuery,
  type DocumentTotals,
  type LineInput,
  type Page,
  type ResolvedRules,
  addDays,
  computeTotals,
  deductDeposits,
  formatDocumentNumber,
  operationCategoryMention,
  sequencePeriodKey,
  todayIn,
} from "@nomos/shared";
import { sql } from "drizzle-orm";
import { type DatabaseHandle, type Transaction, withTenant } from "../../database/client.js";
import { invoices } from "../../database/schema/index.js";
import { DATABASE } from "../../database/database.module.js";
import { nextSequenceValue } from "../../database/sequences.js";
import { type Scope } from "../catalog/scope.js";
import { decodeDocCursor, encodeDocCursor } from "./document-cursor.js";
import {
  DocumentContext,
  assertIssuable,
  clientParty,
  companyParty,
  defaultOperationCategory,
  mentionsFor,
} from "./document-context.js";
import { type InvoiceRow, InvoicesRepository, type PaymentRow } from "./invoices.repository.js";
import { assertUnchanged } from "./if-match.js";
import { type RateAmounts, addByRate, creditTotals, priceLines, toInput, toLine } from "./lines.js";
import { amountDue, settledStatus } from "./settle.js";

const OPEN = new Set(["issued", "partially_paid"]);

function unprocessable(field: string, message: string): never {
  throw new UnprocessableEntityException({ message, issues: [{ field, message }] });
}

/** Payment terms are checked when a draft is saved, and again at issue, against the rules' maximum. */
function assertTerm(rules: ResolvedRules, days: number | null | undefined): void {
  const max = rules.payment.maxTermDays;
  if (days !== null && days !== undefined && max !== null && days > max) {
    unprocessable("paymentTermDays", `Payment terms can't exceed ${max} days`);
  }
}

@Injectable()
export class InvoicesService {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly invoices: InvoicesRepository,
    private readonly context: DocumentContext,
  ) {}

  private tx<T>(scope: Scope, run: (tx: Transaction) => Promise<T>): Promise<T> {
    return withTenant(this.database.db, scope, run);
  }

  list(scope: Scope, query: InvoiceListQuery): Promise<Page<DocumentSummary>> {
    return this.tx(scope, async (tx) => {
      const company = await this.context.company(tx, scope.companyId);
      const today = todayIn(company.timeZone);
      const rows = await this.invoices.list(tx, scope.companyId, query, decodeDocCursor(query.cursor));
      const more = rows.length > query.limit;
      const kept = more ? rows.slice(0, query.limit) : rows;
      const last = kept[kept.length - 1];
      return {
        items: kept.map(({ invoice, clientName }) => ({
          id: invoice.id,
          kind: invoice.kind,
          number: invoice.number,
          status: invoice.status,
          overdue: isOverdue(invoice, today),
          clientName,
          issueDate: invoice.issueDate,
          dueDate: invoice.dueDate,
          totalMinor: invoice.totalMinor,
          currency: invoice.currency,
          createdAt: invoice.createdAt.toISOString(),
        })),
        nextCursor:
          more && last ? encodeDocCursor({ createdAtKey: last.createdAtKey, id: last.invoice.id }) : null,
      };
    });
  }

  get(scope: Scope, id: string): Promise<Invoice> {
    return this.tx(scope, (tx) => this.load(tx, scope, id));
  }

  createDraft(scope: Scope, input: InvoiceDraftInput): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const { company, rules } = await this.context.forIssue(tx, scope.companyId);
      assertTerm(rules, input.paymentTermDays);
      await this.context.client(tx, scope.companyId, input.clientId);
      const { rows, totals } = priceLines(input.lines, rules.vat.charged, { keepRates: true });
      const invoice = await this.invoices.insert(tx, {
        companyId: scope.companyId,
        clientId: input.clientId,
        currency: company.currency,
        paymentTermDays: input.paymentTermDays ?? null,
        serviceDate: input.serviceDate ?? null,
        operationCategory: input.operationCategory ?? defaultOperationCategory(company),
        deliveryAddress: input.deliveryAddress ?? null,
        notes: input.notes ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        vatByRate: totals.vatByRate,
        createdBy: scope.userId,
      });
      await this.invoices.replaceLines(tx, scope.companyId, invoice.id, rows);
      return this.load(tx, scope, invoice.id);
    });
  }

  /**
   * Replaces a draft. A credit note keeps the client and the VAT regime of the invoice it corrects, has no payment
   * term, and its amounts are checked against what is left to credit.
   */
  updateDraft(scope: Scope, id: string, input: InvoiceDraftInput, ifMatch?: string): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const current = await this.invoices.find(tx, scope.companyId, id, true);
      assertDraft(current);
      assertUnchanged(ifMatch, current.version);
      const isCredit = current.kind === "credit_note";
      if (isCredit && input.clientId !== current.clientId) {
        unprocessable("clientId", "A credit note stays with the client of the invoice it corrects");
      }
      if (current.kind === "deposit") {
        // A deposit is a share of its quote: its client and amounts come from there, only its details can change.
        if (input.clientId !== current.clientId)
          unprocessable("clientId", "A deposit stays with the client of its quote");
        const now = (await this.invoices.lines(tx, scope.companyId, id)).map(toInput);
        if (!sameLines(now, input.lines)) {
          unprocessable(
            "lines",
            "A deposit's amount comes from its quote: delete this draft and ask for another deposit",
          );
        }
      }
      const { rules } = await this.context.forIssue(tx, scope.companyId);
      if (!isCredit) assertTerm(rules, input.paymentTermDays);
      if (input.clientId !== current.clientId) await this.context.client(tx, scope.companyId, input.clientId);
      let vatCharged = rules.vat.charged;
      let remaining: RateAmounts | null = null;
      if (isCredit) {
        const original = await this.original(tx, scope, current);
        vatCharged = original.vatCharged as boolean;
        remaining = await this.remainingToCredit(tx, scope, original);
      }
      const priced = priceLines(input.lines, vatCharged, { keepRates: !isCredit });
      const totals = remaining ? creditable(priced.totals, remaining) : priced.totals;
      await this.invoices.update(tx, scope.companyId, id, {
        clientId: input.clientId,
        paymentTermDays: isCredit ? null : (input.paymentTermDays ?? null),
        serviceDate: isCredit ? null : (input.serviceDate ?? null),
        operationCategory: isCredit ? current.operationCategory : (input.operationCategory ?? null),
        deliveryAddress: isCredit ? current.deliveryAddress : (input.deliveryAddress ?? null),
        version: sql`${invoices.version} + 1`,
        notes: input.notes ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        vatByRate: totals.vatByRate,
      });
      const { rows } = priced;
      await this.invoices.replaceLines(tx, scope.companyId, id, rows);
      return this.load(tx, scope, id);
    });
  }

  deleteDraft(scope: Scope, id: string): Promise<void> {
    return this.tx(scope, async (tx) => {
      assertDraft(await this.invoices.find(tx, scope.companyId, id, true));
      await this.invoices.remove(tx, scope.companyId, id);
    });
  }

  /**
   * Issues a draft. Every check that can refuse runs first; only then is the next number of the gapless sequence
   * taken, and nothing after it refuses on purpose. It all happens in one transaction with the draft locked, so a
   * crash gives the number back and a double click issues once. The lines are repriced with the regime of the day,
   * and the regime, parties and mentions are frozen as printed.
   */
  issue(scope: Scope, id: string, now: Date = new Date()): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const draft = await this.invoices.find(tx, scope.companyId, id, true);
      assertDraft(draft);
      // A deposit and the final invoice of the same quote are issued one after the other, never at the same moment:
      // the final invoice sees every deposit issued before it, and no deposit slips in after it.
      if (draft.quoteId) await this.invoices.lockQuote(tx, scope.companyId, draft.quoteId);
      const lines = (await this.invoices.lines(tx, scope.companyId, id)).map(toInput);
      if (lines.length === 0) unprocessable("lines", "Add at least one line before issuing");
      const { company, today, rules, ruleSetIds } = await this.context.forIssue(tx, scope.companyId, now);
      const isCredit = draft.kind === "credit_note";
      const client = await this.context.client(tx, scope.companyId, draft.clientId, !isCredit);
      // A credit note prints its invoice's client snapshot, complete when it was issued: only the company is checked.
      assertIssuable(rules, company, client, { checkClient: !isCredit });

      let vatCharged = rules.vat.charged;
      let original: InvoiceRow | null = null;
      let remaining: RateAmounts | null = null;
      if (isCredit) {
        original = await this.original(tx, scope, draft);
        if (original.clientId !== draft.clientId || original.currency !== draft.currency) {
          unprocessable("clientId", "A credit note must have the client and currency of its invoice");
        }
        vatCharged = original.vatCharged as boolean;
        remaining = await this.remainingToCredit(tx, scope, original);
      } else {
        assertTerm(rules, draft.paymentTermDays);
        if (draft.kind === "deposit" && draft.quoteId) {
          const final = await this.invoices.finalOf(tx, scope.companyId, draft.quoteId);
          if (final && final.status !== "draft") {
            throw new ConflictException(
              "The final invoice of this quote is issued: a deposit after it would bill twice",
            );
          }
        }
        if (rules.documents.operationCategories && !draft.operationCategory) {
          unprocessable("operationCategory", "Say whether this invoice bills services, goods or both");
        }
      }
      const category = isCredit ? (original?.operationCategory ?? null) : draft.operationCategory;
      const categoryMention = operationCategoryMention(rules.documents.operationCategories, category);
      const term = isCredit ? 0 : (draft.paymentTermDays ?? rules.payment.defaultTermDays);
      const priced = priceLines(lines, vatCharged);
      // A final invoice made from a quote deducts the quote's deposit invoices, rate by rate.
      const deductions =
        draft.kind === "standard" && draft.quoteId ? await this.deductionsFor(tx, scope, draft.quoteId) : [];
      const gross = remaining
        ? creditable(priced.totals, remaining)
        : draft.kind === "deposit" && draft.quoteId
          ? await this.depositTotals(tx, scope, draft, priced.totals)
          : priced.totals;
      const net = deductDeposits(gross, deductions);
      if (!net)
        unprocessable(
          "lines",
          "The deposits already invoiced are more than this invoice at one of its rates",
        );
      const totals = { ...gross, ...net };
      const { rows } = priced;
      const kind = isCredit ? "credit_note" : "invoice";
      const pattern = isCredit ? rules.numbering.creditNotePattern : rules.numbering.invoicePattern;
      const issueDate = new Date(`${today}T00:00:00Z`);

      // From here on, nothing refuses: the number is taken.
      const sequence = await nextSequenceValue(
        tx,
        kind,
        sequencePeriodKey(rules.numbering.resetEvery, issueDate),
      );
      const number = formatDocumentNumber(pattern, sequence, issueDate);
      await this.invoices.replaceLines(tx, scope.companyId, id, rows);
      await this.invoices.update(tx, scope.companyId, id, {
        status: "issued",
        number,
        issueDate: today,
        dueDate: isCredit ? null : addDays(today, term),
        issuedAt: now,
        vatCharged,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        vatByRate: totals.vatByRate,
        ruleSetIds,
        companySnapshot: { ...companyParty(company) },
        // A credit note names the client exactly as its invoice did.
        clientSnapshot: original?.clientSnapshot ?? { ...clientParty(client) },
        operationCategory: category,
        depositDeductions: deductions,
        deliveryAddress: isCredit ? (original?.deliveryAddress ?? null) : draft.deliveryAddress,
        mentions: [...(categoryMention ? [categoryMention] : []), ...mentionsFor(rules, kind, client)],
      });
      await this.invoices.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: isCredit ? "credit_note.issued" : "invoice.issued",
        entityId: id,
        metadata: { number, totalMinor: totals.totalMinor },
      });

      if (original) {
        // The credit note changes what is owed: the invoice may now be paid, or cancelled (see settledStatus).
        const credited = await this.invoices.creditedTotal(tx, scope.companyId, original.id);
        const status = settledStatus(
          original.status,
          original.totalMinor,
          credited,
          original.amountPaidMinor,
        );
        if (status !== original.status)
          await this.invoices.update(tx, scope.companyId, original.id, { status });
      }
      return this.load(tx, scope, id);
    });
  }

  /**
   * Records a payment received. Never more than what is still owed, never in the future (in the company's time
   * zone), never before the invoice was issued. The invoice is locked, so two payments at once can't overpay it.
   */
  recordPayment(scope: Scope, invoiceId: string, payment: PaymentData): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const invoice = await this.invoices.find(tx, scope.companyId, invoiceId, true);
      if (invoice.kind === "credit_note")
        unprocessable("invoiceId", "A credit note isn't paid: it reduces what is owed");
      if (invoice.status === "draft")
        throw new ConflictException("Issue the invoice before recording a payment");
      if (invoice.status === "cancelled")
        throw new ConflictException("This invoice is cancelled by a credit note");
      const credited = await this.invoices.creditedTotal(tx, scope.companyId, invoiceId);
      const due = amountDue(invoice.totalMinor, credited, invoice.amountPaidMinor);
      if (due === 0) throw new ConflictException("This invoice is already paid in full");
      if (payment.amountMinor > due) {
        unprocessable(
          "amountMinor",
          `Only ${formatEuros(due, invoice.currency)} is left to pay on this invoice`,
        );
      }
      const today = todayIn((await this.context.company(tx, scope.companyId)).timeZone);
      if (payment.paidOn > today) unprocessable("paidOn", "A payment can't be dated in the future");
      // Clients often pay before the invoice exists (at order, on delivery): any past date is fine, within reason.
      if (invoice.issueDate && payment.paidOn < addDays(invoice.issueDate, -365)) {
        unprocessable("paidOn", "That's more than a year before the invoice: check the date");
      }
      const id = await this.invoices.insertPayment(tx, {
        companyId: scope.companyId,
        invoiceId,
        amountMinor: payment.amountMinor,
        paidOn: payment.paidOn,
        method: payment.method,
        reference: payment.reference,
        createdBy: scope.userId,
      });
      await this.settle(tx, scope, invoice, invoice.amountPaidMinor + payment.amountMinor, credited);
      await this.invoices.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: "payment.recorded",
        entityId: invoiceId,
        metadata: {
          paymentId: id,
          amountMinor: payment.amountMinor,
          paidOn: payment.paidOn,
          method: payment.method,
          reference: payment.reference,
        },
      });
      return this.load(tx, scope, invoiceId);
    });
  }

  /**
   * Cancels a payment recorded by mistake. Nothing is deleted: a reversal is written, for the opposite amount,
   * with the reason and who did it, and the payment stays in the history marked as reversed.
   */
  reversePayment(scope: Scope, invoiceId: string, paymentId: string, reason: string): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const invoice = await this.invoices.find(tx, scope.companyId, invoiceId, true);
      const all = await this.invoices.payments(tx, scope.companyId, invoiceId);
      const payment = all.find((p) => p.id === paymentId && p.reversesPaymentId === null);
      if (!payment) throw new NotFoundException("Payment not found");
      if (all.some((p) => p.reversesPaymentId === paymentId)) {
        throw new ConflictException("This payment is already reversed");
      }
      const today = todayIn((await this.context.company(tx, scope.companyId)).timeZone);
      const id = await this.invoices.insertPayment(tx, {
        companyId: scope.companyId,
        invoiceId,
        amountMinor: -payment.amountMinor,
        paidOn: today,
        method: payment.method,
        reference: payment.reference,
        reversesPaymentId: paymentId,
        reason,
        createdBy: scope.userId,
      });
      const credited = await this.invoices.creditedTotal(tx, scope.companyId, invoiceId);
      await this.settle(tx, scope, invoice, invoice.amountPaidMinor - payment.amountMinor, credited);
      await this.invoices.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: "payment.reversed",
        entityId: invoiceId,
        metadata: {
          paymentId,
          reversalId: id,
          amountMinor: payment.amountMinor,
          paidOn: payment.paidOn,
          method: payment.method,
          reference: payment.reference,
          reason,
        },
      });
      return this.load(tx, scope, invoiceId);
    });
  }

  private async settle(
    tx: Transaction,
    scope: Scope,
    invoice: InvoiceRow,
    paidMinor: number,
    credited: number,
  ) {
    const status = settledStatus(invoice.status, invoice.totalMinor, credited, paidMinor);
    await this.invoices.update(tx, scope.companyId, invoice.id, { amountPaidMinor: paidMinor, status });
  }

  /** A credit note draft against an issued invoice: all its lines, or the ones given, in its VAT regime. */
  createCreditNote(scope: Scope, invoiceId: string, input: CreditNoteInput): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const original = await this.invoices.find(tx, scope.companyId, invoiceId, true);
      if (original.kind === "credit_note") {
        throw new UnprocessableEntityException("A credit note can't itself be credited");
      }
      if (original.status === "draft") {
        throw new UnprocessableEntityException("A draft has nothing to correct: edit or delete it instead");
      }
      if (original.status === "cancelled")
        throw new ConflictException("This invoice is already fully credited");
      const remaining = await this.remainingToCredit(tx, scope, original);
      const lines = input.lines ?? (await this.restToCredit(tx, scope, original, remaining));
      const priced = priceLines(lines, original.vatCharged as boolean);
      const totals = creditable(priced.totals, remaining);
      const { rows } = priced;
      const note = await this.invoices.insert(tx, {
        companyId: scope.companyId,
        clientId: original.clientId,
        kind: "credit_note",
        creditedInvoiceId: original.id,
        currency: original.currency,
        operationCategory: original.operationCategory,
        deliveryAddress: original.deliveryAddress,
        notes: input.notes ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        vatByRate: totals.vatByRate,
        createdBy: scope.userId,
      });
      await this.invoices.replaceLines(tx, scope.companyId, note.id, rows);
      return this.load(tx, scope, note.id);
    });
  }

  /**
   * A deposit checked against its quote at issue, under the quote's lock: same client and currency, and with the
   * deposits already issued, never more than the quote at any rate. The deposit that takes the last of a rate's
   * base takes exactly the VAT left there, so the final invoice ends at zero to the cent.
   */
  private async depositTotals(
    tx: Transaction,
    scope: Scope,
    draft: InvoiceRow,
    totals: DocumentTotals,
  ): Promise<DocumentTotals> {
    const quote = await this.invoices.quoteTotals(tx, scope.companyId, draft.quoteId as string);
    if (!quote || quote.clientId !== draft.clientId || quote.currency !== draft.currency) {
      unprocessable("clientId", "A deposit must have the client and currency of its quote");
    }
    const prior = new Map<number, { base: number; vat: number }>();
    for (const d of await this.deductionsFor(tx, scope, draft.quoteId as string)) {
      if (d.invoiceId === draft.id) continue;
      for (const r of d.vatByRate) {
        const sum = prior.get(r.rateBp) ?? { base: 0, vat: 0 };
        prior.set(r.rateBp, { base: sum.base + r.baseMinor, vat: sum.vat + r.vatMinor });
      }
    }
    const vatByRate = totals.vatByRate.map((rate) => {
      const quoted = quote.vatByRate.find((q) => q.rateBp === rate.rateBp);
      const before = prior.get(rate.rateBp) ?? { base: 0, vat: 0 };
      if (!quoted || before.base + rate.baseMinor > quoted.baseMinor) {
        unprocessable("lines", "The deposits would add up to more than the quote");
      }
      const closing = before.base + rate.baseMinor === quoted.baseMinor;
      const vatLeft = quoted.vatMinor - before.vat;
      return closing && Math.abs(vatLeft - rate.vatMinor) <= 2 && vatLeft >= 0
        ? { ...rate, vatMinor: vatLeft }
        : rate;
    });
    const vatMinor = vatByRate.reduce((s, r) => s + r.vatMinor, 0);
    return { ...totals, vatByRate, vatMinor, totalMinor: totals.subtotalMinor + vatMinor };
  }

  /**
   * The issued deposit invoices of a quote, each at what is left of it after its own credit notes: a refunded
   * deposit isn't deducted twice. Deposits fully credited are left out.
   */
  private async deductionsFor(tx: Transaction, scope: Scope, quoteId: string): Promise<DepositDeduction[]> {
    const deductions: DepositDeduction[] = [];
    for (const deposit of await this.invoices.depositsOf(tx, scope.companyId, quoteId)) {
      if (deposit.status === "draft" || deposit.status === "cancelled") continue;
      const left = await this.remainingToCredit(tx, scope, deposit);
      const vatByRate = [...left.entries()]
        .filter(([, amounts]) => amounts.base > 0 || amounts.vat > 0)
        .map(([rateBp, amounts]) => ({ rateBp, baseMinor: amounts.base, vatMinor: amounts.vat }));
      if (vatByRate.length === 0) continue;
      const subtotalMinor = vatByRate.reduce((s, r) => s + r.baseMinor, 0);
      const vatMinor = vatByRate.reduce((s, r) => s + r.vatMinor, 0);
      deductions.push({
        invoiceId: deposit.id,
        number: deposit.number as string,
        issueDate: deposit.issueDate as string,
        vatByRate,
        subtotalMinor,
        vatMinor,
        totalMinor: subtotalMinor + vatMinor,
      });
    }
    return deductions;
  }

  private original(tx: Transaction, scope: Scope, note: InvoiceRow): Promise<InvoiceRow> {
    return this.invoices.find(tx, scope.companyId, note.creditedInvoiceId as string, true);
  }

  /**
   * What is left to credit on an invoice, rate by rate: what it printed at each rate, minus what its issued
   * credit notes printed. Read from the stored per-rate amounts, so it matches the documents to the cent.
   */
  private async remainingToCredit(tx: Transaction, scope: Scope, original: InvoiceRow): Promise<RateAmounts> {
    const charged = addByRate(
      new Map(),
      byRateOf(original, await this.invoices.lines(tx, scope.companyId, original.id)),
    );
    const credited = new Map() as RateAmounts;
    for (const note of await this.invoices.creditedByRate(tx, scope.companyId, original.id)) {
      // Notes issued before per-rate amounts were stored: computed from their lines, like the invoice.
      addByRate(credited, byRateOf(note, await this.invoices.lines(tx, scope.companyId, note.id)));
    }
    const remaining: RateAmounts = new Map();
    for (const [rate, had] of charged) {
      const used = credited.get(rate) ?? { base: 0, vat: 0 };
      remaining.set(rate, { base: had.base - used.base, vat: had.vat - used.vat, notes: used.notes ?? 0 });
    }
    return remaining;
  }

  /**
   * The lines of a credit note asked for without lines: the whole invoice when nothing was credited yet, else one
   * line per rate for exactly the base left, so the invoice can always be credited to zero.
   */
  private async restToCredit(
    tx: Transaction,
    scope: Scope,
    original: InvoiceRow,
    remaining: RateAmounts,
  ): Promise<LineInput[]> {
    const nothingCredited =
      (await this.invoices.creditedByRate(tx, scope.companyId, original.id)).length === 0;
    // An invoice with deposits deducted is credited at its net amounts, one line per rate, never at its lines.
    if (nothingCredited && original.depositDeductions.length === 0)
      return (await this.invoices.lines(tx, scope.companyId, original.id)).map(toInput);
    const rest = [...remaining.entries()]
      .filter(([, left]) => left.base > 0)
      .map(([rateBp, left]) => ({
        description: `Solde de la facture ${original.number}`,
        quantity: "1",
        unit: null,
        unitPriceMinor: left.base,
        discountBp: 0,
        vatRateBp: rateBp,
      }));
    if (rest.length === 0) throw new ConflictException("This invoice is already fully credited");
    return rest;
  }

  /** The invoice as `get` returns it, read inside a transaction the caller already holds (and may have locked). */
  read(tx: Transaction, scope: Scope, id: string): Promise<Invoice> {
    return this.load(tx, scope, id);
  }

  private async load(tx: Transaction, scope: Scope, id: string): Promise<Invoice> {
    const row = await this.invoices.find(tx, scope.companyId, id);
    const lines = await this.invoices.lines(tx, scope.companyId, id);
    const draft = row.status === "draft";
    let company: DocumentParty | null;
    let vatCharged: boolean;
    let today: string;
    if (draft) {
      // A draft shows the parties and the regime as they are now (a credit note: its invoice's regime).
      const context = await this.context.forIssue(tx, scope.companyId);
      company = companyParty(context.company);
      today = context.today;
      vatCharged =
        row.kind === "credit_note" && row.creditedInvoiceId
          ? ((await this.invoices.find(tx, scope.companyId, row.creditedInvoiceId)).vatCharged as boolean)
          : context.rules.vat.charged;
    } else {
      // An issued one shows what was frozen; no rules needed, only today's date for "overdue".
      company = row.companySnapshot as unknown as DocumentParty;
      today = todayIn((await this.context.company(tx, scope.companyId)).timeZone);
      vatCharged = row.vatCharged as boolean;
    }
    const credited =
      row.kind === "credit_note" ? 0 : await this.invoices.creditedTotal(tx, scope.companyId, row.id);
    // A draft final invoice shows its deposits as they would be deducted today; an issued one, what it froze.
    const depositDeductions =
      !draft || row.kind !== "standard" || !row.quoteId
        ? row.depositDeductions
        : await this.deductionsFor(tx, scope, row.quoteId);
    const liveNet =
      draft && depositDeductions.length > 0
        ? deductDeposits(
            {
              vatByRate:
                row.vatByRate.length > 0
                  ? row.vatByRate
                  : computeTotals(lines.map(toInput), vatCharged).vatByRate,
              subtotalMinor: row.subtotalMinor,
              vatMinor: row.vatMinor,
              totalMinor: row.totalMinor,
            },
            depositDeductions,
          )
        : null;
    return {
      id: row.id,
      kind: row.kind,
      number: row.number,
      status: row.status,
      overdue: isOverdue(row, today),
      clientId: row.clientId,
      client: draft
        ? clientParty(await this.context.client(tx, scope.companyId, row.clientId, false))
        : (row.clientSnapshot as unknown as DocumentParty),
      company,
      issueDate: row.issueDate,
      dueDate: row.dueDate,
      serviceDate: row.serviceDate,
      operationCategory: row.operationCategory,
      deliveryAddress: row.deliveryAddress,
      paymentTermDays: row.paymentTermDays,
      currency: row.currency,
      subtotalMinor: liveNet?.subtotalMinor ?? row.subtotalMinor,
      vatMinor: liveNet?.vatMinor ?? row.vatMinor,
      totalMinor: liveNet?.totalMinor ?? row.totalMinor,
      vatByRate:
        liveNet?.vatByRate ??
        (row.vatByRate.length > 0 ? row.vatByRate : computeTotals(lines.map(toInput), vatCharged).vatByRate),
      vatCharged,
      depositDeductions,
      amountPaidMinor: row.amountPaidMinor,
      notes: row.notes,
      mentions: draft ? [] : row.mentions,
      lines: lines.map(toLine),
      creditedInvoiceId: row.creditedInvoiceId,
      creditedInvoiceNumber: row.creditedInvoiceId
        ? await this.invoices.numberOf(tx, scope.companyId, row.creditedInvoiceId)
        : null,
      creditedMinor: credited,
      amountDueMinor:
        draft || row.kind === "credit_note" ? 0 : amountDue(row.totalMinor, credited, row.amountPaidMinor),
      refundDueMinor:
        draft || row.kind === "credit_note"
          ? 0
          : Math.max(0, row.amountPaidMinor - (row.totalMinor - credited)),
      payments: paymentsOf(await this.invoices.payments(tx, scope.companyId, row.id)),
      version: row.version,
      quoteId: row.quoteId,
      issuedAt: row.issuedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/** Payments as the screens show them: each with its reversal, if any; reversal rows aren't listed on their own. */
function paymentsOf(rows: PaymentRow[]): Payment[] {
  const reversals = new Map(rows.filter((r) => r.reversesPaymentId).map((r) => [r.reversesPaymentId, r]));
  return rows
    .filter((r) => r.reversesPaymentId === null)
    .map((p) => {
      const reversal = reversals.get(p.id);
      return {
        id: p.id,
        amountMinor: p.amountMinor,
        paidOn: p.paidOn,
        method: p.method,
        reference: p.reference,
        createdAt: p.createdAt.toISOString(),
        reversal: reversal
          ? { reason: reversal.reason ?? "", createdAt: reversal.createdAt.toISOString() }
          : null,
      };
    });
}

function formatEuros(minor: number, currency: string): string {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency })
    .format(minor / 100)
    .replace(/\u202f/g, " ");
}

function assertDraft(row: InvoiceRow): void {
  if (row.status !== "draft") {
    throw new ConflictException(`Invoice ${row.number} is issued: correct it with a credit note`);
  }
}

function isOverdue(row: InvoiceRow, today: string): boolean {
  return row.kind !== "credit_note" && OPEN.has(row.status) && row.dueDate !== null && row.dueDate < today;
}

/** Per-rate amounts an invoice printed: stored since they can differ from rate × base, computed for older rows. */
function byRateOf(row: Pick<InvoiceRow, "vatByRate" | "vatCharged">, lines: Parameters<typeof toInput>[0][]) {
  return row.vatByRate.length > 0
    ? row.vatByRate
    : computeTotals(lines.map(toInput), row.vatCharged as boolean).vatByRate;
}

/**
 * A credit note's totals, checked against what is left to credit. It may only use rates the invoice charged and
 * never more base at a rate than is left; its VAT per rate never goes above the VAT left (see creditTotals).
 */
function creditable(totals: DocumentTotals, remaining: RateAmounts): DocumentTotals {
  for (const rate of totals.vatByRate) {
    const left = remaining.get(rate.rateBp);
    if (!left) unprocessable("lines", `The invoice has no line at ${rate.rateBp / 100} % VAT to credit`);
    if (rate.baseMinor > left.base) {
      unprocessable("lines", "This credit note is larger than what is left to credit on the invoice");
    }
  }
  return creditTotals(totals, remaining);
}

/** Two line lists with the same amounts (descriptions may differ). */
function sameLines(a: LineInput[], b: LineInput[]): boolean {
  return (
    a.length === b.length &&
    a.every((line, i) => {
      const other = b[i] as LineInput;
      return (
        Number(line.quantity) === Number(String(other.quantity).replace(",", ".")) &&
        line.unitPriceMinor === other.unitPriceMinor &&
        line.vatRateBp === other.vatRateBp &&
        (line.discountBp ?? 0) === (other.discountBp ?? 0)
      );
    })
  );
}
