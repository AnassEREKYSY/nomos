import type { Overview } from "@nomos/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentCompany } from "@/lib/current-company";
import { formatDay } from "@/lib/documents";
import { formatMoney } from "@/lib/format";
import { adviceView } from "@/lib/structure-advice";
import { serverGet } from "@/lib/server-api";
import page from "../Page.module.css";
import styles from "./Home.module.css";

export const metadata: Metadata = { title: "Home · Nomos" };

const MONTHS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

/** Where the money stands: what came in this year, what is still owed, what is late, and the ceilings to watch. */
export default async function HomePage() {
  const { company } = await currentCompany();
  const overview = await serverGet<Overview>(`/companies/${company.id}/overview`);
  if (!overview) redirect("/sign-in");
  const money = (minor: number) => formatMoney(minor, overview.currency);
  const month = Number(overview.today.slice(5, 7));
  const peak = Math.max(...overview.cashInByMonth, 1);

  return (
    <main className={page.page}>
      <div className={page.top}>
        <h1 className={page.title}>Home</h1>
      </div>

      {overview.advice.length > 0 ? (
        <section className={styles.advice} aria-label="Your structure">
          {overview.advice.map((item) => {
            const view = adviceView(item, money);
            return (
              <div key={item.kind} className={styles.adviceItem} data-tone={view.tone}>
                <div>
                  <h2 className={styles.adviceTitle}>{view.title}</h2>
                  <p className={styles.adviceBody}>{view.body}</p>
                </div>
                {view.cta && company.role !== "member" ? (
                  <Link href={view.cta.href} className={styles.adviceLink}>
                    {view.cta.label} →
                  </Link>
                ) : null}
              </div>
            );
          })}
        </section>
      ) : null}

      <section className={styles.kpis} aria-label="Key figures">
        <div className={styles.kpi}>
          <span className={styles.kpiLabel}>Cash in, {overview.year}</span>
          <span className={styles.kpiValue}>{money(overview.cashInMinor)}</span>
          <span className={styles.kpiNote}>Payments recorded this year</span>
        </div>
        <div className={styles.kpi}>
          <span className={styles.kpiLabel}>Invoiced, {overview.year}</span>
          <span className={styles.kpiValue}>{money(overview.invoicedMinor)}</span>
          <span className={styles.kpiNote}>Before VAT, credit notes deducted</span>
        </div>
        <div className={styles.kpi}>
          <span className={styles.kpiLabel}>Still owed</span>
          <span className={styles.kpiValue}>{money(overview.unpaidMinor)}</span>
          <span className={styles.kpiNote}>On issued invoices</span>
        </div>
        <div className={styles.kpi} data-tone={overview.overdueCount > 0 ? "danger" : undefined}>
          <span className={styles.kpiLabel}>Overdue</span>
          <span className={styles.kpiValue}>{money(overview.overdueMinor)}</span>
          <span className={styles.kpiNote}>
            {overview.overdueCount === 0
              ? "Nothing late"
              : `${overview.overdueCount} invoice${overview.overdueCount > 1 ? "s" : ""} past due`}
          </span>
        </div>
      </section>

      <div className={styles.grid}>
        <section className={styles.card} aria-labelledby="cash-title">
          <div>
            <h2 id="cash-title" className={styles.cardTitle}>
              Cash in, month by month
            </h2>
            <p className={styles.cardSub}>{overview.year}, from the payments you recorded</p>
          </div>
          <div
            className={styles.bars}
            role="img"
            aria-label={overview.cashInByMonth.map((value, i) => `${MONTHS[i]}: ${money(value)}`).join(", ")}
          >
            {overview.cashInByMonth.map((value, i) => (
              <div key={i} className={styles.bar} data-current={i + 1 === month}>
                <svg
                  width="100%"
                  height="130"
                  viewBox="0 0 28 130"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <rect
                    x="0"
                    y={130 - Math.max(2, Math.round((value / peak) * 130))}
                    width="28"
                    height={Math.max(2, Math.round((value / peak) * 130))}
                    rx="4"
                    className={styles.barFill}
                  />
                </svg>
                <span className={styles.barLabel}>{MONTHS[i]}</span>
              </div>
            ))}
          </div>
        </section>

        <section className={styles.card} aria-labelledby="late-title">
          <div>
            <h2 id="late-title" className={styles.cardTitle}>
              Overdue
            </h2>
            <p className={styles.cardSub}>Most late first</p>
          </div>
          {overview.overdueInvoices.length === 0 ? (
            <p className={styles.calm}>No invoice is past its due date.</p>
          ) : (
            <ul className={styles.overdue}>
              {overview.overdueInvoices.map((invoice) => (
                <li key={invoice.id}>
                  <div className={styles.overdueWho}>
                    <Link href={`/invoices/${invoice.id}`} className={styles.overdueNumber}>
                      {invoice.number} · {invoice.clientName}
                    </Link>
                    <span className={styles.overdueMeta}>
                      {invoice.daysLate} day{invoice.daysLate > 1 ? "s" : ""} late · due{" "}
                      {formatDay(invoice.dueDate)}
                    </span>
                  </div>
                  <span className={styles.overdueAmount}>{money(invoice.amountDueMinor)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {overview.thresholds.length > 0 ? (
        <section className={styles.card} aria-labelledby="ceilings-title">
          <div>
            <h2 id="ceilings-title" className={styles.cardTitle}>
              Ceilings to watch
            </h2>
            <p className={styles.cardSub}>
              Against the payments recorded in {overview.year}, before VAT. An estimate to keep an eye on, not
              a tax statement.
            </p>
          </div>
          <div className={styles.gauges}>
            {overview.thresholds.map((t) => {
              const share = t.amountMinor > 0 ? t.currentMinor / t.amountMinor : 0;
              const state = share >= 1 ? "over" : share * 10_000 >= t.warnAtBp ? "warn" : "ok";
              const width = Math.min(100, Math.round(share * 100));
              return (
                <div key={t.key} className={styles.gauge} data-state={state}>
                  <div className={styles.gaugeHead}>
                    <span className={styles.gaugeName}>{t.label}</span>
                    <span className={styles.gaugeNumbers}>
                      {money(t.currentMinor)} of {money(t.amountMinor)}
                    </span>
                  </div>
                  <svg
                    className={styles.track}
                    width="100%"
                    height="8"
                    viewBox="0 0 100 8"
                    preserveAspectRatio="none"
                    role="img"
                    aria-label={`${width}% of the ceiling`}
                  >
                    <rect x="0" y="0" width={Math.max(width, 1)} height="8" rx="4" className={styles.fill} />
                  </svg>
                  {state !== "ok" ? (
                    <span className={styles.gaugeNote}>
                      {state === "over"
                        ? "Past this ceiling: see what it changes above, and check with your accountant."
                        : `${width}% of the way: worth planning ahead.`}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </main>
  );
}
