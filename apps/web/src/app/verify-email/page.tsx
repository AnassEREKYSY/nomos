import type { Metadata } from "next";
import { AuthShell } from "@/components/AuthShell";
import { EmailLinkAction } from "@/components/EmailLinkAction";

export const metadata: Metadata = { title: "Confirm your email · Nomos" };

/** Opened from the link in an email; works without a session, maybe in another browser. */
export default function Page() {
  return (
    <AuthShell switchText="Have an account?" switchLabel="Sign in" switchHref="/sign-in">
      <EmailLinkAction kind="verify" />
    </AuthShell>
  );
}
