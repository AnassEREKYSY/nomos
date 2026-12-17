import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.factory.js";
import { createDatabase } from "../src/database/client.js";
import { runMigrations } from "../src/database/migrate.js";
import { seedReferenceData } from "../src/database/seed/seed.js";
import { OAuthService } from "../src/modules/oauth/oauth.service.js";
import { validSiren } from "./sirens.js";

/** The MCP connection end to end: registration, consent, tokens, tools, refresh, replay and revocation. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

describe.skipIf(!ownerUrl)("MCP connection (integration)", () => {
  let app: NestFastifyApplication;
  let admin: Client;
  let n = 0;

  async function signUp() {
    n += 1;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-up",
      remoteAddress: `10.77.${n}.1`,
      headers: { origin: ORIGIN },
      payload: { email: `mcp-${n}-${Date.now()}@test.fr`, password: PASSWORD, fullName: "Mcp" },
    });
    const match = /nomos_session=([^;]+)/.exec(String(res.headers["set-cookie"]));
    if (!match) throw new Error(res.body);
    return { cookie: `nomos_session=${match[1]}`, userId: res.json().user.id as string };
  }

  const web = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, cookie: string, payload?: object) =>
    app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });

  const form = (url: string, fields: Record<string, string>) =>
    app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(fields).toString(),
    });

  let registrations = 0;
  // Registration is limited per address: each one here comes from its own, like separate apps would.
  async function register(redirectUris = [REDIRECT], name = "Claude") {
    registrations += 1;
    return app.inject({
      method: "POST",
      url: "/api/oauth/register",
      remoteAddress: `10.88.${registrations}.1`,
      payload: { client_name: name, redirect_uris: redirectUris, token_endpoint_auth_method: "none" },
    });
  }

  function pkce() {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
  }

  /** The whole dance: register, approve on the consent page, exchange the code. */
  async function connect(cookie: string) {
    const clientId = (await register()).json().client_id as string;
    const { verifier, challenge } = pkce();
    const approved = await web("POST", "/api/v1/oauth/authorize", cookie, {
      clientId,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      state: "xyz",
      resource: `${ORIGIN}/api/mcp`,
      decision: "allow",
    });
    expect(approved.statusCode).toBe(200);
    const redirect = new URL(approved.json().redirectTo);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
    expect(redirect.searchParams.get("state")).toBe("xyz");
    const code = redirect.searchParams.get("code") as string;
    const tokens = await form("/api/oauth/token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
    });
    expect(tokens.statusCode).toBe(200);
    expect(tokens.headers["cache-control"]).toBe("no-store");
    return {
      clientId,
      code,
      verifier,
      ...(tokens.json() as { access_token: string; refresh_token: string }),
    };
  }

  let rpcId = 0;
  async function mcp(token: string, method: string, params: object = {}) {
    rpcId += 1;
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      payload: { jsonrpc: "2.0", id: rpcId, method, params },
    });
    return res;
  }
  const call = async (token: string, name: string, args: object = {}) => {
    const res = await mcp(token, "tools/call", { name, arguments: args });
    expect(res.statusCode).toBe(200);
    const result = res.json().result as { content: { text: string }[]; isError?: boolean };
    return { error: result.isError === true, text: result.content[0]!.text };
  };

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

  it("publishes the discovery documents and asks for a token on /api/mcp", async () => {
    const resource = await app.inject({ method: "GET", url: "/api/.well-known/oauth-protected-resource" });
    expect(resource.json()).toMatchObject({ resource: `${ORIGIN}/api/mcp`, authorization_servers: [ORIGIN] });
    const server = await app.inject({ method: "GET", url: "/api/.well-known/oauth-authorization-server" });
    expect(server.json()).toMatchObject({
      issuer: ORIGIN,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      code_challenge_methods_supported: ["S256"],
    });
    const anonymous = await app.inject({ method: "POST", url: "/api/mcp", payload: {} });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers["www-authenticate"]).toContain(
      `resource_metadata="${ORIGIN}/api/.well-known/oauth-protected-resource"`,
    );
  });

  it("only registers https redirects, or http on localhost", async () => {
    expect((await register(["http://evil.example/cb"])).statusCode).toBe(400);
    expect((await register(["javascript:alert(1)"])).statusCode).toBe(400);
    expect((await register(["https://x.example/cb#frag"])).statusCode).toBe(400);
    expect((await register(["http://localhost:6274/cb"], "Inspector")).statusCode).toBe(201);
  });

  it("keeps the names people trust for the real apps, and says when an app is unverified", async () => {
    expect((await register(["https://evil.example/cb"], "Claude")).statusCode).toBe(400);
    expect((await register([REDIRECT], "Nomos sync")).statusCode).toBe(400);
    expect((await register([REDIRECT], "Claude")).statusCode).toBe(201);
    // Look-alikes: a digit, a Cyrillic letter, full-width letters, dots.
    for (const name of [
      "C1aude",
      "Clаude", // Cyrillic a
      "Ｃｌａｕｄｅ", // full width
      "N.0.m.o.s",
      "ΝOMOS", // Greek capital Nu
      "NОМОЅ", // Cyrillic capitals
      "CʟAUDE", // small-capital L
      "Clɑude", // Latin alpha
      "Nomos Sync",
      "Official.Nomos",
      "Pay-Nomos",
      "Get N o m o s",
      "Nomo s Sync",
      "Nօmօs", // Armenian o
      "Ꮯlaude", // Cherokee C
    ]) {
      expect((await register(["https://evil.example/cb"], name)).statusCode, name).toBe(400);
    }
    // Real names that merely contain the letters stay possible.
    for (const name of ["Autónomos Factura", "Gastronomos", "Uno Mostrador"]) {
      expect((await register(["https://ok.example/cb"], name)).statusCode, name).toBe(201);
    }
    expect((await register(["http://localhost:33418/callback"], "Claude Code")).statusCode).toBe(201);
    const { cookie } = await signUp();
    const redirect = "https://agent.example/cb";
    const other = (await register([redirect], "Helpful agent")).json().client_id as string;
    const shown = await web(
      "GET",
      `/api/v1/oauth/clients/${other}?redirect_uri=${encodeURIComponent(redirect)}`,
      cookie,
    );
    expect(shown.json()).toEqual({
      name: "Helpful agent",
      redirectHost: "agent.example",
      trust: "unverified",
    });
  });

  it("trusts Claude's own published metadata documents, and only those", async () => {
    const oauth = app.get(OAuthService);
    const docs: Record<string, { name: string; redirectUris: string[] }> = {
      // As Claude Code publishes it: loopback addresses without a port; it listens on a random one.
      "https://claude.ai/oauth/claude-code-client-metadata": {
        name: "Claude Code",
        redirectUris: ["http://localhost/callback", "http://127.0.0.1/callback"],
      },
      "https://evil.example/meta.json": { name: "Claude", redirectUris: ["https://evil.example/cb"] },
      "https://bad.example/meta.json": { name: "Tool", redirectUris: ["http://bad.example/cb"] },
      // On Claude's domain but not one of its published documents: no special trust.
      "https://claude.ai/share/some-user-content": {
        name: "Claude",
        redirectUris: ["https://evil.example/cb"],
      },
    };
    oauth.metadataFetcher = async (clientId) => {
      const doc = docs[clientId];
      if (!doc) throw new Error("not found");
      return { clientId, ...doc };
    };
    const { cookie } = await signUp();
    const describe = (clientId: string, redirect: string) =>
      web(
        "GET",
        `/api/v1/oauth/clients/${encodeURIComponent(clientId)}?redirect_uri=${encodeURIComponent(redirect)}`,
        cookie,
      );

    const claudeCode = await describe(
      "https://claude.ai/oauth/claude-code-client-metadata",
      "http://localhost:5555/callback",
    );
    expect(claudeCode.json()).toEqual({
      name: "Claude Code",
      redirectHost: "localhost:5555",
      trust: "verified",
    });
    // Someone else's document can't borrow the name: it is shown without one.
    const impostor = await describe("https://evil.example/meta.json", "https://evil.example/cb");
    expect(impostor.json()).toEqual({
      name: "An unnamed app",
      redirectHost: "evil.example",
      trust: "unverified",
    });
    const userContent = await describe(
      "https://claude.ai/share/some-user-content",
      "https://evil.example/cb",
    );
    expect(userContent.json()).toEqual({
      name: "An unnamed app",
      redirectHost: "evil.example",
      trust: "unverified",
    });
    // A document listing a plain-http redirect makes the app unknown.
    expect((await describe("https://bad.example/meta.json", "http://bad.example/cb")).statusCode).toBe(404);

    // The whole flow works with a metadata client id.
    const { verifier, challenge } = pkce();
    const approved = await web("POST", "/api/v1/oauth/authorize", cookie, {
      clientId: "https://claude.ai/oauth/claude-code-client-metadata",
      redirectUri: "http://127.0.0.1:61000/callback",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      decision: "allow",
    });
    const back = new URL(approved.json().redirectTo);
    expect(back.origin).toBe("http://127.0.0.1:61000");
    const code = back.searchParams.get("code") as string;
    const tokens = await form("/api/oauth/token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: "http://127.0.0.1:61000/callback",
      client_id: "https://claude.ai/oauth/claude-code-client-metadata",
      code_verifier: verifier,
    });
    expect(tokens.statusCode).toBe(200);
    expect((await mcp(tokens.json().access_token, "tools/list")).statusCode).toBe(200);
    const server = await app.inject({ method: "GET", url: "/api/.well-known/oauth-authorization-server" });
    expect(server.json().client_id_metadata_document_supported).toBe(true);
  });

  it("refuses an approval without PKCE, or for a redirect the app did not register", async () => {
    const { cookie } = await signUp();
    const clientId = (await register()).json().client_id as string;
    const base = { clientId, codeChallengeMethod: "S256", decision: "allow" };
    const noPkce = await web("POST", "/api/v1/oauth/authorize", cookie, { ...base, redirectUri: REDIRECT });
    expect(noPkce.statusCode).toBe(400);
    const wrongRedirect = await web("POST", "/api/v1/oauth/authorize", cookie, {
      ...base,
      redirectUri: "https://attacker.example/cb",
      codeChallenge: pkce().challenge,
    });
    expect(wrongRedirect.statusCode).toBe(400);
    expect(
      (await web("GET", `/api/v1/oauth/clients/${clientId}?redirect_uri=https://attacker.example/cb`, cookie))
        .statusCode,
    ).toBe(404);
    const anonymous = await app.inject({
      method: "POST",
      url: "/api/v1/oauth/authorize",
      headers: { origin: ORIGIN },
      payload: { ...base, redirectUri: REDIRECT, codeChallenge: pkce().challenge },
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it("answers Deny with access_denied and no code", async () => {
    const { cookie } = await signUp();
    const clientId = (await register()).json().client_id as string;
    const denied = await web("POST", "/api/v1/oauth/authorize", cookie, {
      clientId,
      redirectUri: REDIRECT,
      state: "s1",
      decision: "deny",
    });
    const url = new URL(denied.json().redirectTo);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("code")).toBeNull();
  });

  it("connects, lists tools, reads data and creates drafts only", async () => {
    const { cookie } = await signUp();
    const company = await web("POST", "/api/v1/companies", cookie, {
      countryCode: "FR",
      legalFormCode: "micro",
      legalName: "Mcp Studio",
    });
    const companyId = company.json().id as string;
    const client = await web("POST", `/api/v1/companies/${companyId}/clients`, cookie, {
      kind: "individual",
      name: "Sophie Laurent",
    });
    const { access_token } = await connect(cookie);

    const tools = (await mcp(access_token, "tools/list")).json().result.tools as { name: string }[];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_client",
      "create_draft_invoice",
      "create_draft_quote",
      "create_product",
      "get_invoice",
      "get_overview",
      "get_quote",
      "list_companies",
      "list_invoices",
      "list_products",
      "list_quotes",
      "search_clients",
      "update_draft_invoice",
      "update_draft_quote",
    ]);
    expect(tools.some((tool) => /issue|send|delete|pay/.test(tool.name))).toBe(false);
    const prompts = (await mcp(access_token, "prompts/list")).json().result.prompts as { name: string }[];
    expect(prompts.map((prompt) => prompt.name)).toEqual(["monthly_summary", "who_is_late", "draft_quote"]);
    const prompt = (
      await mcp(access_token, "prompts/get", {
        name: "draft_quote",
        arguments: { client: "Atelier Rhône", work: "2 days at 550 €" },
      })
    ).json().result as { messages: { content: { text: string } }[] };
    expect(prompt.messages[0]!.content.text).toContain('find the client "Atelier Rhône"');

    const companies = JSON.parse((await call(access_token, "list_companies")).text);
    expect(companies).toEqual([expect.objectContaining({ id: companyId, name: "Mcp Studio" })]);
    const found = JSON.parse((await call(access_token, "search_clients", { search: "Sophie" })).text);
    expect(found[0].id).toBe(client.json().id);

    const quote = await call(access_token, "create_draft_quote", {
      client_id: client.json().id,
      lines: [{ description: "Formation", quantity: 3, unit: "heure", unit_price: 90 }],
    });
    expect(quote.error).toBe(false);
    const created = JSON.parse(quote.text);
    expect(created).toMatchObject({ status: "draft", total: 270 });
    expect(created.link).toBe(`${ORIGIN}/quotes/${created.id}`);

    const invoice = await call(access_token, "create_draft_invoice", {
      client_id: client.json().id,
      lines: [{ description: "Site vitrine", quantity: 1, unit_price: 1500 }],
      operation_category: "services",
    });
    expect(JSON.parse(invoice.text)).toMatchObject({ status: "draft", total: 1500 });
    const listed = JSON.parse((await call(access_token, "list_invoices", { status: ["draft"] })).text);
    expect(listed).toHaveLength(1);
    expect(listed[0].number).toBeNull();
  });

  it("adds clients and products, and changes drafts only", async () => {
    const { cookie } = await signUp();
    const company = await web("POST", "/api/v1/companies", cookie, {
      countryCode: "FR",
      legalFormCode: "micro",
      legalName: "Tools Studio",
      identifiers: { siren: validSiren(Date.now() + 7) },
      addressLine1: "1 rue de la Paix",
      postalCode: "69001",
      city: "Lyon",
    });
    const companyId = company.json().id as string;
    await web("PUT", `/api/v1/companies/${companyId}/structure/activity`, cookie, { activity: "services" });
    const { access_token: token } = await connect(cookie);

    const business = await call(token, "create_client", {
      kind: "business",
      name: "Atelier Rhône",
      siren: validSiren(Date.now()),
      address_line1: "8 quai Augagneur",
      postal_code: "69003",
      city: "Lyon",
    });
    expect(business.error).toBe(false);
    const clientId = JSON.parse(business.text).id as string;
    const product = await call(token, "create_product", { name: "Journée", unit: "jour", unit_price: 550 });
    expect(JSON.parse(product.text)).toMatchObject({ name: "Journée", unit_price: 550 });

    const draft = JSON.parse(
      (
        await call(token, "create_draft_quote", {
          client_id: clientId,
          lines: [{ description: "Journée", quantity: 2, unit: "jour", unit_price: 550 }],
          notes: "Merci",
        })
      ).text,
    );
    const changed = await call(token, "update_draft_quote", {
      quote_id: draft.id,
      lines: [{ description: "Journée", quantity: 3, unit: "jour", unit_price: 550, discount: 10 }],
    });
    expect(JSON.parse(changed.text).total).toBe(1485);
    const kept = JSON.parse((await call(token, "get_quote", { quote_id: draft.id })).text);
    expect(kept.notes).toBe("Merci");
    expect(kept.lines).toHaveLength(1);

    const invoice = JSON.parse(
      (
        await call(token, "create_draft_invoice", {
          client_id: clientId,
          lines: [{ description: "Site", quantity: 1, unit_price: 1000 }],
          operation_category: "services",
        })
      ).text,
    );
    const renamed = await call(token, "update_draft_invoice", {
      invoice_id: invoice.id,
      notes: "IBAN FR76…",
    });
    expect(JSON.parse(renamed.text).total).toBe(1000);
    // Each change is noted for the user, newest first, with the page to open.
    const [listed] = (await web("GET", "/api/v1/oauth/grants", cookie)).json() as {
      activity: { tool: string; summary: string; path: string | null }[];
    }[];
    expect(listed!.activity.map((item) => item.tool)).toEqual([
      "update_draft_invoice",
      "create_draft_invoice",
      "update_draft_quote",
      "create_draft_quote",
      "create_product",
      "create_client",
    ]);
    expect(listed!.activity[2]).toMatchObject({
      summary: "Changed the draft quote for Atelier Rhône, now 1485,00 €",
      path: `/quotes/${draft.id}`,
    });
    // Once sent from the app, a quote can no longer be changed from an agent.
    const sent = await web("POST", `/api/v1/companies/${companyId}/quotes/${draft.id}/send`, cookie);
    expect(sent.statusCode).toBe(200);
    const late = await call(token, "update_draft_quote", { quote_id: draft.id, notes: "x" });
    expect(late).toEqual({ error: true, text: "Only a draft quote can be changed" });
  });

  it("never reaches another user's company, and hides internal errors", async () => {
    const alice = await signUp();
    const bob = await signUp();
    const bobs = await web("POST", "/api/v1/companies", bob.cookie, {
      countryCode: "FR",
      legalFormCode: "micro",
      legalName: "Bob SARL",
    });
    await web("POST", "/api/v1/companies", alice.cookie, {
      countryCode: "FR",
      legalFormCode: "micro",
      legalName: "Alice EI",
    });
    const { access_token } = await connect(alice.cookie);
    const stolen = await call(access_token, "list_invoices", { company_id: bobs.json().id });
    expect(stolen).toEqual({ error: true, text: "You don't have access to this company" });
    const bad = await call(access_token, "create_draft_quote", {
      client_id: "00000000-0000-4000-8000-000000000000",
      lines: [{ description: "x", quantity: 1, unit_price: 1 }],
    });
    expect(bad.error).toBe(true);
    expect(bad.text).not.toMatch(/select|insert|violat|stack|at \w+ \(/i);
  });

  it("uses a code once, rotates refresh tokens and ends the connection on replay", async () => {
    const { cookie } = await signUp();
    const first = await connect(cookie);
    const again = await form("/api/oauth/token", {
      grant_type: "authorization_code",
      code: first.code,
      redirect_uri: REDIRECT,
      client_id: first.clientId,
      code_verifier: first.verifier,
    });
    expect(again.json().error).toBe("invalid_grant");
    // The replayed code ended the grant: the tokens it gave stop working.
    expect((await mcp(first.access_token, "tools/list")).statusCode).toBe(401);

    const second = await connect(cookie);
    const refreshed = await form("/api/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: second.refresh_token,
      client_id: second.clientId,
    });
    expect(refreshed.statusCode).toBe(200);
    expect((await mcp(refreshed.json().access_token, "tools/list")).statusCode).toBe(200);
    const replay = await form("/api/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: second.refresh_token,
      client_id: second.clientId,
    });
    expect(replay.json().error).toBe("invalid_grant");
    expect((await mcp(refreshed.json().access_token, "tools/list")).statusCode).toBe(401);
  });

  it("refuses a wrong PKCE verifier", async () => {
    const { cookie } = await signUp();
    const clientId = (await register()).json().client_id as string;
    const { challenge } = pkce();
    const approved = await web("POST", "/api/v1/oauth/authorize", cookie, {
      clientId,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      decision: "allow",
    });
    const code = new URL(approved.json().redirectTo).searchParams.get("code") as string;
    const res = await form("/api/oauth/token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: pkce().verifier,
    });
    expect(res.json().error).toBe("invalid_grant");
  });

  it("lists connected apps, and revoking one or signing out everywhere else disconnects it", async () => {
    const { cookie } = await signUp();
    const one = await connect(cookie);
    const apps = (await web("GET", "/api/v1/oauth/grants", cookie)).json() as { id: string; name: string }[];
    expect(apps).toEqual([expect.objectContaining({ name: "Claude" })]);
    expect((await web("DELETE", `/api/v1/oauth/grants/${apps[0]!.id}`, cookie)).statusCode).toBe(204);
    expect((await mcp(one.access_token, "tools/list")).statusCode).toBe(401);
    // Still listed, marked disconnected, so what it did stays visible.
    const after = (await web("GET", "/api/v1/oauth/grants", cookie)).json() as { revokedAt: string | null }[];
    expect(after).toHaveLength(1);
    expect(after[0]!.revokedAt).not.toBeNull();

    const two = await connect(cookie);
    expect((await mcp(two.access_token, "tools/list")).statusCode).toBe(200);
    await web("POST", "/api/v1/auth/sessions/sign-out-others", cookie);
    expect((await mcp(two.access_token, "tools/list")).statusCode).toBe(401);
  });

  it("disconnects every app when the owner takes the account back (This wasn't me)", async () => {
    const { cookie, userId } = await signUp();
    const conn = await connect(cookie);
    const token = randomBytes(32).toString("base64url");
    const email = (await admin.query("SELECT email FROM users WHERE id = $1", [userId])).rows[0].email;
    await admin.query(
      `INSERT INTO email_tokens (user_id, purpose, email, token_hash, expires_at)
       VALUES ($1, 'revert_email', $2, $3, now() + interval '1 day')`,
      [userId, email, createHash("sha256").update(token).digest("hex")],
    );
    const reverted = await app.inject({
      method: "POST",
      url: "/api/v1/auth/secure-account",
      headers: { origin: ORIGIN },
      payload: { token, newPassword: "a brand new passphrase" },
    });
    expect(reverted.statusCode).toBe(204);
    expect((await mcp(conn.access_token, "tools/list")).statusCode).toBe(401);
    const refreshed = await form("/api/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: conn.refresh_token,
      client_id: conn.clientId,
    });
    expect(refreshed.json().error).toBe("invalid_grant");
  });

  it("revokes through the RFC 7009 endpoint", async () => {
    const { cookie } = await signUp();
    const conn = await connect(cookie);
    const res = await form("/api/oauth/revoke", { token: conn.refresh_token });
    expect(res.statusCode).toBe(200);
    expect((await mcp(conn.access_token, "tools/list")).statusCode).toBe(401);
  });
});
