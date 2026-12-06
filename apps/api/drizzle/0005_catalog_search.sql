-- Clients and products: fast search and duplicate protection.
--
-- Lists search by any part of a name ("nord" finds "Studio Nord SAS"). A b-tree can't serve '%nord%', so the
-- names get trigram indexes. Lists are sorted by name then id, which the existing (company_id, name) indexes
-- serve for keyset pagination.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS clients_name_trgm_idx ON clients USING gin (name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS products_name_trgm_idx ON products USING gin (name gin_trgm_ops);
--> statement-breakpoint

-- One active client per SIREN in a company: creating the same business twice is almost always a mistake, and
-- two copies would split its invoice history. Archived clients don't count, so a client can be re-created.
CREATE UNIQUE INDEX IF NOT EXISTS clients_company_siren_uq
  ON clients (company_id, (identifiers ->> 'siren'))
  WHERE archived_at IS NULL AND identifiers ? 'siren';
