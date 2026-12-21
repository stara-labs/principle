-- Keep the existing issuer boundary. Move the original, locked read behind
-- a wrapper so a rollout refusal is audited before reading pending offers.
SET LOCAL ROLE principle_access_owner;
ALTER FUNCTION firm_access.pending_staff(bytea,text,text) RENAME TO pending_staff_for_session;
REVOKE EXECUTE ON FUNCTION firm_access.pending_staff_for_session(bytea,text,text) FROM principle_staff_issuer;

-- The old one- and three-argument calls remain valid. Only the trusted server
-- supplies a fourth argument. The list can restrict, never grant, authority.
CREATE FUNCTION firm_access.pending_staff(digest bytea, claimed text DEFAULT NULL,
  target text DEFAULT NULL, included uuid[] DEFAULT NULL)
RETURNS TABLE (firm uuid, reference uuid, email text, expires_at timestamptz, delivery text, recovery uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  candidate uuid;
  home uuid;
  actor uuid;
  op text := CASE WHEN claimed IS NULL AND target IS NULL THEN 'list' ELSE 'check' END;
BEGIN
  IF included IS NOT NULL THEN
    -- Resolve the real actor under the normal locks, even for a denied read.
    SELECT s.membership_id INTO candidate FROM firm_access.sessions s
      WHERE s.token_hash = digest AND s.revoked_at IS NULL;
    SELECT a.organization_id, a.membership_id INTO home, actor
      FROM firm_access.checked_session(digest, 'read-own-profile', candidate, false) a;

    IF (home = ANY(included)) IS NOT TRUE THEN
      BEGIN
        PERFORM protected_audit.record_staff_issue(home, actor, NULL, op, 'denied', 'authority');
      EXCEPTION WHEN OTHERS THEN
        PERFORM protected_audit.staff_failure(home, actor, op, NULL, 'denial');
      END;
      RETURN;
    END IF;
  END IF;

  -- A verified profile alone is insufficient. The original function checks
  -- current administrator authority and exact session scope in this transaction.
  RETURN QUERY SELECT * FROM firm_access.pending_staff_for_session(digest, claimed, target);
END
$$;
REVOKE ALL ON FUNCTION firm_access.pending_staff(bytea,text,text,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION firm_access.pending_staff(bytea,text,text,uuid[]) TO principle_staff_issuer;
RESET ROLE;
