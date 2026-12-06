"use client";

import type { Client, DocumentSummary, Page } from "@nomos/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/Button";
import { api, ApiError } from "@/lib/api";
import { formatDay, statusOf } from "@/lib/documents";
import { formatMoney } from "@/lib/format";
import { useDocuments } from "@/lib/use-documents";
import catalog from "./Catalog.module.css";
import { ClientPicker } from "./ClientPicker";
import styles from "./Documents.module.css";
import page from "./Page.module.css";

type Resource = "invoices" | "quotes";

const TABS: Record<Resource, { label: string; statuses: string[] }[]> = {
  invoices: [
    { label: "All", statuses: [] },
    { label: "Drafts", statuses: ["draft"] },
    { label: "Unpaid", statuses: ["issued", "partially_paid"] },
    { label: "Paid", statuses: ["paid"] },
    { label: "Cancelled", statuses: ["cancelled"] },
  ],
  quotes: [
    { label: "All", statuses: [] },
    { label: "Drafts", statuses: ["draft"] },
    { label: "Sent", statuses: ["sent"] },
    { label: "Accepted", statuses: ["accepted"] },
    { label: "Refused", statuses: ["refused"] },
    { label: "Expired", statuses: ["expired"] },
  ],
};

const COPY: Record<
  Resource,
  { title: string; add: string; emptyTitle: string; emptyText: string; first: string }
> = {
  invoices: {
    title: "Client invoices",
    add: "New invoice",
    emptyTitle: "Your first invoice is a minute away",
    emptyText:
      "Pick a client, add lines, and Nomos checks every legal detail before giving it the next number. Drafts stay editable until you issue them.",
    first: "Create an invoice",
  },
  quotes: {
    title: "Quotes",
    add: "New quote",
    emptyTitle: "Quote first, invoice later",
    emptyText:
      "Send a quote with its validity date. Once the client accepts, turn it into an invoice in one click, with the same lines.",
    first: "Create a quote",
  },
};

export function DocumentsView({
  resource,
  companyId,
  today,
  initial,
  notice,
}: {
  resource: Resource;
  companyId: string;
  today: string;
  initial: Page<DocumentSummary>;
  notice?: React.ReactNode;
}) {
  const router = useRouter();
  const list = useDocuments(companyId, resource, initial);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const copy = COPY[resource];
  const tab =
    TABS[resource].find((t) => t.statuses.join() === list.statuses.join()) ??
    (TABS[resource][0] as (typeof TABS)[Resource][number]);
  const nothingAtAll = list.items.length === 0 && !list.query && list.statuses.length === 0 && !list.loading;

  async function create(client: Client) {
    setCreating(true);
    setCreateError(null);
    try {
      const created = await api<{ id: string }>(`/companies/${companyId}/${resource}`, {
        method: "POST",
        body: { clientId: client.id, lines: [] },
      });
      router.push(`/${resource}/${created.id}`);
    } catch (caught) {
      setCreateError(caught instanceof ApiError ? caught.message : "We couldn't create the draft.");
      setCreating(false);
    }
  }

  return (
    <div className={catalog.layout}>
      <main className={`${page.page} ${catalog.main}`}>
        <div className={page.top}>
          <h1 className={page.title}>{copy.title}</h1>
        </div>
        {notice}
        <div className={catalog.toolbar}>
          <div className={catalog.search} role="search">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              aria-label="Search by number or client"
              placeholder="Search by number or client"
              value={list.query}
              maxLength={100}
              onChange={(event) => list.setQuery(event.target.value)}
            />
          </div>
          <div className={catalog.tabs} role="group" aria-label="Show">
            {TABS[resource].map((t) => (
              <button
                key={t.label}
                type="button"
                aria-pressed={t === tab}
                onClick={() => list.setStatuses(t.statuses)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <span className={catalog.spacer} />
          <Button onClick={() => setPicking(true)}>{copy.add}</Button>
        </div>

        {nothingAtAll && !list.error ? (
          <div className={page.empty}>
            <h2 className={page.emptyTitle}>{copy.emptyTitle}</h2>
            <p className={page.emptyText}>{copy.emptyText}</p>
            <div className={page.actions}>
              <Button onClick={() => setPicking(true)}>{copy.first}</Button>
            </div>
          </div>
        ) : (
          <>
            {list.error ? (
              <p role="alert" className={catalog.error}>
                {list.error}
              </p>
            ) : null}
            {list.items.length === 0 && !list.loading ? (
              <p className={catalog.status}>
                {list.query ? `Nothing matches "${list.query}".` : `No ${tab.label.toLowerCase()} documents.`}
              </p>
            ) : (
              <table className={catalog.table} aria-busy={list.loading}>
                <thead>
                  <tr>
                    <th>Number</th>
                    <th>Client</th>
                    <th className={catalog.hideSm}>Issued</th>
                    <th>Status</th>
                    <th className={catalog.num}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((doc) => {
                    const status = statusOf(doc, today);
                    const href = `/${resource}/${doc.id}`;
                    return (
                      <tr key={doc.id} onClick={() => router.push(href)}>
                        <td>
                          <Link
                            href={href}
                            className={doc.number ? styles.number : styles.draftNumber}
                            onClick={(event) => event.stopPropagation()}
                          >
                            {doc.number ?? "Draft"}
                          </Link>
                          {doc.kind === "credit_note" ? (
                            <span className={catalog.sub}>Credit note</span>
                          ) : null}
                        </td>
                        <td>{doc.clientName}</td>
                        <td className={`${catalog.hideSm} ${catalog.muted}`}>{formatDay(doc.issueDate)}</td>
                        <td>
                          <span className={styles.dot} data-tone={status.tone}>
                            {status.label}
                          </span>
                        </td>
                        <td className={catalog.num}>
                          {doc.kind === "credit_note" ? "−" : ""}
                          {formatMoney(doc.totalMinor, doc.currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {list.nextCursor ? (
              <div className={catalog.more}>
                <Button variant="secondary" onClick={list.loadMore} disabled={list.loading}>
                  Show more
                </Button>
              </div>
            ) : null}
          </>
        )}
      </main>
      {picking ? (
        <ClientPicker
          companyId={companyId}
          title={copy.add}
          busy={creating}
          error={createError}
          onPick={create}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </div>
  );
}
