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
    mentions: z.array(z.union([disabledMentionSchema, mentionSchema])),
    thresholds: z.array(thresholdSchema),
    contributions: z.array(contributionRateSchema),
  })
  .partial();

export type RuleSetData = z.infer<typeof ruleSetDataSchema>;
export type Mention = z.infer<typeof mentionSchema>;
type MentionEntry = Mention | z.infer<typeof disabledMentionSchema>;

export interface ResolvedRules {
  vat: { charged: boolean; rates: z.infer<typeof vatRateSchema>[]; defaultRateCode: string | null };
  company: { requiredFields: string[] };
  client: { requiredFieldsB2b: string[] };
  numbering: {
    invoicePattern: string;
    quotePattern: string;
    creditNotePattern: string;
    resetEvery: "never" | "year";
  };
  payment: { defaultTermDays: number; maxTermDays: number | null };
  mentions: Mention[];
  thresholds: z.infer<typeof thresholdSchema>[];
  contributions: z.infer<typeof contributionRateSchema>[];
}

function emptyRules(): ResolvedRules {
  return {
    vat: { charged: true, rates: [], defaultRateCode: null },
    company: { requiredFields: [] },
    client: { requiredFieldsB2b: [] },
    numbering: {
      invoicePattern: "F-{YYYY}-{SEQ:5}",
      quotePattern: "D-{YYYY}-{SEQ:5}",
      creditNotePattern: "AV-{YYYY}-{SEQ:5}",
      resetEvery: "never",
    },
    payment: { defaultTermDays: 30, maxTermDays: null },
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
