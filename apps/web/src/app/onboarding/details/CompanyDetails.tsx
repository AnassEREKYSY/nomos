"use client";

import { type CreateCompanyInput, sirenSchema, toMinorUnits } from "@nomos/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import styles from "@/components/Onboarding.module.css";
import { api, ApiError } from "@/lib/api";

const INDIVIDUAL = new Set(["micro", "ei"]);

interface Details {
  siren: string;
  legalName: string;
  shareCapital: string;
  rcsCity: string;
  vatNumber: string;
  addressLine1: string;
  postalCode: string;
  city: string;
}

const EMPTY: Details = {
  siren: "",
  legalName: "",
  shareCapital: "",
  rcsCity: "",
  vatNumber: "",
  addressLine1: "",
  postalCode: "",
  city: "",
};

/** "1 000,50" or "1000.5" → 100050 cents, without floats; undefined when empty or not an amount. */
function toCents(value: string): number | undefined {
  const normalised = value.replace(/[\s€]/g, "").replace(",", ".");
  if (!normalised) return undefined;
  try {
    const cents = toMinorUnits(normalised);
    return cents >= 0 ? cents : undefined;
  } catch {
    return undefined;
  }
}

export function CompanyDetails({ country, form }: { country: string; form: string }) {
  const router = useRouter();
  const isCompany = !INDIVIDUAL.has(form);
  const [details, setDetails] = useState<Details>(EMPTY);
  const [lookup, setLookup] = useState<{ state: "idle" | "loading" | "found" | "none"; message?: string }>({
    state: "idle",
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const set = (key: keyof Details) => (event: { target: { value: string } }) =>
    setDetails((current) => ({ ...current, [key]: event.target.value }));

  async function lookUp() {
    const siren = sirenSchema.safeParse(details.siren);
    if (!siren.success) {
      setLookup({ state: "none", message: siren.error.issues[0]?.message });
      return;
    }
    setLookup({ state: "loading" });
    try {
      const found = await api<{
        legalName: string;
        addressLine1: string | null;
        postalCode: string | null;
        city: string | null;
      }>(`/reference/siren/${siren.data}`);
      setDetails((current) => ({
        ...current,
        legalName: found.legalName || current.legalName,
        addressLine1: found.addressLine1 ?? current.addressLine1,
        postalCode: found.postalCode ?? current.postalCode,
        city: found.city ?? current.city,
      }));
      setLookup({ state: "found", message: "Found in the national register · details filled in below" });
    } catch (caught) {
      setLookup({ state: "none", message: caught instanceof ApiError ? caught.message : "Lookup failed" });
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const body: CreateCompanyInput = {
      countryCode: country,
      legalFormCode: form,
      legalName: details.legalName,
      identifiers: { siren: details.siren, ...(isCompany ? { rcsCity: details.rcsCity } : {}) },
      vatNumber: details.vatNumber,
      shareCapitalMinor: isCompany ? toCents(details.shareCapital) : undefined,
      addressLine1: details.addressLine1,
      postalCode: details.postalCode,
      city: details.city,
    };
    try {
      await api("/companies", { method: "POST", body });
      router.replace("/invoices");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong. Please try again.");
      setPending(false);
    }
  }

  return (
    <div className={styles.columns}>
      <form className={styles.formColumn} onSubmit={onSubmit} noValidate>
        <div className={styles.heading}>
          <Link href="/onboarding">← Change country or company type</Link>
          <h1 className={styles.title}>Your company details</h1>
          <p className={styles.lead}>
            These appear on every document. Enter your SIREN and we fill in the rest.
          </p>
        </div>

        <div className={styles.inline}>
          <Field
            label="SIREN"
            inputMode="numeric"
            value={details.siren}
            onChange={set("siren")}
            hint={
              lookup.state === "found" ? <span className={styles.found}>{lookup.message}</span> : undefined
            }
            error={lookup.state === "none" ? lookup.message : undefined}
          />
          <Button variant="quiet" onClick={lookUp} disabled={lookup.state === "loading"}>
            {lookup.state === "loading" ? "Looking up…" : "Look up"}
          </Button>
        </div>

        <div className={styles.grid}>
          <div className={styles.span2}>
            <Field label="Legal name" value={details.legalName} onChange={set("legalName")} required />
          </div>
          {isCompany ? (
            <>
              <Field
                label="Share capital (€)"
                inputMode="decimal"
                value={details.shareCapital}
                onChange={set("shareCapital")}
              />
              <Field label="RCS city" value={details.rcsCity} onChange={set("rcsCity")} />
            </>
          ) : null}
          <div className={styles.span2}>
            <Field
              label="VAT number"
              value={details.vatNumber}
              onChange={set("vatNumber")}
              hint={isCompany ? undefined : "Only if you charge VAT."}
            />
          </div>
          <div className={styles.span2}>
            <Field
              label="Address"
              autoComplete="address-line1"
              value={details.addressLine1}
              onChange={set("addressLine1")}
            />
          </div>
          <Field
            label="Postal code"
            autoComplete="postal-code"
            value={details.postalCode}
            onChange={set("postalCode")}
          />
          <Field label="City" autoComplete="address-level2" value={details.city} onChange={set("city")} />
        </div>

        {error ? <Alert>{error}</Alert> : null}

        <div className={styles.actions}>
          <span>Missing something? You can finish it later, before your first invoice.</span>
          <Button type="submit" disabled={pending || !details.legalName.trim()}>
            {pending ? "Saving…" : "Continue"}
          </Button>
        </div>
      </form>

      <aside className={styles.preview} aria-label="How it will look on your invoices">
        <span>On your invoices</span>
        <div className={styles.previewBox}>
          <div className={styles.sheet}>
            <span className={styles.sheetName}>{details.legalName || "Your company"}</span>
            {isCompany && details.shareCapital ? <span>Capital of {details.shareCapital} €</span> : null}
            {isCompany && details.rcsCity && details.siren ? (
              <span>
                RCS {details.rcsCity} {details.siren}
              </span>
            ) : !isCompany && details.siren ? (
              <span>SIREN {details.siren}</span>
            ) : null}
            {details.vatNumber ? <span>TVA {details.vatNumber}</span> : null}
            {details.addressLine1 ? (
              <span>
                {details.addressLine1}, {details.postalCode} {details.city}
              </span>
            ) : null}
          </div>
          <p className={styles.why}>
            {isCompany
              ? "French law requires the share capital, the RCS registration and the VAT number on every invoice of a company."
              : 'As an individual entrepreneur, your SIREN and "EI" appear on every invoice.'}
          </p>
        </div>
      </aside>
    </div>
  );
}
