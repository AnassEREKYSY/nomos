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

/** Quotes, invoices and credit notes end to end, as the restricted role. Needs DATABASE_MIGRATION_URL. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";
const YEAR = todayIn("Europe/Paris").slice(0, 4);

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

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
      remoteAddress: `10.9.${accountNumber}.3`,
      headers: { origin: ORIGIN, cookie },
      payload: {
        kind: "business",
        name: "Atelier Martin",
        siren: validSiren(accountNumber * 7 + 3),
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
      expect(res.statusCode, res.body).toBe(200);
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

    it("a refused issue takes no number, so the next invoice leaves no gap", async () => {
      const a = await account();
      const first = await draft(a);
      await call("POST", `/companies/${a.companyId}/invoices/${first.id}/issue`, a);
      // A business client without an address: the law's check refuses the issue, before any number is taken.
      const other = await call("POST", `/companies/${a.companyId}/clients`, a, {
        kind: "business",
        name: "No Address",
      });
      const failing = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: other.json().id,
        lines: LINES,
      });
      const refused = await call("POST", `/companies/${a.companyId}/invoices/${failing.json().id}/issue`, a);
      expect(refused.statusCode).toBe(422);
      expect(refused.json().issues.map((i: { field: string }) => i.field)).toEqual([
        "client.address",
        "client.siren",
      ]);

      const next = await draft(a);
      const issued = await call("POST", `/companies/${a.companyId}/invoices/${next.id}/issue`, a);
      expect(issued.json().number).toBe(`F-${YEAR}-00002`);
    });

    it("refuses payment terms longer than the law allows, already on the draft", async () => {
      const a = await account();
      const res = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: a.clientId,
        paymentTermDays: 90,
        lines: LINES,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().issues[0].field).toBe("paymentTermDays");
    });

    it("a micro-entrepreneur charges no VAT and prints the exemption", async () => {
      const a = await account("micro");
      const d = await draft(a);
      expect(d).toMatchObject({ vatCharged: false, vatMinor: 0, totalMinor: 216_000 });
      // The draft keeps the rate the user chose, in case the regime changes before it is issued...
      expect(d.lines[0].vatRateBp).toBe(2000);
      const issued = (await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)).json();
      expect(issued.vatMinor).toBe(0);
      expect(issued.vatCharged).toBe(false);
      // ...and the issued lines show the 0 % that was applied.
      expect(
        issued.lines.map((l: { vatRateBp: number; vatMinor: number }) => [l.vatRateBp, l.vatMinor]),
      ).toEqual([
        [0, 0],
        [0, 0],
      ]);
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

    it("keeps a credit note with the client of its invoice", async () => {
      const a = await account();
      const d = await draft(a);
      await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {})
      ).json();
      const other = await call("POST", `/companies/${a.companyId}/clients`, a, {
        kind: "individual",
        name: "Someone Else",
      });
      const moved = await call("PUT", `/companies/${a.companyId}/invoices/${note.id}`, a, {
        clientId: other.json().id,
        lines: LINES,
      });
      expect(moved.statusCode).toBe(422);
      expect(moved.json().issues[0].field).toBe("clientId");
    });

    it("never credits VAT at a rate the invoice didn't charge, nor more VAT than it charged at a rate", async () => {
      const a = await account();
      const d = await draft(a, [
        { description: "Book", quantity: "1", unitPriceMinor: 100_000, vatRateBp: 550 },
      ]);
      await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      const create = (lines: unknown[]) =>
        call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, { lines });
      // 879 € at 20 % is below the 1 055 € total, but would credit 175,80 € of VAT on an invoice that charged 55 €.
      const wrongRate = await create([
        { description: "Refund", quantity: "1", unitPriceMinor: 87_900, vatRateBp: 2000 },
      ]);
      expect(wrongRate.statusCode).toBe(422);
      const tooMuch = await create([
        { description: "Refund", quantity: "1", unitPriceMinor: 100_001, vatRateBp: 550 },
      ]);
      expect(tooMuch.statusCode).toBe(422);
      const fits = await create([
        { description: "Refund", quantity: "1", unitPriceMinor: 40_000, vatRateBp: 550 },
      ]);
      expect(fits.statusCode).toBe(201);
      expect(fits.json()).toMatchObject({ subtotalMinor: 40_000, vatMinor: 2_200 });
    });

    it("credits an invoice line by line down to zero, even when each note rounds its VAT up", async () => {
      const a = await account();
      const line = { description: "Part", quantity: "1", unitPriceMinor: 3_333, vatRateBp: 2000 };
      const d = await draft(a, [line, line, line]);
      const invoice = (await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)).json();
      expect(invoice).toMatchObject({ subtotalMinor: 9_999, vatMinor: 2_000, totalMinor: 11_999 });

      const vats: number[] = [];
      for (let i = 0; i < 3; i++) {
        const note = await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {
          lines: [line],
        });
        expect(note.statusCode).toBe(201);
        const issued = (
          await call("POST", `/companies/${a.companyId}/invoices/${note.json().id}/issue`, a)
        ).json();
        vats.push(issued.vatMinor);
        expect(issued.vatByRate).toEqual([{ rateBp: 2000, baseMinor: 3_333, vatMinor: issued.vatMinor }]);
      }
      // 6,67 + 6,67 + 6,66: the last note takes exactly the VAT left, and the PDF prints the same.
      expect(vats).toEqual([667, 667, 666]);
      const after = (await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a)).json();
      expect(after).toMatchObject({ status: "cancelled", creditedMinor: 11_999 });
    });

    it("credits what is left when asked without lines after a partial credit note", async () => {
      const a = await account();
      const d = await draft(a);
      const invoice = (await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a)).json();
      const part = (
        await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {
          lines: [{ description: "Goodwill", quantity: "1", unitPriceMinor: 10_000, vatRateBp: 2000 }],
        })
      ).json();
      await call("POST", `/companies/${a.companyId}/invoices/${part.id}/issue`, a);

      const rest = await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {});
      expect(rest.statusCode).toBe(201);
      expect(rest.json().lines[0].description).toBe(`Solde de la facture ${invoice.number}`);
      expect(rest.json().totalMinor).toBe(invoice.totalMinor - 12_000);
      await call("POST", `/companies/${a.companyId}/invoices/${rest.json().id}/issue`, a);
      expect((await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a)).json().status).toBe(
        "cancelled",
      );
      // Nothing left: a further request is a conflict, not a zero credit note.
      expect(
        (await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {})).statusCode,
      ).toBe(409);
    });

    it("issues a credit note even if the client's record has since lost a detail its invoice printed", async () => {
      const a = await account();
      const business = (
        await call("POST", `/companies/${a.companyId}/clients`, a, {
          kind: "business",
          name: "Acme",
          siren: validSiren(accountNumber * 7 + 5),
          addressLine1: "1 rue de la Paix",
          postalCode: "75002",
          city: "Paris",
        })
      ).json();
      const d = (
        await call("POST", `/companies/${a.companyId}/invoices`, a, { clientId: business.id, lines: LINES })
      ).json();
      await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      const cleared = await call("PATCH", `/companies/${a.companyId}/clients/${business.id}`, a, {
        addressLine1: null,
        postalCode: null,
        city: null,
      });
      expect(cleared.statusCode).toBe(200);
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${d.id}/credit-notes`, a, {})
      ).json();
      const issued = await call("POST", `/companies/${a.companyId}/invoices/${note.id}/issue`, a);
      expect(issued.statusCode).toBe(200);
      expect(issued.json().client.addressLines).toContain("1 rue de la Paix");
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

    it("filters quotes by the status shown: a valid sent quote is 'sent', not 'expired'", async () => {
      const a = await account();
      const q = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, { clientId: a.clientId, lines: LINES })
      ).json();
      await call("POST", `/companies/${a.companyId}/quotes/${q.id}/send`, a);
      const sent = (await call("GET", `/companies/${a.companyId}/quotes?status=sent`, a)).json();
      const expired = (await call("GET", `/companies/${a.companyId}/quotes?status=expired`, a)).json();
      expect(sent.items.map((i: { id: string }) => i.id)).toEqual([q.id]);
      expect(expired.items).toHaveLength(0);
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

  describe("mentions in force since 1 September 2026", () => {
    const issue = async (a: Account, body: Record<string, unknown> = {}) => {
      const d = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: a.clientId,
        lines: LINES,
        ...body,
      });
      expect(d.statusCode, d.body).toBe(201);
      return call("POST", `/companies/${a.companyId}/invoices/${d.json().id}/issue`, a);
    };
    const keys = (doc: { mentions: { key: string }[] }) => doc.mentions.map((m) => m.key);

    it("prints the category of the operation, from the company's activity or the invoice", async () => {
      const a = await account();
      const services = (await issue(a)).json();
      expect(services.operationCategory).toBe("services");
      expect(services.mentions[0]).toEqual({
        key: "operation_category",
        text: "Catégorie de l'opération : prestation de services",
      });
      const mixed = (await issue(a, { operationCategory: "mixed" })).json();
      expect(mixed.mentions[0].text).toBe(
        "Catégorie de l'opération : livraison de biens et prestation de services",
      );
      // A credit note says what its invoice said.
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${mixed.id}/credit-notes`, a, {})
      ).json();
      const issuedNote = (
        await call("POST", `/companies/${a.companyId}/invoices/${note.id}/issue`, a)
      ).json();
      expect(issuedNote).toMatchObject({ operationCategory: "mixed" });
      expect(keys(issuedNote)).toContain("operation_category");
    });

    it("asks for the category when the company hasn't said what it does", async () => {
      const a = await account();
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      await owner.query("UPDATE companies SET activity = NULL WHERE id = $1", [a.companyId]);
      await owner.end();
      const res = await issue(a);
      expect(res.statusCode).toBe(422);
      expect(res.json().issues[0].field).toBe("operationCategory");
      expect((await issue(a, { operationCategory: "goods" })).statusCode).toBe(200);
    });

    it("needs the SIREN of a French business client, not of a foreign one or a person", async () => {
      const a = await account();
      const client = async (body: Record<string, unknown>) =>
        (
          await call("POST", `/companies/${a.companyId}/clients`, a, {
            addressLine1: "1 rue",
            postalCode: "1000",
            city: "Ville",
            ...body,
          })
        ).json().id as string;
      const french = await client({ kind: "business", name: "Sans SIREN" });
      const res = await issue({ ...a, clientId: french });
      expect(res.statusCode).toBe(422);
      expect(res.json().issues.map((i: { field: string }) => i.field)).toEqual(["client.siren"]);
      const belgian = await client({ kind: "business", name: "Bruxelles SA", addressCountryCode: "BE" });
      expect((await issue({ ...a, clientId: belgian })).statusCode).toBe(200);
      const association = await client({ kind: "business", name: "Association du quartier", noSiren: true });
      expect((await call("GET", `/companies/${a.companyId}/clients/${association}`, a)).json().noSiren).toBe(
        true,
      );
      expect((await issue({ ...a, clientId: association })).statusCode).toBe(200);
      const person = await client({ kind: "individual", name: "Jeanne Martin" });
      expect((await issue({ ...a, clientId: person })).statusCode).toBe(200);
    });

    it("keeps a delivery address on the draft and freezes it at issue", async () => {
      const a = await account();
      const deliveryAddress = {
        addressLine1: "Entrepôt 7",
        postalCode: "13002",
        city: "Marseille",
        countryCode: "FR",
      };
      const res = await issue(a, { operationCategory: "goods", deliveryAddress });
      expect(res.json()).toMatchObject({ deliveryAddress, operationCategory: "goods" });
      const pdf = await call("GET", `/companies/${a.companyId}/invoices/${res.json().id}/pdf`, a);
      expect(pdf.statusCode).toBe(200);
    });

    it("prints the VAT-on-debits option only when chosen and VAT is charged", async () => {
      const a = await account();
      expect(keys((await issue(a)).json())).not.toContain("vat_on_debits");
      expect(
        (await call("PUT", `/companies/${a.companyId}/structure/vat-on-debits`, a, { enabled: true }))
          .statusCode,
      ).toBe(204);
      expect((await call("GET", `/companies/${a.companyId}/structure`, a)).json().vatOnDebits).toBe(true);
      const withOption = (await issue(a)).json();
      expect(withOption.mentions).toContainEqual({
        key: "vat_on_debits",
        text: "Option pour le paiement de la taxe d'après les débits",
      });
      // No VAT, nothing to say about when it is paid.
      const micro = await account("micro");
      await call("PUT", `/companies/${micro.companyId}/structure/vat-on-debits`, micro, { enabled: true });
      expect(keys((await issue(micro)).json())).not.toContain("vat_on_debits");
    });

    it("puts a 'Bon pour accord' box on quotes, frozen when sent", async () => {
      const a = await account();
      const draft = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, { clientId: a.clientId, lines: LINES })
      ).json();
      expect(draft.acceptance).toMatchObject({ title: "Bon pour accord" });
      const sent = (await call("POST", `/companies/${a.companyId}/quotes/${draft.id}/send`, a)).json();
      expect(sent.acceptance.lines).toContain("Date :");
      const pdf = await call("GET", `/companies/${a.companyId}/quotes/${sent.id}/pdf`, a);
      expect(pdf.statusCode).toBe(200);
    });
  });

  describe("deposit invoices", () => {
    // 1 000 € at 20 % and 100 € at 10 %: 1 310 € with VAT.
    const TWO_RATES = [
      { description: "Design", quantity: "1", unitPriceMinor: 100_000, vatRateBp: 2000 },
      { description: "Livre", quantity: "1", unitPriceMinor: 10_000, vatRateBp: 1000 },
    ];
    async function sentQuote(a: Account) {
      const q = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, { clientId: a.clientId, lines: TWO_RATES })
      ).json();
      return (await call("POST", `/companies/${a.companyId}/quotes/${q.id}/send`, a)).json();
    }
    const deposit = (a: Account, quoteId: string, body: object) =>
      call("POST", `/companies/${a.companyId}/quotes/${quoteId}/deposit`, a, body);
    const issueInvoice = async (a: Account, id: string) => {
      const res = await call("POST", `/companies/${a.companyId}/invoices/${id}/issue`, a);
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };

    it("asks 30 % of a quote, split across its rates, numbered like any invoice", async () => {
      const a = await account();
      const quote = await sentQuote(a);
      const res = await deposit(a, quote.id, { percentBp: 3000 });
      expect(res.statusCode, res.body).toBe(201);
      const issued = await issueInvoice(a, res.json().invoiceId);
      expect(issued).toMatchObject({
        kind: "deposit",
        quoteId: quote.id,
        number: `F-${YEAR}-00001`,
        totalMinor: 39_300,
      });
      expect(issued.vatByRate).toEqual([
        { rateBp: 2000, baseMinor: 30_000, vatMinor: 6_000 },
        { rateBp: 1000, baseMinor: 3_000, vatMinor: 300 },
      ]);
      expect(issued.lines[0].description).toContain(`Acompte de 30 % sur le devis ${quote.number}`);
      // The quote isn't invoiced yet: it can still become the final invoice.
      expect(
        (await call("GET", `/companies/${a.companyId}/quotes/${quote.id}`, a)).json().invoiceId,
      ).toBeNull();
    });

    it("never asks more than the quote, nor on a draft or refused quote", async () => {
      const a = await account();
      const quote = await sentQuote(a);
      expect((await deposit(a, quote.id, { percentBp: 6000 })).statusCode).toBe(201);
      expect((await deposit(a, quote.id, { percentBp: 5000 })).statusCode).toBe(409);
      expect((await deposit(a, quote.id, { amountMinor: 52_400 })).statusCode).toBe(201); // the 40 % left
      const covered = await deposit(a, quote.id, { percentBp: 1 });
      expect(covered.statusCode).toBe(409);
      expect(covered.json().message).toBe("This quote is fully covered by its deposits");
      expect((await deposit(a, quote.id, {})).statusCode).toBe(400);
      const draft = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, { clientId: a.clientId, lines: TWO_RATES })
      ).json();
      expect((await deposit(a, draft.id, { percentBp: 3000 })).statusCode).toBe(409);
      const other = await sentQuote(a);
      await call("POST", `/companies/${a.companyId}/quotes/${other.id}/decision`, a, { decision: "refused" });
      expect((await deposit(a, other.id, { percentBp: 3000 })).statusCode).toBe(409);
    });

    it("the final invoice deducts the deposits rate by rate, net of their credit notes", async () => {
      const a = await account();
      const quote = await sentQuote(a);
      const first = await issueInvoice(a, (await deposit(a, quote.id, { percentBp: 3000 })).json().invoiceId);
      const second = await issueInvoice(
        a,
        (await deposit(a, quote.id, { percentBp: 1000 })).json().invoiceId,
      );
      // The second deposit is refunded in full: it isn't deducted.
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${second.id}/credit-notes`, a, {})
      ).json();
      await issueInvoice(a, note.id);
      const { invoiceId } = (
        await call("POST", `/companies/${a.companyId}/quotes/${quote.id}/invoice`, a)
      ).json();

      const draft = (await call("GET", `/companies/${a.companyId}/invoices/${invoiceId}`, a)).json();
      expect(draft.depositDeductions.map((d: { number: string }) => d.number)).toEqual([first.number]);
      expect(draft.totalMinor).toBe(131_000 - 39_300);

      const final = await issueInvoice(a, invoiceId);
      expect(final).toMatchObject({
        subtotalMinor: 77_000,
        vatMinor: 14_700,
        totalMinor: 91_700,
        amountDueMinor: 91_700,
      });
      expect(final.vatByRate).toEqual([
        { rateBp: 2000, baseMinor: 70_000, vatMinor: 14_000 },
        { rateBp: 1000, baseMinor: 7_000, vatMinor: 700 },
      ]);
      expect(final.depositDeductions).toEqual([
        expect.objectContaining({ invoiceId: first.id, number: first.number, totalMinor: 39_300 }),
      ]);
      // The lines stay as quoted; the PDF prints the deduction.
      expect(final.lines.map((l: { subtotalMinor: number }) => l.subtotalMinor)).toEqual([100_000, 10_000]);
      expect((await call("GET", `/companies/${a.companyId}/invoices/${invoiceId}/pdf`, a)).statusCode).toBe(
        200,
      );

      // Credited without lines, it is credited at its net amounts and cancelled.
      const finalNote = (
        await call("POST", `/companies/${a.companyId}/invoices/${invoiceId}/credit-notes`, a, {})
      ).json();
      expect((await issueInvoice(a, finalNote.id)).totalMinor).toBe(91_700);
      expect((await call("GET", `/companies/${a.companyId}/invoices/${invoiceId}`, a)).json().status).toBe(
        "cancelled",
      );
    });

    it("a deposit keeps its quote's client and amounts", async () => {
      const a = await account();
      const quote = await sentQuote(a);
      const id = (await deposit(a, quote.id, { percentBp: 1000 })).json().invoiceId;
      const current = (await call("GET", `/companies/${a.companyId}/invoices/${id}`, a)).json();
      const other = (
        await call("POST", `/companies/${a.companyId}/clients`, a, {
          kind: "individual",
          name: "Someone else",
        })
      ).json().id;
      const lines = current.lines.map((l: Record<string, unknown>) => ({
        description: l.description,
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        vatRateBp: l.vatRateBp,
      }));
      const put = (body: object) =>
        app.inject({
          method: "PUT",
          url: `/api/v1/companies/${a.companyId}/invoices/${id}`,
          remoteAddress: `192.168.7.${testNumber}`,
          headers: { origin: ORIGIN, cookie: a.cookie, "if-match": `"${current.version}"` },
          payload: body,
        });
      expect((await put({ clientId: other, lines })).statusCode).toBe(422);
      const raised = [{ ...lines[0], unitPriceMinor: 5_000_000 }, ...lines.slice(1)];
      expect((await put({ clientId: a.clientId, lines: raised })).statusCode).toBe(422);
      // Its details can change.
      expect((await put({ clientId: a.clientId, lines, notes: "Merci" })).statusCode).toBe(200);
    });

    it("rounds deposits so 30 % then 70 % leave the final invoice at exactly zero", async () => {
      const a = await account();
      const q = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, {
          clientId: a.clientId,
          lines: [
            { description: "A", quantity: "1", unitPriceMinor: 10_005, vatRateBp: 2000 },
            { description: "B", quantity: "1", unitPriceMinor: 10, vatRateBp: 550 },
          ],
        })
      ).json();
      const quote = (await call("POST", `/companies/${a.companyId}/quotes/${q.id}/send`, a)).json();
      const first = await issueInvoice(a, (await deposit(a, quote.id, { percentBp: 3000 })).json().invoiceId);
      const second = await issueInvoice(
        a,
        (await deposit(a, quote.id, { percentBp: 7000 })).json().invoiceId,
      );
      expect(first.totalMinor + second.totalMinor).toBe(quote.totalMinor);
      const { invoiceId } = (
        await call("POST", `/companies/${a.companyId}/quotes/${quote.id}/invoice`, a)
      ).json();
      const final = await issueInvoice(a, invoiceId);
      expect(final).toMatchObject({ subtotalMinor: 0, vatMinor: 0, totalMinor: 0, amountDueMinor: 0 });
    });

    it("no deposit once the final invoice exists, and a leftover deposit draft can't be issued after it", async () => {
      const a = await account();
      const quote = await sentQuote(a);
      const leftover = (await deposit(a, quote.id, { percentBp: 2000 })).json().invoiceId;
      const { invoiceId } = (
        await call("POST", `/companies/${a.companyId}/quotes/${quote.id}/invoice`, a)
      ).json();
      expect((await deposit(a, quote.id, { percentBp: 1000 })).statusCode).toBe(409);
      await issueInvoice(a, invoiceId);
      expect((await call("POST", `/companies/${a.companyId}/invoices/${leftover}/issue`, a)).statusCode).toBe(
        409,
      );
    });
  });

  describe("payments", () => {
    /** An issued invoice of 2 592 € (2 160 € + 20 % VAT). */
    async function issued(a: Account) {
      const d = await draft(a);
      const res = await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    }
    const today = () => todayIn("Europe/Paris");
    const pay = (a: Account, id: string, body: Record<string, unknown>) =>
      call("POST", `/companies/${a.companyId}/invoices/${id}/payments`, a, {
        paidOn: today(),
        method: "bank_transfer",
        ...body,
      });

    it("goes from issued to partly paid to paid, and says what is still owed", async () => {
      const a = await account();
      const invoice = await issued(a);
      expect(invoice).toMatchObject({ status: "issued", amountDueMinor: 259_200, payments: [] });

      const part = await pay(a, invoice.id, { amountMinor: 100_000, reference: "VIR 1234" });
      expect(part.statusCode, part.body).toBe(201);
      expect(part.json()).toMatchObject({
        status: "partially_paid",
        amountPaidMinor: 100_000,
        amountDueMinor: 159_200,
      });
      expect(part.json().payments).toEqual([
        expect.objectContaining({ amountMinor: 100_000, method: "bank_transfer", reference: "VIR 1234" }),
      ]);

      const rest = await pay(a, invoice.id, { amountMinor: 159_200, method: "card" });
      expect(rest.json()).toMatchObject({ status: "paid", amountDueMinor: 0, overdue: false });
      // Nothing left: a further payment is a conflict.
      expect((await pay(a, invoice.id, { amountMinor: 1 })).statusCode).toBe(409);
    });

    it("never takes more than what is left, a date in the future, or one more than a year before the invoice", async () => {
      const a = await account();
      const invoice = await issued(a);
      const over = await pay(a, invoice.id, { amountMinor: 259_201 });
      expect(over.statusCode).toBe(422);
      expect(over.json().issues[0]).toMatchObject({ field: "amountMinor" });
      expect(over.json().issues[0].message).toContain("2 592,00");
      const tomorrow = new Date(`${today()}T12:00:00Z`);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      expect(
        (await pay(a, invoice.id, { amountMinor: 100, paidOn: tomorrow.toISOString().slice(0, 10) }))
          .statusCode,
      ).toBe(422);
      expect((await pay(a, invoice.id, { amountMinor: 100, paidOn: "2020-01-01" })).statusCode).toBe(422);
      // Paid at order, the day before the invoice: a true date, accepted.
      const yesterday = new Date(`${today()}T12:00:00Z`);
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      expect(
        (await pay(a, invoice.id, { amountMinor: 100, paidOn: yesterday.toISOString().slice(0, 10) }))
          .statusCode,
      ).toBe(201);
      expect((await pay(a, invoice.id, { amountMinor: 10.5 })).statusCode).toBe(400);
      expect((await pay(a, invoice.id, { amountMinor: 100, method: "bitcoin" })).statusCode).toBe(400);
    });

    it("refuses payments on a draft, a credit note, or a cancelled invoice", async () => {
      const a = await account();
      const d = await draft(a);
      expect((await pay(a, d.id, { amountMinor: 100 })).statusCode).toBe(409);
      const invoice = await issued(a);
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/credit-notes`, a, {})
      ).json();
      await call("POST", `/companies/${a.companyId}/invoices/${note.id}/issue`, a);
      expect((await pay(a, note.id, { amountMinor: 100 })).statusCode).toBe(422);
      expect((await pay(a, invoice.id, { amountMinor: 100 })).statusCode).toBe(409);
    });

    it("lets two payments at the same moment never add up to more than the invoice", async () => {
      const a = await account();
      const invoice = await issued(a);
      const results = await Promise.all([
        pay(a, invoice.id, { amountMinor: 200_000 }),
        pay(a, invoice.id, { amountMinor: 200_000 }),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 422]);
      const after = (await call("GET", `/companies/${a.companyId}/invoices/${invoice.id}`, a)).json();
      expect(after).toMatchObject({ amountPaidMinor: 200_000, status: "partially_paid" });
    });

    it("reverses a payment recorded by mistake: it stays in the history, and the invoice is owed again", async () => {
      const a = await account();
      const invoice = await issued(a);
      const paid = (
        await pay(a, invoice.id, { amountMinor: 259_200, method: "cheque", reference: "CHQ 88" })
      ).json();
      expect(paid.status).toBe("paid");
      const reverse = (paymentId: string, body: unknown) =>
        call(
          "POST",
          `/companies/${a.companyId}/invoices/${invoice.id}/payments/${paymentId}/reversal`,
          a,
          body,
        );
      expect((await reverse(paid.payments[0].id, {})).statusCode).toBe(400);
      const undone = await reverse(paid.payments[0].id, { reason: "Cheque bounced" });
      expect(undone.statusCode, undone.body).toBe(201);
      expect(undone.json()).toMatchObject({ status: "issued", amountPaidMinor: 0, amountDueMinor: 259_200 });
      expect(undone.json().payments).toEqual([
        expect.objectContaining({
          amountMinor: 259_200,
          reference: "CHQ 88",
          reversal: expect.objectContaining({ reason: "Cheque bounced" }),
        }),
      ]);
      expect((await reverse(paid.payments[0].id, { reason: "Again" })).statusCode).toBe(409);
      // The stored amount paid is always the sum of the payment rows, reversals included.
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      try {
        const { rows } = await owner.query(
          `SELECT i.amount_paid_minor AS stored, coalesce(sum(p.amount_minor), 0) AS summed
           FROM invoices i LEFT JOIN payments p ON p.invoice_id = i.id WHERE i.id = $1 GROUP BY i.id`,
          [invoice.id],
        );
        expect(Number(rows[0].stored)).toBe(Number(rows[0].summed));
      } finally {
        await owner.end();
      }
    });

    it("never deletes or edits a payment, even for the database owner", async () => {
      const a = await account();
      const invoice = await issued(a);
      const paid = (await pay(a, invoice.id, { amountMinor: 1_000 })).json();
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      try {
        await owner.query("SELECT set_config('app.company_id', $1, false)", [a.companyId]);
        await expect(
          owner.query("DELETE FROM payments WHERE id = $1", [paid.payments[0].id]),
        ).rejects.toThrow(/never deleted/);
        await expect(
          owner.query("UPDATE payments SET amount_minor = 1 WHERE id = $1", [paid.payments[0].id]),
        ).rejects.toThrow(/never edited/);
        // A reversal must cancel one payment of the same invoice, for its exact amount.
        await expect(
          owner.query(
            `INSERT INTO payments (company_id, invoice_id, amount_minor, paid_on, method, reverses_payment_id, reason)
             VALUES ($1, $2, -1, current_date, 'cash', $3, 'half')`,
            [a.companyId, invoice.id, paid.payments[0].id],
          ),
        ).rejects.toThrow(/exact amount/);
      } finally {
        await owner.end();
      }
    });

    it("cancels a paid invoice that was fully credited once its payment is reversed", async () => {
      const a = await account();
      const invoice = await issued(a);
      const paid = (await pay(a, invoice.id, { amountMinor: 259_200 })).json();
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/credit-notes`, a, {})
      ).json();
      await call("POST", `/companies/${a.companyId}/invoices/${note.id}/issue`, a);
      const credited = (await call("GET", `/companies/${a.companyId}/invoices/${invoice.id}`, a)).json();
      // Paid, then credited in full: still paid, and the money is owed back.
      expect(credited).toMatchObject({ status: "paid", amountDueMinor: 0, refundDueMinor: 259_200 });
      const refunded = await call(
        "POST",
        `/companies/${a.companyId}/invoices/${invoice.id}/payments/${paid.payments[0].id}/reversal`,
        a,
        { reason: "Refunded to the client" },
      );
      expect(refunded.statusCode, refunded.body).toBe(201);
      expect(refunded.json()).toMatchObject({ status: "cancelled", refundDueMinor: 0, amountDueMinor: 0 });
    });

    it("counts credit notes: a partly paid invoice credited for the rest is paid", async () => {
      const a = await account();
      const invoice = await issued(a);
      await pay(a, invoice.id, { amountMinor: 192_000 });
      // Credit 6 h of consulting not done: 540 € + 108 € VAT = 648 €. 2 592 − 648 − 1 920 = 24 € left to pay.
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${invoice.id}/credit-notes`, a, {
          lines: [
            { description: "Consulting not done", quantity: "6", unitPriceMinor: 9_000, vatRateBp: 2000 },
          ],
        })
      ).json();
      await call("POST", `/companies/${a.companyId}/invoices/${note.id}/issue`, a);
      const after = (await call("GET", `/companies/${a.companyId}/invoices/${invoice.id}`, a)).json();
      expect(after).toMatchObject({ creditedMinor: 64_800, amountPaidMinor: 192_000, amountDueMinor: 2_400 });
      expect(after.status).toBe("partially_paid");
      const last = await pay(a, invoice.id, { amountMinor: 2_400 });
      expect(last.json()).toMatchObject({ status: "paid", amountDueMinor: 0 });
    });

    it("never records or removes payments on another company's invoice", async () => {
      const a = await account();
      const b = await account();
      const invoice = await issued(a);
      expect((await pay(b, invoice.id, { amountMinor: 100 })).statusCode).toBe(404);
      const paid = (await pay(a, invoice.id, { amountMinor: 100 })).json();
      expect(
        (
          await call(
            "DELETE",
            `/companies/${b.companyId}/invoices/${invoice.id}/payments/${paid.payments[0].id}`,
            b,
          )
        ).statusCode,
      ).toBe(404);
    });
  });

  describe("overview", () => {
    it("adds up cash in, invoiced, unpaid and overdue from the same rows as the documents", async () => {
      const a = await account();
      const empty = (await call("GET", `/companies/${a.companyId}/overview`, a)).json();
      expect(empty).toMatchObject({ cashInMinor: 0, invoicedMinor: 0, unpaidMinor: 0, overdueCount: 0 });
      expect(empty.cashInByMonth).toHaveLength(12);
      // A SASU has no micro ceilings in its rules.
      expect(empty.thresholds).toEqual([]);

      const issue = async (term: number) => {
        const d = await call("POST", `/companies/${a.companyId}/invoices`, a, {
          clientId: a.clientId,
          paymentTermDays: term,
          lines: LINES,
        });
        return (await call("POST", `/companies/${a.companyId}/invoices/${d.json().id}/issue`, a)).json();
      };
      const first = await issue(30); // 2 592 €, due in 30 days
      const second = await issue(30);
      await call("POST", `/companies/${a.companyId}/invoices/${first.id}/payments`, a, {
        amountMinor: 100_000,
        paidOn: todayIn("Europe/Paris"),
        method: "bank_transfer",
      });
      const note = (
        await call("POST", `/companies/${a.companyId}/invoices/${second.id}/credit-notes`, a, {
          lines: [{ description: "Discount", quantity: "1", unitPriceMinor: 10_000, vatRateBp: 2000 }],
        })
      ).json();
      await call("POST", `/companies/${a.companyId}/invoices/${note.id}/issue`, a);

      const overview = (await call("GET", `/companies/${a.companyId}/overview`, a)).json();
      const month = Number(todayIn("Europe/Paris").slice(5, 7));
      expect(overview).toMatchObject({
        year: Number(todayIn("Europe/Paris").slice(0, 4)),
        cashInMinor: 100_000,
        // 2 × 2 160 € before VAT, less the 100 € credited.
        invoicedMinor: 2 * 216_000 - 10_000,
        // 2 592 − 1 000 paid, and 2 592 − 120 credited.
        unpaidMinor: 159_200 + 247_200,
        overdueCount: 0,
      });
      expect(overview.cashInByMonth[month - 1]).toBe(100_000);
    });

    it("shows a micro-entrepreneur its ceilings against what it was paid", async () => {
      const a = await account("micro");
      const overview = (await call("GET", `/companies/${a.companyId}/overview`, a)).json();
      expect(overview.thresholds.map((t: { key: string }) => t.key)).toEqual(
        expect.arrayContaining(["micro_ceiling_services", "vat_franchise_services"]),
      );
    });

    it("never shows another company's numbers", async () => {
      const a = await account();
      const b = await account();
      const d = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: a.clientId,
        paymentTermDays: 0,
        lines: LINES,
      });
      await call("POST", `/companies/${a.companyId}/invoices/${d.json().id}/issue`, a);
      expect((await call("GET", `/companies/${a.companyId}/overview`, b)).statusCode).toBe(403);
      expect((await call("GET", `/companies/${b.companyId}/overview`, b)).json().unpaidMinor).toBe(0);
    });
  });

  describe("drafts edited in two places", () => {
    it("refuses a save based on an older version, when the browser says which one it saw", async () => {
      const a = await account();
      const d = await draft(a);
      const put = (ifMatch: string, description: string) =>
        app.inject({
          method: "PUT",
          url: `/api/v1/companies/${a.companyId}/invoices/${d.id}`,
          remoteAddress: `192.168.7.${testNumber}`,
          headers: { origin: ORIGIN, cookie: a.cookie, "if-match": ifMatch },
          payload: { clientId: a.clientId, lines: [{ ...LINES[0], description }] },
        });
      expect(d.version).toBe(1);
      const first = await put(`"${d.version}"`, "Tab one");
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json().version).toBe(2);
      // The second tab still has the version it opened: refused, and tab one's work is kept.
      const second = await put(`"${d.version}"`, "Tab two");
      expect(second.statusCode).toBe(409);
      const now = (await call("GET", `/companies/${a.companyId}/invoices/${d.id}`, a)).json();
      expect(now.lines[0].description).toBe("Tab one");
      expect((await put(`"${first.json().version}"`, "Tab one, again")).statusCode).toBe(200);
    });

    it("keeps the service date on the draft and freezes it at issue", async () => {
      const a = await account();
      const res = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: a.clientId,
        serviceDate: "2026-11-30",
        lines: LINES,
      });
      expect(res.json().serviceDate).toBe("2026-11-30");
      const issuedDoc = (
        await call("POST", `/companies/${a.companyId}/invoices/${res.json().id}/issue`, a)
      ).json();
      expect(issuedDoc.serviceDate).toBe("2026-11-30");
      expect(
        (
          await call("POST", `/companies/${a.companyId}/invoices`, a, {
            clientId: a.clientId,
            serviceDate: "30/11/2026",
            lines: LINES,
          })
        ).statusCode,
      ).toBe(400);
    });
  });

  describe("company profile", () => {
    it("refuses identifiers the rules don't know", async () => {
      const a = await account();
      const res = await call("PUT", `/companies/${a.companyId}/profile`, a, {
        ...FULL_PROFILE,
        identifiers: { ...FULL_PROFILE.identifiers, iban: "FR76 hack" },
      });
      expect(res.statusCode).toBe(400);
    });

    it("lets only owners and admins change it", async () => {
      const a = await account();
      const owner = new Client({ connectionString: ownerUrl });
      await owner.connect();
      await owner.query("SELECT set_config('app.company_id', $1, false)", [a.companyId]);
      await owner.query("UPDATE memberships SET role = 'member' WHERE company_id = $1", [a.companyId]);
      await owner.end();
      expect((await call("PUT", `/companies/${a.companyId}/profile`, a, FULL_PROFILE)).statusCode).toBe(403);
      expect((await call("GET", `/companies/${a.companyId}/profile`, a)).statusCode).toBe(200);
    });
  });

  describe("PDF", () => {
    it("downloads an issued invoice as a PDF named after its number, and a draft as a watermarked one", async () => {
      const a = await account();
      const d = await draft(a);
      const draftPdf = await call("GET", `/companies/${a.companyId}/invoices/${d.id}/pdf`, a);
      expect(draftPdf.statusCode).toBe(200);
      expect(draftPdf.headers["content-disposition"]).toBe('attachment; filename="brouillon.pdf"');
      await call("POST", `/companies/${a.companyId}/invoices/${d.id}/issue`, a);
      const pdf = await call("GET", `/companies/${a.companyId}/invoices/${d.id}/pdf`, a);
      expect(pdf.statusCode).toBe(200);
      expect(pdf.headers["content-type"]).toBe("application/pdf");
      // Personal data, and a draft changes: never kept by the browser or a shared cache.
      expect(pdf.headers["cache-control"]).toBe("private, no-store");
      expect(pdf.headers["x-content-type-options"]).toBe("nosniff");
      expect(pdf.headers["content-disposition"]).toBe(`attachment; filename="F-${YEAR}-00001.pdf"`);
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    });

    it("limits PDF renders per session", async () => {
      const a = await account();
      const d = await draft(a);
      const codes: number[] = [];
      for (let i = 0; i < 31; i++) {
        codes.push((await call("GET", `/companies/${a.companyId}/invoices/${d.id}/pdf`, a)).statusCode);
      }
      expect(codes.slice(0, 30).every((code) => code === 200)).toBe(true);
      expect(codes[30]).toBe(429);
    });

    it("downloads a quote, and never another company's document", async () => {
      const a = await account();
      const b = await account();
      const q = (
        await call("POST", `/companies/${a.companyId}/quotes`, a, { clientId: a.clientId, lines: LINES })
      ).json();
      expect((await call("GET", `/companies/${a.companyId}/quotes/${q.id}/pdf`, a)).statusCode).toBe(200);
      expect((await call("GET", `/companies/${b.companyId}/quotes/${q.id}/pdf`, b)).statusCode).toBe(404);
      expect((await call("GET", `/companies/${a.companyId}/quotes/${q.id}/pdf`, b)).statusCode).toBe(403);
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
      // An unknown status is the caller's mistake, never a server error.
      expect((await call("GET", `/companies/${a.companyId}/invoices?status=bogus`, a)).statusCode).toBe(400);
      expect((await call("GET", `/companies/${a.companyId}/quotes?status=issued`, a)).statusCode).toBe(400);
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
