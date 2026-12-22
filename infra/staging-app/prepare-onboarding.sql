-- One approved 002 to 008 cutover only. Run in a fresh psql session.
-- The migration login verifies the ledger independently before this step.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir verify-onboarding-owner.sql

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'migration_history'
      AND c.relkind = 'r' AND c.relowner = 'principle_staging_migrator'::regrole
      AND NOT has_table_privilege(current_user, c.oid, 'SELECT')
  ) OR EXISTS (
    SELECT FROM pg_namespace WHERE nspname IN ('firm_access', 'protected_audit', 'operator_test')
  ) THEN
    RAISE EXCEPTION 'Expected an existing migrator ledger before onboarding';
  END IF;
  IF (SELECT count(*) FROM pg_roles r
      WHERE rolname IN ('principle_staging_migrator', 'principle_staging_runtime')
        AND rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolreplication OR rolbypassrls OR rolcreatedb)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)) <> 2 THEN
    RAISE EXCEPTION 'Expected two separate unprivileged staging logins';
  END IF;
END $$;

-- A name collision aborts the entire transaction. Never adopt an existing role.
CREATE ROLE principle_access_owner NOLOGIN;
CREATE ROLE principle_audit_owner NOLOGIN;
CREATE ROLE principle_staff_issuer LOGIN PASSWORD NULL;
CREATE ROLE principle_staff_observer LOGIN PASSWORD NULL;
CREATE ROLE principle_staff_sender LOGIN PASSWORD NULL;

DO $$
DECLARE
  principal record;
BEGIN
  FOR principal IN
    SELECT oid, rolname FROM pg_roles
    WHERE rolname IN ('principle_access_owner', 'principle_audit_owner',
      'principle_staff_issuer', 'principle_staff_observer', 'principle_staff_sender')
  LOOP
    IF has_database_privilege(principal.oid, current_database(), 'CONNECT, CREATE, TEMP')
       OR EXISTS (SELECT FROM pg_auth_members WHERE member = principal.oid)
       OR NOT (SELECT count(*) = 1 AND bool_and(
         m.member = current_user::regrole AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option
         AND m.grantor = (SELECT relowner FROM pg_class WHERE oid = 'pg_auth_members'::regclass)
       ) FROM pg_auth_members m WHERE m.roleid = principal.oid) THEN
      RAISE EXCEPTION 'New role must be disconnected with owner ADMIN only: %', principal.rolname;
    END IF;
  END LOOP;
END $$;

GRANT CREATE ON DATABASE principle_staging TO principle_access_owner, principle_audit_owner;
GRANT principle_access_owner, principle_audit_owner TO principle_staging_migrator
  WITH INHERIT FALSE, SET TRUE;
COMMIT;
