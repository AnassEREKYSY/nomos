"use client";

import { changePasswordSchema, type Me, type SessionInfo } from "@nomos/shared";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { api, ApiError } from "@/lib/api";
import docs from "../../Documents.module.css";
import page from "../../Page.module.css";
import styles from "./Profile.module.css";

const message = (caught: unknown) =>
  caught instanceof ApiError ? caught.message : "Something went wrong. Check your connection and try again.";

/** An AI app (Claude, another agent) the person allowed to use their account over MCP. */
export interface ConnectedApp {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Disconnected apps stay listed 30 days, so what they did stays visible. */
  revokedAt: string | null;
  activity: { tool: string; summary: string; path: string | null; at: string }[];
}

/** The signed-in person's own account: name, email, password, where they are signed in, and connected apps. */
export function ProfileForms({
  me,
  sessions,
  apps,
}: {
  me: Me;
  sessions: SessionInfo[];
  apps: ConnectedApp[];
}) {
  return (
    <main className={`${page.page} ${docs.narrow}`}>
      <div className={page.top}>
        <div>
          <h1 className={page.title}>Your profile</h1>
          <p className={docs.note}>Your own account. Company details are on their own page.</p>
        </div>
      </div>
      <div className={styles.stack}>
        <div className={styles.section}>
          <NameForm me={me} />
        </div>
        <div className={styles.section}>
          <EmailForm me={me} />
        </div>
        <div className={styles.section}>
          <PasswordForm />
        </div>
        <div className={styles.section}>
          <Sessions initial={sessions} />
        </div>
        <div className={styles.section}>
          <ConnectedApps initial={apps} />
        </div>
      </div>
    </main>
  );
}

function NameForm({ me }: { me: Me }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fullName = String(new FormData(event.currentTarget).get("fullName") ?? "");
    setState("saving");
    setError(null);
    try {
      await api("/auth/me", { method: "PATCH", body: { fullName } });
      setState("saved");
      router.refresh();
    } catch (caught) {
      setError(message(caught));
      setState("idle");
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset className={`${docs.fieldset} ${styles.plain}`} disabled={state === "saving"}>
        <legend className={docs.sectionTitle}>Your details</legend>
        <Field
          label="Name"
          name="fullName"
          defaultValue={me.user.fullName}
          autoComplete="name"
          required
          maxLength={120}
        />
        <div className={styles.actions}>
          <Button type="submit" variant="secondary">
            {state === "saving" ? "Saving…" : "Save name"}
          </Button>
          {state === "saved" ? <span role="status">Saved.</span> : null}
        </div>
        {error ? <Alert>{error}</Alert> : null}
      </fieldset>
    </form>
  );
}

function EmailForm({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [sentTo, setSentTo] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    setState("sending");
    setError(null);
    try {
      await api("/auth/me/email", {
        method: "POST",
        body: { email, currentPassword: form.get("currentPassword") },
      });
      setSentTo(email);
      setState("sent");
    } catch (caught) {
      setError(message(caught));
      setState("idle");
    }
  }

  return (
    <section className={`${docs.fieldset} ${styles.plain}`} aria-labelledby="email-title">
      <h2 id="email-title" className={docs.sectionTitle}>
        Email
      </h2>
      <p className={styles.line}>
        <span className={styles.value}>{me.user.email}</span>
        <span className={me.user.emailVerified ? styles.ok : styles.warn}>
          {me.user.emailVerified ? "Confirmed" : "Not confirmed yet"}
        </span>
      </p>
      {state === "sent" ? (
        <p role="status" className={docs.note}>
          We sent a link to <strong>{sentTo}</strong>. Your account keeps {me.user.email} until you click it.
        </p>
      ) : !me.emailEnabled ? (
        <p className={docs.note}>
          Changing your email needs email sending, which isn&apos;t set up on this server yet.
        </p>
      ) : open ? (
        <form onSubmit={submit} noValidate className={styles.subform}>
          <Field label="New email" name="email" type="email" autoComplete="email" required />
          <Field
            label="Current password"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
          />
          <p className={docs.note}>We send a link to the new address. Nothing changes until you click it.</p>
          <div className={styles.actions}>
            <Button type="submit" variant="secondary" disabled={state === "sending"}>
              {state === "sending" ? "Sending…" : "Send the link"}
            </Button>
            <Button variant="quiet" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
          {error ? <Alert>{error}</Alert> : null}
        </form>
      ) : (
        <div className={styles.actions}>
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Change email
          </Button>
        </div>
      )}
    </section>
  );
}

function PasswordForm() {
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const parsed = changePasswordSchema.safeParse({
      currentPassword: form.get("currentPassword"),
      newPassword: form.get("newPassword"),
    });
    const errors: Record<string, string> = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
    }
    if (form.get("newPassword") !== form.get("confirm")) errors.confirm = "The two passwords are different";
    setFieldErrors(errors);
    if (!parsed.success || errors.confirm) return;
    setState("saving");
    setError(null);
    try {
      await api("/auth/me/password", { method: "POST", body: parsed.data });
      formElement.reset();
      setState("saved");
    } catch (caught) {
      setError(message(caught));
      setState("idle");
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset className={`${docs.fieldset} ${styles.plain}`} disabled={state === "saving"}>
        <legend className={docs.sectionTitle}>Password</legend>
        <Field
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={fieldErrors.currentPassword}
          required
        />
        <div className={docs.row2}>
          <Field
            label="New password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            hint="At least 12 characters."
            error={fieldErrors.newPassword}
            required
          />
          <Field
            label="New password again"
            name="confirm"
            type="password"
            autoComplete="new-password"
            error={fieldErrors.confirm}
            required
          />
        </div>
        <p className={docs.note}>Every other browser where you are signed in will be signed out.</p>
        <div className={styles.actions}>
          <Button type="submit" variant="secondary">
            {state === "saving" ? "Changing…" : "Change password"}
          </Button>
          {state === "saved" ? (
            <span role="status">Password changed. Other browsers were signed out.</span>
          ) : null}
        </div>
        {error ? <Alert>{error}</Alert> : null}
      </fieldset>
    </form>
  );
}

const when = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

function Sessions({ initial }: { initial: SessionInfo[] }) {
  const [sessions, setSessions] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const others = sessions.filter((s) => !s.current);

  async function signOut(session: SessionInfo) {
    setBusy(session.id);
    setError(null);
    try {
      await api(`/auth/sessions/${session.id}`, { method: "DELETE" });
      setSessions((list) => list.filter((s) => s.id !== session.id));
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(null);
    }
  }

  async function signOutOthers() {
    setBusy("others");
    setError(null);
    try {
      await api("/auth/sessions/sign-out-others", { method: "POST" });
      setSessions((list) => list.filter((s) => s.current));
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={`${docs.fieldset} ${styles.plain}`} aria-labelledby="sessions-title">
      <h2 id="sessions-title" className={docs.sectionTitle}>
        Where you&apos;re signed in
      </h2>
      <ul className={styles.sessions}>
        {sessions.map((session) => (
          <li key={session.id} className={styles.session}>
            <div>
              <p className={styles.device}>
                {session.device}
                {session.current ? <span className={styles.ok}>This browser</span> : null}
              </p>
              <p className={styles.meta}>
                Last used {when(session.lastSeenAt)}
                {session.ipAddress ? ` · ${session.ipAddress}` : ""} · signed in {when(session.createdAt)}
              </p>
            </div>
            {session.current ? null : (
              <Button
                variant="quiet"
                disabled={busy !== null}
                aria-label={`Sign out ${session.device}, last used ${when(session.lastSeenAt)}`}
                onClick={() => void signOut(session)}
              >
                {busy === session.id ? "Signing out…" : "Sign out"}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {others.length > 0 ? (
        <div className={styles.actions}>
          <Button variant="secondary" disabled={busy !== null} onClick={() => void signOutOthers()}>
            {busy === "others" ? "Signing out…" : "Sign out everywhere else"}
          </Button>
        </div>
      ) : (
        <p className={docs.note}>You&apos;re signed in only here.</p>
      )}
      {error ? <Alert>{error}</Alert> : null}
    </section>
  );
}

function ConnectedApps({ initial }: { initial: ConnectedApp[] }) {
  const [apps, setApps] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function disconnect(app: ConnectedApp) {
    setBusy(app.id);
    setError(null);
    try {
      await api(`/oauth/grants/${app.id}`, { method: "DELETE" });
      const now = new Date().toISOString();
      setApps((list) => list.map((a) => (a.id === app.id ? { ...a, revokedAt: now } : a)));
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={`${docs.fieldset} ${styles.plain}`} aria-labelledby="apps-title">
      <h2 id="apps-title" className={docs.sectionTitle}>
        Connected AI apps
      </h2>
      <p className={docs.note}>
        Apps like Claude that can read your quotes and invoices and create drafts. They never issue, send or
        delete anything. Changing your password or signing out everywhere else disconnects them too.
      </p>
      {apps.length === 0 ? (
        <p className={docs.note}>No app is connected.</p>
      ) : (
        <ul className={styles.sessions}>
          {apps.map((app) => (
            <li key={app.id} className={styles.app}>
              <div className={styles.session}>
                <div>
                  <p className={styles.device}>
                    {app.name}
                    {app.revokedAt ? <span className={styles.off}>Disconnected</span> : null}
                  </p>
                  <p className={styles.meta}>
                    {app.revokedAt
                      ? `Disconnected ${when(app.revokedAt)}`
                      : `Connected ${when(app.createdAt)}${app.lastUsedAt ? ` · last used ${when(app.lastUsedAt)}` : " · not used yet"}`}
                  </p>
                </div>
                {app.revokedAt ? null : (
                  <Button
                    variant="quiet"
                    disabled={busy !== null}
                    aria-label={`Disconnect ${app.name}`}
                    onClick={() => void disconnect(app)}
                  >
                    {busy === app.id ? "Disconnecting…" : "Disconnect"}
                  </Button>
                )}
              </div>
              {app.activity.length > 0 ? (
                <ul className={styles.activity} aria-label={`What ${app.name} changed`}>
                  {app.activity.map((item) => (
                    <li key={`${item.at}-${item.tool}`}>
                      <span className={styles.meta}>{when(item.at)}</span>{" "}
                      {item.path ? <a href={item.path}>{item.summary}</a> : item.summary}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.meta}>No changes yet: it has only read your data.</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {error ? <Alert>{error}</Alert> : null}
    </section>
  );
}
