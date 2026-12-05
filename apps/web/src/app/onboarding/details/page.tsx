import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OnboardingHeader } from "@/components/OnboardingHeader";
import styles from "@/components/Onboarding.module.css";
import { CompanyDetails } from "./CompanyDetails";

export const metadata: Metadata = { title: "Your company details · Nomos" };

export default async function DetailsPage({
  searchParams,
}: {
  searchParams: Promise<{ country?: string; form?: string }>;
}) {
  const { country, form } = await searchParams;
  if (!country || !form || !/^[A-Z]{2}$/.test(country) || !/^[a-z]{1,40}$/.test(form))
    redirect("/onboarding");
  return (
    <div className={styles.page}>
      <OnboardingHeader step={2} />
      <div className={`${styles.main} ${styles.wide}`}>
        <CompanyDetails country={country} form={form} />
      </div>
    </div>
  );
}
