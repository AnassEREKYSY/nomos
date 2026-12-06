"use client";

import type { Page, Product, ResolvedRules } from "@nomos/shared";
import { useState } from "react";
import { Button } from "@/components/Button";
import { formatMoney, formatRate } from "@/lib/format";
import { useCatalog } from "@/lib/use-catalog";
import styles from "../Catalog.module.css";
import page from "../Page.module.css";
import { ListToolbar } from "../ListToolbar";
import { ProductPanel } from "./ProductPanel";

type Selection = { mode: "new" } | { mode: "edit"; product: Product } | null;

export function ProductsView({
  companyId,
  currency,
  vat,
  initial,
}: {
  companyId: string;
  currency: string;
  vat: ResolvedRules["vat"];
  initial: Page<Product>;
}) {
  const list = useCatalog<Product>(companyId, "products", initial);
  const [selection, setSelection] = useState<Selection>(null);
  const selectedId = selection?.mode === "edit" ? selection.product.id : null;
  const nothingAtAll = list.items.length === 0 && !list.query && !list.archived && !list.loading;

  return (
    <div className={styles.layout}>
      <main className={`${page.page} ${styles.main}`}>
        <div className={page.top}>
          <h1 className={page.title}>Products & services</h1>
        </div>

        {/* The tabs stay reachable even with no active item, so archived ones can always be restored. */}
        <ListToolbar
          searchLabel="Search products"
          query={list.query}
          onQuery={list.setQuery}
          archived={list.archived}
          onArchived={list.setArchived}
          addLabel="New item"
          onAdd={() => setSelection({ mode: "new" })}
        />
        {nothingAtAll && !list.error ? (
          <div className={page.empty}>
            <h2 className={page.emptyTitle}>What do you sell?</h2>
            <p className={page.emptyText}>
              Save a service or a product with its price and VAT rate once. On a quote or an invoice, pick it
              and the line fills itself in.
            </p>
            <div className={page.actions}>
              <Button onClick={() => setSelection({ mode: "new" })}>Add your first item</Button>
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
                  ? `Nothing matches "${list.query}".`
                  : list.archived
                    ? "No archived items."
                    : "No items yet."}
              </p>
            ) : (
              <table className={styles.table} aria-busy={list.loading}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th className={styles.hideSm}>Unit</th>
                    <th className={styles.num}>Price excl. VAT</th>
                    {vat.charged ? <th className={`${styles.num} ${styles.hideSm}`}>VAT</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((product) => (
                    <tr
                      key={product.id}
                      aria-current={product.id === selectedId ? "true" : undefined}
                      onClick={() => setSelection({ mode: "edit", product })}
                    >
                      <td>
                        <button
                          type="button"
                          className={styles.rowButton}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelection({ mode: "edit", product });
                          }}
                        >
                          <span className={styles.name}>{product.name}</span>
                          {product.description ? (
                            <span className={styles.sub}>{product.description}</span>
                          ) : null}
                        </button>
                      </td>
                      <td className={`${styles.hideSm} ${styles.muted}`}>{product.unit ?? "—"}</td>
                      <td className={styles.num}>{formatMoney(product.unitPriceMinor, currency)}</td>
                      {vat.charged ? (
                        <td className={`${styles.num} ${styles.hideSm} ${styles.muted}`}>
                          {formatRate(product.vatRateBp)}
                        </td>
                      ) : null}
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
        <ProductPanel
          key={selection.mode === "edit" ? selection.product.id : "new"}
          companyId={companyId}
          currency={currency}
          vat={vat}
          product={selection.mode === "edit" ? selection.product : null}
          onClose={() => setSelection(null)}
          onSaved={(product) => {
            list.upsert(product);
            setSelection({ mode: "edit", product });
          }}
        />
      ) : null}
    </div>
  );
}
