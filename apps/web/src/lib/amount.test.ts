import { describe, expect, it } from "vitest";
import { parseAmount } from "./amount";

describe("parseAmount", () => {
  it.each([
    ["1 000", 100_000],
    ["1000,50", 100_050],
    ["1.000,50", 100_050],
    ["1,000.50", 100_050],
    ["1000.5", 100_050],
    ["1.000", 100_000],
    ["1 000 000 €", 100_000_000],
    ["0", 0],
  ])("reads %s", (input, cents) => {
    expect(parseAmount(input)).toEqual({ kind: "ok", cents });
  });

  it("tells empty and invalid apart", () => {
    expect(parseAmount("  ")).toEqual({ kind: "empty" });
    for (const input of ["abc", "1,2,3", "-5", "1.000.5", "12,345.6.7", "1,00,000.50"]) {
      expect(parseAmount(input), input).toEqual({ kind: "invalid" });
    }
  });

  it("refuses more than two decimals", () => {
    expect(parseAmount("10,505")).toEqual({ kind: "invalid" });
  });
});
