"use client";

import type { Client, Page } from "@nomos/shared";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Panel } from "@/components/Panel";
import { api, ApiError } from "@/lib/api";
import catalog from "./Catalog.module.css";
import styles from "./Documents.module.css";

/** Picks the client of a new document, or of a draft. Searches as you type; stale answers are dropped. */
export function ClientPicker({
  companyId,
  title,
  busy,
  error,
  onPick,
  onClose,
}: {
  companyId: string;
  title: string;
  busy?: boolean;
  error?: string | null;
  onPick: (client: Client) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Client[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const request = useRef(0);

  useEffect(() => {
    const id = ++request.current;
    const timer = setTimeout(
      async () => {
        try {
          const params = new URLSearchParams({ limit: "20" });
          if (query.trim()) params.set("q", query.trim());
          const page = await api<Page<Client>>(`/companies/${companyId}/clients?${params.toString()}`);
          if (id === request.current) {
            setItems(page.items);
            setLoadError(null);
          }
        } catch (caught) {
          if (id === request.current) {
            setLoadError(caught instanceof ApiError ? caught.message : "We couldn't load your clients.");
          }
        }
      },
      query ? 200 : 0,
    );
    return () => clearTimeout(timer);
  }, [companyId, query]);

  return (
    <Panel title={title} subtitle="Who is this document for?" onClose={onClose}>
      <div className={styles.section}>
        <div className={`${catalog.search} ${styles.wide}`} role="search">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            aria-label="Search clients"
            placeholder="Search clients"
            value={query}
            maxLength={100}
            autoFocus
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {error ? (
          <p role="alert" className={styles.issues}>
            {error}
          </p>
        ) : null}
        {loadError ? (
          <p role="alert" className={styles.issues}>
            {loadError}
          </p>
        ) : null}
        {items === null ? (
          <p className={styles.note}>Loading…</p>
        ) : items.length === 0 ? (
          <p className={styles.note}>
            {query ? `No client matches "${query}". ` : "No clients yet. "}
            <Link href="/clients">Add a client</Link>
          </p>
        ) : (
          <ul className={styles.pickList} aria-busy={busy}>
            {items.map((client) => (
              <li key={client.id}>
                <button type="button" disabled={busy} onClick={() => onPick(client)}>
                  <span className={styles.clientName}>{client.name}</span>
                  <span className={styles.clientMeta}>
                    {client.kind === "business" ? "Business" : "Individual"}
                    {client.city ? ` · ${client.city}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
