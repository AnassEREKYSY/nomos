import { z } from "zod";

/**
 * Changing the business structure without changing the business: same SIREN, same numbering, same clients.
 * Two kinds of change, each from a date the user picks (today or later, never before a document already issued):
 * - start charging VAT (a French micro-entrepreneur past the franchise, or who opts in);
 * - change the legal form within the same category (micro → EI au réel, SARL → SAS…).
 * A new legal person (EI → SASU) is a new company, with a new SIREN: that is a separate path.
 */

const isoDay = z.iso.date("Use a date like 2026-12-08");

export const companyActivitySchema = z.enum(["sales", "services"]);
export type CompanyActivity = z.infer<typeof companyActivitySchema>;

export const setActivitySchema = z.object({ activity: companyActivitySchema });

/** "Option pour le paiement de la taxe d'après les débits": VAT paid on invoicing, printed on invoices. */
export const setVatOnDebitsSchema = z.object({ enabled: z.boolean() });

export const scheduleVatSchema = z.object({
  from: isoDay,
  /** Products and draft lines still at 0 % get the country's standard rate, so the next invoice isn't at 0 %. */
  applyStandardRate: z.boolean().default(false),
});
export type ScheduleVatInput = z.infer<typeof scheduleVatSchema>;

export const scheduleLegalFormSchema = z.object({
  legalFormCode: z.string().min(1).max(40),
  from: isoDay,
});
export type ScheduleLegalFormInput = z.infer<typeof scheduleLegalFormSchema>;

export interface LegalFormOption {
  code: string;
  shortName: string;
  name: string;
}

export interface StructureChange {
  kind: "vat" | "legal_form" | "cancelled";
  fromLegalForm: string | null;
  toLegalForm: string | null;
  effectiveOn: string | null;
  createdAt: string;
  byName: string | null;
}

export interface CompanyStructure {
  today: string;
  legalForm: LegalFormOption & { category: "individual" | "company" };
  activity: CompanyActivity | null;
  /** Whether VAT is charged on a document issued today. */
  vatCharged: boolean;
  /** When the business started, or will start, charging VAT although its legal form doesn't by default. */
  vatLiableFrom: string | null;
  /** True when the legal form doesn't charge VAT by default and VAT isn't charged or scheduled yet. */
  canStartVat: boolean;
  /** A legal form change that takes effect later. */
  next: { legalForm: LegalFormOption; from: string } | null;
  /** Legal forms of the same category the business can move to without a new SIREN. */
  legalFormOptions: LegalFormOption[];
  /** The earliest date a change can take effect: today, or later than the last document issued. */
  earliestFrom: string;
  /** VAT paid on invoicing rather than on payment: the invoices say so while VAT is charged. */
  vatOnDebits: boolean;
  /** Whether the company details carry a VAT number: required once VAT is charged. */
  hasVatNumber: boolean;
  /** Products still at 0 %: they would put 0 % VAT on the next invoices. */
  productsWithoutVat: number;
  history: StructureChange[];
}

/** One ceiling as the home page measures it. Amounts before VAT, in minor units. */
export interface MeasuredThreshold {
  key: string;
  label: string;
  amountMinor: number;
  warnAtBp: number;
  /** Cashed this year, before VAT. */
  currentMinor: number;
  /** Cashed last year, before VAT. */
  previousMinor: number;
  /** The day this year's payments went past it, if they did. */
  crossedOn?: string | null;
  activity?: CompanyActivity;
  effect?: "leave_regime" | "vat_next_year" | "vat_immediately";
  exitTo?: string;
}

export type StructureAdvice =
  | { kind: "choose_activity"; level: "info" }
  | {
      kind: "vat_now";
      level: "danger";
      thresholdKey: string;
      amountMinor: number;
      from: string;
      /** The day this year's payments went past the threshold: VAT was due from then. */
      crossedOn: string | null;
    }
  | { kind: "vat_since_last_year"; level: "danger"; thresholdKey: string; amountMinor: number; from: string }
  | {
      kind: "vat_since_january";
      level: "danger";
      thresholdKey: string;
      amountMinor: number;
      year: number;
      from: string;
    }
  | { kind: "vat_next_year"; level: "warn"; thresholdKey: string; amountMinor: number; from: string }
  | {
      kind: "leave_regime";
      level: "danger";
      thresholdKey: string;
      amountMinor: number;
      legalFormCode: string;
      from: string;
    }
  | {
      kind: "ceiling_first_year";
      level: "warn";
      thresholdKey: string;
      amountMinor: number;
      legalFormCode: string;
      from: string;
      endsOn: string;
    }
  | { kind: "ceiling_last_year"; level: "info"; thresholdKey: string; amountMinor: number; endsOn: string };

export interface AdviceInput {
  year: number;
  today: string;
  activity: CompanyActivity | null;
  vatCharged: boolean;
  /** VAT already scheduled (today or later): nothing more to say about VAT. */
  vatScheduled: boolean;
  /** A legal form change already scheduled: nothing more to say about the regime ceiling. */
  legalFormScheduled: boolean;
  thresholds: MeasuredThreshold[];
}

/**
 * What the home page tells the user about their structure, from the ceilings and what they did last year.
 * An estimate from cashed payments: the app says so, and says to check with an accountant before acting.
 * Ceilings that depend on the activity are only read once the user said what they do: a wrong activity would
 * give a wrong date, which is worse than none.
 */
export function structureAdvice(input: AdviceInput): StructureAdvice[] {
  const advice: StructureAdvice[] = [];
  const known = input.thresholds.filter(
    (t) => !t.activity || (input.activity !== null && t.activity === input.activity),
  );
  if (input.activity === null && input.thresholds.some((t) => t.activity))
    advice.push({ kind: "choose_activity", level: "info" });
  const nextJanuary = `${input.year + 1}-01-01`;

  if (!input.vatCharged && !input.vatScheduled) {
    const major = known.find((t) => t.effect === "vat_immediately");
    const base = known.find((t) => t.effect === "vat_next_year");
    if (major && major.previousMinor > major.amountMinor) {
      // Last year went past the higher threshold: VAT started during last year.
      advice.push({
        kind: "vat_since_last_year",
        level: "danger",
        thresholdKey: major.key,
        amountMinor: major.amountMinor,
        from: input.today,
      });
    } else if (major && major.currentMinor > major.amountMinor) {
      advice.push({
        kind: "vat_now",
        level: "danger",
        thresholdKey: major.key,
        amountMinor: major.amountMinor,
        from: input.today,
        crossedOn: major.crossedOn ?? null,
      });
    } else if (base && base.previousMinor > base.amountMinor) {
      advice.push({
        kind: "vat_since_january",
        level: "danger",
        thresholdKey: base.key,
        amountMinor: base.amountMinor,
        year: input.year,
        from: input.today,
      });
    } else if (base && base.currentMinor > base.amountMinor) {
      advice.push({
        kind: "vat_next_year",
        level: "warn",
        thresholdKey: base.key,
        amountMinor: base.amountMinor,
        from: nextJanuary,
      });
    }
  }

  if (!input.legalFormScheduled) {
    for (const t of known.filter((k) => k.effect === "leave_regime" && k.exitTo)) {
      const overNow = t.currentMinor > t.amountMinor;
      const overBefore = t.previousMinor > t.amountMinor;
      const exitTo = t.exitTo as string;
      if (overNow && overBefore) {
        advice.push({
          kind: "leave_regime",
          level: "danger",
          thresholdKey: t.key,
          amountMinor: t.amountMinor,
          legalFormCode: exitTo,
          from: nextJanuary,
        });
      } else if (overNow) {
        advice.push({
          kind: "ceiling_first_year",
          level: "warn",
          thresholdKey: t.key,
          amountMinor: t.amountMinor,
          legalFormCode: exitTo,
          from: nextJanuary,
          endsOn: `${input.year + 2}-01-01`,
        });
      } else if (overBefore) {
        advice.push({
          kind: "ceiling_last_year",
          level: "info",
          thresholdKey: t.key,
          amountMinor: t.amountMinor,
          endsOn: nextJanuary,
        });
      }
    }
  }
  return advice;
}
