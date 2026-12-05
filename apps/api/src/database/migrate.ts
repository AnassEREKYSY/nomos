import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import path from "node:path";

/**
 * Applies pending migrations. Runs with the owner role (DATABASE_MIGRATION_URL),
 * never with the restricted role the API uses at runtime.
 */
export async function runMigrations(url: string, migrationsFolder: string): Promise<void> {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}

if (typeof require !== "undefined" && require.main === module) {
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    process.stderr.write("DATABASE_MIGRATION_URL is not set\n");
    process.exit(1);
  }
  runMigrations(url, path.resolve(__dirname, "../../drizzle"))
    .then(() => process.stdout.write("Migrations applied\n"))
    .catch((error: unknown) => {
      process.stderr.write(`Migration failed: ${String(error)}\n`);
      process.exit(1);
    });
}
