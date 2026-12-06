"use client";

import type { CompanyProfile, CompanyProfileInput } from "@nomos/shared";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { parseAmount } from "@/lib/amount";
import { api, ApiError } from "@/lib/api";
import { minorToInput } from "@/lib/format";
import docs from "../../Documents.module.css";
import page from "../../Page.module.css";

const FIELD_NAMES: Record<string, string> = {
  siren: "SIREN",
  rcsCity: "RCS city",
  address: "address",
  shareCapital: "share capital",
  vatNumber: "VAT number",
};

type Values = Record<
  | "legalName"
  | "tradeName"
  | "siren"
  | "rcsCity"
  | "vatNumber"
  | "shareCapital"
  | "addressLine1"
  | "addressLine2"
  | "postalCode"
  | "city"
  | "email"
  | "phone",
  string
>;

function toValues(profile: CompanyProfile): Values {
  return {
    legalName: profile.legalName,
    tradeName: profile.tradeName ?? "",
    siren: profile.identifiers.siren ?? "",
    rcsCity: profile.identifiers.rcsCity ?? "",
    vatNumber: profile.vatNumber ?? "",
    shareCapital: profile.shareCapitalMinor === null ? "" : minorToInput(profile.shareCapitalMinor),
    addressLine1: profile.addressLine1 ?? "",
    addressLine2: profile.addressLine2 ?? "",
    postalCode: profile.postalCode ?? "",
    city: profile.city ?? "",
    email: profile.email ?? "",
    phone: profile.phone ?? "",
  };
}

/**
 * The company's legal identity, as printed on every document it issues. Issued documents keep the details they
 * were issued with: changing them here only affects what is issued from now on.
 */
export function CompanyForm({
  companyId,
  initial,
  canEdit,
}: {
  companyId: string;
  initial: CompanyProfile;
  canEdit: boolean;
}) {
  const [profile, setProfile] = useState(initial);
  const [values, setValues] = useState(() => toValues(initial));
  const [error, setError] = useState<ApiError | string | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);

  const set = (key: keyof Values) => (event: { target: { value: string } }) => {
    setValues((current) => ({ ...current, [key]: event.target.value }));
    setSaved(false);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const capital = parseAmount(values.shareCapital);
    if (capital.kind === "invalid") {
      setError("Check the share capital: digits only, like 1 000 or 1000,50.");
      return;
    }
    const body: CompanyProfileInput = {
      legalName: values.legalName,
      tradeName: values.tradeName,
      identifiers: { siren: values.siren.replace(/\s/g, ""), rcsCity: values.rcsCity },
      vatNumber: values.vatNumber,
      shareCapitalMinor: capital.kind === "ok" ? capital.cents : undefined,
      addressLine1: values.addressLine1,
      addressLine2: values.addressLine2,
      postalCode: values.postalCode,
      city: values.city,
      email: values.email,
      phone: values.phone,
    } as CompanyProfileInput;
    setPending(true);
    try {
      const next = await api<CompanyProfile>(`/companies/${companyId}/profile`, { method: "PUT", body });
      setProfile(next);
      setValues(toValues(next));
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : "Couldn't save. Check your connection.");
    } finally {
      setPending(false);
    }
  }

  const fieldError = (field: string) => (error instanceof ApiError ? error.forField(field) : undefined);
  const missing = profile.missingFields.map((field) => FIELD_NAMES[field] ?? field);

  return (
    <main className={`${page.page} ${docs.narrow}`}>
      <div className={page.top}>
        <div>
          <h1 className={page.title}>Company details</h1>
          <p className={docs.note}>
            {profile.legalFormName} · printed on every quote, invoice and credit note you issue.
          </p>
        </div>
      </div>

      {missing.length > 0 ? (
        <div role="status" className={docs.issues}>
          <strong>Needed before your first invoice:</strong> {missing.join(", ")}.
        </div>
      ) : null}
      {!canEdit ? <p className={docs.note}>Only an owner or an admin can change these details.</p> : null}

      <form onSubmit={submit} className={docs.formStack} noValidate>
        <fieldset disabled={!canEdit || pending} className={docs.fieldset}>
          <legend className={docs.sectionTitle}>Identity</legend>
          <div className={docs.row2}>
            <Field
              label="Legal name"
              value={values.legalName}
              onChange={set("legalName")}
              error={fieldError("legalName")}
              required
              maxLength={200}
            />
            <Field
              label="Trade name"
              hint="Optional"
              value={values.tradeName}
              onChange={set("tradeName")}
              maxLength={200}
            />
          </div>
          <div className={docs.row2}>
            <Field
              label="SIREN"
              inputMode="numeric"
              value={values.siren}
              onChange={set("siren")}
              error={fieldError("identifiers.siren") ?? fieldError("siren")}
              maxLength={11}
            />
            <Field
              label="RCS city"
              hint="Where the company is registered"
              value={values.rcsCity}
              onChange={set("rcsCity")}
              maxLength={100}
            />
          </div>
          <div className={docs.row2}>
            <Field
              label="VAT number"
              value={values.vatNumber}
              onChange={set("vatNumber")}
              error={fieldError("vatNumber")}
              maxLength={32}
            />
            <Field
              label="Share capital"
              inputMode="decimal"
              hint="For a company: printed on documents"
              value={values.shareCapital}
              onChange={set("shareCapital")}
              maxLength={20}
            />
          </div>
        </fieldset>
        <fieldset disabled={!canEdit || pending} className={docs.fieldset}>
          <legend className={docs.sectionTitle}>Address and contact</legend>
          <Field label="Address" value={values.addressLine1} onChange={set("addressLine1")} maxLength={200} />
          <Field
            label="Address, line 2"
            hint="Optional"
            value={values.addressLine2}
            onChange={set("addressLine2")}
            maxLength={200}
          />
          <div className={docs.row2}>
            <Field
              label="Postal code"
              value={values.postalCode}
              onChange={set("postalCode")}
              maxLength={20}
            />
            <Field label="City" value={values.city} onChange={set("city")} maxLength={100} />
          </div>
          <div className={docs.row2}>
            <Field
              label="Email"
              type="email"
              value={values.email}
              onChange={set("email")}
              error={fieldError("email")}
              maxLength={254}
            />
            <Field label="Phone" type="tel" value={values.phone} onChange={set("phone")} maxLength={40} />
          </div>
        </fieldset>
        {error ? <Alert>{typeof error === "string" ? error : error.message}</Alert> : null}
        {canEdit ? (
          <div className={docs.saveRow}>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save details"}
            </Button>
            {saved ? (
              <span role="status" className={docs.note}>
                Saved. New documents will use these details.
              </span>
            ) : null}
          </div>
        ) : null}
      </form>
    </main>
  );
}
