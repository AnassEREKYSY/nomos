"use client";

import { useState } from "react";
import { Button } from "@/components/Button";
import styles from "./ConnectClaude.module.css";

/** A value to paste somewhere else, with a Copy button that says when it worked. */
export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard refused (older browser, permissions): the text stays selectable in the field.
      setCopied(false);
    }
  }

  return (
    <div className={styles.copy}>
      <code className={styles.value}>{value}</code>
      <Button variant="secondary" onClick={() => void copy()} aria-live="polite">
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
