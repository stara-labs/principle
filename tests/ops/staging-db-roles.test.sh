#!/usr/bin/env bash
set -Eeuo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
source tests/ops/onboarding-scripts.sh

bootstrap=staging-app/bootstrap-roles.sql

check_bootstrap_identity() {
  local other_database_oid other_owner_oid
  sql -U postgres <<'SQL'
CREATE DATABASE unrelated_database OWNER bootstrap_owner;
CREATE ROLE unrelated_owner LOGIN CREATEROLE;
SQL
  other_database_oid=$(fixture_sql "SELECT oid FROM pg_database WHERE datname='unrelated_database'")
  other_owner_oid=$(fixture_sql "SELECT 'unrelated_owner'::regrole::oid")

  reject_identity 'Wrong database is refused even with its matching OIDs' \
    "$bootstrap" bootstrap_owner "$owner_oid" "$other_database_oid" unrelated_database
  reject_identity 'A CREATEROLE login cannot bootstrap a database it does not own' \
    "$bootstrap" unrelated_owner
  reject_identity 'Stale owner approval is refused' "$bootstrap" bootstrap_owner "$other_owner_oid"
  reject_identity 'Stale database approval is refused' "$bootstrap" bootstrap_owner "$owner_oid" "$other_database_oid"

  expect 'Rejected bootstrap creates no workload roles' \
    "SELECT count(*) FROM pg_roles WHERE rolname IN ('principle_staging_migrator','principle_staging_runtime')" 0
  expect 'Rejected bootstrap preserves default database access' \
    "SELECT has_database_privilege('unrelated_owner',current_database(),'CONNECT')" t
  expect 'Rejected bootstrap preserves default schema access' \
    "SELECT has_schema_privilege('unrelated_owner','public','USAGE')" t
}

check_workload_roles() {
  local role
  for role in principle_staging_migrator principle_staging_runtime; do
    expect "$role starts disabled" "SELECT rolcanlogin FROM pg_roles WHERE rolname='$role'" f
    expect "$role has no administrative attributes" \
      "SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
        FROM pg_roles WHERE rolname='$role'" f
  done
  expect 'The unrelated login loses public database access' \
    "SELECT has_database_privilege('unrelated_owner',current_database(),'CONNECT')" f
  expect 'The unrelated login loses public schema access' \
    "SELECT has_schema_privilege('unrelated_owner','public','USAGE')" f
  expect 'The runtime lacks temporary table privileges' \
    "SELECT has_database_privilege('principle_staging_runtime',current_database(),'TEMP')" f
  expect 'The owner cannot switch to the migrator' \
    "SELECT pg_has_role('bootstrap_owner','principle_staging_migrator','SET')" f
  expect 'The owner cannot inherit the migrator privileges' \
    "SELECT pg_has_role('bootstrap_owner','principle_staging_migrator','USAGE')" f
}

start_owner_fixture
check_bootstrap_identity
owner_script "$bootstrap"
expect_rejection 'Existing workload identities block a second bootstrap' \
  'role "principle_staging_migrator" already exists' "$bootstrap"
check_workload_roles

# No implicit read grant on future tables, including the private Prisma
# ledger. The packaged job test verifies the explicit application grants.
sql -U postgres <<'SQL'
SET ROLE principle_staging_migrator;
CREATE TABLE public.private_fixture (id integer);
RESET ROLE;
SQL
for operation in 'SELECT FROM public.private_fixture' \
                 'INSERT INTO public.private_fixture VALUES (1)' \
                 'CREATE TABLE public.forbidden (n integer)' \
                 'CREATE TEMP TABLE forbidden (n integer)'; do
  if output=$(
    trap - ERR
    sql -U postgres -v VERBOSITY=verbose -c 'SET ROLE principle_staging_runtime' \
      -c 'SELECT current_user' -c "$operation" 2>&1
  ); then
    fail_check "Runtime operation unexpectedly succeeded: $operation"
  fi
  grep -qx 'principle_staging_runtime' <<<"$output" || fail_check "Runtime role was not selected for: $operation"
  grep -q 'ERROR:  42501:' <<<"$output" || fail_check "Expected permission denial for: $operation"
done
echo 'Verified bootstrap roles, private table isolation and runtime DDL denials.'
