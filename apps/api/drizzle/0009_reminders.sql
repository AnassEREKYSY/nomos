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

-- The worker needs to know which invoices, across companies, are due a reminder. It gets only ids and how many
-- days late each one is, in its company's time zone; it then reads each one inside that company's tenant context.
-- Runs as the owner, with a pinned search_path so a caller cannot shadow the tables.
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
REVOKE ALL ON FUNCTION reminder_candidates(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION reminder_candidates(timestamptz) TO nomos_app;
--> statement-breakpoint

-- A reminder claimed but never confirmed (the worker stopped mid-send) is marked failed, not retried: the email
-- may have left, and sending it twice is worse than asking the user to resend it by hand.
CREATE OR REPLACE FUNCTION fail_stale_reminders(p_before timestamptz)
  RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    WITH failed AS (
      UPDATE reminders
      SET status = 'failed',
          error = 'Interrupted before the email provider confirmed it. Not retried, so it is never sent twice.'
      WHERE status = 'sending' AND created_at < p_before
      RETURNING 1
    )
    SELECT count(*)::integer FROM failed
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION fail_stale_reminders(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fail_stale_reminders(timestamptz) TO nomos_app;
