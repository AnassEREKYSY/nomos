"use client";

import type { Page } from "@nomos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";

type Item = { id: string; name: string; archived: boolean };

/**
 * State of a searchable, paged list of clients or products. Search is debounced, and an answer that arrives after
 * a newer search started is dropped, so typing fast never shows results for an old query.
 */
export function useCatalog<T extends Item>(
  companyId: string,
  resource: "clients" | "products",
  initial: Page<T>,
) {
  const [items, setItems] = useState<T[]>(initial.items);
  const [nextCursor, setNextCursor] = useState<string | null>(initial.nextCursor);
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const first = useRef(true);

  const url = useCallback(
    (cursor: string | null) => {
      const params = new URLSearchParams({ limit: "50" });
      if (query.trim()) params.set("q", query.trim());
      if (archived) params.set("archived", "true");
      if (cursor) params.set("cursor", cursor);
      return `/companies/${companyId}/${resource}?${params.toString()}`;
    },
    [companyId, resource, query, archived],
  );

  useEffect(() => {
    // The server already rendered the first page of active items.
    if (first.current) {
      first.current = false;
      return;
    }
    const id = ++request.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const page = await api<Page<T>>(url(null));
        if (id !== request.current) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
        setError(null);
      } catch (caught) {
        if (id !== request.current) return;
        setError(caught instanceof ApiError ? caught.message : "We couldn't load the list.");
      } finally {
        if (id === request.current) setLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [url]);

  async function loadMore() {
    if (!nextCursor || loading) return;
    // Its own token: a search typed meanwhile makes this answer stale, and it then changes nothing.
    const id = ++request.current;
    setLoading(true);
    try {
      const page = await api<Page<T>>(url(nextCursor));
      if (id !== request.current) return;
      setItems((current) => {
        const known = new Set(current.map((c) => c.id));
        return [...current, ...page.items.filter((c) => !known.has(c.id))];
      });
      setNextCursor(page.nextCursor);
    } catch (caught) {
      if (id !== request.current) return;
      setError(caught instanceof ApiError ? caught.message : "We couldn't load more.");
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  /**
   * After a save: update the row in place, or drop it if it moved to the other tab. A new row is only added when
   * every row is already loaded and it matches the search; otherwise it comes with the page it belongs to.
   */
  function upsert(item: T) {
    setItems((current) => {
      const belongs = item.archived === archived;
      const index = current.findIndex((c) => c.id === item.id);
      if (index === -1) {
        const matches = item.name.toLowerCase().includes(query.trim().toLowerCase());
        return belongs && matches && nextCursor === null
          ? [...current, item].sort((a, b) => a.name.localeCompare(b.name))
          : current;
      }
      if (!belongs) return current.filter((c) => c.id !== item.id);
      const copy = current.slice();
      copy[index] = item;
      return copy;
    });
  }

  return { items, nextCursor, query, setQuery, archived, setArchived, loading, error, loadMore, upsert };
}
