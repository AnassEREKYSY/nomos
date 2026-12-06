import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.factory.js";
import { createDatabase } from "../src/database/client.js";
import { runMigrations } from "../src/database/migrate.js";
import { seedReferenceData } from "../src/database/seed/seed.js";

/** Clients and products end to end, with the API connected as the restricted role. Needs DATABASE_MIGRATION_URL. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

type Method = "GET" | "POST" | "PATCH";

describe.skipIf(!ownerUrl)("clients and products (integration)", () => {
  let app: NestFastifyApplication;
  let testNumber = 0;
  let alice = "";
  let bob = "";
  let aliceCompany = "";
  let bobCompany = "";

  beforeEach(() => {
    testNumber += 1;
  });

  const call = (method: Method, url: string, cookie: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      remoteAddress: `192.168.3.${testNumber}`,
      headers: { origin: ORIGIN, cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  async function signUpWithCompany(name: string): Promise<[string, string]> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.8.0.${name.length}`,
      headers: { origin: ORIGIN },
      payload: { email: `${name}-${Date.now()}@catalog.fr`, password: PASSWORD, fullName: name },
    });
    const match = /nomos_session=([^;]+)/.exec(String(res.headers["set-cookie"]));
    if (!match) throw new Error(`Sign-up failed: ${res.body}`);
    const cookie = `nomos_session=${match[1]}`;
    const company = await app.inject({
      method: "POST",
      url: "/api/v1/companies",
      remoteAddress: `10.8.1.${name.length}`,
      headers: { origin: ORIGIN, cookie },
      payload: { countryCode: "FR", legalFormCode: "sasu", legalName: `${name} studio` },
    });
    return [cookie, company.json().id as string];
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
    [alice, aliceCompany] = await signUpWithCompany("alice");
    [bob, bobCompany] = await signUpWithCompany("bobby");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  describe("clients", () => {
    it("creates, reads and updates a client, keeping the SIREN normalised", async () => {
      const created = await call("POST", `/companies/${aliceCompany}/clients`, alice, {
        kind: "business",
        name: "Atelier Martin SARL",
        siren: "200 000 008",
        city: "Lyon",
        email: "",
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ name: "Atelier Martin SARL", siren: "200000008", email: null });

      const id = created.json().id as string;
      const updated = await call("PATCH", `/companies/${aliceCompany}/clients/${id}`, alice, {
        city: "Paris",
      });
      expect(updated.json()).toMatchObject({
        city: "Paris",
        siren: "200000008",
        name: "Atelier Martin SARL",
      });

      const cleared = await call("PATCH", `/companies/${aliceCompany}/clients/${id}`, alice, { siren: "" });
      expect(cleared.json().siren).toBeNull();
      expect((await call("GET", `/companies/${aliceCompany}/clients/${id}`, alice)).json().city).toBe(
        "Paris",
      );
    });

    it("refuses a second active client with the same SIREN, and allows it once the first is archived", async () => {
      const body = { kind: "business", name: "Studio Nord", siren: "300000007" };
      const first = await call("POST", `/companies/${aliceCompany}/clients`, alice, body);
      expect(first.statusCode).toBe(201);
      expect((await call("POST", `/companies/${aliceCompany}/clients`, alice, body)).statusCode).toBe(409);

      const archived = await call(
        "POST",
        `/companies/${aliceCompany}/clients/${first.json().id}/archive`,
        alice,
      );
      expect(archived.json().archived).toBe(true);
      expect((await call("POST", `/companies/${aliceCompany}/clients`, alice, body)).statusCode).toBe(201);
      // Restoring the old one would make two: refused.
      const restore = await call(
        "POST",
        `/companies/${aliceCompany}/clients/${first.json().id}/restore`,
        alice,
      );
      expect(restore.statusCode).toBe(409);
    });

    it("the same SIREN is fine in another company", async () => {
      const res = await call("POST", `/companies/${bobCompany}/clients`, bob, {
        kind: "business",
        name: "Studio Nord",
        siren: "300000007",
      });
      expect(res.statusCode).toBe(201);
    });

    it("searches by any part of the name, literally, and pages without gaps or repeats", async () => {
      for (const name of ["Zeta 1", "Zeta 2", "Zeta 3", "Zeta 4", "Zeta 5", "100% Zeta_"]) {
        await call("POST", `/companies/${aliceCompany}/clients`, alice, { kind: "individual", name });
      }
      const seen: string[] = [];
      let cursor: string | null = "";
      while (cursor !== null) {
        const page = await call(
          "GET",
          `/companies/${aliceCompany}/clients?q=zeta&limit=2${cursor ? `&cursor=${cursor}` : ""}`,
          alice,
        );
        expect(page.statusCode).toBe(200);
        const body = page.json() as { items: { name: string }[]; nextCursor: string | null };
        seen.push(...body.items.map((c) => c.name));
        cursor = body.nextCursor;
      }
      expect(seen).toEqual(["100% Zeta_", "Zeta 1", "Zeta 2", "Zeta 3", "Zeta 4", "Zeta 5"]);

      // % and _ typed by the user are letters, not wildcards.
      const literal = await call(
        "GET",
        `/companies/${aliceCompany}/clients?q=${encodeURIComponent("0% z")}`,
        alice,
      );
      expect(literal.json().items.map((c: { name: string }) => c.name)).toEqual(["100% Zeta_"]);
    });

    it("lists archived clients apart from active ones", async () => {
      const active = await call("GET", `/companies/${aliceCompany}/clients?q=Studio Nord`, alice);
      const archived = await call(
        "GET",
        `/companies/${aliceCompany}/clients?q=Studio Nord&archived=true`,
        alice,
      );
      expect(active.json().items).toHaveLength(1);
      expect(archived.json().items).toHaveLength(1);
      expect(archived.json().items[0].archived).toBe(true);
    });

    it("refuses invalid input with field errors, and a tampered page link", async () => {
      const bad = await call("POST", `/companies/${aliceCompany}/clients`, alice, {
        kind: "business",
        name: "",
        email: "not-an-email",
      });
      expect(bad.statusCode).toBe(400);
      expect(
        bad
          .json()
          .issues.map((i: { field: string }) => i.field)
          .sort(),
      ).toEqual(["email", "name"]);

      const tampered = await call("GET", `/companies/${aliceCompany}/clients?cursor=bm90LWpzb24`, alice);
      expect(tampered.statusCode).toBe(400);
    });
  });

  describe("products", () => {
    it("creates, updates and archives a product, prices in cents", async () => {
      const created = await call("POST", `/companies/${aliceCompany}/products`, alice, {
        name: "Logo pack",
        unit: "pack",
        unitPriceMinor: 45_000,
        vatRateBp: 2000,
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ name: "Logo pack", unitPriceMinor: 45_000, vatRateBp: 2000 });

      const id = created.json().id as string;
      const updated = await call("PATCH", `/companies/${aliceCompany}/products/${id}`, alice, {
        unitPriceMinor: 50_000,
      });
      expect(updated.json()).toMatchObject({ unitPriceMinor: 50_000, name: "Logo pack" });

      const archived = await call("POST", `/companies/${aliceCompany}/products/${id}/archive`, alice);
      expect(archived.json().archived).toBe(true);
      const list = await call("GET", `/companies/${aliceCompany}/products`, alice);
      expect(list.json().items.map((p: { id: string }) => p.id)).not.toContain(id);
    });

    it("refuses a float price and a VAT rate above 100 %", async () => {
      const float = await call("POST", `/companies/${aliceCompany}/products`, alice, {
        name: "X",
        unitPriceMinor: 10.5,
        vatRateBp: 0,
      });
      expect(float.statusCode).toBe(400);
      const rate = await call("POST", `/companies/${aliceCompany}/products`, alice, {
        name: "X",
        unitPriceMinor: 100,
        vatRateBp: 20_000,
      });
      expect(rate.statusCode).toBe(400);
    });
  });

  describe("isolation between companies", () => {
    it("never shows, edits or archives another company's records, even with the right id", async () => {
      const mine = await call("POST", `/companies/${aliceCompany}/clients`, alice, {
        kind: "individual",
        name: "Private Person",
      });
      const id = mine.json().id as string;

      // Bob through his own company with Alice's client id: the row is invisible to him.
      expect((await call("GET", `/companies/${bobCompany}/clients/${id}`, bob)).statusCode).toBe(404);
      expect(
        (await call("PATCH", `/companies/${bobCompany}/clients/${id}`, bob, { name: "Hacked" })).statusCode,
      ).toBe(404);
      expect((await call("POST", `/companies/${bobCompany}/clients/${id}/archive`, bob)).statusCode).toBe(
        404,
      );
      // Bob through Alice's company: stopped at the door.
      expect((await call("GET", `/companies/${aliceCompany}/clients`, bob)).statusCode).toBe(403);
      expect((await call("GET", `/companies/${aliceCompany}/products`, bob)).statusCode).toBe(403);

      expect((await call("GET", `/companies/${aliceCompany}/clients/${id}`, alice)).json().name).toBe(
        "Private Person",
      );
    });

    it("requires a session, and rejects a malformed id", async () => {
      expect(
        (await app.inject({ method: "GET", url: `/api/v1/companies/${aliceCompany}/clients` })).statusCode,
      ).toBe(401);
      expect((await call("GET", `/companies/${aliceCompany}/clients/not-a-uuid`, alice)).statusCode).toBe(
        400,
      );
    });
  });
});
