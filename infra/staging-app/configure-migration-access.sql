-- One-time adoption after bootstrap cleanup. A repeat verifies the policy
-- without repairing or silently normalizing unexpected grants.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir verify-onboarding-owner.sql

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_class
    WHERE oid = to_regclass('public._prisma_migrations') AND relkind = 'r'
      AND relowner = 'principle_staging_migrator'::regrole
  ) THEN
    RAISE EXCEPTION 'Expected the installed Prisma database';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_auth_members WHERE member = 'principle_staging_migrator'::regrole) THEN
    GRANT principle_access_owner, principle_audit_owner TO principle_staging_migrator
      WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
  END IF;
END $$;

-- Check in the same transaction so a rejected adoption leaves no new access.
\ir ../../deploy/database/checks/migration-access.sql
COMMIT;
