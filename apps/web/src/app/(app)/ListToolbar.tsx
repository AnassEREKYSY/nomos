"use client";

import { Button } from "@/components/Button";
import styles from "./Catalog.module.css";

interface ListToolbarProps {
  searchLabel: string;
  query: string;
  onQuery: (value: string) => void;
  archived: boolean;
  onArchived: (value: boolean) => void;
  addLabel: string;
  onAdd: () => void;
}

export function ListToolbar(props: ListToolbarProps) {
  return (
    <div className={styles.toolbar}>
      <div className={styles.search} role="search">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          aria-label={props.searchLabel}
          placeholder={props.searchLabel}
          value={props.query}
          maxLength={100}
          onChange={(event) => props.onQuery(event.target.value)}
        />
      </div>
      <div className={styles.tabs} role="group" aria-label="Show">
        <button type="button" aria-pressed={!props.archived} onClick={() => props.onArchived(false)}>
          Active
        </button>
        <button type="button" aria-pressed={props.archived} onClick={() => props.onArchived(true)}>
          Archived
        </button>
      </div>
      <span className={styles.spacer} />
      <Button onClick={props.onAdd}>{props.addLabel}</Button>
    </div>
  );
}
