"use client";

import { useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { api, ApiError } from "@/lib/api";
import styles from "./Consent.module.css";

interface Request {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state?: string;
  resource?: string;
}

export function Consent({
  client,
  email,
  request,
}: {
  client: { name: string; redirectHost: string; trust: "verified" | "local" | "unverified" };
  email: string;
  request: Request;
}) {
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: "allow" | "deny") {
    setBusy(decision);
    setError(null);
    try {
      const { redirectTo } = await api<{ redirectTo: string }>("/oauth/authorize", {
        method: "POST",
        body: { ...request, decision },
      });
      window.location.assign(redirectTo);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Something went wrong. Try again.");
      setBusy(null);
    }
  }

  return (
    <>
      {/* The destination leads: anyone can register an app and pick its name, nobody can fake where it goes. */}
      <h1 className={styles.title}>
        {client.trust === "local" ? "An app on this computer" : <span>{client.redirectHost}</span>} wants to
        use your Nomos account
      </h1>
      <p className={styles.lead}>
        It calls itself <strong>{client.name}</strong>. Signed in as <strong>{email}</strong>.
      </p>
      {client.trust === "unverified" ? (
        <p className={styles.warning}>
          Unverified app. Only allow it if you started this connection yourself, from an app you trust.
        </p>
      ) : null}
      <ul className={styles.list}>
        <li>Read your companies, clients, products, quotes and invoices</li>
        <li>Create draft quotes and draft invoices</li>
      </ul>
      <p className={styles.never}>
        It can never issue, send, delete or record a payment: you do that in Nomos. You can disconnect it any
        time from your profile.
      </p>
      <div className={styles.actions}>
        <Button disabled={busy !== null} onClick={() => void decide("allow")}>
          {busy === "allow" ? "Connecting…" : "Allow"}
        </Button>
        <Button variant="secondary" disabled={busy !== null} onClick={() => void decide("deny")}>
          {busy === "deny" ? "Cancelling…" : "Deny"}
        </Button>
      </div>
      {error ? <Alert>{error}</Alert> : null}
    </>
  );
}
