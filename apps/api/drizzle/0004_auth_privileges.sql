-- Authentication privileges.
--
-- The application role must never be able to read password hashes in bulk. It keeps column-level access to
-- users, and checks a password through a SECURITY DEFINER function that returns one hash for one email.

REVOKE SELECT ON users FROM nomos_app;
--> statement-breakpoint
GRANT SELECT (id, email, full_name, email_verified_at, failed_login_count, locked_until, last_login_at,
  created_at, updated_at) ON users TO nomos_app;
--> statement-breakpoint

-- Returns the login facts for one email, or no row. Runs as the owner, with a pinned search_path so a caller
-- cannot shadow the users table.
CREATE OR REPLACE FUNCTION auth_login_facts(p_email citext)
  RETURNS TABLE (user_id uuid, password_hash text, failed_login_count integer, locked_until timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT u.id, u.password_hash, u.failed_login_count, u.locked_until
    FROM users u
    WHERE u.email = p_email
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_login_facts(citext) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_login_facts(citext) TO nomos_app;
--> statement-breakpoint

-- Sessions are not tenant data: a session exists before a company is chosen.
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO nomos_app;
