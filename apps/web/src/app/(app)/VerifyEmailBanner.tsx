"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import styles from "./VerifyEmailBanner.module.css";

/** Shown until the user confirms their email, on servers that can send email at all. */
export function VerifyEmailBanner({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function resend() {
    setState("sending");
    setError(null);
    try {
      await api("/auth/verify-email/resend", { method: "POST" });
      setState("sent");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Couldn't send the link. Please try again.");
      setState("idle");
    }
  }

  return (
    <div className={styles.banner} role="status">
      <p>
        <strong>Confirm your email</strong> to let Nomos send reminders to your clients. We sent a link to{" "}
        <span className={styles.email}>{email}</span>.
      </p>
      {state === "sent" ? (
        <span className={styles.done}>New link sent.</span>
      ) : (
        <button
          type="button"
          className={styles.action}
          disabled={state === "sending"}
          onClick={() => void resend()}
        >
          {state === "sending" ? "Sending…" : "Send a new link"}
        </button>
      )}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
