import { z } from "zod";

/**
 * The rules engine contract.
 *
 * A rule set is stored per scope: country, optionally region, optionally legal form.
 * At runtime the app resolves the effective rules for a company by merging, in order:
 *   country rules -> region rules -> legal form rules
 * Later scopes only declare what differs. Adding a country means adding data that matches this schema.
 */

const basisPoints = z.number().int().min(0).max(10_000); // 2000 bp = 20.00 %

export const vatRateSchema = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
  rateBp: basisPoints,
});

export const mentionSchema = z.object({
  /** Stable key, so a narrower scope can override or disable a mention from a wider one. */
  key: z.string().min(1),
  text: z.string().min(1),
  /** Where the mention must appear. */
  appliesTo: z.array(z.enum(["quote", "invoice", "credit_note"])).min(1),
  /** Only for business clients (B2B) when true. */
  b2bOnly: z.boolean().default(false),
  /** Only when the company made this choice: "vat_on_debits" = it pays VAT on invoicing, not on payment. */
  when: z.enum(["vat_on_debits"]).optional(),
  enabled: z.literal(true).default(true),
});

/** A narrower scope removes an inherited mention by its key, without repeating its text. */
export const disabledMentionSchema = z.object({
  key: z.string().min(1),
  enabled: z.literal(false),
});

export const thresholdSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  amountMinor: z.number().int().nonnegative(),
  /** Warn the user when revenue reaches this share of the threshold. */
  warnAtBp: basisPoints.default(8_000),
  /** Which revenue it limits, when the law sets one ceiling per activity. Absent = all revenue. */
  activity: z.enum(["sales", "services"]).optional(),
  /**
   * What crossing it does, so the app can say what to do and when:
   * - leave_regime: the regime ends on 1 January after two calendar years over it in a row (French micro);
   *   `exitTo` names the legal form the business moves to.
   * - vat_next_year: VAT is due from 1 January of the next year (French "seuil de base").
   * - vat_immediately: VAT is due from the day it is crossed (French "seuil majoré").
   */
  effect: z.enum(["leave_regime", "vat_next_year", "vat_immediately"]).optional(),
  exitTo: z.string().min(1).optional(),
});

export const contributionRateSchema = z.object({
  activity: z.string().min(1),
  label: z.string().min(1),
  rateBp: basisPoints,
});

export const ruleSetDataSchema = z
  .object({
    vat: z
      .object({
        /** false = the business does not charge VAT (e.g. French "franchise en base"). */
        charged: z.boolean(),
        /** The mention that says VAT isn't charged; it goes once the business charges VAT. */
        exemptionMentionKey: z.string().min(1).nullable(),
        rates: z.array(vatRateSchema),
        defaultRateCode: z.string().nullable(),
      })
      .partial(),
    company: z
      .object({
        /** Company fields that must be filled before issuing a document, e.g. "siren", "vatNumber". */
        requiredFields: z.array(z.string()),
      })
      .partial(),
    client: z
      .object({
        requiredFieldsB2b: z.array(z.string()),
      })
      .partial(),
    numbering: z
      .object({
        /** Tokens: {YYYY}, {YY}, {MM}, {SEQ:n} (zero padded to n digits). */
        invoicePattern: z.string(),
        quotePattern: z.string(),
        creditNotePattern: z.string(),
        /** Gapless sequence reset period. */
        resetEvery: z.enum(["never", "year"]),
      })
      .partial(),
    payment: z
      .object({
        defaultTermDays: z.number().int().min(0).max(365),
        maxTermDays: z.number().int().min(0).max(365).nullable(),
      })
      .partial(),
    documents: z
      .object({
        /** What an invoice must say about the operation it bills, per category. null = nothing to print. */
        operationCategories: z
          .object({ goods: z.string(), services: z.string(), mixed: z.string() })
          .nullable(),
        /** The box a client signs on a quote to accept it. */
        quoteAcceptance: z.object({ title: z.string().min(1), lines: z.array(z.string()) }).nullable(),
      })
      .partial(),
    mentions: z.array(z.union([disabledMentionSchema, mentionSchema])),
    thresholds: z.array(thresholdSchema),
    contributions: z.array(contributionRateSchema),
  })
  .partial();

export type RuleSetData = z.infer<typeof ruleSetDataSchema>;
export type Mention = z.infer<typeof mentionSchema>;
type MentionEntry = Mention | z.infer<typeof disabledMentionSchema>;

export interface ResolvedRules {
  vat: {
    charged: boolean;
    rates: z.infer<typeof vatRateSchema>[];
    defaultRateCode: string | null;
    exemptionMentionKey: string | null;
  };
  company: { requiredFields: string[] };
  client: { requiredFieldsB2b: string[] };
  numbering: {
    invoicePattern: string;
    quotePattern: string;
    creditNotePattern: string;
    resetEvery: "never" | "year";
  };
  payment: { defaultTermDays: number; maxTermDays: number | null };
  documents: {
    operationCategories: { goods: string; services: string; mixed: string } | null;
    quoteAcceptance: { title: string; lines: string[] } | null;
  };
  mentions: Mention[];
  thresholds: z.infer<typeof thresholdSchema>[];
  contributions: z.infer<typeof contributionRateSchema>[];
}

function emptyRules(): ResolvedRules {
  return {
    vat: { charged: true, rates: [], defaultRateCode: null, exemptionMentionKey: null },
    company: { requiredFields: [] },
    client: { requiredFieldsB2b: [] },
    numbering: {
      invoicePattern: "F-{YYYY}-{SEQ:5}",
      quotePattern: "D-{YYYY}-{SEQ:5}",
      creditNotePattern: "AV-{YYYY}-{SEQ:5}",
      resetEvery: "never",
    },
    payment: { defaultTermDays: 30, maxTermDays: null },
    documents: { operationCategories: null, quoteAcceptance: null },
    mentions: [],
    thresholds: [],
    contributions: [],
  };
}

function mergeByKey<T>(base: T[], next: T[] | undefined, keyOf: (item: T) => string): T[] {
  if (!next) return base;
  const merged = new Map(base.map((item) => [keyOf(item), item]));
  for (const item of next) merged.set(keyOf(item), item);
  return [...merged.values()];
}

/**
 * Merges rule sets from the widest scope to the narrowest.
 * Objects merge field by field, lists merge by key (a narrower scope replaces an item with the same key),
 * except `vat.rates` and `requiredFields`, which a narrower scope replaces as a whole when it declares them.
 */
export function resolveRules(...layers: RuleSetData[]): ResolvedRules {
  const parsed = layers.map((layer) => ruleSetDataSchema.parse(layer));
  const result = parsed.reduce<ResolvedRules>(
    (acc, layer) => ({
      vat: { ...acc.vat, ...layer.vat },
      company: { ...acc.company, ...layer.company },
      client: { ...acc.client, ...layer.client },
      numbering: { ...acc.numbering, ...layer.numbering },
      payment: { ...acc.payment, ...layer.payment },
      documents: { ...acc.documents, ...layer.documents },
      mentions: mergeByKey<MentionEntry>(acc.mentions, layer.mentions, (m) => m.key).filter(
        (m): m is Mention => m.enabled,
      ),
      thresholds: mergeByKey(acc.thresholds, layer.thresholds, (t) => t.key),
      contributions: mergeByKey(acc.contributions, layer.contributions, (c) => c.activity),
    }),
    emptyRules(),
  );
  return result;
}

/** Mentions to print on a given document. */
export function mentionsFor(
  rules: ResolvedRules,
  documentKind: "quote" | "invoice" | "credit_note",
  clientKind: "business" | "individual",
): Mention[] {
  return rules.mentions.filter(
    (m) => m.appliesTo.includes(documentKind) && (!m.b2bOnly || clientKind === "business"),
  );
}

export type Threshold = z.infer<typeof thresholdSchema>;

/**
 * The rules of a business that charges VAT although its legal form doesn't by default (a French micro-entrepreneur
 * past the franchise, or who opted in): VAT on, the country's rates, no exemption mention, and the VAT franchise
 * ceilings no longer apply.
 */
export function withVatLiability(rules: ResolvedRules, country: ResolvedRules): ResolvedRules {
  if (rules.vat.charged) return rules;
  const exemption = rules.vat.exemptionMentionKey;
  return {
    ...rules,
    vat: {
      charged: true,
      rates: country.vat.rates,
      defaultRateCode: country.vat.defaultRateCode,
      exemptionMentionKey: null,
    },
    // An invoice that charges VAT must carry the seller's VAT number.
    company: {
      ...rules.company,
      requiredFields: rules.company.requiredFields.includes("vatNumber")
        ? rules.company.requiredFields
        : [...rules.company.requiredFields, "vatNumber"],
    },
    mentions: rules.mentions.filter((m) => m.key !== exemption),
    thresholds: rules.thresholds.filter(
      (t) => t.effect !== "vat_next_year" && t.effect !== "vat_immediately",
    ),
  };
}

/** The ceilings that apply to a business: those of its activity, or all of them while it hasn't said. */
export function thresholdsFor(rules: ResolvedRules, activity: "sales" | "services" | null): Threshold[] {
  return rules.thresholds.filter((t) => !activity || !t.activity || t.activity === activity);
}
