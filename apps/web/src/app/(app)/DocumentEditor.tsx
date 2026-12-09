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
  deductDeposits,
  type DeliveryAddress,
  type OperationCategory,
  operationCategoryMention,
  computeTotals,
  quantityToMilli,
} from "@nomos/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
interface RowState {
  line: LineInput | null;
  descriptionError?: string;
  quantityError?: string;
  priceError?: string;
}

function readRow(row: Row): RowState {
  const quantity = row.quantity.trim().replace(",", ".");
  const descriptionError = row.description.trim() === "" ? "Describe the line" : undefined;
  const milli = quantityToMilli(quantity);
  const price = parseAmount(row.price);
  const quantityError = milli === null ? "Enter a quantity above 0" : undefined;
  const priceError =
    price.kind === "ok" ? undefined : price.kind === "empty" ? "Enter a price" : "Check the price";
  if (descriptionError || quantityError || priceError || price.kind !== "ok") {
    return { line: null, descriptionError, quantityError, priceError };
  }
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
  const [serviceDate, setServiceDate] = useState(invoice?.serviceDate ?? "");
  const [category, setCategory] = useState<OperationCategory | "">(invoice?.operationCategory ?? "");
  const [delivery, setDelivery] = useState<DeliveryAddress | null>(invoice?.deliveryAddress ?? null);
  /** The draft version the server last confirmed: sent as If-Match, so a save never overwrites a newer one. */
  const versionToken = useRef(initial.version);
  const [conflict, setConflict] = useState(false);
  const [term, setTerm] = useState<number | null>(
    isQuote ? (initial as Quote).validityDays : (invoice?.paymentTermDays ?? null),
  );
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [terms, setTerms] = useState(isQuote ? ((initial as Quote).terms ?? "") : "");
  const [version, setVersion] = useState(0);
  const [saved, setSaved] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The API's errors for a line field, as "index.field", until the next edit. */
  const [serverIssues, setServerIssues] = useState<Record<string, string>>({});
  /** Rows whose errors are shown: left once, or every row after an attempt to issue. */
  const [shown, setShown] = useState<Set<string>>(() => new Set());
  const [issueError, setIssueError] = useState<{ message: string; issues: FieldIssue[] } | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const summary = useRef<HTMLDivElement>(null);

  // Saving reads the latest edits from refs, never from a render's closure, and runs one request at a time:
  // the server always ends with the last version typed, in the order it was typed.
  const versionRef = useRef(0);
  const savedRef = useRef(0);
  const running = useRef<Promise<boolean> | null>(null);
  const latest = useRef<{ body: unknown; valid: boolean }>({ body: null, valid: false });
  const rowsRef = useRef(rows);

  const edit = () => {
    versionRef.current += 1;
    setVersion(versionRef.current);
    setServerIssues({});
  };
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
  const lines = useMemo(() => read.flatMap((r) => (r.line ? [r.line] : [])), [read]);
  const local = useMemo(() => computeTotals(lines, doc.vatCharged), [lines, doc.vatCharged]);
  // Saved and unchanged: the server's totals, which carry the exact VAT of a closing credit note.
  const totals = dirty ? local : doc;

  useLayoutEffect(() => {
    rowsRef.current = rows;
    latest.current = {
      valid,
      body: {
        clientId,
        notes,
        lines,
        ...(isQuote
          ? { validityDays: term, terms }
          : isCredit
            ? {}
            : {
                paymentTermDays: term,
                serviceDate: serviceDate || null,
                operationCategory: category || null,
                // Only goods are delivered: a services invoice carries no delivery address.
                deliveryAddress: category === "services" ? null : delivery,
              }),
      },
    };
  });

  /**
   * Saves until the server has the latest version, or a save fails. A save already running is awaited, then the
   * edits typed meanwhile go out in one more request.
   */
  const saveLatest = useCallback(async (): Promise<boolean> => {
    for (;;) {
      if (running.current) {
        await running.current;
        continue;
      }
      const at = versionRef.current;
      if (savedRef.current >= at) return true;
      const { body, valid: ready } = latest.current;
      if (!ready) return false;
      setSaving(true);
      setSaveError(null);
      const request = (async () => {
        try {
          const next = await api<Doc>(`/companies/${companyId}/${resource}/${doc.id}`, {
            method: "PUT",
            body,
            headers: { "if-match": `"${versionToken.current}"` },
          });
          versionToken.current = next.version;
          savedRef.current = at;
          setSaved(at);
          setDoc(next);
          return true;
        } catch (caught) {
          if (caught instanceof ApiError && caught.status === 409) {
            // Changed in another tab or by a colleague: never overwrite their work.
            setConflict(true);
            setSaveError(null);
          } else if (caught instanceof ApiError) {
            const byField: Record<string, string> = {};
            for (const issue of caught.issues) {
              const match = /^lines\.(\d+)\.(\w+)$/.exec(issue.field);
              if (match) byField[`${match[1]}.${match[2]}`] = issue.message;
            }
            setServerIssues(byField);
            setShown(new Set(rowsRef.current.map((row) => row.key)));
            setSaveError(
              Object.keys(byField).length > 0
                ? "Some lines can't be saved: see the messages below them."
                : caught.message,
            );
          } else {
            setSaveError("Couldn't save. Check your connection.");
          }
          return false;
        } finally {
          running.current = null;
          setSaving(false);
        }
      })();
      running.current = request;
      if (!(await request)) return false;
    }
  }, [companyId, resource, doc.id]);

  // Autosave after a pause in typing.
  useEffect(() => {
    if (!dirty || !valid || conflict) return;
    const timer = setTimeout(() => void saveLatest(), 900);
    return () => clearTimeout(timer);
  }, [dirty, valid, version, saveLatest, conflict]);

  // Leaving with edits not yet on the server asks first.
  useEffect(() => {
    // After a conflict the edits can't be saved: the Reload button must not ask "Leave site?" first.
    if (!dirty || conflict) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, conflict]);

  // A refused issue moves focus to the summary of what is wrong.
  useEffect(() => {
    if (issueError) summary.current?.focus();
  }, [issueError]);

  function updateRow(key: string, patch: Partial<Row>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    edit();
  }

  function reveal(key: string) {
    setShown((current) => (current.has(key) ? current : new Set(current).add(key)));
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
      setShown(new Set(rows.map((row) => row.key)));
      setIssueError({ message: "Some lines are incomplete: see the messages below them.", issues: [] });
      return;
    }
    // The form is disabled from here: no edit can slip in between the last save and the issue.
    setIssuing(true);
    try {
      if (!(await saveLatest()) || savedRef.current !== versionRef.current) {
        setIssueError({ message: "Your last changes couldn't be saved, so nothing was issued.", issues: [] });
        return;
      }
      const action = isQuote ? "send" : "issue";
      await api(`/companies/${companyId}/${resource}/${doc.id}/${action}`, { method: "POST" });
      router.refresh();
    } catch (caught) {
      // Already issued from another tab: show what is there now.
      if (caught instanceof ApiError && caught.status === 409) router.refresh();
      setIssueError(
        caught instanceof ApiError
          ? { message: caught.message, issues: caught.issues }
          : { message: "Couldn't issue. Check your connection.", issues: [] },
      );
    } finally {
      setIssuing(false);
    }
  }

  async function openPdf() {
    // The PDF is rendered from what the server has: save first, so it shows what is on screen.
    if (await saveLatest()) window.location.assign(pdfHref);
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
              <Button variant="quiet" onClick={() => setConfirmDelete(true)} disabled={issuing}>
                Delete
              </Button>
            )}
            <button type="button" className={styles.pdfLink} onClick={openPdf} disabled={issuing}>
              Preview PDF
            </button>
            <Button onClick={issue} disabled={issuing || conflict || doc.lines.length + rows.length === 0}>
              {issuing ? "Issuing…" : issueLabel}
            </Button>
          </div>
        </div>

        {issueError ? (
          <div role="alert" className={styles.issues} ref={summary} tabIndex={-1}>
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
        {conflict ? (
          <div role="alert" className={styles.issues}>
            <strong>This draft was changed somewhere else</strong>
            <p>
              Another tab or a colleague saved a newer version. Your last edits weren’t saved, so nothing of
              theirs is overwritten. Reload to see their version, then make your change again.
            </p>
            <Button variant="secondary" onClick={() => window.location.reload()}>
              Reload the draft
            </Button>
          </div>
        ) : saveError ? (
          <p role="alert" className={styles.issues}>
            {saveError}
          </p>
        ) : null}

        {/* After a conflict the draft is read-only: typing on would only pile up edits that can't be saved. */}
        <fieldset className={styles.fieldset} disabled={issuing || conflict}>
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

          {isQuote || isCredit ? null : (
            <section className={styles.row2}>
              <label className={styles.label}>
                {invoice?.kind === "deposit" ? "Date the deposit was paid" : "Delivery or service date"}
                <input
                  type="date"
                  className={styles.select}
                  value={serviceDate}
                  onChange={(event) => {
                    setServiceDate(event.target.value);
                    edit();
                  }}
                />
              </label>
              <p className={`${styles.note} ${styles.inlineValue}`}>
                Leave it empty when it's the day you issue the invoice. Printed on the invoice when it
                differs.
              </p>
            </section>
          )}

          {isQuote || isCredit || !rules.documents.operationCategories ? null : (
            <section className={styles.row2}>
              <label className={styles.label}>
                What this invoice bills
                <select
                  className={styles.select}
                  value={category}
                  onChange={(event) => {
                    setCategory(event.target.value as OperationCategory | "");
                    edit();
                  }}
                >
                  <option value="">Choose…</option>
                  <option value="services">Services</option>
                  <option value="goods">Goods</option>
                  <option value="mixed">Goods and services</option>
                </select>
              </label>
              <p className={`${styles.note} ${styles.inlineValue}`}>
                Printed on the invoice: a mandatory mention since 1 September 2026.
              </p>
            </section>
          )}

          {isQuote || isCredit || (category !== "goods" && category !== "mixed") ? null : (
            <section className={styles.section}>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={delivery !== null}
                  onChange={(event) => {
                    setDelivery(
                      event.target.checked
                        ? { addressLine1: "", postalCode: "", city: "", countryCode: "FR" }
                        : null,
                    );
                    edit();
                  }}
                />
                <span>Goods delivered to another address than the client’s</span>
              </label>
              {delivery ? (
                <div className={styles.row2}>
                  {(
                    [
                      ["addressLine1", "Street"],
                      ["postalCode", "Postal code"],
                      ["city", "City"],
                      ["countryCode", "Country code"],
                    ] as const
                  ).map(([field, label]) => (
                    <label key={field} className={styles.label}>
                      {label}
                      <input
                        className={styles.select}
                        value={delivery[field] ?? ""}
                        maxLength={field === "countryCode" ? 2 : 200}
                        onChange={(event) => {
                          const value =
                            field === "countryCode" ? event.target.value.toUpperCase() : event.target.value;
                          setDelivery({ ...delivery, [field]: value });
                          edit();
                        }}
                      />
                    </label>
                  ))}
                </div>
              ) : null}
            </section>
          )}

          {invoice?.kind === "deposit" ? (
            <p className={styles.note}>
              A deposit’s amount comes from its quote. To change it, delete this draft and ask for another
              deposit from the quote.
            </p>
          ) : null}
          <fieldset className={styles.plainFieldset} disabled={invoice?.kind === "deposit"}>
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
                  const amount = state?.line
                    ? local.lines[lines.indexOf(state.line)]?.subtotalMinor
                    : undefined;
                  const n = index + 1;
                  // Client checks once the row was left (or after an attempt to issue); the API's checks always.
                  const visible = shown.has(row.key);
                  const errors = {
                    description:
                      (visible ? state?.descriptionError : undefined) ?? serverIssues[`${index}.description`],
                    quantity:
                      (visible ? state?.quantityError : undefined) ?? serverIssues[`${index}.quantity`],
                    price:
                      (visible ? state?.priceError : undefined) ?? serverIssues[`${index}.unitPriceMinor`],
                  };
                  const messages = [errors.description, errors.quantity, errors.price].filter(Boolean);
                  const errorId = `${row.key}-error`;
                  const fieldProps = (error: string | undefined) => ({
                    "aria-invalid": error ? true : undefined,
                    "aria-describedby": error ? errorId : undefined,
                    onBlur: () => reveal(row.key),
                  });
                  return (
                    <div key={row.key} className={styles.line} data-no-vat={!doc.vatCharged}>
                      <div className={styles.cell}>
                        <input
                          aria-label={`Line ${n} description`}
                          list="catalog-products"
                          value={row.description}
                          maxLength={500}
                          placeholder="What did you sell?"
                          {...fieldProps(errors.description)}
                          onChange={(event) => describe(row.key, event.target.value)}
                        />
                      </div>
                      <div className={styles.cell}>
                        <input
                          aria-label={`Line ${n} quantity`}
                          inputMode="decimal"
                          value={row.quantity}
                          {...fieldProps(errors.quantity)}
                          onChange={(event) => updateRow(row.key, { quantity: event.target.value })}
                        />
                      </div>
                      <div className={styles.cell}>
                        <input
                          aria-label={`Line ${n} unit price`}
                          inputMode="decimal"
                          value={row.price}
                          placeholder="0,00"
                          {...fieldProps(errors.price)}
                          onChange={(event) => updateRow(row.key, { price: event.target.value })}
                        />
                      </div>
                      {doc.vatCharged ? (
                        <div className={styles.cell}>
                          <select
                            aria-label={`Line ${n} VAT rate`}
                            value={row.vatRateBp}
                            onChange={(event) =>
                              updateRow(row.key, { vatRateBp: Number(event.target.value) })
                            }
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
                      {messages.length > 0 ? (
                        <p id={errorId} className={styles.lineError}>
                          {messages.join(" · ")}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
                <button type="button" className={styles.addLine} onClick={addRow}>
                  + Add a line
                </button>
              </div>
            </section>
          </fieldset>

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
        </fieldset>
      </main>

      <aside className={styles.desk} aria-label="Preview">
        <DocumentPaper
          kind={isQuote ? "quote" : (invoice?.kind ?? "standard")}
          draft
          number={null}
          issueDate={null}
          untilDate={null}
          untilHint={untilHint}
          serviceDate={isQuote || isCredit ? null : serviceDate || null}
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
          totals={
            // The saved totals already have the deposits deducted; edits not saved yet are deducted here.
            dirty && invoice && invoice.depositDeductions.length > 0
              ? (deductDeposits(local, invoice.depositDeductions) ?? local)
              : totals
          }
          vatCharged={doc.vatCharged}
          currency={doc.currency}
          mentions={
            clientKind
              ? [
                  ...(kind === "invoice" && category
                    ? [operationCategoryMention(rules.documents.operationCategories, category)].filter(
                        (m): m is { key: string; text: string } => m !== null,
                      )
                    : []),
                  ...applicableMentions(rules.mentions, kind, clientKind),
                ]
              : []
          }
          deliveryAddress={isQuote || isCredit || category === "services" ? null : delivery}
          acceptance={isQuote ? rules.documents.quoteAcceptance : null}
          deductions={invoice?.depositDeductions ?? []}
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
