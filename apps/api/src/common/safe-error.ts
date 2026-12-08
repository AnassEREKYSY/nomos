/**
 * Error text that is safe to log. A failed query's message carries the SQL and every parameter (client names,
 * addresses, emails, invoice lines): for those only the PostgreSQL code, constraint and table are kept. Anything
 * else keeps its message, with credentials in URLs masked and the length capped.
 */
export function pgCode(error: unknown): string | undefined {
  return pgField(error, "code", /^[0-9A-Z]{5}$/);
}

/** A failed query from Drizzle: its message holds the SQL and the parameters, whatever went wrong underneath. */
export function isQueryError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { name?: unknown; query?: unknown; params?: unknown };
  return e.name === "DrizzleQueryError" || ("query" in e && "params" in e);
}

export function safeErrorText(error: unknown): string {
  const code = pgCode(error);
  if (!code && isQueryError(error)) {
    // No SQLSTATE: the connection failed, timed out or reset. Keep the cause's kind, never the query.
    const cause = (error as { cause?: unknown }).cause;
    const kind =
      (cause && typeof cause === "object" && typeof (cause as { code?: unknown }).code === "string"
        ? (cause as { code: string }).code
        : cause instanceof Error
          ? cause.name
          : undefined) ?? "unknown cause";
    return `query failed (${kind})`;
  }
  if (code) {
    const constraint = pgField(error, "constraint");
    const table = pgField(error, "table");
    return [`database error ${code}`, constraint && `constraint ${constraint}`, table && `table ${table}`]
      .filter(Boolean)
      .join(", ");
  }
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\/\/[^@\s]+@/g, "//***@").slice(0, 300);
}

function pgField(error: unknown, field: string, shape?: RegExp): string | undefined {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const value = (e as Record<string, unknown>)[field];
    if (typeof value === "string" && (!shape || shape.test(value))) return value;
  }
  return undefined;
}
