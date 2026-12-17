"use client";

import { signInSchema } from "@nomos/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import styles from "@/components/Form.module.css";
import { api, ApiError } from "@/lib/api";
import { pathAfterSignIn } from "@/lib/next-step";

/** next: a consent page to return to (already checked by safeOAuthReturn), or null for the usual page. */
export function SignInForm({ next = null }: { next?: string | null }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = signInSchema.safeParse({ email: form.get("email"), password: form.get("password") });
    if (!parsed.success) {
      setError("Enter your email and password.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api("/auth/sign-in", { method: "POST", body: parsed.data });
      router.replace(next ?? (await pathAfterSignIn()));
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 429
          ? caught.message
          : "Invalid email or password. After 5 tries, sign-in pauses for 15 minutes to protect your account.",
      );
      setPending(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate>
      <div className={styles.heading}>
        <h1 className={styles.title}>Welcome back</h1>
        <p className={styles.lead}>Sign in to send your invoices and see who owes you.</p>
      </div>
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        aside={<Link href="/forgot-password">Forgot password?</Link>}
      />
      <Button type="submit" full disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
      {error ? <Alert>{error}</Alert> : null}
    </form>
  );
}
