DROP INDEX "invoices_quote_idx";--> statement-breakpoint
-- Added empty, filled below, then required: no country may fall back to UTC legal dates by accident.
ALTER TABLE "countries" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "payment_term_days" smallint;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "vat_charged" boolean;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "validity_days" smallint;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "vat_charged" boolean;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_quote_uq" ON "invoices" USING btree ("quote_id") WHERE "invoices"."quote_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_vat_regime_ck" CHECK ("invoices"."status" = 'draft' OR "invoices"."vat_charged" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_sent_ck" CHECK ("quotes"."status" = 'draft' OR ("quotes"."number" IS NOT NULL AND "quotes"."issue_date" IS NOT NULL AND "quotes"."sent_at" IS NOT NULL AND "quotes"."valid_until" IS NOT NULL AND "quotes"."vat_charged" IS NOT NULL));
--> statement-breakpoint
-- Countries already seeded get their legal time zone; the seed only inserts missing rows.
UPDATE countries SET time_zone = CASE code
  WHEN 'FR' THEN 'Europe/Paris'
  WHEN 'BE' THEN 'Europe/Brussels'
  WHEN 'MA' THEN 'Africa/Casablanca'
  WHEN 'US' THEN 'America/New_York'
  ELSE time_zone END;
--> statement-breakpoint
ALTER TABLE countries ALTER COLUMN time_zone SET NOT NULL;
--> statement-breakpoint
ALTER TABLE invoices ADD CONSTRAINT invoices_term_ck CHECK (payment_term_days IS NULL OR payment_term_days BETWEEN 0 AND 365);
--> statement-breakpoint
ALTER TABLE quotes ADD CONSTRAINT quotes_validity_days_ck CHECK (validity_days IS NULL OR validity_days BETWEEN 1 AND 365);
--> statement-breakpoint
-- A sent quote is a commitment to the client: like an issued invoice, it is frozen. Only its status may move,
-- and only forward: sent -> accepted / refused / expired. Same allow-list approach as invoices_guard.
CREATE OR REPLACE FUNCTION quotes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A quote must be created as a draft' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Sent quote % cannot be deleted', OLD.number USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'draft' THEN
    IF NEW.status NOT IN ('draft', 'sent') THEN
      RAISE EXCEPTION 'A draft quote can only be sent' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'Sent quote % is immutable', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'updated_at' - 'created_by')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updated_at' - 'created_by') THEN
    RAISE EXCEPTION 'Sent quote % is immutable', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'sent' AND NEW.status IN ('accepted', 'refused', 'expired')) THEN
    RAISE EXCEPTION 'Quote % cannot go from % to %', OLD.number, OLD.status, NEW.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER quotes_guard BEFORE INSERT OR UPDATE OR DELETE ON quotes
  FOR EACH ROW EXECUTE FUNCTION quotes_guard();
--> statement-breakpoint
-- Lines of a sent quote are frozen with it. Checks the old and the new parent, like invoice_lines_guard.
CREATE OR REPLACE FUNCTION quote_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_status quote_status;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO parent_status FROM quotes WHERE id = OLD.quote_id;
    IF FOUND AND parent_status <> 'draft' THEN
      RAISE EXCEPTION 'Lines of a sent quote cannot change' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status INTO parent_status FROM quotes WHERE id = NEW.quote_id;
    IF parent_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'Lines of a sent quote cannot change' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER quote_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON quote_lines
  FOR EACH ROW EXECUTE FUNCTION quote_lines_guard();
