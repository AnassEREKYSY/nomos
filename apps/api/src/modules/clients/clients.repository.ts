import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type Client,
  type CreateClientInput,
  type ListQuery,
  type Page,
  type UpdateClientInput,
} from "@nomos/shared";
import { and, asc, eq, ilike, isNotNull, isNull, sql } from "drizzle-orm";
import { containsPattern, decodeCursor, toPage } from "../../common/pagination.js";
import { type DatabaseHandle, type Transaction, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { clients } from "../../database/schema/index.js";
import { type Scope, isUniqueViolation } from "../catalog/scope.js";

type Row = typeof clients.$inferSelect;

function toClient(row: Row): Client {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    email: row.email,
    phone: row.phone,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    postalCode: row.postalCode,
    city: row.city,
    addressCountryCode: row.addressCountryCode,
    vatNumber: row.vatNumber,
    siren: row.identifiers.siren ?? null,
    noSiren: Boolean(row.identifiers.noSiren),
    notes: row.notes,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Maps the API's fields to columns. `siren` lives in the identifiers JSON, next to future country identifiers. */
function toColumns(input: UpdateClientInput, current?: Row) {
  const { siren, noSiren, ...rest } = input;
  const columns: Partial<typeof clients.$inferInsert> = { ...rest };
  if (siren !== undefined || noSiren !== undefined) {
    const identifiers = { ...(current?.identifiers ?? {}) };
    if (siren === null) delete identifiers.siren;
    else if (siren !== undefined) identifiers.siren = siren;
    if (noSiren === true && !identifiers.siren) identifiers.noSiren = "1";
    else if (noSiren !== undefined || identifiers.siren) delete identifiers.noSiren;
    columns.identifiers = identifiers;
  }
  return columns;
}

const DUPLICATE = "A client with this SIREN already exists";

/**
 * Every query runs inside withTenant: row-level security limits it to the company, and the explicit company_id
 * filters below are the second lock, not the only one.
 */
@Injectable()
export class ClientsRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  list(scope: Scope, query: ListQuery): Promise<Page<Client>> {
    const cursor = decodeCursor(query.cursor);
    return withTenant(this.database.db, scope, async (tx) => {
      const rows = await tx
        .select()
        .from(clients)
        .where(
          and(
            eq(clients.companyId, scope.companyId),
            query.archived ? isNotNull(clients.archivedAt) : isNull(clients.archivedAt),
            query.q ? ilike(clients.name, containsPattern(query.q)) : undefined,
            cursor ? sql`(${clients.name}, ${clients.id}) > (${cursor.n}, ${cursor.i}::uuid)` : undefined,
          ),
        )
        .orderBy(asc(clients.name), asc(clients.id))
        .limit(query.limit + 1);
      return toPage(rows, query.limit, toClient);
    });
  }

  async get(scope: Scope, clientId: string): Promise<Client> {
    return toClient(await withTenant(this.database.db, scope, (tx) => this.find(tx, scope, clientId)));
  }

  async create(scope: Scope, input: CreateClientInput): Promise<Client> {
    try {
      const [row] = await withTenant(this.database.db, scope, (tx) =>
        tx
          .insert(clients)
          .values({ ...toColumns(input), kind: input.kind, name: input.name, companyId: scope.companyId })
          .returning(),
      );
      return toClient(row as Row);
    } catch (error) {
      if (isUniqueViolation(error, "clients_company_siren_uq")) throw new ConflictException(DUPLICATE);
      throw error;
    }
  }

  async update(scope: Scope, clientId: string, input: UpdateClientInput): Promise<Client> {
    try {
      return await withTenant(this.database.db, scope, async (tx) => {
        const current = await this.find(tx, scope, clientId, true);
        const [row] = await tx
          .update(clients)
          .set(toColumns(input, current))
          .where(and(eq(clients.companyId, scope.companyId), eq(clients.id, clientId)))
          .returning();
        return toClient(row as Row);
      });
    } catch (error) {
      if (isUniqueViolation(error, "clients_company_siren_uq")) throw new ConflictException(DUPLICATE);
      throw error;
    }
  }

  /** Archiving hides a client from lists and pickers but keeps it, since issued invoices point at it. */
  async setArchived(scope: Scope, clientId: string, archived: boolean): Promise<Client> {
    try {
      const rows = await withTenant(this.database.db, scope, (tx) =>
        tx
          .update(clients)
          .set({ archivedAt: archived ? sql`coalesce(${clients.archivedAt}, now())` : null })
          .where(and(eq(clients.companyId, scope.companyId), eq(clients.id, clientId)))
          .returning(),
      );
      if (!rows[0]) throw new NotFoundException("Client not found");
      return toClient(rows[0]);
    } catch (error) {
      // Restoring a client whose SIREN was re-created meanwhile.
      if (isUniqueViolation(error, "clients_company_siren_uq")) throw new ConflictException(DUPLICATE);
      throw error;
    }
  }

  private async find(tx: Transaction, scope: Scope, clientId: string, forUpdate = false): Promise<Row> {
    const base = tx
      .select()
      .from(clients)
      .where(and(eq(clients.companyId, scope.companyId), eq(clients.id, clientId)));
    const rows = forUpdate ? await base.for("update") : await base;
    if (!rows[0]) throw new NotFoundException("Client not found");
    return rows[0];
  }
}
