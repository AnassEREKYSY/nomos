import { type InputHTMLAttributes, type ReactNode, useId } from "react";
import styles from "./Field.module.css";

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: ReactNode;
  error?: string;
  aside?: ReactNode;
}

/** A labelled input with its hint or error wired for screen readers. */
export function Field({ label, hint, error, aside, id, ...input }: FieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const describedBy = error || hint ? `${inputId}-note` : undefined;
  return (
    <div className={styles.field}>
      <div className={styles.labelRow}>
        <label htmlFor={inputId}>{label}</label>
        {aside}
      </div>
      <input
        id={inputId}
        className={styles.input}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...input}
      />
      {error ? (
        <span id={describedBy} className={styles.error}>
          {error}
        </span>
      ) : hint ? (
        <span id={describedBy} className={styles.hint}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}
