-- Pending after activation.sql, same access owner. No grants or runtime registration.
BEGIN;
ALTER TABLE firm_access.sessions ADD COLUMN revoked_at timestamptz;
CREATE INDEX live_firm_sessions ON firm_access.sessions (organization_id, membership_id)
  WHERE revoked_at IS NULL;

-- A restored firm or membership must never make the old handles valid again.
CREATE FUNCTION firm_access.invalidate_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_RELID = 'firm_access.organizations'::regclass THEN
    UPDATE firm_access.sessions SET revoked_at = clock_timestamp()
      WHERE organization_id = NEW.id AND revoked_at IS NULL;
  ELSIF TG_RELID = 'firm_access.memberships'::regclass THEN
    UPDATE firm_access.sessions SET revoked_at = clock_timestamp()
      WHERE organization_id = NEW.organization_id AND membership_id = NEW.id AND revoked_at IS NULL;
  ELSE
    RAISE EXCEPTION 'invalid revocation source';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION firm_access.invalidate_sessions() FROM PUBLIC;
CREATE TRIGGER invalidate_firm AFTER UPDATE OF active ON firm_access.organizations
  FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION firm_access.invalidate_sessions();
CREATE TRIGGER invalidate_member AFTER UPDATE OF active ON firm_access.memberships
  FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION firm_access.invalidate_sessions();

CREATE FUNCTION firm_access.checked_session(digest bytea, capability text, target uuid, extend_idle boolean)
RETURNS TABLE (organization_id uuid, membership_id uuid, remaining_ms integer, deadline text)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  candidate firm_access.sessions%ROWTYPE;
  checked_at timestamptz;
  current_role_name text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN; END IF;

  -- Discover lock targets only. Recheck the binding under locks in firm, member, session order.
  SELECT s.* INTO candidate FROM firm_access.sessions s
    WHERE s.token_hash = digest AND s.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM FROM firm_access.organizations o WHERE o.id = candidate.organization_id AND o.active FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT m.role INTO current_role_name
    FROM firm_access.memberships m
    JOIN firm_access.identities i ON i.organization_id = m.organization_id AND i.id = m.identity_id
    JOIN firm_access.identity_tenants t ON t.organization_id = i.organization_id
      AND t.tenant = i.tenant AND i.issuer = 'https://securetoken.google.com/' || t.project
    WHERE m.organization_id = candidate.organization_id AND m.id = candidate.membership_id AND m.active
    FOR SHARE OF m, i, t;
  IF NOT FOUND THEN RETURN; END IF;

  -- No implicit admin override. Sensitive operations require a separate freshness check.
  IF capability IN ('read-own-profile', 'session-time') THEN
    IF current_role_name NOT IN ('administrator', 'member') OR target <> candidate.membership_id THEN RETURN; END IF;
  ELSIF capability IN ('read-staff-directory', 'invite-staff') THEN
    IF current_role_name <> 'administrator' OR target <> candidate.organization_id THEN RETURN; END IF;
  ELSE
    RETURN;
  END IF;

  -- Acquire the write lock directly so competing continuations never upgrade shared locks.
  IF extend_idle THEN
    IF capability <> 'session-time' THEN RETURN; END IF;
    PERFORM FROM firm_access.sessions s WHERE s.token_hash = digest FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
  END IF;
  SELECT s.* INTO candidate FROM firm_access.sessions s
    WHERE s.token_hash = digest AND s.revoked_at IS NULL
      AND s.organization_id = candidate.organization_id AND s.membership_id = candidate.membership_id FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  checked_at := clock_timestamp();
  IF isfinite(candidate.started_at) AND isfinite(candidate.idle_until) AND isfinite(candidate.hard_until)
    AND candidate.started_at <= checked_at AND checked_at < candidate.idle_until
    AND checked_at < candidate.hard_until THEN
    IF candidate.hard_until <> candidate.started_at + interval '8 hours'
      OR candidate.idle_until > checked_at + interval '1 hour' THEN RETURN; END IF;
    IF extend_idle THEN
      IF candidate.idle_until >= candidate.hard_until THEN RETURN; END IF;
      candidate.idle_until := least(checked_at + interval '1 hour', candidate.hard_until);
      UPDATE firm_access.sessions s SET idle_until = candidate.idle_until WHERE s.token_hash = digest;
      IF NOT FOUND THEN RETURN; END IF;
    END IF;
    RETURN QUERY SELECT candidate.organization_id, candidate.membership_id,
      ceil(extract(epoch FROM (least(candidate.idle_until, candidate.hard_until) - checked_at)) * 1000)::integer,
      CASE WHEN candidate.idle_until < candidate.hard_until THEN 'idle' ELSE 'absolute' END;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION firm_access.checked_session(bytea, text, uuid, boolean) FROM PUBLIC;

CREATE FUNCTION firm_access.request_context(digest bytea, capability text, target uuid)
RETURNS TABLE (organization_id uuid, membership_id uuid)
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id, c.membership_id
    FROM firm_access.checked_session(digest, capability, target, false) c
    WHERE capability IN ('read-own-profile', 'read-staff-directory')
$$;
REVOKE ALL ON FUNCTION firm_access.request_context(bytea, text, uuid) FROM PUBLIC;

-- Owner-internal to a future fixed staff issuance command. Never expose as a
-- preflight or pass its result across transactions. No invitation is issued here.
CREATE FUNCTION firm_access.staff_invitation_actor(digest bytea, firm uuid)
RETURNS TABLE (organization_id uuid, membership_id uuid)
LANGUAGE sql STRICT SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id, c.membership_id
    FROM firm_access.checked_session(digest, 'invite-staff', firm, false) c
$$;
REVOKE ALL ON FUNCTION firm_access.staff_invitation_actor(bytea, uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.session_time(digest bytea, target uuid)
RETURNS TABLE (remaining_ms integer, deadline text)
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.remaining_ms, c.deadline FROM firm_access.checked_session(digest, 'session-time', target, false) c
$$;
REVOKE ALL ON FUNCTION firm_access.session_time(bytea, uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.continue_session(digest bytea, target uuid)
RETURNS TABLE (remaining_ms integer, deadline text)
LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.remaining_ms, c.deadline FROM firm_access.checked_session(digest, 'session-time', target, true) c
$$;
REVOKE ALL ON FUNCTION firm_access.continue_session(bytea, uuid) FROM PUBLIC;
COMMIT;
