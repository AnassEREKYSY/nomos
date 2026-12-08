import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { provisionLogins } from "../src/database/provision.js";
import path from "node:path";
import { runMigrations } from "../src/database/migrate.js";

const ownerUrl = process.env.DATABASE_MIGRATION_URL as string;
const random = () => randomBytes(24).toString("hex");

function as(role: string, secret: string): Client {
  const url = new URL(ownerUrl);
  url.username = role;
  url.password = secret;
  return new Client({ connectionString: url.toString() });
}

describe("production login roles", () => {
  it("creates the API and worker logins, restricted, and rotates their passwords on the next run", async () => {
    await runMigrations(ownerUrl, path.resolve(__dirname, "../drizzle"));
    const first = { NOMOS_API_DB_PASSWORD: random(), NOMOS_WORKER_DB_PASSWORD: random() };
    await provisionLogins(ownerUrl, first);
    await provisionLogins(ownerUrl, first); // A second deploy changes nothing.

    // NOMOS_API_DB_PASSWORD is nomos_api's, NOMOS_WORKER_DB_PASSWORD is nomos_worker's.
    for (const [variable, secret] of Object.entries(first)) {
      const client = as(`nomos_${variable.split("_")[1]?.toLowerCase()}`, secret);
      await client.connect();
      const { rows } = await client.query(
        `SELECT r.rolsuper, r.rolbypassrls, pg_has_role(current_user, 'nomos_app', 'member') AS app
         FROM pg_roles r WHERE r.rolname = current_user`,
      );
      expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, app: true });
      await client.end();
    }

    const next = random();
    await provisionLogins(ownerUrl, { ...first, NOMOS_API_DB_PASSWORD: next });
    await expect(as("nomos_api", first.NOMOS_API_DB_PASSWORD).connect()).rejects.toThrow(/password/);
    const rotated = as("nomos_api", next);
    await rotated.connect();
    await rotated.end();
  });

  it("refuses a missing or short password", async () => {
    await expect(provisionLogins(ownerUrl, { NOMOS_API_DB_PASSWORD: random().slice(0, 8) })).rejects.toThrow(
      /NOMOS_API_DB_PASSWORD must be set/,
    );
  });
});
