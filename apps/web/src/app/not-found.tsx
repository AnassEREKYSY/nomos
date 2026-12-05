import Link from "next/link";
import styles from "./not-found.module.css";

/** Our own 404: Next's default one uses inline styles, which the CSP blocks. */
export default function NotFound() {
  return (
    <main className={styles.page}>
      <span className={styles.code}>404</span>
      <h1 className={styles.title}>This page doesn't exist</h1>
      <p className={styles.text}>The link may be old, or the address mistyped.</p>
      <Link href="/invoices" className={styles.link}>
        Back to Nomos
      </Link>
    </main>
  );
}
