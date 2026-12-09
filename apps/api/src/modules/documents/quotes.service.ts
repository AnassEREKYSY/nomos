import { ConflictException, Inject, Injectable, UnprocessableEntityException } from "@nestjs/common";
import {
  type DepositRequest,
  type DocumentSummary,
  type Page,
  type Quote,
  type QuoteDraftInput,
  type QuoteListQuery,
  addDays,
  computeTotals,
  depositAsked,
  depositLines,
  depositTolerance,
  formatDocumentNumber,
  sequencePeriodKey,
  todayIn,
} from "@nomos/shared";
import { sql } from "drizzle-orm";
import { quotes } from "../../database/schema/index.js";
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
  defaultOperationCategory,
  mentionsFor,
} from "./document-context.js";
import { InvoicesRepository } from "./invoices.repository.js";
import { assertUnchanged } from "./if-match.js";
import { priceLines, toInput, toLine } from "./lines.js";
import { type QuoteRow, QuotesRepository } from "./quotes.repository.js";

const DEFAULT_VALIDITY_DAYS = 30;

@Injectable()
export class QuotesService {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly quotes: QuotesRepository,
    private readonly invoices: InvoicesRepository,
    private readonly context: DocumentContext,
  ) {}

  private tx<T>(scope: Scope, run: (tx: Transaction) => Promise<T>): Promise<T> {
    return withTenant(this.database.db, scope, run);
  }

  list(scope: Scope, query: QuoteListQuery): Promise<Page<DocumentSummary>> {
    return this.tx(scope, async (tx) => {
      const company = await this.context.company(tx, scope.companyId);
      const today = todayIn(company.timeZone);
      const rows = await this.quotes.list(tx, scope.companyId, query, decodeDocCursor(query.cursor), today);
      const more = rows.length > query.limit;
      const kept = more ? rows.slice(0, query.limit) : rows;
      const last = kept[kept.length - 1];
      return {
        items: kept.map(({ quote, clientName }) => ({
          id: quote.id,
          kind: "quote" as const,
          number: quote.number,
          status: displayStatus(quote, today),
          overdue: false,
          clientName,
          issueDate: quote.issueDate,
          dueDate: quote.validUntil,
          totalMinor: quote.totalMinor,
          currency: quote.currency,
          createdAt: quote.createdAt.toISOString(),
        })),
        nextCursor:
          more && last ? encodeDocCursor({ createdAtKey: last.createdAtKey, id: last.quote.id }) : null,
      };
    });
  }

  get(scope: Scope, id: string): Promise<Quote> {
    return this.tx(scope, (tx) => this.load(tx, scope, id));
  }

  createDraft(scope: Scope, input: QuoteDraftInput): Promise<Quote> {
    return this.tx(scope, async (tx) => {
      const { company, rules } = await this.context.forIssue(tx, scope.companyId);
      await this.context.client(tx, scope.companyId, input.clientId);
      const { rows, totals } = priceLines(input.lines, rules.vat.charged, { keepRates: true });
      const quote = await this.quotes.insert(tx, {
        companyId: scope.companyId,
        clientId: input.clientId,
        currency: company.currency,
        validityDays: input.validityDays ?? null,
        notes: input.notes ?? null,
        terms: input.terms ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        createdBy: scope.userId,
      });
      await this.quotes.replaceLines(tx, scope.companyId, quote.id, rows);
      return this.load(tx, scope, quote.id);
    });
  }

  updateDraft(scope: Scope, id: string, input: QuoteDraftInput, ifMatch?: string): Promise<Quote> {
    return this.tx(scope, async (tx) => {
      const current = await this.quotes.find(tx, scope.companyId, id, true);
      assertDraft(current);
      assertUnchanged(ifMatch, current.version);
      const { rules } = await this.context.forIssue(tx, scope.companyId);
      if (input.clientId !== current.clientId) await this.context.client(tx, scope.companyId, input.clientId);
      const { rows, totals } = priceLines(input.lines, rules.vat.charged, { keepRates: true });
      await this.quotes.update(tx, scope.companyId, id, {
        version: sql`${quotes.version} + 1`,
        clientId: input.clientId,
        validityDays: input.validityDays ?? null,
        notes: input.notes ?? null,
        terms: input.terms ?? null,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
      });
      await this.quotes.replaceLines(tx, scope.companyId, id, rows);
      return this.load(tx, scope, id);
    });
  }

  deleteDraft(scope: Scope, id: string): Promise<void> {
    return this.tx(scope, async (tx) => {
      assertDraft(await this.quotes.find(tx, scope.companyId, id, true));
      await this.quotes.remove(tx, scope.companyId, id);
    });
  }

  /** Sends a draft: number, legal date, validity, parties and mentions frozen. Same guarantees as an invoice. */
  send(scope: Scope, id: string, now: Date = new Date()): Promise<Quote> {
    return this.tx(scope, async (tx) => {
      const draft = await this.quotes.find(tx, scope.companyId, id, true);
      assertDraft(draft);
      const lines = await this.quotes.lines(tx, scope.companyId, id);
      if (lines.length === 0) {
        throw new UnprocessableEntityException({
          message: "Add at least one line before sending",
          issues: [{ field: "lines", message: "Add at least one line before sending" }],
        });
      }
      const { company, today, rules, ruleSetIds } = await this.context.forIssue(tx, scope.companyId, now);
      const client = await this.context.client(tx, scope.companyId, draft.clientId);
      assertIssuable(rules, company, client);
      const { rows, totals } = priceLines(lines.map(toInput), rules.vat.charged);
      const issueDate = new Date(`${today}T00:00:00Z`);
      // Every check is done: the number is taken, and nothing after this refuses.
      const sequence = await nextSequenceValue(
        tx,
        "quote",
        sequencePeriodKey(rules.numbering.resetEvery, issueDate),
      );
      const number = formatDocumentNumber(rules.numbering.quotePattern, sequence, issueDate);
      await this.quotes.replaceLines(tx, scope.companyId, id, rows);
      await this.quotes.update(tx, scope.companyId, id, {
        status: "sent",
        vatCharged: rules.vat.charged,
        number,
        issueDate: today,
        validUntil: addDays(today, draft.validityDays ?? DEFAULT_VALIDITY_DAYS),
        sentAt: now,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        vatByRate: totals.vatByRate,
        ruleSetIds,
        companySnapshot: { ...companyParty(company) },
        clientSnapshot: { ...clientParty(client) },
        mentions: mentionsFor(rules, "quote", client),
        acceptance: rules.documents.quoteAcceptance,
      });
      await this.quotes.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: "quote.sent",
        entityId: id,
        metadata: { number, totalMinor: totals.totalMinor },
      });
      return this.load(tx, scope, id);
    });
  }

  /** The client's answer to a sent quote. */
  decide(scope: Scope, id: string, decision: "accepted" | "refused"): Promise<Quote> {
    return this.tx(scope, async (tx) => {
      const quote = await this.quotes.find(tx, scope.companyId, id, true);
      if (quote.status !== "sent") {
        throw new ConflictException(
          quote.status === "draft"
            ? "Send the quote before recording an answer"
            : "This quote already has an answer",
        );
      }
      if (decision === "accepted") await this.assertStillValid(tx, scope, quote);
      await this.quotes.update(tx, scope.companyId, id, { status: decision });
      await this.quotes.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: `quote.${decision}`,
        entityId: id,
      });
      return this.load(tx, scope, id);
    });
  }

  /**
   * A deposit invoice draft on a sent or accepted quote: a share of it, split across its VAT rates. Several deposits
   * can be asked, never more than the quote in all, and none once the final invoice exists.
   */
  requestDeposit(scope: Scope, id: string, input: DepositRequest): Promise<{ invoiceId: string }> {
    return this.tx(scope, async (tx) => {
      const quote = await this.quotes.find(tx, scope.companyId, id, true);
      if (quote.status !== "sent" && quote.status !== "accepted") {
        throw new ConflictException(
          quote.status === "draft"
            ? "Send the quote before asking for a deposit"
            : `A ${quote.status} quote takes no deposit`,
        );
      }
      if (quote.status === "sent") await this.assertStillValid(tx, scope, quote);
      if (await this.quotes.invoiceOf(tx, scope.companyId, id)) {
        throw new ConflictException("This quote is already invoiced: deposits come before the final invoice");
      }
      await this.context.client(tx, scope.companyId, quote.clientId);
      const { company, rules } = await this.context.forIssue(tx, scope.companyId);
      // What the earlier deposits took (drafts included, refunded ones not): this one rounds on top of them.
      const earlier = (await this.invoices.depositsOf(tx, scope.companyId, id)).filter(
        (d) => d.status !== "cancelled",
      );
      const baseByRate = new Map<number, number>();
      for (const d of earlier)
        for (const rate of d.vatByRate)
          baseByRate.set(rate.rateBp, (baseByRate.get(rate.rateBp) ?? 0) + rate.baseMinor);
      const takenTotal = earlier.reduce((sum, d) => sum + d.totalMinor, 0);
      if (quote.totalMinor - takenTotal <= depositTolerance(quote.vatByRate.length)) {
        throw new ConflictException("This quote is fully covered by its deposits");
      }
      if (
        depositAsked(quote.totalMinor, input) >
        quote.totalMinor - takenTotal + depositTolerance(quote.vatByRate.length)
      ) {
        throw new ConflictException("The deposits would add up to more than the quote");
      }
      const lines = depositLines(
        { number: quote.number as string, totalMinor: quote.totalMinor, vatByRate: quote.vatByRate },
        input,
        { totalMinor: takenTotal, baseByRate },
      );
      if (lines.length === 0) {
        throw new UnprocessableEntityException({
          message: "This deposit is too small",
          issues: [{ field: "percentBp", message: "Ask for a larger deposit" }],
        });
      }
      const { rows, totals } = priceLines(lines, rules.vat.charged, { keepRates: true });
      if (takenTotal + totals.totalMinor > quote.totalMinor + depositTolerance(quote.vatByRate.length)) {
        throw new ConflictException("The deposits would add up to more than the quote");
      }
      const invoice = await this.invoices.insert(tx, {
        companyId: scope.companyId,
        clientId: quote.clientId,
        quoteId: quote.id,
        kind: "deposit",
        currency: quote.currency,
        operationCategory: defaultOperationCategory(company),
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        vatByRate: totals.vatByRate,
        createdBy: scope.userId,
      });
      await this.invoices.replaceLines(tx, scope.companyId, invoice.id, rows);
      await this.quotes.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: "quote.deposit_requested",
        entityId: id,
        metadata: { invoiceId: invoice.id, totalMinor: totals.totalMinor },
      });
      return { invoiceId: invoice.id };
    });
  }

  /**
   * Turns a sent or accepted quote into an invoice draft with the same lines. A sent quote becomes accepted.
   * One invoice per quote: converting twice is refused.
   */
  convert(scope: Scope, id: string): Promise<{ invoiceId: string }> {
    return this.tx(scope, async (tx) => {
      const quote = await this.quotes.find(tx, scope.companyId, id, true);
      if (quote.status !== "sent" && quote.status !== "accepted") {
        throw new ConflictException(
          quote.status === "draft"
            ? "Send the quote before invoicing it"
            : `A ${quote.status} quote can't be invoiced`,
        );
      }
      if (quote.status === "sent") await this.assertStillValid(tx, scope, quote);
      const existing = await this.quotes.invoiceOf(tx, scope.companyId, id);
      if (existing) throw new ConflictException("This quote has already been invoiced");
      await this.context.client(tx, scope.companyId, quote.clientId);
      const { company, rules } = await this.context.forIssue(tx, scope.companyId);
      const lines = (await this.quotes.lines(tx, scope.companyId, id)).map(toInput);
      const { rows, totals } = priceLines(lines, rules.vat.charged, { keepRates: true });
      const invoice = await this.invoices.insert(tx, {
        companyId: scope.companyId,
        clientId: quote.clientId,
        quoteId: quote.id,
        currency: quote.currency,
        operationCategory: defaultOperationCategory(company),
        notes: quote.notes,
        subtotalMinor: totals.subtotalMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        vatByRate: totals.vatByRate,
        createdBy: scope.userId,
      });
      await this.invoices.replaceLines(tx, scope.companyId, invoice.id, rows);
      if (quote.status === "sent") await this.quotes.update(tx, scope.companyId, id, { status: "accepted" });
      await this.quotes.audit(tx, {
        companyId: scope.companyId,
        userId: scope.userId,
        action: "quote.invoiced",
        entityId: id,
        metadata: { invoiceId: invoice.id },
      });
      return { invoiceId: invoice.id };
    });
  }

  /** A quote past its validity can't be accepted any more: send a new one. */
  private async assertStillValid(tx: Transaction, scope: Scope, quote: QuoteRow): Promise<void> {
    const company = await this.context.company(tx, scope.companyId);
    if (quote.validUntil !== null && quote.validUntil < todayIn(company.timeZone)) {
      throw new ConflictException(`This quote expired on ${quote.validUntil}: send a new one`);
    }
  }

  private async load(tx: Transaction, scope: Scope, id: string): Promise<Quote> {
    const row = await this.quotes.find(tx, scope.companyId, id);
    const lines = await this.quotes.lines(tx, scope.companyId, id);
    const draft = row.status === "draft";
    // A draft follows today's rules; a sent quote shows what was frozen and needs no rules at all.
    const context = draft ? await this.context.forIssue(tx, scope.companyId) : null;
    const company = context?.company ?? (await this.context.company(tx, scope.companyId));
    const today = context?.today ?? todayIn(company.timeZone);
    const vatCharged = context ? context.rules.vat.charged : (row.vatCharged as boolean);
    return {
      id: row.id,
      number: row.number,
      status: displayStatus(row, today),
      clientId: row.clientId,
      client: draft
        ? clientParty(await this.context.client(tx, scope.companyId, row.clientId, false))
        : (row.clientSnapshot as unknown as Quote["client"]),
      company: draft ? companyParty(company) : (row.companySnapshot as unknown as Quote["company"]),
      issueDate: row.issueDate,
      validUntil: row.validUntil,
      validityDays: row.validityDays,
      currency: row.currency,
      subtotalMinor: row.subtotalMinor,
      vatMinor: row.vatMinor,
      totalMinor: row.totalMinor,
      // A sent quote shows what it printed; a draft is computed live.
      vatByRate:
        row.vatByRate.length > 0 ? row.vatByRate : computeTotals(lines.map(toInput), vatCharged).vatByRate,
      vatCharged,
      notes: row.notes,
      terms: row.terms,
      mentions: draft ? [] : row.mentions,
      acceptance: context ? context.rules.documents.quoteAcceptance : row.acceptance,
      lines: lines.map(toLine),
      sentAt: row.sentAt?.toISOString() ?? null,
      invoiceId: await this.quotes.invoiceOf(tx, scope.companyId, id),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      version: row.version,
    };
  }
}

function assertDraft(row: QuoteRow): void {
  if (row.status !== "draft") throw new ConflictException(`Quote ${row.number} is sent and can't be edited`);
}

/** A sent quote past its validity date shows as expired, without anyone having to store it. */
function displayStatus(row: QuoteRow, today: string): Quote["status"] {
  return row.status === "sent" && row.validUntil !== null && row.validUntil < today ? "expired" : row.status;
}
