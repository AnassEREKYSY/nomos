"use client";

import { type ReminderSettings, type ReminderTone, reminderTones } from "@nomos/shared";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { api, ApiError } from "@/lib/api";
import docs from "../../Documents.module.css";
import page from "../../Page.module.css";

const TONES: Record<ReminderTone, { label: string; hint: string }> = {
  friendly: { label: "Friendly", hint: "A reminder, in case it was missed" },
  firm: { label: "Firm", hint: "Asks for payment and quotes the late-payment terms" },
  final: { label: "Final", hint: "Asks for payment within 8 days" },
};

type Settings = ReminderSettings & { emailReady: boolean };

/**
 * When Nomos chases unpaid invoices. Off until turned on: emails go to clients in the company's name. Each step is
 * a number of days after the due date and a tone. A paid invoice is never chased.
 */
export function RemindersForm({
  companyId,
  initial,
  canEdit,
}: {
  companyId: string;
  initial: Settings;
  canEdit: boolean;
}) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [steps, setSteps] = useState(initial.steps.map((s) => ({ ...s, days: String(s.afterDays) })));
  const [emailReady, setEmailReady] = useState(initial.emailReady);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);

  const change = (index: number, patch: Partial<(typeof steps)[number]>) => {
    setSteps((current) => current.map((s, i) => (i === index ? { ...s, ...patch } : s)));
    setSaved(false);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = steps.map((s) => ({ afterDays: Number(s.days), tone: s.tone }));
    if (parsed.some((s) => !Number.isInteger(s.afterDays) || s.afterDays < 1 || s.afterDays > 90)) {
      setError("Each reminder needs a number of days between 1 and 90.");
      return;
    }
    setPending(true);
    try {
      const next = await api<Settings>(`/companies/${companyId}/reminder-settings`, {
        method: "PUT",
        body: { enabled, steps: parsed },
      });
      setEnabled(next.enabled);
      setSteps(next.steps.map((s) => ({ ...s, days: String(s.afterDays) })));
      setEmailReady(next.emailReady);
      setSaved(true);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? (caught.issues[0]?.message ?? caught.message)
          : "Couldn't save. Check your connection.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <main className={`${page.page} ${docs.narrow}`}>
      <div className={page.top}>
        <div>
          <h1 className={page.title}>Payment reminders</h1>
          <p className={docs.note}>
            Nomos emails your clients after the due date, with the invoice attached. Never twice for the same
            step, and never once an invoice is paid.
          </p>
        </div>
      </div>

      {!emailReady ? (
        <div role="status" className={docs.notice}>
          <strong>Email sending isn&apos;t set up on this server yet.</strong> Until it is, reminders that
          fall due are recorded as &quot;not sent&quot; and that step is used up: the next step due goes out
          once email works.
        </div>
      ) : null}
      {!canEdit ? <p className={docs.note}>Only an owner or an admin can change these settings.</p> : null}

      <form onSubmit={submit} className={docs.formStack} noValidate>
        <label className={docs.toggle} data-disabled={!canEdit || pending ? true : undefined}>
          <input
            type="checkbox"
            checked={enabled}
            disabled={!canEdit || pending}
            onChange={(event) => {
              setEnabled(event.target.checked);
              setSaved(false);
            }}
          />
          <span>
            <strong>Send reminders automatically</strong>
            <span className={docs.note}>Emails go out in your company&apos;s name; replies come to you.</span>
          </span>
        </label>

        <fieldset disabled={!canEdit || pending} className={docs.fieldset}>
          <legend className={docs.sectionTitle}>Schedule</legend>
          <ol className={docs.steps}>
            {steps.map((step, index) => (
              <li key={index} className={docs.step}>
                <span className={docs.stepNumber}>{index + 1}</span>
                <label className={docs.label}>
                  Days after the due date
                  <input
                    className={docs.select}
                    inputMode="numeric"
                    value={step.days}
                    onChange={(event) => change(index, { days: event.target.value })}
                  />
                </label>
                <label className={docs.label}>
                  Tone
                  <select
                    className={docs.select}
                    value={step.tone}
                    onChange={(event) => change(index, { tone: event.target.value as ReminderTone })}
                  >
                    {reminderTones.map((tone) => (
                      <option key={tone} value={tone}>
                        {TONES[tone].label}
                      </option>
                    ))}
                  </select>
                  <span className={docs.note}>{TONES[step.tone].hint}</span>
                </label>
                {steps.length > 1 ? (
                  <button
                    type="button"
                    className={docs.remove}
                    aria-label={`Remove reminder ${index + 1}`}
                    onClick={() => {
                      setSteps((current) => current.filter((_, i) => i !== index));
                      setSaved(false);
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
                ) : null}
              </li>
            ))}
          </ol>
          {steps.length < 4 ? (
            <button
              type="button"
              className={docs.addLine}
              onClick={() => {
                const last = steps.at(-1);
                setSteps((current) => [
                  ...current,
                  {
                    afterDays: 0,
                    days: String(Math.min(90, (last ? Number(last.days) || 0 : 0) + 7)),
                    tone: "final",
                  },
                ]);
                setSaved(false);
              }}
            >
              + Add a reminder
            </button>
          ) : null}
        </fieldset>
        {error ? <Alert>{error}</Alert> : null}
        {canEdit ? (
          <div className={docs.saveRow}>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
            {saved ? (
              <span role="status" className={docs.note}>
                Saved. {enabled ? "Reminders are on." : "Reminders are off."}
              </span>
            ) : null}
          </div>
        ) : null}
      </form>
    </main>
  );
}
