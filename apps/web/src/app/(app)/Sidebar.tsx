"use client";

import type { CompanySummary } from "@nomos/shared";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { switchCompany } from "@/lib/switch-company";
import styles from "./Sidebar.module.css";

const MAIN: { group: string; items: { href: string; label: string; badge?: string }[] }[] = [
  {
    group: "Get paid",
    items: [
      { href: "/home", label: "Home" },
      { href: "/invoices", label: "Client invoices" },
      { href: "/quotes", label: "Quotes" },
      { href: "/settings/reminders", label: "Payment reminders" },
    ],
  },
  {
    group: "Manage",
    items: [
      { href: "/clients", label: "Clients" },
      { href: "/products", label: "Products & services" },
      { href: "/settings/company", label: "Company details" },
      { href: "/settings/structure", label: "Business structure" },
      { href: "/settings/profile", label: "Your profile" },
    ],
  },
  {
    group: "AI",
    items: [{ href: "/connect-claude", label: "Connect to Claude", badge: "New" }],
  },
];

const LATER = [
  { href: "/soon/bank-connection", label: "Bank connection" },
  { href: "/soon/online-payments", label: "Online payments" },
  { href: "/soon/accountant-export", label: "Accountant export" },
];

export function Sidebar({ company, companies }: { company: CompanySummary; companies: CompanySummary[] }) {
  const [switcher, setSwitcher] = useState(false);
  const others = companies.filter((c) => c.id !== company.id);
  const pathname = usePathname();
  const [signOutError, setSignOutError] = useState(false);
  // Phones only: the menu folds into a top bar and opens over the page.
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    // Capture phase, and mark the Escape as handled: closing the menu must not also close a panel under it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  const isCurrent = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const current = [...MAIN.flatMap((s) => s.items), ...LATER].find((item) => isCurrent(item.href));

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
    <nav className={styles.side} aria-label="Main" data-open={open}>
      <div className={styles.bar}>
        <span aria-hidden="true" className={styles.mark}>
          {company.legalName.slice(0, 1).toUpperCase()}
        </span>
        <span className={styles.barTitle}>{current?.label ?? company.legalName}</span>
        <button
          type="button"
          className={styles.menuButton}
          aria-expanded={open}
          aria-controls="main-menu"
          onClick={() => setOpen((value) => !value)}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            {open ? (
              <path d="M4 4l10 10m0-10L4 14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            ) : (
              <path
                d="M3 5h12M3 9h12M3 13h12"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            )}
          </svg>
          {open ? "Close" : "Menu"}
        </button>
      </div>
      <div id="main-menu" className={styles.menu}>
        <button
          type="button"
          className={styles.company}
          aria-expanded={switcher}
          aria-controls="company-switcher"
          aria-label={`${company.legalName}, ${company.legalFormName}. Switch company`}
          onClick={() => setSwitcher((value) => !value)}
        >
          <span aria-hidden="true" className={styles.mark}>
            {company.legalName.slice(0, 1).toUpperCase()}
          </span>
          <span className={styles.companyName}>
            {company.legalName}
            <span className={styles.companyMeta}>
              {company.legalFormName} · {company.countryCode === "FR" ? "France" : company.countryCode}
            </span>
          </span>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className={styles.chevron}>
            <path
              d="M4 5.5l3 3 3-3"
              stroke="currentColor"
              strokeWidth="1.5"
              fill="none"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {switcher ? (
          <div id="company-switcher" className={styles.switcher}>
            {others.map((other) => (
              <button
                key={other.id}
                type="button"
                className={styles.switchItem}
                onClick={() => switchCompany(other.id)}
              >
                <span className={styles.companyName}>
                  {other.legalName}
                  <span className={styles.companyMeta}>{other.legalFormName}</span>
                </span>
              </button>
            ))}
            {company.role === "owner" ? (
              <Link
                href="/settings/structure/new-company"
                className={styles.switchItem}
                onClick={() => setOpen(false)}
              >
                + Start a new company
              </Link>
            ) : null}
          </div>
        ) : null}
        {MAIN.map((section) => (
          <div key={section.group}>
            <div className={styles.group}>{section.group}</div>
            {section.items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={styles.link}
                aria-current={isCurrent(item.href) ? "page" : undefined}
                onClick={() => setOpen(false)}
              >
                {item.label}
                {item.badge ? <span className={styles.new}>{item.badge}</span> : null}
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
            onClick={() => setOpen(false)}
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
      </div>
    </nav>
  );
}
