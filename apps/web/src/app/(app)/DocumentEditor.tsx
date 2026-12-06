"use client";

import {
  type Client,
  type Invoice,
  type LineInput,
  type Product,
  type Quote,
  type ResolvedRules,
  addDays,
  applicableMentions,
  computeTotals,
  quantityToMilli,
} from "@nomos/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { parseAmount } from "@/lib/amount";
import { api, ApiError, type FieldIssue } from "@/lib/api";
import { formatDay, formatDayFr } from "@/lib/documents";
import { formatMoney, formatRate, minorToInput } from "@/lib/format";
import { ClientPicker } from "./ClientPicker";
import { DocumentPaper } from "./DocumentPaper";
import styles from "./Documents.module.css";

type Resource = "invoices" | "quotes";
type Doc = Invoice | Quote;

interface Row {
  key: string;
  description: string;
  quantity: string;
  unit: string | null;
  price: string;
  discountBp: number;
  vatRateBp: number;
}

const QUOTE_VALIDITY_DEFAULT = 30;
let rowSeq = 0;
const nextKey = () => `row-${++rowSeq}`;

function toRows(doc: Doc): Row[] {
  return doc.lines.map((line) => ({
    key: nextKey(),
    description: line.description,
    quantity: line.quantity.replace(".", ","),
    unit: line.unit,
    price: minorToInput(line.unitPriceMinor),
    discountBp: line.discountBp,
    vatRateBp: line.vatRateBp,
  }));
}

/** A row as the API wants it, or why it can't be sent yet. */
function readRow(row: Row): { line: LineInput | null; quantityError?: string; priceError?: string } {
  const quantity = row.quantity.trim().replace(",", ".");
  const milli = quantityToMilli(quantity);
  const price = parseAmount(row.price);
  const quantityError = milli === null ? "Enter a quantity above 0" : undefined;
  const priceError =
    price.kind === "ok" ? undefined : price.kind === "empty" ? "Enter a price" : "Check the price";
  if (quantityError || priceError || price.kind !== "ok") return { line: null, quantityError, priceError };
  return {
    line: {
      description: row.description.trim(),
      quantity,
      unit: row.unit,
      unitPriceMinor: price.cents,
      discountBp: row.discountBp,
      vatRateBp: row.vatRateBp,
    },
  };
}

const ISSUE_LINKS: Record<string, { href: string; label: string }> = {
  company: { href: "/settings/company", label: "Company details" },
  client: { href: "/clients", label: "Clients" },
};

/**
 * Edits a draft quote, invoice or credit note, with the document previewed as it will print. Totals and mentions
 * come from the same shared code as the API, so the preview is what will be issued. Changes save on their own
 * after a short pause; an answer for an older version never overwrites what was typed since.
 */
export function DocumentEditor({
  resource,
  companyId,
  rules,
  today,
  initial,
  products,
}: {
  resource: Resource;
  companyId: string;
  rules: ResolvedRules;
  today: string;
  initial: Doc;
  products: Product[];
}) {
  const router = useRouter();
  const isQuote = resource === "quotes";
  const invoice = isQuote ? null : (initial as Invoice);
  const isCredit = invoice?.kind === "credit_note";
  const kind = isQuote ? "quote" : isCredit ? "credit_note" : "invoice";

  const [doc, setDoc] = useState<Doc>(initial);
  const [rows, setRows] = useState<Row[]>(() => toRows(initial));
  const [clientId, setClientId] = useState(initial.clientId);
  const [clientKind, setClientKind] = useState<Client["kind"] | null>(null);
  const [term, setTerm] = useState<number | null>(
    isQuote ? (initial as Quote).validityDays : (invoice?.paymentTermDays ?? null),
  );
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [terms, setTerms] = useState(isQuote ? ((initial as Quote).terms ?? "") : "");
  const [version, setVersion] = useState(0);
  const [saved, setSaved] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [issueError, setIssueError] = useState<{ message: string; issues: FieldIssue[] } | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inFlight = useRef<Promise<boolean> | null>(null);

  const edit = () => setVersion((v) => v + 1);
  const dirty = version !== saved;

  // The client's kind decides the business-only mentions of the preview.
  useEffect(() => {
    let live = true;
    api<Client>(`/companies/${companyId}/clients/${clientId}`)
      .then((client) => live && setClientKind(client.kind))
      .catch(() => live && setClientKind(null));
    return () => {
      live = false;
    };
  }, [companyId, clientId]);

  const read = useMemo(() => rows.map(readRow), [rows]);
  const valid = read.every((r) => r.line !== null);
  const lines = read.flatMap((r) => (r.line ? [r.line] : []));
  const local = useMemo(() => computeTotals(lines, doc.vatCharged), [lines, doc.vatCharged]);
  // Saved and unchanged: the server's totals, which carry the exact VAT of a closing credit note.
  const totals = dirty ? local : doc;

  const body = useCallback(
    () => ({
      clientId,
      notes,
      lines,
      ...(isQuote ? { validityDays: term, terms } : isCredit ? {} : { paymentTermDays: term }),
    }),
    [clientId, notes, lines, isQuote, isCredit, term, terms],
  );

  const save = useCallback(async (): Promise<boolean> => {
    if (!valid) return false;
    const at = version;
    setSaving(true);
    setSaveError(null);
    const request = (async () => {
      try {
        const next = await api<Doc>(`/companies/${companyId}/${resource}/${doc.id}`, {
          method: "PUT",
          body: body(),
        });
        setDoc(next);
        setSaved((current) => Math.max(current, at));
        return true;
      } catch (caught) {
        setSaveError(caught instanceof ApiError ? caught.message : "Couldn't save. Check your connection.");
        return false;
      } finally {
        setSaving(false);
      }
    })();
    inFlight.current = request;
    return request;
  }, [valid, version, companyId, resource, doc.id, body]);

  // Autosave after a pause in typing.
  useEffect(() => {
    if (!dirty || !valid) return;
    const timer = setTimeout(() => void save(), 900);
    return () => clearTimeout(timer);
  }, [dirty, valid, version, save]);

  function updateRow(key: string, patch: Partial<Row>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    edit();
  }

  function describe(key: string, description: string) {
    const product = products.find((p) => p.name === description);
    const row = rows.find((r) => r.key === key);
    // Picking a product from the suggestions fills an empty price with the catalogue's.
    if (product && row && row.price.trim() === "") {
      updateRow(key, {
        description,
        price: minorToInput(product.unitPriceMinor),
        unit: product.unit,
        vatRateBp: product.vatRateBp,
      });
    } else {
      updateRow(key, { description });
    }
  }

  function addRow() {
    const fallback = rules.vat.rates.find((r) => r.code === rules.vat.defaultRateCode) ?? rules.vat.rates[0];
    setRows((current) => [
      ...current,
      {
        key: nextKey(),
        description: "",
        quantity: "1",
        unit: null,
        price: "",
        discountBp: 0,
        vatRateBp: fallback?.rateBp ?? 0,
      },
    ]);
    edit();
  }

  async function issue() {
    setIssueError(null);
    if (!valid) {
      setIssueError({ message: "Some lines are incomplete.", issues: [] });
      return;
    }
    setIssuing(true);
    try {
      if (inFlight.current) await inFlight.current;
      if (dirty && !(await save())) return;
      const action = isQuote ? "send" : "issue";
      await api(`/companies/${companyId}/${resource}/${doc.id}/${action}`, { method: "POST" });
      router.refresh();
    } catch (caught) {
      setIssueError(
        caught instanceof ApiError
          ? { message: caught.message, issues: caught.issues }
          : { message: "Couldn't issue. Check your connection.", issues: [] },
      );
    } finally {
      setIssuing(false);
    }
  }

  async function remove() {
    try {
      await api(`/companies/${companyId}/${resource}/${doc.id}`, { method: "DELETE" });
      router.push(`/${resource}`);
    } catch (caught) {
      setSaveError(caught instanceof ApiError ? caught.message : "Couldn't delete the draft.");
      setConfirmDelete(false);
    }
  }

  const termChoices = isQuote
    ? [15, 30, 60, 90]
    : [0, 15, 30, 45, 60].filter((d) => rules.payment.maxTermDays === null || d <= rules.payment.maxTermDays);
  const effectiveTerm = term ?? (isQuote ? QUOTE_VALIDITY_DEFAULT : rules.payment.defaultTermDays);
  const untilHint = `${formatDayFr(addDays(today, effectiveTerm))} si émis aujourd'hui`;
  const rates = rules.vat.rates;
  const title = isQuote ? "Draft quote" : isCredit ? "Draft credit note" : "Draft invoice";
  const issueLabel = isQuote ? "Mark as sent" : isCredit ? "Issue credit note" : "Issue invoice";
  const pdfHref = `/api/v1/companies/${companyId}/${resource}/${doc.id}/pdf`;

  return (
    <div className={styles.work}>
      <main className={styles.form}>
        <div className={styles.head}>
          <Link href={`/${resource}`} className={styles.back}>
            ← {isQuote ? "Quotes" : "Invoices"}
          </Link>
          <h1 className={styles.headTitle}>{title}</h1>
          <span className={styles.saving} role="status">
            {saving
              ? "Saving…"
              : dirty
                ? valid
                  ? "Unsaved changes"
                  : "Complete the lines to save"
                : "Saved"}
          </span>
          <div className={styles.headActions}>
            {confirmDelete ? (
              <>
                <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
                  Keep
                </Button>
                <Button variant="secondary" onClick={remove}>
                  Delete draft
                </Button>
              </>
            ) : (
              <Button variant="quiet" onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            )}
            <a className={styles.pdfLink} href={pdfHref}>
              Preview PDF
            </a>
            <Button onClick={issue} disabled={issuing || doc.lines.length + rows.length === 0}>
              {issuing ? "Issuing…" : issueLabel}
            </Button>
          </div>
        </div>

        {issueError ? (
          <div role="alert" className={styles.issues}>
            <strong>{issueError.message}</strong>
            {issueError.issues.length > 0 ? (
              <>
                <ul>
                  {issueError.issues.map((issue) => (
                    <li key={issue.field}>{issue.message}</li>
                  ))}
                </ul>
                <p className={styles.fixLinks}>
                  {[...new Set(issueError.issues.map((issue) => issue.field.split(".")[0] ?? ""))]
                    .map((prefix) => ISSUE_LINKS[prefix])
                    .filter((link) => link !== undefined)
                    .map((link) => (
                      <Link key={link.href} href={link.href}>
                        Complete them in {link.label} →
                      </Link>
                    ))}
                </p>
              </>
            ) : null}
          </div>
        ) : null}
        {saveError ? (
          <p role="alert" className={styles.issues}>
            {saveError}
          </p>
        ) : null}

        <section className={styles.section} aria-labelledby="client-title">
          <h2 id="client-title" className={styles.sectionTitle}>
            Client
          </h2>
          <div className={`${styles.card} ${styles.clientRow}`}>
            <div className={styles.grow}>
              <span className={styles.clientName}>{doc.client?.name ?? "—"}</span>
              <span className={styles.clientMeta}>
                {doc.client?.addressLines.join(", ") || "No address yet"}
              </span>
            </div>
            {isCredit ? (
              <span className={styles.note}>Same client as invoice {invoice?.creditedInvoiceNumber}</span>
            ) : (
              <Button variant="secondary" onClick={() => setPicking(true)}>
                Change
              </Button>
            )}
          </div>
        </section>

        {isCredit ? null : (
          <section className={styles.row2}>
            <label className={styles.label}>
              {isQuote ? "Valid for" : "Payment due"}
              <select
                className={styles.select}
                value={term === null ? "" : String(term)}
                onChange={(event) => {
                  setTerm(event.target.value === "" ? null : Number(event.target.value));
                  edit();
                }}
              >
                <option value="">
                  {isQuote
                    ? `${QUOTE_VALIDITY_DEFAULT} days (default)`
                    : `${rules.payment.defaultTermDays} days (default)`}
                </option>
                {termChoices.map((days) => (
                  <option key={days} value={days}>
                    {days === 0 ? "On receipt" : `${days} days`}
                  </option>
                ))}
              </select>
            </label>
            <div className={styles.label}>
              {isQuote ? "Valid until" : "Due date"}
              <span className={`${styles.note} ${styles.inlineValue}`}>
                {formatDay(addDays(today, effectiveTerm))} if issued today
              </span>
            </div>
          </section>
        )}

        <section className={styles.section} aria-labelledby="lines-title">
          <h2 id="lines-title" className={styles.sectionTitle}>
            Lines
          </h2>
          {!doc.vatCharged ? (
            <p className={styles.note}>
              VAT isn't charged under your regime: these lines are issued without VAT, and the exemption
              mention is printed.
            </p>
          ) : null}
          <div className={styles.lines}>
            {rows.length > 0 ? (
              <div className={styles.lineHead} data-no-vat={!doc.vatCharged} aria-hidden="true">
                <span>Description</span>
                <span>Qty</span>
                <span>Price{doc.vatCharged ? " excl. VAT" : ""}</span>
                {doc.vatCharged ? <span>VAT</span> : null}
                <span className={styles.amount}>Amount</span>
                <span />
              </div>
            ) : null}
            <datalist id="catalog-products">
              {products.map((p) => (
                <option key={p.id} value={p.name} />
              ))}
            </datalist>
            {rows.map((row, index) => {
              const state = read[index];
              const amount = state?.line ? local.lines[lines.indexOf(state.line)]?.subtotalMinor : undefined;
              const n = index + 1;
              return (
                <div key={row.key} className={styles.line} data-no-vat={!doc.vatCharged}>
                  <div className={styles.cell}>
                    <input
                      aria-label={`Line ${n} description`}
                      list="catalog-products"
                      value={row.description}
                      maxLength={500}
                      placeholder="What did you sell?"
                      onChange={(event) => describe(row.key, event.target.value)}
                    />
                  </div>
                  <div className={styles.cell}>
                    <input
                      aria-label={`Line ${n} quantity`}
                      inputMode="decimal"
                      value={row.quantity}
                      aria-invalid={state?.quantityError ? true : undefined}
                      title={state?.quantityError}
                      onChange={(event) => updateRow(row.key, { quantity: event.target.value })}
                    />
                  </div>
                  <div className={styles.cell}>
                    <input
                      aria-label={`Line ${n} unit price`}
                      inputMode="decimal"
                      value={row.price}
                      placeholder="0,00"
                      aria-invalid={state?.priceError && row.price !== "" ? true : undefined}
                      title={state?.priceError}
                      onChange={(event) => updateRow(row.key, { price: event.target.value })}
                    />
                  </div>
                  {doc.vatCharged ? (
                    <div className={styles.cell}>
                      <select
                        aria-label={`Line ${n} VAT rate`}
                        value={row.vatRateBp}
                        onChange={(event) => updateRow(row.key, { vatRateBp: Number(event.target.value) })}
                      >
                        {rates.some((r) => r.rateBp === row.vatRateBp) ? null : (
                          <option value={row.vatRateBp}>{formatRate(row.vatRateBp)}</option>
                        )}
                        {rates.map((rate) => (
                          <option key={rate.code} value={rate.rateBp}>
                            {formatRate(rate.rateBp)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                  <span className={styles.amount}>
                    {amount === undefined ? "—" : formatMoney(amount, doc.currency)}
                  </span>
                  <button
                    type="button"
                    className={styles.remove}
                    aria-label={`Remove line ${n}`}
                    onClick={() => {
                      setRows((current) => current.filter((r) => r.key !== row.key));
                      edit();
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                      <path
                        d="M3 3l8 8m0-8l-8 8"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                </div>
              );
            })}
            <button type="button" className={styles.addLine} onClick={addRow}>
              + Add a line
            </button>
          </div>
        </section>

        <section className={styles.section}>
          <label className={styles.label}>
            Notes printed on the document
            <textarea
              className={styles.textarea}
              value={notes}
              maxLength={2000}
              placeholder="Bank details, a thank-you, the project reference…"
              onChange={(event) => {
                setNotes(event.target.value);
                edit();
              }}
            />
          </label>
          {isQuote ? (
            <label className={styles.label}>
              Terms
              <textarea
                className={styles.textarea}
                value={terms}
                maxLength={2000}
                placeholder="Deposit, delivery time, conditions of acceptance…"
                onChange={(event) => {
                  setTerms(event.target.value);
                  edit();
                }}
              />
            </label>
          ) : null}
        </section>
      </main>

      <aside className={styles.desk} aria-label="Preview">
        <DocumentPaper
          kind={isQuote ? "quote" : (invoice?.kind ?? "standard")}
          draft
          number={null}
          issueDate={null}
          untilDate={null}
          untilHint={untilHint}
          creditedNumber={invoice?.creditedInvoiceNumber ?? null}
          company={doc.company}
          client={doc.client}
          lines={rows.map((row, index) => {
            const state = read[index];
            const amount = state?.line ? local.lines[lines.indexOf(state.line)]?.subtotalMinor : undefined;
            return {
              key: row.key,
              description: row.description,
              quantity: row.quantity,
              unit: row.unit,
              unitPriceMinor: state?.line?.unitPriceMinor ?? null,
              vatRateBp: row.vatRateBp,
              subtotalMinor: amount ?? null,
            };
          })}
          totals={totals}
          vatCharged={doc.vatCharged}
          currency={doc.currency}
          mentions={clientKind ? applicableMentions(rules.mentions, kind, clientKind) : []}
          notes={notes || null}
          terms={isQuote ? terms || null : null}
        />
      </aside>

      {picking ? (
        <ClientPicker
          companyId={companyId}
          title="Change client"
          onPick={(client) => {
            setClientId(client.id);
            setClientKind(client.kind);
            setPicking(false);
            edit();
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </div>
  );
}
