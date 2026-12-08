import type { Metadata } from "next";
import { AuthShell } from "@/components/AuthShell";
import { ForgotPasswordForm } from "@/components/PasswordResetForms";

export const metadata: Metadata = { title: "Forgot your password? · Nomos" };

export default function Page() {
  return (
    <AuthShell switchText="Remember it?" switchLabel="Sign in" switchHref="/sign-in">
      <ForgotPasswordForm />
    </AuthShell>
  );
}
