ALTER TABLE "companies" ADD COLUMN "vat_on_debits" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "operation_category" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "delivery_address" jsonb;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "acceptance" jsonb;
--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_operation_category_ck"
  CHECK (operation_category IS NULL OR operation_category IN ('services', 'goods', 'mixed'));
--> statement-breakpoint
-- France, country rules: the invoice mentions in force since 1 September 2026 (client SIREN for a business, the
-- category of the operation, the VAT-on-debits option) and the "Bon pour accord" box on quotes. Production only
-- runs migrations; a fresh database gets the same data from the seed. A new version from today: the current one
-- closes today, so documents already issued keep pointing at the rules they used (same pattern as 0013).
UPDATE rule_sets rs SET valid_to = current_date
WHERE rs.country_code = 'FR' AND rs.legal_form_id IS NULL AND rs.region_id IS NULL
  AND rs.valid_to IS NULL AND rs.valid_from < current_date AND NOT (rs.data ? 'documents');
--> statement-breakpoint
INSERT INTO rule_sets (country_code, region_id, legal_form_id, valid_from, valid_to, data, sources, version)
SELECT rs.country_code, NULL, NULL, current_date, NULL,
       jsonb_set(
         jsonb_set(rs.data, '{client,requiredFieldsB2b}', '["name", "address", "siren"]'),
         '{mentions}',
         coalesce(rs.data -> 'mentions', '[]'::jsonb) || '[{"key": "vat_on_debits", "text": "Option pour le paiement de la taxe d''après les débits", "appliesTo": ["invoice", "credit_note"], "b2bOnly": false, "when": "vat_on_debits", "enabled": true}]'::jsonb
       ) || jsonb_build_object('documents', '{
         "operationCategories": {
           "goods": "Catégorie de l''opération : livraison de biens",
           "services": "Catégorie de l''opération : prestation de services",
           "mixed": "Catégorie de l''opération : livraison de biens et prestation de services"
         },
         "quoteAcceptance": {
           "title": "Bon pour accord",
           "lines": ["Date :", "Nom et qualité du signataire :", "Signature et cachet, précédés de la mention manuscrite « Bon pour accord »"]
         }
       }'::jsonb),
       rs.sources || ARRAY['https://www.impots.gouv.fr/facturation-electronique-donnees-de-facture', 'https://entreprendre.service-public.gouv.fr/vosdroits/F31808'],
       rs.version + 1
FROM rule_sets rs
WHERE rs.country_code = 'FR' AND rs.legal_form_id IS NULL AND rs.region_id IS NULL AND rs.valid_to = current_date
  AND NOT (rs.data ? 'documents')
  AND NOT EXISTS (
    SELECT 1 FROM rule_sets n
    WHERE n.country_code = 'FR' AND n.legal_form_id IS NULL AND n.region_id IS NULL AND n.valid_from = current_date
  );
--> statement-breakpoint
-- A row that only started today can't be closed today: brought up to date in place.
UPDATE rule_sets rs
SET data = jsonb_set(
         jsonb_set(rs.data, '{client,requiredFieldsB2b}', '["name", "address", "siren"]'),
         '{mentions}',
         coalesce(rs.data -> 'mentions', '[]'::jsonb) || '[{"key": "vat_on_debits", "text": "Option pour le paiement de la taxe d''après les débits", "appliesTo": ["invoice", "credit_note"], "b2bOnly": false, "when": "vat_on_debits", "enabled": true}]'::jsonb
       ) || jsonb_build_object('documents', '{
         "operationCategories": {
           "goods": "Catégorie de l''opération : livraison de biens",
           "services": "Catégorie de l''opération : prestation de services",
           "mixed": "Catégorie de l''opération : livraison de biens et prestation de services"
         },
         "quoteAcceptance": {
           "title": "Bon pour accord",
           "lines": ["Date :", "Nom et qualité du signataire :", "Signature et cachet, précédés de la mention manuscrite « Bon pour accord »"]
         }
       }'::jsonb),
    sources = rs.sources || ARRAY['https://www.impots.gouv.fr/facturation-electronique-donnees-de-facture', 'https://entreprendre.service-public.gouv.fr/vosdroits/F31808'],
    version = rs.version + 1
WHERE rs.country_code = 'FR' AND rs.legal_form_id IS NULL AND rs.region_id IS NULL
  AND rs.valid_to IS NULL AND rs.valid_from = current_date AND NOT (rs.data ? 'documents');
