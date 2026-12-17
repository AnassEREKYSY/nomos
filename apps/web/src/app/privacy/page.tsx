import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import styles from "./Privacy.module.css";

export const metadata: Metadata = { title: "Privacy · Nomos" };

const UPDATED = "17 December 2026";

/** Public: linked from sign-in and from the AI connection, and required to list Nomos in AI app directories. */
/** Read at runtime: set CONTACT_EMAIL on the server, no rebuild needed. */
export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  const email = process.env.CONTACT_EMAIL?.trim() || null;
  return (
    <main className={styles.page}>
      <article className={styles.doc}>
        <Link href="/sign-in" aria-label="Nomos, sign in">
          <Logo />
        </Link>
        <h1>Privacy</h1>
        <p className={styles.updated}>Last updated {UPDATED}</p>

        <p>
          Nomos is a quotes and invoices app, built and run by Anass Erekysy. This page says what it keeps
          about you, why, and what you can ask for. Nomos is an early version (MVP) and this page will change
          with it.
        </p>

        <h2>What Nomos keeps</h2>
        <ul>
          <li>
            <strong>Your account:</strong> your email, your name, and a protected fingerprint of your password
            (never the password itself).
          </li>
          <li>
            <strong>Where you&apos;re signed in:</strong> for each session, the browser and the IP address, so
            you can see and end them from your profile.
          </li>
          <li>
            <strong>What you enter:</strong> your companies, clients, products, quotes, invoices, payments and
            reminders.
          </li>
          <li>
            <strong>Connected AI apps:</strong> which apps you allowed, when they were last used, and the
            changes they made.
          </li>
        </ul>

        <h2>What it&apos;s used for</h2>
        <p>
          Only to run Nomos for you: show your data, produce your documents and keep your account safe. Nomos
          has no ads and no tracking or analytics tools, and never sells your data. It is shared only with the
          services below, and only as far as each needs it to do its part.
        </p>

        <h2>Where it is, and who else sees part of it</h2>
        <ul>
          <li>
            <strong>Hosting:</strong> Nomos runs on its own server, rented from OVHcloud. The server&apos;s
            access logs record IP addresses for security, for a limited time.
          </li>
          <li>
            <strong>Company lookups:</strong> when you look up a company by its SIREN or name, the search is
            sent to the French government&apos;s public company directory (recherche-entreprises.api.gouv.fr).
          </li>
          <li>
            <strong>Email:</strong> when email is turned on, account and reminder emails go through an email
            sending service, which receives only what it needs to deliver them.
          </li>
          <li>
            <strong>AI apps you connect:</strong> see below.
          </li>
        </ul>

        <h2>Cookies</h2>
        <p>
          Two cookies, both needed for the app to work: one keeps you signed in, the other remembers which of
          your companies you last opened (for a year). No tracking or advertising cookies.
        </p>

        <h2>AI apps you connect</h2>
        <p>
          If you connect an AI app (such as Claude), it can read your companies, clients, products, quotes and
          invoices, add clients and products, and create or change drafts. It can never issue, send, delete or
          record a payment. Nothing is shared with it until you click Allow. What the app does with what it
          reads is governed by that app&apos;s own privacy policy. You can see its changes and disconnect it
          at any time in Your profile.
        </p>

        <h2>How long</h2>
        <ul>
          <li>Sessions end after a period without use, and are then deleted.</li>
          <li>
            Issued invoices and credit notes are kept 10 years, as French law requires for accounting
            documents (Code de commerce, article L123-22).
          </li>
          <li>
            Changes made by connected AI apps are kept 90 days; a disconnected app stays listed 30 days.
          </li>
          <li>Your other data stays until you delete it or ask us to.</li>
          <li>
            Backups (a copy made before each update of Nomos, and a daily copy when turned on) are kept for a
            limited time and replaced by newer ones: the last 14 update copies and 30 days of daily copies.
            Deleted data stays in a backup until that backup is replaced.
          </li>
        </ul>

        <h2>Your rights</h2>
        <p>
          You can ask to see, correct, export or delete your data. Issued invoices can only be deleted once
          the legal retention period is over. To ask, or for any question, write to{" "}
          {email ? (
            <a href={`mailto:${email}`}>{email}</a>
          ) : (
            <>
              the owner through <a href="https://github.com/AnassEREKYSY/nomos">the Nomos project page</a>{" "}
              (don&apos;t put personal details in a public issue)
            </>
          )}
          . You can also complain to the CNIL, the French data protection authority.
        </p>
      </article>
    </main>
  );
}
