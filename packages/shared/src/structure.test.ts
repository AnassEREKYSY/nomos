import { describe, expect, it } from "vitest";
import { resolveRules, thresholdsFor, withVatLiability } from "./rules.js";
import { type MeasuredThreshold, structureAdvice } from "./structure.js";

const country = resolveRules({
  vat: {
    charged: true,
    rates: [{ code: "standard", label: "20 %", rateBp: 2000 }],
    defaultRateCode: "standard",
  },
  mentions: [{ key: "late_fee", text: "Pénalités…", appliesTo: ["invoice"], b2bOnly: true, enabled: true }],
});
const micro = resolveRules(
  {
    vat: {
      charged: true,
      rates: [{ code: "standard", label: "20 %", rateBp: 2000 }],
      defaultRateCode: "standard",
    },
  },
  {
    vat: { charged: false, rates: [], defaultRateCode: null, exemptionMentionKey: "vat_exemption" },
    mentions: [
      {
        key: "vat_exemption",
        text: "TVA non applicable, art. 293 B du CGI",
        appliesTo: ["invoice"],
        b2bOnly: false,
        enabled: true,
      },
      { key: "individual_entrepreneur", text: "EI", appliesTo: ["invoice"], b2bOnly: false, enabled: true },
    ],
    thresholds: [
      {
        key: "micro_services",
        label: "Micro",
        amountMinor: 8_360_000,
        warnAtBp: 8000,
        activity: "services",
        effect: "leave_regime",
        exitTo: "ei",
      },
      {
        key: "vat_services",
        label: "Base",
        amountMinor: 3_750_000,
        warnAtBp: 8000,
        activity: "services",
        effect: "vat_next_year",
      },
      {
        key: "vat_services_major",
        label: "Majoré",
        amountMinor: 4_125_000,
        warnAtBp: 8000,
        activity: "services",
        effect: "vat_immediately",
      },
      {
        key: "vat_sales",
        label: "Base ventes",
        amountMinor: 8_500_000,
        warnAtBp: 8000,
        activity: "sales",
        effect: "vat_next_year",
      },
    ],
  },
);

describe("withVatLiability", () => {
  it("turns VAT on with the country's rates, drops the exemption mention and the franchise ceilings", () => {
    const rules = withVatLiability(micro, country);
    expect(rules.vat).toEqual({
      charged: true,
      rates: [{ code: "standard", label: "20 %", rateBp: 2000 }],
      defaultRateCode: "standard",
      exemptionMentionKey: null,
    });
    expect(rules.mentions.map((m) => m.key)).toEqual(["individual_entrepreneur"]);
    expect(rules.thresholds.map((t) => t.key)).toEqual(["micro_services"]);
  });

  it("leaves rules that already charge VAT alone", () => {
    expect(withVatLiability(country, country)).toBe(country);
  });
});

describe("thresholdsFor", () => {
  it("keeps the activity's ceilings, or all of them until the activity is known", () => {
    expect(thresholdsFor(micro, "sales").map((t) => t.key)).toEqual(["vat_sales"]);
    expect(thresholdsFor(micro, null)).toHaveLength(4);
  });
});

const measured = (current: number, previous = 0): MeasuredThreshold[] =>
  thresholdsFor(micro, "services").map((t) => ({ ...t, currentMinor: current, previousMinor: previous }));
const base = {
  year: 2026,
  today: "2026-10-12",
  activity: "services" as const,
  vatCharged: false,
  vatScheduled: false,
  legalFormScheduled: false,
};

describe("structureAdvice", () => {
  it("asks for the activity before reading per-activity ceilings", () => {
    const all = thresholdsFor(micro, null).map((t) => ({
      ...t,
      currentMinor: 9_000_000,
      previousMinor: 9_000_000,
    }));
    expect(structureAdvice({ ...base, activity: null, thresholds: all })).toEqual([
      { kind: "choose_activity", level: "info" },
    ]);
  });

  it("says nothing under the ceilings", () => {
    expect(structureAdvice({ ...base, thresholds: measured(3_000_000) })).toEqual([]);
  });

  it("VAT from 1 January next year past the base threshold", () => {
    expect(structureAdvice({ ...base, thresholds: measured(3_900_000) })).toEqual([
      {
        kind: "vat_next_year",
        level: "warn",
        thresholdKey: "vat_services",
        amountMinor: 3_750_000,
        from: "2027-01-01",
      },
    ]);
  });

  it("VAT from today past the higher threshold", () => {
    const crossed = measured(4_200_000).map((t) => ({ ...t, crossedOn: "2026-09-03" }));
    expect(structureAdvice({ ...base, thresholds: crossed })[0]).toMatchObject({
      kind: "vat_now",
      from: "2026-10-12",
      crossedOn: "2026-09-03",
    });
  });

  it("VAT has been due since January when last year passed the base threshold", () => {
    expect(structureAdvice({ ...base, thresholds: measured(1_000_000, 3_900_000) })[0]).toMatchObject({
      kind: "vat_since_january",
      year: 2026,
    });
  });

  it("VAT started during last year when last year passed the higher threshold", () => {
    expect(structureAdvice({ ...base, thresholds: measured(0, 4_200_000) })[0]).toMatchObject({
      kind: "vat_since_last_year",
    });
  });

  it("a VAT liability requires the VAT number", () => {
    expect(withVatLiability(micro, country).company.requiredFields).toContain("vatNumber");
  });

  it("nothing about VAT once it is charged or scheduled", () => {
    expect(structureAdvice({ ...base, vatScheduled: true, thresholds: measured(4_200_000) })).toEqual([]);
    expect(structureAdvice({ ...base, vatCharged: true, thresholds: measured(4_200_000) })).toEqual([]);
  });

  it("the micro ceiling: first year over, then the second year ends the regime", () => {
    const first = structureAdvice({ ...base, vatCharged: true, thresholds: measured(9_000_000, 5_000_000) });
    expect(first).toEqual([
      {
        kind: "ceiling_first_year",
        level: "warn",
        thresholdKey: "micro_services",
        amountMinor: 8_360_000,
        legalFormCode: "ei",
        from: "2027-01-01",
        endsOn: "2028-01-01",
      },
    ]);
    const second = structureAdvice({ ...base, vatCharged: true, thresholds: measured(9_000_000, 9_000_000) });
    expect(second).toEqual([
      {
        kind: "leave_regime",
        level: "danger",
        thresholdKey: "micro_services",
        amountMinor: 8_360_000,
        legalFormCode: "ei",
        from: "2027-01-01",
      },
    ]);
    const lastOnly = structureAdvice({
      ...base,
      vatCharged: true,
      thresholds: measured(1_000_000, 9_000_000),
    });
    expect(lastOnly[0]).toMatchObject({ kind: "ceiling_last_year", endsOn: "2027-01-01" });
    expect(
      structureAdvice({
        ...base,
        vatCharged: true,
        legalFormScheduled: true,
        thresholds: measured(9_000_000, 9_000_000),
      }),
    ).toEqual([]);
  });
});
