#!/usr/bin/env bash
# Both images must already be local. Share only the disposable DB's loopback.
set -euo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
: "${PRI20_APP_IMAGE:?set packaged candidate image}"
cid=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=principle_staging postgres:17)
cleanup() {
  if [[ -n "${app:-}" ]]; then docker rm -f "$app" >/dev/null; fi
  docker rm -f "$cid" >/dev/null
}
trap cleanup EXIT
sql() { docker exec -i "$cid" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d principle_staging "$@"; }
for ((i=0; i<45; i++)); do
  if docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres -d principle_staging; then break; fi
  sleep 1
done
sql < infra/staging-app/bootstrap-roles.sql
sql -c 'ALTER ROLE principle_staging_migrator LOGIN; ALTER ROLE principle_staging_runtime LOGIN'
migrator=postgresql://principle_staging_migrator@127.0.0.1/principle_staging
runtime=postgresql://principle_staging_runtime@127.0.0.1/principle_staging
job() {
  docker run --rm --pull never --network "container:$cid" -e DATABASE_URL="$migrator" "$1" node src/migrate.ts "$2"
}
reject() {
  local message
  if message=$(job "$PRI20_APP_IMAGE" migrate 2>&1); then echo 'Unexpected migration success' >&2; exit 1; fi
  [[ "$message" == "Database migrate failed." ]]
}
if [[ -n "${PREVIOUS_APP_IMAGE:-}" ]]; then
  job "$PREVIOUS_APP_IMAGE" migrate
  job "$PREVIOUS_APP_IMAGE" seed
else
  {
    echo 'SET ROLE principle_staging_migrator;'
    cat deploy/database/migrations/001-synthetic-records.sql
    echo 'CREATE TABLE public.schema_migrations (version integer PRIMARY KEY);'
    echo 'INSERT INTO public.schema_migrations VALUES (1);'
  } | sql
fi
# A version alone cannot attest that 001 ran.
sql -c 'CREATE SCHEMA parked; ALTER TABLE public.synthetic_records SET SCHEMA parked'
reject
[[ $(sql -c "SELECT to_regclass('public.migration_history') IS NULL") == t ]]
sql <<'SQL'
ALTER TABLE parked.synthetic_records SET SCHEMA public;
DROP SCHEMA parked;
REVOKE SELECT ON public.schema_migrations FROM principle_staging_runtime;
SQL
echo "Checking missing runtime read"
reject
[[ $(sql -c "SELECT to_regclass('public.migration_history') IS NULL") == t ]]
sql <<'SQL'
GRANT SELECT ON public.schema_migrations TO principle_staging_runtime;
GRANT UPDATE(label) ON public.synthetic_records TO principle_staging_runtime;
SQL
echo "Checking unexpected column write"
reject
sql <<'SQL'
REVOKE UPDATE(label) ON public.synthetic_records FROM principle_staging_runtime;
INSERT INTO public.synthetic_records VALUES ('preserved','Before upgrade');
ALTER TABLE public.synthetic_records ALTER COLUMN label DROP NOT NULL;
SQL
echo "Checking column drift"
reject
sql <<'SQL'
ALTER TABLE public.synthetic_records ALTER COLUMN label SET NOT NULL;
INSERT INTO public.schema_migrations VALUES (9);
SQL
echo "Checking unexpected legacy history"
reject
# Force failure after adoption and DDL, before the runner records 002.
sql <<'SQL'
DELETE FROM public.schema_migrations WHERE version = 9;
CREATE FUNCTION fail_bridge() RETURNS event_trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'fixture-only error'; END $$;
CREATE EVENT TRIGGER reject_bridge ON ddl_command_end WHEN TAG IN ('ALTER TABLE') EXECUTE FUNCTION fail_bridge();
SQL
echo "Checking transaction rollback"
reject
[[ $(sql -c "SELECT to_regclass('public.migration_history') IS NULL AND NOT EXISTS
  (SELECT FROM pg_constraint WHERE conname = 'readiness_v1')") == t ]]
sql -c 'DROP EVENT TRIGGER reject_bridge; DROP FUNCTION fail_bridge()'
oid=$(sql -c "SELECT 'public.synthetic_records'::regclass::oid")
# Keep both migrations waiting until PostgreSQL itself observes the shared
# two-key lock. Fail rather than inferring overlap from process exit codes.
sql <<'SQL' &
DO $$
BEGIN
  PERFORM pg_advisory_xact_lock(1409017, 1);
  FOR tick IN 1..1200 LOOP
    IF (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'
      AND classid = 1409017 AND objid = 1 AND objsubid = 2 AND NOT granted) = 2 THEN
      RETURN;
    END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;
  RAISE EXCEPTION 'expected two blocked migrations';
END $$;
SQL
locker=$!
for ((i=0; i<30; i++)); do
  if [[ $(sql -c "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'
      AND classid = 1409017 AND objid = 1 AND objsubid = 2 AND granted") == 1 ]]; then break; fi
  sleep 1
done
job "$PRI20_APP_IMAGE" migrate & first=$!
job "${PREVIOUS_APP_IMAGE:-$PRI20_APP_IMAGE}" migrate & second=$!
wait "$locker"
wait "$first"
wait "$second"
if [[ -n "${DATABASE_TOOLS_IMAGE:-}" ]]; then
  docker run --rm --pull never --network "container:$cid" -e DATABASE_URL="$migrator" "$DATABASE_TOOLS_IMAGE"
  docker run --rm --pull never --network none "$DATABASE_TOOLS_IMAGE" sh -ec '
    test ! -e /app/apps/api/src/server.ts
    test ! -e /app/apps/web/dist'
fi
if [[ -z "${PREVIOUS_APP_IMAGE:-}" ]]; then
  [[ $(sql -c "SELECT count(*) FROM public.synthetic_records WHERE key = 'sample-return'") == 0 ]]
fi
# Run the exact existing Cloud Run job override against this candidate.
docker run --rm --pull never --network "container:$cid" -e DATABASE_URL="$migrator" "$PRI20_APP_IMAGE" \
  sh -c 'node src/migrate.ts migrate && node src/migrate.ts seed'
[[ $(sql -c "SELECT 'public.synthetic_records'::regclass::oid") == "$oid" ]]
[[ $(sql -c "SELECT label FROM public.synthetic_records WHERE key = 'preserved'") == 'Before upgrade' ]]
[[ $(sql -c "SELECT count(*) FROM public.migration_history") == 2 ]]
[[ $(sql -c "SELECT has_table_privilege('principle_staging_runtime','public.migration_history','SELECT')") == f ]]
# Keep the rollback check and its diagnostic on the same supplied image.
customer_image="${ROLLBACK_APP_IMAGE:-${PREVIOUS_APP_IMAGE:-}}"
if [[ -n "$customer_image" ]]; then
  customer_check='Checking supplied rollback image against upgraded schema'
else
  customer_image="$PRI20_APP_IMAGE"
  customer_check='Checking current customer image against upgraded schema'
fi

verify_customer() {
  app=$(docker run -d --rm --pull never --network "container:$cid" -e DATABASE_URL="$runtime" -e PORT=4317 "$customer_image")
  docker exec "$app" node --input-type=module -e '
    const origin = "http://127.0.0.1:4317";
    for (let i = 0; i < 30; i++) {
      if ((await fetch(origin + "/health/ready").catch(() => null))?.ok) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!(await fetch(origin + "/health/ready")).ok ||
        (await (await fetch(origin + "/api/records/sample-return")).json()).label !== "Sample return") process.exit(1);
  '
  docker rm -f "$app" >/dev/null
  app=''
}
verify_customer
# Mutate only a temporary copy inside a disposable container.
if message=$(docker run --rm --pull never --network "container:$cid" -e DATABASE_URL="$migrator" "$PRI20_APP_IMAGE" sh -ec '
  cp -R /app/deploy /app/apps /tmp/
  ln -s /app/node_modules /tmp/node_modules
  echo "-- edited" >> /tmp/deploy/database/migrations/001-synthetic-records.sql
  node /tmp/deploy/database/src/migrate.ts migrate' 2>&1); then echo 'transaction fixture must roll back' >&2; exit 1; fi
[[ "$message" == "Database migrate failed." ]]
sql -c 'GRANT SELECT(name) ON public.migration_history TO principle_staging_runtime'
echo "Checking unexpected column read"
reject
sql -c 'REVOKE SELECT(name) ON public.migration_history FROM principle_staging_runtime'
sql -c "UPDATE public.migration_history SET name = name || '-changed' WHERE id = 1"
echo "Checking changed applied history"
reject
sql -c 'DROP TABLE public.migration_history'
echo "Checking lost history"
reject
echo 'Verified adoption, rollback, concurrency, rerun, runtime isolation, readiness and history checks.'

# Keep the old shared job at 002. Only the separate tooling target can
# install and verify the staff profile. Use a second disposable database.
if [[ -n "${DATABASE_TOOLS_IMAGE:-}" ]]; then
  sql -d postgres -c 'ALTER DATABASE principle_staging RENAME TO legacy_test'
  sql -d postgres -c 'CREATE ROLE bootstrap_owner LOGIN CREATEROLE NOSUPERUSER'
  sql -d postgres -c 'CREATE DATABASE principle_staging OWNER bootstrap_owner'
  owner_sql() { sql -U bootstrap_owner "$@"; }
  sql <<'SQL'
REVOKE ALL ON DATABASE principle_staging FROM PUBLIC;
GRANT CONNECT ON DATABASE principle_staging TO principle_staging_migrator, principle_staging_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO principle_staging_migrator;
GRANT USAGE ON SCHEMA public TO principle_staging_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE principle_staging_migrator IN SCHEMA public GRANT SELECT ON TABLES TO principle_staging_runtime;
SQL
  release_job() {
    docker run --rm --pull never --network "container:$cid" -e DATABASE_URL="$migrator" "$DATABASE_TOOLS_IMAGE" \
      sh -c 'node src/migrate.ts migrate && node src/migrate.ts seed'
  }
  job "$PRI20_APP_IMAGE" migrate
  job "$PRI20_APP_IMAGE" seed
  echo 'Rehearsing isolated 002 restore before tools cutover'
  ledger() { sql -c 'SELECT id, name, run_on FROM public.migration_history ORDER BY id'; }
  baseline=$(ledger)
  # Keep the source intact. Same cluster preserves role OIDs, never copy credentials.
  docker exec "$cid" pg_dump -U postgres -Fc -f /tmp/baseline.dump principle_staging
  sql -d postgres -c 'ALTER DATABASE principle_staging RENAME TO frozen_002'
  docker exec "$cid" pg_restore -U postgres -d postgres --create --exit-on-error /tmp/baseline.dump
  echo 'Restore preserves migration identities and timestamps'
  [[ $(ledger) == "$baseline" ]]
  echo 'Restore preserves the original seeded row before any new write'
  [[ $(sql -c "SELECT label FROM public.synthetic_records WHERE key='sample-return'") == 'Sample return' ]]
  verify_customer
  release_job
  echo 'Switching images alone cannot upgrade the restored schema'
  [[ $(ledger) == "$baseline" ]]
  echo 'Restore retained the non-superuser database owner'
  [[ $(sql -c "SELECT datdba = 'bootstrap_owner'::regrole FROM pg_database WHERE datname=current_database()") == t ]]
  owner_sql < tests/integration/fixtures/access/onboarding-roles.sql
  if message=$(job "$PRI20_APP_IMAGE" migrate-staff 2>&1); then echo 'shared image must reject staff migration' >&2; exit 1; fi
  [[ "$message" == "Database migrate-staff failed." ]]
  # Change only a temporary copy in an isolated container. An otherwise
  # valid opt-in must reject a changed input before recording version 003.
  if message=$(docker run --rm --pull never --network "container:$cid" -e DATABASE_URL="$migrator" "$DATABASE_TOOLS_IMAGE" sh -ec '
    cp -R /app/deploy /app/apps /tmp/
    ln -s /app/node_modules /tmp/node_modules
    fragment=/tmp/deploy/database/migrations/003-staff-invitations/audit.sql
    chmod u+w "$fragment"
    sed -i "/^BEGIN;/a -- edited" "$fragment"
    node /tmp/deploy/database/src/migrate.ts migrate-staff' 2>&1); then echo 'modified staff SQL must be rejected' >&2; exit 1; fi
  [[ "$message" == "Database migrate-staff failed." ]]
  [[ $(sql -c 'SELECT count(*) FROM public.migration_history') == 2 ]]
  # The creator retains PostgreSQL's ADMIN-only grants. Check the same restored
  # database through failure, recovery, upgrade and subsequent release commands.
  reject_role_state() {
    local reason=$1 action=$2 result
    echo "Rejecting $reason"
    if result=$(job "$DATABASE_TOOLS_IMAGE" "$action" 2>&1); then
      echo "Unexpected $action success for $reason" >&2
      exit 1
    fi
    [[ "$result" == "Database $action failed." ]]
  }
  sql -c 'CREATE ROLE other_owner LOGIN CREATEROLE'
  sql -c 'GRANT principle_staff_sender TO other_owner WITH ADMIN TRUE, SET FALSE, INHERIT FALSE'
  reject_role_state 'additional administrator on one staff login' migrate-onboarding
  echo 'Rejected upgrade preserves the entire 002 ledger'
  [[ $(ledger) == "$baseline" ]]
  echo 'Rejected upgrade rolls back both onboarding schemas'
  [[ $(sql -c "SELECT count(*) FROM pg_namespace WHERE nspname IN ('firm_access','protected_audit')") == 0 ]]
  sql -c 'REVOKE principle_staff_sender FROM other_owner'
  release_job
  job "$DATABASE_TOOLS_IMAGE" migrate-staff
  job "$DATABASE_TOOLS_IMAGE" migrate
  # Rollback preserves the ledger but can consume sequence values.
  echo 'The third committed migration has the approved 003 digest'
  [[ $(sql -c 'SELECT name FROM public.migration_history ORDER BY id OFFSET 2') == \
    003-staff-invitations-1995a7679cebe2b4ef130edb7c6f2e85d4993ed53ddfeed8547d57cd7f9b1ec8 ]]
  reject
  job "$DATABASE_TOOLS_IMAGE" migrate-onboarding
  job "$DATABASE_TOOLS_IMAGE" migrate
  echo 'Explicit onboarding includes the scoped invitation read'
  [[ $(sql -c 'SELECT count(*) FROM public.migration_history') == 8 ]]
  echo 'Issuer can call the scoped function'
  [[ $(sql -c "SELECT has_function_privilege('principle_staff_issuer','firm_access.pending_staff(bytea,text,text,uuid[])','EXECUTE')") == t ]]
  echo 'Issuer cannot call the internal read directly'
  [[ $(sql -c "SELECT has_function_privilege('principle_staff_issuer','firm_access.pending_staff_for_session(bytea,text,text)','EXECUTE')") == f ]]
  reject
  upgraded=$(ledger)
  # Each case changes one condition on the same approved profile, then
  # restores it before the next check. All role changes die with this cluster.
  sql -c 'ALTER DATABASE principle_staging OWNER TO other_owner'
  reject_role_state 'staff administrator is not the database owner' migrate
  sql -c 'ALTER DATABASE principle_staging OWNER TO bootstrap_owner'
  sql -c 'GRANT bootstrap_owner TO other_owner WITH INHERIT FALSE, SET TRUE'
  reject_role_state 'delegated database owner' migrate
  sql -c 'REVOKE bootstrap_owner FROM other_owner'
  sql -c 'ALTER ROLE bootstrap_owner NOCREATEROLE'
  reject_role_state 'owner cannot manage credentials' migrate
  sql -c 'ALTER ROLE bootstrap_owner CREATEROLE'
  sql -c 'GRANT principle_staff_sender TO bootstrap_owner WITH SET TRUE'
  reject_role_state 'owner can switch into sender' migrate
  sql -c 'GRANT principle_staff_sender TO bootstrap_owner WITH SET FALSE, INHERIT TRUE'
  reject_role_state 'owner inherits sender privileges' migrate
  sql -c 'GRANT principle_staff_sender TO bootstrap_owner WITH INHERIT FALSE, ADMIN FALSE'
  reject_role_state 'missing ADMIN option' migrate
  sql -c 'REVOKE principle_staff_sender FROM bootstrap_owner'
  reject_role_state 'missing sender administrator' migrate
  sql -c 'GRANT principle_staff_sender TO bootstrap_owner WITH ADMIN TRUE, SET FALSE, INHERIT FALSE'
  sql -c 'GRANT other_owner TO principle_staff_issuer WITH INHERIT FALSE, SET FALSE'
  reject_role_state 'outgoing issuer membership' migrate
  sql -c 'REVOKE other_owner FROM principle_staff_issuer'
  sql -d postgres -c 'ALTER DATABASE principle_staging RENAME TO other_database'
  migrator=${migrator%/*}/other_database
  reject_role_state 'staging exception in a different database' migrate
  sql -d postgres -c 'ALTER DATABASE other_database RENAME TO principle_staging'
  migrator=${migrator%/*}/principle_staging
  job "$DATABASE_TOOLS_IMAGE" migrate
  for staff in principle_staff_issuer principle_staff_observer principle_staff_sender; do
    echo "Owner cannot switch into $staff"
    [[ $(owner_sql -c "SELECT pg_has_role(current_user,'$staff','SET')") == f ]]
    echo "Owner cannot inherit $staff privileges"
    [[ $(owner_sql -c "SELECT pg_has_role(current_user,'$staff','USAGE')") == f ]]
    echo "$staff has no staging connection grant"
    [[ $(sql -c "SELECT has_database_privilege('$staff',current_database(),'CONNECT')") == f ]]
    echo "Owner can issue NOLOGIN PASSWORD NULL for passwordless $staff"
    owner_sql -c "ALTER ROLE $staff NOLOGIN PASSWORD NULL"
    reject_role_state "disabled $staff" migrate
    echo "Failed release leaves $staff disabled"
    [[ $(sql -c "SELECT rolcanlogin FROM pg_roles WHERE rolname='$staff'") == f ]]
    owner_sql -c "ALTER ROLE $staff LOGIN"
  done
  echo 'Role checks and recovery preserve the upgraded ledger'
  [[ $(ledger) == "$upgraded" ]]
  echo 'Checking follow-on customer release at 008'
  release_job
  [[ $(ledger) == "$upgraded" ]]
  echo "$customer_check"
  verify_customer
  [[ $(ledger) == "$upgraded" ]]
  echo 'Only the explicit member upgrade can move 008 to 009'
  job "$DATABASE_TOOLS_IMAGE" migrate-members
  [[ $(sql -c 'SELECT count(*) FROM public.migration_history') == 9 ]]
  echo 'The member upgrade retains every existing onboarding migration'
  [[ $(sql -c 'SELECT id, name, run_on FROM public.migration_history ORDER BY id LIMIT 8') == "$upgraded" ]]
  echo 'The ninth migration has the reviewed member digest'
  [[ $(sql -c 'SELECT name FROM public.migration_history ORDER BY id OFFSET 8') == \
    009-members-042bb425470a0329a973e85a9c1aa51539781964c275a1ab3f5b63eca2b516c1 ]]
  members=$(ledger)
  job "$DATABASE_TOOLS_IMAGE" migrate-members
  job "$DATABASE_TOOLS_IMAGE" migrate-onboarding
  reject
  echo 'Older profiles and customer rollback must not change the member ledger'
  release_job
  verify_customer
  [[ $(ledger) == "$members" ]]
  echo 'Only the explicit lifecycle upgrade can move 009 to 010'
  job "$DATABASE_TOOLS_IMAGE" migrate-lifecycle
  [[ $(sql -c 'SELECT count(*) FROM public.migration_history') == 10 ]]
  echo 'The lifecycle upgrade retains the complete member ledger'
  [[ $(sql -c 'SELECT id, name, run_on FROM public.migration_history ORDER BY id LIMIT 9') == "$members" ]]
  echo 'The tenth migration has the reviewed lifecycle digest'
  [[ $(sql -c 'SELECT name FROM public.migration_history ORDER BY id OFFSET 9') == \
    010-membership-lifecycle-2e76b84b6fed931e9d4baae02dc8b854fc949acd694303c094318611c0cc93e0 ]]
  lifecycle=$(ledger)
  job "$DATABASE_TOOLS_IMAGE" migrate-lifecycle
  job "$DATABASE_TOOLS_IMAGE" migrate-members
  reject
  echo 'A follow-on release and customer rollback must preserve the lifecycle ledger'
  release_job
  verify_customer
  [[ $(ledger) == "$lifecycle" ]]

  # Keep this sequence on one restored cluster. Each negative changes one
  # privilege and the next operation must see the same committed history.
  sql -c 'ALTER DEFAULT PRIVILEGES FOR ROLE principle_access_owner IN SCHEMA firm_access GRANT SELECT ON TABLES TO other_owner'
  reject_role_state 'unapproved access to new feature tables' migrate-features
  echo 'Rejected feature install preserves the 010 ledger'
  [[ $(ledger) == "$lifecycle" ]]
  echo 'Rejected feature install rolls back its objects'
  [[ $(sql -c "SELECT to_regclass('firm_access.firm_features') IS NULL") == t ]]
  sql -c 'ALTER DEFAULT PRIVILEGES FOR ROLE principle_access_owner IN SCHEMA firm_access REVOKE SELECT ON TABLES FROM other_owner'
  job "$DATABASE_TOOLS_IMAGE" migrate-features
  echo 'The feature upgrade retains every lifecycle migration'
  [[ $(sql -c 'SELECT id, name, run_on FROM public.migration_history ORDER BY id LIMIT 10') == "$lifecycle" ]]
  echo 'The eleventh migration has the reviewed feature digest'
  [[ $(sql -c 'SELECT name FROM public.migration_history ORDER BY id OFFSET 10') == \
    011-firm-features-5c55c7419507c4d24510f54230880de890ab206797a2fbde431bfeb2f56848d1 ]]
  features=$(ledger)
  echo 'The feature catalog starts with three unreleased features'
  [[ $(sql -c 'SELECT count(*)=3 AND bool_and(NOT released) FROM firm_access.feature_releases') == t ]]
  echo 'The feature upgrade assigns no operator'
  [[ $(sql -c 'SELECT count(*) FROM firm_access.feature_operators') == 0 ]]
  echo 'The feature upgrade enables no firm'
  [[ $(sql -c 'SELECT count(*) FROM firm_access.firm_features') == 0 ]]
  sql -c 'GRANT EXECUTE ON FUNCTION firm_access.panel_features(bytea) TO principle_staging_runtime'
  reject_role_state 'customer runtime granted operator feature access' migrate
  sql -c 'REVOKE EXECUTE ON FUNCTION firm_access.panel_features(bytea) FROM principle_staging_runtime'
  job "$DATABASE_TOOLS_IMAGE" migrate-features
  job "$DATABASE_TOOLS_IMAGE" migrate-lifecycle
  reject
  echo 'A follow-on release and customer rollback must preserve the feature ledger'
  release_job
  verify_customer
  [[ $(ledger) == "$features" ]] || exit 1
  echo 'The explicit restoration profile preserves the 011 ledger'
  job "$DATABASE_TOOLS_IMAGE" migrate-restoration
  [[ $(sql -c 'SELECT id, name, run_on FROM public.migration_history ORDER BY id LIMIT 11') == "$features" ]] || exit 1
  echo 'The twelfth migration has the reviewed restoration digest'
  [[ $(sql -c 'SELECT name FROM public.migration_history ORDER BY id OFFSET 11') == \
    012-firm-restoration-14de56363b10fdaa1bbd5bc391d0ab4e0a2f0ed0696332c040a028be05847f70 ]] || exit 1
  restoration=$(ledger)
  job "$DATABASE_TOOLS_IMAGE" migrate-restoration
  job "$DATABASE_TOOLS_IMAGE" migrate-features
  reject
  echo 'Customer rollback and ordinary releases must preserve the authentication barrier'
  release_job
  verify_customer
  [[ $(ledger) == "$restoration" ]] || exit 1
  # Exercise the same owner cleanup and bootstrap on the 012 profile.
  source tests/ops/onboarding-scripts.sh
  copy_onboarding_scripts "$cid"
  owner_oid=$(sql -c "SELECT 'bootstrap_owner'::regrole::oid")
  database_oid=$(sql -c "SELECT oid FROM pg_database WHERE datname=current_database()")
  owner_inputs=(-v expected_owner_oid="$owner_oid" -v expected_database_oid="$database_oid")
  owner_sql "${owner_inputs[@]}" -f /tmp/staging-app/retire-onboarding-grants.sql
  owner_sql "${owner_inputs[@]}" -f /tmp/staging-admin/bootstrap.sql
  # Make each named grant check stop on Bash 3.2 as well as the CI shell.
  echo 'Temporary operator bootstrap role switching is retired'
  [[ $(owner_sql -c "SELECT pg_has_role(current_user,'principle_access_owner','SET')") == f ]] || exit 1
  echo 'Temporary operator bootstrap schema usage is retired'
  [[ $(owner_sql -c "SELECT has_schema_privilege(current_user,'firm_access','USAGE')") == f ]] || exit 1
  for role in principle_access_owner principle_audit_owner; do
    echo "Migration login cannot switch into $role after setup"
    [[ $(sql -c "SELECT pg_has_role('principle_staging_migrator','$role','SET')") == f ]] || exit 1
    echo "$role no longer has database CREATE"
    [[ $(sql -c "SELECT has_database_privilege('$role',current_database(),'CREATE')") == f ]] || exit 1
  done
  echo 'Ordinary release remains compatible after setup grants are retired'
  release_job
  sql < tests/ops/operator-sink.sql
  echo 'Verified staging-only receipt and backend grants.'
  echo 'Verified tooling-only staff upgrade, digest, rerun and shared-job refusal.'
fi
