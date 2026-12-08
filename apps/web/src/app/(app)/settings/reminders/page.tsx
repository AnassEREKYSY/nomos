import type { ReminderSettings } from "@nomos/shared";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { RemindersForm } from "./RemindersForm";

export const metadata: Metadata = { title: "Payment reminders · Nomos" };

export default async function ReminderSettingsPage() {
  const { company } = await currentCompany();
  const settings = await serverGet<ReminderSettings & { emailReady: boolean }>(
    `/companies/${company.id}/reminder-settings`,
  );
  if (!settings) redirect("/sign-in");
  return <RemindersForm companyId={company.id} initial={settings} canEdit={company.role !== "member"} />;
}
