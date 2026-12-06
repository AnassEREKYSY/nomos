import { describe, expect, it } from "vitest";
import {
  addDays,
  computeTotals,
  invoiceDraftSchema,
  lineInputSchema,
  lineNetMinor,
  milliToQuantity,
  quantityToMilli,
  todayIn,
  vatOf,
} from "./documents.js";

describe("quantities", () => {
  it("reads French and English decimals, up to 3 places", () => {
    expect(quantityToMilli("1,5")).toBe(1500);
    expect(quantityToMilli("1.5")).toBe(1500);
    expect(quantityToMilli(2)).toBe(2000);
    expect(quantityToMilli("0.125")).toBe(125);
  });

  it("refuses zero, negatives, 4 decimals and words", () => {
    for (const bad of ["0", "-1", "1.2345", "abc", "", "1e3"]) expect(quantityToMilli(bad)).toBeNull();
  });

  it("stores a canonical text", () => {
    expect(milliToQuantity(1500)).toBe("1.5");
    expect(milliToQuantity(2000)).toBe("2");
    expect(milliToQuantity(125)).toBe("0.125");
  });
});

describe("line amounts", () => {
  it("multiplies price by quantity and applies the discount, rounding once", () => {
    expect(lineNetMinor(9_000, 4_000, 0)).toBe(36_000); // 4 × 90,00
    expect(lineNetMinor(1_999, 1_500, 0)).toBe(2_999); // 1.5 × 19,99 = 29,985 → 29,99
    expect(lineNetMinor(10_000, 1_000, 1_250)).toBe(8_750); // −12.5 %
    expect(lineNetMinor(333, 3_000, 0)).toBe(999);
  });

  it("rounds VAT half away from zero", () => {
    expect(vatOf(2_999, 2_000)).toBe(600); // 599.8
    expect(vatOf(25, 2_000)).toBe(5);
    expect(vatOf(1_005, 550)).toBe(55); // 55.275
    expect(vatOf(0, 2_000)).toBe(0);
  });

  it("handles the largest accepted line without losing a cent", () => {
    // 1 000 000 × 10 000,00 € = 10 billion euros, the cap for one line.
    expect(lineNetMinor(1_000_000, 1_000_000_000, 0)).toBe(1_000_000_000_000);
    expect(Number.isSafeInteger(lineNetMinor(1_000_000, 1_000_000_000, 0) * 1.2 * 200)).toBe(true);
  });
});

describe("computeTotals", () => {
  it("adds VAT per rate on the sum of the lines at that rate", () => {
    // Three lines at 20 % whose VAT, rounded line by line, would be 0,07 € too much.
    const lines = [1, 2, 3].map(() => ({
      quantity: "1",
      unitPriceMinor: 1_001,
      discountBp: 0,
      vatRateBp: 2_000,
    }));
    const totals = computeTotals(lines, true);
    expect(totals.subtotalMinor).toBe(3_003);
    expect(totals.vatByRate).toEqual([{ rateBp: 2_000, baseMinor: 3_003, vatMinor: 601 }]);
    expect(totals.vatMinor).toBe(601);
    expect(totals.totalMinor).toBe(3_604);
  });

  it("lists several rates, highest first", () => {
    const totals = computeTotals(
      [
        { quantity: "2", unitPriceMinor: 1_000, discountBp: 0, vatRateBp: 550 },
        { quantity: "1", unitPriceMinor: 5_000, discountBp: 0, vatRateBp: 2_000 },
      ],
      true,
    );
    expect(totals.vatByRate.map((r) => r.rateBp)).toEqual([2_000, 550]);
    expect(totals.vatMinor).toBe(1_000 + 110);
    expect(totals.totalMinor).toBe(7_000 + 1_110);
  });

  it("charges no VAT at all when the company doesn't, whatever the lines say", () => {
    const totals = computeTotals(
      [{ quantity: "1", unitPriceMinor: 10_000, discountBp: 0, vatRateBp: 2_000 }],
      false,
    );
    expect(totals.vatMinor).toBe(0);
    expect(totals.vatByRate).toEqual([{ rateBp: 0, baseMinor: 10_000, vatMinor: 0 }]);
    expect(totals.totalMinor).toBe(10_000);
  });

  it("gives zeros for no lines", () => {
    expect(computeTotals([], true)).toMatchObject({
      subtotalMinor: 0,
      vatMinor: 0,
      totalMinor: 0,
      vatByRate: [],
    });
  });
});

describe("dates", () => {
  it("takes today in the company's time zone, not UTC", () => {
    // 23:30 UTC on 31 December is already 1 January in Paris.
    const now = new Date("2026-12-31T23:30:00Z");
    expect(todayIn("Europe/Paris", now)).toBe("2027-01-01");
    expect(todayIn("UTC", now)).toBe("2026-12-31");
    expect(todayIn("America/New_York", now)).toBe("2026-12-31");
  });

  it("adds days across months, years and leap days", () => {
    expect(addDays("2026-12-07", 30)).toBe("2027-01-06");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-01-31", 0)).toBe("2026-01-31");
  });
});

describe("schemas", () => {
  it("normalises a line", () => {
    expect(
      lineInputSchema.parse({ description: " Logo ", quantity: "1,50", unitPriceMinor: 45_000 }),
    ).toEqual({
      description: "Logo",
      quantity: "1.5",
      unitPriceMinor: 45_000,
      discountBp: 0,
      vatRateBp: 0,
    });
  });

  it("refuses a line above the per-line cap, where totals could stop being exact", () => {
    const huge = lineInputSchema.safeParse({
      description: "x",
      quantity: "9999999",
      unitPriceMinor: 1_000_000_000,
    });
    expect(huge.success).toBe(false);
  });

  it("refuses a line without description, a zero quantity or a float price", () => {
    expect(lineInputSchema.safeParse({ description: "", quantity: "1", unitPriceMinor: 1 }).success).toBe(
      false,
    );
    expect(lineInputSchema.safeParse({ description: "x", quantity: "0", unitPriceMinor: 1 }).success).toBe(
      false,
    );
    expect(lineInputSchema.safeParse({ description: "x", quantity: "1", unitPriceMinor: 1.5 }).success).toBe(
      false,
    );
  });

  it("lets a draft have no lines yet, and drops unknown keys such as a number or a status", () => {
    const parsed = invoiceDraftSchema.parse({
      clientId: "6f1c1f9e-6c43-4b6f-9a5e-2f1c7a1f4a10",
      lines: [],
      number: "F-1",
      status: "paid",
      totalMinor: 1,
    });
    expect(parsed).toEqual({ clientId: "6f1c1f9e-6c43-4b6f-9a5e-2f1c7a1f4a10", lines: [] });
  });
});
