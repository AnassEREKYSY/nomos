import { type Pool } from "pg";

export interface RoleAttributes {
  role: string;
  superuser: boolean;
  bypassRls: boolean;
}

/** What the connected role may skip. Row-level security is the tenant wall; these two attributes walk around it. */
export async function connectedRole(pool: Pool): Promise<RoleAttributes> {
  const { rows } = await pool.query<{ role: string; superuser: boolean; bypass_rls: boolean }>(
    "SELECT rolname AS role, rolsuper AS superuser, rolbypassrls AS bypass_rls FROM pg_roles WHERE rolname = current_user",
  );
  const row = rows[0];
  if (!row) throw new Error("Could not read the database role");
  return { role: row.role, superuser: row.superuser, bypassRls: row.bypass_rls };
}

/**
 * A superuser or BYPASSRLS role ignores every row-level policy: one company would see another's data, and the
 * reminder scan would find nothing (Sprint 4). Production refuses to start that way; elsewhere it is a warning,
 * because local tooling often connects as the owner.
 */
export function roleProblem(attributes: RoleAttributes): string | null {
  if (!attributes.superuser && !attributes.bypassRls) return null;
  const why = attributes.superuser ? "a superuser" : "a BYPASSRLS role";
  return `DATABASE_URL connects as ${attributes.role}, ${why}: row-level security would not apply. Use the restricted application role.`;
}
