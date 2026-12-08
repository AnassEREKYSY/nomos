import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Redis } from "ioredis";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.factory.js";
import { createDatabase } from "../src/database/client.js";
import { runMigrations } from "../src/database/migrate.js";
import { seedReferenceData } from "../src/database/seed/seed.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";

/** Write limits per session, the companies cap, and the purge of ended sessions and links. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const redisUrl = process.env.REDIS_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

describe.skipIf(!ownerUrl)("security pass (integration)", () => {
  let app: NestFastifyApplication;
  let admin: Client;
  let appUrl: URL;
  let n = 0;

  async function signUp() {
    n += 1;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.66.${n}.1`,
      headers: { origin: ORIGIN },
      payload: { email: `sec-${n}-${Date.now()}@test.fr`, password: PASSWORD, fullName: "Sec" },
    });
    const match = /nomos_session=([^;]+)/.exec(String(res.headers["set-cookie"]));
    if (!match) throw new Error(res.body);
    return {
      cookie: `nomos_session=${match[1]}`,
      token: match[1] as string,
      userId: res.json().user.id as string,
    };
  }

  const createCompany = (cookie: string, name: string) =>
    app.inject({
      method: "POST",
      url: "/api/v1/companies",
      remoteAddress: `10.66.${n}.2`,
      headers: { origin: ORIGIN, cookie },
      payload: { countryCode: "FR", legalFormCode: "micro", legalName: name },
    });

  beforeAll(async () => {
    const url = ownerUrl as string;
    await runMigrations(url, path.resolve(__dirname, "../drizzle"));
    const owner = createDatabase(url, { max: 1 });
    await seedReferenceData(owner.db);
    await owner.pool.end();
    admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
        CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' IN ROLE nomos_app;
      END IF; END $$;`);
    appUrl = new URL(url);
    appUrl.username = APP_ROLE;
    appUrl.password = APP_PASSWORD;
    process.env.DATABASE_URL = appUrl.toString();
    process.env.WEB_ORIGIN = ORIGIN;
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await admin?.end();
  });

  it.skipIf(!redisUrl)(
    "a session past its writes for ten minutes gets 429 on changes, never on reads",
    async () => {
      const { cookie, token } = await signUp();
      const redis = new Redis(redisUrl as string);
      try {
        await redis.set(`writes:${hashSessionToken(token).slice(0, 24)}`, "600", "EX", 600);
        const write = await createCompany(cookie, "Too many");
        expect(write.statusCode).toBe(429);
        expect(write.json().message).toContain("Too many changes");
        expect(
          (await app.inject({ method: "GET", url: "/api/v1/companies", headers: { origin: ORIGIN, cookie } }))
            .statusCode,
        ).toBe(200);
        // Another session of the same person isn't held back.
        const signIn = await app.inject({
          method: "POST",
          url: "/api/v1/auth/sign-in",
          remoteAddress: `10.66.${n}.9`,
          headers: { origin: ORIGIN },
          payload: {
            email: (
              await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { origin: ORIGIN, cookie } })
            ).json().user.email,
            password: PASSWORD,
          },
        });
        const other = `nomos_session=${/nomos_session=([^;]+)/.exec(String(signIn.headers["set-cookie"]))?.[1]}`;
        expect((await createCompany(other, "Fine")).statusCode).toBe(201);
      // Ending a session is never refused.
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/v1/auth/sessions/sign-out-others",
              headers: { origin: ORIGIN, cookie },
            })
          ).statusCode,
        ).not.toBe(429);
        } finally {
        await redis.quit();
      }
    },
  );

  it("one account owns at most 10 companies, even when they are created at the same moment", async () => {
    const { cookie } = await signUp();
    const results = await Promise.all(
      Array.from({ length: 14 }, (_, i) => createCompany(cookie, `Company ${i + 1}`)),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(10);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(4);
    const eleventh = await createCompany(cookie, "Company 11");
    expect(eleventh.statusCode).toBe(409);
    expect(eleventh.json().message).toContain("10 companies");
  });

  it("purges sessions and email links that ended more than 30 days ago, and nothing newer", async () => {
    const { userId } = await signUp();
    await admin.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, revoked_at) VALUES
        ('purge-old-expired', $1, now() - interval '40 days', NULL),
        ('purge-old-revoked', $1, now() + interval '10 days', now() - interval '31 days'),
        ('purge-recent-revoked', $1, now() + interval '10 days', now() - interval '2 days')`,
      [userId],
    );
    await admin.query(
      `INSERT INTO email_tokens (user_id, purpose, email, token_hash, expires_at, used_at) VALUES
        ($1, 'verify', 'a@test.fr', 'purge-token-old', now() - interval '35 days', now() - interval '35 days'),
        ($1, 'revert_email', 'a@test.fr', 'purge-token-live', now() + interval '5 days', NULL)`,
      [userId],
    );
    const asApp = new Client({ connectionString: appUrl.toString() });
    await asApp.connect();
    try {
      const { rows } = await asApp.query("SELECT * FROM purge_expired_auth()");
      expect(Number(rows[0].sessions_deleted)).toBeGreaterThanOrEqual(2);
      expect(Number(rows[0].tokens_deleted)).toBeGreaterThanOrEqual(1);
      const left = await admin.query("SELECT token_hash FROM sessions WHERE token_hash LIKE 'purge-%'");
      expect(left.rows.map((r) => r.token_hash)).toEqual(["purge-recent-revoked"]);
      const tokens = await admin.query(
        "SELECT token_hash FROM email_tokens WHERE token_hash LIKE 'purge-token-%'",
      );
      expect(tokens.rows.map((r) => r.token_hash)).toEqual(["purge-token-live"]);
      await expect(asApp.query("SELECT * FROM purge_expired_auth(interval '1 hour')")).rejects.toThrow(
        /at least a day/,
      );
    } finally {
      await asApp.end();
    }
  });
});
