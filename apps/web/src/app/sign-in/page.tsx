import type { Metadata } from "next";
import { AuthShell } from "@/components/AuthShell";
import { safeOAuthReturn } from "@/lib/oauth-return";
import { SignInForm } from "./SignInForm";

export const metadata: Metadata = { title: "Sign in · Nomos" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeOAuthReturn((await searchParams).next);
  return (
    <AuthShell switchText="New here?" switchLabel="Create an account" switchHref="/sign-up">
      <SignInForm next={next} />
    </AuthShell>
  );
}
