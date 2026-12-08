"use client";

import { type Invoice, type PaymentMethod, type Reminder, todayIn } from "@nomos/shared";
import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/Button";
import { parseAmount } from "@/lib/amount";
import { api, ApiError } from "@/lib/api";
import { formatDay } from "@/lib/documents";
import { formatMoney, minorToInput } from "@/lib/format";
import styles from "./Documents.module.css";

const METHODS: Record<PaymentMethod, string> = {
  bank_transfer: "Bank transfer",
  card: "Card",
  cash: "Cash",
  cheque: "Cheque",
  other: "Other",
};

const STATUS: Record<Reminder["status"], { label: string; tone: string }> = {
  sent: { label: "Sent", tone: "success" },
  sending: { label: "Sending", tone: "accent" },
  failed: { label: "Failed", tone: "danger" },
  not_sent: { label: "Not sent", tone: "muted" },
};

/**
 * What happens after an invoice is issued: the payments received and the reminders sent. A payment is never
 * deleted; one recorded by mistake is reversed, with a reason, and stays in the list.
 */
export function InvoiceFollowUp({
  companyId,
  timeZone,
  invoice,
  onChange,
}: {
  companyId: string;
  timeZone: string;
  invoice: Invoice;
  onChange: (next: Invoice) => void;
}) {
  const base = `/companies/${companyId}/invoices/${invoice.id}`;
  const money = (minor: number) => formatMoney(minor, invoice.currency);
  const today = todayIn(timeZone);
  const open = invoice.status === "issued" || invoice.status === "partially_paid";

  const [recording, setRecording] = useState(false);
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState<PaymentMethod>("bank_transfer");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<ApiError | string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [reverseError, setReverseError] = useState<string | null>(null);

  const [reminders, setReminders] = useState<Reminder[] | null>(null);
  const [reminderError, setReminderError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let live = true;
    api<Reminder[]>(`${base}/reminders`)
      .then((rows) => live && setReminders(rows))
      .catch(() => live && setReminders([]));
    return () => {
      live = false;
    };
  }, [base]);

  function startRecording() {
    setAmount(minorToInput(invoice.amountDueMinor));
    setPaidOn(today);
    setReference("");
    setError(null);
    setRecording(true);
  }

  async function record(event: FormEvent) {
    event.preventDefault();
    const parsed = parseAmount(amount);
    if (parsed.kind !== "ok") {
      setError("Enter the amount received, like 1 200 or 1200,50.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await api<Invoice>(`${base}/payments`, {
        method: "POST",
        body: { amountMinor: parsed.cents, paidOn, method, reference },
      });
      onChange(next);
      setRecording(false);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : "Couldn't record the payment. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  async function reverse(paymentId: string) {
    setBusy(true);
    setReverseError(null);
    try {
      const next = await api<Invoice>(`${base}/payments/${paymentId}/reversal`, {
        method: "POST",
        body: { reason },
      });
      onChange(next);
      setReversing(null);
      setReason("");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        // Someone else changed this invoice (often: reversed the same payment). Show what is true now.
        let reloaded = false;
        try {
          onChange(await api<Invoice>(base));
          reloaded = true;
        } catch {
          // The plain message below; a page reload will catch up.
        }
        setReversing(null);
        setReverseError(
          reloaded
            ? `${caught.message.replace(/\.?$/, ".")} The list below now shows the invoice as it is.`
            : caught.message,
        );
      } else {
        setReverseError(
          caught instanceof ApiError
            ? caught.message
            : "Couldn't reverse the payment. Check your connection.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendReminder() {
    setSending(true);
    setReminderError(null);
    try {
      const sent = await api<Reminder>(`${base}/reminders`, { method: "POST" });
      setReminders((current) => [sent, ...(current ?? [])]);
    } catch (caught) {
      setReminderError(caught instanceof ApiError ? caught.message : "Couldn't send the reminder.");
    } finally {
      setSending(false);
    }
  }

  const fieldError = (field: string) => (error instanceof ApiError ? error.forField(field) : undefined);
  const message =
    typeof error === "string"
      ? error
      : error && !fieldError("amountMinor") && !fieldError("paidOn")
        ? error.message
        : null;

  return (
    <>
      <section className={styles.section} aria-labelledby="payments-title">
        <div className={styles.sectionHead}>
          <h2 id="payments-title" className={styles.sectionTitle}>
            Payments
          </h2>
          {open && !recording ? (
            <Button variant="secondary" onClick={startRecording}>
              Record a payment
            </Button>
          ) : null}
        </div>

        <div className={`${styles.card} ${styles.facts}`}>
          <div className={styles.fact}>
            <span className={styles.factLabel}>Still owed</span>
            <span className={styles.factValue}>{money(invoice.amountDueMinor)}</span>
          </div>
          <div className={styles.fact}>
            <span className={styles.factLabel}>Received</span>
            <span className={styles.factValue}>{money(invoice.amountPaidMinor)}</span>
          </div>
          {invoice.refundDueMinor > 0 ? (
            <div className={styles.fact}>
              <span className={styles.factLabel}>To refund</span>
              <span className={styles.factValue}>{money(invoice.refundDueMinor)}</span>
            </div>
          ) : null}
        </div>

        {recording ? (
          <form className={`${styles.card} ${styles.formStack}`} onSubmit={record} noValidate>
            <div className={styles.row2}>
              <label className={styles.label}>
                Amount received
                <input
                  className={styles.select}
                  inputMode="decimal"
                  value={amount}
                  autoFocus
                  aria-invalid={fieldError("amountMinor") ? true : undefined}
                  aria-describedby={fieldError("amountMinor") ? "amount-error" : undefined}
                  onChange={(event) => setAmount(event.target.value)}
                />
                {fieldError("amountMinor") ? (
                  <span id="amount-error" className={styles.lineError}>
                    {fieldError("amountMinor")}
                  </span>
                ) : null}
              </label>
              <label className={styles.label}>
                Received on
                <input
                  type="date"
                  className={styles.select}
                  value={paidOn}
                  max={today}
                  aria-invalid={fieldError("paidOn") ? true : undefined}
                  aria-describedby={fieldError("paidOn") ? "paid-on-error" : undefined}
                  onChange={(event) => setPaidOn(event.target.value)}
                />
                {fieldError("paidOn") ? (
                  <span id="paid-on-error" className={styles.lineError}>
                    {fieldError("paidOn")}
                  </span>
                ) : null}
              </label>
            </div>
            <div className={styles.row2}>
              <label className={styles.label}>
                How
                <select
                  className={styles.select}
                  value={method}
                  onChange={(event) => setMethod(event.target.value as PaymentMethod)}
                >
                  {Object.entries(METHODS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.label}>
                Reference
                <input
                  className={styles.select}
                  value={reference}
                  maxLength={100}
                  placeholder="Transfer label, cheque number…"
                  onChange={(event) => setReference(event.target.value)}
                />
              </label>
            </div>
            {message ? (
              <p role="alert" className={styles.issues}>
                {message}
              </p>
            ) : null}
            <div className={styles.saveRow}>
              <Button type="submit" disabled={busy}>
                {busy ? "Recording…" : "Record payment"}
              </Button>
              <Button variant="quiet" onClick={() => setRecording(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : null}

        {reverseError ? (
          <p role="alert" className={styles.issues}>
            {reverseError}
          </p>
        ) : null}
        {invoice.payments.length > 0 ? (
          <ul className={styles.timeline}>
            {invoice.payments.map((payment) => (
              <li key={payment.id} data-reversed={payment.reversal ? true : undefined}>
                <div className={styles.timelineMain}>
                  <span className={styles.timelineAmount}>{money(payment.amountMinor)}</span>
                  <span className={styles.note}>
                    {formatDay(payment.paidOn)} · {METHODS[payment.method]}
                    {payment.reference ? ` · ${payment.reference}` : ""}
                  </span>
                  {payment.reversal ? (
                    <span className={styles.note}>
                      Reversed on {formatDay(todayIn(timeZone, new Date(payment.reversal.createdAt)))}:{" "}
                      {payment.reversal.reason}
                    </span>
                  ) : null}
                </div>
                {payment.reversal ? null : reversing === payment.id ? (
                  <div className={styles.reverseForm}>
                    <input
                      className={styles.select}
                      aria-label="Why reverse this payment"
                      placeholder="Why? e.g. cheque bounced"
                      value={reason}
                      maxLength={300}
                      autoFocus
                      onChange={(event) => setReason(event.target.value)}
                    />
                    <Button
                      variant="secondary"
                      disabled={busy || reason.trim().length < 3}
                      onClick={() => reverse(payment.id)}
                    >
                      Reverse
                    </Button>
                    <Button variant="quiet" onClick={() => setReversing(null)}>
                      Keep
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="quiet"
                    aria-label={`Reverse the payment of ${money(payment.amountMinor)} on ${formatDay(payment.paidOn)}`}
                    onClick={() => {
                      setReversing(payment.id);
                      setReason("");
                      setReverseError(null);
                    }}
                  >
                    Reverse…
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        <p className={styles.note}>
          Payment follow-up, not a cash register: a payment is never deleted. One recorded by mistake is
          reversed, with the reason, and stays in this list.
        </p>
      </section>

      <section className={styles.section} aria-labelledby="reminders-title">
        <div className={styles.sectionHead}>
          <h2 id="reminders-title" className={styles.sectionTitle}>
            Reminders
          </h2>
          {open && invoice.amountDueMinor > 0 ? (
            <Button variant="secondary" disabled={sending} onClick={sendReminder}>
              {sending ? "Sending…" : "Send a reminder now"}
            </Button>
          ) : null}
        </div>
        {reminderError ? (
          <p role="alert" className={styles.issues}>
            {reminderError}
          </p>
        ) : null}
        {reminders === null ? (
          <p className={styles.note}>Loading…</p>
        ) : reminders.length === 0 ? (
          <p className={styles.note}>
            No reminder yet. <Link href="/settings/reminders">Automatic reminders</Link> go out after the due
            date once turned on.
          </p>
        ) : (
          <ul className={styles.timeline}>
            {reminders.map((reminder) => (
              <li key={reminder.id}>
                <div className={styles.timelineMain}>
                  <span className={styles.timelineSubject}>{reminder.subject}</span>
                  <span className={styles.note}>
                    {formatDay(todayIn(timeZone, new Date(reminder.sentAt ?? reminder.createdAt)))}
                    {reminder.toEmail ? ` · to ${reminder.toEmail}` : ""}
                    {reminder.step === null ? " · sent by hand" : ""}
                  </span>
                  {reminder.error ? <span className={styles.note}>{reminder.error}</span> : null}
                </div>
                <span className={styles.dot} data-tone={STATUS[reminder.status].tone}>
                  {STATUS[reminder.status].label}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
