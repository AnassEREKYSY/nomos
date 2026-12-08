import { Injectable, NotFoundException } from "@nestjs/common";
import { type QuoteListQuery } from "@nomos/shared";
import { and, asc, desc, eq, gte, ilike, lt, or, sql } from "drizzle-orm";
import { containsPattern } from "../../common/pagination.js";
import { type PgUpdateSetSource } from "drizzle-orm/pg-core";
import { type Transaction } from "../../database/client.js";
import { auditLog, clients, invoices, quoteLines, quotes } from "../../database/schema/index.js";

export type QuoteRow = typeof quotes.$inferSelect;
export type QuoteLineRow = typeof quoteLines.$inferSelect;
type LineValues = Omit<typeof quoteLines.$inferInsert, "companyId" | "quoteId">;

@Injectable()
export class QuotesRepository {
  async find(tx: Transaction, companyId: string, id: string, lock = false): Promise<QuoteRow> {
    const query = tx
      .select()
      .from(quotes)
      .where(and(eq(quotes.companyId, companyId), eq(quotes.id, id)));
    const [row] = lock ? await query.for("update") : await query;
    if (!row) throw new NotFoundException("Quote not found");
    return row;
  }

  lines(tx: Transaction, companyId: string, quoteId: string): Promise<QuoteLineRow[]> {
    return tx
      .select()
      .from(quoteLines)
      .where(and(eq(quoteLines.companyId, companyId), eq(quoteLines.quoteId, quoteId)))
      .orderBy(asc(quoteLines.position));
  }

  async insert(tx: Transaction, values: typeof quotes.$inferInsert): Promise<QuoteRow> {
    const [row] = await tx.insert(quotes).values(values).returning();
    return row as QuoteRow;
  }

  async update(tx: Transaction, companyId: string, id: string, values: PgUpdateSetSource<typeof quotes>) {
    await tx
      .update(quotes)
      .set(values)
      .where(and(eq(quotes.companyId, companyId), eq(quotes.id, id)));
  }

  async remove(tx: Transaction, companyId: string, id: string): Promise<void> {
    await tx.delete(quotes).where(and(eq(quotes.companyId, companyId), eq(quotes.id, id)));
  }

  async replaceLines(
    tx: Transaction,
    companyId: string,
    quoteId: string,
    lines: LineValues[],
  ): Promise<void> {
    await tx
      .delete(quoteLines)
      .where(and(eq(quoteLines.companyId, companyId), eq(quoteLines.quoteId, quoteId)));
    if (lines.length > 0) {
      await tx.insert(quoteLines).values(lines.map((line) => ({ ...line, companyId, quoteId })));
    }
  }

  /** The invoice already made from this quote, if any. */
  async invoiceOf(tx: Transaction, companyId: string, quoteId: string): Promise<string | null> {
    const [row] = await tx
      .select({ id: invoices.id })
      .from(invoices)
      // The final invoice: deposit invoices on the quote don't count.
      .where(
        and(eq(invoices.companyId, companyId), eq(invoices.quoteId, quoteId), eq(invoices.kind, "standard")),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * "expired" is never stored: a sent quote past its validity date shows as expired, so the filter follows the
   * same rule ("sent" means sent and still valid on `today`).
   */
  list(
    tx: Transaction,
    companyId: string,
    query: QuoteListQuery,
    cursor: { c: string; i: string } | null,
    today: string,
  ) {
    const clientName = sql<string>`coalesce(${quotes.clientSnapshot} ->> 'name', ${clients.name})`;
    const byStatus = query.status.map((status) => {
      if (status === "expired") return and(eq(quotes.status, "sent"), lt(quotes.validUntil, today));
      if (status === "sent") return and(eq(quotes.status, "sent"), gte(quotes.validUntil, today));
      return eq(quotes.status, status);
    });
    return tx
      .select({
        quote: quotes,
        clientName,
        createdAtKey: sql<string>`to_char(${quotes.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(quotes)
      .innerJoin(clients, and(eq(clients.companyId, quotes.companyId), eq(clients.id, quotes.clientId)))
      .where(
        and(
          eq(quotes.companyId, companyId),
          byStatus.length ? or(...byStatus) : undefined,
          query.q
            ? or(ilike(quotes.number, containsPattern(query.q)), ilike(clientName, containsPattern(query.q)))
            : undefined,
          cursor
            ? sql`(${quotes.createdAt}, ${quotes.id}) < (${cursor.c}::timestamptz, ${cursor.i}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(quotes.createdAt), desc(quotes.id))
      .limit(query.limit + 1);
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
    await tx.insert(auditLog).values({ ...entry, entity: "quote", metadata: entry.metadata ?? {} });
  }
}
