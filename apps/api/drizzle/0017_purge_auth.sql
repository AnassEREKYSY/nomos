-- Purges what authentication no longer needs: sessions expired or revoked, and email links used or expired, more
-- than p_keep ago (30 days by default, never less than a day: a purge can't erase today's trail). Runs as the owner,
-- like the other auth functions, so it reaches email_tokens whatever the app role's grants. The worker calls it
-- once a day.
CREATE OR REPLACE FUNCTION purge_expired_auth(p_keep interval DEFAULT interval '30 days')
  RETURNS TABLE (sessions_deleted bigint, tokens_deleted bigint)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s bigint;
  t bigint;
BEGIN
  IF p_keep < interval '1 day' THEN
    RAISE EXCEPTION 'Keep at least a day of history' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  DELETE FROM sessions WHERE expires_at < now() - p_keep OR revoked_at < now() - p_keep;
  GET DIAGNOSTICS s = ROW_COUNT;
  DELETE FROM email_tokens
  WHERE (used_at IS NOT NULL AND used_at < now() - p_keep) OR expires_at < now() - p_keep;
  GET DIAGNOSTICS t = ROW_COUNT;
  RETURN QUERY SELECT s, t;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_expired_auth(interval) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_expired_auth(interval) TO nomos_app;
