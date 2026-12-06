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

/** Quotes, invoices and credit notes end to end, as the restricted role. Needs DATABASE_MIGRATION_URL. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";
const YEAR = todayIn("Europe/Paris").slice(0, 4);

type Method = "GET" | "POST" | "PUT" | "DELETE";

interface Account {
  cookie: string;
  companyId: string;
  clientId: string;
}

const FULL_PROFILE = {
  legalName: "Studio Test",
  identifiers: { siren: "100000009", rcsCity: "Lyon" },
  vatNumber: "FR32100000009",
  shareCapitalMinor: 100_000,
  addressLine1: "1 rue de la Paix",
  postalCode: "69001",
  city: "Lyon",
};

const LINES = [
  { description: "Website design", quantity: "1", unitPriceMinor: 180_000, vatRateBp: 2000 },
  { description: "Consulting", quantity: "4", unitPriceMinor: 9_000, vatRateBp: 2000 },
];

describe.skipIf(!ownerUrl)("quotes, invoices and credit notes (integration)", () => {
  let app: NestFastifyApplication;
  let testNumber = 0;
  let accountNumber = 0;

  beforeEach(() => {
    testNumber += 1;
  });

  const call = (method: Method, url: string, account: Account, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      remoteAddress: `192.168.7.${testNumber}`,
      headers: { origin: ORIGIN, cookie: account.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  /** A fresh account and company. `complete` fills every detail the rules require. */
  async function account(legalFormCode = "sasu", complete = true): Promise<Account> {
    accountNumber += 1;
    const signUp = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.9.${accountNumber}.1`,
      headers: { origin: ORIGIN },
      payload: { email: `docs-${accountNumber}-${Date.now()}@test.fr`, password: PASSWORD, fullName: "Docs" },
    });
    const match = /nomos_session=([^;]+)/.exec(String(signUp.headers["set-cookie"]));
    if (!match) throw new Error(`Sign-up failed: ${signUp.body}`);
    const cookie = `nomos_session=${match[1]}`;
    const company = await app.inject({
      method: "POST",
      url: "/api/v1/companies",
      remoteAddress: `10.9.${accountNumber}.2`,
      headers: { origin: ORIGIN, cookie },
      payload: {
        countryCode: "FR",
        legalFormCode,
        ...(complete ? FULL_PROFILE : { legalName: "Studio Test" }),
      },
    });
    const companyId = company.json().id as string;
    const client = await app.inject({
      method: "POST",
      url: `/api/v1/companies/${companyId}/clients`,
      remoteAddress: `10.9.${accountNumber}.3`,
      headers: { origin: ORIGIN, cookie },
      payload: {
        kind: "business",
        name: "Atelier Martin",
        addressLine1: "4 quai",
        postalCode: "69001",
        city: "Lyon",
      },
    });
    return { cookie, companyId, clientId: client.json().id as string };
  }

  async function draft(a: Account, lines: unknown[] = LINES) {
    const res = await call("POST", `/companies/${a.companyId}/invoices`, a, { clientId: a.clientId, lines });
    expect(res.statusCode, res.body).toBe(201);
    return res.json();
  }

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
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  describe("drafts", () => {
    it("computes every amount itself and ignores amounts, numbers or statuses sent by the browser", async () => {
      const a = await account();
      const res = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: a.clientId,
        lines: LINES,
        number: "F-HACK",
        status: "paid",
        totalMinor: 1,
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({
        status: "draft",
        number: null,
        subtotalMinor: 216_000,
        vatMinor: 43_200,
        totalMinor: 259_200,
        vatByRate: [{ rateBp: 2000, baseMinor: 216_000, vatMinor: 43_200 }],
      });
      expect(res.json().lines.map((l: { totalMinor: number }) => l.totalMinor)).toEqual([216_000, 43_200]);
    });

    it("replaces a draft whole, and deletes it", async () => {
      const a = await account();
      const d = await draft(a);
      const put = await call("PUT", `/companies/${a.companyId}/invoices/${d.id}`, a, {
        clientId: a.clientId,
        lines: [LINES[0]],
        paymentTermDays: 15,
      });
      expect(put.json()).toMatchObject({ totalMinor: 216_000, paymentTermDays: 15 });
      expect(put.json().lines).toHaveLength(1);
      expect((await call("DELETE", `/companies/${a.companyId}/invoices/${d.id}`, a)).statusCode).toBe(204);
      expect((await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a)).statusCode).toBe(404);
    });

    it("refuses a client from another company", async () => {
      const a = await account();
      const b = await account();
      const res = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: b.clientId,
        lines: [],
      });
      expect(res.statusCode).toBe(422);
    });
  });

  describe("issuing", () => {
    it("names every missing detail instead of issuing an incomplete invoice", async () => {
      const a = await account("sasu", false);
      const d = await draft(a);
      const res = await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      expect(res.statusCode).toBe(422);
      expect(
        res
          .json()
          .issues.map((i: { field: string }) => i.field)
          .sort(),
      ).toEqual(
        [
          "company.address",
          "company.rcsCity",
          "company.shareCapital",
          "company.siren",
          "company.vatNumber",
        ].sort(),
      );

      // Filling the profile unlocks it, and the profile no longer lists anything missing.
      const profile = await call("PUT", `/companies/${a.companyId}/profile`, a, FULL_PROFILE);
      expect(profile.statusCode).toBe(200);
      expect(profile.json().missingFields).toEqual([]);
      expect((await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)).statusCode).toBe(
        200,
      );
    });

    it("gives the legal number, today's date in Paris, the due date, and freezes parties and mentions", async () => {
      const a = await account();
      const d = await draft(a);
      const res = await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      expect(res.statusCode).toBe(200);
      const invoice = res.json();
      expect(invoice.number).toBe(`F-${YEAR}-00001`);
      expect(invoice.status).toBe("issued");
      expect(invoice.issueDate).toBe(todayIn("Europe/Paris"));
      expect(invoice.dueDate > invoice.issueDate).toBe(true);
      expect(invoice.mentions.map((m: { key: string }) => m.key)).toContain("late_penalty");
      expect(invoice.company.extra).toContain("SIREN 100000009");

      // Renaming the client afterwards doesn't touch the issued invoice.
      await call("PUT", `/companies/${a.companyId}/invoices/${d.id}`, a, { clientId: a.clientId, lines: [] });
      const clients = await call("GET", `/companies/${a.companyId}/clients/${a.clientId}`, a);
      expect(clients.statusCode).toBe(200);
      await app.inject({
        method: "PATCH",
        url: `/api/v1/companies/${a.companyId}/clients/${a.clientId}`,
        remoteAddress: `192.168.7.${testNumber}`,
        headers: { origin: ORIGIN, cookie: a.cookie },
        payload: { name: "Renamed SARL" },
      });
      const again = await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a);
      expect(again.json().client.name).toBe("Atelier Martin");
    });

    it("locks an issued invoice: no edit, no delete, no second issue", async () => {
      const a = await account();
      const d = await draft(a);
      await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      const edit = await call("PUT", `/companies/${a.companyId}/invoices/${d.id}`, a, {
        clientId: a.clientId,
        lines: [],
      });
      expect(edit.statusCode).toBe(409);
      expect((await call("DELETE", `/companies/${a.companyId}/invoices/${d.id}`, a)).statusCode).toBe(409);
      expect((await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)).statusCode).toBe(
        409,
      );
    });

    it("refuses to issue an empty draft", async () => {
      const a = await account();
      const d = await draft(a, []);
      expect((await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)).statusCode).toBe(
        422,
      );
    });

    it("numbers 6 invoices issued at the same moment 1 to 6, no gap, no repeat, and one double click issues once", async () => {
      const a = await account();
      const drafts = await Promise.all([1, 2, 3, 4, 5, 6].map(() => draft(a)));
      const results = await Promise.all([
        ...drafts.map((d) => call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)),
        call("POST", `/companies/${a.companyId}/invoices/${drafts[0].id}/issue`, a),
      ]);
      const ok = results.filter((r) => r.statusCode === 200);
      expect(ok).toHaveLength(6);
      expect(results.filter((r) => r.statusCode === 409)).toHaveLength(1);
      expect(ok.map((r) => r.json().number).sort()).toEqual(
        [1, 2, 3, 4, 5, 6].map((n) => `F-${YEAR}-${String(n).padStart(5, "0")}`),
      );
    });

    it("gives a number back when issuing fails, so the next invoice leaves no gap", async () => {
      const a = await account();
      const first = await draft(a);
      await call("POST", `/companies/${a.companyId}/invoices/${first.id}/issue`, a);
      // A second client, archived after its draft was made: issuing fails after the checks.
      const other = await call("POST", `/companies/${a.companyId}/clients`, a, {
        kind: "individual",
        name: "Gone",
      });
      const failing = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: other.json().id,
        lines: LINES,
      });
      await call("POST", `/companies/${a.companyId}/clients/${other.json().id}/archive`, a);
      expect(
        (await call("POST", `/companies/${a.companyId}/invoices/${failing.json().id}/issue`, a)).statusCode,
      ).toBe(422);

      const next = await draft(a);
      const issued = await call("POST", `/companies/${a.companyId}/invoices/${next.id}/issue`, a);
      expect(issued.json().number).toBe(`F-${YEAR}-00002`);
    });

    it("a micro-entrepreneur charges no VAT and prints the exemption", async () => {
      const a = await account("micro");
      const d = await draft(a);
      expect(d).toMatchObject({ vatCharged: false, vatMinor: 0, totalMinor: 216_000 });
      const issued = (await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)).json();
      expect(issued.vatMinor).toBe(0);
      expect(issued.vatCharged).toBe(false);
      expect(issued.mentions.map((m: { key: string }) => m.key)).toContain("vat_exemption");
    });
  });

  describe("credit notes", () => {
    it("credits a whole invoice, numbers it in its own series, and cancels the invoice", async () => {
      const a = await account();
      const d = await draft(a);
      await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      const note = await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {});
      expect(note.statusCode).toBe(201);
      expect(note.json()).toMatchObject({ kind: "credit_note", status: "draft", totalMinor: 259_200 });
      const issued = await call("POST", `/companies/${a.companyId}/invoices/${note.json().id}/issue`, a);
      expect(issued.json()).toMatchObject({ number: `AV-${YEAR}-00001`, creditedInvoiceId: d.id });
      expect(issued.json().mentions.map((m: { key: string }) => m.key)).not.toContain("late_penalty");

      const original = (await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a)).json();
      expect(original).toMatchObject({ status: "cancelled", creditedMinor: 259_200 });
      const more = await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {});
      expect(more.statusCode).toBe(409);
    });

    it("never lets credit notes add up to more than the invoice", async () => {
      const a = await account();
      const d = await draft(a);
      await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      const part = [
        { description: "Partial refund", quantity: "1", unitPriceMinor: 100_000, vatRateBp: 2000 },
      ];
      const small = [{ ...part[0], unitPriceMinor: 30_000 }];
      const create = (lines: unknown[]) =>
        call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, { lines });
      // One credit note larger than the invoice (3 600 € against 2 592 €) is refused at once.
      expect((await create([{ ...part[0], unitPriceMinor: 300_000 }])).statusCode).toBe(422);
      // Three drafts of 1 200, 1 200 and 360 €: each fits alone, all three together don't.
      const n1 = (await create(part)).json();
      const n2 = (await create(part)).json();
      const n3 = (await create(small)).json();
      expect((await call("POST", `/companies/${a.companyId}/invoices/${n1.id}/issue`, a)).statusCode).toBe(
        200,
      );
      expect((await call("POST", `/companies/${a.companyId}/invoices/${n2.id}/issue`, a)).statusCode).toBe(
        200,
      );
      expect((await call("POST", `/companies/${a.companyId}/invoices/${n3.id}/issue`, a)).statusCode).toBe(
        422,
      );
      // With 192 € left, a new draft for 360 € is refused too.
      expect((await create(small)).statusCode).toBe(422);
      // Partly credited: the invoice stays issued.
      expect((await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a)).json().status).toBe(
        "issued",
      );
    });

    it("refuses to credit a draft", async () => {
      const a = await account();
      const d = await draft(a);
      expect(
        (await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {})).statusCode,
      ).toBe(422);
    });
  });

  describe("quotes", () => {
    it("sends, accepts and invoices a quote once, with the same lines", async () => {
      const a = await account();
      const created = await call("POST", `/companies/${a.companyId}/quotes`, a, {
        clientId: a.clientId,
        validityDays: 15,
        lines: LINES,
      });
      expect(created.statusCode).toBe(201);
      const q = created.json();
      expect(
        (await call("POST", `/companies/${a.companyId}/quotes/${q.id}/decision`, a, { decision: "accepted" }))
          .statusCode,
      ).toBe(409);

      const sent = (await call("POST", `/companies/${a.companyId}/quotes/${q.id}/send`, a)).json();
      expect(sent).toMatchObject({ status: "sent", number: `D-${YEAR}-00001`, totalMinor: 259_200 });
      expect(sent.validUntil > sent.issueDate).toBe(true);
      const edit = await call("PUT", `/companies/${a.companyId}/quotes/${q.id}`, a, {
        clientId: a.clientId,
        lines: [],
      });
      expect(edit.statusCode).toBe(409);

      const converted = await call("POST", `/companies/${a.companyId}/quotes/${q.id}/invoice`, a);
      expect(converted.statusCode).toBe(201);
      const invoice = (
        await call("GET", `/companies/${a.companyId}/invoices/${converted.json().invoiceId}`, a)
      ).json();
      expect(invoice).toMatchObject({ status: "draft", quoteId: q.id, totalMinor: 259_200 });
      expect(invoice.lines.map((l: { description: string }) => l.description)).toEqual([
        "Website design",
        "Consulting",
      ]);

      const after = (await call("GET", `/companies/${a.companyId}/quotes/${q.id}`, a)).json();
      expect(after).toMatchObject({ status: "accepted", invoiceId: invoice.id });
      expect((await call("POST", `/companies/${a.companyId}/quotes/${q.id}/invoice`, a)).statusCode).toBe(
        409,
      );
    });

    it("can't invoice a refused quote", async () => {
      const a = await account();
      const q = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, { clientId: a.clientId, lines: LINES })
      ).json();
      await call("POST", `/companies/${a.companyId}/quotes/${q.id}/send`, a);
      await call("POST", `/companies/${a.companyId}/quotes/${q.id}/decision`, a, { decision: "refused" });
      expect((await call("POST", `/companies/${a.companyId}/quotes/${q.id}/invoice`, a)).statusCode).toBe(
        409,
      );
    });

    it("the database itself refuses to change a sent quote or its lines", async () => {
      const a = await account();
      const q = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, { clientId: a.clientId, lines: LINES })
      ).json();
      await call("POST", `/companies/${a.companyId}/quotes/${q.id}/send`, a);
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      // Row-level security is forced even for the owner: set the tenant, or the UPDATE matches no row at all.
      await owner.query("SELECT set_config('app.company_id', $1, false)", [a.companyId]);
      await expect(owner.query("UPDATE quotes SET total_minor = 1 WHERE id = $1", [q.id])).rejects.toThrow(
        /immutable/,
      );
      await expect(
        owner.query("UPDATE quote_lines SET unit_price_minor = 1 WHERE quote_id = $1", [q.id]),
      ).rejects.toThrow(/cannot change/);
      await expect(owner.query("DELETE FROM quotes WHERE id = $1", [q.id])).rejects.toThrow(
        /cannot be deleted/,
      );
      await owner.end();
    });
  });

  describe("lists and isolation", () => {
    it("lists newest first, filters by status, searches by number or client, and pages", async () => {
      const a = await account();
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) ids.push((await draft(a)).id);
      await call("POST", `/companies/${a.companyId}/invoices/${ids[0]}/issue`, a);

      const all = (await call("GET", `/companies/${a.companyId}/invoices?limit=2`, a)).json();
      expect(all.items.map((i: { id: string }) => i.id)).toEqual([ids[2], ids[1]]);
      const rest = (
        await call("GET", `/companies/${a.companyId}/invoices?limit=2&cursor=${all.nextCursor}`, a)
      ).json();
      expect(rest.items.map((i: { id: string }) => i.id)).toEqual([ids[0]]);
      expect(rest.nextCursor).toBeNull();

      const drafts = (await call("GET", `/companies/${a.companyId}/invoices?status=draft`, a)).json();
      expect(drafts.items).toHaveLength(2);
      const byNumber = (await call("GET", `/companies/${a.companyId}/invoices?q=00001`, a)).json();
      expect(byNumber.items.map((i: { id: string }) => i.id)).toEqual([ids[0]]);
      const byClient = (await call("GET", `/companies/${a.companyId}/invoices?q=martin`, a)).json();
      expect(byClient.items).toHaveLength(3);
    });

    it("never shows, edits, issues or credits another company's invoice", async () => {
      const a = await account();
      const b = await account();
      const d = await draft(a);
      expect((await call("GET", `/companies/${b.companyId}/invoices/${d.id}`, b)).statusCode).toBe(404);
      expect((await call("POST", `/companies/${b.companyId}/invoices/${d.id}/issue`, b)).statusCode).toBe(
        404,
      );
      expect(
        (await call("POST", `/companies/${b.companyId}/invoices/${d.id}/credit-notes`, b, {})).statusCode,
      ).toBe(404);
      expect((await call("GET", `/companies/${a.companyId}/invoices`, b)).statusCode).toBe(403);
      expect((await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a)).statusCode).toBe(200);
    });
  });
});
