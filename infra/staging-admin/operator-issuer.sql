-- Independently approved setup after bootstrap.sql. No password, login or named operator.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir ../staging-app/verify-onboarding-owner.sql

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles r
      WHERE rolname IN ('principle_access_owner','principle_audit_owner')
        AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
        AND NOT pg_has_role('principle_staging_migrator', r.oid, 'MEMBER')
        AND NOT pg_has_role(current_user, r.oid, 'SET, USAGE')
        AND NOT has_database_privilege(r.oid, current_database(), 'CREATE')) <> 2 THEN
    RAISE EXCEPTION 'Retire migration privileges before issuer setup';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_namespace
      WHERE nspname = 'operator_test' AND nspowner = 'principle_access_owner'::regrole)
    OR (SELECT count(*) FROM pg_roles WHERE rolname IN (
      'principle_staging_operator_primary', 'principle_staging_operator_backup',
      'principle_staging_operator_observer') AND NOT rolcanlogin) <> 3 THEN
    RAISE EXCEPTION 'Expected disabled operator bootstrap';
  END IF;
END $$;

SET LOCAL createrole_self_grant = '';
CREATE ROLE principle_staging_operator_issuer NOLOGIN;
GRANT CONNECT ON DATABASE principle_staging TO principle_staging_operator_issuer;
GRANT principle_access_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE principle_access_owner;
GRANT USAGE ON SCHEMA firm_access TO principle_staging_operator_issuer;
GRANT EXECUTE ON FUNCTION firm_access.valid_operator_issuer(),
  firm_access.change_operator_session(text,uuid,text,text,bytea,bigint,bigint)
  TO principle_staging_operator_issuer;
RESET ROLE;
REVOKE SET OPTION FOR principle_access_owner FROM CURRENT_USER;

DO $$
BEGIN
  IF pg_has_role(current_user, 'principle_access_owner', 'SET, USAGE')
    OR pg_has_role(current_user, 'principle_staging_operator_issuer', 'SET, USAGE')
    OR has_schema_privilege(current_user, 'firm_access', 'USAGE') THEN
    RAISE EXCEPTION 'Temporary issuer setup rights remain';
  END IF;
END $$;
COMMIT;
