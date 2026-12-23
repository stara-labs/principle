-- Run once as the approved staging database owner, before applying migrations.
-- No credentials are created here. Enable login separately after provisioning
-- the two dedicated credentials through the approved private admin path.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir verify-onboarding-owner.sql

DO $$
BEGIN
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

-- Prisma grants the runtime access to individual application tables only.
COMMIT;
