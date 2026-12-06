"use client";

import type { DocumentSummary, Page } from "@nomos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";

/**
 * State of a paged list of invoices or quotes, filtered by a tab (a set of statuses) and a search. As with the
 * catalog lists, an answer that arrives after a newer request started is dropped.
 */
export function useDocuments(
  companyId: string,
  resource: "invoices" | "quotes",
  initial: Page<DocumentSummary>,
) {
  const [items, setItems] = useState(initial.items);
  const [nextCursor, setNextCursor] = useState(initial.nextCursor);
  const [query, setQuery] = useState("");
  const [statuses, setStatuses] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const first = useRef(true);

  const url = useCallback(
    (cursor: string | null) => {
      const params = new URLSearchParams({ limit: "50" });
      if (query.trim()) params.set("q", query.trim());
      if (statuses.length > 0) params.set("status", statuses.join(","));
      if (cursor) params.set("cursor", cursor);
      return `/companies/${companyId}/${resource}?${params.toString()}`;
    },
    [companyId, resource, query, statuses],
  );

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const id = ++request.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const page = await api<Page<DocumentSummary>>(url(null));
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
    const id = ++request.current;
    setLoading(true);
    try {
      const page = await api<Page<DocumentSummary>>(url(nextCursor));
      if (id !== request.current) return;
      setItems((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (caught) {
      if (id === request.current) {
        setError(caught instanceof ApiError ? caught.message : "We couldn't load more.");
      }
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  return { items, nextCursor, query, setQuery, statuses, setStatuses, loading, error, loadMore };
}
