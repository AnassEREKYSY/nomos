import { describe, expect, it } from "vitest";
import { signInSchema, signUpSchema } from "./auth.js";

describe("signUpSchema", () => {
  it("normalises the email", () => {
    const parsed = signUpSchema.parse({
      email: "  Hadi@Studio.FR ",
      password: "a".repeat(12),
      fullName: "Hadi",
    });
    expect(parsed.email).toBe("hadi@studio.fr");
  });

  it("refuses short passwords and very long ones", () => {
    expect(signUpSchema.safeParse({ email: "a@b.fr", password: "short", fullName: "A" }).success).toBe(false);
    expect(
      signUpSchema.safeParse({ email: "a@b.fr", password: "x".repeat(129), fullName: "A" }).success,
    ).toBe(false);
  });

  it("refuses an invalid email and an empty name", () => {
    expect(signUpSchema.safeParse({ email: "nope", password: "a".repeat(12), fullName: "A" }).success).toBe(
      false,
    );
    expect(
      signUpSchema.safeParse({ email: "a@b.fr", password: "a".repeat(12), fullName: "  " }).success,
    ).toBe(false);
  });
});

describe("signInSchema", () => {
  it("accepts any non-empty password so old passwords can still be checked", () => {
    expect(signInSchema.safeParse({ email: "a@b.fr", password: "short" }).success).toBe(true);
  });
});
