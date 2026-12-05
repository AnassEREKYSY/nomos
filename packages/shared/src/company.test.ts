import { describe, expect, it } from "vitest";
import { createCompanySchema, isLuhnValid, sirenSchema } from "./company.js";

describe("sirenSchema", () => {
  it("accepts a valid SIREN with spaces", () => {
    expect(sirenSchema.parse("100 000 009")).toBe("100000009");
  });

  it("refuses a wrong checksum or length", () => {
    expect(sirenSchema.safeParse("100000008").success).toBe(false);
    expect(sirenSchema.safeParse("12345").success).toBe(false);
  });

  it("implements Luhn", () => {
    expect(isLuhnValid("79927398713")).toBe(true);
    expect(isLuhnValid("79927398710")).toBe(false);
  });
});

describe("createCompanySchema", () => {
  it("turns empty optional fields into undefined", () => {
    const parsed = createCompanySchema.parse({
      countryCode: "FR",
      legalFormCode: "sasu",
      legalName: " Studio Hadi ",
      vatNumber: "",
    });
    expect(parsed.legalName).toBe("Studio Hadi");
    expect(parsed.vatNumber).toBeUndefined();
    expect(parsed.identifiers).toEqual({});
  });

  it("refuses identifier keys that are not simple names", () => {
    const result = createCompanySchema.safeParse({
      countryCode: "FR",
      legalFormCode: "sasu",
      legalName: "X",
      identifiers: { "__proto__ ": "x" },
    });
    expect(result.success).toBe(false);
  });

  it("treats empty identifiers and an empty email as not provided", () => {
    const parsed = createCompanySchema.parse({
      countryCode: "FR",
      legalFormCode: "sasu",
      legalName: "X",
      identifiers: { siren: "", rcsCity: "Paris" },
      email: "",
    });
    expect(parsed.identifiers).toEqual({ rcsCity: "Paris" });
    expect(parsed.email).toBeUndefined();
  });

  it("refuses more than 10 identifiers", () => {
    const identifiers = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`id${i}`, "x"]));
    expect(
      createCompanySchema.safeParse({ countryCode: "FR", legalFormCode: "sasu", legalName: "X", identifiers })
        .success,
    ).toBe(false);
  });
});
