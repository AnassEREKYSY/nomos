DROP INDEX "invoices_quote_uq";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "deposit_deductions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "invoices_quote_deposit_idx" ON "invoices" USING btree ("quote_id") WHERE "invoices"."quote_id" IS NOT NULL AND "invoices"."kind" = 'deposit';--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_quote_uq" ON "invoices" USING btree ("quote_id") WHERE "invoices"."quote_id" IS NOT NULL AND "invoices"."kind" = 'standard';--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_deposit_quote_ck" CHECK ("invoices"."kind" <> 'deposit' OR "invoices"."quote_id" IS NOT NULL);