BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL ROLE principle_access_owner;

-- Staging may authorize a named operator to start a simulated onboarding.
-- This entry point cannot select a real address, an existing firm or a replacement.
CREATE OR REPLACE FUNCTION firm_access.prepare_test_firm(session_key bytea, label text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login firm_access.operator_sessions%ROWTYPE;
  address text;
  approval uuid;
  request_id uuid;
BEGIN
  IF current_database() <> 'principle_staging'
    OR session_user NOT IN ('principle_staging_operator_primary', 'principle_staging_operator_backup')
    OR label IS NULL OR length(label) NOT BETWEEN 1 AND 48
    OR label COLLATE "C" !~ '^[A-Za-z0-9]+( [A-Za-z0-9]+)*$' THEN
    RETURN false;
  END IF;
  login := firm_access.verification_session(session_key);
  IF login.actor_id IS NULL THEN RETURN false; END IF;

  -- Serialize equivalent names, including a retry after a lost response.
  address := 'test-admin.' || replace(lower(label COLLATE "C"), ' ', '-') || '@example.test';
  PERFORM pg_advisory_xact_lock(hashtextextended('principle.test-firm.' || address, 0));
  IF EXISTS (SELECT FROM firm_access.approvals WHERE work_email = address) THEN
    PERFORM protected_audit.record_verification('assign',login.actor_id,NULL,NULL,NULL,false);
    RETURN false;
  END IF;

  approval := gen_random_uuid();
  request_id := gen_random_uuid();
  INSERT INTO firm_access.approvals(id, partner_id, administrator_name, work_email)
    VALUES (approval, gen_random_uuid(), 'Test Administrator', address);
  INSERT INTO firm_access.verification_requests
    (approval_id, request_id, actor_id, login_oid, organization_name, expires_at)
    VALUES (approval, request_id, login.actor_id, session_user::regrole,
            'Test · ' || label, clock_timestamp() + interval '24 hours');
  PERFORM protected_audit.record_verification('assign',login.actor_id,approval,request_id,NULL,true);

  -- The name lock or audit insert may have waited. The session row lock
  -- does not protect the operator's role or this optional delegation.
  IF clock_timestamp() >= login.expires_at
    OR (firm_access.verification_session(session_key)).actor_id IS DISTINCT FROM login.actor_id
    OR NOT has_function_privilege(session_user, 'firm_access.prepare_test_firm(bytea,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Test firm authority ended';
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION firm_access.prepare_test_firm(bytea,text) FROM PUBLIC;

RESET ROLE;
COMMIT;
