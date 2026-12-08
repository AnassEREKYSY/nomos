import type { Metadata } from "next";
import { AuthShell } from "@/components/AuthShell";
import { ResetPasswordForm } from "@/components/PasswordResetForms";

export const metadata: Metadata = { title: "Set a new password · Nomos" };

export default function Page() {
  return (
    <AuthShell switchText="Remember it?" switchLabel="Sign in" switchHref="/sign-in">
      <ResetPasswordForm />
    </AuthShell>
  );
}
