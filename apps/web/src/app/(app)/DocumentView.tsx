"use client";

import type { Invoice, Quote } from "@nomos/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { api, ApiError } from "@/lib/api";
import { documentTitle, formatDay, statusOf } from "@/lib/documents";
import { formatMoney } from "@/lib/format";
import { DocumentPaper } from "./DocumentPaper";
import { InvoiceFollowUp } from "./InvoiceFollowUp";
import styles from "./Documents.module.css";

type Resource = "invoices" | "quotes";

/**
 * An issued invoice or credit note, or a sent quote: the frozen document, and what can still be done with it.
 * Nothing on it can be edited; an invoice is corrected with a credit note.
 */
export function DocumentView({
  resource,
  companyId,
  timeZone,
  today,
  doc: initial,
}: {
  resource: Resource;
  companyId: string;
  timeZone: string;
  today: string;
  doc: Invoice | Quote;
}) {
  const router = useRouter();
  // Payments and reversals update the invoice in place; everything else reloads the page.
  const [doc, setDoc] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isQuote = resource === "quotes";
  const invoice = isQuote ? null : (doc as Invoice);
  const quote = isQuote ? (doc as Quote) : null;
  const kind = quote ? "quote" : (invoice?.kind ?? "standard");
  const status = statusOf(
    { kind, status: doc.status, overdue: invoice?.overdue ?? false, dueDate: invoice?.dueDate ?? null },
    today,
  );
  const money = (minor: number) => formatMoney(minor, doc.currency);
  const leftToCredit =
    invoice && invoice.kind !== "credit_note" ? invoice.totalMinor - invoice.creditedMinor : 0;

  async function act(name: string, run: () => Promise<void>) {
    setBusy(name);
    setError(null);
    try {
      await run();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  const base = `/companies/${companyId}/${resource}/${doc.id}`;

  return (
    <div className={styles.work}>
      <main className={styles.form}>
        <div className={styles.head}>
          <Link href={`/${resource}`} className={styles.back}>
            ← {isQuote ? "Quotes" : "Invoices"}
          </Link>
          <h1 className={styles.headTitle}>
            {documentTitle(kind)} {doc.number}
          </h1>
          <span className={styles.dot} data-tone={status.tone}>
            {status.label}
          </span>
          <div className={styles.headActions}>
            <a className={styles.pdfLink} href={`/api/v1${base}/pdf`}>
              Download PDF
            </a>
          </div>
        </div>

        {error ? (
          <p role="alert" className={styles.issues}>
            {error}
          </p>
        ) : null}

        <section className={`${styles.card} ${styles.facts}`}>
          <Fact label={doc.vatCharged ? "Total incl. VAT" : "Total"} value={money(doc.totalMinor)} />
          <Fact label="Client" value={doc.client?.name ?? "—"} />
          <Fact label="Issued" value={formatDay(doc.issueDate)} />
          {invoice && invoice.kind !== "credit_note" ? (
            <Fact label="Due" value={formatDay(invoice.dueDate)} />
          ) : null}
          {quote ? <Fact label="Valid until" value={formatDay(quote.validUntil)} /> : null}
          {invoice && invoice.creditedMinor > 0 ? (
            <Fact label="Credited" value={money(invoice.creditedMinor)} />
          ) : null}
        </section>

        {invoice && invoice.kind !== "credit_note" ? (
          <InvoiceFollowUp companyId={companyId} timeZone={timeZone} invoice={invoice} onChange={setDoc} />
        ) : null}

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Next steps</h2>
          <div className={styles.links}>
            {invoice?.kind === "credit_note" && invoice.creditedInvoiceId ? (
              <Link href={`/invoices/${invoice.creditedInvoiceId}`}>
                Corrects invoice {invoice.creditedInvoiceNumber}
              </Link>
            ) : null}
            {invoice?.quoteId ? <Link href={`/quotes/${invoice.quoteId}`}>From a quote</Link> : null}
            {quote?.invoiceId ? (
              <Link href={`/invoices/${quote.invoiceId}`}>See the invoice made from it</Link>
            ) : null}
          </div>
          <div className={styles.actions}>
            {invoice &&
            invoice.kind !== "credit_note" &&
            invoice.status !== "cancelled" &&
            leftToCredit > 0 ? (
              <Button
                variant="secondary"
                disabled={busy !== null}
                onClick={() =>
                  act("credit", async () => {
                    const note = await api<Invoice>(`${base}/credit-notes`, { method: "POST", body: {} });
                    router.push(`/invoices/${note.id}`);
                  })
                }
              >
                {busy === "credit"
                  ? "Preparing…"
                  : invoice.creditedMinor > 0
                    ? `Credit the rest (${money(leftToCredit)})`
                    : "Create a credit note"}
              </Button>
            ) : null}
            {quote?.status === "sent" ? (
              <>
                <Button
                  variant="secondary"
                  disabled={busy !== null}
                  onClick={() =>
                    act("refuse", async () => {
                      await api(`${base}/decision`, { method: "POST", body: { decision: "refused" } });
                      router.refresh();
                    })
                  }
                >
                  Client refused
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy !== null}
                  onClick={() =>
                    act("accept", async () => {
                      await api(`${base}/decision`, { method: "POST", body: { decision: "accepted" } });
                      router.refresh();
                    })
                  }
                >
                  Client accepted
                </Button>
              </>
            ) : null}
            {quote && (quote.status === "sent" || quote.status === "accepted") && !quote.invoiceId ? (
              <DepositButton base={base} disabled={busy !== null} />
            ) : null}
            {quote && (quote.status === "sent" || quote.status === "accepted") && !quote.invoiceId ? (
              <Button
                disabled={busy !== null}
                onClick={() =>
                  act("invoice", async () => {
                    const { invoiceId } = await api<{ invoiceId: string }>(`${base}/invoice`, {
                      method: "POST",
                    });
                    router.push(`/invoices/${invoiceId}`);
                  })
                }
              >
                {busy === "invoice" ? "Preparing…" : "Turn into an invoice"}
              </Button>
            ) : null}
          </div>
          {invoice && invoice.kind !== "credit_note" ? (
            <p className={styles.note}>
              An issued invoice can't be changed. To correct or cancel it, issue a credit note: it gets its
              own number and points back to this invoice.
            </p>
          ) : null}
        </section>
      </main>

      <aside className={styles.desk} aria-label="Document">
        <DocumentPaper
          kind={kind}
          draft={false}
          number={doc.number}
          issueDate={doc.issueDate}
          untilDate={quote ? quote.validUntil : (invoice?.dueDate ?? null)}
          serviceDate={invoice?.serviceDate ?? null}
          creditedNumber={invoice?.creditedInvoiceNumber ?? null}
          company={doc.company}
          client={doc.client}
          lines={doc.lines.map((line) => ({
            key: line.id,
            description: line.description,
            quantity: line.quantity.replace(".", ","),
            unit: line.unit,
            unitPriceMinor: line.unitPriceMinor,
            vatRateBp: line.vatRateBp,
            subtotalMinor: line.subtotalMinor,
          }))}
          totals={doc}
          vatCharged={doc.vatCharged}
          currency={doc.currency}
          mentions={doc.mentions}
          notes={doc.notes}
          terms={quote?.terms ?? null}
          deliveryAddress={invoice?.deliveryAddress ?? null}
          acceptance={quote?.acceptance ?? null}
          deductions={invoice?.depositDeductions ?? []}
        />
      </aside>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.fact}>
      <span className={styles.factLabel}>{label}</span>
      <span className={styles.factValue}>{value}</span>
    </div>
  );
}

/** Asks a deposit on a sent or accepted quote: a share of it, as a deposit invoice draft to check and issue. */
function DepositButton({ base, disabled }: { base: string; disabled: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [percent, setPercent] = useState("30");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <Button variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>
        Ask for a deposit
      </Button>
    );
  }
  async function create() {
    const value = Number(percent.replace(",", "."));
    if (!Number.isFinite(value) || value <= 0 || value > 100) {
      setError("Enter a share between 1 and 100 %");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { invoiceId } = await api<{ invoiceId: string }>(`${base}/deposit`, {
        method: "POST",
        body: { percentBp: Math.round(value * 100) },
      });
      router.push(`/invoices/${invoiceId}`);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }
  return (
    <div className={styles.depositForm}>
      <label className={styles.label}>
        Deposit, % of the quote
        <input
          className={styles.select}
          inputMode="decimal"
          value={percent}
          onChange={(event) => setPercent(event.target.value)}
        />
      </label>
      <Button disabled={busy} onClick={create}>
        {busy ? "Preparing…" : "Create the deposit invoice"}
      </Button>
      {error ? <Alert>{error}</Alert> : null}
    </div>
  );
}
