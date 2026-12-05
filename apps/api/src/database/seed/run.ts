import { createDatabase } from "../client.js";
import { seedReferenceData } from "./seed.js";

const url = process.env.DATABASE_MIGRATION_URL;
if (!url) {
  process.stderr.write("DATABASE_MIGRATION_URL is not set\n");
  process.exit(1);
}

const { db, pool } = createDatabase(url, { max: 1 });
seedReferenceData(db)
  .then(() => process.stdout.write("Reference data seeded\n"))
  .catch((error: unknown) => {
    process.stderr.write(`Seed failed: ${String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
