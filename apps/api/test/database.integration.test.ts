import { resolveRules } from "@nomos/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle, withTenant } from "../src/database/client.js";
import { runMigrations } from "../src/database/migrate.js";
import {
  clients,
  companies,
  invoiceLines,
  invoices,
  legalForms,
  memberships,
  payments,
  ruleSets,
  users,
} from "../src/database/schema/index.js";
import { seedReferenceData } from "../src/database/seed/seed.js";
import { nextSequenceValue } from "../src/database/sequences.js";

/**
 * Runs against a real, empty Postgres. Needs DATABASE_MIGRATION_URL pointing at a role that owns the database
 * and may create roles (the CI service user). The test creates its own restricted login role, member of
 * nomos_app, to prove that row-level security holds for the role the API really uses.
 */
/** Drizzle wraps driver errors ("Failed query: ..."): assert on the Postgres message underneath. */
async function expectDbError(work: Promise<unknown>, pattern: RegExp): Promise<void> {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, "expected the database to refuse").toBeInstanceOf(Error);
  const cause = (error as Error & { cause?: Error }).cause;
  expect(`${(error as Error).message} ${cause?.message ?? ""}`).toMatch(pattern);
}

const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const APP_ROLE = "nomos_api_test";
const APP_PASSWORD = "integration-test-only";

describe.skipIf(!ownerUrl)("database (integration)", () => {
  let owner: DatabaseHandle;
  let app: DatabaseHandle;
  let legalFormId: string;
  let userA: string;
  let userB: string;
  let companyA: string;
  let companyB: string;

  beforeAll(async () => {
    const url = ownerUrl as string;
    await runMigrations(url, path.resolve(__dirname, "../drizzle"));

    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
        CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' IN ROLE nomos_app;
      END IF; END $$;`);
    await admin.end();

    owner = createDatabase(url, { max: 2 });
    const appUrl = new URL(url);
    appUrl.username = APP_ROLE;
    appUrl.password = APP_PASSWORD;
    app = createDatabase(appUrl.toString(), { max: 25 });

    await seedReferenceData(owner.db);
    await seedReferenceData(owner.db); // idempotent

    const [micro] = await owner.db
      .select({ id: legalForms.id })
      .from(legalForms)
      .where(and(eq(legalForms.countryCode, "FR"), eq(legalForms.code, "micro")));
    legalFormId = micro!.id;

    // Users are created by the app role (sign-up has no tenant yet).
    const suffix = Date.now();
    [userA, userB] = (await Promise.all(
      ["a", "b"].map(async (name) => {
        const [row] = await app.db
          .insert(users)
          .values({ email: `${name}-${suffix}@example.com`, passwordHash: "x", fullName: name })
          .returning({ id: users.id });
        return row!.id;
      }),
    )) as [string, string];

    // Onboarding: create the company, then make the creator its owner inside the new company's context.
    const onboard = async (userId: string, name: string) => {
      const companyId = await withTenant(app.db, { companyId: null, userId }, async (tx) => {
        const id = crypto.randomUUID();
        await tx
          .insert(companies)
          .values({ id, countryCode: "FR", legalFormId, legalName: name, currency: "EUR" });
        return id;
      });
      await withTenant(app.db, { companyId, userId }, (tx) =>
        tx.insert(memberships).values({ companyId, userId, role: "owner" }),
      );
      return companyId;
    };
    companyA = await onboard(userA, "Company A");
    companyB = await onboard(userB, "Company B");

    await withTenant(app.db, { companyId: companyB, userId: userB }, (tx) =>
      tx.insert(clients).values({ companyId: companyB, kind: "business", name: "Secret client of B" }),
    );
  }, 60_000);

  afterAll(async () => {
    await app?.pool.end();
    await owner?.pool.end();
  });

  describe("rules engine data", () => {
    it("resolves the French micro-entrepreneur rules from the database", async () => {
      const rows = await app.db
        .select()
        .from(ruleSets)
        .where(and(eq(ruleSets.countryCode, "FR"), isNull(ruleSets.regionId)));
      const country = rows.find((r) => r.legalFormId === null)!;
      const micro = rows.find((r) => r.legalFormId === legalFormId)!;

      const rules = resolveRules(country.data, micro.data);
      expect(rules.vat.charged).toBe(false);
      expect(rules.mentions.map((m) => m.key)).toEqual(
        expect.arrayContaining(["late_penalty", "vat_exemption", "individual_entrepreneur"]),
      );
      expect(rules.thresholds.find((t) => t.key === "micro_ceiling_services")?.amountMinor).toBe(8_360_000);
    });

    it("refuses two overlapping periods for the same scope", async () => {
      await expectDbError(
        owner.db.insert(ruleSets).values({ countryCode: "FR", validFrom: "2026-06-01", data: {} }),
        /rule_sets_no_overlap_ex/,
      );
    });

    it("lets the application role read rules but never change them", async () => {
      await expectDbError(
        app.db.update(ruleSets).set({ version: 99 }).where(eq(ruleSets.countryCode, "FR")),
        /permission denied/,
      );
    });
  });

  describe("tenant isolation (row-level security)", () => {
    it("never shows another company's rows", async () => {
      const visible = await withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
        tx.select().from(clients),
      );
      expect(visible.find((c) => c.name === "Secret client of B")).toBeUndefined();
    });

    it("shows nothing when the tenant context is missing (fails closed)", async () => {
      const visible = await withTenant(app.db, { companyId: null, userId: null }, (tx) =>
        tx.select().from(clients),
      );
      expect(visible).toEqual([]);
    });

    it("refuses to write a row into another company", async () => {
      await expectDbError(
        withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
          tx.insert(clients).values({ companyId: companyB, kind: "business", name: "Injected" }),
        ),
        /row-level security/,
      );
    });

    it("refuses joining someone else's company", async () => {
      await expectDbError(
        withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
          tx.insert(memberships).values({ companyId: companyB, userId: userA, role: "owner" }),
        ),
        /row-level security/,
      );
    });

    it("refuses to point at another company's client, even knowing its id", async () => {
      const [secret] = await withTenant(app.db, { companyId: companyB, userId: userB }, (tx) =>
        tx.select({ id: clients.id }).from(clients),
      );
      await expectDbError(
        withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
          tx.insert(invoices).values({ companyId: companyA, clientId: secret!.id, currency: "EUR" }),
        ),
        /invoices_client_fk/,
      );
    });

    it("lists only the companies the user belongs to", async () => {
      const visible = await withTenant(app.db, { companyId: null, userId: userA }, (tx) =>
        tx.select({ id: companies.id }).from(companies),
      );
      expect(visible.map((c) => c.id)).toEqual([companyA]);
    });
  });

  describe("issued invoices are immutable", () => {
    let invoiceId: string;
    let clientId: string;
    const ctx = () => ({ companyId: companyA, userId: userA });

    beforeAll(async () => {
      invoiceId = await withTenant(app.db, ctx(), async (tx) => {
        const [client] = await tx
          .insert(clients)
          .values({ companyId: companyA, kind: "business", name: "Client A" })
          .returning({ id: clients.id });
        clientId = client!.id;
        const [invoice] = await tx
          .insert(invoices)
          .values({ companyId: companyA, clientId: client!.id, currency: "EUR" })
          .returning({ id: invoices.id });
        await tx.insert(invoiceLines).values({
          companyId: companyA,
          invoiceId: invoice!.id,
          position: 1,
          description: "Design work",
          quantity: "2",
          unitPriceMinor: 50_000,
          subtotalMinor: 100_000,
          vatMinor: 0,
          totalMinor: 100_000,
        });
        await tx
          .update(invoices)
          .set({
            status: "issued",
            number: "F-2026-00001",
            issueDate: "2026-12-05",
            dueDate: "2027-01-04",
            issuedAt: new Date(),
            subtotalMinor: 100_000,
            totalMinor: 100_000,
            vatCharged: false,
          })
          .where(eq(invoices.id, invoice!.id));
        return invoice!.id;
      });
    });

    it("refuses to change the amounts", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), (tx) =>
          tx.update(invoices).set({ totalMinor: 1, subtotalMinor: 1 }).where(eq(invoices.id, invoiceId)),
        ),
        /immutable/,
      );
    });

    it("refuses to edit a line", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), (tx) =>
          tx.update(invoiceLines).set({ description: "Edited" }).where(eq(invoiceLines.invoiceId, invoiceId)),
        ),
        /issued invoice/,
      );
    });

    it("refuses to add a line", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), (tx) =>
          tx.insert(invoiceLines).values({
            companyId: companyA,
            invoiceId,
            position: 2,
            description: "Sneaky extra",
            quantity: "1",
            unitPriceMinor: 1,
            subtotalMinor: 1,
            vatMinor: 0,
            totalMinor: 1,
          }),
        ),
        /issued invoice/,
      );
    });

    it("refuses to move a line from the issued invoice to a draft", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), async (tx) => {
          const [draft] = await tx
            .insert(invoices)
            .values({ companyId: companyA, clientId: clientId, currency: "EUR" })
            .returning({ id: invoices.id });
          await tx
            .update(invoiceLines)
            .set({ invoiceId: draft!.id })
            .where(eq(invoiceLines.invoiceId, invoiceId));
        }),
        /issued invoice/,
      );
    });

    it("refuses to change the printed notes", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), (tx) =>
          tx.update(invoices).set({ notes: "Changed after issue" }).where(eq(invoices.id, invoiceId)),
        ),
        /immutable/,
      );
    });

    it("refuses to create an invoice directly as issued", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), (tx) =>
          tx.insert(invoices).values({
            companyId: companyA,
            clientId,
            currency: "EUR",
            status: "issued",
            number: "F-FAKE-1",
            issueDate: "2026-12-05",
            issuedAt: new Date(),
          }),
        ),
        /created as a draft/,
      );
    });

    it("refuses to delete it", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), (tx) => tx.delete(invoices).where(eq(invoices.id, invoiceId))),
        /cannot be deleted/,
      );
    });

    it("still records payments", async () => {
      await withTenant(app.db, ctx(), (tx) =>
        tx
          .update(invoices)
          .set({ status: "paid", amountPaidMinor: 100_000 })
          .where(eq(invoices.id, invoiceId)),
      );
      const [row] = await withTenant(app.db, ctx(), (tx) =>
        tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId)),
      );
      expect(row?.status).toBe("paid");
    });

    it("refuses to cancel a paid invoice directly", async () => {
      await expectDbError(
        withTenant(app.db, ctx(), (tx) =>
          tx.update(invoices).set({ status: "cancelled" }).where(eq(invoices.id, invoiceId)),
        ),
        /cannot go from paid to cancelled/,
      );
    });

    it("refuses a payment on another company's invoice or on an unknown invoice", async () => {
      const [foreign] = await withTenant(app.db, { companyId: companyB, userId: userB }, async (tx) => {
        const [c] = await tx.select({ id: clients.id }).from(clients);
        return tx
          .insert(invoices)
          .values({ companyId: companyB, clientId: c!.id, currency: "EUR" })
          .returning({ id: invoices.id });
      });
      for (const target of [foreign!.id, crypto.randomUUID()]) {
        await expectDbError(
          withTenant(app.db, ctx(), (tx) =>
            tx.insert(payments).values({
              companyId: companyA,
              invoiceId: target,
              amountMinor: 100,
              paidOn: "2026-12-05",
              method: "bank_transfer",
            }),
          ),
          /payments_invoice_fk/,
        );
      }
    });

    it("lets a user account be deleted after it issued invoices", async () => {
      const [creator] = await app.db
        .insert(users)
        .values({ email: `creator-${Date.now()}@example.com`, passwordHash: "x", fullName: "Creator" })
        .returning({ id: users.id });
      const issued = await withTenant(app.db, ctx(), async (tx) => {
        const [inv] = await tx
          .insert(invoices)
          .values({ companyId: companyA, clientId, currency: "EUR", createdBy: creator!.id })
          .returning({ id: invoices.id });
        await tx
          .update(invoices)
          .set({
            status: "issued",
            number: `F-DEL-${Date.now()}`,
            issueDate: "2026-12-05",
            issuedAt: new Date(),
            vatCharged: true,
          })
          .where(eq(invoices.id, inv!.id));
        return inv!.id;
      });
      await owner.db.delete(users).where(eq(users.id, creator!.id));
      const [row] = await withTenant(app.db, ctx(), (tx) =>
        tx
          .select({ createdBy: invoices.createdBy, status: invoices.status })
          .from(invoices)
          .where(eq(invoices.id, issued)),
      );
      expect(row).toEqual({ createdBy: null, status: "issued" });
    });

    it("deletes a draft invoice together with its lines", async () => {
      await withTenant(app.db, ctx(), async (tx) => {
        const [draft] = await tx
          .insert(invoices)
          .values({ companyId: companyA, clientId, currency: "EUR" })
          .returning({ id: invoices.id });
        await tx.insert(invoiceLines).values({
          companyId: companyA,
          invoiceId: draft!.id,
          position: 1,
          description: "Draft line",
          quantity: "1",
          unitPriceMinor: 100,
          subtotalMinor: 100,
          vatMinor: 0,
          totalMinor: 100,
        });
        await tx.delete(invoices).where(eq(invoices.id, draft!.id));
        const left = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, draft!.id));
        expect(left).toEqual([]);
      });
    });
  });

  describe("gapless numbering", () => {
    it("gives 20 concurrent issuers 20 distinct consecutive numbers", async () => {
      const values = await Promise.all(
        Array.from({ length: 20 }, () =>
          withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
            nextSequenceValue(tx, "invoice", "concurrency-test"),
          ),
        ),
      );
      expect([...values].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    });

    it("returns the number when the transaction rolls back", async () => {
      await expect(
        withTenant(app.db, { companyId: companyA, userId: userA }, async (tx) => {
          await nextSequenceValue(tx, "invoice", "rollback-test");
          throw new Error("issue failed");
        }),
      ).rejects.toThrow("issue failed");
      const value = await withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
        nextSequenceValue(tx, "invoice", "rollback-test"),
      );
      expect(value).toBe(1);
    });
  });

  it("keeps the audit log append-only", async () => {
    // Writing an entry works...
    await withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
      tx.execute(
        sql`INSERT INTO audit_log (company_id, user_id, action, entity) VALUES (${companyA}, ${userA}, 'test', 'test')`,
      ),
    );
    // ...removing or rewriting one does not.
    await expectDbError(
      withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
        tx.execute(sql`DELETE FROM audit_log WHERE company_id = ${companyA}`),
      ),
      /permission denied for table audit_log/,
    );
    await expectDbError(
      withTenant(app.db, { companyId: companyA, userId: userA }, (tx) =>
        tx.execute(sql`UPDATE audit_log SET action = 'forged' WHERE company_id = ${companyA}`),
      ),
      /permission denied for table audit_log/,
    );
  });
});
