import { type RuleSetData } from "@nomos/shared";

/**
 * France, rules in force from 1 January 2026.
 * Every figure here comes from an official or professional source listed in `sources`.
 * Yearly update: close this period (valid_to) and add a new rule set. Never edit a past period.
 */

export const FRANCE_VALID_FROM = "2026-01-01";

const LATE_PENALTY_TEXT =
  "En cas de retard de paiement, des pénalités de retard sont exigibles au taux de trois fois le taux " +
  "d'intérêt légal, ainsi qu'une indemnité forfaitaire pour frais de recouvrement de 40 € " +
  "(art. L441-10 et D441-5 du Code de commerce). Pas d'escompte pour paiement anticipé.";

export const franceCountryRules: RuleSetData = {
  vat: {
    charged: true,
    rates: [
      { code: "standard", label: "20 %", rateBp: 2000 },
      { code: "intermediate", label: "10 %", rateBp: 1000 },
      { code: "reduced", label: "5,5 %", rateBp: 550 },
      { code: "super_reduced", label: "2,1 %", rateBp: 210 },
      { code: "zero", label: "0 %", rateBp: 0 },
    ],
    defaultRateCode: "standard",
  },
  company: { requiredFields: ["siren", "address"] },
  // Since 1 September 2026 an invoice to a business names its SIREN (a client established elsewhere has none).
  client: { requiredFieldsB2b: ["name", "address", "siren"] },
  documents: {
    operationCategories: {
      goods: "Catégorie de l'opération : livraison de biens",
      services: "Catégorie de l'opération : prestation de services",
      mixed: "Catégorie de l'opération : livraison de biens et prestation de services",
    },
    // Not a legal mention: the customary acceptance box, so a signed quote is evidence of the agreement.
    quoteAcceptance: {
      title: "Bon pour accord",
      lines: [
        "Date :",
        "Nom et qualité du signataire :",
        "Signature et cachet, précédés de la mention manuscrite « Bon pour accord »",
      ],
    },
  },
  numbering: {
    invoicePattern: "F-{YYYY}-{SEQ:5}",
    quotePattern: "D-{YYYY}-{SEQ:5}",
    creditNotePattern: "AV-{YYYY}-{SEQ:5}",
    resetEvery: "never",
  },
  // Default 30 days. Legal maximum between businesses: 60 days from the invoice date (art. L441-10).
  payment: { defaultTermDays: 30, maxTermDays: 60 },
  mentions: [
    { key: "late_penalty", text: LATE_PENALTY_TEXT, appliesTo: ["invoice"], b2bOnly: true, enabled: true },
    {
      key: "vat_on_debits",
      text: "Option pour le paiement de la taxe d'après les débits",
      appliesTo: ["invoice", "credit_note"],
      b2bOnly: false,
      when: "vat_on_debits",
      enabled: true,
    },
  ],
};

const SOCIETE_REQUIRED_FIELDS = ["siren", "rcsCity", "address", "shareCapital", "vatNumber"];

export interface LegalFormSeed {
  code: string;
  name: string;
  shortName: string;
  category: "individual" | "company";
  sortOrder: number;
  rules: RuleSetData;
}

export const franceLegalForms: LegalFormSeed[] = [
  {
    code: "micro",
    name: "Micro-entrepreneur (entreprise individuelle au régime micro)",
    shortName: "Micro-entrepreneur",
    category: "individual",
    sortOrder: 1,
    rules: {
      // VAT franchise ("franchise en base"). A micro-entrepreneur who opts for VAT switches to the EI rules.
      vat: { charged: false, rates: [], defaultRateCode: null, exemptionMentionKey: "vat_exemption" },
      company: { requiredFields: ["siren", "address"] },
      mentions: [
        {
          key: "vat_exemption",
          text: "TVA non applicable, art. 293 B du CGI",
          appliesTo: ["quote", "invoice", "credit_note"],
          b2bOnly: false,
          enabled: true,
        },
        {
          key: "individual_entrepreneur",
          text: "Entrepreneur individuel (EI)",
          appliesTo: ["quote", "invoice", "credit_note"],
          b2bOnly: false,
          enabled: true,
        },
      ],
      thresholds: [
        // Micro regime ceilings 2026-2028 (yearly revenue excluding VAT). The regime ends on 1 January after two
        // calendar years over the ceiling in a row; the business stays an EI, au réel.
        {
          key: "micro_ceiling_sales",
          label: "Plafond micro : ventes",
          amountMinor: 20_310_000,
          warnAtBp: 8000,
          activity: "sales",
          effect: "leave_regime",
          exitTo: "ei",
        },
        {
          key: "micro_ceiling_services",
          label: "Plafond micro : services",
          amountMinor: 8_360_000,
          warnAtBp: 8000,
          activity: "services",
          effect: "leave_regime",
          exitTo: "ei",
        },
        // VAT franchise thresholds in force in 2026: past the base, VAT from 1 January next year; past the higher
        // threshold ("seuil majoré"), VAT from the day it is crossed.
        {
          key: "vat_franchise_sales",
          label: "Franchise TVA : ventes",
          amountMinor: 8_500_000,
          warnAtBp: 8000,
          activity: "sales",
          effect: "vat_next_year",
        },
        {
          key: "vat_franchise_sales_major",
          label: "Franchise TVA : ventes, seuil majoré",
          amountMinor: 9_350_000,
          warnAtBp: 8000,
          activity: "sales",
          effect: "vat_immediately",
        },
        {
          key: "vat_franchise_services",
          label: "Franchise TVA : services",
          amountMinor: 3_750_000,
          warnAtBp: 8000,
          activity: "services",
          effect: "vat_next_year",
        },
        {
          key: "vat_franchise_services_major",
          label: "Franchise TVA : services, seuil majoré",
          amountMinor: 4_125_000,
          warnAtBp: 8000,
          activity: "services",
          effect: "vat_immediately",
        },
      ],
      // Social contributions on cashed revenue, 2026 (estimate shown to the user, never a tax statement).
      contributions: [
        { activity: "sales", label: "Vente de marchandises (BIC)", rateBp: 1230 },
        { activity: "services_bic", label: "Prestations de services (BIC)", rateBp: 2120 },
        { activity: "liberal_ssi", label: "Profession libérale (BNC, SSI)", rateBp: 2560 },
        { activity: "liberal_cipav", label: "Profession libérale (BNC, CIPAV)", rateBp: 2320 },
      ],
    },
  },
  {
    code: "ei",
    name: "Entreprise individuelle (régime réel)",
    shortName: "EI",
    category: "individual",
    sortOrder: 2,
    rules: {
      company: { requiredFields: ["siren", "address", "vatNumber"] },
      mentions: [
        {
          key: "individual_entrepreneur",
          text: "Entrepreneur individuel (EI)",
          appliesTo: ["quote", "invoice", "credit_note"],
          b2bOnly: false,
          enabled: true,
        },
      ],
    },
  },
  {
    code: "eurl",
    name: "Entreprise unipersonnelle à responsabilité limitée",
    shortName: "EURL",
    category: "company",
    sortOrder: 3,
    rules: { company: { requiredFields: SOCIETE_REQUIRED_FIELDS } },
  },
  {
    code: "sarl",
    name: "Société à responsabilité limitée",
    shortName: "SARL",
    category: "company",
    sortOrder: 4,
    rules: { company: { requiredFields: SOCIETE_REQUIRED_FIELDS } },
  },
  {
    code: "sasu",
    name: "Société par actions simplifiée unipersonnelle",
    shortName: "SASU",
    category: "company",
    sortOrder: 5,
    rules: { company: { requiredFields: SOCIETE_REQUIRED_FIELDS } },
  },
  {
    code: "sas",
    name: "Société par actions simplifiée",
    shortName: "SAS",
    category: "company",
    sortOrder: 6,
    rules: { company: { requiredFields: SOCIETE_REQUIRED_FIELDS } },
  },
  {
    code: "sa",
    name: "Société anonyme",
    shortName: "SA",
    category: "company",
    sortOrder: 7,
    rules: { company: { requiredFields: SOCIETE_REQUIRED_FIELDS } },
  },
];

export const FRANCE_SOURCES = [
  "https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales",
  "https://entreprendre.service-public.gouv.fr/vosdroits/F37353",
  "https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000045150248", // C. com. L441-10
  "https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006309293", // CGI art. 293 B
  "https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprise-que-se-passe-t-il-quand-le-seuil-de-chiffre-daffaires-est-depasse",
  "https://www.impots.gouv.fr/facturation-electronique-donnees-de-facture",
  "https://entreprendre.service-public.gouv.fr/vosdroits/F31808",
];

/** Countries listed in the UI but not built yet ("coming soon"). */
export const comingSoonCountries = [
  {
    code: "BE",
    name: "Belgique",
    defaultCurrency: "EUR",
    defaultLocale: "fr-BE",
    timeZone: "Europe/Brussels",
    hasRegions: false,
  },
  {
    code: "MA",
    name: "Maroc",
    defaultCurrency: "MAD",
    defaultLocale: "fr-MA",
    timeZone: "Africa/Casablanca",
    hasRegions: false,
  },
  {
    code: "US",
    name: "United States",
    defaultCurrency: "USD",
    defaultLocale: "en-US",
    timeZone: "America/New_York",
    hasRegions: true,
  },
];
