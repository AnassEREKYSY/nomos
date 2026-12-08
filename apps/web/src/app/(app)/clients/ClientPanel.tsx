"use client";

import { type Client, type ClientKind, type CreateClientInput, sirenSchema } from "@nomos/shared";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import fieldStyles from "@/components/Field.module.css";
import { Panel } from "@/components/Panel";
import { api, ApiError } from "@/lib/api";
import styles from "../Catalog.module.css";

const COUNTRIES: [string, string][] = [
  ["FR", "France"],
  ["BE", "Belgium"],
  ["CH", "Switzerland"],
  ["LU", "Luxembourg"],
  ["DE", "Germany"],
  ["ES", "Spain"],
  ["IT", "Italy"],
  ["GB", "United Kingdom"],
  ["MA", "Morocco"],
  ["US", "United States"],
];

interface Draft {
  kind: ClientKind;
  name: string;
  siren: string;
  noSiren: boolean;
  vatNumber: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  postalCode: string;
  city: string;
  addressCountryCode: string;
  notes: string;
}

function toDraft(client: Client | null, country: string): Draft {
  return {
    kind: client?.kind ?? "business",
    name: client?.name ?? "",
    siren: client?.siren ?? "",
    noSiren: client?.noSiren ?? false,
    vatNumber: client?.vatNumber ?? "",
    email: client?.email ?? "",
    phone: client?.phone ?? "",
    addressLine1: client?.addressLine1 ?? "",
    addressLine2: client?.addressLine2 ?? "",
    postalCode: client?.postalCode ?? "",
    city: client?.city ?? "",
    // A new client starts in the company's country; an existing one keeps what was saved, even nothing.
    addressCountryCode: client ? (client.addressCountryCode ?? "") : country,
    notes: client?.notes ?? "",
  };
}

/** The fields that show their own error message. Any other issue goes in the alert at the top. */
function shownFields(isBusiness: boolean, frenchBusiness: boolean): Set<string> {
  const fields = [
    "name",
    "email",
    "phone",
    "addressLine1",
    "addressLine2",
    "postalCode",
    "city",
    "addressCountryCode",
  ];
  if (isBusiness) fields.push("vatNumber");
  if (frenchBusiness) fields.push("siren");
  return new Set(fields);
}

export function ClientPanel({
  companyId,
  companyCountry,
  client,
  onClose,
  onSaved,
}: {
  companyId: string;
  companyCountry: string;
  client: Client | null;
  onClose: () => void;
  onSaved: (client: Client) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(client, companyCountry));
  const [error, setError] = useState<ApiError | null>(null);
  const [pending, setPending] = useState(false);
  const [lookup, setLookup] = useState<{ state: "idle" | "loading" | "found" | "none"; message?: string }>({
    state: "idle",
  });
  const isBusiness = draft.kind === "business";
  const frenchBusiness = isBusiness && draft.addressCountryCode === "FR";

  const set = (key: keyof Draft) => (event: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));

  // A country saved earlier that isn't in the short list stays selectable, so saving never changes it.
  const countries: [string, string][] =
    draft.addressCountryCode === "" || COUNTRIES.some(([code]) => code === draft.addressCountryCode)
      ? COUNTRIES
      : [...COUNTRIES, [draft.addressCountryCode, draft.addressCountryCode]];

  async function lookUp() {
    const siren = sirenSchema.safeParse(draft.siren);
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
      setDraft((current) => ({
        ...current,
        name: found.legalName || current.name,
        addressLine1: found.addressLine1 ?? current.addressLine1,
        postalCode: found.postalCode ?? current.postalCode,
        city: found.city ?? current.city,
        addressCountryCode: "FR",
      }));
      setLookup({ state: "found", message: "Found in the national register · name and address filled in" });
    } catch (caught) {
      setLookup({ state: "none", message: caught instanceof ApiError ? caught.message : "Lookup failed" });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    // An individual has no SIREN or VAT number: send them empty so a switch from business clears them.
    // Only a French business has a SIREN field on screen: anything else sends it empty, never a hidden value.
    const body: CreateClientInput = {
      ...draft,
      siren: frenchBusiness && !draft.noSiren ? draft.siren : "",
      noSiren: frenchBusiness && draft.noSiren,
      addressCountryCode: draft.addressCountryCode || null,
      vatNumber: isBusiness ? draft.vatNumber : "",
    };
    try {
      const saved = client
        ? await api<Client>(`/companies/${companyId}/clients/${client.id}`, { method: "PATCH", body })
        : await api<Client>(`/companies/${companyId}/clients`, { method: "POST", body });
      onSaved(saved);
    } catch (caught) {
      setError(
        caught instanceof ApiError ? caught : new ApiError(0, "Something went wrong. Please try again."),
      );
    } finally {
      setPending(false);
    }
  }

  async function toggleArchive() {
    if (!client) return;
    setPending(true);
    setError(null);
    try {
      const saved = await api<Client>(
        `/companies/${companyId}/clients/${client.id}/${client.archived ? "restore" : "archive"}`,
        { method: "POST" },
      );
      onSaved(saved);
    } catch (caught) {
      setError(
        caught instanceof ApiError ? caught : new ApiError(0, "Something went wrong. Please try again."),
      );
    } finally {
      setPending(false);
    }
  }

  const formId = "client-form";
  const fieldError = (field: string) => error?.forField(field);
  // Any problem the form can't point at goes in the alert at the top, so a failed save is never silent.
  const unshown =
    error?.issues.filter((issue) => !shownFields(isBusiness, frenchBusiness).has(issue.field)) ?? [];
  const generalError = error
    ? error.issues.length === 0
      ? error.message
      : unshown.length > 0
        ? unshown.map((issue) => issue.message).join(" · ")
        : null
    : null;

  return (
    <Panel
      title={client ? client.name : "New client"}
      subtitle={client?.archived ? "Archived · hidden from lists and pickers" : undefined}
      onClose={onClose}
      footer={
        <>
          {client ? (
            <Button variant="quiet" onClick={toggleArchive} disabled={pending}>
              {client.archived ? "Restore" : "Archive"}
            </Button>
          ) : null}
          <div className={styles.footActions}>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form={formId} disabled={pending}>
              {pending ? "Saving…" : client ? "Save changes" : "Add client"}
            </Button>
          </div>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={submit} noValidate>
        {generalError ? <Alert>{generalError}</Alert> : null}

        <div className={styles.segmented} role="group" aria-label="Client type">
          {(["business", "individual"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={draft.kind === kind}
              onClick={() => setDraft((current) => ({ ...current, kind }))}
            >
              {kind === "business" ? "Business" : "Individual"}
            </button>
          ))}
        </div>

        {frenchBusiness ? (
          <div className={styles.inline}>
            <Field
              label="SIREN"
              inputMode="numeric"
              autoComplete="off"
              placeholder="9 digits"
              value={draft.siren}
              maxLength={11}
              onChange={(event) => {
                set("siren")(event);
                setLookup({ state: "idle" });
              }}
              error={fieldError("siren")}
              hint={
                lookup.state === "found" || lookup.state === "none" ? (
                  <span className={lookup.state === "found" ? styles.found : styles.notFound}>
                    {lookup.message}
                  </span>
                ) : (
                  "On invoices since September 2026 · fills in the name and address"
                )
              }
            />
            <Button
              variant="secondary"
              onClick={lookUp}
              disabled={lookup.state === "loading" || draft.siren.trim() === ""}
            >
              {lookup.state === "loading" ? "Looking…" : "Fill in"}
            </Button>
          </div>
        ) : null}
        {frenchBusiness ? (
          <label className={styles.noSiren}>
            <input
              type="checkbox"
              checked={draft.noSiren}
              onChange={(event) => setDraft((current) => ({ ...current, noSiren: event.target.checked }))}
            />
            <span>This business has no SIREN (some associations, for instance)</span>
          </label>
        ) : null}

        <Field
          label={isBusiness ? "Company name" : "Full name"}
          required
          autoComplete="off"
          maxLength={200}
          value={draft.name}
          onChange={set("name")}
          error={fieldError("name")}
        />

        <div className={styles.row}>
          <Field
            label="Email"
            type="email"
            autoComplete="off"
            maxLength={254}
            value={draft.email}
            onChange={set("email")}
            error={fieldError("email")}
            hint="Where invoices will be sent"
          />
          <Field
            label="Phone"
            type="tel"
            autoComplete="off"
            maxLength={40}
            value={draft.phone}
            onChange={set("phone")}
            error={fieldError("phone")}
          />
        </div>

        <p className={styles.section}>Billing address</p>
        <Field
          label="Address"
          autoComplete="off"
          maxLength={200}
          value={draft.addressLine1}
          onChange={set("addressLine1")}
          error={fieldError("addressLine1")}
        />
        <Field
          label="Address line 2"
          autoComplete="off"
          maxLength={200}
          value={draft.addressLine2}
          onChange={set("addressLine2")}
          error={fieldError("addressLine2")}
        />
        <div className={styles.row3}>
          <Field
            label="Postal code"
            autoComplete="off"
            maxLength={20}
            value={draft.postalCode}
            onChange={set("postalCode")}
            error={fieldError("postalCode")}
          />
          <Field
            label="City"
            autoComplete="off"
            maxLength={100}
            value={draft.city}
            onChange={set("city")}
            error={fieldError("city")}
          />
        </div>
        <div className={fieldStyles.field}>
          <label htmlFor="client-country">Country</label>
          <select
            id="client-country"
            className={fieldStyles.input}
            value={draft.addressCountryCode}
            onChange={set("addressCountryCode")}
            aria-invalid={fieldError("addressCountryCode") ? true : undefined}
            aria-describedby={fieldError("addressCountryCode") ? "client-country-error" : undefined}
          >
            <option value="">—</option>
            {countries.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
          {fieldError("addressCountryCode") ? (
            <span id="client-country-error" className={fieldStyles.error}>
              {fieldError("addressCountryCode")}
            </span>
          ) : null}
        </div>

        {isBusiness ? (
          <Field
            label="VAT number"
            autoComplete="off"
            placeholder={draft.addressCountryCode === "FR" ? "FR12345678901" : undefined}
            maxLength={32}
            value={draft.vatNumber}
            onChange={set("vatNumber")}
            error={fieldError("vatNumber")}
            hint="Printed on invoices to businesses in the EU"
          />
        ) : null}

        <div className={fieldStyles.field}>
          <label htmlFor="client-notes">Private notes</label>
          <textarea
            id="client-notes"
            className={`${fieldStyles.input} ${fieldStyles.textarea}`}
            rows={3}
            maxLength={2000}
            value={draft.notes}
            onChange={set("notes")}
          />
          <span className={fieldStyles.hint}>Only you see these. Never printed.</span>
        </div>
      </form>
    </Panel>
  );
}
