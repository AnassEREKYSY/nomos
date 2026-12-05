import type { Metadata } from "next";
import { OnboardingHeader } from "@/components/OnboardingHeader";
import styles from "@/components/Onboarding.module.css";
import { ChooseType } from "./ChooseType";

export const metadata: Metadata = { title: "Set up your company · Nomos" };

export default function OnboardingPage() {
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
