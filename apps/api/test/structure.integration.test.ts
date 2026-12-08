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

/** Changing the structure on the same SIREN: VAT from a date, another legal form from a date, the ceilings. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface Account {
  cookie: string;
  companyId: string;
  clientId: string;
  userId: string;
}

const PROFILE = {
  legalName: "Atelier Solo",
  identifiers: { siren: "100000009", rcsCity: "Lyon" },
  shareCapitalMinor: 100_000,
  vatNumber: "FR32100000009",
  addressLine1: "1 rue de la Paix",
  postalCode: "69001",
  city: "Lyon",
};

const LINE = { description: "Design", quantity: "1", unitPriceMinor: 100_000, vatRateBp: 2000 };

const today = () => todayIn("Europe/Paris");
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

describe.skipIf(!ownerUrl)("business structure (integration)", () => {
  let app: NestFastifyApplication;
  let admin: Client;
  let testNumber = 0;
  let accountNumber = 0;

  beforeEach(() => {
    testNumber += 1;
  });

  const call = (method: Method, url: string, account: Account, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      remoteAddress: `192.168.31.${testNumber}`,
      headers: { origin: ORIGIN, cookie: account.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  async function account(legalFormCode = "micro"): Promise<Account> {
    accountNumber += 1;
    const signUp = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.31.${accountNumber}.1`,
      headers: { origin: ORIGIN },
      payload: {
        email: `structure-${accountNumber}-${Date.now()}@test.fr`,
        password: PASSWORD,
        fullName: "Solo",
      },
    });
    const match = /nomos_session=([^;]+)/.exec(String(signUp.headers["set-cookie"]));
    if (!match) throw new Error(`Sign-up failed: ${signUp.body}`);
    const cookie = `nomos_session=${match[1]}`;
    const headers = { origin: ORIGIN, cookie };
    const company = await app.inject({
      method: "POST",
      url: "/api/v1/companies",
      remoteAddress: `10.31.${accountNumber}.2`,
      headers,
      payload: { countryCode: "FR", legalFormCode, ...PROFILE },
    });
    const companyId = company.json().id as string;
    const client = await app.inject({
      method: "POST",
      url: `/api/v1/companies/${companyId}/clients`,
      remoteAddress: `10.31.${accountNumber}.3`,
      headers,
      payload: {
        kind: "business",
        name: "Atelier Martin",
        siren: validSiren(accountNumber * 7 + 3),
        addressLine1: "4 quai",
        postalCode: "69001",
        city: "Lyon",
      },
    });
    const me = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers });
    return { cookie, companyId, clientId: client.json().id as string, userId: me.json().user.id as string };
  }

  /** Issues an invoice; `paid` records a payment of the whole amount on that day. */
  async function invoice(a: Account, lines: unknown[] = [LINE], paid?: string) {
    const draft = await call("POST", `/companies/${a.companyId}/invoices`, a, {
      clientId: a.clientId,
      lines,
      operationCategory: "services",
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const issued = await call("POST", `/companies/${a.companyId}/invoices/${draft.json().id}/issue`, a);
    expect(issued.statusCode, issued.body).toBe(200);
    const body = issued.json();
    if (paid) {
      const res = await call("POST", `/companies/${a.companyId}/invoices/${body.id}/payments`, a, {
        amountMinor: body.totalMinor,
        paidOn: paid,
        method: "bank_transfer",
      });
      expect(res.statusCode, res.body).toBe(201);
    }
    return body;
  }

  const structure = async (a: Account) =>
    (await call("GET", `/companies/${a.companyId}/structure`, a)).json();
  const overview = async (a: Account) => (await call("GET", `/companies/${a.companyId}/overview`, a)).json();
  const mentionKeys = (doc: { mentions: { key: string }[] }) => doc.mentions.map((m) => m.key);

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
    await admin?.end();
  });

  it("describes a micro-entrepreneur: no VAT, can start it, can move to EI on the same SIREN", async () => {
    const a = await account();
    expect(await structure(a)).toMatchObject({
      today: today(),
      legalForm: { code: "micro", category: "individual" },
      activity: null,
      vatCharged: false,
      vatLiableFrom: null,
      canStartVat: true,
      next: null,
      legalFormOptions: [{ code: "ei" }],
      earliestFrom: today(),
      history: [],
    });
    expect((await overview(a)).advice).toEqual([{ kind: "choose_activity", level: "info" }]);
  });

  it("watches the ceilings of the activity, measured before VAT", async () => {
    const a = await account();
    expect(
      (await call("PUT", `/companies/${a.companyId}/structure/activity`, a, { activity: "services" }))
        .statusCode,
    ).toBe(204);
    const o = await overview(a);
    expect(o.thresholds.map((t: { key: string }) => t.key).sort()).toEqual([
      "micro_ceiling_services",
      "vat_franchise_services",
      "vat_franchise_services_major",
    ]);
    expect(o.advice).toEqual([]);
    expect(
      (await call("PUT", `/companies/${a.companyId}/structure/activity`, a, { activity: "consulting" }))
        .statusCode,
    ).toBe(400);
  });

  it("past the higher VAT threshold, says VAT is due now; once scheduled, says no more", async () => {
    const a = await account();
    await call("PUT", `/companies/${a.companyId}/structure/activity`, a, { activity: "services" });
    await invoice(a, [{ ...LINE, quantity: "42" }], today()); // 42 000 €, no VAT: past 41 250 €
    const o = await overview(a);
    expect(
      o.thresholds.find((t: { key: string }) => t.key === "vat_franchise_services_major").currentMinor,
    ).toBe(4_200_000);
    expect(o.advice).toEqual([
      {
        kind: "vat_now",
        level: "danger",
        thresholdKey: "vat_franchise_services_major",
        amountMinor: 4_125_000,
        from: today(),
        crossedOn: today(),
      },
    ]);
    await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: today() });
    const after = await overview(a);
    expect(after.advice).toEqual([]);
    // The franchise ceilings no longer apply; the micro ceiling does.
    expect(after.thresholds.map((t: { key: string }) => t.key)).toEqual(["micro_ceiling_services"]);
  });

  it("two years over the micro ceiling: the regime ends on 1 January", async () => {
    const a = await account();
    await call("PUT", `/companies/${a.companyId}/structure/activity`, a, { activity: "services" });
    await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: today() });
    const year = Number(today().slice(0, 4));
    // 90 000 € before VAT paid last year, 90 000 € this year.
    await invoice(a, [{ ...LINE, quantity: "90" }], `${year - 1}-12-31`);
    await invoice(a, [{ ...LINE, quantity: "90" }], today());
    const micro = (await overview(a)).thresholds[0];
    expect(micro).toMatchObject({
      key: "micro_ceiling_services",
      currentMinor: 9_000_000,
      previousMinor: 9_000_000,
    });
    expect((await overview(a)).advice).toEqual([
      {
        kind: "leave_regime",
        level: "danger",
        thresholdKey: "micro_ceiling_services",
        amountMinor: 8_360_000,
        legalFormCode: "ei",
        from: `${year + 1}-01-01`,
      },
    ]);
  });

  describe("VAT from a date", () => {
    it("a date to come charges nothing yet; from that date invoices charge VAT and drop the 293 B mention", async () => {
      const a = await account();
      const tomorrow = addDays(today(), 1);
      expect(
        (await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: tomorrow })).statusCode,
      ).toBe(204);
      expect(await structure(a)).toMatchObject({
        vatCharged: false,
        vatLiableFrom: tomorrow,
        canStartVat: false,
      });

      const before = await invoice(a);
      expect(before).toMatchObject({ vatMinor: 0, totalMinor: 100_000 });
      expect(mentionKeys(before)).toContain("vat_exemption");

      // The date comes: nothing has to run.
      await admin.query("UPDATE companies SET vat_liable_from = $2 WHERE id = $1", [a.companyId, today()]);
      const after = await invoice(a);
      expect(after).toMatchObject({ vatMinor: 20_000, totalMinor: 120_000 });
      expect(mentionKeys(after)).not.toContain("vat_exemption");
      expect(mentionKeys(after)).toContain("individual_entrepreneur");
      expect(before).toMatchObject({ vatMinor: 0 }); // what was issued stays as printed
      expect((await call("GET", `/companies/${a.companyId}/invoices/${before.id}`, a)).json()).toMatchObject({
        vatMinor: 0,
        totalMinor: 100_000,
      });
      expect((await call("GET", `/companies/${a.companyId}/rules`, a)).json().vat).toMatchObject({
        charged: true,
        defaultRateCode: "standard",
      });

      expect(
        (await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: today() })).statusCode,
      ).toBe(409);
      expect((await call("DELETE", `/companies/${a.companyId}/structure/vat`, a)).statusCode).toBe(409);
    });

    it("once VAT is charged, an invoice needs the VAT number", async () => {
      const a = await account();
      await admin.query("UPDATE companies SET vat_number = NULL WHERE id = $1", [a.companyId]);
      expect((await structure(a)).hasVatNumber).toBe(false);
      await invoice(a); // without VAT, no VAT number needed
      await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: today() });
      const draft = await call("POST", `/companies/${a.companyId}/invoices`, a, {
        clientId: a.clientId,
        lines: [LINE],
      });
      const res = await call("POST", `/companies/${a.companyId}/invoices/${draft.json().id}/issue`, a);
      expect(res.statusCode).toBe(422);
      expect(res.json().issues.map((i: { field: string }) => i.field)).toEqual(["company.vatNumber"]);
      expect((await call("GET", `/companies/${a.companyId}/profile`, a)).json().missingFields).toEqual([
        "vatNumber",
      ]);
    });

    it("says when the higher threshold was crossed", async () => {
      const a = await account();
      await call("PUT", `/companies/${a.companyId}/structure/activity`, a, { activity: "services" });
      await invoice(a, [{ ...LINE, quantity: "42" }], today());
      expect((await overview(a)).advice[0]).toMatchObject({ kind: "vat_now", crossedOn: today() });
    });

    it("never from a past date, nor more than two years ahead", async () => {
      const a = await account();
      const post = (from: string) => call("POST", `/companies/${a.companyId}/structure/vat`, a, { from });
      expect((await post(addDays(today(), -1))).statusCode).toBe(400);
      expect((await post(addDays(today(), 800))).statusCode).toBe(400);
      expect((await post("next week")).statusCode).toBe(400);
    });

    it("a VAT start still to come can be moved or cancelled, and both are in the history", async () => {
      const a = await account();
      await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: addDays(today(), 20) });
      await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: addDays(today(), 10) });
      expect((await structure(a)).vatLiableFrom).toBe(addDays(today(), 10));
      expect((await call("DELETE", `/companies/${a.companyId}/structure/vat`, a)).statusCode).toBe(204);
      const s = await structure(a);
      expect(s).toMatchObject({ vatLiableFrom: null, canStartVat: true });
      expect(s.history.map((h: { kind: string }) => h.kind)).toEqual(["cancelled", "vat", "vat"]);
      expect(s.history[0]).toMatchObject({ effectiveOn: addDays(today(), 10), byName: "Solo" });
    });

    it("can give products and drafts at 0 % the standard rate, never an issued document", async () => {
      const a = await account();
      const product = await call("POST", `/companies/${a.companyId}/products`, a, {
        name: "Logo",
        unitPriceMinor: 50_000,
        vatRateBp: 0,
      });
      expect(product.statusCode, product.body).toBe(201);
      const zero = { ...LINE, vatRateBp: 0 };
      const issued = await invoice(a, [zero]);
      const draft = (
        await call("POST", `/companies/${a.companyId}/invoices`, a, { clientId: a.clientId, lines: [zero] })
      ).json();
      expect((await structure(a)).productsWithoutVat).toBe(1);

      await call("POST", `/companies/${a.companyId}/structure/vat`, a, {
        from: addDays(today(), 5),
        applyStandardRate: true,
      });
      expect(
        (await call("GET", `/companies/${a.companyId}/products/${product.json().id}`, a)).json().vatRateBp,
      ).toBe(2000);
      const draftNow = (await call("GET", `/companies/${a.companyId}/invoices/${draft.id}`, a)).json();
      expect(draftNow.lines[0].vatRateBp).toBe(2000);
      // Not charged before the VAT date, even on that draft.
      expect(draftNow.vatMinor).toBe(0);
      const issuedNow = (await call("GET", `/companies/${a.companyId}/invoices/${issued.id}`, a)).json();
      expect(issuedNow.lines[0].vatRateBp).toBe(0);
      expect((await structure(a)).productsWithoutVat).toBe(0);
    });

    it("refuses a legal form that already charges VAT", async () => {
      const a = await account("sasu");
      expect((await structure(a)).canStartVat).toBe(false);
      expect(
        (await call("POST", `/companies/${a.companyId}/structure/vat`, a, { from: today() })).statusCode,
      ).toBe(409);
    });
  });

  describe("another legal form, same SIREN", () => {
    it("today: applies at once, numbering goes on", async () => {
      const a = await account();
      const first = await invoice(a);
      const res = await call("POST", `/companies/${a.companyId}/structure/legal-form`, a, {
        legalFormCode: "ei",
        from: today(),
      });
      expect(res.statusCode, res.body).toBe(204);
      expect(await structure(a)).toMatchObject({
        legalForm: { code: "ei" },
        next: null,
        vatCharged: true,
        legalFormOptions: [{ code: "micro" }],
      });
      const list = (await call("GET", "/companies", a)).json();
      expect(list[0]).toMatchObject({ legalFormCode: "ei", legalFormName: "EI" });
      const second = await invoice(a);
      expect(second).toMatchObject({ vatMinor: 20_000 });
      expect(mentionKeys(second)).not.toContain("vat_exemption");
      const seq = (n: string) => Number(n.split("-").at(-1));
      expect(seq(second.number)).toBe(seq(first.number) + 1);
      expect((await structure(a)).history[0]).toMatchObject({
        kind: "legal_form",
        fromLegalForm: "Micro-entrepreneur",
        toLegalForm: "EI",
      });
    });

    it("a date to come: the old form until then, the new one from that day, with nothing to run", async () => {
      const a = await account();
      const year = Number(today().slice(0, 4));
      const january = `${year + 1}-01-01`;
      await call("POST", `/companies/${a.companyId}/structure/legal-form`, a, {
        legalFormCode: "ei",
        from: january,
      });
      expect(await structure(a)).toMatchObject({
        legalForm: { code: "micro" },
        next: { legalForm: { code: "ei" }, from: january },
      });
      expect((await call("GET", "/companies", a)).json()[0].legalFormCode).toBe("micro");
      const before = await invoice(a);
      expect(before).toMatchObject({ vatMinor: 0 });

      await admin.query("UPDATE companies SET next_legal_form_from = $2 WHERE id = $1", [
        a.companyId,
        today(),
      ]);
      expect((await call("GET", "/companies", a)).json()[0].legalFormCode).toBe("ei");
      expect(await structure(a)).toMatchObject({ legalForm: { code: "ei" }, next: null });
      const after = await invoice(a);
      expect(after).toMatchObject({ vatMinor: 20_000 });
      expect((await call("GET", `/companies/${a.companyId}/profile`, a)).json()).toMatchObject({
        legalFormCode: "ei",
      });
    });

    it("a change still to come can be cancelled", async () => {
      const a = await account();
      await call("POST", `/companies/${a.companyId}/structure/legal-form`, a, {
        legalFormCode: "ei",
        from: addDays(today(), 3),
      });
      expect((await call("DELETE", `/companies/${a.companyId}/structure/legal-form`, a)).statusCode).toBe(
        204,
      );
      expect((await structure(a)).next).toBeNull();
      expect((await call("DELETE", `/companies/${a.companyId}/structure/legal-form`, a)).statusCode).toBe(
        409,
      );
    });

    it("refuses a new legal person, the same form, or an unknown one", async () => {
      const a = await account();
      const post = (legalFormCode: string) =>
        call("POST", `/companies/${a.companyId}/structure/legal-form`, a, { legalFormCode, from: today() });
      const sasu = await post("sasu");
      expect(sasu.statusCode).toBe(400);
      expect(sasu.json().message).toContain("new SIREN");
      expect((await post("micro")).statusCode).toBe(409);
      expect((await post("gmbh")).statusCode).toBe(400);
    });

    it("a société can become another société: printed with its new form from the day it applies", async () => {
      const a = await account("sarl");
      expect((await structure(a)).legalFormOptions.map((f: { code: string }) => f.code)).toEqual([
        "eurl",
        "sasu",
        "sas",
        "sa",
      ]);
      const res = await call("POST", `/companies/${a.companyId}/structure/legal-form`, a, {
        legalFormCode: "sas",
        from: addDays(today(), 1),
      });
      expect(res.statusCode, res.body).toBe(204);
      expect((await invoice(a)).company.extra).toContainEqual(
        expect.stringMatching(/^SARL au capital de 1\s000,00\s€$/),
      );
      await admin.query("UPDATE companies SET next_legal_form_from = $2 WHERE id = $1", [
        a.companyId,
        today(),
      ]);
      expect((await invoice(a)).company.extra).toContainEqual(
        expect.stringMatching(/^SAS au capital de 1\s000,00\s€$/),
      );
    });
  });

  describe("a new company (new legal person, new SIREN)", () => {
    const SASU = {
      legalFormCode: "sasu",
      legalName: "Atelier Solo SASU",
      identifiers: { siren: "732829320", rcsCity: "Lyon" },
      vatNumber: "FR44732829320",
      shareCapitalMinor: 100_000,
    };

    it("copies the contact details, clients and products; VAT rates follow the new rules; the old company stays", async () => {
      const a = await account();
      await call("PUT", `/companies/${a.companyId}/structure/activity`, a, { activity: "services" });
      await call("POST", `/companies/${a.companyId}/products`, a, {
        name: "Logo",
        unitPriceMinor: 50_000,
        vatRateBp: 0,
      });
      const archived = await call("POST", `/companies/${a.companyId}/clients`, a, {
        kind: "individual",
        name: "Old client",
      });
      await call("POST", `/companies/${a.companyId}/clients/${archived.json().id}/archive`, a);
      const oldInvoice = await invoice(a);

      const res = await call("POST", `/companies/${a.companyId}/successor`, a, SASU);
      expect(res.statusCode, res.body).toBe(201);
      const created = res.json();
      expect(created).toMatchObject({ copiedClients: 1, copiedProducts: 1, missingFields: [] });

      const list = (await call("GET", "/companies", a)).json();
      expect(list).toHaveLength(2);
      expect(list.find((c: { id: string }) => c.id === created.id)).toMatchObject({
        legalFormCode: "sasu",
        predecessorId: a.companyId,
        role: "owner",
      });
      const b: Account = { ...a, companyId: created.id };
      expect((await call("GET", `/companies/${b.companyId}/profile`, b)).json()).toMatchObject({
        legalName: "Atelier Solo SASU",
        identifiers: { siren: "732829320", rcsCity: "Lyon" },
        addressLine1: "1 rue de la Paix",
        city: "Lyon",
      });
      expect((await structure(b)).activity).toBe("services");
      const clients = (await call("GET", `/companies/${b.companyId}/clients`, b)).json();
      expect(clients.items.map((c: { name: string }) => c.name)).toEqual(["Atelier Martin"]);
      const productList = (await call("GET", `/companies/${b.companyId}/products`, b)).json();
      expect(productList.items[0]).toMatchObject({ name: "Logo", vatRateBp: 2000 });

      // Its own numbering, its own VAT; the old company and its invoice are untouched.
      const first = await invoice({ ...b, clientId: clients.items[0].id });
      expect(first).toMatchObject({ vatMinor: 20_000 });
      expect(first.number).toMatch(/00001$/);
      expect(
        (await call("GET", `/companies/${a.companyId}/invoices/${oldInvoice.id}`, a)).json(),
      ).toMatchObject({
        number: oldInvoice.number,
      });
      expect((await call("GET", `/companies/${a.companyId}/products`, a)).json().items[0].vatRateBp).toBe(0);
    });

    it("can start empty, and says what the new company still needs", async () => {
      const a = await account();
      const res = await call("POST", `/companies/${a.companyId}/successor`, a, {
        legalFormCode: "eurl",
        legalName: "Solo EURL",
        copyClients: false,
        copyProducts: false,
      });
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json()).toMatchObject({ copiedClients: 0, copiedProducts: 0 });
      expect(res.json().missingFields).toEqual(
        expect.arrayContaining(["siren", "rcsCity", "shareCapital", "vatNumber"]),
      );
    });

    it("never twice the same new SIREN, and can keep products at 0 %", async () => {
      const a = await account();
      await call("POST", `/companies/${a.companyId}/products`, a, {
        name: "Training",
        unitPriceMinor: 50_000,
        vatRateBp: 0,
      });
      const first = await call("POST", `/companies/${a.companyId}/successor`, a, {
        ...SASU,
        applyStandardRate: false,
      });
      expect(first.statusCode, first.body).toBe(201);
      const b: Account = { ...a, companyId: first.json().id };
      expect((await call("GET", `/companies/${b.companyId}/products`, b)).json().items[0].vatRateBp).toBe(0);
      expect((await call("POST", `/companies/${a.companyId}/successor`, a, SASU)).statusCode).toBe(409);
    });

    it("refuses the same SIREN, an invalid one, and anyone but the owner", async () => {
      const a = await account();
      const post = (body: object, who: Account = a) =>
        call("POST", `/companies/${a.companyId}/successor`, who, { ...SASU, ...body });
      const same = await post({ identifiers: { siren: "100000009" } });
      expect(same.statusCode).toBe(400);
      expect(same.json().message).toContain("own SIREN");
      expect((await post({ identifiers: { siren: "123456789" } })).statusCode).toBe(400);
      expect((await post({ legalFormCode: "gmbh" })).statusCode).toBe(400);

      const b = await account();
      expect((await post({}, b)).statusCode).toBe(403);
      await admin.query("INSERT INTO memberships (company_id, user_id, role) VALUES ($1, $2, 'admin')", [
        a.companyId,
        b.userId,
      ]);
      expect((await post({}, b)).statusCode).toBe(403);
      expect((await call("GET", "/companies", a)).json()).toHaveLength(1);
    });
  });

  it("members can read the structure; only owners and admins change it; other companies see nothing", async () => {
    const a = await account();
    const b = await account();
    expect((await call("GET", `/companies/${a.companyId}/structure`, b)).statusCode).toBe(403);
    await admin.query("INSERT INTO memberships (company_id, user_id, role) VALUES ($1, $2, 'member')", [
      a.companyId,
      b.userId,
    ]);
    expect((await call("GET", `/companies/${a.companyId}/structure`, b)).statusCode).toBe(200);
    for (const [method, url, body] of [
      ["POST", "vat", { from: today() }],
      ["POST", "legal-form", { legalFormCode: "ei", from: today() }],
      ["PUT", "activity", { activity: "sales" }],
      ["DELETE", "vat", undefined],
    ] as const) {
      expect((await call(method, `/companies/${a.companyId}/structure/${url}`, b, body)).statusCode).toBe(
        403,
      );
    }
    expect((await structure(a)).history).toEqual([]);
  });
});
