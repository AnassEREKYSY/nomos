import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { SessionUser } from "@nomos/shared";
import { OnboardingHeader } from "@/components/OnboardingHeader";
import styles from "@/components/Onboarding.module.css";
import { serverGet } from "@/lib/server-api";

/**
 * A country Nomos doesn't cover yet, opened from the first onboarding step. It lives in onboarding, not in the app:
 * whoever sees it has no company yet, and the app would send them straight back here.
 */
const COUNTRIES: Record<string, { name: string; heading: string; text: string }> = {
  be: {
    name: "Belgique",
    heading: "Belgium is coming",
    text: "Belgian legal mentions and VAT rules are being prepared.",
  },
  ma: {
    name: "Maroc",
    heading: "Morocco is coming",
    text: "Moroccan legal mentions and tax rules are being prepared.",
  },
  us: {
    name: "United States",
    heading: "The United States are coming",
    text: "State sales tax and US invoice rules are being prepared.",
  },
};

/** Own keys only: "constructor" or "toString" in the URL is a 404, not an empty page. */
function countryOf(code: string) {
  return Object.hasOwn(COUNTRIES, code) ? COUNTRIES[code as keyof typeof COUNTRIES] : undefined;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ country: string }>;
}): Promise<Metadata> {
  const country = countryOf((await params).country);
  return { title: country ? `${country.name} · Nomos` : "Nomos" };
}

export default async function CountrySoonPage({ params }: { params: Promise<{ country: string }> }) {
  const country = countryOf((await params).country);
  if (!country) notFound();
  if (!(await serverGet<{ user: SessionUser }>("/auth/me"))) redirect("/sign-in");
  return (
    <div className={styles.page}>
      <OnboardingHeader step={1} />
      <main className={styles.main}>
        <div className={styles.heading}>
          <span className={styles.soon}>Coming soon</span>
          <h1 className={styles.title}>{country.heading}</h1>
          <p className={styles.lead}>{country.text}</p>
        </div>
        <div className={styles.actions}>
          <Link href="/onboarding">← Choose another country</Link>
        </div>
      </main>
    </div>
  );
}
