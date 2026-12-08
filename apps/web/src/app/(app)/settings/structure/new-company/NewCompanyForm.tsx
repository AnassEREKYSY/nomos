"use client";

import type { CreatedSuccessor } from "@nomos/shared";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import fieldStyles from "@/components/Field.module.css";
import { parseAmount } from "@/lib/amount";
import { api, ApiError } from "@/lib/api";
import { switchCompany } from "@/lib/switch-company";
import docs from "../../../Documents.module.css";
import profile from "../../profile/Profile.module.css";
import styles from "../Structure.module.css";

export interface LegalFormChoice {
  code: string;
  name: string;
  shortName: string;
  category: "individual" | "company";
}

interface Props {
  companyId: string;
  currentName: string;
  forms: LegalFormChoice[];
  defaultForm: string;
}

export function NewCompanyForm({ companyId, currentName, forms, defaultForm }: Props) {
  const [code, setCode] = useState(defaultForm);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capitalError, setCapitalError] = useState<string | undefined>();
  const isCompany = forms.find((f) => f.code === code)?.category === "company";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const capital = parseAmount(text("shareCapital"));
    if (isCompany && capital.kind === "invalid") {
      setCapitalError("Enter an amount, for example 1 000 or 1 000,50");
      return;
    }
    setCapitalError(undefined);
    setPending(true);
    setError(null);
    try {
      const created = await api<CreatedSuccessor>(`/companies/${companyId}/successor`, {
        method: "POST",
        body: {
          legalFormCode: code,
          legalName: text("legalName"),
          identifiers: { siren: text("siren"), ...(isCompany ? { rcsCity: text("rcsCity") } : {}) },
          vatNumber: text("vatNumber"),
          shareCapitalMinor: isCompany && capital.kind === "ok" ? capital.cents : undefined,
          copyClients: form.get("copyClients") === "on",
          copyProducts: form.get("copyProducts") === "on",
          applyStandardRate: form.get("applyStandardRate") === "on",
        },
      });
      // Straight to the new company's details: what it still needs before its first invoice.
      switchCompany(created.id, "/settings/company");
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Something went wrong. Check your connection and try again.",
      );
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset className={`${docs.fieldset} ${profile.plain}`} disabled={pending}>
        <div className={fieldStyles.field}>
          <label htmlFor="new-legal-form">Company type</label>
          <select
            id="new-legal-form"
            className={fieldStyles.input}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          >
            {forms.map((f) => (
              <option key={f.code} value={f.code}>
                {f.shortName} · {f.name}
              </option>
            ))}
          </select>
        </div>
        <Field label="Legal name" name="legalName" defaultValue={currentName} required maxLength={200} />
        <Field
          label="SIREN"
          name="siren"
          inputMode="numeric"
          hint="The new company's own number. Leave it empty if registration isn't done yet: you can add it later."
        />
        {isCompany ? (
          <>
            <Field label="RCS city" name="rcsCity" hint="Where the company is registered, e.g. Paris" />
            <Field
              label="Share capital"
              name="shareCapital"
              inputMode="decimal"
              error={capitalError}
              hint="In euros"
            />
          </>
        ) : null}
        <Field
          label="VAT number"
          name="vatNumber"
          hint="Optional now; required before an invoice that charges VAT."
        />
        <div className={profile.subform}>
          <span className={docs.sectionTitle}>Bring along</span>
          <label className={styles.check}>
            <input type="checkbox" name="copyClients" defaultChecked />
            <span>Your active clients</span>
          </label>
          <label className={styles.check}>
            <input type="checkbox" name="copyProducts" defaultChecked />
            <span>Your active products and services</span>
          </label>
          <label className={styles.check}>
            <input type="checkbox" name="applyStandardRate" defaultChecked />
            <span>
              If the new company charges VAT, give the standard rate to products at 0 %. Untick if some are at
              0 % on purpose (exports, exempt training…).
            </span>
          </label>
          <p className={docs.note}>
            The address, email and phone come from {currentName}. Bank details and invoice numbers start
            fresh.
          </p>
        </div>
        <div className={profile.actions}>
          <Button type="submit">{pending ? "Creating…" : "Create the new company"}</Button>
        </div>
        {error ? <Alert>{error}</Alert> : null}
      </fieldset>
    </form>
  );
}
