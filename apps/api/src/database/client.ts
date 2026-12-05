import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema/index.js";

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface DatabaseHandle {
  db: Database;
  pool: Pool;
}

export function createDatabase(
  url: string,
  options: Omit<PoolConfig, "connectionString"> = {},
): DatabaseHandle {
  const pool = new Pool({
    connectionString: url,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // A runaway query must not hold a connection forever.
    statement_timeout: 10_000,
    application_name: "nomos-api",
    ...options,
  });
  return { db: drizzle(pool, { schema, casing: "snake_case" }), pool };
}

export interface TenantContext {
  companyId: string | null;
  userId: string | null;
}

/**
 * Runs `work` in a transaction scoped to one tenant.
 * Row-level security reads these settings: every query inside only sees the rows of `companyId`.
 * set_config(..., true) is transaction-local, so the context can never leak to another request
 * that reuses the same pooled connection.
 */
export async function withTenant<T>(
  db: Database,
  context: TenantContext,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.company_id', ${context.companyId ?? ""}, true),
                 set_config('app.user_id', ${context.userId ?? ""}, true)`,
    );
    return work(tx);
  });
}
