"use client";

import { signUpSchema } from "@nomos/shared";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import styles from "@/components/Form.module.css";
import { api, ApiError } from "@/lib/api";

type Errors = Partial<Record<"email" | "password" | "fullName", string>>;

export function SignUpForm() {
  const router = useRouter();
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    // Same schema as the API: the user sees the same rules before and after sending.
    const parsed = signUpSchema.safeParse({
      fullName: form.get("fullName"),
      email: form.get("email"),
      password: form.get("password"),
    });
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) next[issue.path[0] as keyof Errors] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    setError(null);
    setPending(true);
    try {
      await api("/auth/sign-up", { method: "POST", body: parsed.data });
      router.replace("/onboarding");
    } catch (caught) {
      if (caught instanceof ApiError && caught.issues.length > 0) {
        setErrors({
          email: caught.forField("email"),
          password: caught.forField("password"),
          fullName: caught.forField("fullName"),
        });
      } else {
        setError(caught instanceof Error ? caught.message : "Something went wrong. Please try again.");
      }
      setPending(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate>
      <div className={styles.heading}>
        <h1 className={styles.title}>Create your account</h1>
        <p className={styles.lead}>
          Two minutes, then Nomos takes care of the legal details on every invoice.
        </p>
      </div>
      <Field label="Your name" name="fullName" autoComplete="name" error={errors.fullName} required />
      <Field label="Email" name="email" type="email" autoComplete="email" error={errors.email} required />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        hint="At least 12 characters. A short sentence works well."
        error={errors.password}
        required
      />
      <Button type="submit" full disabled={pending}>
        {pending ? "Creating your account…" : "Create account"}
      </Button>
      {error ? <Alert>{error}</Alert> : null}
    </form>
  );
}
