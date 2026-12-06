import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type CreateProductInput,
  type ListQuery,
  type Page,
  type Product,
  type UpdateProductInput,
} from "@nomos/shared";
import { and, asc, eq, ilike, isNotNull, isNull, sql } from "drizzle-orm";
import { type PgUpdateSetSource } from "drizzle-orm/pg-core";
import { containsPattern, decodeCursor, toPage } from "../../common/pagination.js";
import { type DatabaseHandle, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { products } from "../../database/schema/index.js";
import { type Scope } from "../catalog/scope.js";

type Row = typeof products.$inferSelect;

function toProduct(row: Row): Product {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    unit: row.unit,
    unitPriceMinor: row.unitPriceMinor,
    vatRateBp: row.vatRateBp,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The company's catalogue. An invoice line copies name, price and VAT rate when it is written, so editing or
 * archiving a product never changes an invoice already issued.
 */
@Injectable()
export class ProductsRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  list(scope: Scope, query: ListQuery): Promise<Page<Product>> {
    const cursor = decodeCursor(query.cursor);
    return withTenant(this.database.db, scope, async (tx) => {
      const rows = await tx
        .select()
        .from(products)
        .where(
          and(
            eq(products.companyId, scope.companyId),
            query.archived ? isNotNull(products.archivedAt) : isNull(products.archivedAt),
            query.q ? ilike(products.name, containsPattern(query.q)) : undefined,
            cursor ? sql`(${products.name}, ${products.id}) > (${cursor.n}, ${cursor.i}::uuid)` : undefined,
          ),
        )
        .orderBy(asc(products.name), asc(products.id))
        .limit(query.limit + 1);
      return toPage(rows, query.limit, toProduct);
    });
  }

  async get(scope: Scope, productId: string): Promise<Product> {
    const rows = await withTenant(this.database.db, scope, (tx) =>
      tx
        .select()
        .from(products)
        .where(and(eq(products.companyId, scope.companyId), eq(products.id, productId))),
    );
    if (!rows[0]) throw new NotFoundException("Product not found");
    return toProduct(rows[0]);
  }

  async create(scope: Scope, input: CreateProductInput): Promise<Product> {
    const [row] = await withTenant(this.database.db, scope, (tx) =>
      tx
        .insert(products)
        .values({ ...input, companyId: scope.companyId })
        .returning(),
    );
    return toProduct(row as Row);
  }

  async update(scope: Scope, productId: string, input: UpdateProductInput): Promise<Product> {
    return this.write(scope, productId, input);
  }

  async setArchived(scope: Scope, productId: string, archived: boolean): Promise<Product> {
    // Archiving twice keeps the first date.
    return this.write(scope, productId, {
      archivedAt: archived ? sql`coalesce(${products.archivedAt}, now())` : null,
    });
  }

  private async write(
    scope: Scope,
    productId: string,
    values: PgUpdateSetSource<typeof products>,
  ): Promise<Product> {
    const rows = await withTenant(this.database.db, scope, (tx) =>
      tx
        .update(products)
        .set(values)
        .where(and(eq(products.companyId, scope.companyId), eq(products.id, productId)))
        .returning(),
    );
    if (!rows[0]) throw new NotFoundException("Product not found");
    return toProduct(rows[0]);
  }
}
