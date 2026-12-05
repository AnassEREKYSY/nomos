import { describe, expect, it } from "vitest";
import { loadEnv } from "./env.js";

describe("loadEnv", () => {
  it("applies safe defaults", () => {
    const env = loadEnv({});
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe("development");
  });

  it("refuses to start with an invalid port", () => {
    expect(() => loadEnv({ PORT: "99999" })).toThrow(/Invalid environment configuration/);
  });

  it("refuses an origin that is not a URL", () => {
    expect(() => loadEnv({ WEB_ORIGIN: "not-a-url" })).toThrow(/WEB_ORIGIN/);
  });
});
