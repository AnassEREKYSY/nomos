import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import docs from "../Documents.module.css";
import page from "../Page.module.css";
import { CopyField } from "./CopyField";
import styles from "./ConnectClaude.module.css";

export const metadata: Metadata = { title: "Connect to Claude · Nomos" };

/**
 * The MCP address, read from the API's own discovery document so it always matches the server. If the API can't
 * answer in time, the address is built from this site's own origin, which is what the API would say.
 */
async function mcpUrl(): Promise<string> {
  const api = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
  try {
    const response = await fetch(`${api}/api/.well-known/oauth-protected-resource`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
    const resource = ((await response.json()) as { resource?: unknown }).resource;
    if (typeof resource === "string") return resource;
  } catch {
    // Falls through to the address built from this site's origin.
  }
  const store = await headers();
  return `https://${store.get("host") ?? "nomos.anasserekysy.com"}/api/mcp`;
}

const STEPS = [
  { title: "Open the connectors", text: "In Claude (web or desktop app), go to Settings, then Connectors." },
  {
    title: "Add Nomos",
    text: "Click Add custom connector. Name it Nomos and paste the address above, then click Add.",
  },
  {
    title: "Connect your account",
    text: "Click Connect. A Nomos page opens: sign in if asked, check that claude.ai is asking, and click Allow.",
  },
  { title: "Ask away", text: "Back in Claude, start a new chat and ask about your invoices." },
];

const EXAMPLES = [
  "Who still owes me money?",
  "Show my overdue invoices, most late first",
  "Draft a quote for Atelier Rhône: 3 days of development at 550 € a day",
  "Add the client Boulangerie Martin, 3 cours Émile Zola, 69100 Villeurbanne",
  "Give me this month's summary",
];

export default async function ConnectClaudePage() {
  const url = await mcpUrl();
  return (
    <main className={`${page.page} ${docs.narrow}`}>
      <div className={page.top}>
        <div>
          <h1 className={page.title}>Connect Nomos to Claude</h1>
          <p className={docs.note}>
            Ask Claude about your quotes and invoices, in plain words, and let it prepare drafts for you.
          </p>
        </div>
      </div>

      <section className={styles.block} aria-labelledby="address">
        <h2 id="address" className={docs.sectionTitle}>
          Your Nomos address for Claude
        </h2>
        <CopyField value={url} />
        <p className={docs.note}>
          Paste it in Claude, not in your browser: on its own, the address only asks to connect.
        </p>
      </section>

      <section className={styles.block} aria-labelledby="steps">
        <h2 id="steps" className={docs.sectionTitle}>
          4 steps, about a minute
        </h2>
        <ol className={styles.steps}>
          {STEPS.map((step, index) => (
            <li key={step.title}>
              <span className={styles.number} aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <p className={styles.stepTitle}>{step.title}</p>
                <p className={docs.note}>{step.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.block} aria-labelledby="try">
        <h2 id="try" className={docs.sectionTitle}>
          Things to ask
        </h2>
        <ul className={styles.examples}>
          {EXAMPLES.map((example) => (
            <li key={example}>“{example}”</li>
          ))}
        </ul>
        <p className={docs.note}>
          Claude also offers ready-made requests from Nomos: Monthly summary, Who&apos;s late? and Draft a
          quote.
        </p>
      </section>

      <section className={styles.block} aria-labelledby="limits">
        <h2 id="limits" className={docs.sectionTitle}>
          What Claude can do in Nomos
        </h2>
        <div className={styles.columns}>
          <div>
            <p className={styles.stepTitle}>It can</p>
            <ul className={styles.list}>
              <li>Read your companies, clients, products, quotes and invoices</li>
              <li>Add clients and products</li>
              <li>Create and change draft quotes and draft invoices</li>
            </ul>
          </div>
          <div>
            <p className={styles.stepTitle}>It never</p>
            <ul className={styles.list}>
              <li>Issues an invoice or sends a quote</li>
              <li>Records or deletes a payment</li>
              <li>Deletes anything</li>
            </ul>
          </div>
        </div>
        <p className={docs.note}>
          You see its recent changes, and can disconnect it, in{" "}
          <Link href="/settings/profile">Your profile → Connected AI apps</Link>. See also how Nomos handles
          your data: <Link href="/privacy">Privacy</Link>.
        </p>
      </section>

      <section className={styles.block} aria-labelledby="other">
        <h2 id="other" className={docs.sectionTitle}>
          Other AI apps
        </h2>
        <p className={docs.note}>
          Any app that supports MCP connectors with sign-in can use the same address. In Claude Code, run:
        </p>
        <CopyField value={`claude mcp add --transport http nomos ${url}`} />
      </section>
    </main>
  );
}
