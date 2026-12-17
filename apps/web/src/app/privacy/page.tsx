import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import styles from "./Privacy.module.css";

export const metadata: Metadata = { title: "Privacy · Nomos" };

const UPDATED = "17 December 2026";

/** Public: linked from sign-in and from the AI connection, and required to list Nomos in AI app directories. */
export default function PrivacyPage() {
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
          has no ads, no tracking or analytics tools, and never sells or shares your data.
        </p>

        <h2>Where it is</h2>
        <p>
          On Nomos&apos;s own server, rented from OVHcloud. When email is turned on, account and reminder
          emails go through an email sending service, which receives only what it needs to deliver them.
        </p>

        <h2>Cookies</h2>
        <p>One cookie keeps you signed in. It is needed for the app to work, and nothing else is stored.</p>

        <h2>AI apps you connect</h2>
        <p>
          If you connect an AI app (such as Claude), it can read your companies, clients, products, quotes and
          invoices, add clients and products, and create or change drafts. It can never issue, send, delete or
          record a payment. Nothing is shared with it until you click Allow. What the app does with what it
          reads is governed by that app&apos;s own privacy policy. You can see its changes and disconnect it
          at any time in Your profile.
        </p>

        <h2>How long</h2>
        <p>
          Sessions end after a period without use. Issued invoices are kept as long as French law requires
          businesses to keep accounting documents. Everything else stays until you delete it or ask us to.
        </p>

        <h2>Your rights</h2>
        <p>
          You can ask to see, correct, export or delete your data. Issued invoices can only be deleted once
          the legal retention period is over. To ask, or for any question, write to us through{" "}
          <a href="https://github.com/AnassEREKYSY/nomos/issues">the Nomos project page</a>. You can also
          complain to the CNIL, the French data protection authority.
        </p>
      </article>
    </main>
  );
}
