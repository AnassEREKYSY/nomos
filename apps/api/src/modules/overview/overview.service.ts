import { Inject, Injectable } from "@nestjs/common";
import { type Overview } from "@nomos/shared";
import { sql } from "drizzle-orm";
import { type DatabaseHandle, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { type Scope } from "../catalog/scope.js";
import { DocumentContext } from "../documents/document-context.js";

const n = (value: unknown) => Number(value ?? 0);

/**
 * The numbers on the home dashboard. Computed in SQL inside the company's tenant context, from the same rows the
 * documents use: what is owed is total − issued credit notes − payments, as everywhere else.
 */
@Injectable()
export class OverviewService {
  constructor(
    @Inject(DATABASE) private readonly db: DatabaseHandle,
    private readonly context: DocumentContext,
  ) {}

  get(scope: Scope): Promise<Overview> {
    return withTenant(this.db.db, scope, async (tx) => {
      const { company, today, rules } = await this.context.forIssue(tx, scope.companyId);
      const year = Number(today.slice(0, 4));
      const from = `${year}-01-01`;
      const to = `${year + 1}-01-01`;

      const byMonth = await tx.execute<{ month: number; total: string }>(sql`
        SELECT extract(month FROM paid_on)::int AS month, sum(amount_minor) AS total
        FROM payments
        WHERE company_id = ${scope.companyId} AND paid_on >= ${from}::date AND paid_on < ${to}::date
        GROUP BY 1`);
      const cashInByMonth = Array.from({ length: 12 }, () => 0);
      for (const row of byMonth.rows) cashInByMonth[row.month - 1] = n(row.total);
      const cashInMinor = cashInByMonth.reduce((a, b) => a + b, 0);

      const [invoiced] = (
        await tx.execute<{ total: string }>(sql`
          SELECT coalesce(sum(CASE WHEN kind = 'credit_note' THEN -subtotal_minor ELSE subtotal_minor END), 0) AS total
          FROM invoices
          WHERE company_id = ${scope.companyId} AND status <> 'draft'
            AND issue_date >= ${from}::date AND issue_date < ${to}::date`)
      ).rows;

      // What is owed per open invoice, with its issued credit notes.
      const open = await tx.execute<{
        id: string;
        number: string;
        client_name: string;
        due_date: string | null;
        due: string;
      }>(sql`
        SELECT i.id, i.number, i.client_snapshot ->> 'name' AS client_name, i.due_date::text AS due_date,
               i.total_minor - i.amount_paid_minor - coalesce((
                 SELECT sum(c.total_minor) FROM invoices c
                 WHERE c.company_id = i.company_id AND c.credited_invoice_id = i.id AND c.status <> 'draft'
               ), 0) AS due
        FROM invoices i
        WHERE i.company_id = ${scope.companyId} AND i.kind <> 'credit_note'
          AND i.status IN ('issued', 'partially_paid')`);
      const rows = open.rows.map((r) => ({ ...r, due: Math.max(0, n(r.due)) })).filter((r) => r.due > 0);
      const overdue = rows
        .filter((r) => r.due_date !== null && r.due_date < today)
        .map((r) => ({
          id: r.id,
          number: r.number,
          clientName: r.client_name ?? "",
          dueDate: r.due_date as string,
          daysLate: Math.round((Date.parse(today) - Date.parse(r.due_date as string)) / 86_400_000),
          amountDueMinor: r.due,
        }))
        .sort((a, b) => b.daysLate - a.daysLate || b.amountDueMinor - a.amountDueMinor);

      return {
        year,
        today,
        currency: company.currency,
        cashInMinor,
        cashInByMonth,
        invoicedMinor: n(invoiced?.total),
        unpaidMinor: rows.reduce((sum, r) => sum + r.due, 0),
        overdueMinor: overdue.reduce((sum, r) => sum + r.amountDueMinor, 0),
        overdueCount: overdue.length,
        overdueInvoices: overdue.slice(0, 5),
        thresholds: rules.thresholds.map((t) => ({
          key: t.key,
          label: t.label,
          amountMinor: t.amountMinor,
          warnAtBp: t.warnAtBp,
          currentMinor: cashInMinor,
        })),
      };
    });
  }
}
