import type { Metadata } from "next";
import styles from "../Page.module.css";

export const metadata: Metadata = { title: "Client invoices · Nomos" };

export default function InvoicesPage() {
  return (
    <main className={styles.page}>
      <div className={styles.top}>
        <h1 className={styles.title}>Client invoices</h1>
      </div>
      <div className={styles.empty}>
        <h2 className={styles.emptyTitle}>Your company is ready</h2>
        <p className={styles.emptyText}>
          The rules for your country and company type are loaded. Creating invoices arrives in the next
          sprints: clients and quotes first, then invoices with legal numbering.
        </p>
      </div>
    </main>
  );
}
