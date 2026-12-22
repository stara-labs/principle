#!/usr/bin/env bash
# Rehearse the supported 002 to 008 operator setup on two independent clusters.
# The fixture administrator inspects privileges. Only the named owner runs setup.
set -Eeuo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
source tests/ops/onboarding-scripts.sh
: "${DATABASE_TOOLS_IMAGE:?set the local packaged database tools image}"

sql() {
  docker exec -i "$cid" psql -XAtq -v ON_ERROR_STOP=1 -d principle_staging "$@"
}

fixture_sql() { sql -U postgres -c "$1"; }

# Bash 3.2 can continue after a failed [[ ... ]] even with errexit.
fail_check() {
  printf 'Onboarding check failed: %s\n' "$1" >&2
  exit 1
}

expect() {
  local label=$1 query=$2 expected=$3 actual
  echo "$label"
  actual=$(fixture_sql "$query")
  [[ "$actual" == "$expected" ]] || fail_check "$label"
}

owner_script() {
  local file=$1 principal=${2:-bootstrap_owner} owner=${3:-$owner_oid} database=${4:-$database_oid}
  sql -U "$principal" -v expected_owner_oid="$owner" -v expected_database_oid="$database" -f "/tmp/$file"
}

migration() {
  echo "Running packaged $1" >&2
  docker run --rm --pull never --network "container:$cid" \
    -e DATABASE_URL=postgresql://principle_staging_migrator@127.0.0.1/principle_staging \
    "$DATABASE_TOOLS_IMAGE" node src/migrate.ts "$1"
}

start_fixture() {
  cid=$(docker run --rm -d --pull never --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17)
  trap 'docker rm -fv "$cid" >/dev/null' EXIT
  for ((i=0; i<45; i++)); do
    if docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres -d postgres; then break; fi
    sleep 1
  done
  [[ $i -lt 45 ]] || { echo 'Disposable PostgreSQL failed to start.' >&2; exit 1; }
  sql -U postgres -d postgres <<'SQL'
CREATE ROLE bootstrap_owner LOGIN CREATEROLE NOSUPERUSER;
CREATE DATABASE principle_staging OWNER bootstrap_owner;
SQL
  sql -U bootstrap_owner < infra/staging-app/bootstrap-roles.sql
  sql -U bootstrap_owner <<'SQL'
ALTER ROLE principle_staging_migrator LOGIN;
ALTER ROLE principle_staging_runtime LOGIN;
SQL
  owner_oid=$(fixture_sql "SELECT 'bootstrap_owner'::regrole::oid")
  database_oid=$(fixture_sql "SELECT oid FROM pg_database WHERE datname=current_database()")
  copy_onboarding_scripts "$cid"
  migration migrate
  migration seed
  expect 'Ordinary release stops at 002' 'SELECT count(*) FROM public.migration_history' 2
}

expect_rejection() {
  local label=$1 reason=$2 output status
  shift 2
  echo "$label"
  # Keep expected psql exits out of the general ERR trap and check their cause.
  if output=$(trap - ERR; owner_script "$@" 2>&1); then
    echo 'Unexpected owner script success' >&2
    exit 1
  else
    status=$?
  fi
  [[ $status == 3 ]] || { echo 'Expected a psql script rejection' >&2; exit 1; }
  [[ "$output" == *"$reason"* ]] || { echo "Missing diagnostic: $reason" >&2; exit 1; }
}

reject_identity() {
  local label=$1
  shift
  expect_rejection "$label" 'Approved PostgreSQL 17 staging owner and database required' "$@"
}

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
  expect 'Owner has no ledger read grant' \
    "SELECT has_table_privilege('bootstrap_owner','public.migration_history','SELECT')" f
}

ledger() { fixture_sql 'SELECT id, name, run_on FROM public.migration_history ORDER BY id'; }

failed_upgrade() (
  start_fixture
  check_preparation_guards
  owner_script staging-app/prepare-onboarding.sql
  local baseline failure
  baseline=$(ledger)
  # Reserve a required schema name in this disposable cluster to interrupt 003.
  fixture_sql 'CREATE SCHEMA protected_audit'
  echo 'Onboarding stops on an existing schema'
  if failure=$(trap - ERR; migration migrate-onboarding 2>&1); then
    echo 'Unexpected onboarding success' >&2
    exit 1
  fi
  [[ "$failure" == *'Database migrate-onboarding failed.'* ]] || fail_check 'Missing onboarding migration rejection'
  echo 'Failed migration preserves the 002 history'
  [[ $(ledger) == "$baseline" ]] || fail_check 'Failed migration changed the 002 ledger'
  expect 'Failed migration leaves no firm schema' "SELECT to_regnamespace('firm_access') IS NULL" t
  owner_script staging-app/retire-onboarding-grants.sql
  check_retirement
  echo 'Recovery can safely repeat retirement after losing the confirmation'
  owner_script staging-app/retire-onboarding-grants.sql
  check_retirement
)

check_operator_setup() {
  local role
  # A conflicting sink name must not leave partial logins or temporary authority.
  fixture_sql 'CREATE SCHEMA operator_test'
  expect_rejection 'Operator setup rejects an existing receipt schema' 'schema "operator_test" already exists' \
    staging-admin/bootstrap.sql
  expect 'Failed setup rolls back operator roles' "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'principle_staging_operator_%'" 0
  expect 'Failed setup leaves the owner without direct schema usage' "SELECT has_schema_privilege('bootstrap_owner','firm_access','USAGE')" f
  check_retirement
  fixture_sql 'DROP SCHEMA operator_test'
  owner_script staging-admin/bootstrap.sql
  for role in principle_staging_operator_primary principle_staging_operator_backup principle_staging_operator_observer; do
    expect "$role remains disabled" "SELECT rolcanlogin FROM pg_roles WHERE rolname='$role'" f
  done
  expect 'Successful setup leaves the owner without direct schema usage' "SELECT has_schema_privilege('bootstrap_owner','firm_access','USAGE')" f
  check_retirement
}

successful_upgrade() (
  start_fixture
  owner_script staging-app/prepare-onboarding.sql
  check_staff
  migration migrate-onboarding
  expect 'Direct onboarding upgrade ends at 008' 'SELECT count(*) FROM public.migration_history' 8
  local upgraded
  upgraded=$(ledger)
  reject_identity 'Retirement checks the approved owner OID' staging-app/retire-onboarding-grants.sql bootstrap_owner 0
  expect_rejection 'Bootstrap refuses outstanding migration privileges' \
    'Retire migration privileges before operator setup' staging-admin/bootstrap.sql
  owner_script staging-app/retire-onboarding-grants.sql
  check_retirement
  reject_identity 'Bootstrap checks the approved database OID' staging-admin/bootstrap.sql bootstrap_owner "$owner_oid" 0
  check_operator_setup
  migration migrate
  migration seed
  echo 'Follow-on release preserves the 008 ledger'
  [[ $(ledger) == "$upgraded" ]] || fail_check 'Follow-on release changed the 008 ledger'
  echo 'Customer runtime can still read the sample'
  local sample
  sample=$(sql -U principle_staging_runtime -c "SELECT label FROM public.synthetic_records WHERE key='sample-return'")
  [[ $sample == 'Sample return' ]] || fail_check 'Customer sample did not match'
  sql -U postgres < tests/ops/operator-sink.sql
)

failed_upgrade
successful_upgrade
