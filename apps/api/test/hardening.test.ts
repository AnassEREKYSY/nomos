import { afterEach, describe, expect, it, vi } from "vitest";
import { Cache } from "../src/common/cache.module.js";
import { type Env } from "../src/config/env.js";
import { roleProblem } from "../src/database/role-check.js";

describe("database role check", () => {
  it("accepts a role that row-level security applies to", () => {
    expect(roleProblem({ role: "nomos_api", superuser: false, bypassRls: false })).toBeNull();
  });

  it.each([
    [{ role: "postgres", superuser: true, bypassRls: true }, /postgres, a superuser/],
    [{ role: "owner", superuser: false, bypassRls: true }, /owner, a BYPASSRLS role/],
  ])("names the problem for %o", (attributes, message) => {
    expect(roleProblem(attributes)).toMatch(message);
  });
});

describe("session cookie name", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("is __Host- prefixed in production only", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    expect((await import("../src/modules/auth/session-token.js")).SESSION_COOKIE).toBe(
      "__Host-nomos_session",
    );
    vi.stubEnv("NODE_ENV", "development");
    vi.resetModules();
    expect((await import("../src/modules/auth/session-token.js")).SESSION_COOKIE).toBe("nomos_session");
  });
});

describe("usage counter without Redis", () => {
  const cache = () => new Cache({ REDIS_URL: undefined } as unknown as Env);

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts within the window and starts again after it", async () => {
    vi.useFakeTimers();
    const counter = cache();
    expect(await counter.count("k", 60)).toBe(1);
    expect(await counter.count("k", 60)).toBe(2);
    expect(await counter.count("other", 60)).toBe(1);
    vi.advanceTimersByTime(60_001);
    expect(await counter.count("k", 60)).toBe(1);
  });
});
