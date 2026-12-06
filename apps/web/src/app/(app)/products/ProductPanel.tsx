"use client";

import {
  type CreateProductInput,
  MAX_UNIT_PRICE_MINOR,
  type Product,
  type ResolvedRules,
} from "@nomos/shared";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import fieldStyles from "@/components/Field.module.css";
import { Panel } from "@/components/Panel";
import { parseAmount } from "@/lib/amount";
import { api, ApiError } from "@/lib/api";
import { formatMoney, formatRate, minorToInput } from "@/lib/format";
import styles from "../Catalog.module.css";

const UNITS = ["", "hour", "day", "unit", "month", "project", "word", "km"];

export function ProductPanel({
  companyId,
  currency,
  vat,
  product,
  onClose,
  onSaved,
}: {
  companyId: string;
  currency: string;
  vat: ResolvedRules["vat"];
  product: Product | null;
  onClose: () => void;
  onSaved: (product: Product) => void;
}) {
  const defaultRate = vat.charged
    ? (vat.rates.find((r) => r.code === vat.defaultRateCode)?.rateBp ?? vat.rates[0]?.rateBp ?? 0)
    : 0;
  const [name, setName] = useState(product?.name ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [unit, setUnit] = useState(product?.unit ?? "");
  const [price, setPrice] = useState(product ? minorToInput(product.unitPriceMinor) : "");
  const [rateBp, setRateBp] = useState(product?.vatRateBp ?? defaultRate);
  const [error, setError] = useState<ApiError | null>(null);
  const [priceError, setPriceError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);

  // A rate saved earlier that the rules no longer list stays selectable, so editing a name never changes it.
  const rates = vat.rates.some((r) => r.rateBp === rateBp)
    ? vat.rates
    : [...vat.rates, { code: "custom", label: formatRate(rateBp), rateBp }];

  const parsed = parseAmount(price);
  const preview =
    parsed.kind === "ok" && vat.charged
      ? `${formatMoney(parsed.cents + Math.round((parsed.cents * rateBp) / 10_000), currency)} incl. VAT`
      : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (parsed.kind !== "ok") {
      setPriceError(
        parsed.kind === "empty" ? "Enter a price" : "Enter an amount, for example 90 or 1 250,50",
      );
      return;
    }
    if (parsed.cents > MAX_UNIT_PRICE_MINOR) {
      setPriceError("This price is too high");
      return;
    }
    setPriceError(undefined);
    setPending(true);
    // A company that doesn't charge VAT never sees the rate: a new item gets 0, an edit leaves the saved rate alone.
    const body: CreateProductInput = {
      name,
      description,
      unit,
      unitPriceMinor: parsed.cents,
      vatRateBp: vat.charged ? rateBp : (product?.vatRateBp ?? 0),
    };
    try {
      const saved = product
        ? await api<Product>(`/companies/${companyId}/products/${product.id}`, { method: "PATCH", body })
        : await api<Product>(`/companies/${companyId}/products`, { method: "POST", body });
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
    if (!product) return;
    setPending(true);
    setError(null);
    try {
      onSaved(
        await api<Product>(
          `/companies/${companyId}/products/${product.id}/${product.archived ? "restore" : "archive"}`,
          { method: "POST" },
        ),
      );
    } catch (caught) {
      setError(
        caught instanceof ApiError ? caught : new ApiError(0, "Something went wrong. Please try again."),
      );
    } finally {
      setPending(false);
    }
  }

  const formId = "product-form";
  const shown = new Set(["name", "unitPriceMinor", "description", "unit", "vatRateBp"]);
  const unshown = error?.issues.filter((issue) => !shown.has(issue.field)) ?? [];
  const generalError = error
    ? error.issues.length === 0
      ? error.message
      : unshown.length > 0
        ? unshown.map((issue) => issue.message).join(" · ")
        : null
    : null;

  return (
    <Panel
      title={product ? product.name : "New item"}
      subtitle={product?.archived ? "Archived · not offered on new invoices" : undefined}
      onClose={onClose}
      footer={
        <>
          {product ? (
            <Button variant="quiet" onClick={toggleArchive} disabled={pending}>
              {product.archived ? "Restore" : "Archive"}
            </Button>
          ) : null}
          <div className={styles.footActions}>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form={formId} disabled={pending}>
              {pending ? "Saving…" : product ? "Save changes" : "Add item"}
            </Button>
          </div>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={submit} noValidate>
        {generalError ? <Alert>{generalError}</Alert> : null}

        <Field
          label="Name"
          required
          autoComplete="off"
          placeholder="Website design, Hour of consulting…"
          maxLength={200}
          value={name}
          onChange={(event) => setName(event.target.value)}
          error={error?.forField("name")}
        />

        <div className={fieldStyles.field}>
          <label htmlFor="product-description">Description</label>
          <textarea
            id="product-description"
            className={`${fieldStyles.input} ${fieldStyles.textarea}`}
            rows={3}
            maxLength={2000}
            aria-invalid={error?.forField("description") ? true : undefined}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <span className={fieldStyles.hint}>Printed under the name on the invoice line</span>
        </div>

        <div className={styles.row}>
          <Field
            label="Price excl. VAT"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            error={priceError ?? error?.forField("unitPriceMinor")}
            hint={preview ?? currency}
          />
          <div className={fieldStyles.field}>
            <label htmlFor="product-unit">Per</label>
            <select
              id="product-unit"
              className={fieldStyles.input}
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
            >
              {/* A unit saved earlier that isn't in the list stays selected. */}
              {(UNITS.includes(unit) ? UNITS : [...UNITS, unit]).map((u) => (
                <option key={u} value={u}>
                  {u === "" ? "No unit" : u}
                </option>
              ))}
            </select>
          </div>
        </div>

        {vat.charged ? (
          <div className={fieldStyles.field}>
            <label htmlFor="product-vat">VAT rate</label>
            <select
              id="product-vat"
              className={fieldStyles.input}
              value={rateBp}
              onChange={(event) => setRateBp(Number(event.target.value))}
            >
              {rates.map((rate) => (
                <option key={rate.code} value={rate.rateBp}>
                  {rate.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className={styles.note}>
            Your company doesn't charge VAT, so prices are final. The exemption mention is added to every
            invoice automatically.
          </p>
        )}
      </form>
    </Panel>
  );
}
