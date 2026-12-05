import type { Metadata } from "next";
import { AuthShell } from "@/components/AuthShell";
import { SignInForm } from "./SignInForm";

export const metadata: Metadata = { title: "Sign in · Nomos" };

export default function SignInPage() {
  return (
    <AuthShell switchText="New here?" switchLabel="Create an account" switchHref="/sign-up">
      <SignInForm />
    </AuthShell>
  );
}
