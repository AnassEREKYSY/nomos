-- Lists sorted by name read the same everywhere: the database default collation differs between CI (C.UTF-8),
-- a developer laptop and the production image (en_US.utf8). ICU's root collation is deterministic, so keyset
-- cursors on (name, id) stay exact, and it sorts "Éric" next to "Eric", not after "Zoé".
ALTER TABLE "clients" ALTER COLUMN "name" TYPE text COLLATE "und-x-icu";--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "name" TYPE text COLLATE "und-x-icu";--> statement-breakpoint
ALTER TABLE "companies" ALTER COLUMN "legal_name" TYPE text COLLATE "und-x-icu";
