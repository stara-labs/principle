-- Run after the approved migration attempt, including on failure. Repeatable
-- for this setup only. Never drop principals, schemas or data during recovery.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir verify-onboarding-owner.sql

-- Databases installed before PRI-99 have direct CREATE and no installer.
DO $$
BEGIN
  IF to_regrole('principle_schema_installer') IS NOT NULL THEN
    REVOKE CREATE ON DATABASE principle_staging FROM principle_schema_installer;
    REVOKE principle_schema_installer FROM principle_access_owner, principle_audit_owner;
  END IF;
END $$;
REVOKE principle_access_owner, principle_audit_owner FROM principle_staging_migrator;
REVOKE CREATE ON DATABASE principle_staging FROM principle_access_owner, principle_audit_owner;
COMMIT;

-- Check effective privileges after commit so an unexpected grant cannot
-- roll back the revocations that succeeded.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
DO $$
DECLARE
  schema_owner text;
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'principle_schema_installer'
             AND has_database_privilege(oid, current_database(), 'CREATE')) THEN
    RAISE EXCEPTION 'Installation privileges remain';
  END IF;
  FOREACH schema_owner IN ARRAY ARRAY['principle_access_owner', 'principle_audit_owner'] LOOP
    IF pg_has_role('principle_staging_migrator', schema_owner, 'MEMBER')
       OR has_database_privilege(schema_owner, current_database(), 'CREATE') THEN
      RAISE EXCEPTION 'Unresolved temporary authority for %', schema_owner;
    END IF;
  END LOOP;
END $$;
COMMIT;
