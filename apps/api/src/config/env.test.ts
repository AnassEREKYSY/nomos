import { describe, expect, it } from "vitest";
import { loadEnv } from "./env.js";

describe("loadEnv", () => {
  it("applies safe defaults", () => {
    const env = loadEnv({});
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe("development");
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.WEB_ORIGIN).toBe("http://localhost:3000");
  });

  it("refuses to start with an invalid port", () => {
    expect(() => loadEnv({ PORT: "99999" })).toThrow(/Invalid environment configuration/);
  });

  it("refuses an origin that is not a URL or ends with a slash", () => {
    expect(() => loadEnv({ WEB_ORIGIN: "not-a-url" })).toThrow(/WEB_ORIGIN/);
    expect(() => loadEnv({ WEB_ORIGIN: "https://nomos.app/" })).toThrow(/slash/);
  });

  it("refuses an origin with a path or query", () => {
    expect(() => loadEnv({ WEB_ORIGIN: "https://nomos.app/app" })).toThrow(/origin only/);
  });

  it("refuses a TRUST_PROXY value that is not a hop count or an IP list", () => {
    for (const value of ["true", "999.1.1.1", "dead", "10.0.0.0/33", "10.0.0.1/8/1"]) {
      expect(() => loadEnv({ TRUST_PROXY: value }), value).toThrow(/TRUST_PROXY/);
    }
  });

  it("requires WEB_ORIGIN in production", () => {
    expect(() => loadEnv({ NODE_ENV: "production" })).toThrow(/WEB_ORIGIN: is required in production/);
    expect(() => loadEnv({ NODE_ENV: "production", WEB_ORIGIN: "https://nomos.app" })).toThrow(
      /DATABASE_URL: is required in production.*REDIS_URL: is required in production/,
    );
  });

  it.each([
    ["false", false],
    ["1", 1],
    ["10.0.0.0/8, 127.0.0.1", ["10.0.0.0/8", "127.0.0.1"]],
  ])("parses TRUST_PROXY=%s", (input, expected) => {
    expect(loadEnv({ TRUST_PROXY: input }).TRUST_PROXY).toEqual(expected);
  });
});
