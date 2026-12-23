BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

CREATE FUNCTION firm_access.feature_enabled(firm uuid, name text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  PERFORM FROM firm_access.feature_releases r WHERE r.feature=name AND r.released FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM FROM firm_access.firm_features f
    WHERE f.organization_id=firm AND f.feature=name AND f.enabled FOR SHARE NOWAIT;
  RETURN FOUND;
EXCEPTION WHEN lock_not_available THEN
  RETURN false;
END
$$;
REVOKE ALL ON FUNCTION firm_access.feature_enabled(uuid,text) FROM PUBLIC;

CREATE FUNCTION firm_access.included_feature(firm uuid, included text[], name text)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT (included=ARRAY['all'] OR firm::text=ANY(included)) IS TRUE
    AND firm_access.feature_enabled(firm,name)
$$;
REVOKE ALL ON FUNCTION firm_access.included_feature(uuid,text[],text) FROM PUBLIC;

CREATE FUNCTION firm_access.member_included(firm uuid, included text[])
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT firm_access.included_feature(firm,included,'memberEntry')
$$;
REVOKE ALL ON FUNCTION firm_access.member_included(uuid,text[]) FROM PUBLIC;

CREATE FUNCTION firm_access.assigned_firms(actor uuid, target uuid)
 RETURNS TABLE(firm uuid, label text)
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT f.id,c.organization_name
    FROM firm_access.feature_operators a
    JOIN firm_access.organizations f ON f.id=a.organization_id AND f.active
    JOIN firm_access.invitations i ON i.organization_id=f.id AND i.cancelled_at IS NULL
    JOIN firm_access.initial_checks c ON c.approval_id=i.approval_id
    WHERE a.actor_id=actor AND (target IS NULL OR f.id=target)
    FOR SHARE OF a,f,i,c
$$;
REVOKE ALL ON FUNCTION firm_access.assigned_firms(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION firm_access.feature_session(key bytea)
 RETURNS firm_access.operator_sessions
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE;
BEGIN
  SELECT s.* INTO login FROM firm_access.operator_sessions s
    JOIN firm_access.operators o ON o.actor_id=s.actor_id
    JOIN pg_roles r ON r.oid=o.login_oid AND r.rolname=o.login_name
    WHERE s.digest=key AND s.revoked_at IS NULL AND r.rolname=session_user
    FOR SHARE OF s,o;
  IF NOT FOUND OR clock_timestamp()<login.mfa_at OR clock_timestamp()>=login.expires_at
    OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'operator unavailable';
  END IF;
  RETURN login;
END
$$;
REVOKE ALL ON FUNCTION firm_access.feature_session(bytea) FROM PUBLIC;

CREATE FUNCTION firm_access.panel_features(digest bytea)
 RETURNS TABLE(firm uuid, label text, feature text, released boolean, enabled boolean, version uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE := firm_access.feature_session(digest);
BEGIN
  RETURN QUERY
    SELECT f.firm,f.label,r.feature,r.released,r.released AND coalesce(s.enabled,false),s.version
      FROM firm_access.assigned_firms(login.actor_id,NULL) f
      CROSS JOIN firm_access.feature_releases r
      LEFT JOIN firm_access.firm_features s ON s.organization_id=f.firm AND s.feature=r.feature
      ORDER BY f.label COLLATE "C",f.firm,r.feature;
  IF clock_timestamp()>=login.expires_at THEN RAISE EXCEPTION 'operator unavailable'; END IF;
END
$$;
REVOKE ALL ON FUNCTION firm_access.panel_features(bytea) FROM PUBLIC;

CREATE FUNCTION firm_access.panel_set_feature(
  digest bytea,
  firm uuid,
  feature text,
  enabled boolean,
  expected uuid,
  reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE := firm_access.feature_session(digest);
  available boolean;
  prior boolean;
  current_version uuid;
  changed boolean := false;
BEGIN
  IF firm IS NULL OR enabled IS NULL OR reason IS NULL
    OR reason NOT IN ('approved_rollout','support_request','incident_response') THEN RETURN false; END IF;
  PERFORM FROM firm_access.assigned_firms(login.actor_id,firm);
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT r.released INTO available FROM firm_access.feature_releases r
    WHERE r.feature=panel_set_feature.feature FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Absence means off. Keep disabled rows with fresh versions so an older
  -- confirmation stays stale even after enabling and disabling again.
  SELECT s.enabled,s.version INTO prior,current_version FROM firm_access.firm_features s
    WHERE s.organization_id=firm AND s.feature=panel_set_feature.feature FOR UPDATE;
  prior := coalesce(prior,false);
  IF available AND expected IS NOT DISTINCT FROM current_version AND prior<>enabled THEN
    IF current_version IS NULL THEN
      -- Only one simultaneous first enable can create the row.
      INSERT INTO firm_access.firm_features (organization_id,feature,enabled)
        VALUES (firm,feature,enabled) ON CONFLICT DO NOTHING;
      changed := FOUND;
      IF NOT changed THEN
        -- Snapshot the winner's committed state in the refusal receipt.
        SELECT s.enabled INTO STRICT prior FROM firm_access.firm_features s
          WHERE s.organization_id=firm AND s.feature=panel_set_feature.feature FOR SHARE;
      END IF;
    ELSE
      UPDATE firm_access.firm_features s SET enabled=panel_set_feature.enabled,version=gen_random_uuid()
        WHERE s.organization_id=firm AND s.feature=panel_set_feature.feature;
      changed := FOUND;
    END IF;
  END IF;

  PERFORM protected_audit.record_feature(firm,login.actor_id,feature,prior,
    CASE WHEN changed THEN enabled ELSE prior END,reason,CASE WHEN changed THEN 'changed' ELSE 'denied' END);
  -- A wait for a competing decision or its receipt can outlast the MFA session.
  IF clock_timestamp()>=login.expires_at THEN RAISE EXCEPTION 'operator unavailable'; END IF;
  RETURN changed;
END
$$;
REVOKE ALL ON FUNCTION firm_access.panel_set_feature(bytea,uuid,text,boolean,uuid,text) FROM PUBLIC;

COMMIT;
