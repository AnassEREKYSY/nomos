ALTER TABLE "payments" DROP CONSTRAINT "payments_amount_ck";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "service_date" date;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reverses_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_uq" UNIQUE("company_id","id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reverses_fk" FOREIGN KEY ("company_id","reverses_payment_id") REFERENCES "public"."payments"("company_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_reverses_uq" ON "payments" USING btree ("reverses_payment_id") WHERE "payments"."reverses_payment_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_ck" CHECK (("payments"."reverses_payment_id" IS NULL AND "payments"."amount_minor" > 0) OR ("payments"."reverses_payment_id" IS NOT NULL AND "payments"."amount_minor" < 0 AND "payments"."reason" IS NOT NULL));--> statement-breakpoint

-- Payments are unalterable (French rules on payment records, art. 286 I 3° bis CGI): never deleted, never edited.
-- The one update allowed is the user reference being cleared when a user account is deleted (it is not printed).
-- A reversal must cancel exactly one earlier payment of the same invoice, for its exact opposite amount.
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  original payments%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A payment is never deleted: reverse it instead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.created_by IS NULL AND (to_jsonb(NEW) - 'created_by' - 'updated_at') = (to_jsonb(OLD) - 'created_by' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'A payment is never edited: reverse it instead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.reverses_payment_id IS NOT NULL THEN
    SELECT * INTO original FROM payments WHERE id = NEW.reverses_payment_id AND company_id = NEW.company_id;
    IF NOT FOUND OR original.invoice_id <> NEW.invoice_id OR original.reverses_payment_id IS NOT NULL
       OR NEW.amount_minor <> -original.amount_minor THEN
      RAISE EXCEPTION 'A reversal must cancel one payment of the same invoice, for its exact amount'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payments_guard BEFORE INSERT OR UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_guard();
--> statement-breakpoint
-- The application inserts and reads payments; nothing else.
REVOKE UPDATE, DELETE ON payments FROM nomos_app;
--> statement-breakpoint

-- One more move for issued invoices: paid → cancelled, when a fully credited invoice has its payment reversed
-- (nothing is owed any more and nothing is paid). The rest of the guard is unchanged from 0001.
CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'An invoice must be created as a draft' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Issued invoice % cannot be deleted', OLD.number USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'draft' THEN
    RETURN NEW;
  END IF;

  IF NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'Issued invoice % is immutable', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'amount_paid_minor' - 'updated_at' - 'created_by')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'amount_paid_minor' - 'updated_at' - 'created_by') THEN
    RAISE EXCEPTION 'Issued invoice % is immutable', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'issued'         AND NEW.status IN ('partially_paid', 'paid', 'cancelled'))
    OR (OLD.status = 'partially_paid' AND NEW.status IN ('issued', 'paid', 'cancelled'))
    OR (OLD.status = 'paid'           AND NEW.status IN ('partially_paid', 'issued', 'cancelled'))
  ) THEN
    RAISE EXCEPTION 'Invoice % cannot go from % to %', OLD.number, OLD.status, NEW.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
