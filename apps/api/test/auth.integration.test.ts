import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.factory.js";
import { runMigrations } from "../src/database/migrate.js";

/**
 * End-to-end authentication against a real Postgres, with the API connected as the restricted role.
 * Needs DATABASE_MIGRATION_URL (owner role allowed to create roles), like the database integration tests.
 */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

function appUrl(): string {
  const url = new URL(ownerUrl as string);
  url.username = APP_ROLE;
  url.password = APP_PASSWORD;
  return url.toString();
}

async function bootApp(): Promise<NestFastifyApplication> {
  process.env.DATABASE_URL = appUrl();
  process.env.WEB_ORIGIN = ORIGIN;
  const app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

function sessionCookie(setCookie: string | string[] | undefined): string {
  const header = Array.isArray(setCookie) ? setCookie.join(";") : (setCookie ?? "");
  const match = /nomos_session=([^;]+)/.exec(header);
  if (!match) throw new Error("No session cookie set");
  return `nomos_session=${match[1]}`;
}

describe.skipIf(!ownerUrl)("authentication (integration)", () => {
  let app: NestFastifyApplication;
  const email = `hadi-${Date.now()}@studio.fr`;

  // Each test speaks from its own address, so per-IP rate limits from one test never leak into the next.
  let testNumber = 0;
  beforeEach(() => {
    testNumber += 1;
  });
  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url,
      payload: payload as object,
      remoteAddress: `192.168.1.${testNumber}`,
      headers: { origin: ORIGIN, ...headers },
    });

  beforeAll(async () => {
    await runMigrations(ownerUrl as string, path.resolve(__dirname, "../drizzle"));
    const admin = new Client({ connectionString: ownerUrl });
    await admin.connect();
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
        CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' IN ROLE nomos_app;
      END IF; END $$;`);
    await admin.end();
    app = await bootApp();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("signs up and sets a secure session cookie", async () => {
    const res = await post("/api/v1/auth/sign-up", {
      email: email.toUpperCase(),
      password: PASSWORD,
      fullName: "Hadi",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ user: { email, fullName: "Hadi" } });
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it("refuses a second account with the same email", async () => {
    const res = await post("/api/v1/auth/sign-up", { email, password: PASSWORD, fullName: "Copy" });
    expect(res.statusCode).toBe(409);
  });

  it("explains which fields are invalid", async () => {
    const res = await post("/api/v1/auth/sign-up", { email: "nope", password: "short", fullName: "" });
    expect(res.statusCode).toBe(400);
    expect(
      res
        .json()
        .issues.map((i: { field: string }) => i.field)
        .sort(),
    ).toEqual(["email", "fullName", "password"]);
  });

  it("signs in, knows who you are, and signs out for good", async () => {
    const signIn = await post("/api/v1/auth/sign-in", { email, password: PASSWORD });
    expect(signIn.statusCode).toBe(200);
    expect(signIn.json()).toMatchObject({ user: { email, fullName: "Hadi" } });
    const cookie = sessionCookie(signIn.headers["set-cookie"]);

    const me = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(email);

    const out = await post("/api/v1/auth/sign-out", {}, { cookie });
    expect(out.statusCode).toBe(204);

    const after = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie } });
    expect(after.statusCode).toBe(401);
  });

  it("ends a session that has not been used for longer than the idle timeout", async () => {
    const signIn = await post("/api/v1/auth/sign-in", { email, password: PASSWORD });
    const cookie = sessionCookie(signIn.headers["set-cookie"]);
    const admin = new Client({ connectionString: ownerUrl });
    await admin.connect();
    await admin.query(
      "UPDATE sessions SET last_seen_at = now() - interval '8 days' WHERE user_id = (SELECT id FROM users WHERE email = $1)",
      [email],
    );
    await admin.end();
    const me = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it("marks a session as used at most every 5 minutes, and keeps it alive when it is", async () => {
    const signIn = await post("/api/v1/auth/sign-in", { email, password: PASSWORD });
    const cookie = sessionCookie(signIn.headers["set-cookie"]);
    const admin = new Client({ connectionString: ownerUrl });
    await admin.connect();
    const lastSeen = async () =>
      (
        await admin.query<{ at: Date }>(
          "SELECT last_seen_at AS at FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = $1) ORDER BY created_at DESC LIMIT 1",
          [email],
        )
      ).rows[0]?.at.getTime();
    const setLastSeen = (interval: string) =>
      admin.query(
        `UPDATE sessions SET last_seen_at = now() - interval '${interval}' WHERE user_id = (SELECT id FROM users WHERE email = $1)`,
        [email],
      );
    try {
      await setLastSeen("2 minutes");
      const recent = await lastSeen();
      expect(
        (await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie } })).statusCode,
      ).toBe(200);
      expect(await lastSeen()).toBe(recent); // Used 2 minutes ago: not written again.

      await setLastSeen("6 minutes");
      const stale = await lastSeen();
      expect(
        (await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie } })).statusCode,
      ).toBe(200);
      expect(await lastSeen()).toBeGreaterThan((stale ?? 0) + 5 * 60_000); // Older than 5 minutes: refreshed.
    } finally {
      await admin.end();
    }
  });

  it("rejects requests without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/auth/me" });
    expect(res.statusCode).toBe(401);
  });

  it("gives the same answer for an unknown email and a wrong password", async () => {
    const unknown = await post("/api/v1/auth/sign-in", { email: "nobody@studio.fr", password: PASSWORD });
    const wrong = await post("/api/v1/auth/sign-in", { email, password: "not the password" });
    expect(unknown.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(unknown.json().message).toBe(wrong.json().message);
  });

  it("locks the account after 5 failed attempts, even with the right password", async () => {
    const victim = `victim-${Date.now()}@studio.fr`;
    await post("/api/v1/auth/sign-up", { email: victim, password: PASSWORD, fullName: "Victim" });
    for (let i = 0; i < 5; i++) {
      await post("/api/v1/auth/sign-in", { email: victim, password: `wrong-${i}` });
    }
    const res = await post("/api/v1/auth/sign-in", { email: victim, password: PASSWORD });
    expect(res.statusCode).toBe(401);
  });

  it("starts counting again once a lock has expired, so one request cannot keep an account locked", async () => {
    const user = `expiry-${Date.now()}@studio.fr`;
    await post("/api/v1/auth/sign-up", { email: user, password: PASSWORD, fullName: "Expiry" });
    for (let i = 0; i < 5; i++) await post("/api/v1/auth/sign-in", { email: user, password: `wrong-${i}` });

    const admin = new Client({ connectionString: ownerUrl });
    await admin.connect();
    await admin.query("UPDATE users SET locked_until = now() - interval '1 second' WHERE email = $1", [user]);

    await post("/api/v1/auth/sign-in", { email: user, password: "one more wrong" });
    const { rows } = await admin.query(
      "SELECT failed_login_count, locked_until FROM users WHERE email = $1",
      [user],
    );
    await admin.end();
    expect(rows[0]).toMatchObject({ failed_login_count: 1, locked_until: null });

    const res = await post("/api/v1/auth/sign-in", { email: user, password: PASSWORD });
    expect(res.statusCode).toBe(200);
  });

  it("does not let a concurrent burst slip past the 5-attempt limit", async () => {
    const user = `burst-${Date.now()}@studio.fr`;
    await post("/api/v1/auth/sign-up", { email: user, password: PASSWORD, fullName: "Burst" });
    // 30 attempts at once from 30 addresses (so per-IP limits do not interfere); the right password is last.
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        app.inject({
          method: "POST",
          url: "/api/v1/auth/sign-in",
          remoteAddress: `10.0.0.${i + 1}`,
          headers: { origin: ORIGIN },
          payload: { email: user, password: i === 29 ? PASSWORD : `wrong-${i}` },
        }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(0);
    const admin = new Client({ connectionString: ownerUrl });
    await admin.connect();
    const { rows } = await admin.query("SELECT locked_until FROM users WHERE email = $1", [user]);
    await admin.end();
    expect(rows[0].locked_until).not.toBeNull();
  });

  it("refuses a state-changing request from another origin (CSRF)", async () => {
    const res = await post(
      "/api/v1/auth/sign-in",
      { email, password: PASSWORD },
      { origin: "https://evil.example" },
    );
    expect(res.statusCode).toBe(403);
  });

  it("never lets the API role read password hashes", async () => {
    const client = new Client({ connectionString: appUrl() });
    await client.connect();
    await expect(client.query("SELECT password_hash FROM users LIMIT 1")).rejects.toThrow(
      /permission denied/,
    );
    await client.end();
  });

  it("slows down brute force from one address", async () => {
    const fresh = await bootApp();
    try {
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) {
        const res = await fresh.inject({
          method: "POST",
          url: "/api/v1/auth/sign-in",
          payload: { email: `spray-${i}@studio.fr`, password: "whatever" },
          headers: { origin: ORIGIN },
        });
        codes.push(res.statusCode);
      }
      expect(codes.slice(0, 10).every((code) => code === 401)).toBe(true);
      expect(codes[10]).toBe(429);
    } finally {
      await fresh.close();
    }
  });
});
