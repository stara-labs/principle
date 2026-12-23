BEGIN;
SET LOCAL search_path = pg_catalog;

-- Session events have no firm or invitation. Keep them under the audit owner
-- without manufacturing provisioning receipts or retaining a cookie or digest.
SET LOCAL ROLE principle_audit_owner;
CREATE TABLE protected_audit.operator_session_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('issue', 'revoke')),
  succeeded boolean NOT NULL
);

CREATE FUNCTION protected_audit.record_operator_session(actor uuid, operation text, changed boolean)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO protected_audit.operator_session_events(actor_id, action, succeeded)
    VALUES (actor, operation, changed)
$$;
REVOKE ALL ON FUNCTION protected_audit.record_operator_session(uuid,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION protected_audit.record_operator_session(uuid,text,boolean) TO principle_access_owner;
RESET ROLE;

SET LOCAL ROLE principle_access_owner;

-- Both the named panel login and the separate issuer must be current,
-- unprivileged principals with no direct access to protected records.
CREATE FUNCTION firm_access.restricted_operator_login(principal oid)
RETURNS boolean LANGUAGE sql STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM pg_roles r WHERE r.oid = principal AND r.rolcanlogin
      AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND (r.rolvaliduntil IS NULL OR r.rolvaliduntil > clock_timestamp())
      AND has_database_privilege(r.oid, current_database(), 'CONNECT')
      AND NOT has_database_privilege(r.oid, current_database(), 'CREATE, TEMP')
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      -- Only the bootstrap owner's ADMIN grant may remain. No one may
      -- inherit either service principal or switch into it with SET ROLE.
      AND NOT EXISTS (
        SELECT FROM pg_auth_members m WHERE m.roleid = r.oid AND (
          m.set_option OR m.inherit_option OR NOT m.admin_option
          OR m.member <> (SELECT datdba FROM pg_database WHERE datname = current_database())))
      AND NOT EXISTS (
        SELECT FROM pg_namespace n
        WHERE n.nspname IN ('firm_access','protected_audit','operator_test','public')
          AND has_schema_privilege(r.oid, n.oid, 'CREATE'))
      AND NOT EXISTS (
        SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('firm_access','protected_audit','operator_test','public')
          AND c.relkind IN ('r','p','v','m')
          AND (has_any_column_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
            OR has_table_privilege(r.oid, c.oid, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')))
  )
$$;

CREATE FUNCTION firm_access.valid_operator_issuer()
RETURNS boolean LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT current_database() = 'principle_staging'
    AND session_user = 'principle_staging_operator_issuer'
    AND firm_access.restricted_operator_login(session_user::regrole)
    AND NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.pronamespace = 'firm_access'::regnamespace
        AND p.oid NOT IN (to_regprocedure('firm_access.valid_operator_issuer()'),
          to_regprocedure('firm_access.change_operator_session(text,uuid,text,text,bytea,bigint,bigint)'))
        AND has_function_privilege(session_user, p.oid, 'EXECUTE'))
    AND NOT EXISTS (
      SELECT FROM pg_namespace n
      WHERE n.nspname IN ('protected_audit','operator_test','public')
        AND has_schema_privilege(session_user, n.oid, 'USAGE'))
$$;

-- Every change locks the same durable actor row before observing the latest
-- login and MFA history. Revocation never removes the replay watermark.
CREATE FUNCTION firm_access.change_operator_session(
  operation text, actor uuid, login text, email text, key bytea,
  authenticated bigint DEFAULT NULL, deadline bigint DEFAULT NULL
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  changed boolean := false;
  sampled numeric;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR firm_access.valid_operator_issuer() IS NOT TRUE
    OR operation IS NULL OR operation NOT IN ('issue','revoke')
    OR octet_length(key) IS DISTINCT FROM 32 THEN
    RETURN false;
  END IF;
  PERFORM FROM firm_access.operators WHERE actor_id = actor FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM FROM firm_access.operator_sessions WHERE actor_id = actor AND revoked_at IS NULL FOR UPDATE;

  -- A lock wait can outlive a login, a grant or the entire five-minute proof.
  IF NOT EXISTS (
    SELECT FROM firm_access.operators o JOIN pg_roles r
      ON r.oid = o.login_oid AND r.rolname = o.login_name
    WHERE o.actor_id = actor AND o.verified_email = email COLLATE "C"
      AND r.rolname::text = login COLLATE "C"
      AND r.rolname IN ('principle_staging_operator_primary','principle_staging_operator_backup')
      AND firm_access.restricted_operator_login(r.oid)
      AND has_schema_privilege(r.oid, 'firm_access', 'USAGE')
      AND NOT has_function_privilege(r.oid, 'firm_access.provision(uuid)', 'EXECUTE')
      AND NOT has_function_privilege(r.oid, 'firm_access.observe_initial(uuid,text)', 'EXECUTE')
      AND has_function_privilege(r.oid, 'firm_access.operator_binding(uuid,text)', 'EXECUTE')
      AND has_function_privilege(r.oid, 'firm_access.operator_queue(bytea)', 'EXECUTE')
      AND has_function_privilege(r.oid, 'firm_access.panel_issue(bytea,uuid,uuid,text,text)', 'EXECUTE')
  ) OR firm_access.valid_operator_issuer() IS NOT TRUE THEN
    RETURN false;
  END IF;

  IF operation = 'revoke' THEN
    UPDATE firm_access.operator_sessions SET revoked_at = clock_timestamp()
      WHERE actor_id = actor AND digest = key AND revoked_at IS NULL;
    changed := FOUND;
  ELSE
    sampled := extract(epoch FROM clock_timestamp());
    IF authenticated <= sampled AND deadline > sampled AND deadline <= authenticated::numeric + 300
      -- A proof from before sign-out may arrive late, even if it was
      -- never used. Require a later second than either event.
      AND NOT EXISTS (SELECT FROM firm_access.operator_sessions
        WHERE actor_id = actor AND greatest(mfa_at, revoked_at) >= to_timestamp(authenticated)) THEN
      INSERT INTO firm_access.operator_sessions(digest, actor_id, mfa_at, expires_at)
        VALUES (key, actor, to_timestamp(authenticated), to_timestamp(deadline))
        ON CONFLICT DO NOTHING;
      changed := FOUND;
      IF changed THEN
        UPDATE firm_access.operator_sessions SET revoked_at = clock_timestamp()
          WHERE actor_id = actor AND digest <> key AND revoked_at IS NULL;
      END IF;
    END IF;
  END IF;

  PERFORM protected_audit.record_operator_session(actor, operation, changed);
  RETURN changed;
END $$;
REVOKE ALL ON FUNCTION firm_access.restricted_operator_login(oid),
  firm_access.valid_operator_issuer(),
  firm_access.change_operator_session(text,uuid,text,text,bytea,bigint,bigint) FROM PUBLIC;
RESET ROLE;
COMMIT;
