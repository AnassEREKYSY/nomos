import { describe, expect, it } from "vitest";
import {
  createClientSchema,
  createProductSchema,
  listQuerySchema,
  updateClientSchema,
  updateProductSchema,
} from "./catalog.js";

describe("createClientSchema", () => {
  it("keeps a minimal client and turns empty fields into null", () => {
    expect(
      createClientSchema.parse({ kind: "individual", name: "  Léa Dubois ", email: "", city: "" }),
    ).toEqual({
      kind: "individual",
      name: "Léa Dubois",
      email: null,
      city: null,
    });
  });

  it("normalises a SIREN and refuses a wrong one", () => {
    expect(createClientSchema.parse({ kind: "business", name: "Atelier", siren: "200 000 008" }).siren).toBe(
      "200000008",
    );
    expect(
      createClientSchema.safeParse({ kind: "business", name: "Atelier", siren: "200000009" }).success,
    ).toBe(false);
  });

  it("refuses a missing name, an unknown kind and a bad email", () => {
    expect(createClientSchema.safeParse({ kind: "business", name: "  " }).success).toBe(false);
    expect(createClientSchema.safeParse({ kind: "robot", name: "X" }).success).toBe(false);
    expect(createClientSchema.safeParse({ kind: "business", name: "X", email: "nope" }).success).toBe(false);
  });

  it("drops unknown keys, so a client can't set its own id or company", () => {
    const parsed = createClientSchema.parse({ kind: "business", name: "X", id: "a", companyId: "b" });
    expect(parsed).not.toHaveProperty("id");
    expect(parsed).not.toHaveProperty("companyId");
  });
});

describe("updateClientSchema", () => {
  it("accepts one field and refuses an empty update", () => {
    expect(updateClientSchema.parse({ phone: "01 02 03 04 05" })).toEqual({ phone: "01 02 03 04 05" });
    expect(updateClientSchema.safeParse({}).success).toBe(false);
  });
});

describe("createProductSchema", () => {
  it("accepts a price in cents and a VAT rate in basis points", () => {
    expect(createProductSchema.parse({ name: "Logo pack", unitPriceMinor: 45_000, vatRateBp: 2000 })).toEqual(
      {
        name: "Logo pack",
        unitPriceMinor: 45_000,
        vatRateBp: 2000,
      },
    );
  });

  it("refuses floats, negative prices and rates above 100 %", () => {
    expect(createProductSchema.safeParse({ name: "X", unitPriceMinor: 10.5, vatRateBp: 0 }).success).toBe(
      false,
    );
    expect(createProductSchema.safeParse({ name: "X", unitPriceMinor: -1, vatRateBp: 0 }).success).toBe(
      false,
    );
    expect(createProductSchema.safeParse({ name: "X", unitPriceMinor: 1, vatRateBp: 10_001 }).success).toBe(
      false,
    );
  });

  it("partial updates must change something", () => {
    expect(updateProductSchema.safeParse({}).success).toBe(false);
    expect(updateProductSchema.parse({ vatRateBp: 550 })).toEqual({ vatRateBp: 550 });
  });
});

describe("listQuerySchema", () => {
  it("defaults to the active items, 50 per page", () => {
    expect(listQuerySchema.parse({})).toEqual({ archived: false, limit: 50 });
  });

  it("caps the page size and reads archived=true", () => {
    expect(listQuerySchema.safeParse({ limit: "500" }).success).toBe(false);
    expect(listQuerySchema.parse({ archived: "true", limit: "10" })).toMatchObject({
      archived: true,
      limit: 10,
    });
  });
});
