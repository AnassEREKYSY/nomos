import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.factory.js";
import { Mailer, NoMailer, type OutgoingEmail } from "../src/common/mail/mailer.js";
import { runMigrations } from "../src/database/migrate.js";
import { AuthService, VERIFY_EMAILS_PER_HOUR } from "../src/modules/auth/auth.service.js";

/** Verification and unlock links, end to end, with the email captured instead of sent. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

class RecordingMailer extends Mailer {
  readonly ready = true;
  readonly sent: OutgoingEmail[] = [];
  send(email: OutgoingEmail): Promise<void> {
    this.sent.push(email);
    return Promise.resolve();
  }
}

describe.skipIf(!ownerUrl)("email links (integration)", () => {
  let app: NestFastifyApplication;
  let auth: AuthService;
  const mailer = new RecordingMailer();
  let testNumber = 0;
  beforeEach(() => {
    testNumber += 1;
  });

  const call = (method: "GET" | "POST", url: string, payload?: unknown, cookie?: string) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      remoteAddress: `192.168.7.${testNumber}`,
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  async function signUp(name: string) {
    const email = `${name}-${Date.now()}@links.fr`;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.33.${testNumber}.1`,
      headers: { origin: ORIGIN },
      payload: { email, password: PASSWORD, fullName: name },
    });
    const match = /nomos_session=([^;]+)/.exec(String(res.headers["set-cookie"]));
    if (!match) throw new Error(`Sign-up failed: ${res.body}`);
    return { email, cookie: `nomos_session=${match[1]}` };
  }

  /** The token in the newest email of that kind to that address (sending is not awaited by the API). */
  async function linkFor(to: string, path: "verify-email" | "unlock"): Promise<string> {
    let token = "";
    await vi.waitFor(() => {
      const email = mailer.sent.filter((e) => e.to === to && e.text.includes(`/${path}#token=`)).at(-1);
      expect(email).toBeDefined();
      token = /token=([A-Za-z0-9_-]{43})/.exec(email?.text ?? "")?.[1] ?? "";
    });
    return token;
  }

  async function admin(query: string, params: unknown[]) {
    const client = new Client({ connectionString: ownerUrl });
    await client.connect();
    try {
      await client.query(query, params);
    } finally {
      await client.end();
    }
  }

  beforeAll(async () => {
    await runMigrations(ownerUrl as string, path.resolve(__dirname, "../drizzle"));
    const client = new Client({ connectionString: ownerUrl });
    await client.connect();
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
        CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' IN ROLE nomos_app;
      END IF; END $$;`);
    await client.end();
    const url = new URL(ownerUrl as string);
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    process.env.DATABASE_URL = url.toString();
    process.env.WEB_ORIGIN = ORIGIN;
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    auth = app.get(AuthService);
    (auth as unknown as { mailer: Mailer }).mailer = mailer;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("emails a link at sign-up; the link confirms the address once", async () => {
    const { email, cookie } = await signUp("vera");
    expect((await call("GET", "/auth/me", undefined, cookie)).json()).toMatchObject({
      user: { email, emailVerified: false },
      emailEnabled: true,
    });
    const token = await linkFor(email, "verify-email");
    const sent = mailer.sent.find((e) => e.to === email);
    expect(sent?.subject).toBe("Confirm your email for Nomos");
    expect(sent?.text).toContain(`${ORIGIN}/verify-email#token=`);

    expect((await call("POST", "/auth/verify-email", { token })).statusCode).toBe(204);
    expect((await call("GET", "/auth/me", undefined, cookie)).json().user.emailVerified).toBe(true);
    const again = await call("POST", "/auth/verify-email", { token });
    expect(again.statusCode).toBe(400);
    expect(again.json().message).toMatch(/expired or was already used/);
  });

  it("never puts what was typed at sign-up into the email: the address isn't proven yet", async () => {
    const email = `bait-${Date.now()}@links.fr`;
    await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.33.${testNumber}.9`,
      headers: { origin: ORIGIN },
      payload: { email, password: PASSWORD, fullName: "Your parcel is held, pay at evil.example" },
    });
    await linkFor(email, "verify-email");
    const sent = mailer.sent.find((e) => e.to === email);
    expect(sent?.text).not.toContain("evil.example");
    expect(sent?.html).not.toContain("evil.example");
    expect(sent?.text.startsWith("Hello,")).toBe(true);
  });

  it("puts the token after #, so no server ever logs it", async () => {
    const { email } = await signUp("frag");
    await linkFor(email, "verify-email");
    const sent = mailer.sent.find((e) => e.to === email);
    expect(sent?.text).toMatch(/\/verify-email#token=[A-Za-z0-9_-]{43}/);
    expect(sent?.text).not.toContain("?token=");
  });

  it("a link stops working if the account's address changed since it was sent", async () => {
    const { email } = await signUp("moved");
    const token = await linkFor(email, "verify-email");
    await admin("UPDATE users SET email = $1 WHERE email = $2", [
      `moved-elsewhere-${Date.now()}@links.fr`,
      email,
    ]);
    expect((await call("POST", "/auth/verify-email", { token })).statusCode).toBe(400);
  });

  it("holds the hourly limit when new links are asked for at the same moment", async () => {
    const { email, cookie } = await signUp("burst");
    await linkFor(email, "verify-email");
    const codes = (
      await Promise.all(
        [1, 2, 3, 4, 5].map(() => call("POST", "/auth/verify-email/resend", undefined, cookie)),
      )
    ).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 204)).toHaveLength(VERIFY_EMAILS_PER_HOUR - 1);
    expect(codes.filter((c) => c === 429)).toHaveLength(5 - (VERIFY_EMAILS_PER_HOUR - 1));
    expect(mailer.sent.filter((e) => e.to === email)).toHaveLength(VERIFY_EMAILS_PER_HOUR);
  });

  it("stays responsive with more parallel requests than the database pool has connections", async () => {
    const accounts = [await signUp("pool-a"), await signUp("pool-b"), await signUp("pool-c")];
    for (const a of accounts) await linkFor(a.email, "verify-email");
    const requests = accounts.flatMap((a, n) =>
      Array.from({ length: 6 }, (_, i) =>
        app.inject({
          method: "POST",
          url: "/api/v1/auth/verify-email/resend",
          remoteAddress: `10.44.${n}.${i}`,
          headers: { origin: ORIGIN, cookie: a.cookie },
        }),
      ),
    );
    const codes = (await Promise.all(requests)).map((r) => r.statusCode);
    expect(codes.filter((c) => c >= 500)).toEqual([]);
    for (const a of accounts) {
      expect(mailer.sent.filter((e) => e.to === a.email)).toHaveLength(VERIFY_EMAILS_PER_HOUR);
    }
  });

  it("refuses an expired link, a made-up one and a malformed one", async () => {
    const { email } = await signUp("expo");
    const token = await linkFor(email, "verify-email");
    await admin(
      "UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = (SELECT id FROM users WHERE email = $1)",
      [email],
    );
    expect((await call("POST", "/auth/verify-email", { token })).statusCode).toBe(400);
    expect((await call("POST", "/auth/verify-email", { token: "A".repeat(43) })).statusCode).toBe(400);
    expect((await call("POST", "/auth/verify-email", { token: "short" })).statusCode).toBe(400);
  });

  it("sends a new link on request, a few times an hour, and not once confirmed", async () => {
    const { email, cookie } = await signUp("resa");
    await linkFor(email, "verify-email");
    const codes: number[] = [];
    for (let i = 0; i < VERIFY_EMAILS_PER_HOUR; i += 1) {
      codes.push((await call("POST", "/auth/verify-email/resend", undefined, cookie)).statusCode);
    }
    // The sign-up email counts: two more, then a pause.
    expect(codes).toEqual([204, 204, 429]);
    expect(mailer.sent.filter((e) => e.to === email)).toHaveLength(VERIFY_EMAILS_PER_HOUR);

    const token = await linkFor(email, "verify-email");
    await call("POST", "/auth/verify-email", { token });
    expect((await call("POST", "/auth/verify-email/resend", undefined, cookie)).statusCode).toBe(409);
    expect((await call("POST", "/auth/verify-email/resend")).statusCode).toBe(401);
  });

  it("emails the owner a way back in when the account locks, and the link ends the lock", async () => {
    const { email } = await signUp("lock");
    for (let i = 0; i < 5; i += 1) {
      await call("POST", "/auth/sign-in", { email, password: "not the password" });
    }
    const locked = await call("POST", "/auth/sign-in", { email, password: PASSWORD });
    expect(locked.statusCode).toBe(401);

    const token = await linkFor(email, "unlock");
    expect(mailer.sent.filter((e) => e.to === email && e.subject.includes("locked"))).toHaveLength(1);
    expect((await call("POST", "/auth/unlock", { token })).statusCode).toBe(204);
    expect((await call("POST", "/auth/sign-in", { email, password: PASSWORD })).statusCode).toBe(200);
    expect((await call("POST", "/auth/unlock", { token })).statusCode).toBe(400);
  });

  it("a verification link can't unlock, and an unlock link can't verify", async () => {
    const { email } = await signUp("swap");
    const verify = await linkFor(email, "verify-email");
    expect((await call("POST", "/auth/unlock", { token: verify })).statusCode).toBe(400);
    for (let i = 0; i < 5; i += 1)
      await call("POST", "/auth/sign-in", { email, password: "not the password" });
    const unlock = await linkFor(email, "unlock");
    expect((await call("POST", "/auth/verify-email", { token: unlock })).statusCode).toBe(400);
  });

  it("answers plainly when the provider fails, instead of an error page", async () => {
    const { cookie } = await signUp("down");
    class FailingMailer extends Mailer {
      readonly ready = true;
      send(): Promise<void> {
        return Promise.reject(new Error("connect ECONNREFUSED smtp://user:secret@provider:587"));
      }
    }
    (auth as unknown as { mailer: Mailer }).mailer = new FailingMailer();
    try {
      const res = await call("POST", "/auth/verify-email/resend", undefined, cookie);
      expect(res.statusCode).toBe(503);
      expect(res.json().message).toMatch(/Couldn't send the email right now/);
      expect(res.body).not.toContain("secret");
    } finally {
      (auth as unknown as { mailer: Mailer }).mailer = mailer;
    }
  });

  it("says so when the server can't send email", async () => {
    const { cookie } = await signUp("nomail");
    (auth as unknown as { mailer: Mailer }).mailer = new NoMailer();
    try {
      expect((await call("GET", "/auth/me", undefined, cookie)).json().emailEnabled).toBe(false);
      expect((await call("POST", "/auth/verify-email/resend", undefined, cookie)).statusCode).toBe(503);
    } finally {
      (auth as unknown as { mailer: Mailer }).mailer = mailer;
    }
  });
});
