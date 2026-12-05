"use client";

import type { CompanySummary } from "@nomos/shared";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import styles from "./Sidebar.module.css";

const MAIN = [
  {
    group: "Get paid",
    items: [
      { href: "/invoices", label: "Client invoices" },
      { href: "/soon/quotes", label: "Quotes" },
      { href: "/soon/reminders", label: "Payment reminders" },
    ],
  },
  {
    group: "Manage",
    items: [
      { href: "/soon/clients", label: "Clients" },
      { href: "/soon/products", label: "Products" },
    ],
  },
];

const LATER = [
  { href: "/soon/bank-connection", label: "Bank connection" },
  { href: "/soon/online-payments", label: "Online payments" },
  { href: "/soon/accountant-export", label: "Accountant export" },
];

export function Sidebar({ company }: { company: CompanySummary }) {
  const pathname = usePathname();
  const [signOutError, setSignOutError] = useState(false);

  async function signOut() {
    try {
      await api("/auth/sign-out", { method: "POST" });
    } catch (error) {
      // A 401 means the session was already gone: signed out either way. Anything else must not pretend.
      if (!(error instanceof ApiError && error.status === 401)) {
        setSignOutError(true);
        return;
      }
    }
    // A full navigation, not the client router: it drops every page the router keeps in memory, so the Back
    // button cannot show the previous user's workspace on a shared computer.
    window.location.replace("/sign-in");
  }

  return (
    <nav className={styles.side} aria-label="Main">
      <div className={styles.company}>
        <span aria-hidden="true" className={styles.mark}>
          {company.legalName.slice(0, 1).toUpperCase()}
        </span>
        <span className={styles.companyName}>
          {company.legalName}
          <span className={styles.companyMeta}>
            {company.legalFormName} · {company.countryCode === "FR" ? "France" : company.countryCode}
          </span>
        </span>
      </div>
      {MAIN.map((section) => (
        <div key={section.group}>
          <div className={styles.group}>{section.group}</div>
          {section.items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={styles.link}
              aria-current={pathname === item.href ? "page" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </div>
      ))}
      <div className={styles.group}>Coming soon</div>
      {LATER.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={`${styles.link} ${styles.later}`}
          aria-current={pathname === item.href ? "page" : undefined}
        >
          {item.label}
          <span className={styles.soon}>Soon</span>
        </Link>
      ))}
      {signOutError ? (
        <p role="alert" className={styles.signOutError}>
          We couldn't sign you out. Check your connection and try again.
        </p>
      ) : null}
      <div className={styles.foot}>
        <span className={styles.word}>nomos</span>
        <button type="button" className={styles.signOut} onClick={signOut}>
          Sign out
        </button>
      </div>
    </nav>
  );
}
