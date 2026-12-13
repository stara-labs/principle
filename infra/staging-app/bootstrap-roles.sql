-- Run once as the approved staging database owner, before applying migrations.
-- No credentials are created here. Enable login separately after provisioning
-- the two dedicated credentials through the approved private admin path.
BEGIN;

DO $$
BEGIN
  IF current_database() <> 'principle_staging' THEN
    RAISE EXCEPTION 'Expected the dedicated synthetic staging database';
  END IF;
  IF EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public') THEN
    RAISE EXCEPTION 'Expected an empty staging application schema';
  END IF;
END
$$;

CREATE ROLE principle_staging_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE principle_staging_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

REVOKE ALL ON DATABASE principle_staging FROM PUBLIC;
GRANT CONNECT ON DATABASE principle_staging TO principle_staging_migrator, principle_staging_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO principle_staging_migrator;
GRANT USAGE ON SCHEMA public TO principle_staging_runtime;

-- Both the migration ledger and synthetic records are created by the migrator.
-- This default applies only to its tables in this dedicated synthetic schema.
-- PostgreSQL 17 gives a non-superuser role creator ADMIN but not SET on the
-- new role. Enable SET only while configuring the migrator's defaults.
GRANT principle_staging_migrator TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE principle_staging_migrator;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO principle_staging_runtime;
RESET ROLE;
REVOKE SET OPTION FOR principle_staging_migrator FROM CURRENT_USER;

COMMIT;
