import { sql } from "drizzle-orm";
import { type Transaction } from "./client.js";

export type SequencedDocument = "quote" | "invoice" | "credit_note";

/**
 * Takes the next number of a gapless sequence for the transaction's tenant (set by withTenant).
 * The company comes from the tenant context, never from a parameter, so it cannot be mismatched.
 * The row lock taken by ON CONFLICT ... DO UPDATE serialises concurrent issuers of the same company,
 * and a rollback returns the number, so no gap and no duplicate are possible.
 */
export async function nextSequenceValue(
  tx: Transaction,
  kind: SequencedDocument,
  periodKey: string,
): Promise<number> {
  const result = await tx.execute<{ value: number }>(sql`
    INSERT INTO document_sequences (company_id, kind, period_key, next_value)
    VALUES (app_current_company(), ${kind}, ${periodKey}, 2)
    ON CONFLICT (company_id, kind, period_key)
    DO UPDATE SET next_value = document_sequences.next_value + 1
    RETURNING next_value - 1 AS value
  `);
  const value = result.rows[0]?.value;
  if (value === undefined) throw new Error("Sequence allocation returned no row");
  return Number(value);
}
