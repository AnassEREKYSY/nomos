import { NotFoundException } from "@nestjs/common";
import { Injectable } from "@nestjs/common";
import { type InvoiceListQuery } from "@nomos/shared";
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { containsPattern } from "../../common/pagination.js";
import { type PgUpdateSetSource } from "drizzle-orm/pg-core";
import { type Transaction } from "../../database/client.js";
import { auditLog, clients, invoiceLines, invoices, payments, quotes } from "../../database/schema/index.js";

export type PaymentRow = typeof payments.$inferSelect;
export type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceLineRow = typeof invoiceLines.$inferSelect;
type LineValues = Omit<typeof invoiceLines.$inferInsert, "companyId" | "invoiceId">;

/** Every method takes the tenant transaction: row-level security and the company filter both apply. */
@Injectable()
export class InvoicesRepository {
  async find(tx: Transaction, companyId: string, id: string, lock = false): Promise<InvoiceRow> {
    const query = tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, id)));
    const [row] = lock ? await query.for("update") : await query;
    if (!row) throw new NotFoundException("Invoice not found");
    return row;
  }

  lines(tx: Transaction, companyId: string, invoiceId: string): Promise<InvoiceLineRow[]> {
    return tx
      .select()
      .from(invoiceLines)
      .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)))
      .orderBy(asc(invoiceLines.position));
  }

  async insert(tx: Transaction, values: typeof invoices.$inferInsert): Promise<InvoiceRow> {
    const [row] = await tx.insert(invoices).values(values).returning();
    return row as InvoiceRow;
  }

  async update(
    tx: Transaction,
    companyId: string,
    id: string,
    values: PgUpdateSetSource<typeof invoices>,
  ): Promise<InvoiceRow> {
    const [row] = await tx
      .update(invoices)
      .set(values)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, id)))
      .returning();
    return row as InvoiceRow;
  }

  async remove(tx: Transaction, companyId: string, id: string): Promise<void> {
    await tx.delete(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, id)));
  }

  /** Replaces a draft's lines. The database refuses this once the invoice is issued. */
  async replaceLines(
    tx: Transaction,
    companyId: string,
    invoiceId: string,
    lines: LineValues[],
  ): Promise<void> {
    await tx
      .delete(invoiceLines)
      .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)));
    if (lines.length > 0) {
      await tx.insert(invoiceLines).values(lines.map((line) => ({ ...line, companyId, invoiceId })));
    }
  }

  /** Total of the issued credit notes against an invoice (drafts don't count). */
  async creditedTotal(tx: Transaction, companyId: string, invoiceId: string): Promise<number> {
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${invoices.totalMinor}), 0)` })
      .from(invoices)
      .where(
        and(
          eq(invoices.companyId, companyId),
          eq(invoices.creditedInvoiceId, invoiceId),
          ne(invoices.status, "draft"),
        ),
      );
    return Number(row?.total ?? 0);
  }

  /** The per-rate amounts printed on the issued credit notes against an invoice, in one query. */
  async creditedByRate(tx: Transaction, companyId: string, invoiceId: string) {
    const rows = await tx
      .select({ id: invoices.id, vatByRate: invoices.vatByRate, vatCharged: invoices.vatCharged })
      .from(invoices)
      .where(
        and(
          eq(invoices.companyId, companyId),
          eq(invoices.creditedInvoiceId, invoiceId),
          ne(invoices.status, "draft"),
        ),
      );
    return rows;
  }

  /** What a deposit is checked against: the quote's client, currency and amounts per rate. */
  async quoteTotals(tx: Transaction, companyId: string, quoteId: string) {
    const [row] = await tx
      .select({
        clientId: quotes.clientId,
        currency: quotes.currency,
        totalMinor: quotes.totalMinor,
        vatByRate: quotes.vatByRate,
      })
      .from(quotes)
      .where(and(eq(quotes.companyId, companyId), eq(quotes.id, quoteId)));
    return row ?? null;
  }

  /** Locks a quote row for the rest of the transaction. */
  async lockQuote(tx: Transaction, companyId: string, quoteId: string): Promise<void> {
    await tx.execute(
      sql`SELECT 1 FROM quotes WHERE company_id = ${companyId} AND id = ${quoteId} FOR UPDATE`,
    );
  }

  /** The final invoice made from a quote, if any. */
  async finalOf(tx: Transaction, companyId: string, quoteId: string) {
    const [row] = await tx
      .select({ id: invoices.id, status: invoices.status })
      .from(invoices)
      .where(
        and(eq(invoices.companyId, companyId), eq(invoices.quoteId, quoteId), eq(invoices.kind, "standard")),
      )
      .limit(1);
    return row ?? null;
  }

  /** The deposit invoices of a quote, oldest first. Drafts included: the caller filters. */
  depositsOf(tx: Transaction, companyId: string, quoteId: string) {
    return tx
      .select()
      .from(invoices)
      .where(
        and(eq(invoices.companyId, companyId), eq(invoices.quoteId, quoteId), eq(invoices.kind, "deposit")),
      )
      .orderBy(invoices.createdAt);
  }

  async numberOf(tx: Transaction, companyId: string, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ number: invoices.number })
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, id)));
    return row?.number ?? null;
  }

  /** Newest first, keyset on (created_at, id). Search by number or client name. */
  list(tx: Transaction, companyId: string, query: InvoiceListQuery, cursor: { c: string; i: string } | null) {
    const clientName = sql<string>`coalesce(${invoices.clientSnapshot} ->> 'name', ${clients.name})`;
    const statuses = query.status;
    return tx
      .select({
        invoice: invoices,
        clientName,
        createdAtKey: sql<string>`to_char(${invoices.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(invoices)
      .innerJoin(clients, and(eq(clients.companyId, invoices.companyId), eq(clients.id, invoices.clientId)))
      .where(
        and(
          eq(invoices.companyId, companyId),
          statuses.length ? inArray(invoices.status, statuses) : undefined,
          query.q
            ? or(
                ilike(invoices.number, containsPattern(query.q)),
                ilike(clientName, containsPattern(query.q)),
              )
            : undefined,
          cursor
            ? sql`(${invoices.createdAt}, ${invoices.id}) < (${cursor.c}::timestamptz, ${cursor.i}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(invoices.createdAt), desc(invoices.id))
      .limit(query.limit + 1);
  }

  payments(tx: Transaction, companyId: string, invoiceId: string) {
    return tx
      .select()
      .from(payments)
      .where(and(eq(payments.companyId, companyId), eq(payments.invoiceId, invoiceId)))
      .orderBy(asc(payments.paidOn), asc(payments.createdAt));
  }

  async insertPayment(tx: Transaction, values: typeof payments.$inferInsert): Promise<string> {
    const [row] = await tx.insert(payments).values(values).returning({ id: payments.id });
    return (row as { id: string }).id;
  }

  async audit(
    tx: Transaction,
    entry: {
      companyId: string;
      userId: string;
      action: string;
      entityId: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await tx.insert(auditLog).values({ ...entry, entity: "invoice", metadata: entry.metadata ?? {} });
  }
}
