import type { Me, SessionInfo } from "@nomos/shared";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { serverGet } from "@/lib/server-api";
import { ProfileForms } from "./ProfileForms";

export const metadata: Metadata = { title: "Your profile · Nomos" };

export default async function ProfilePage() {
  const [me, sessions] = await Promise.all([
    serverGet<Me>("/auth/me"),
    serverGet<SessionInfo[]>("/auth/sessions"),
  ]);
  if (!me || !sessions) redirect("/sign-in");
  return <ProfileForms me={me} sessions={sessions} />;
}
