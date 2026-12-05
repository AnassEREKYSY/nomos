import { describe, expect, it } from "vitest";
import { mentionsFor, resolveRules, type RuleSetData } from "./rules.js";

const country: RuleSetData = {
  vat: {
    charged: true,
    rates: [
      { code: "standard", label: "20 %", rateBp: 2000 },
      { code: "reduced", label: "10 %", rateBp: 1000 },
    ],
    defaultRateCode: "standard",
  },
  numbering: { resetEvery: "never" },
  mentions: [
    {
      key: "late_penalty",
      text: "Late penalties apply.",
      appliesTo: ["invoice"],
      b2bOnly: true,
      enabled: true,
    },
    {
      key: "recovery_fee",
      text: "40 EUR recovery fee.",
      appliesTo: ["invoice"],
      b2bOnly: true,
      enabled: true,
    },
  ],
};

const microEntrepreneur: RuleSetData = {
  vat: { charged: false, rates: [], defaultRateCode: null },
  company: { requiredFields: ["siren"] },
  mentions: [
    {
      key: "vat_exemption",
      text: "TVA non applicable, art. 293 B du CGI",
      appliesTo: ["quote", "invoice"],
      b2bOnly: false,
      enabled: true,
    },
  ],
  thresholds: [{ key: "services", label: "Services ceiling", amountMinor: 8_360_000, warnAtBp: 8000 }],
};

describe("resolveRules", () => {
  it("lets a legal form override the country VAT treatment", () => {
    const rules = resolveRules(country, microEntrepreneur);
    expect(rules.vat.charged).toBe(false);
    expect(rules.vat.rates).toEqual([]);
  });

  it("keeps country rules the legal form does not mention", () => {
    const rules = resolveRules(country, microEntrepreneur);
    expect(rules.mentions.map((m) => m.key)).toEqual(["late_penalty", "recovery_fee", "vat_exemption"]);
  });

  it("lets a narrower scope disable an inherited mention", () => {
    const rules = resolveRules(country, {
      mentions: [{ key: "recovery_fee", enabled: false }],
    });
    expect(rules.mentions.map((m) => m.key)).toEqual(["late_penalty"]);
  });

  it("lets an even narrower scope bring a disabled mention back", () => {
    const rules = resolveRules(
      country,
      { mentions: [{ key: "recovery_fee", enabled: false }] },
      { mentions: [{ key: "recovery_fee", text: "Back.", appliesTo: ["invoice"], b2bOnly: true }] },
    );
    expect(rules.mentions.find((m) => m.key === "recovery_fee")?.text).toBe("Back.");
  });

  it("falls back to safe defaults when a layer is empty", () => {
    const rules = resolveRules({});
    expect(rules.vat.charged).toBe(true);
    expect(rules.payment.defaultTermDays).toBe(30);
  });

  it("does not mutate the defaults between calls", () => {
    resolveRules(microEntrepreneur);
    expect(resolveRules({}).thresholds).toEqual([]);
  });

  it("rejects malformed rule data", () => {
    expect(() => resolveRules({ vat: { rates: [{ code: "x", label: "x", rateBp: 20_000 }] } })).toThrow();
  });
});

describe("mentionsFor", () => {
  const rules = resolveRules(country, microEntrepreneur);

  it("prints B2B-only mentions for business clients", () => {
    expect(mentionsFor(rules, "invoice", "business").map((m) => m.key)).toContain("late_penalty");
  });

  it("hides B2B-only mentions for individuals", () => {
    expect(mentionsFor(rules, "invoice", "individual").map((m) => m.key)).toEqual(["vat_exemption"]);
  });

  it("filters by document kind", () => {
    expect(mentionsFor(rules, "quote", "business").map((m) => m.key)).toEqual(["vat_exemption"]);
  });
});
