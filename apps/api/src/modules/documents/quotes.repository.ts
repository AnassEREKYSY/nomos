import { Injectable, NotFoundException } from "@nestjs/common";
import { type DocumentListQuery } from "@nomos/shared";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { containsPattern } from "../../common/pagination.js";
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

  async update(tx: Transaction, companyId: string, id: string, values: Partial<typeof quotes.$inferInsert>) {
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
      .where(and(eq(invoices.companyId, companyId), eq(invoices.quoteId, quoteId)))
      .limit(1);
    return row?.id ?? null;
  }

  list(
    tx: Transaction,
    companyId: string,
    query: DocumentListQuery,
    cursor: { c: string; i: string } | null,
  ) {
    const clientName = sql<string>`coalesce(${quotes.clientSnapshot} ->> 'name', ${clients.name})`;
    const statuses = query.status?.split(",").filter(Boolean) as QuoteRow["status"][] | undefined;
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
          statuses?.length ? inArray(quotes.status, statuses) : undefined,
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
