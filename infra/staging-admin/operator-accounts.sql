-- Approved one-time owner setup after migration 26. No login, user registration or secrets.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
\ir ../staging-app/verify-onboarding-owner.sql
\ir ../../deploy/database/checks/migration-access.sql
SET LOCAL createrole_self_grant = '';
CREATE ROLE principle_staging_accounts NOLOGIN;
GRANT CONNECT ON DATABASE principle_staging TO principle_staging_accounts;
GRANT principle_access_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE principle_access_owner;
GRANT USAGE ON SCHEMA firm_access TO principle_staging_accounts;
GRANT EXECUTE ON FUNCTION firm_access.valid_account_service(),
  firm_access.account_command(text,text,text,bytea,text,text,bytea,uuid,text,uuid)
  TO principle_staging_accounts;
GRANT EXECUTE ON FUNCTION firm_access.directory_binding(text,text)
  TO principle_staging_operator_issuer,principle_staging_operator_primary,principle_staging_operator_backup;
RESET ROLE;
REVOKE SET OPTION FOR principle_access_owner FROM CURRENT_USER;
COMMIT;
