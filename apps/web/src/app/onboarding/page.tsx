import type { CompanySummary, SessionUser } from "@nomos/shared";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OnboardingHeader } from "@/components/OnboardingHeader";
import styles from "@/components/Onboarding.module.css";
import { serverGet } from "@/lib/server-api";
import { ChooseType } from "./ChooseType";

export const metadata: Metadata = { title: "Set up your company · Nomos" };

export default async function OnboardingPage() {
  if (!(await serverGet<{ user: SessionUser }>("/auth/me"))) redirect("/sign-in");
  // One company per account for now: someone who already has one goes straight to the app.
  if ((await serverGet<CompanySummary[]>("/companies"))?.length) redirect("/invoices");
  return (
    <div className={styles.page}>
      <OnboardingHeader step={1} />
      <main className={styles.main}>
        <div className={styles.heading}>
          <h1 className={styles.title}>Tell us about your business</h1>
          <p className={styles.lead}>
            Nomos uses this to put the right legal mentions, VAT and numbering on every quote and invoice.
          </p>
        </div>
        <ChooseType />
      </main>
    </div>
  );
}
