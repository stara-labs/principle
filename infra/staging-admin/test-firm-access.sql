-- Optional staging delegation. No operator, firm or feature access is created.
\set ON_ERROR_STOP on
-- Older invocations target the primary only. The backup needs both its
-- explicit name and its independently verified OID.
\if :{?expected_login}
\else
  \set expected_login principle_staging_operator_primary
\endif
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir ../../deploy/database/checks/lock.sql
\ir ../../deploy/database/checks/migration-access.sql

SELECT EXISTS (
  SELECT FROM pg_database d CROSS JOIN pg_roles r
  WHERE current_setting('server_version_num')::int BETWEEN 170000 AND 179999
    AND current_database() = 'principle_staging' AND d.datname = current_database()
    AND d.oid = :'expected_database_oid'::oid AND d.datdba = :'expected_owner_oid'::oid
    AND session_user = 'principle_staging_migrator' AND current_user = session_user
    AND r.rolname IN ('principle_staging_operator_primary', 'principle_staging_operator_backup')
    AND r.rolname::text = :'expected_login' AND r.oid = :'expected_login_oid'::oid
    AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
    AND NOT has_database_privilege('principle_access_owner', current_database(), 'CREATE')
    AND EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'firm_access' AND p.proname = 'prepare_test_firm'
        AND oidvectortypes(p.proargtypes) = 'bytea, text' AND p.prosecdef AND p.proowner = 'principle_access_owner'::regrole)
    AND 5 = (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'firm_access' AND p.proname IN ('operator_binding','operator_queue','panel_issue',
        'pending_verifications','confirm_recipient')
        AND p.proowner = 'principle_access_owner'::regrole AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
) AS approved_target \gset
\if :approved_target
\else
  DO $$ BEGIN RAISE EXCEPTION 'Approved test firm target required'; END $$;
\endif

SET LOCAL ROLE principle_access_owner;
GRANT EXECUTE ON FUNCTION firm_access.prepare_test_firm(bytea,text) TO :"expected_login";
RESET ROLE;
COMMIT;
