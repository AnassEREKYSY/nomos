import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.factory.js";
import { Mailer, NoMailer, type OutgoingEmail } from "../src/common/mail/mailer.js";
import { runMigrations } from "../src/database/migrate.js";
import { AuthService } from "../src/modules/auth/auth.service.js";
import {
  PASSWORD_CHECKS_PER_HOUR,
  ProfileService,
  RESETS_PER_HOUR,
} from "../src/modules/auth/profile.service.js";

/** The profile page's API and "Forgot password?", end to end, with emails captured instead of sent. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "a brand new long password";
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

class RecordingMailer extends Mailer {
  readonly ready = true;
  readonly sent: OutgoingEmail[] = [];
  send(email: OutgoingEmail): Promise<void> {
    this.sent.push(email);
    return Promise.resolve();
  }
}

describe.skipIf(!ownerUrl)("profile (integration)", () => {
  let app: NestFastifyApplication;
  const mailer = new RecordingMailer();
  let testNumber = 0;
  beforeEach(() => {
    testNumber += 1;
  });

  const call = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    cookie?: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      remoteAddress: `192.168.8.${testNumber}`,
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  const cookieOf = (res: { headers: Record<string, unknown> }) => {
    const match = /nomos_session=([^;]+)/.exec(String(res.headers["set-cookie"]));
    if (!match) throw new Error("No session cookie");
    return `nomos_session=${match[1]}`;
  };

  async function signUp(name: string) {
    const email = `${name}-${Date.now()}@profile.fr`;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.55.${testNumber}.1`,
      headers: { origin: ORIGIN, "user-agent": CHROME_WINDOWS },
      payload: { email, password: PASSWORD, fullName: name },
    });
    return { email, cookie: cookieOf(res) };
  }

  const signIn = (email: string, password: string, n = 2) =>
    app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-in",
      remoteAddress: `10.55.${testNumber}.${n}`,
      headers: { origin: ORIGIN },
      payload: { email, password },
    });

  async function linkFor(to: string, page: string): Promise<string> {
    let token = "";
    await vi.waitFor(() => {
      const email = mailer.sent.filter((e) => e.to === to && e.text.includes(`/${page}#token=`)).at(-1);
      expect(email).toBeDefined();
      token = /token=([A-Za-z0-9_-]{43})/.exec(email?.text ?? "")?.[1] ?? "";
    });
    return token;
  }

  const swapMailer = (next: Mailer) => {
    (app.get(AuthService) as unknown as { mailer: Mailer }).mailer = next;
    (app.get(ProfileService) as unknown as { mailer: Mailer }).mailer = next;
  };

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
    swapMailer(mailer);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("changes the name", async () => {
    const { cookie } = await signUp("nina");
    const res = await call("PATCH", "/auth/me", cookie, { fullName: "  Nina Durand " });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.fullName).toBe("Nina Durand");
    expect((await call("GET", "/auth/me", cookie)).json().user.fullName).toBe("Nina Durand");
    expect((await call("PATCH", "/auth/me", cookie, { fullName: "" })).statusCode).toBe(400);
  });

  describe("password", () => {
    it("needs the current one, signs out the other browsers, keeps this one, and tells the owner", async () => {
      const { email, cookie } = await signUp("pat");
      const other = cookieOf(await signIn(email, PASSWORD));

      const wrong = await call("POST", "/auth/me/password", cookie, {
        currentPassword: "nope",
        newPassword: NEW_PASSWORD,
      });
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json().message).toMatch(/current password isn't right/);

      const ok = await call("POST", "/auth/me/password", cookie, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      expect(ok.statusCode).toBe(204);
      expect((await call("GET", "/auth/me", cookie)).statusCode).toBe(200);
      expect((await call("GET", "/auth/me", other)).statusCode).toBe(401);
      expect((await signIn(email, PASSWORD, 3)).statusCode).toBe(401);
      expect((await signIn(email, NEW_PASSWORD, 4)).statusCode).toBe(200);

      await linkFor(email, "reset-password");
      expect(
        mailer.sent.find((e) => e.to === email && e.subject === "Your Nomos password was changed"),
      ).toBeDefined();
    });

    it("refuses the same password, and a short one", async () => {
      const { cookie } = await signUp("same");
      expect(
        (
          await call("POST", "/auth/me/password", cookie, {
            currentPassword: PASSWORD,
            newPassword: PASSWORD,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (await call("POST", "/auth/me/password", cookie, { currentPassword: PASSWORD, newPassword: "short" }))
          .statusCode,
      ).toBe(400);
    });

    it("limits current-password guesses per account, whatever the address", async () => {
      const { cookie } = await signUp("guess");
      const codes: number[] = [];
      for (let i = 0; i <= PASSWORD_CHECKS_PER_HOUR; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/me/password",
          remoteAddress: `10.66.${testNumber}.${i}`,
          headers: { origin: ORIGIN, cookie },
          payload: { currentPassword: `wrong ${i}`, newPassword: NEW_PASSWORD },
        });
        codes.push(res.statusCode);
      }
      expect(codes.slice(0, PASSWORD_CHECKS_PER_HOUR).every((c) => c === 403)).toBe(true);
      expect(codes.at(-1)).toBe(429);
    });
  });

  describe("email", () => {
    it("moves only once the new address confirms, and tells the current one", async () => {
      const { email, cookie } = await signUp("emil");
      const next = `emil-new-${Date.now()}@profile.fr`;
      expect(
        (await call("POST", "/auth/me/email", cookie, { email: next, currentPassword: "nope" })).statusCode,
      ).toBe(403);
      expect(
        (await call("POST", "/auth/me/email", cookie, { email, currentPassword: PASSWORD })).statusCode,
      ).toBe(409);

      const res = await call("POST", "/auth/me/email", cookie, { email: next, currentPassword: PASSWORD });
      expect(res.statusCode).toBe(202);
      const token = await linkFor(next, "change-email");
      const confirmation = mailer.sent.find((e) => e.to === next);
      expect(confirmation?.text.startsWith("Hello,")).toBe(true);
      await vi.waitFor(() =>
        expect(
          mailer.sent.find((e) => e.to === email && e.subject.includes("about to change"))?.text,
        ).toContain(next),
      );
      // Nothing has changed yet.
      expect((await call("GET", "/auth/me", cookie)).json().user.email).toBe(email);

      expect((await call("POST", "/auth/change-email", undefined, { token })).statusCode).toBe(204);
      expect((await call("GET", "/auth/me", cookie)).json().user).toMatchObject({
        email: next,
        emailVerified: true,
      });
      expect((await signIn(next, PASSWORD, 5)).statusCode).toBe(200);
      expect((await signIn(email, PASSWORD, 6)).statusCode).toBe(401);
      expect((await call("POST", "/auth/change-email", undefined, { token })).statusCode).toBe(400);
    });

    it("a password change cancels a pending move: the link someone else holds stops working", async () => {
      const { email, cookie } = await signUp("victim");
      const attacker = cookieOf(await signIn(email, PASSWORD));
      const theirs = `attacker-${Date.now()}@profile.fr`;
      expect(
        (await call("POST", "/auth/me/email", attacker, { email: theirs, currentPassword: PASSWORD }))
          .statusCode,
      ).toBe(202);
      const token = await linkFor(theirs, "change-email");

      // The owner follows the warning and changes the password from their own browser.
      expect(
        (
          await call("POST", "/auth/me/password", cookie, {
            currentPassword: PASSWORD,
            newPassword: NEW_PASSWORD,
          })
        ).statusCode,
      ).toBe(204);
      expect((await call("POST", "/auth/change-email", undefined, { token })).statusCode).toBe(400);
      expect((await call("GET", "/auth/me", cookie)).json().user.email).toBe(email);
    });

    it("signing out everywhere else cancels a pending move too", async () => {
      const { email, cookie } = await signUp("signout");
      const other = cookieOf(await signIn(email, PASSWORD));
      const theirs = `elsewhere-${Date.now()}@profile.fr`;
      await call("POST", "/auth/me/email", other, { email: theirs, currentPassword: PASSWORD });
      const token = await linkFor(theirs, "change-email");
      expect((await call("POST", "/auth/sessions/sign-out-others", cookie)).statusCode).toBe(204);
      expect((await call("POST", "/auth/change-email", undefined, { token })).statusCode).toBe(400);
    });

    it('"This wasn\'t me" stops a pending move: same address, new password, everyone signed out', async () => {
      const { email, cookie } = await signUp("stop");
      const theirs = `stop-${Date.now()}@profile.fr`;
      await call("POST", "/auth/me/email", cookie, { email: theirs, currentPassword: PASSWORD });
      const change = await linkFor(theirs, "change-email");
      const revert = await linkFor(email, "secure-account");
      expect(
        mailer.sent.find((e) => e.to === email && e.subject.includes("about to change"))?.text,
      ).toContain("This wasn't me");

      expect(
        (await call("POST", "/auth/secure-account", undefined, { token: revert, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(204);
      expect((await call("POST", "/auth/change-email", undefined, { token: change })).statusCode).toBe(400);
      expect((await call("GET", "/auth/me", cookie)).statusCode).toBe(401);
      expect((await signIn(email, NEW_PASSWORD, 8)).statusCode).toBe(200);
      expect((await signIn(email, PASSWORD, 9)).statusCode).toBe(401);
      expect(
        (await call("POST", "/auth/secure-account", undefined, { token: revert, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(400);
    });

    it('"This wasn\'t me" brings the old address back after a move went through', async () => {
      const { email, cookie } = await signUp("undo");
      const theirs = `undo-${Date.now()}@profile.fr`;
      await call("POST", "/auth/me/email", cookie, { email: theirs, currentPassword: PASSWORD });
      const change = await linkFor(theirs, "change-email");
      const revert = await linkFor(email, "secure-account");
      expect((await call("POST", "/auth/change-email", undefined, { token: change })).statusCode).toBe(204);
      expect((await call("GET", "/auth/me", cookie)).json().user.email).toBe(theirs);

      expect(
        (await call("POST", "/auth/secure-account", undefined, { token: revert, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(204);
      expect((await call("GET", "/auth/me", cookie)).statusCode).toBe(401);
      const back = await signIn(email, NEW_PASSWORD, 10);
      expect(back.statusCode).toBe(200);
      expect(back.json().user).toMatchObject({ email, emailVerified: true });
      expect((await signIn(theirs, NEW_PASSWORD, 11)).statusCode).toBe(401);
    });

    it("whoever holds the account now can't cancel the way back", async () => {
      const { email } = await signUp("keepway");
      const attacker = cookieOf(await signIn(email, PASSWORD, 12));
      const theirs = `keepway-${Date.now()}@profile.fr`;
      await call("POST", "/auth/me/email", attacker, { email: theirs, currentPassword: PASSWORD });
      expect(
        (
          await call("POST", "/auth/change-email", undefined, {
            token: await linkFor(theirs, "change-email"),
          })
        ).statusCode,
      ).toBe(204);
      const revert = await linkFor(email, "secure-account");
      expect((await call("POST", "/auth/sessions/sign-out-others", attacker)).statusCode).toBe(204);
      expect(
        (
          await call("POST", "/auth/me/password", attacker, {
            currentPassword: PASSWORD,
            newPassword: "attacker picked this one",
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await call("POST", "/auth/secure-account", undefined, { token: revert, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(204);
      expect((await call("GET", "/auth/me", attacker)).statusCode).toBe(401);
      expect((await signIn(email, NEW_PASSWORD, 13)).json().user.email).toBe(email);
    });

    it("keeps the old address reserved while its way back is open", async () => {
      const { email, cookie } = await signUp("reserve");
      const theirs = `reserve-${Date.now()}@profile.fr`;
      await call("POST", "/auth/me/email", cookie, { email: theirs, currentPassword: PASSWORD });
      expect(
        (
          await call("POST", "/auth/change-email", undefined, {
            token: await linkFor(theirs, "change-email"),
          })
        ).statusCode,
      ).toBe(204);
      const revert = await linkFor(email, "secure-account");

      const squat = await app.inject({
        method: "POST",
        url: "/api/v1/auth/sign-up",
        remoteAddress: `10.55.${testNumber}.77`,
        headers: { origin: ORIGIN },
        payload: { email: email.toUpperCase(), password: PASSWORD, fullName: "Squatter" },
      });
      expect(squat.statusCode).toBe(409);
      const other = await signUp("reserve-other");
      expect(
        (await call("POST", "/auth/me/email", other.cookie, { email, currentPassword: PASSWORD })).statusCode,
      ).toBe(409);

      expect(
        (await call("POST", "/auth/secure-account", undefined, { token: revert, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(204);
      expect((await signIn(email, NEW_PASSWORD, 14)).statusCode).toBe(200);
    });

    it("after two moves, the attacker using their way back first doesn't spend the owner's", async () => {
      const { email, cookie } = await signUp("racefirst");
      const attacker = cookieOf(await signIn(email, PASSWORD, 16));
      const b = `rb-${Date.now()}@profile.fr`;
      const c = `rc-${Date.now()}@profile.fr`;
      await call("POST", "/auth/me/email", attacker, { email: b, currentPassword: PASSWORD });
      await call("POST", "/auth/change-email", undefined, { token: await linkFor(b, "change-email") });
      await call("POST", "/auth/me/email", attacker, { email: c, currentPassword: PASSWORD });
      const toOwner = await linkFor(email, "secure-account");
      const toB = await linkFor(b, "secure-account");

      expect(
        (
          await call("POST", "/auth/secure-account", undefined, {
            token: toB,
            newPassword: "the attacker again",
          })
        ).statusCode,
      ).toBe(204);
      const attackerAgain = cookieOf(await signIn(b, "the attacker again", 17));
      expect(
        (await call("POST", "/auth/secure-account", undefined, { token: toOwner, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(204);
      expect((await call("GET", "/auth/me", attackerAgain)).statusCode).toBe(401);
      expect((await call("GET", "/auth/me", cookie)).statusCode).toBe(401);
      expect((await signIn(email, NEW_PASSWORD, 18)).json().user.email).toBe(email);
      expect((await signIn(b, "the attacker again", 19)).statusCode).toBe(401);
    });

    it("after two moves, the owner's way back also kills the one that went to the middle address", async () => {
      const { email, cookie } = await signUp("twomoves");
      const b = `b-${Date.now()}@profile.fr`;
      const c = `c-${Date.now()}@profile.fr`;
      await call("POST", "/auth/me/email", cookie, { email: b, currentPassword: PASSWORD });
      await call("POST", "/auth/change-email", undefined, { token: await linkFor(b, "change-email") });
      await call("POST", "/auth/me/email", cookie, { email: c, currentPassword: PASSWORD });
      await call("POST", "/auth/change-email", undefined, { token: await linkFor(c, "change-email") });
      const toOwner = await linkFor(email, "secure-account");
      const toB = await linkFor(b, "secure-account");

      expect(
        (await call("POST", "/auth/secure-account", undefined, { token: toOwner, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(204);
      expect(
        (
          await call("POST", "/auth/secure-account", undefined, {
            token: toB,
            newPassword: "the attacker again",
          })
        ).statusCode,
      ).toBe(400);
      expect((await signIn(email, NEW_PASSWORD, 15)).json().user.email).toBe(email);
    });

    it("refuses an address another account has, even if it took it after the link was sent", async () => {
      const first = await signUp("taker");
      const { cookie } = await signUp("mover");
      const wanted = `wanted-${Date.now()}@profile.fr`;
      expect(
        (await call("POST", "/auth/me/email", cookie, { email: first.email, currentPassword: PASSWORD }))
          .statusCode,
      ).toBe(409);

      await call("POST", "/auth/me/email", cookie, { email: wanted, currentPassword: PASSWORD });
      const token = await linkFor(wanted, "change-email");
      await call("POST", "/auth/me/email", first.cookie, { email: wanted, currentPassword: PASSWORD });
      const theirs = (
        await vi.waitFor(() => {
          const found = mailer.sent.filter((e) => e.to === wanted);
          expect(found).toHaveLength(2);
          return found;
        })
      )[1];
      const firstToken = /token=([A-Za-z0-9_-]{43})/.exec(theirs?.text ?? "")?.[1] ?? "";
      expect((await call("POST", "/auth/change-email", undefined, { token: firstToken })).statusCode).toBe(
        204,
      );
      const late = await call("POST", "/auth/change-email", undefined, { token });
      expect(late.statusCode).toBe(409);
      expect(late.json().message).toMatch(/started using this email/);
    });
  });

  describe("forgot password", () => {
    it("never puts the account's name in an email: sign-up doesn't prove the address", async () => {
      const email = `stranger-${Date.now()}@profile.fr`;
      const spam = "Your parcel is held, pay at evil.example";
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/sign-up",
        remoteAddress: `10.55.${testNumber}.1`,
        headers: { origin: ORIGIN },
        payload: { email, password: PASSWORD, fullName: spam },
      });
      await call("POST", "/auth/forgot-password", undefined, { email });
      for (let i = 0; i < 6; i++) await signIn(email, "wrong password, again and again", 20 + i);
      await vi.waitFor(() =>
        expect(mailer.sent.filter((e) => e.to === email).length).toBeGreaterThanOrEqual(2),
      );
      for (const sent of mailer.sent.filter((e) => e.to === email)) {
        expect(sent.text).not.toContain("evil.example");
        expect(sent.html ?? "").not.toContain("evil.example");
      }
    });

    it("answers the same for an unknown address, and resets with the emailed link, signing everyone out", async () => {
      const unknown = await call("POST", "/auth/forgot-password", undefined, {
        email: `nobody-${Date.now()}@profile.fr`,
      });
      expect(unknown.statusCode).toBe(202);

      const { email, cookie } = await signUp("fogo");
      expect((await call("POST", "/auth/forgot-password", undefined, { email })).statusCode).toBe(202);
      const token = await linkFor(email, "reset-password");
      expect(
        (await call("POST", "/auth/reset-password", undefined, { token, newPassword: "short" })).statusCode,
      ).toBe(400);
      expect(
        (await call("POST", "/auth/reset-password", undefined, { token, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(204);
      expect((await call("GET", "/auth/me", cookie)).statusCode).toBe(401);
      expect((await signIn(email, NEW_PASSWORD, 7)).statusCode).toBe(200);
      expect(
        (await call("POST", "/auth/reset-password", undefined, { token, newPassword: NEW_PASSWORD }))
          .statusCode,
      ).toBe(400);
    });

    it("sends a few reset emails an hour at most", async () => {
      const { email } = await signUp("many");
      for (let i = 0; i < RESETS_PER_HOUR + 2; i += 1) {
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/forgot-password",
          remoteAddress: `10.77.${testNumber}.${i}`,
          headers: { origin: ORIGIN },
          payload: { email },
        });
      }
      await vi.waitFor(() =>
        expect(mailer.sent.filter((e) => e.to === email && e.subject.includes("new password"))).toHaveLength(
          RESETS_PER_HOUR,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(mailer.sent.filter((e) => e.to === email && e.subject.includes("new password"))).toHaveLength(
        RESETS_PER_HOUR,
      );
    });
  });

  describe("where you're signed in", () => {
    it("lists the sessions, marks this one, and signs out another or all the others", async () => {
      const { email, cookie } = await signUp("sess");
      const second = cookieOf(await signIn(email, PASSWORD));
      const third = cookieOf(await signIn(email, PASSWORD, 3));
      const list = (await call("GET", "/auth/sessions", cookie)).json() as {
        id: string;
        current: boolean;
        device: string;
      }[];
      expect(list).toHaveLength(3);
      expect(list.filter((s) => s.current)).toHaveLength(1);
      expect(list.find((s) => s.current)?.device).toBe("Chrome on Windows");
      expect(list.every((s) => /^[0-9a-f]{16}$/.test(s.id))).toBe(true);

      const mine = list.find((s) => s.current)?.id as string;
      expect((await call("DELETE", `/auth/sessions/${mine}`, cookie)).statusCode).toBe(400);
      expect((await call("DELETE", "/auth/sessions/0000000000000000", cookie)).statusCode).toBe(404);
      expect((await call("DELETE", "/auth/sessions/not-an-id", cookie)).statusCode).toBe(400);

      const secondId = (await call("GET", "/auth/sessions", second))
        .json()
        .find((s: { current: boolean }) => s.current).id;
      expect((await call("DELETE", `/auth/sessions/${secondId}`, cookie)).statusCode).toBe(204);
      expect((await call("GET", "/auth/me", second)).statusCode).toBe(401);
      expect((await call("GET", "/auth/me", third)).statusCode).toBe(200);

      expect((await call("POST", "/auth/sessions/sign-out-others", cookie)).statusCode).toBe(204);
      expect((await call("GET", "/auth/me", third)).statusCode).toBe(401);
      expect((await call("GET", "/auth/sessions", cookie)).json()).toHaveLength(1);
    });

    it("can't see or end another user's sessions", async () => {
      const a = await signUp("own-a");
      const b = await signUp("own-b");
      const bId = (await call("GET", "/auth/sessions", b.cookie)).json()[0].id;
      expect((await call("DELETE", `/auth/sessions/${bId}`, a.cookie)).statusCode).toBe(404);
      expect((await call("GET", "/auth/me", b.cookie)).statusCode).toBe(200);
      expect((await call("GET", "/auth/sessions", a.cookie)).json()).toHaveLength(1);
    });
  });

  it("says so when the server can't send email", async () => {
    const { email, cookie } = await signUp("nomail");
    swapMailer(new NoMailer());
    try {
      expect(
        (await call("POST", "/auth/me/email", cookie, { email: `x-${email}`, currentPassword: PASSWORD }))
          .statusCode,
      ).toBe(503);
      expect((await call("POST", "/auth/forgot-password", undefined, { email })).statusCode).toBe(503);
    } finally {
      swapMailer(mailer);
    }
  });
});
