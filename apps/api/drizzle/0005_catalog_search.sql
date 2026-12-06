-- Clients and products: search within a company and duplicate protection.
--
-- Lists search by any part of a name ("nord" finds "Studio Nord SAS"). A b-tree can't serve '%nord%', so names
-- get trigram GIN indexes; btree_gin puts company_id in the same index, so one tenant's search never scans the
-- others' rows. Both extensions are trusted: the database owner can create them without superuser rights.
-- Once there is production data, indexes like these are created CONCURRENTLY in a migration of their own.

CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gin;--> statement-breakpoint
CREATE INDEX "clients_company_name_trgm_idx" ON "clients" USING gin ("company_id","name" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "clients_company_siren_uq" ON "clients" USING btree ("company_id",("identifiers" ->> 'siren')) WHERE "clients"."archived_at" IS NULL AND "clients"."identifiers" ? 'siren';--> statement-breakpoint
CREATE INDEX "products_company_name_trgm_idx" ON "products" USING gin ("company_id","name" gin_trgm_ops);
