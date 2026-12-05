-- Security and integrity rules that the ORM schema cannot express.
--
-- 1. Rule sets: no two periods of the same scope may overlap.
-- 2. Credit notes point to an invoice of the same table.
-- 3. Row-level security: a request only ever sees the rows of its own company.
-- 4. Issued invoices are immutable, audit log is append-only.
-- 5. The application role gets the minimum privileges it needs.

-- 1. Rule set periods -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE rule_sets ADD CONSTRAINT rule_sets_no_overlap_ex EXCLUDE USING gist (
  country_code WITH =,
  (COALESCE(region_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
  (COALESCE(legal_form_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
  daterange(valid_from, valid_to, '[)') WITH &&
);
--> statement-breakpoint

-- 2. Credit notes ------------------------------------------------------------------------------------
ALTER TABLE invoices
  ADD CONSTRAINT invoices_credited_invoice_fk FOREIGN KEY (credited_invoice_id) REFERENCES invoices(id);
--> statement-breakpoint

-- 3. Row-level security --------------------------------------------------------------------------------
-- The API sets these per transaction: SET LOCAL app.company_id = '...'; SET LOCAL app.user_id = '...';
-- Unset or empty means NULL, and NULL matches no row: a forgotten setting fails closed.
CREATE OR REPLACE FUNCTION app_current_company() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.company_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'clients', 'products', 'document_sequences', 'quotes', 'quote_lines',
    'invoices', 'invoice_lines', 'payments', 'audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (company_id = app_current_company()) WITH CHECK (company_id = app_current_company())',
      t || '_tenant_isolation', t
    );
  END LOOP;
END $$;
--> statement-breakpoint

-- Companies: visible when it is the active company or the user is a member of it.
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE companies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY companies_select ON companies FOR SELECT USING (
  id = app_current_company()
  OR EXISTS (SELECT 1 FROM memberships m WHERE m.company_id = companies.id AND m.user_id = app_current_user())
);
--> statement-breakpoint
-- Onboarding: a signed-in user may create a company. The API then makes them its owner.
CREATE POLICY companies_insert ON companies FOR INSERT WITH CHECK (app_current_user() IS NOT NULL);
--> statement-breakpoint
CREATE POLICY companies_update ON companies FOR UPDATE
  USING (id = app_current_company()) WITH CHECK (id = app_current_company());
--> statement-breakpoint
CREATE POLICY companies_delete ON companies FOR DELETE USING (id = app_current_company());
--> statement-breakpoint

-- Memberships: a user sees their own memberships (to pick a company) and the members of the active company.
-- Writes are limited to the active company, so nobody can add themselves to someone else's company.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (user_id = app_current_user() OR company_id = app_current_company());
--> statement-breakpoint
CREATE POLICY memberships_write ON memberships FOR ALL
  USING (company_id = app_current_company()) WITH CHECK (company_id = app_current_company());
--> statement-breakpoint

-- 4. Immutability ----------------------------------------------------------------------------------------
-- Once issued, an invoice is a legal document: only its payment status may change.
-- Corrections go through a credit note, never through an edit.
CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Issued invoice % cannot be deleted', OLD.number USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status <> 'draft' THEN
    IF NEW.status = 'draft' THEN
      RAISE EXCEPTION 'Issued invoice % cannot go back to draft', OLD.number USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (NEW.company_id, NEW.client_id, NEW.quote_id, NEW.kind, NEW.credited_invoice_id, NEW.number,
        NEW.issue_date, NEW.due_date, NEW.currency, NEW.subtotal_minor, NEW.vat_minor, NEW.total_minor,
        NEW.rule_set_ids, NEW.company_snapshot, NEW.client_snapshot, NEW.mentions, NEW.issued_at)
       IS DISTINCT FROM
       (OLD.company_id, OLD.client_id, OLD.quote_id, OLD.kind, OLD.credited_invoice_id, OLD.number,
        OLD.issue_date, OLD.due_date, OLD.currency, OLD.subtotal_minor, OLD.vat_minor, OLD.total_minor,
        OLD.rule_set_ids, OLD.company_snapshot, OLD.client_snapshot, OLD.mentions, OLD.issued_at) THEN
      RAISE EXCEPTION 'Issued invoice % is immutable', OLD.number USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER invoices_guard BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_guard();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION invoice_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_status invoice_status;
BEGIN
  SELECT status INTO parent_status FROM invoices WHERE id = COALESCE(NEW.invoice_id, OLD.invoice_id);
  IF parent_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Lines of an issued invoice cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
CREATE TRIGGER invoice_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION invoice_lines_guard();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
--> statement-breakpoint

-- 5. Least privilege --------------------------------------------------------------------------------------
-- nomos_app is a group role. The API logs in with its own user, member of nomos_app, never as the owner.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nomos_app') THEN
    CREATE ROLE nomos_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO nomos_app;
--> statement-breakpoint
GRANT SELECT ON countries, regions, legal_forms, rule_sets TO nomos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON users TO nomos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON companies, memberships, clients, products, quotes, quote_lines,
  invoices, invoice_lines, payments TO nomos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON document_sequences TO nomos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_log TO nomos_app;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE audit_log_id_seq TO nomos_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_current_company(), app_current_user() TO nomos_app;
