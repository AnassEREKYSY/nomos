import { describe, expect, it } from "vitest";
import { moneySchema, toMinorUnits } from "./money.js";

describe("toMinorUnits", () => {
  it.each([
    ["12.50", 1250],
    ["12.5", 1250],
    ["0", 0],
    ["1000", 100000],
    ["-3.07", -307],
  ])("converts %s to %i", (input, expected) => {
    expect(toMinorUnits(input)).toBe(expected);
  });

  it("rejects more decimals than the currency allows", () => {
    expect(() => toMinorUnits("1.005")).toThrow(/Too many decimals/);
  });

  it("rejects malformed input", () => {
    expect(() => toMinorUnits("12,50")).toThrow(/Invalid decimal/);
    expect(() => toMinorUnits("abc")).toThrow(/Invalid decimal/);
  });
});

describe("moneySchema", () => {
  it("accepts integer minor units with an ISO currency", () => {
    expect(moneySchema.parse({ amountMinor: 1250, currency: "EUR" })).toEqual({
      amountMinor: 1250,
      currency: "EUR",
    });
  });

  it("rejects floats and lowercase currencies", () => {
    expect(moneySchema.safeParse({ amountMinor: 12.5, currency: "EUR" }).success).toBe(false);
    expect(moneySchema.safeParse({ amountMinor: 1250, currency: "eur" }).success).toBe(false);
  });
});
