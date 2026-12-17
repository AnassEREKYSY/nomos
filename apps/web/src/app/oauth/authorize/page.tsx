import type { Me } from "@nomos/shared";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Logo } from "@/components/Logo";
import { serverFind, serverGet } from "@/lib/server-api";
import { Consent } from "./Consent";
import styles from "./Consent.module.css";

export const metadata: Metadata = { title: "Connect an app · Nomos" };

type Params = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

/**
 * The OAuth consent page: an AI app (Claude, another agent) asks to use the signed-in person's account. Nothing is
 * granted until they press Allow. An unknown app or a redirect it did not register gets an error here, never a
 * redirect: the request could come from anyone.
 */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const request = {
    clientId: one(params.client_id),
    redirectUri: one(params.redirect_uri),
    codeChallenge: one(params.code_challenge),
    codeChallengeMethod: one(params.code_challenge_method),
    state: one(params.state) || undefined,
    resource: one(params.resource) || undefined,
  };
  const query = new URLSearchParams(
    Object.entries(params).flatMap(([key, value]) => (typeof value === "string" ? [[key, value]] : [])),
  );
  const me = await serverGet<Me>("/auth/me");
  if (!me) redirect(`/sign-in?next=${encodeURIComponent(`/oauth/authorize?${query.toString()}`)}`);

  const client =
    one(params.response_type) === "code" && request.clientId && request.redirectUri
      ? await serverFind<{ name: string; redirectHost: string; trust: "verified" | "local" | "unverified" }>(
          `/oauth/clients/${encodeURIComponent(request.clientId)}?redirect_uri=${encodeURIComponent(request.redirectUri)}`,
        )
      : undefined;

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <Logo />
        {client ? (
          <Consent client={client} email={me.user.email} request={request} />
        ) : (
          <>
            <h1 className={styles.title}>This connection link doesn&apos;t work</h1>
            <p className={styles.lead}>
              The app that sent you here is unknown, or its address doesn&apos;t match. Start the connection
              again from the app.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
