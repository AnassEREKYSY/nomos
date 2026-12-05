import type { Metadata } from "next";
import { AuthShell } from "@/components/AuthShell";
import { SignUpForm } from "./SignUpForm";

export const metadata: Metadata = { title: "Create your account · Nomos" };

export default function SignUpPage() {
  return (
    <AuthShell switchText="Already have an account?" switchLabel="Sign in" switchHref="/sign-in">
      <SignUpForm />
    </AuthShell>
  );
}
