CREATE TYPE "public"."reminder_status" AS ENUM('sending', 'sent', 'failed', 'not_sent');--> statement-breakpoint
CREATE TYPE "public"."reminder_tone" AS ENUM('friendly', 'firm', 'final');--> statement-breakpoint
CREATE TABLE "reminder_settings" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"steps" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"step" integer,
	"tone" "reminder_tone" NOT NULL,
	"status" "reminder_status" NOT NULL,
	"to_email" text,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"error" text,
	"sent_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminders_step_ck" CHECK ("reminders"."step" IS NULL OR "reminders"."step" >= 0)
);
--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD CONSTRAINT "reminder_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_invoice_fk" FOREIGN KEY ("company_id","invoice_id") REFERENCES "public"."invoices"("company_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reminders_invoice_step_uq" ON "reminders" USING btree ("invoice_id","step") WHERE "reminders"."step" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "reminders_company_invoice_idx" ON "reminders" USING btree ("company_id","invoice_id","created_at");--> statement-breakpoint

-- Same tenant isolation as every company table.
ALTER TABLE reminder_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reminder_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY reminder_settings_tenant_isolation ON reminder_settings
  USING (company_id = app_current_company()) WITH CHECK (company_id = app_current_company());
--> statement-breakpoint
ALTER TABLE reminders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reminders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY reminders_tenant_isolation ON reminders
  USING (company_id = app_current_company()) WITH CHECK (company_id = app_current_company());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON reminder_settings TO nomos_app;
--> statement-breakpoint
-- Reminders are history: written and then marked sent or failed, never deleted by the application.
GRANT SELECT, INSERT, UPDATE ON reminders TO nomos_app;
--> statement-breakpoint

-- The worker needs to know which invoices, across companies, are due a reminder, and to mark interrupted sends
-- as failed. Two SECURITY DEFINER functions do exactly that, owned by a dedicated role that can't log in, which
-- nobody else can become. Row-level security still applies to that role (no BYPASSRLS, never a superuser): it gets
-- its own narrow policies below, read-only except one UPDATE, on the columns the functions use. So this works
-- the same whatever the owner of the database is, and nothing else gains cross-company access.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nomos_reminders') THEN
    CREATE ROLE nomos_reminders NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
  END IF;
END $$;
--> statement-breakpoint
-- The migrating role must be able to hand the functions over to it (ALTER ... OWNER needs SET ROLE).
GRANT nomos_reminders TO CURRENT_USER;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO nomos_reminders;
--> statement-breakpoint
GRANT SELECT (id, company_id, status, kind, due_date) ON invoices TO nomos_reminders;
--> statement-breakpoint
GRANT SELECT (company_id, enabled, steps) ON reminder_settings TO nomos_reminders;
--> statement-breakpoint
GRANT SELECT (id, country_code) ON companies TO nomos_reminders;
--> statement-breakpoint
-- The companies policy that applies to every role reads memberships: grant those two columns, so the functions
-- never depend on how the planner simplifies policies.
GRANT SELECT (company_id, user_id) ON memberships TO nomos_reminders;
--> statement-breakpoint
GRANT SELECT (code, time_zone) ON countries TO nomos_reminders;
--> statement-breakpoint
GRANT SELECT (status, created_at), UPDATE (status, error) ON reminders TO nomos_reminders;
--> statement-breakpoint
CREATE POLICY invoices_reminders_read ON invoices FOR SELECT TO nomos_reminders USING (true);
--> statement-breakpoint
CREATE POLICY reminder_settings_reminders_read ON reminder_settings FOR SELECT TO nomos_reminders USING (true);
--> statement-breakpoint
CREATE POLICY companies_reminders_read ON companies FOR SELECT TO nomos_reminders USING (true);
--> statement-breakpoint
-- An UPDATE with a WHERE clause also checks the new row against the read policies: "failed" must be readable too.
-- Only the status and creation time are granted to this role anyway.
CREATE POLICY reminders_reminders_read ON reminders FOR SELECT TO nomos_reminders
  USING (status IN ('sending', 'failed'));
--> statement-breakpoint
CREATE POLICY reminders_reminders_fail ON reminders FOR UPDATE TO nomos_reminders
  USING (status = 'sending') WITH CHECK (status = 'failed');
--> statement-breakpoint

-- Invoices due a reminder: ids and days late only, computed in each company's time zone. Everything else is read
-- inside that company's tenant context, as for any request. A pinned search_path so a caller can't shadow tables.
CREATE OR REPLACE FUNCTION reminder_candidates(p_now timestamptz)
  RETURNS TABLE (company_id uuid, invoice_id uuid, days_late integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT i.company_id, i.id, ((p_now AT TIME ZONE co.time_zone)::date - i.due_date)::integer
    FROM invoices i
    JOIN reminder_settings rs ON rs.company_id = i.company_id AND rs.enabled
    JOIN companies c ON c.id = i.company_id
    JOIN countries co ON co.code = c.country_code
    WHERE i.status IN ('issued', 'partially_paid')
      AND i.kind <> 'credit_note'
      AND i.due_date IS NOT NULL
      AND (p_now AT TIME ZONE co.time_zone)::date - i.due_date
          >= (SELECT min((s ->> 'afterDays')::integer) FROM jsonb_array_elements(rs.steps) s)
    ORDER BY i.company_id, i.due_date, i.id
$$;
--> statement-breakpoint
ALTER FUNCTION reminder_candidates(timestamptz) OWNER TO nomos_reminders;
--> statement-breakpoint
REVOKE ALL ON FUNCTION reminder_candidates(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION reminder_candidates(timestamptz) TO nomos_app;
--> statement-breakpoint

-- A reminder claimed but never confirmed (the worker stopped mid-send) is marked failed, not retried: the email
-- may have left, and sending it twice is worse than asking the user to resend it by hand.
CREATE OR REPLACE FUNCTION fail_stale_reminders(p_before timestamptz)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  failed integer;
BEGIN
  UPDATE reminders
  SET status = 'failed',
      error = 'Interrupted before the email provider confirmed it. Not retried, so it is never sent twice.'
  WHERE status = 'sending' AND created_at < p_before;
  GET DIAGNOSTICS failed = ROW_COUNT;
  RETURN failed;
END
$$;
--> statement-breakpoint
ALTER FUNCTION fail_stale_reminders(timestamptz) OWNER TO nomos_reminders;
--> statement-breakpoint
REVOKE ALL ON FUNCTION fail_stale_reminders(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fail_stale_reminders(timestamptz) TO nomos_app;
--> statement-breakpoint

-- Reminder history is append-only: a reminder only moves from "sending" to "sent" or "failed" (setting error and
-- sent_at with it). Nothing else is ever rewritten, and nothing is deleted.
CREATE OR REPLACE FUNCTION reminders_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Reminder history is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.created_by IS NULL AND OLD.created_by IS NOT NULL
     AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN
    RETURN NEW; -- a user account deleted (ON DELETE SET NULL)
  END IF;
  -- A send marked failed while it was in fact still running (interrupted, then confirmed): record the truth.
  IF OLD.status = 'failed' AND NEW.status = 'sent' AND OLD.error LIKE 'Interrupted before%'
     AND (to_jsonb(NEW) - 'status' - 'error' - 'sent_at') = (to_jsonb(OLD) - 'status' - 'error' - 'sent_at') THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'sending' OR NEW.status NOT IN ('sent', 'failed')
     OR (to_jsonb(NEW) - 'status' - 'error' - 'sent_at') <> (to_jsonb(OLD) - 'status' - 'error' - 'sent_at') THEN
    RAISE EXCEPTION 'A reminder only goes from sending to sent or failed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER reminders_guard BEFORE UPDATE OR DELETE ON reminders
  FOR EACH ROW EXECUTE FUNCTION reminders_guard();
