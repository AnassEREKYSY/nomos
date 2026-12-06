"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./Panel.module.css";

interface PanelProps {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * The detail panel on the right of a list. On narrower screens it covers the page, and then behaves as a modal
 * dialog: the page behind is inert (no focus, not read by screen readers) and doesn't scroll. Escape closes it,
 * unless another layer (the phone menu) handled that Escape first. Focus moves into it when it opens and back to
 * where it was when it closes.
 */
const OVERLAY = "(max-width: 1080px)";

export function Panel({ title, subtitle, onClose, children, footer }: PanelProps) {
  const ref = useRef<HTMLElement>(null);
  const [overlay, setOverlay] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(OVERLAY);
    const update = () => setOverlay(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const panel = ref.current;
    if (!overlay || !panel) return;
    const behind = [
      ...Array.from(panel.parentElement?.children ?? []).filter((el) => el !== panel),
      ...Array.from(document.querySelectorAll("nav[aria-label='Main']")),
    ] as HTMLElement[];
    behind.forEach((el) => (el.inert = true));
    document.body.classList.add("scroll-locked");
    return () => {
      behind.forEach((el) => (el.inert = false));
      document.body.classList.remove("scroll-locked");
    };
  }, [overlay]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first =
      ref.current?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea") ??
      ref.current?.querySelector<HTMLElement>("button:not([data-close])");
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
    // Runs once per opening: the parent remounts the panel with a key when the record changes.
  }, []);

  return (
    <aside
      ref={ref}
      className={styles.panel}
      aria-label={title}
      role={overlay ? "dialog" : undefined}
      aria-modal={overlay ? true : undefined}
    >
      <header className={styles.head}>
        <div>
          <h2 className={styles.title}>{title}</h2>
          {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
        </div>
        <button type="button" data-close className={styles.close} onClick={onClose} aria-label="Close">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className={styles.body}>{children}</div>
      {footer ? <footer className={styles.foot}>{footer}</footer> : null}
    </aside>
  );
}
