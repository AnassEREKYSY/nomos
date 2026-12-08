"use client";

import { forgotPasswordSchema, passwordSchema } from "@nomos/shared";
import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import styles from "@/components/Form.module.css";
import { api, ApiError } from "@/lib/api";

/** "Forgot password?": the same answer whether the address has an account or not. */
export function ForgotPasswordForm() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = forgotPasswordSchema.safeParse({ email: new FormData(event.currentTarget).get("email") });
    if (!parsed.success) {
      setError("Enter a valid email address.");
      return;
    }
    setState("sending");
    setError(null);
    try {
      await api("/auth/forgot-password", { method: "POST", body: parsed.data });
      setState("sent");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Something went wrong. Please try again.");
      setState("idle");
    }
  }

  if (state === "sent") {
    return (
      <div className={styles.form}>
        <div className={styles.heading}>
          <h1 className={styles.title}>Check your inbox</h1>
          <p className={styles.lead}>
            If an account uses this address, a link to set a new password is on its way. It works once, for 1
            hour.
          </p>
        </div>
        <Link href="/sign-in">Back to sign in →</Link>
      </div>
    );
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <div className={styles.heading}>
        <h1 className={styles.title}>Forgot your password?</h1>
        <p className={styles.lead}>Enter your email, and we&apos;ll send you a link to set a new one.</p>
      </div>
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Button type="submit" full disabled={state === "sending"}>
        {state === "sending" ? "Sending…" : "Send the link"}
      </Button>
      {error ? <Alert>{error}</Alert> : null}
    </form>
  );
}

const COPY = {
  reset: {
    path: "/auth/reset-password",
    title: "Set a new password",
    lead: "At least 12 characters. Every browser where you are signed in will be signed out.",
    button: "Set my new password",
    doneTitle: "Your password is changed",
    doneLead: "Every browser was signed out. Sign in with your new password.",
  },
  secure: {
    path: "/auth/secure-account",
    title: "Secure your account",
    lead: "Your email address stays, or comes back if it was already changed. Choose a new password: every browser, including the one that asked for the change, will be signed out.",
    button: "Secure my account",
    doneTitle: "Your account is yours again",
    doneLead:
      "Your email is back, your password is new, and every browser was signed out. Sign in with your new password.",
  },
} as const;

/** Opened from the reset link, or from "This wasn't me". The token is after "#", so no server ever logged it. */
export function ResetPasswordForm({ kind = "reset" }: { kind?: keyof typeof COPY }) {
  const copy = COPY[kind];
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<Record<string, string>>({});

  useEffect(() => {
    const read = () => setToken(new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "");
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("newPassword") ?? "");
    const errors: Record<string, string> = {};
    const parsed = passwordSchema.safeParse(newPassword);
    if (!parsed.success) errors.newPassword = parsed.error.issues[0]?.message ?? "Choose a longer password";
    if (form.get("confirm") !== newPassword) errors.confirm = "The two passwords are different";
    setFieldError(errors);
    if (Object.keys(errors).length) return;
    setState("saving");
    setError(null);
    try {
      await api(copy.path, { method: "POST", body: { token, newPassword } });
      setState("done");
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status !== 500
          ? `${caught.message.replace(/\.?$/, ".")} Ask for a new link from the sign-in page.`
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
        <Link href="/sign-in">Sign in →</Link>
      </div>
    );
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <div className={styles.heading}>
        <h1 className={styles.title}>{copy.title}</h1>
        <p className={styles.lead}>{copy.lead}</p>
      </div>
      {token === null ? null : token ? (
        <>
          <Field
            label="New password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            error={fieldError.newPassword}
            required
          />
          <Field
            label="New password again"
            name="confirm"
            type="password"
            autoComplete="new-password"
            error={fieldError.confirm}
            required
          />
          <Button type="submit" full disabled={state === "saving"}>
            {state === "saving" ? "Saving…" : copy.button}
          </Button>
        </>
      ) : (
        <Alert>This page needs the link from the email. Open it from there, or ask for a new one.</Alert>
      )}
      {error ? <Alert>{error}</Alert> : null}
    </form>
  );
}
