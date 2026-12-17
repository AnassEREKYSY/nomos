import { describe, expect, it } from "vitest";
import { safeOAuthReturn } from "./oauth-return";

describe("safeOAuthReturn", () => {
  it("keeps an app's consent request", () => {
    const next = "/oauth/authorize?response_type=code&client_id=nmo_client_x&state=1";
    expect(safeOAuthReturn(next)).toBe(next);
  });

  it("refuses anything else, so sign-in never redirects off-site or to an arbitrary page", () => {
    for (const next of [
      undefined,
      "",
      "/invoices",
      "https://evil.example/oauth/authorize?x",
      "//evil.example/oauth/authorize?x",
      "/oauth/authorize",
      "/oauth/authorize?x=\\\\evil.example",
      "/oauth/authorizeX?x",
    ]) {
      expect(safeOAuthReturn(next)).toBeNull();
    }
  });
});
