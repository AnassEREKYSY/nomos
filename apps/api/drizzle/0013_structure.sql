CREATE TABLE "structure_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"from_legal_form_id" uuid,
	"to_legal_form_id" uuid,
	"effective_on" date,
	"changed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "structure_changes_kind_ck" CHECK ("structure_changes"."kind" IN ('vat', 'legal_form', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "activity" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "vat_liable_from" date;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "next_legal_form_id" uuid;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "next_legal_form_from" date;--> statement-breakpoint
ALTER TABLE "structure_changes" ADD CONSTRAINT "structure_changes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structure_changes" ADD CONSTRAINT "structure_changes_from_legal_form_id_legal_forms_id_fk" FOREIGN KEY ("from_legal_form_id") REFERENCES "public"."legal_forms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structure_changes" ADD CONSTRAINT "structure_changes_to_legal_form_id_legal_forms_id_fk" FOREIGN KEY ("to_legal_form_id") REFERENCES "public"."legal_forms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structure_changes" ADD CONSTRAINT "structure_changes_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "structure_changes_company_idx" ON "structure_changes" USING btree ("company_id","created_at");--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_next_legal_form_id_legal_forms_id_fk" FOREIGN KEY ("next_legal_form_id") REFERENCES "public"."legal_forms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_activity_ck" CHECK ("companies"."activity" IS NULL OR "companies"."activity" IN ('sales', 'services'));--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_next_legal_form_ck" CHECK (("companies"."next_legal_form_id" IS NULL) = ("companies"."next_legal_form_from" IS NULL) AND "companies"."next_legal_form_id" IS DISTINCT FROM "companies"."legal_form_id");
--> statement-breakpoint
-- Same tenant isolation as every company table. Audit rows are written and read, never changed.
ALTER TABLE structure_changes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE structure_changes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY structure_changes_tenant_isolation ON structure_changes
  USING (company_id = app_current_company()) WITH CHECK (company_id = app_current_company());
--> statement-breakpoint
GRANT SELECT, INSERT ON structure_changes TO nomos_app;
--> statement-breakpoint
-- France, micro-entrepreneur: what each ceiling does, the activity it limits, and the higher VAT thresholds
-- ("seuils majorés", VAT due from the day they are crossed). Production only runs migrations; a fresh database
-- gets the same data from the seed (france.ts), which runs after this and finds nothing to version here.
--
-- A new version of the rules, valid from today: the current one closes today, so invoices already issued keep
-- pointing at the rules they were issued under (rule_set_ids). Two statements, so the exclusion constraint on
-- periods sees the closed row before the new one arrives.
UPDATE rule_sets rs SET valid_to = current_date
FROM legal_forms lf
WHERE lf.id = rs.legal_form_id AND lf.country_code = 'FR' AND lf.code = 'micro' AND rs.region_id IS NULL
  AND rs.valid_to IS NULL AND rs.valid_from < current_date;
--> statement-breakpoint
INSERT INTO rule_sets (country_code, region_id, legal_form_id, valid_from, valid_to, data, sources, version)
SELECT rs.country_code, NULL, rs.legal_form_id, current_date, NULL,
       jsonb_set(
      jsonb_set(rs.data, '{vat,exemptionMentionKey}', '"vat_exemption"'),
      '{thresholds}',
      '[
        {"key": "micro_ceiling_sales", "label": "Plafond micro : ventes", "amountMinor": 20310000, "warnAtBp": 8000,
         "activity": "sales", "effect": "leave_regime", "exitTo": "ei"},
        {"key": "micro_ceiling_services", "label": "Plafond micro : services", "amountMinor": 8360000, "warnAtBp": 8000,
         "activity": "services", "effect": "leave_regime", "exitTo": "ei"},
        {"key": "vat_franchise_sales", "label": "Franchise TVA : ventes", "amountMinor": 8500000, "warnAtBp": 8000,
         "activity": "sales", "effect": "vat_next_year"},
        {"key": "vat_franchise_sales_major", "label": "Franchise TVA : ventes, seuil majoré", "amountMinor": 9350000,
         "warnAtBp": 8000, "activity": "sales", "effect": "vat_immediately"},
        {"key": "vat_franchise_services", "label": "Franchise TVA : services", "amountMinor": 3750000, "warnAtBp": 8000,
         "activity": "services", "effect": "vat_next_year"},
        {"key": "vat_franchise_services_major", "label": "Franchise TVA : services, seuil majoré", "amountMinor": 4125000,
         "warnAtBp": 8000, "activity": "services", "effect": "vat_immediately"}
      ]'::jsonb),
       rs.sources || ARRAY['https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprise-que-se-passe-t-il-quand-le-seuil-de-chiffre-daffaires-est-depasse'],
       rs.version + 1
FROM rule_sets rs
JOIN legal_forms lf ON lf.id = rs.legal_form_id
WHERE lf.country_code = 'FR' AND lf.code = 'micro' AND rs.region_id IS NULL AND rs.valid_to = current_date
  AND NOT EXISTS (
    SELECT 1 FROM rule_sets n
    WHERE n.legal_form_id = rs.legal_form_id AND n.region_id IS NULL AND n.valid_from = current_date
  );
--> statement-breakpoint
-- A row that only started today can't be closed today (empty period): it is brought up to date in place.
UPDATE rule_sets rs
SET data = jsonb_set(
      jsonb_set(rs.data, '{vat,exemptionMentionKey}', '"vat_exemption"'),
      '{thresholds}',
      '[
        {"key": "micro_ceiling_sales", "label": "Plafond micro : ventes", "amountMinor": 20310000, "warnAtBp": 8000,
         "activity": "sales", "effect": "leave_regime", "exitTo": "ei"},
        {"key": "micro_ceiling_services", "label": "Plafond micro : services", "amountMinor": 8360000, "warnAtBp": 8000,
         "activity": "services", "effect": "leave_regime", "exitTo": "ei"},
        {"key": "vat_franchise_sales", "label": "Franchise TVA : ventes", "amountMinor": 8500000, "warnAtBp": 8000,
         "activity": "sales", "effect": "vat_next_year"},
        {"key": "vat_franchise_sales_major", "label": "Franchise TVA : ventes, seuil majoré", "amountMinor": 9350000,
         "warnAtBp": 8000, "activity": "sales", "effect": "vat_immediately"},
        {"key": "vat_franchise_services", "label": "Franchise TVA : services", "amountMinor": 3750000, "warnAtBp": 8000,
         "activity": "services", "effect": "vat_next_year"},
        {"key": "vat_franchise_services_major", "label": "Franchise TVA : services, seuil majoré", "amountMinor": 4125000,
         "warnAtBp": 8000, "activity": "services", "effect": "vat_immediately"}
      ]'::jsonb),
    sources = rs.sources || ARRAY['https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprise-que-se-passe-t-il-quand-le-seuil-de-chiffre-daffaires-est-depasse'],
    version = rs.version + 1
FROM legal_forms lf
WHERE lf.id = rs.legal_form_id AND lf.country_code = 'FR' AND lf.code = 'micro' AND rs.region_id IS NULL
  AND rs.valid_to IS NULL AND rs.valid_from = current_date AND NOT (rs.data -> 'vat' ? 'exemptionMentionKey');
