#!/usr/bin/env bash
# Leave the newest real migration pending on an isolated PostgreSQL cluster.
set -Eeuo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
source tests/ops/onboarding-scripts.sh
: "${DATABASE_TOOLS_IMAGE:?set the packaged database tools image}"

install_previous_release() {
  owner_script staging-app/prepare-onboarding.sql
  # Model the existing pre-PRI-99 grant layout, including no installer role.
  sql -U bootstrap_owner <<'SQL'
REVOKE CREATE ON DATABASE principle_staging FROM principle_schema_installer;
REVOKE principle_schema_installer FROM principle_access_owner, principle_audit_owner;
DROP ROLE principle_schema_installer;
GRANT CREATE ON DATABASE principle_staging TO principle_access_owner, principle_audit_owner;
SQL
  # Only the fixture uses the bare CLI. Copy an ordered prefix inside the
  # disposable container so neither the packaged files nor the ledger are edited.
  tools sh -ec '
    export LC_ALL=C CHECKPOINT_DISABLE=1
    mkdir -p /tmp/previous/prisma/migrations
    cp prisma.config.ts /tmp/previous/
    ln -s /app/node_modules /tmp/previous/node_modules
    cp prisma/schema.prisma /tmp/previous/prisma/
    cp prisma/migrations/migration_lock.toml /tmp/previous/prisma/migrations/
    set -- prisma/migrations/*/
    test "$#" -gt 1
    while [ "$#" -gt 1 ]; do
      cp -R "$1" /tmp/previous/prisma/migrations/
      shift
    done
    /app/node_modules/.bin/prisma migrate deploy --config /tmp/previous/prisma.config.ts
  ' >/dev/null
  owner_script staging-app/retire-onboarding-grants.sql
  expect 'One migration is pending' 'SELECT count(*) FROM public._prisma_migrations' "$((total - 1))"
  fixture_sql "INSERT INTO public.synthetic_records VALUES ('prior', 'Before upgrade')"
}

install_previous_panel() {
  # The current panel bootstrap requires the new grants. Retire them again
  # to reproduce the installed panel with no standing migration privileges.
  owner_script staging-app/configure-migration-access.sql
  owner_script staging-admin/bootstrap.sql
  fixture_sql 'GRANT EXECUTE ON FUNCTION firm_access.prepare_test_firm(bytea,text)
    TO principle_staging_operator_primary'
  owner_script staging-app/retire-onboarding-grants.sql
}

release_job() {
  tools sh -ec 'node src/migrate.ts migrate && node src/migrate.ts seed'
}

reject_upgrade() {
  local reason=$1 output
  echo "Reject $reason before Prisma writes a migration attempt"
  if output=$(trap - ERR; release_job 2>&1); then fail_check "$reason was accepted"; fi
  [[ "$output" == 'Database migrate failed.' ]] || fail_check "Unexpected diagnostic for $reason"
  [[ $(ledger) == "$previous" ]] || fail_check "$reason changed the migration ledger"
}

check_preflight() {
  # Introduce one difference at a time. Restore the previous release's
  # zero memberships before the owner performs the one-time adoption.
  reject_upgrade 'missing schema-owner memberships'
  sql -U bootstrap_owner -c 'GRANT principle_access_owner TO principle_staging_migrator WITH INHERIT FALSE, SET TRUE'
  reject_upgrade 'missing audit owner'
  sql -U bootstrap_owner -c 'GRANT principle_audit_owner TO principle_staging_migrator WITH INHERIT TRUE, SET TRUE'
  reject_upgrade 'inherited schema ownership'
  sql -U bootstrap_owner -c 'GRANT principle_audit_owner TO principle_staging_migrator
    WITH INHERIT FALSE, SET TRUE, ADMIN TRUE'
  reject_upgrade 'delegable schema ownership'
  sql -U bootstrap_owner -c 'GRANT principle_audit_owner TO principle_staging_migrator WITH ADMIN FALSE'
  sql -U bootstrap_owner -c 'GRANT principle_access_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE'
  reject_upgrade 'unretired database owner role switch'
  sql -U bootstrap_owner -c 'REVOKE SET OPTION FOR principle_access_owner FROM CURRENT_USER'
  check_application_permissions
  sql -U bootstrap_owner -c 'GRANT CREATE ON DATABASE principle_staging TO principle_audit_owner'
  reject_upgrade 'unretired database CREATE'
  owner_script staging-app/retire-onboarding-grants.sql
}

check_application_permissions() {
  sql -U bootstrap_owner -c 'GRANT CREATE ON DATABASE principle_staging TO principle_staging_runtime'
  reject_upgrade 'runtime database CREATE'
  sql -U bootstrap_owner -c 'REVOKE CREATE ON DATABASE principle_staging FROM principle_staging_runtime'
  fixture_sql 'GRANT CREATE ON SCHEMA protected_audit TO principle_staging_runtime'
  reject_upgrade 'runtime can create objects in a protected schema'
  fixture_sql 'REVOKE CREATE ON SCHEMA protected_audit FROM principle_staging_runtime'
  fixture_sql 'GRANT USAGE ON SCHEMA firm_access TO principle_staging_runtime'
  reject_upgrade 'unexpected runtime access to the firm schema'
  fixture_sql 'REVOKE USAGE ON SCHEMA firm_access FROM principle_staging_runtime'
  sql -U bootstrap_owner -c 'GRANT CREATE ON DATABASE principle_staging TO principle_staff_sender'
  reject_upgrade 'staff database CREATE'
  sql -U bootstrap_owner -c 'REVOKE CREATE ON DATABASE principle_staging FROM principle_staff_sender'
  fixture_sql 'GRANT CREATE ON SCHEMA firm_access TO principle_audit_owner'
  reject_upgrade 'audit owner can create objects in another schema'
  fixture_sql 'REVOKE CREATE ON SCHEMA firm_access FROM principle_audit_owner'
  fixture_sql 'GRANT USAGE ON SCHEMA protected_audit TO principle_staff_sender'
  reject_upgrade 'unexpected staff audit access'
  fixture_sql 'REVOKE USAGE ON SCHEMA protected_audit FROM principle_staff_sender'
  fixture_sql 'GRANT SELECT(subject) ON firm_access.identities TO principle_audit_owner'
  reject_upgrade 'unexpected protected column read'
  fixture_sql 'REVOKE SELECT(subject) ON firm_access.identities FROM principle_audit_owner'
  fixture_sql 'REVOKE SELECT ON firm_access.initial_checks FROM principle_audit_owner'
  reject_upgrade 'missing protected table read'
  fixture_sql 'GRANT SELECT ON firm_access.initial_checks TO principle_audit_owner'
}

migration_grants() {
  fixture_sql "SELECT oid, roleid, grantor, admin_option, inherit_option, set_option
    FROM pg_auth_members WHERE member = 'principle_staging_migrator'::regrole ORDER BY oid"
}

check_upgrade() {
  local grants upgraded sample
  grants=$(migration_grants)
  expect 'Exactly two SET-only grants' "SELECT count(*) FROM pg_auth_members
    WHERE member = 'principle_staging_migrator'::regrole AND set_option AND NOT inherit_option AND NOT admin_option
      AND roleid IN ('principle_access_owner'::regrole, 'principle_audit_owner'::regrole)" 2

  echo 'Run the packaged migration and synthetic seed with no further owner session'
  release_job
  expect 'All packaged migrations completed' "SELECT count(*) FROM public._prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL" "$total"
  upgraded=$(ledger)
  [[ $(sed '$d' <<< "$upgraded") == "$previous" ]] || fail_check 'Earlier migration history changed'
  [[ $(migration_grants) == "$grants" ]] || fail_check 'Upgrade changed standing grants'

  echo 'Rerun the same release without a privilege reset'
  release_job
  [[ $(ledger) == "$upgraded" ]] || fail_check 'Rerun changed migration history'
  [[ $(migration_grants) == "$grants" ]] || fail_check 'Rerun changed standing grants'
  expect 'Existing synthetic record survives both runs' \
    "SELECT label FROM public.synthetic_records WHERE key='prior'" 'Before upgrade'
  expect 'Upgrade preserves existing primary firm creation' \
    "SELECT has_function_privilege('principle_staging_operator_primary','firm_access.prepare_test_firm(bytea,text)','EXECUTE')" t
  expect 'Upgrade does not enable backup firm creation' \
    "SELECT has_function_privilege('principle_staging_operator_backup','firm_access.prepare_test_firm(bytea,text)','EXECUTE')" f
  expect 'Runtime has no role memberships' "SELECT count(*) FROM pg_auth_members
    WHERE member = 'principle_staging_runtime'::regrole" 0
  expect 'Runtime cannot read migration history' \
    "SELECT has_table_privilege('principle_staging_runtime','public._prisma_migrations','SELECT')" f
  sample=$(sql -U principle_staging_runtime -c "SELECT label FROM public.synthetic_records WHERE key='sample-return'")
  [[ "$sample" == 'Sample return' ]] || fail_check 'Runtime sample after upgrade'
}

migrations=(deploy/database/prisma/migrations/*/)
total=${#migrations[@]}
start_fixture
install_previous_release
install_previous_panel
previous=$(ledger)
check_preflight
owner_script staging-app/configure-migration-access.sql
check_upgrade
