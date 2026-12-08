import type { Me } from "@nomos/shared";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { userCompanies } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { Sidebar } from "./Sidebar";
import styles from "./Sidebar.module.css";
import { VerifyEmailBanner } from "./VerifyEmailBanner";

/** Every page of the app needs a valid session and a company; the API decides both. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await serverGet<Me>("/auth/me");
  if (!me) redirect("/sign-in");
  const { companies, company } = await userCompanies();
  if (!company) redirect("/onboarding");
  return (
    <div className={styles.shell}>
      <Sidebar company={company} companies={companies} />
      <div className={styles.content}>
        {me.emailEnabled && !me.user.emailVerified ? <VerifyEmailBanner email={me.user.email} /> : null}
        {children}
      </div>
    </div>
  );
}
