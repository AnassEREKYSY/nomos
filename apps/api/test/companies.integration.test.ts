import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.factory.js";
import { runMigrations } from "../src/database/migrate.js";
import { createDatabase } from "../src/database/client.js";
import { seedReferenceData } from "../src/database/seed/seed.js";

/** Company setup end to end, with the API connected as the restricted role. Needs DATABASE_MIGRATION_URL. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

const SASU = {
  countryCode: "FR",
  legalFormCode: "sasu",
  legalName: "Studio Hadi",
  identifiers: { siren: "100 000 009", rcsCity: "Paris" },
  vatNumber: "FR44100000009",
  shareCapitalMinor: 100_000,
  addressLine1: "12 rue des Arts",
  postalCode: "75011",
  city: "Paris",
};

describe.skipIf(!ownerUrl)("companies (integration)", () => {
  let app: NestFastifyApplication;
  let testNumber = 0;
  let alice = "";
  let bob = "";

  beforeEach(() => {
    testNumber += 1;
  });

  const request = (method: "GET" | "POST", url: string, cookie: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      remoteAddress: `192.168.2.${testNumber}`,
      headers: { origin: ORIGIN, cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  async function signUp(name: string): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.9.0.${name.length}`,
      headers: { origin: ORIGIN },
      payload: { email: `${name}-${Date.now()}@studio.fr`, password: PASSWORD, fullName: name },
    });
    const match = /nomos_session=([^;]+)/.exec(String(res.headers["set-cookie"]));
    if (!match) throw new Error(`Sign-up failed: ${res.body}`);
    return `nomos_session=${match[1]}`;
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
    alice = await signUp("alice");
    bob = await signUp("bob");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("lists France first, then the countries that are coming soon", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/reference/countries" });
    expect(res.statusCode).toBe(200);
    const countries = res.json() as { code: string; isAvailable: boolean }[];
    expect(countries[0]).toMatchObject({ code: "FR", isAvailable: true });
    expect(
      countries
        .filter((c) => !c.isAvailable)
        .map((c) => c.code)
        .sort(),
    ).toEqual(["BE", "MA", "US"]);
  });

  it("lists the 7 French company types, and none for a country that is not ready", async () => {
    const fr = await app.inject({ method: "GET", url: "/api/v1/reference/countries/fr/legal-forms" });
    expect((fr.json() as { code: string }[]).map((f) => f.code)).toEqual([
      "micro",
      "ei",
      "eurl",
      "sarl",
      "sasu",
      "sas",
      "sa",
    ]);
    const be = await app.inject({ method: "GET", url: "/api/v1/reference/countries/BE/legal-forms" });
    expect(be.json()).toEqual([]);
  });

  it("creates a company with its owner in one step and lists it", async () => {
    const created = await request("POST", "/api/v1/companies", alice, SASU);
    expect(created.statusCode).toBe(201);
    expect(created.json().missingFields).toEqual([]);

    const list = await request("GET", "/api/v1/companies", alice);
    expect(list.json()).toEqual([
      expect.objectContaining({
        id: created.json().id,
        legalName: "Studio Hadi",
        legalFormCode: "sasu",
        currency: "EUR",
        role: "owner",
      }),
    ]);
  });

  it("says which legal details are still missing, without blocking onboarding", async () => {
    const res = await request("POST", "/api/v1/companies", alice, {
      countryCode: "FR",
      legalFormCode: "sasu",
      legalName: "Half Done",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().missingFields.sort()).toEqual([
      "address",
      "rcsCity",
      "shareCapital",
      "siren",
      "vatNumber",
    ]);
  });

  it("refuses a country that is not available and an unknown company type", async () => {
    expect(
      (await request("POST", "/api/v1/companies", alice, { ...SASU, countryCode: "BE" })).statusCode,
    ).toBe(400);
    expect(
      (await request("POST", "/api/v1/companies", alice, { ...SASU, legalFormCode: "llc" })).statusCode,
    ).toBe(400);
  });

  it("refuses an invalid SIREN", async () => {
    const res = await request("POST", "/api/v1/companies", alice, {
      ...SASU,
      identifiers: { siren: "123456789" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("serves the rules in force to members, and nothing to anyone else", async () => {
    const created = await request("POST", "/api/v1/companies", alice, { ...SASU, legalFormCode: "micro" });
    const id = created.json().id as string;

    const mine = await request("GET", `/api/v1/companies/${id}/rules`, alice);
    expect(mine.statusCode).toBe(200);
    expect(mine.json().vat.charged).toBe(false);
    expect(mine.json().mentions.map((m: { key: string }) => m.key)).toContain("vat_exemption");

    const theirs = await request("GET", `/api/v1/companies/${id}/rules`, bob);
    expect(theirs.statusCode).toBe(403);
    expect((await request("GET", "/api/v1/companies", bob)).json()).toEqual([]);

    const malformed = await request("GET", "/api/v1/companies/not-a-uuid/rules", alice);
    expect(malformed.statusCode).toBe(403);
    expect(malformed.json().message).toBe(theirs.json().message);
  });

  it("requires a session for companies and the SIREN lookup", async () => {
    expect((await app.inject({ method: "GET", url: "/api/v1/companies" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/v1/reference/siren/100000009" })).statusCode).toBe(
      401,
    );
  });

  it("pre-fills from the national register, and answers 404 when it has nothing", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(registerAnswer("100000009", "STUDIO HADI"));
    const found = await request("GET", "/api/v1/reference/siren/100000009", alice);
    expect(found.json()).toEqual({
      siren: "100000009",
      legalName: "STUDIO HADI",
      addressLine1: "12 RUE DES ARTS",
      postalCode: "75011",
      city: "PARIS",
    });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ results: [] }), { status: 200 }));
    const missing = await request("GET", "/api/v1/reference/siren/200000008", alice);
    expect(missing.statusCode).toBe(404);
    fetchMock.mockRestore();
  });

  it("never remembers a register failure as an answer", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("busy", { status: 429 }))
      .mockResolvedValueOnce(registerAnswer("300000007", "ATELIER LUMEN"));
    const first = await request("GET", "/api/v1/reference/siren/300000007", alice);
    expect(first.statusCode).toBe(503);
    const second = await request("GET", "/api/v1/reference/siren/300000007", alice);
    expect(second.statusCode).toBe(200);
    expect(second.json().legalName).toBe("ATELIER LUMEN");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockRestore();
  });

  it("caps register lookups per account, so signing in again gives no new allowance", async () => {
    const email = `carol-${Date.now()}@studio.fr`;
    const account = { email, password: PASSWORD };
    const signUpRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: "10.9.1.1",
      headers: { origin: ORIGIN },
      payload: { ...account, fullName: "Carol" },
    });
    const sessions = [cookieOf(signUpRes.headers["set-cookie"])];
    for (const n of [2, 3]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/sign-in",
        remoteAddress: `10.9.1.${n}`,
        headers: { origin: ORIGIN },
        payload: account,
      });
      sessions.push(cookieOf(res.headers["set-cookie"]));
    }
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(registerAnswer("400000006", "MAISON CAROL"));

    // Three sessions, each under its own 20-a-minute limit: 50 answers, then the account is out for the day.
    const statuses: number[] = [];
    for (let i = 0; i < 51; i += 1) {
      const res = await request(
        "GET",
        "/api/v1/reference/siren/400000006",
        sessions[Math.floor(i / 17)] as string,
      );
      statuses.push(res.statusCode);
    }
    expect(statuses.slice(0, 50).every((status) => status === 200)).toBe(true);
    expect(statuses[50]).toBe(429);
    const refused = await request("GET", "/api/v1/reference/siren/400000006", sessions[2] as string);
    expect(refused.json().message).toMatch(/Fill in the details by hand/);

    // Another account is not affected.
    expect((await request("GET", "/api/v1/reference/siren/400000006", alice)).statusCode).toBe(200);
    fetchMock.mockRestore();
  });
});

function cookieOf(header: unknown): string {
  const match = /nomos_session=([^;]+)/.exec(String(header));
  if (!match) throw new Error("No session cookie");
  return `nomos_session=${match[1]}`;
}

function registerAnswer(siren: string, name: string): Response {
  return new Response(
    JSON.stringify({
      results: [
        {
          siren,
          nom_raison_sociale: name,
          siege: {
            numero_voie: "12",
            type_voie: "RUE",
            libelle_voie: "DES ARTS",
            code_postal: "75011",
            libelle_commune: "PARIS",
          },
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}
