import { ConflictException, Inject, Injectable, UnprocessableEntityException } from "@nestjs/common";
import {
  type CreditNoteInput,
  type DocumentSummary,
  type Invoice,
  type InvoiceDraftInput,
  type DocumentListQuery,
  type Page,
  addDays,
  computeTotals,
  formatDocumentNumber,
  sequencePeriodKey,
  todayIn,
} from "@nomos/shared";
import { type DatabaseHandle, type Transaction, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { nextSequenceValue } from "../../database/sequences.js";
import { type Scope } from "../catalog/scope.js";
import { decodeDocCursor, encodeDocCursor } from "./document-cursor.js";
import {
  DocumentContext,
  assertIssuable,
  clientParty,
  companyParty,
  mentionsFor,
} from "./document-context.js";
import { type InvoiceLineRow, type InvoiceRow, InvoicesRepository } from "./invoices.repository.js";
import { priceLines, toInput, toLine } from "./lines.js";

const OPEN = new Set(["issued", "partially_paid"]);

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

  list(scope: Scope, query: DocumentListQuery): Promise<Page<DocumentSummary>> {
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
      await this.context.client(tx, scope.companyId, input.clientId);
      const { rows, totals } = priceLines(input.lines, rules.vat.charged);
      const invoice = await this.invoices.insert(tx, {
        companyId: scope.companyId,
        clientId: input.clientId,
        currency: company.currency,
        paymentTermDays: input.paymentTermDays ?? null,
        notes: input.notes ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        createdBy: scope.userId,
      });
      await this.invoices.replaceLines(tx, scope.companyId, invoice.id, rows);
      return this.load(tx, scope, invoice.id);
    });
  }

  updateDraft(scope: Scope, id: string, input: InvoiceDraftInput): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const current = await this.invoices.find(tx, scope.companyId, id, true);
      assertDraft(current);
      const { rules } = await this.context.forIssue(tx, scope.companyId);
      if (input.clientId !== current.clientId) await this.context.client(tx, scope.companyId, input.clientId);
      const { rows, totals } = priceLines(input.lines, rules.vat.charged);
      await this.invoices.update(tx, scope.companyId, id, {
        clientId: input.clientId,
        paymentTermDays: input.paymentTermDays ?? null,
        notes: input.notes ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
      });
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
   * Issues a draft: the legal date in the company's country, the next number of its gapless sequence, the
   * mentions and parties frozen as printed, totals recomputed from the lines. One transaction: if anything
   * fails, the number goes back to the sequence. The row lock makes a double click issue once.
   */
  issue(scope: Scope, id: string, now: Date = new Date()): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const draft = await this.invoices.find(tx, scope.companyId, id, true);
      assertDraft(draft);
      const lines = await this.invoices.lines(tx, scope.companyId, id);
      if (lines.length === 0) {
        throw new UnprocessableEntityException({
          message: "Add at least one line before issuing",
          issues: [{ field: "lines", message: "Add at least one line before issuing" }],
        });
      }
      const { company, today, rules, ruleSetIds } = await this.context.forIssue(tx, scope.companyId, now);
      const client = await this.context.client(
        tx,
        scope.companyId,
        draft.clientId,
        draft.kind !== "credit_note",
      );
      assertIssuable(rules, company, client);

      const isCredit = draft.kind === "credit_note";
      const totals = computeTotals(lines.map(toInput), rules.vat.charged);
      if (isCredit) await this.assertCreditable(tx, scope, draft, totals.totalMinor);

      const kind = isCredit ? "credit_note" : "invoice";
      const pattern = isCredit ? rules.numbering.creditNotePattern : rules.numbering.invoicePattern;
      const issueDate = new Date(`${today}T00:00:00Z`);
      const sequence = await nextSequenceValue(
        tx,
        kind,
        sequencePeriodKey(rules.numbering.resetEvery, issueDate),
      );
      const number = formatDocumentNumber(pattern, sequence, issueDate);

      const term = isCredit ? 0 : (draft.paymentTermDays ?? rules.payment.defaultTermDays);
      if (rules.payment.maxTermDays !== null && term > rules.payment.maxTermDays) {
        throw new UnprocessableEntityException({
          message: `Payment terms can't exceed ${rules.payment.maxTermDays} days`,
          issues: [{ field: "paymentTermDays", message: `At most ${rules.payment.maxTermDays} days` }],
        });
      }

      await this.invoices.update(tx, scope.companyId, id, {
        status: "issued",
        number,
        issueDate: today,
        dueDate: isCredit ? null : addDays(today, term),
        issuedAt: now,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        ruleSetIds,
        companySnapshot: { ...companyParty(company) },
        clientSnapshot: { ...clientParty(client) },
        mentions: mentionsFor(rules, kind, client),
      });
      await this.invoices.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: isCredit ? "credit_note.issued" : "invoice.issued",
        entityId: id,
        metadata: { number, totalMinor: totals.totalMinor },
      });

      if (isCredit && draft.creditedInvoiceId) {
        const original = await this.invoices.find(tx, scope.companyId, draft.creditedInvoiceId, true);
        const credited = await this.invoices.creditedTotal(tx, scope.companyId, original.id);
        // Fully credited and nothing paid: the invoice is cancelled. A paid one stays paid until it is refunded.
        if (credited >= original.totalMinor && original.status === "issued") {
          await this.invoices.update(tx, scope.companyId, original.id, { status: "cancelled" });
        }
      }
      return this.load(tx, scope, id);
    });
  }

  /** A credit note draft against an issued invoice: all its lines, or the ones given. */
  createCreditNote(scope: Scope, invoiceId: string, input: CreditNoteInput): Promise<Invoice> {
    return this.tx(scope, async (tx) => {
      const original = await this.invoices.find(tx, scope.companyId, invoiceId, true);
      if (original.kind === "credit_note") {
        throw new UnprocessableEntityException("A credit note can't itself be credited");
      }
      if (original.status === "draft") {
        throw new UnprocessableEntityException("A draft has nothing to correct: edit or delete it instead");
      }
      if (original.status === "cancelled") {
        throw new ConflictException("This invoice is already fully credited");
      }
      const { rules } = await this.context.forIssue(tx, scope.companyId);
      const sourceLines =
        input.lines ?? (await this.invoices.lines(tx, scope.companyId, invoiceId)).map(toInput);
      const { rows, totals } = priceLines(sourceLines, rules.vat.charged);
      await this.assertCreditable(tx, scope, original, totals.totalMinor, true);
      const note = await this.invoices.insert(tx, {
        companyId: scope.companyId,
        clientId: original.clientId,
        kind: "credit_note",
        creditedInvoiceId: original.id,
        currency: original.currency,
        notes: input.notes ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        createdBy: scope.userId,
      });
      await this.invoices.replaceLines(tx, scope.companyId, note.id, rows);
      return this.load(tx, scope, note.id);
    });
  }

  /** Credit notes can never add up to more than the invoice they correct. */
  private async assertCreditable(
    tx: Transaction,
    scope: Scope,
    target: InvoiceRow,
    amountMinor: number,
    targetIsOriginal = false,
  ): Promise<void> {
    const original = targetIsOriginal
      ? target
      : await this.invoices.find(tx, scope.companyId, target.creditedInvoiceId as string, true);
    const credited = await this.invoices.creditedTotal(tx, scope.companyId, original.id);
    const left = original.totalMinor - credited;
    if (amountMinor > left) {
      throw new UnprocessableEntityException({
        message: "This credit note is larger than what is left to credit on the invoice",
        issues: [{ field: "lines", message: `At most ${left} cents can still be credited` }],
      });
    }
  }

  private async load(tx: Transaction, scope: Scope, id: string): Promise<Invoice> {
    const row = await this.invoices.find(tx, scope.companyId, id);
    const lines = await this.invoices.lines(tx, scope.companyId, id);
    const { company, today, rules } = await this.context.forIssue(tx, scope.companyId);
    const draft = row.status === "draft";
    // A draft shows the parties and rules as they are now; an issued invoice shows what was frozen.
    const client = draft
      ? clientParty(await this.context.client(tx, scope.companyId, row.clientId, false))
      : null;
    const vatCharged = draft ? rules.vat.charged : !row.mentions.some((m) => m.key === "vat_exemption");
    return {
      id: row.id,
      kind: row.kind,
      number: row.number,
      status: row.status,
      overdue: isOverdue(row, today),
      clientId: row.clientId,
      client: draft ? client : (row.clientSnapshot as unknown as Invoice["client"]),
      company: draft ? companyParty(company) : (row.companySnapshot as unknown as Invoice["company"]),
      issueDate: row.issueDate,
      dueDate: row.dueDate,
      paymentTermDays: row.paymentTermDays,
      currency: row.currency,
      subtotalMinor: row.subtotalMinor,
      vatMinor: row.vatMinor,
      totalMinor: row.totalMinor,
      vatByRate: computeTotals(lines.map(toInput), vatCharged).vatByRate,
      vatCharged,
      amountPaidMinor: row.amountPaidMinor,
      notes: row.notes,
      mentions: draft ? [] : row.mentions,
      lines: lines.map((line: InvoiceLineRow) => toLine(line)),
      creditedInvoiceId: row.creditedInvoiceId,
      creditedInvoiceNumber: row.creditedInvoiceId
        ? await this.invoices.numberOf(tx, scope.companyId, row.creditedInvoiceId)
        : null,
      creditedMinor:
        row.kind === "credit_note" ? 0 : await this.invoices.creditedTotal(tx, scope.companyId, row.id),
      quoteId: row.quoteId,
      issuedAt: row.issuedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

function assertDraft(row: InvoiceRow): void {
  if (row.status !== "draft") {
    throw new ConflictException(`Invoice ${row.number} is issued: correct it with a credit note`);
  }
}

function isOverdue(row: InvoiceRow, today: string): boolean {
  return row.kind !== "credit_note" && OPEN.has(row.status) && row.dueDate !== null && row.dueDate < today;
}
