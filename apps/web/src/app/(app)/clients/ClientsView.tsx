"use client";

import type { Client, Page } from "@nomos/shared";
import { useState } from "react";
import { Button } from "@/components/Button";
import { useCatalog } from "@/lib/use-catalog";
import styles from "../Catalog.module.css";
import page from "../Page.module.css";
import { ListToolbar } from "../ListToolbar";
import { ClientPanel } from "./ClientPanel";

type Selection = { mode: "new" } | { mode: "edit"; client: Client } | null;

export function ClientsView({
  companyId,
  companyCountry,
  initial,
}: {
  companyId: string;
  companyCountry: string;
  initial: Page<Client>;
}) {
  const list = useCatalog<Client>(companyId, "clients", initial);
  const [selection, setSelection] = useState<Selection>(null);
  const selectedId = selection?.mode === "edit" ? selection.client.id : null;
  const nothingAtAll = list.items.length === 0 && !list.query && !list.archived && !list.loading;

  return (
    <div className={styles.layout}>
      <main className={`${page.page} ${styles.main}`}>
        <div className={page.top}>
          <h1 className={page.title}>Clients</h1>
        </div>

        {/* The tabs stay reachable even with no active item, so archived ones can always be restored. */}
        <ListToolbar
          searchLabel="Search clients"
          query={list.query}
          onQuery={list.setQuery}
          archived={list.archived}
          onArchived={list.setArchived}
          addLabel="New client"
          onAdd={() => setSelection({ mode: "new" })}
        />
        {nothingAtAll && !list.error ? (
          <div className={page.empty}>
            <h2 className={page.emptyTitle}>Who do you bill?</h2>
            <p className={page.emptyText}>
              Add a client once and pick it on every quote and invoice. For a French business, its SIREN is
              enough: the name and address come from the national register.
            </p>
            <div className={page.actions}>
              <Button onClick={() => setSelection({ mode: "new" })}>Add your first client</Button>
            </div>
          </div>
        ) : (
          <>
            {list.error ? (
              <p role="alert" className={styles.error}>
                {list.error}
              </p>
            ) : null}
            {list.items.length === 0 && !list.loading ? (
              <p className={styles.status}>
                {list.query
                  ? `No client matches "${list.query}".`
                  : list.archived
                    ? "No archived clients."
                    : "No clients yet."}
              </p>
            ) : (
              <table className={styles.table} aria-busy={list.loading}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Type</th>
                    <th className={styles.hideSm}>City</th>
                    <th className={styles.hideSm}>Email</th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((client) => (
                    <tr
                      key={client.id}
                      aria-current={client.id === selectedId ? "true" : undefined}
                      onClick={() => setSelection({ mode: "edit", client })}
                    >
                      <td>
                        <button
                          type="button"
                          className={styles.rowButton}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelection({ mode: "edit", client });
                          }}
                        >
                          <span className={styles.name}>{client.name}</span>
                          {client.siren ? <span className={styles.sub}>SIREN {client.siren}</span> : null}
                        </button>
                      </td>
                      <td>
                        <span className={styles.tag} data-kind={client.kind}>
                          {client.kind === "business" ? "Business" : "Individual"}
                        </span>
                      </td>
                      <td className={`${styles.hideSm} ${styles.muted}`}>{client.city ?? "—"}</td>
                      <td className={`${styles.hideSm} ${styles.muted}`}>{client.email ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {list.nextCursor ? (
              <div className={styles.more}>
                <Button variant="secondary" onClick={list.loadMore} disabled={list.loading}>
                  Show more
                </Button>
              </div>
            ) : null}
          </>
        )}
      </main>

      {selection ? (
        <ClientPanel
          key={selection.mode === "edit" ? selection.client.id : "new"}
          companyId={companyId}
          companyCountry={companyCountry}
          client={selection.mode === "edit" ? selection.client : null}
          onClose={() => setSelection(null)}
          onSaved={(client) => {
            list.upsert(client);
            setSelection({ mode: "edit", client });
          }}
        />
      ) : null}
    </div>
  );
}
