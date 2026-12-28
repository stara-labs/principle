#!/usr/bin/env bash
# Rehearse the Prisma operator setup on two independent clusters.
# The fixture administrator inspects privileges. Only the named owner runs setup.
set -Eeuo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
source tests/ops/onboarding-scripts.sh
: "${DATABASE_TOOLS_IMAGE:?set the local packaged database tools image}"

check_preparation_guards() {
  local other_oid
  sql -U postgres <<'SQL'
CREATE ROLE unrelated_owner LOGIN CREATEROLE;
GRANT CONNECT ON DATABASE principle_staging TO unrelated_owner;
SQL
  other_oid=$(fixture_sql "SELECT 'unrelated_owner'::regrole::oid")
  reject_identity 'Other CREATEROLE login is not the database owner' staging-app/prepare-onboarding.sql unrelated_owner "$other_oid"
  reject_identity 'Owner OID must match the approved identity' staging-app/prepare-onboarding.sql bootstrap_owner "$other_oid"
  reject_identity 'Owner cannot prepare another database' staging-app/prepare-onboarding.sql bootstrap_owner "$owner_oid" 0
  expect 'Rejected preparation leaves no new roles' \
    "SELECT count(*) FROM pg_roles WHERE rolname IN ('principle_access_owner','principle_audit_owner')
      OR rolname LIKE 'principle_staff_%'" 0

  # The sender is created last. Its collision must roll back all preceding roles.
  fixture_sql 'CREATE ROLE principle_staff_sender NOLOGIN'
  expect_rejection 'An existing sender blocks preparation' 'role "principle_staff_sender" already exists' \
    staging-app/prepare-onboarding.sql
  expect 'The collision rolls back both schema owners' \
    "SELECT count(*) FROM pg_roles WHERE rolname IN ('principle_access_owner','principle_audit_owner')" 0
  expect 'The collision rolls back the issuer and observer' \
    "SELECT count(*) FROM pg_roles WHERE rolname IN ('principle_staff_issuer','principle_staff_observer')" 0
  expect 'The pre-existing sender remains disabled' \
    "SELECT rolcanlogin FROM pg_roles WHERE rolname='principle_staff_sender'" f
  fixture_sql 'DROP ROLE principle_staff_sender'
}

check_staff() {
  local role
  for role in principle_staff_issuer principle_staff_observer principle_staff_sender; do
    expect "$role cannot connect to staging" "SELECT has_database_privilege('$role',current_database(),'CONNECT')" f
    expect "$role has no password" "SELECT rolpassword IS NULL FROM pg_authid WHERE rolname='$role'" t
    expect "$role has no outgoing membership" "SELECT count(*) FROM pg_auth_members WHERE member='$role'::regrole" 0
    expect "Owner cannot inherit $role privileges" "SELECT pg_has_role('bootstrap_owner','$role','USAGE')" f
    expect "Owner cannot switch into $role" "SELECT pg_has_role('bootstrap_owner','$role','SET')" f
  done
}

check_retirement() {
  local role
  for role in principle_access_owner principle_audit_owner; do
    expect "Migrator no longer belongs to $role" "SELECT pg_has_role('principle_staging_migrator','$role','MEMBER')" f
    expect "Migrator cannot switch into $role" "SELECT pg_has_role('principle_staging_migrator','$role','SET')" f
    expect "$role no longer has database CREATE" "SELECT has_database_privilege('$role',current_database(),'CREATE')" f
    expect "Owner cannot switch into $role" "SELECT pg_has_role('bootstrap_owner','$role','SET')" f
  done
  expect 'Installer has no database CREATE' \
    "SELECT has_database_privilege('principle_schema_installer',current_database(),'CREATE')" f
  expect 'Schema owners have no installer membership' \
    "SELECT count(*) FROM pg_auth_members WHERE roleid='principle_schema_installer'::regrole AND NOT admin_option" 0
  expect 'Owner has no ledger read grant' \
    "SELECT has_table_privilege('bootstrap_owner','public._prisma_migrations','SELECT')" f
}

failed_install() (
  start_fixture
  check_preparation_guards
  fixture_sql 'CREATE TABLE public.unexpected (id integer)'
  expect_rejection 'Fresh installation refuses an existing schema' \
    'Expected an empty staging database before Prisma setup' staging-app/prepare-onboarding.sql
  fixture_sql 'DROP TABLE public.unexpected'
  owner_script staging-app/prepare-onboarding.sql
  # Interrupt the first application migration between two CREATE statements.
  # Prisma records a failed attempt, but the transaction must leave no tables.
  sql -U postgres <<'SQL'
CREATE FUNCTION fail_fixture() RETURNS event_trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_regclass('public.synthetic_records') IS NOT NULL THEN
    RAISE EXCEPTION 'private fixture detail';
  END IF;
END $$;
CREATE EVENT TRIGGER reject_fixture ON ddl_command_end WHEN TAG IN ('CREATE TABLE')
  EXECUTE FUNCTION fail_fixture();
SQL
  local failure
  if failure=$(trap - ERR; migration migrate 2>&1); then
    fail_check 'Unexpected migration success'
  fi
  [[ "$failure" == 'Database migrate failed.' ]] || fail_check 'Expected bounded migration failure'
  expect 'One failed attempt is visible to the migration owner' \
    'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL' 1
  expect 'Failed migration rolls back readiness' "SELECT to_regclass('public.database_readiness') IS NULL" t
  expect 'Failed migration rolls back records' "SELECT to_regclass('public.synthetic_records') IS NULL" t
  expect 'Failed migration leaves no firm schema' "SELECT to_regnamespace('firm_access') IS NULL" t
  fixture_sql 'DROP EVENT TRIGGER reject_fixture; DROP FUNCTION fail_fixture()'
  if failure=$(trap - ERR; migration migrate 2>&1); then
    fail_check 'Unresolved attempt must prevent a blind retry'
  fi
  [[ "$failure" == 'Database migrate failed.' ]] || fail_check 'Expected bounded failed-attempt rejection'
  owner_script staging-app/retire-onboarding-grants.sql
  check_retirement
  echo 'Recovery can safely repeat retirement after losing the confirmation'
  owner_script staging-app/retire-onboarding-grants.sql
  check_retirement
)

check_standing_access() {
  local role
  for role in principle_access_owner principle_audit_owner; do
    expect "Migrator can switch into $role" "SELECT pg_has_role('principle_staging_migrator','$role','SET')" t
    expect "Migrator cannot inherit $role" "SELECT pg_has_role('principle_staging_migrator','$role','USAGE')" f
    expect "Migrator cannot delegate $role" "SELECT admin_option FROM pg_auth_members
      WHERE member = 'principle_staging_migrator'::regrole AND roleid = '$role'::regrole" f
    expect "Database CREATE retired for $role" "SELECT has_database_privilege('$role',current_database(),'CREATE')" f
    expect "Owner cannot switch into $role" "SELECT pg_has_role('bootstrap_owner','$role','SET')" f
    expect "Runtime cannot assume $role" "SELECT pg_has_role('principle_staging_runtime','$role','SET')" f
  done
}

configure_once() {
  local script=staging-app/configure-migration-access.sql
  reject_identity 'Configuration checks the approved owner' "$script" bootstrap_owner 0
  reject_identity 'Configuration checks the approved database' "$script" bootstrap_owner "$owner_oid" 0
  sql -U bootstrap_owner -c 'GRANT CREATE ON DATABASE principle_staging TO principle_audit_owner'
  expect_rejection 'Configuration rolls back both grants if CREATE remains' \
    'Unexpected schema creation privileges' "$script"
  expect 'Failed configuration leaves no role switches' \
    "SELECT count(*) FROM pg_auth_members WHERE member = 'principle_staging_migrator'::regrole" 0
  sql -U bootstrap_owner -c 'REVOKE CREATE ON DATABASE principle_staging FROM principle_audit_owner'

  sql -U bootstrap_owner -c 'GRANT principle_access_owner TO principle_staging_migrator WITH INHERIT FALSE, SET TRUE'
  expect_rejection 'Configuration refuses partial grants' 'Unexpected migration authority' "$script"
  owner_script staging-app/retire-onboarding-grants.sql
  owner_script "$script"
  owner_script "$script"
  check_standing_access
}

check_operator_setup() {
  local role
  # A conflicting sink name must not leave partial logins or temporary authority.
  fixture_sql 'CREATE SCHEMA operator_test'
  expect_rejection 'Operator setup rejects an existing receipt schema' 'schema "operator_test" already exists' \
    staging-admin/bootstrap.sql
  expect 'Failed setup rolls back operator roles' "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'principle_staging_operator_%'" 0
  expect 'Failed setup leaves the owner without direct schema usage' "SELECT has_schema_privilege('bootstrap_owner','firm_access','USAGE')" f
  check_standing_access
  fixture_sql 'DROP SCHEMA operator_test'
  owner_script staging-admin/bootstrap.sql
  for role in principle_staging_operator_primary principle_staging_operator_backup principle_staging_operator_observer; do
    expect "$role remains disabled" "SELECT rolcanlogin FROM pg_roles WHERE rolname='$role'" f
  done
  expect 'Successful setup leaves the owner without direct schema usage' "SELECT has_schema_privilege('bootstrap_owner','firm_access','USAGE')" f
  check_standing_access
}

successful_install() (
  start_fixture
  owner_script staging-app/prepare-onboarding.sql
  check_staff
  migration migrate
  migration status
  expect 'All applications remain unseeded until requested' 'SELECT count(*) FROM public.synthetic_records' 0
  local installed
  installed=$(ledger)
  reject_identity 'Retirement checks the approved owner OID' staging-app/retire-onboarding-grants.sql bootstrap_owner 0
  expect_rejection 'Bootstrap refuses outstanding migration privileges' \
    'Retire schema creation privileges before operator setup' staging-admin/bootstrap.sql
  owner_script staging-app/retire-onboarding-grants.sql
  check_retirement
  configure_once
  reject_identity 'Bootstrap checks the approved database OID' staging-admin/bootstrap.sql bootstrap_owner "$owner_oid" 0
  check_operator_setup
  tools sh -ec 'node src/migrate.ts migrate && node src/migrate.ts seed'
  echo 'Follow-on release preserves Prisma history'
  [[ $(ledger) == "$installed" ]] || fail_check 'Follow-on release changed Prisma history'
  echo 'Customer runtime can still read the sample'
  local sample
  sample=$(sql -U principle_staging_runtime -c "SELECT label FROM public.synthetic_records WHERE key='sample-return'")
  [[ $sample == 'Sample return' ]] || fail_check 'Customer sample did not match'
  sql -U postgres < tests/ops/operator-sink.sql

  echo 'Explicit suspension removes standing authority and stops subsequent jobs'
  owner_script staging-app/retire-onboarding-grants.sql
  check_retirement
  local action diagnostic
  for action in migrate status seed; do
    if diagnostic=$(trap - ERR; migration "$action" 2>&1); then fail_check "$action accepted revoked authority"; fi
    [[ "$diagnostic" == "Database $action failed." ]] || fail_check "Unexpected suspension diagnostic for $action"
  done
  [[ $(ledger) == "$installed" ]] || fail_check 'Suspension changed migration history'
)

failed_install
successful_install
