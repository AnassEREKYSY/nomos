import type { Metadata } from "next";
import { AuthShell } from "@/components/AuthShell";
import { ResetPasswordForm } from "@/components/PasswordResetForms";

export const metadata: Metadata = { title: "Secure your account · Nomos" };

export default function Page() {
  return (
    <AuthShell switchText="All fine?" switchLabel="Sign in" switchHref="/sign-in">
      <ResetPasswordForm kind="secure" />
    </AuthShell>
  );
}
