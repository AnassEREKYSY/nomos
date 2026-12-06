import { computeTotals } from "@nomos/shared";
import { describe, expect, it } from "vitest";
import { addByRate, creditTotals } from "../src/modules/documents/lines.js";

const at20 = (base: number) =>
  computeTotals([{ quantity: "1", unitPriceMinor: base, discountBp: 0, vatRateBp: 2000 }], true);

describe("creditTotals", () => {
  it("keeps rate × base while base is left over, and never more VAT than is left", () => {
    const remaining = new Map([[2000, { base: 10_000, vat: 2_000, notes: 0 }]]);
    expect(creditTotals(at20(3_333), remaining).vatMinor).toBe(667);
    const almostNoVat = new Map([[2000, { base: 10_000, vat: 500, notes: 3 }]]);
    expect(creditTotals(at20(3_333), almostNoVat).vatMinor).toBe(500);
  });

  it("gives the note that closes a rate exactly the VAT left, within a cent per earlier note", () => {
    const remaining = addByRate(new Map(), []);
    remaining.set(2000, { base: 3_333, vat: 666, notes: 2 });
    const totals = creditTotals(at20(3_333), remaining);
    expect(totals).toMatchObject({ vatMinor: 666, totalMinor: 3_999 });
    expect(totals.vatByRate).toEqual([{ rateBp: 2000, baseMinor: 3_333, vatMinor: 666 }]);
  });

  it("refuses a closing note whose VAT left is far from what its base explains", () => {
    // 100 notes of 0,01 € rounding to 0 VAT would leave 20 € of VAT on the last cent.
    const remaining = new Map([[2000, { base: 1, vat: 2_000, notes: 100 }]]);
    expect(() => creditTotals(at20(1), remaining)).toThrow(/doesn't match/);
  });
});
