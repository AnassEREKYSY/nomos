// End-to-end check of a running stack, as a user would go through it: sign up, set up a company, invoice a
// client, issue, download the PDF. Run against the published ports:
//   WEB=http://127.0.0.1:3100 API=http://127.0.0.1:4100 ORIGIN=http://localhost:3100 node load/smoke.mjs
// Prints the session cookie on the last line for the load test.
const WEB = process.env.WEB ?? "http://127.0.0.1:3100";
const API = process.env.API ?? "http://127.0.0.1:4100";
const ORIGIN = process.env.ORIGIN ?? WEB;
let cookie = "";

async function call(method, path, body) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN, cookie, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  return res;
}

async function expectStatus(res, status, what) {
  if (res.status !== status)
    throw new Error(`${what}: expected ${status}, got ${res.status} ${await res.text()}`);
  return res;
}

const page = await fetch(`${WEB}/sign-in`);
await expectStatus(page, 200, "sign-in page");
if (!/Welcome back/.test(await page.text())) throw new Error("sign-in page: unexpected content");
if (!page.headers.get("content-security-policy")?.includes("nonce-"))
  throw new Error("sign-in page: no CSP nonce");

await expectStatus(
  await call("POST", "/auth/sign-up", {
    email: `smoke-${Date.now()}@nomos.test`,
    password: "correct horse battery staple",
    fullName: "Smoke Test",
  }),
  201,
  "sign-up",
);
if (!cookie.startsWith("__Host-nomos_session="))
  throw new Error(`sign-up: expected the __Host- cookie, got ${cookie.split("=")[0]}`);

const company = await (
  await expectStatus(
    await call("POST", "/companies", {
      countryCode: "FR",
      legalFormCode: "sasu",
      legalName: "Studio Fumée",
      identifiers: { siren: "100000009", rcsCity: "Lyon" },
      vatNumber: "FR32100000009",
      shareCapitalMinor: 100_000,
      addressLine1: "1 rue de la Paix",
      postalCode: "69001",
      city: "Lyon",
    }),
    201,
    "company",
  )
).json();
const client = await (
  await expectStatus(
    await call("POST", `/companies/${company.id}/clients`, {
      kind: "business",
      name: "Łukasz Żółć Ateliér",
      siren: "732829320",
      addressLine1: "4 quai Saint-Antoine",
      postalCode: "69002",
      city: "Lyon",
    }),
    201,
    "client",
  )
).json();
const draft = await (
  await expectStatus(
    await call("POST", `/companies/${company.id}/invoices`, {
      clientId: client.id,
      operationCategory: "services",
      lines: [{ description: "Identité visuelle", quantity: "1", unitPriceMinor: 120_000, vatRateBp: 2000 }],
    }),
    201,
    "invoice draft",
  )
).json();
const issued = await (
  await expectStatus(await call("POST", `/companies/${company.id}/invoices/${draft.id}/issue`), 200, "issue")
).json();
if (issued.totalMinor !== 144_000 || !/^F-\d{4}-00001$/.test(issued.number)) {
  throw new Error(`issue: unexpected ${issued.number} ${issued.totalMinor}`);
}
const pdf = await expectStatus(
  await call("GET", `/companies/${company.id}/invoices/${draft.id}/pdf`),
  200,
  "pdf",
);
const bytes = Buffer.from(await pdf.arrayBuffer());
if (bytes.subarray(0, 5).toString() !== "%PDF-" || bytes.length < 5_000) throw new Error("pdf: not a PDF");

console.log(`smoke ok: ${issued.number}, ${bytes.length} byte PDF`);
console.log(JSON.stringify({ cookie, companyId: company.id, invoiceId: draft.id }));
