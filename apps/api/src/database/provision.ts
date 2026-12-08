import { Client } from "pg";

/**
 * Creates or updates the two login roles production runs with, then exits. Runs as the owner, after the
 * migrations, in the one-shot `migrate` service of deploy/docker-compose.prod.yml.
 *
 * - nomos_api and nomos_worker are separate logins, both members of nomos_app: the same rights, but each shows up
 *   under its own name in pg_stat_activity and the logs, and one can be cut off without the other.
 * - Neither is a superuser nor BYPASSRLS, so row-level security applies to both; the API and the worker also
 *   refuse to start otherwise (role-check.ts).
 * - Passwords come from the server's environment and are set again on every deploy, so changing one in the
 *   server's .env is enough to rotate it.
 */
const LOGINS = [
  { role: "nomos_api", passwordVar: "NOMOS_API_DB_PASSWORD" },
  { role: "nomos_worker", passwordVar: "NOMOS_WORKER_DB_PASSWORD" },
] as const;

export async function provisionLogins(ownerUrl: string, env: NodeJS.ProcessEnv): Promise<void> {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    for (const { role, passwordVar } of LOGINS) {
      const password = env[passwordVar];
      if (!password || password.length < 24)
        throw new Error(`${passwordVar} must be set, 24 characters or more`);
      const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      const verb = exists.rowCount ? "ALTER" : "CREATE";
      // Role names are constants above; the password is escaped as a literal (ALTER ROLE takes no parameters).
      await client.query(
        `${verb} ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${client.escapeLiteral(password)}`,
      );
      await client.query(`GRANT nomos_app TO ${role}`);
      process.stdout.write(`${verb === "CREATE" ? "Created" : "Updated"} login ${role}\n`);
    }
  } finally {
    await client.end();
  }
}

if (typeof require !== "undefined" && require.main === module) {
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    process.stderr.write("DATABASE_MIGRATION_URL is not set\n");
    process.exit(1);
  }
  provisionLogins(url, process.env).catch((error: unknown) => {
    process.stderr.write(`Provisioning failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
