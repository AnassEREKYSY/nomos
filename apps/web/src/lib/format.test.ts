import { describe, expect, it } from "vitest";
import { formatMoney, formatRate, minorToInput } from "./format";

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

describe("format", () => {
  it("formats cents as French euros", () => {
    expect(plain(formatMoney(180_000, "EUR"))).toBe("1 800,00 €");
    expect(plain(formatMoney(5, "EUR"))).toBe("0,05 €");
  });

  it("formats basis points as a percentage", () => {
    expect(formatRate(2000)).toBe("20 %");
    expect(formatRate(550)).toBe("5,5 %");
    expect(formatRate(0)).toBe("0 %");
  });

  it("turns cents back into an editable price without floats", () => {
    expect(minorToInput(45_000)).toBe("450,00");
    expect(minorToInput(5)).toBe("0,05");
    expect(minorToInput(123_456_789)).toBe("1234567,89");
  });
});
