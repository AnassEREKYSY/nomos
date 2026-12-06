ALTER TABLE "invoices" ADD COLUMN "vat_by_rate" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "vat_by_rate" jsonb DEFAULT '[]'::jsonb NOT NULL;