"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import styles from "@/components/Form.module.css";
import { api, ApiError } from "@/lib/api";

const COPY = {
  verify: {
    path: "/auth/verify-email",
    title: "Confirm your email",
    lead: "One click, and Nomos can send payment reminders to your clients for you.",
    action: "Confirm my email",
    working: "Confirming…",
    doneTitle: "Your email is confirmed",
    doneLead: "Nomos can now email your clients for you.",
    next: { href: "/home", label: "Go to Nomos" },
  },
  change: {
    path: "/auth/change-email",
    title: "Use this email",
    lead: "Confirm that this address is yours, and your Nomos account moves to it.",
    action: "Use this email",
    working: "Confirming…",
    doneTitle: "Your email is changed",
    doneLead: "Sign in with this address from now on.",
    next: { href: "/home", label: "Go to Nomos" },
  },
  unlock: {
    path: "/auth/unlock",
    title: "Unlock your account",
    lead: "Your account was locked after several wrong passwords. Unlock it, then sign in with your password.",
    action: "Unlock my account",
    working: "Unlocking…",
    doneTitle: "Your account is unlocked",
    doneLead: "You can sign in with your password now.",
    next: { href: "/sign-in", label: "Sign in" },
  },
} as const;

/**
 * The page an email link opens. The token is used only when the person clicks: mail scanners that open every
 * link in an email would otherwise spend it before the person does.
 */
export function EmailLinkAction({ kind }: { kind: keyof typeof COPY }) {
  const copy = COPY[kind];
  // The link carries the token after "#", which no server ever receives or logs. Read once the page runs.
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setToken(new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "");
    read();
    // A new link opened in the same tab changes only the part after "#": no reload, so listen for it.
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const [state, setState] = useState<"idle" | "working" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setState("working");
    setError(null);
    try {
      await api(copy.path, { method: "POST", body: { token } });
      setState("done");
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status !== 500
          ? `${caught.message.replace(/\.?$/, ".")} Links work once, and only for a while.`
          : "Something went wrong. Please try again.",
      );
      setState("idle");
    }
  }

  if (state === "done") {
    return (
      <div className={styles.form}>
        <div className={styles.heading}>
          <h1 className={styles.title}>{copy.doneTitle}</h1>
          <p className={styles.lead}>{copy.doneLead}</p>
        </div>
        <Link href={copy.next.href}>{copy.next.label} →</Link>
      </div>
    );
  }

  return (
    <div className={styles.form}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{copy.title}</h1>
        <p className={styles.lead}>{copy.lead}</p>
      </div>
      {token === null ? null : token ? (
        <Button type="button" full disabled={state === "working"} onClick={() => void run()}>
          {state === "working" ? copy.working : copy.action}
        </Button>
      ) : (
        <Alert>This page needs the link from the email. Open it from there.</Alert>
      )}
      {error ? <Alert>{error}</Alert> : null}
    </div>
  );
}
