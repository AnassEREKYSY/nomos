import type { Metadata } from "next";
import styles from "../Page.module.css";
import notice from "./Notice.module.css";

export const metadata: Metadata = { title: "Client invoices · Nomos" };

/** Plain names for the legal details the rules may still need. Unknown keys from the URL are ignored. */
const FIELD_NAMES: Record<string, string> = {
  siren: "SIREN",
  rcsCity: "RCS city",
  address: "address",
  shareCapital: "share capital",
  vatNumber: "VAT number",
};

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ missing?: string }>;
}) {
  const { missing } = await searchParams;
  const missingNames = (missing ?? "")
    .split(",")
    .map((key) => FIELD_NAMES[key])
    .filter((name): name is string => Boolean(name));

  return (
    <main className={styles.page}>
      <div className={styles.top}>
        <h1 className={styles.title}>Client invoices</h1>
      </div>
      {missingNames.length > 0 ? (
        <div role="status" className={notice.notice}>
          <strong>A few legal details are still missing:</strong> {missingNames.join(", ")}. You'll need them
          before your first invoice; you can add them from your company settings.
        </div>
      ) : null}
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
