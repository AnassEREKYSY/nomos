"use client";

import type { CompanyActivity, CompanyStructure, StructureChange } from "@nomos/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import fieldStyles from "@/components/Field.module.css";
import { api, ApiError } from "@/lib/api";
import { formatDay } from "@/lib/documents";
import docs from "../../Documents.module.css";
import page from "../../Page.module.css";
import profile from "../profile/Profile.module.css";
import styles from "./Structure.module.css";

const message = (caught: unknown) =>
  caught instanceof ApiError ? caught.message : "Something went wrong. Check your connection and try again.";

interface Props {
  companyId: string;
  initial: CompanyStructure;
  canEdit: boolean;
  isOwner: boolean;
  suggested: { vatFrom?: string; legalFormCode?: string; legalFormFrom?: string };
}

/**
 * The business structure: what it does, whether it charges VAT, its legal form, and changes scheduled on them.
 * Every change keeps the same business, SIREN and invoice numbers, and applies from a date: documents already
 * issued keep what they printed.
 */
export function StructureForms({ companyId, initial, canEdit, isOwner, suggested }: Props) {
  const s = initial;
  const base = `/companies/${companyId}/structure`;
  const vatScheduled = s.vatLiableFrom !== null && s.vatLiableFrom > s.today;
  return (
    <main className={`${page.page} ${docs.narrow}`}>
      <div className={page.top}>
        <div>
          <h1 className={page.title}>Business structure</h1>
          <p className={docs.note}>
            What you do, whether you charge VAT, and your company type. Changes here keep your business, your
            SIREN and your invoice numbers.
          </p>
        </div>
      </div>
      <div className={profile.stack}>
        <section className={profile.section} aria-labelledby="now-title">
          <h2 id="now-title" className={docs.sectionTitle}>
            Today
          </h2>
          <dl className={styles.facts}>
            <dt>Company type</dt>
            <dd>
              <span className={profile.value}>{s.legalForm.shortName}</span>
              <span className={styles.sub}>{s.legalForm.name}</span>
            </dd>
            <dt>VAT</dt>
            <dd>
              <span className={profile.value}>{s.vatCharged ? "Charged" : "Not charged"}</span>
              {s.vatCharged && s.vatLiableFrom ? (
                <span className={styles.sub}>Since {formatDay(s.vatLiableFrom)}</span>
              ) : null}
            </dd>
          </dl>
        </section>

        {s.vatCharged && s.activity !== "sales" ? (
          <div className={profile.section}>
            <VatOnDebitsForm base={base} enabled={s.vatOnDebits} canEdit={canEdit} />
          </div>
        ) : null}

        <div className={profile.section} id="activity">
          <ActivityForm base={base} activity={s.activity} canEdit={canEdit} />
        </div>

        {vatScheduled || s.next ? (
          <section className={profile.section} aria-labelledby="scheduled-title">
            <h2 id="scheduled-title" className={docs.sectionTitle}>
              Scheduled
            </h2>
            <ul className={styles.list}>
              {vatScheduled && s.vatLiableFrom ? (
                <Scheduled
                  text={`VAT charged from ${formatDay(s.vatLiableFrom)}`}
                  cancel={`${base}/vat`}
                  canEdit={canEdit}
                />
              ) : null}
              {s.next ? (
                <Scheduled
                  text={`${s.next.legalForm.shortName} from ${formatDay(s.next.from)}`}
                  cancel={`${base}/legal-form`}
                  canEdit={canEdit}
                />
              ) : null}
            </ul>
          </section>
        ) : null}

        {canEdit && (s.canStartVat || vatScheduled) ? (
          <div className={profile.section}>
            <VatForm base={base} structure={s} suggestedFrom={suggested.vatFrom} />
          </div>
        ) : null}

        {canEdit && s.legalFormOptions.length > 0 ? (
          <div className={profile.section}>
            <LegalFormForm
              base={base}
              structure={s}
              suggestedCode={suggested.legalFormCode}
              suggestedFrom={suggested.legalFormFrom}
            />
          </div>
        ) : null}

        {isOwner ? (
          <section className={profile.section} aria-labelledby="new-company-title">
            <h2 id="new-company-title" className={docs.sectionTitle}>
              A new company
            </h2>
            <p className={docs.note}>
              A new legal person has its own SIREN and numbering: an EI becoming a SASU, a micro-entrepreneur
              founding an EURL. Nomos creates it next to this one, with your clients and products if you want
              them.
            </p>
            <div className={profile.actions}>
              <Link href="/settings/structure/new-company">Start a new company →</Link>
            </div>
          </section>
        ) : null}

        {!canEdit ? (
          <p className={docs.note}>Only an owner or an admin of the company can change its structure.</p>
        ) : null}

        <section className={profile.section} aria-labelledby="history-title">
          <h2 id="history-title" className={docs.sectionTitle}>
            History
          </h2>
          {s.history.length === 0 ? (
            <p className={docs.note}>No change yet.</p>
          ) : (
            <ul className={styles.list}>
              {s.history.map((h, i) => (
                <li key={i} className={styles.item}>
                  <span>{describe(h)}</span>
                  <span className={styles.sub}>
                    {formatDay(h.createdAt.slice(0, 10))}
                    {h.byName ? ` · ${h.byName}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

function describe(h: StructureChange): string {
  const on = h.effectiveOn ? formatDay(h.effectiveOn) : "";
  if (h.kind === "vat") return `VAT from ${on}`;
  if (h.kind === "legal_form") return `${h.fromLegalForm ?? "?"} → ${h.toLegalForm ?? "?"} from ${on}`;
  return h.toLegalForm ? `Cancelled: ${h.toLegalForm} from ${on}` : `Cancelled: VAT from ${on}`;
}

function nextJanuary(today: string): string {
  return `${Number(today.slice(0, 4)) + 1}-01-01`;
}

function ActivityForm({
  base,
  activity,
  canEdit,
}: {
  base: string;
  activity: CompanyActivity | null;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("activity");
    if (value !== "sales" && value !== "services") {
      setError("Choose what you mostly do.");
      return;
    }
    setState("saving");
    setError(null);
    try {
      await api(`${base}/activity`, { method: "PUT", body: { activity: value } });
      setState("saved");
      router.refresh();
    } catch (caught) {
      setError(message(caught));
      setState("idle");
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset className={`${docs.fieldset} ${profile.plain}`} disabled={!canEdit || state === "saving"}>
        <legend className={docs.sectionTitle}>What you mostly do</legend>
        <p className={docs.note}>
          Ceilings and VAT thresholds differ for goods and services. Nomos watches the ones of your activity.
          If you do both, pick sales: Nomos doesn’t yet track the services part separately, so check it with
          your accountant. In your first year, the micro ceiling is reduced to the share of the year you were
          in business.
        </p>
        <div className={styles.choices}>
          <label className={styles.choice}>
            <input type="radio" name="activity" value="services" defaultChecked={activity === "services"} />
            <span>
              <span className={profile.value}>Services</span>
              <span className={styles.sub}>Services and liberal professions</span>
            </span>
          </label>
          <label className={styles.choice}>
            <input type="radio" name="activity" value="sales" defaultChecked={activity === "sales"} />
            <span>
              <span className={profile.value}>Sales of goods</span>
              <span className={styles.sub}>Selling goods, food to take away or eat in, accommodation</span>
            </span>
          </label>
        </div>
        {canEdit ? (
          <div className={profile.actions}>
            <Button type="submit" variant="secondary">
              {state === "saving" ? "Saving…" : "Save activity"}
            </Button>
            {state === "saved" ? <span role="status">Saved.</span> : null}
          </div>
        ) : null}
        {error ? <Alert>{error}</Alert> : null}
      </fieldset>
    </form>
  );
}

function Scheduled({ text, cancel, canEdit }: { text: string; cancel: string; canEdit: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function undo() {
    setBusy(true);
    setError(null);
    try {
      await api(cancel, { method: "DELETE" });
      router.refresh();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.item}>
      <span className={profile.value}>{text}</span>
      {canEdit ? (
        <Button type="button" variant="secondary" onClick={undo} disabled={busy}>
          {busy ? "Cancelling…" : "Cancel"}
        </Button>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
    </li>
  );
}

function VatForm({
  base,
  structure,
  suggestedFrom,
}: {
  base: string;
  structure: CompanyStructure;
  suggestedFrom?: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const products = structure.productsWithoutVat;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setState("saving");
    setError(null);
    try {
      await api(`${base}/vat`, {
        method: "POST",
        body: {
          from: String(form.get("from") ?? ""),
          applyStandardRate: form.get("applyStandardRate") === "on",
        },
      });
      setState("saved");
      router.refresh();
    } catch (caught) {
      setError(message(caught));
      setState("idle");
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset className={`${docs.fieldset} ${profile.plain}`} disabled={state === "saving"}>
        <legend className={docs.sectionTitle}>Charge VAT</legend>
        <p className={docs.note}>
          From this date your quotes and invoices charge VAT and no longer say “TVA non applicable”. Those
          issued before stay as they are. Past the higher threshold, VAT is due from the day it is crossed;
          past the base one, from 1 January. Check the date with your accountant.
        </p>
        <Field
          label="From"
          name="from"
          type="date"
          min={structure.earliestFrom}
          defaultValue={suggestedFrom ?? structure.vatLiableFrom ?? structure.today}
          required
        />
        {!structure.hasVatNumber ? (
          <Alert>
            Add your VAT number in Company details: an invoice that charges VAT must show it, so Nomos won’t
            issue one without it.
          </Alert>
        ) : null}
        {products > 0 ? (
          <label className={styles.check}>
            <input type="checkbox" name="applyStandardRate" defaultChecked />
            <span>
              Give the standard rate to all {products} product{products > 1 ? "s" : ""} at 0 %, and to the 0 %
              lines of your drafts, so the next invoices don’t go out at 0 %. They charge it only from the
              date above. Untick if some are at 0 % on purpose (exports, exempt training…) and set rates one
              by one.
            </span>
          </label>
        ) : null}
        <div className={profile.actions}>
          <Button type="submit">{state === "saving" ? "Saving…" : "Charge VAT from this date"}</Button>
          {state === "saved" ? <span role="status">Scheduled.</span> : null}
        </div>
        {error ? <Alert>{error}</Alert> : null}
      </fieldset>
    </form>
  );
}

function LegalFormForm({
  base,
  structure,
  suggestedCode,
  suggestedFrom,
}: {
  base: string;
  structure: CompanyStructure;
  suggestedCode?: string;
  suggestedFrom?: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setState("saving");
    setError(null);
    try {
      await api(`${base}/legal-form`, {
        method: "POST",
        body: {
          legalFormCode: String(form.get("legalFormCode") ?? ""),
          from: String(form.get("from") ?? ""),
        },
      });
      setState("saved");
      router.refresh();
    } catch (caught) {
      setError(message(caught));
      setState("idle");
    }
  }

  const individual = structure.legalForm.category === "individual";
  return (
    <form onSubmit={submit} noValidate>
      <fieldset className={`${docs.fieldset} ${profile.plain}`} disabled={state === "saving"}>
        <legend className={docs.sectionTitle}>Change company type</legend>
        <p className={docs.note}>
          {individual
            ? "Same person, same SIREN: for instance leaving the micro regime for an EI au réel. Moving to a company (EURL, SASU…) creates a new legal person with a new SIREN: that is a new company, not a change here."
            : "A transformation keeps the company and its SIREN: for instance a SARL becoming a SAS. Update the company details after it if the new type asks for more."}
        </p>
        <div className={fieldStyles.field}>
          <label htmlFor="legal-form">New type</label>
          <select
            id="legal-form"
            name="legalFormCode"
            className={fieldStyles.input}
            defaultValue={
              suggestedCode ?? structure.next?.legalForm.code ?? structure.legalFormOptions[0]?.code
            }
          >
            {structure.legalFormOptions.map((f) => (
              <option key={f.code} value={f.code}>
                {f.shortName} · {f.name}
              </option>
            ))}
          </select>
        </div>
        <Field
          label="From"
          name="from"
          type="date"
          min={structure.earliestFrom}
          defaultValue={suggestedFrom ?? structure.next?.from ?? nextJanuary(structure.today)}
          required
          hint="Today applies it at once. A later date switches on that day by itself."
        />
        <div className={profile.actions}>
          <Button type="submit">{state === "saving" ? "Saving…" : "Schedule the change"}</Button>
          {state === "saved" ? <span role="status">Scheduled.</span> : null}
        </div>
        {error ? <Alert>{error}</Alert> : null}
      </fieldset>
    </form>
  );
}

function VatOnDebitsForm({ base, enabled, canEdit }: { base: string; enabled: boolean; canEdit: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`${base}/vat-on-debits`, { method: "PUT", body: { enabled: next } });
      router.refresh();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className={`${docs.fieldset} ${profile.plain}`} disabled={!canEdit || busy}>
      <legend className={docs.sectionTitle}>When you pay VAT</legend>
      <label className={styles.check}>
        <input type="checkbox" checked={enabled} onChange={(event) => toggle(event.target.checked)} />
        <span>
          I opted to pay VAT on my services when I invoice (“option pour les débits”), not when I’m paid. Your
          invoices then say so, as the law asks. Leave it unticked if you don’t know: services pay VAT on
          payment by default.
        </span>
      </label>
      {error ? <Alert>{error}</Alert> : null}
    </fieldset>
  );
}
