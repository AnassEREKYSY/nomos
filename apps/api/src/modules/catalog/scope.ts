/** Who is asking and for which company: the tenant context of every catalog query. */
export interface Scope {
  companyId: string;
  userId: string;
}

/** True when Postgres refused a row because of the named unique constraint or index. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const pg = e as { code?: string; constraint?: string };
    if (pg.code === "23505" && pg.constraint === constraint) return true;
  }
  return false;
}
