import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import { todayIn } from "@nomos/shared";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.factory.js";
import { createDatabase } from "../src/database/client.js";
import { runMigrations } from "../src/database/migrate.js";
import { seedReferenceData } from "../src/database/seed/seed.js";
import { validSiren } from "./sirens.js";
import { Mailer, type OutgoingEmail } from "../src/common/mail/mailer.js";
import { RemindersService } from "../src/modules/reminders/reminders.service.js";

/** Reminders end to end, as the restricted role, with a recording mailer. Needs DATABASE_MIGRATION_URL. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";
const DAY = 86_400_000;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface Account {
  cookie: string;
  companyId: string;
  clientId: string;
  /** Unique per account: one scan covers every company, and invoice numbers repeat across companies. */
  clientEmail: string | null;
  ownerEmail: string;
}

/** Keeps every email instead of sending it. `fail` makes the provider refuse. */
class RecordingMailer extends Mailer {
  ready = true;
  fail: string | null = null;
  sent: OutgoingEmail[] = [];
  async send(email: OutgoingEmail): Promise<void> {
    if (this.fail) throw new Error(this.fail);
    await new Promise((resolve) => setTimeout(resolve, 5));
    this.sent.push(email);
  }
}

describe.skipIf(!ownerUrl)("reminders (integration)", () => {
  let app: NestFastifyApplication;
  let service: RemindersService;
  const mailer = new RecordingMailer();
  let testNumber = 0;
  let accountNumber = 0;

  beforeEach(() => {
    testNumber += 1;
    mailer.ready = true;
    mailer.fail = null;
    mailer.sent = [];
  });

  const call = (method: Method, url: string, account: Account, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      remoteAddress: `192.168.9.${testNumber}`,
      headers: { origin: ORIGIN, cookie: account.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  /** Owners have confirmed their email unless a test says otherwise: Nomos sends reminders only for them. */
  async function account({ withEmail = true, verified = true } = {}): Promise<Account> {
    accountNumber += 1;
    const clientEmail = withEmail ? `compta-${accountNumber}-${Date.now()}@atelier-martin.fr` : null;
    const ownerEmail = `rem-${accountNumber}-${Date.now()}@test.fr`;
    const signUp = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.19.${accountNumber}.1`,
      headers: { origin: ORIGIN },
      payload: { email: ownerEmail, password: PASSWORD, fullName: "Rem" },
    });
    const match = /nomos_session=([^;]+)/.exec(String(signUp.headers["set-cookie"]));
    if (!match) throw new Error(`Sign-up failed: ${signUp.body}`);
    const cookie = `nomos_session=${match[1]}`;
    const company = await app.inject({
      method: "POST",
      url: "/api/v1/companies",
      remoteAddress: `10.19.${accountNumber}.2`,
      headers: { origin: ORIGIN, cookie },
      payload: {
        countryCode: "FR",
        legalFormCode: "sasu",
        legalName: "Studio Test",
        identifiers: { siren: "100000009", rcsCity: "Lyon" },
        vatNumber: "FR32100000009",
        shareCapitalMinor: 100_000,
        addressLine1: "1 rue de la Paix",
        postalCode: "69001",
        city: "Lyon",
        email: "bonjour@studio-test.fr",
      },
    });
    const companyId = company.json().id as string;
    // What the invoices bill ("Catégorie de l'opération"): from the company's activity.
    await app.inject({
      method: "PUT",
      url: `/api/v1/companies/${companyId}/structure/activity`,
      headers: { origin: ORIGIN, cookie },
      payload: { activity: "services" },
    });
    const client = await app.inject({
      method: "POST",
      url: `/api/v1/companies/${companyId}/clients`,
      remoteAddress: `10.19.${accountNumber}.3`,
      headers: { origin: ORIGIN, cookie },
      payload: {
        kind: "business",
        name: "Atelier Martin",
        siren: validSiren(accountNumber * 7 + 3),
        addressLine1: "4 quai",
        postalCode: "69001",
        city: "Lyon",
        ...(clientEmail ? { email: clientEmail } : {}),
      },
    });
    if (verified) await confirmEmail(ownerEmail);
    return { cookie, companyId, clientId: client.json().id as string, clientEmail, ownerEmail };
  }

  async function confirmEmail(email: string) {
    const admin = new Client({ connectionString: ownerUrl });
    await admin.connect();
    await admin.query("UPDATE users SET email_verified_at = now() WHERE email = $1", [email]);
    await admin.end();
  }

  /** An invoice issued today, due today (payment on receipt): 1 200 € incl. VAT. */
  async function issued(a: Account) {
    const d = await call("POST", `/companies/${a.companyId}/invoices`, a, {
      clientId: a.clientId,
      paymentTermDays: 0,
      lines: [{ description: "Website", quantity: "1", unitPriceMinor: 100_000, vatRateBp: 2000 }],
    });
    const res = await call("POST", `/companies/${a.companyId}/invoices/${d.json().id}/issue`, a);
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }

  const turnOn = (a: Account, steps?: unknown) =>
    call("PUT", `/companies/${a.companyId}/reminder-settings`, a, {
      enabled: true,
      steps: steps ?? [
        { afterDays: 1, tone: "friendly" },
        { afterDays: 7, tone: "firm" },
        { afterDays: 15, tone: "final" },
      ],
    });

  /** Runs the worker's scan as if it were `days` days from now. */
  const scanIn = (days: number) => service.scan(new Date(Date.now() + days * DAY));
  /** Emails sent to this account's client. */
  const sentTo = (a: Account) => mailer.sent.filter((e) => e.to === a.clientEmail);
  const history = async (a: Account, id: string) =>
    (await call("GET", `/companies/${a.companyId}/invoices/${id}/reminders`, a)).json();

  beforeAll(async () => {
    const url = ownerUrl as string;
    await runMigrations(url, path.resolve(__dirname, "../drizzle"));
    const owner = createDatabase(url, { max: 1 });
    await seedReferenceData(owner.db);
    await owner.pool.end();
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
        CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' IN ROLE nomos_app;
      END IF; END $$;`);
    await admin.end();
    const appUrl = new URL(url);
    appUrl.username = APP_ROLE;
    appUrl.password = APP_PASSWORD;
    process.env.DATABASE_URL = appUrl.toString();
    process.env.WEB_ORIGIN = ORIGIN;
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    service = app.get(RemindersService);
    // The service's mailer, swapped for the recording one.
    (service as unknown as { mailer: Mailer }).mailer = mailer;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  describe("settings", () => {
    it("are off until the company turns them on, with a sensible schedule", async () => {
      const a = await account();
      const settings = (await call("GET", `/companies/${a.companyId}/reminder-settings`, a)).json();
      expect(settings).toMatchObject({ enabled: false, emailReady: true });
      expect(settings.steps.map((s: { afterDays: number }) => s.afterDays)).toEqual([1, 7, 15]);
      const on = await turnOn(a, [{ afterDays: 3, tone: "friendly" }]);
      expect(on.json()).toMatchObject({ enabled: true, steps: [{ afterDays: 3, tone: "friendly" }] });
    });

    it("refuses a schedule out of order, and members can't change it", async () => {
      const a = await account();
      const bad = await turnOn(a, [
        { afterDays: 7, tone: "firm" },
        { afterDays: 3, tone: "friendly" },
      ]);
      expect(bad.statusCode).toBe(400);
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      await owner.query("SELECT set_config('app.company_id', $1, false)", [a.companyId]);
      await owner.query("UPDATE memberships SET role = 'member' WHERE company_id = $1", [a.companyId]);
      await owner.end();
      expect((await turnOn(a)).statusCode).toBe(403);
    });
  });

  describe("the worker's scan", () => {
    it("sends each step once, on time, with the invoice attached, in the company's name", async () => {
      const a = await account();
      await turnOn(a);
      const invoice = await issued(a);

      await scanIn(0); // due today: not late yet
      expect(sentTo(a)).toHaveLength(0);

      await scanIn(2);
      const [first] = sentTo(a);
      expect(first).toMatchObject({
        to: a.clientEmail,
        // The owner's confirmed address, not the company email typed into the profile.
        replyTo: a.ownerEmail,
        fromName: "Studio Test via Nomos",
      });
      expect(first?.subject).toBe(`Rappel : facture ${invoice.number} arrivée à échéance`);
      expect(first?.text).toContain("1 200,00 €");
      expect(first?.attachments[0]).toMatchObject({
        filename: `${invoice.number}.pdf`,
        contentType: "application/pdf",
      });
      expect(first?.attachments[0]?.content.subarray(0, 5).toString()).toBe("%PDF-");

      await scanIn(3); // nothing new is due
      expect(sentTo(a)).toHaveLength(1);

      await scanIn(8);
      expect(sentTo(a).map((e) => e.subject)).toEqual([
        `Rappel : facture ${invoice.number} arrivée à échéance`,
        `Deuxième rappel : facture ${invoice.number} impayée`,
      ]);
      // The firm reminder quotes the late-payment terms the invoice printed for a business client.
      expect(sentTo(a)[1]?.text).toContain("pénalités");

      const past = await history(a, invoice.id);
      expect(past.map((r: { step: number; status: string }) => [r.step, r.status])).toEqual([
        [1, "sent"],
        [0, "sent"],
      ]);
    });

    it("never sends the same reminder twice, even when two workers scan at the same moment", async () => {
      const a = await account();
      await turnOn(a);
      await issued(a);
      await Promise.all([scanIn(2), scanIn(2), scanIn(2)]);
      expect(sentTo(a)).toHaveLength(1);
    });

    it("sends only the latest reminder due when turned on late, not all of them at once", async () => {
      const a = await account();
      const invoice = await issued(a);
      await turnOn(a);
      await scanIn(20);
      expect(sentTo(a).map((e) => e.subject)).toEqual([
        `Dernier rappel : facture ${invoice.number} impayée depuis 20 jours`,
      ]);
      await scanIn(21);
      expect(sentTo(a)).toHaveLength(1);
    });

    it("never chases a paid invoice, and says what is left on a partly paid one", async () => {
      const a = await account();
      await turnOn(a);
      const paid = await issued(a);
      const partly = await issued(a);
      const pay = (id: string, amountMinor: number) =>
        call("POST", `/companies/${a.companyId}/invoices/${id}/payments`, a, {
          amountMinor,
          paidOn: todayIn("Europe/Paris"),
          method: "bank_transfer",
        });
      expect((await pay(paid.id, 120_000)).statusCode).toBe(201);
      expect((await pay(partly.id, 20_000)).statusCode).toBe(201);
      await scanIn(2);
      const about = (number: string) => sentTo(a).filter((e) => e.subject.includes(number));
      expect(about(paid.number)).toHaveLength(0);
      expect(about(partly.number)).toHaveLength(1);
      expect(about(partly.number)[0]?.text).toContain("Il reste 1 000,00 € à régler.");
    });

    it("sends nothing for a company that hasn't turned reminders on", async () => {
      const a = await account();
      await issued(a);
      await scanIn(30);
      expect(sentTo(a)).toHaveLength(0);
    });

    it("records a reminder as not sent, with the reason, when email isn't set up", async () => {
      mailer.ready = false;
      const a = await account();
      await turnOn(a);
      const invoice = await issued(a);
      await scanIn(2);
      expect(sentTo(a)).toHaveLength(0);
      const [row] = await history(a, invoice.id);
      expect(row).toMatchObject({
        status: "not_sent",
        error: "Email sending isn't set up yet",
        sentAt: null,
      });
    });

    it("records a refusal from the provider as failed, and never retries it on its own", async () => {
      mailer.fail = "550 mailbox unavailable smtp://user:secret@relay";
      const a = await account();
      await turnOn(a);
      const invoice = await issued(a);
      await scanIn(2);
      const [row] = await history(a, invoice.id);
      expect(row.status).toBe("failed");
      expect(row.error).toContain("550 mailbox unavailable");
      expect(row.error).not.toContain("secret");
      mailer.fail = null;
      await scanIn(3);
      expect(sentTo(a)).toHaveLength(0);
    });

    it("skips a client without an email address, and tries again once there is one", async () => {
      const a = await account({ withEmail: false });
      await turnOn(a);
      const invoice = await issued(a);
      await scanIn(2);
      expect(await history(a, invoice.id)).toEqual([]);
      const added = `paie-${Date.now()}@atelier-martin.fr`;
      const patched = await call("PATCH", `/companies/${a.companyId}/clients/${a.clientId}`, a, {
        email: added,
      });
      expect(patched.statusCode, patched.body).toBe(200);
      await scanIn(2);
      expect(mailer.sent.filter((e) => e.to === added)).toHaveLength(1);
    });

    it("marks a reminder interrupted mid-send as failed, never resends it", async () => {
      const a = await account();
      await turnOn(a);
      const invoice = await issued(a);
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      try {
        await owner.query(
          `INSERT INTO reminders (company_id, invoice_id, step, tone, status, to_email, subject, body, created_at)
           VALUES ($1, $2, 0, 'friendly', 'sending', 'x@y.fr', 'Rappel', 'Bonjour', now() - interval '2 hours')`,
          [a.companyId, invoice.id],
        );
      } finally {
        await owner.end();
      }
      await scanIn(2);
      expect(sentTo(a)).toHaveLength(0);
      const [row] = await history(a, invoice.id);
      expect(row).toMatchObject({ status: "failed" });
      expect(row.error).toContain("never sent twice");
    });
  });

  describe("database safety", () => {
    it("runs the cross-company functions as a dedicated role that can't bypass row-level security", async () => {
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      try {
        const { rows } = await owner.query(
          `SELECT p.proname, r.rolname, r.rolsuper, r.rolbypassrls, r.rolcanlogin
           FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
           WHERE p.proname IN ('reminder_candidates', 'fail_stale_reminders') ORDER BY p.proname`,
        );
        expect(rows).toEqual([
          {
            proname: "fail_stale_reminders",
            rolname: "nomos_reminders",
            rolsuper: false,
            rolbypassrls: false,
            rolcanlogin: false,
          },
          {
            proname: "reminder_candidates",
            rolname: "nomos_reminders",
            rolsuper: false,
            rolbypassrls: false,
            rolcanlogin: false,
          },
        ]);
      } finally {
        await owner.end();
      }
      // And it still finds what is due (the scans above prove it end to end).
      const a = await account();
      await turnOn(a);
      await issued(a);
      const result = await scanIn(2);
      expect(result.candidates).toBeGreaterThan(0);
    });

    it("keeps reminder history: a sent reminder is never rewritten or deleted", async () => {
      const a = await account();
      const invoice = await issued(a);
      const sent = (
        await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/reminders`, a)
      ).json();
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      try {
        await expect(
          owner.query("UPDATE reminders SET subject = 'x' WHERE id = $1", [sent.id]),
        ).rejects.toThrow(/sending to sent or failed/);
        await expect(owner.query("DELETE FROM reminders WHERE id = $1", [sent.id])).rejects.toThrow(
          /never deleted/,
        );
      } finally {
        await owner.end();
      }
    });
  });

  describe("sending by hand", () => {
    it("sends now, then refuses a second one within 24 hours", async () => {
      const a = await account();
      const invoice = await issued(a);
      const first = await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/reminders`, a);
      expect(first.statusCode, first.body).toBe(201);
      expect(first.json()).toMatchObject({ status: "sent", step: null, tone: "friendly" });
      expect(sentTo(a)).toHaveLength(1);
      expect(
        (await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/reminders`, a)).statusCode,
      ).toBe(409);
    });

    it("sends one email when the button is clicked three times at once", async () => {
      const a = await account();
      const invoice = await issued(a);
      const results = await Promise.all(
        [1, 2, 3].map(() => call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/reminders`, a)),
      );
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
      expect(sentTo(a)).toHaveLength(1);
    });

    it("caps the emails one company can send in 24 hours, lower in its first week", async () => {
      const a = await account();
      const invoices = [];
      for (let i = 0; i < 7; i += 1) invoices.push(await issued(a));
      const statuses: number[] = [];
      for (const invoice of invoices.slice(0, 6)) {
        statuses.push(
          (await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/reminders`, a)).statusCode,
        );
      }
      expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
      expect(sentTo(a)).toHaveLength(5);

      // The worker's scan respects the same allowance: nothing more goes out today.
      await turnOn(a, [{ afterDays: 1, tone: "friendly" }]);
      await scanIn(1);
      expect(sentTo(a)).toHaveLength(5);

      // A company older than a week has the full allowance.
      const admin = new Client({ connectionString: ownerUrl });
      await admin.connect();
      await admin.query("UPDATE companies SET created_at = now() - interval '8 days' WHERE id = $1", [
        a.companyId,
      ]);
      await admin.end();
      const later = await call("POST", `/companies/${a.companyId}/invoices/${invoices[5].id}/reminders`, a);
      expect(later.statusCode, later.body).toBe(201);
    });

    it("holds the allowance when many reminders are sent at the same moment", async () => {
      const a = await account();
      const invoices = [];
      for (let i = 0; i < 12; i += 1) invoices.push(await issued(a));
      const results = await Promise.all(
        invoices.map((invoice) =>
          call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/reminders`, a),
        ),
      );
      const codes = results.map((r) => r.statusCode);
      expect(codes.filter((code) => code === 201)).toHaveLength(5);
      expect(codes.filter((code) => code === 429)).toHaveLength(7);
      expect(sentTo(a)).toHaveLength(5);
    });

    it("sends nothing for a company whose owner hasn't confirmed their email, until they do", async () => {
      const a = await account({ verified: false });
      const invoice = await issued(a);
      const manual = await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/reminders`, a);
      expect(manual.statusCode).toBe(403);
      expect(manual.json().message).toMatch(/Confirm your email address first/);
      await turnOn(a, [{ afterDays: 1, tone: "friendly" }]);
      await scanIn(1);
      expect(sentTo(a)).toHaveLength(0);
      expect(await history(a, invoice.id)).toEqual([]);

      await confirmEmail(a.ownerEmail);
      await scanIn(1);
      expect(sentTo(a)).toHaveLength(1);
    });

    it("asks for the client's email first, and refuses a paid invoice", async () => {
      const noEmail = await account({ withEmail: false });
      const invoice = await issued(noEmail);
      const res = await call(
        "POST",
        `/companies/${noEmail.companyId}/invoices/${invoice.id}/reminders`,
        noEmail,
      );
      expect(res.statusCode).toBe(422);
      const a = await account();
      const paid = await issued(a);
      await call("POST", `/companies/${a.companyId}/invoices/${paid.id}/payments`, a, {
        amountMinor: 120_000,
        paidOn: todayIn("Europe/Paris"),
        method: "card",
      });
      expect(
        (await call("POST", `/companies/${a.companyId}/invoices/${paid.id}/reminders`, a)).statusCode,
      ).toBe(409);
    });

    it("never shows or sends reminders for another company's invoice", async () => {
      const a = await account();
      const b = await account();
      const invoice = await issued(a);
      expect(
        (await call("GET", `/companies/${b.companyId}/invoices/${invoice.id}/reminders`, b)).statusCode,
      ).toBe(404);
      expect(
        (await call("POST", `/companies/${b.companyId}/invoices/${invoice.id}/reminders`, b)).statusCode,
      ).toBe(404);
    });
  });
});
