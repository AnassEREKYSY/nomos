import { describe, expect, it } from "vitest";
import { computeTotals, deductDeposits, depositLines, depositRequestSchema } from "./documents.js";

const quote = {
  number: "D-2026-00004",
  totalMinor: 131_000,
  vatByRate: [
    { rateBp: 2000, baseMinor: 100_000, vatMinor: 20_000 },
    { rateBp: 1000, baseMinor: 10_000, vatMinor: 1_000 },
  ],
};

describe("deposits", () => {
  it("takes a percentage or an amount, never both or neither", () => {
    expect(depositRequestSchema.safeParse({ percentBp: 3000 }).success).toBe(true);
    expect(depositRequestSchema.safeParse({ amountMinor: 10_000 }).success).toBe(true);
    expect(depositRequestSchema.safeParse({}).success).toBe(false);
    expect(depositRequestSchema.safeParse({ percentBp: 3000, amountMinor: 1 }).success).toBe(false);
  });

  it("splits a percentage across the quote's rates", () => {
    const lines = depositLines(quote, { percentBp: 3000 });
    expect(lines.map((l) => [l.unitPriceMinor, l.vatRateBp])).toEqual([
      [30_000, 2000],
      [3_000, 1000],
    ]);
    expect(lines[0]?.description).toBe("Acompte de 30 % sur le devis D-2026-00004 (TVA 20 %)");
    const totals = computeTotals(lines, true);
    expect(totals.totalMinor).toBe(39_300); // 30 % of 131 000
  });

  it("an amount including VAT gives the same share", () => {
    const totals = computeTotals(depositLines(quote, { amountMinor: 39_300 }), true);
    expect(totals.totalMinor).toBe(39_300);
  });

  it("rounds cumulatively: 30 % then 70 % take the quote's bases exactly", () => {
    const odd = {
      number: "D",
      totalMinor: 12_017,
      vatByRate: [
        { rateBp: 2000, baseMinor: 10_005, vatMinor: 2_001 },
        { rateBp: 550, baseMinor: 10, vatMinor: 1 },
      ],
    };
    const first = depositLines(odd, { percentBp: 3000 });
    const firstTotals = computeTotals(first, true);
    const taken = {
      totalMinor: firstTotals.totalMinor,
      baseByRate: new Map(firstTotals.vatByRate.map((r) => [r.rateBp, r.baseMinor])),
    };
    const rest = depositLines(odd, { percentBp: 7000 }, taken);
    const bases = new Map(firstTotals.vatByRate.map((r) => [r.rateBp, r.baseMinor]));
    for (const line of rest)
      bases.set(line.vatRateBp, (bases.get(line.vatRateBp) ?? 0) + line.unitPriceMinor);
    expect(bases.get(2000)).toBe(10_005);
    expect(bases.get(550)).toBe(10);
  });

  it("deducts deposits rate by rate, and refuses more than the invoice", () => {
    const invoice = computeTotals(
      [
        {
          description: "A",
          quantity: "1",
          unitPriceMinor: 100_000,
          discountBp: 0,
          vatRateBp: 2000,
          unit: null,
        },
        {
          description: "B",
          quantity: "1",
          unitPriceMinor: 10_000,
          discountBp: 0,
          vatRateBp: 1000,
          unit: null,
        },
      ],
      true,
    );
    const deposit = computeTotals(depositLines(quote, { percentBp: 3000 }), true);
    const net = deductDeposits(invoice, [deposit]);
    expect(net).toMatchObject({ subtotalMinor: 77_000, vatMinor: 14_700, totalMinor: 91_700 });
    expect(deductDeposits(invoice, [deposit, deposit, deposit, deposit])).toBeNull();
  });
});
