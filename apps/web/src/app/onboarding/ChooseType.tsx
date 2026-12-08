"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import styles from "@/components/Onboarding.module.css";
import { api } from "@/lib/api";
import { LEGAL_FORM_NOTES } from "@/lib/legal-form-notes";

interface Country {
  code: string;
  name: string;
  isAvailable: boolean;
}

interface LegalForm {
  code: string;
  name: string;
  shortName: string;
  category: "individual" | "company";
}

export function ChooseType() {
  const router = useRouter();
  const [countries, setCountries] = useState<Country[]>([]);
  const [forms, setForms] = useState<LegalForm[]>([]);
  const [country, setCountry] = useState("FR");
  const [form, setForm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Country[]>("/reference/countries")
      .then(setCountries)
      .catch(() => setError("We couldn't load the list of countries. Refresh the page to try again."));
  }, []);

  useEffect(() => {
    api<LegalForm[]>(`/reference/countries/${country}/legal-forms`)
      .then(setForms)
      .catch(() => setError("We couldn't load the company types. Refresh the page to try again."));
  }, [country]);

  function next() {
    if (!form) return;
    router.push(
      `/onboarding/details?country=${encodeURIComponent(country)}&form=${encodeURIComponent(form)}`,
    );
  }

  return (
    <>
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Country</legend>
        <div className={styles.countries}>
          {countries.map((c) =>
            c.isAvailable ? (
              <button
                key={c.code}
                type="button"
                className={styles.country}
                aria-pressed={country === c.code}
                onClick={() => setCountry(c.code)}
              >
                <span className={styles.countryName}>{c.name}</span>
                <span>Rules of 2026</span>
              </button>
            ) : (
              <Link key={c.code} href={`/onboarding/soon/${c.code.toLowerCase()}`} className={styles.country}>
                <span className={styles.countryName}>{c.name}</span>
                <span className={styles.soon}>Soon</span>
              </Link>
            ),
          )}
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Company type</legend>
        <div className={styles.forms}>
          {forms.map((f) => (
            <label key={f.code} className={styles.form}>
              <input
                type="radio"
                name="legalForm"
                value={f.code}
                checked={form === f.code}
                onChange={() => setForm(f.code)}
              />
              <span>
                <span className={styles.formName}>{f.shortName}</span>
                <br />
                <span className={styles.formNote}>{LEGAL_FORM_NOTES[f.code] ?? f.name}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {error ? <Alert>{error}</Alert> : null}

      <div className={styles.actions}>
        <span>You can change this later in your settings.</span>
        <Button onClick={next} disabled={!form}>
          Continue
        </Button>
      </div>
    </>
  );
}
