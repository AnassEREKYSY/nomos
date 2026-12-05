import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import styles from "../../Page.module.css";

interface Feature {
  title: string;
  heading: string;
  text: string;
}

/** Features listed in the menu but not built yet. Only these slugs exist: anything else is a 404. */
const FEATURES: Record<string, Feature> = {
  "bank-connection": {
    title: "Bank connection",
    heading: "Payments matched to invoices, automatically",
    text: "Connect your bank and Nomos will mark invoices as paid the moment the money arrives.",
  },
  "online-payments": {
    title: "Online payments",
    heading: "Let clients pay by card in one click",
    text: "A payment link on every invoice, so you get paid faster.",
  },
  "accountant-export": {
    title: "Accountant export",
    heading: "Everything your accountant needs, in one file",
    text: "Export invoices, payments and VAT as CSV or Excel at the end of each month.",
  },
  quotes: {
    title: "Quotes",
    heading: "Quotes are on the way",
    text: "Create quotes and turn them into invoices in one click.",
  },
  reminders: {
    title: "Payment reminders",
    heading: "Reminders that go out on their own",
    text: "Polite emails before and after the due date, so you never have to chase.",
  },
  clients: {
    title: "Clients",
    heading: "Your clients, in one place",
    text: "Contacts, history and what each client owes you.",
  },
  products: {
    title: "Products",
    heading: "Your products and services",
    text: "Save your prices and VAT rates once, reuse them everywhere.",
  },
  "country-be": {
    title: "Belgique",
    heading: "Belgium is coming",
    text: "Belgian legal mentions and VAT rules are being prepared.",
  },
  "country-ma": {
    title: "Maroc",
    heading: "Morocco is coming",
    text: "Moroccan legal mentions and tax rules are being prepared.",
  },
  "country-us": {
    title: "United States",
    heading: "The United States are coming",
    text: "State sales tax and US invoice rules are being prepared.",
  },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ feature: string }>;
}): Promise<Metadata> {
  const feature = FEATURES[(await params).feature];
  return { title: feature ? `${feature.title} · Nomos` : "Nomos" };
}

export default async function SoonPage({ params }: { params: Promise<{ feature: string }> }) {
  const feature = FEATURES[(await params).feature];
  if (!feature) notFound();
  return (
    <main className={styles.page}>
      <div className={styles.top}>
        <h1 className={styles.title}>{feature.title}</h1>
      </div>
      <div className={styles.empty}>
        <span className={styles.badge}>Coming soon</span>
        <h2 className={styles.emptyTitle}>{feature.heading}</h2>
        <p className={styles.emptyText}>{feature.text}</p>
        <div className={styles.actions}>
          <Link href="/invoices" className={styles.ghost}>
            Back to invoices
          </Link>
        </div>
      </div>
    </main>
  );
}
