import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "./Logo";
import styles from "./AuthShell.module.css";

interface AuthShellProps {
  children: ReactNode;
  switchText: string;
  switchLabel: string;
  switchHref: string;
}

/** Sign-in and sign-up frame: the form on the left, what Nomos does on the right. */
export function AuthShell({ children, switchText, switchLabel, switchHref }: AuthShellProps) {
  return (
    <div className={styles.shell}>
      <section className={styles.main}>
        <div className={styles.top}>
          <Logo />
          <span>
            {switchText} <Link href={switchHref}>{switchLabel}</Link>
          </span>
        </div>
        <div className={styles.content}>{children}</div>
        <p className={styles.foot}>
          Passwords are never stored, only a protected fingerprint of them.{" "}
          <Link href="/privacy">Privacy</Link>
        </p>
      </section>
      <aside className={styles.aside} aria-label="About Nomos">
        <p className={styles.pitch}>
          Invoices that follow the rules of your country and your company type. You just get paid.
        </p>
        <div className={styles.card}>
          <div className={styles.cardTop}>
            <span>F-2026-00041 · Atelier Lumen</span>
            <span className={styles.paid}>Paid</span>
          </div>
          <span className={`${styles.amount} tabular`}>3 600,00 €</span>
          <span className={styles.small}>
            SASU au capital de 1 000 € · RCS Paris · TVA 20 % · late-payment terms. Added automatically.
          </span>
        </div>
        <ul className={styles.list}>
          <li>Micro, EI, EURL, SARL, SASU, SAS, SA</li>
          <li>Legal numbering with no gaps</li>
          <li>Reminders that go out on their own</li>
        </ul>
      </aside>
    </div>
  );
}
