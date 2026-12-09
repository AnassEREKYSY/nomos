// Fills a separate "Démo" company with a little sample data, so you can see Nomos with something in it. Your own
// companies are never touched: issued invoices are permanent, so the samples get a company of their own.
//   node load/demo.mjs you@example.com
// It asks for your password without showing it, and sends it only to the site below.
// SITE=http://127.0.0.1:3000 to run it against a local stack.
import { createInterface } from "node:readline";

const SITE = (process.env.SITE ?? "https://nomos.anasserekysy.com").replace(/\/$/, "");
const email = process.argv[2];
if (!email) {
  console.error("Usage: node load/demo.mjs you@example.com");
  process.exit(1);
}

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (text) => {
      if (text.startsWith(question)) process.stdout.write(question);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

let cookie = "";
async function call(method, path, body, expected = [200, 201, 204]) {
  const res = await fetch(`${SITE}/api/v1${path}`, {
    method,
    headers: { origin: SITE, cookie, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  if (!expected.includes(res.status)) {
    throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  return res.status === 204 ? null : res.json();
}

/** A SIREN that passes the Luhn check, from a number. */
function siren(seed) {
  const body = String(10_000_000 + (seed % 89_999_999));
  for (let check = 0; check <= 9; check++) {
    const digits = body + check;
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      let d = Number(digits[8 - i]);
      if (i % 2 === 1 && (d *= 2) > 9) d -= 9;
      sum += d;
    }
    if (sum % 10 === 0) return digits;
  }
  throw new Error("unreachable");
}
const vatNumberOf = (s) => `FR${String((12 + 3 * (Number(s) % 97)) % 97).padStart(2, "0")}${s}`;

const password = await askHidden("Password: ");
await call("POST", "/auth/sign-in", { email, password });
console.log("Signed in.");

const existing = await call("GET", "/companies");
if (existing.some((c) => c.legalName === "Démo Studio")) {
  console.log('A "Démo Studio" company already exists: nothing to do. Switch to it in the app.');
  process.exit(0);
}

const seed = Date.now() % 80_000_000;
const own = siren(seed);
const company = await call("POST", "/companies", {
  countryCode: "FR",
  legalFormCode: "sasu",
  legalName: "Démo Studio",
  identifiers: { siren: own, rcsCity: "Lyon" },
  vatNumber: vatNumberOf(own),
  shareCapitalMinor: 100_000,
  addressLine1: "12 rue de la République",
  postalCode: "69002",
  city: "Lyon",
});
const c = `/companies/${company.id}`;
await call("PUT", `${c}/structure/activity`, { activity: "services" });
console.log('Created the company "Démo Studio".');

const clients = [];
for (const [i, client] of [
  { name: "Atelier Rhône", city: "Lyon", postalCode: "69003", addressLine1: "8 quai Augagneur" },
  {
    name: "Boulangerie Martin",
    city: "Villeurbanne",
    postalCode: "69100",
    addressLine1: "3 cours Émile Zola",
  },
  { name: "Cabinet Duval Avocats", city: "Paris", postalCode: "75009", addressLine1: "21 rue de Châteaudun" },
].entries()) {
  const s = siren(seed + 1000 + i);
  clients.push(
    await call("POST", `${c}/clients`, {
      kind: "business",
      ...client,
      siren: s,
      vatNumber: vatNumberOf(s),
      email: `contact@${client.name.toLowerCase().replace(/[^a-z]/g, "")}.example`,
    }),
  );
}
clients.push(
  await call("POST", `${c}/clients`, {
    kind: "individual",
    name: "Sophie Laurent",
    addressLine1: "5 place Bellecour",
    postalCode: "69002",
    city: "Lyon",
  }),
);
console.log(`Added ${clients.length} clients.`);

const products = [
  { name: "Site vitrine", unit: "forfait", unitPriceMinor: 250_000, vatRateBp: 2000 },
  { name: "Journée de développement", unit: "jour", unitPriceMinor: 55_000, vatRateBp: 2000 },
  { name: "Maintenance mensuelle", unit: "mois", unitPriceMinor: 15_000, vatRateBp: 2000 },
  { name: "Formation", unit: "heure", unitPriceMinor: 9_000, vatRateBp: 2000 },
];
for (const product of products) await call("POST", `${c}/products`, product);
console.log(`Added ${products.length} products.`);

const line = (p, quantity) => ({
  description: p.name,
  quantity: String(quantity),
  unit: p.unit,
  unitPriceMinor: p.unitPriceMinor,
  vatRateBp: p.vatRateBp,
});
const [site, day, maintenance, training] = products;
const today = new Date().toISOString().slice(0, 10);

async function invoice(client, lines, { issue = true, termDays = 30, paid = 0 } = {}) {
  const draft = await call("POST", `${c}/invoices`, {
    clientId: client.id,
    operationCategory: "services",
    paymentTermDays: termDays,
    lines,
  });
  if (!issue) return draft;
  const issued = await call("POST", `${c}/invoices/${draft.id}/issue`);
  if (paid > 0) {
    await call("POST", `${c}/invoices/${draft.id}/payments`, {
      amountMinor: Math.round(issued.totalMinor * paid),
      paidOn: today,
      method: "bank_transfer",
      reference: `VIR ${issued.number}`,
    });
  }
  return issued;
}

await invoice(clients[0], [line(site, 1), line(maintenance, 3)], { paid: 1 });
await invoice(clients[1], [line(day, 4)], { paid: 0.5 });
await invoice(clients[2], [line(training, 12), line(day, 2)]);
await invoice(clients[3], [line(training, 3)], { termDays: 0 });
await invoice(clients[0], [line(maintenance, 6)], { issue: false });
console.log("Added 5 invoices: paid, half paid, waiting, due today (overdue tomorrow), and a draft.");

async function quote(client, lines) {
  return call("POST", `${c}/quotes`, { clientId: client.id, validityDays: 30, lines });
}
await quote(clients[1], [line(site, 1)]);
const sent = await quote(clients[2], [line(day, 10)]);
await call("POST", `${c}/quotes/${sent.id}/send`);
const accepted = await quote(clients[0], [line(site, 1), line(training, 6)]);
await call("POST", `${c}/quotes/${accepted.id}/send`);
await call("POST", `${c}/quotes/${accepted.id}/decision`, { decision: "accepted" });
await call("POST", `${c}/quotes/${accepted.id}/deposit`, { percentBp: 3000 });
const refused = await quote(clients[3], [line(training, 2)]);
await call("POST", `${c}/quotes/${refused.id}/send`);
await call("POST", `${c}/quotes/${refused.id}/decision`, { decision: "refused" });
console.log("Added 4 quotes: draft, sent, accepted with a 30 % deposit invoice (draft), refused.");

console.log('\nDone. In the app, open the company menu and switch to "Démo Studio".');
