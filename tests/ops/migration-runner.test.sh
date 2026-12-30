#!/usr/bin/env bash
# Both images must already be local. Share only the disposable DB's loopback.
set -euo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
: "${PRI20_APP_IMAGE:?set packaged candidate image}"
source tests/ops/onboarding-scripts.sh
source tests/ops/customer-host.sh
: "${DATABASE_TOOLS_IMAGE:?set packaged database tools image}"
runtime=postgresql://principle_staging_runtime@127.0.0.1/principle_staging

reject() {
  local label=$1 action=${2:-migrate} message
  echo "Reject $label"
  if message=$(trap - ERR; migration "$action" 2>&1); then fail_check "$label"; fi
  [[ "$message" == "Database $action failed." ]] || fail_check "Unexpected diagnostic for $label"
}

check_cli() {
  local message
  if message=$(trap - ERR; migration unsupported 2>&1); then fail_check 'Invalid action accepted'; fi
  [[ "$message" == 'Choose migrate, status or seed.' ]] || fail_check 'Unexpected CLI usage diagnostic'
  docker run --rm --pull never --network none "$DATABASE_TOOLS_IMAGE" sh -ec '
    test ! -e /app/apps/api/src/server.ts
    test ! -e /app/apps/web/dist'
  docker run --rm --pull never --network none "$PRI20_APP_IMAGE" sh -ec '
    test ! -e /app/deploy/database
    test ! -e /app/node_modules/prisma'
}

concurrent_install() {
  local locker first second
  # Hold the release guard before both jobs observe an empty database.
  # Require two blocked clients on that exact lock before allowing deploy.
  sql -U postgres <<'SQL' &
DO $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('principle.prisma.release', 0));
  FOR tick IN 1..600 LOOP
    IF (SELECT count(*) FROM pg_locks holder JOIN pg_locks waiting
        USING (locktype, database, classid, objid, objsubid)
      WHERE holder.locktype='advisory' AND holder.pid=pg_backend_pid()
        AND holder.granted AND NOT waiting.granted) = 2 THEN
      RETURN;
    END IF;
    PERFORM pg_sleep(0.05);
  END LOOP;
  RAISE EXCEPTION 'expected two blocked Prisma deployments';
END $$;
SQL
  locker=$!
  for ((i=0; i<30; i++)); do
    if [[ $(fixture_sql "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted") == 1 ]]; then break; fi
    sleep 0.1
  done
  [[ $i -lt 30 ]] || fail_check 'Prisma lock not held'
  tools & first=$!
  migration migrate & second=$!
  wait "$locker"
  wait "$first"
  wait "$second"
  migration status
  expect 'Each migration completed exactly once' \
    'SELECT count(DISTINCT migration_name) = count(*) AND bool_and(finished_at IS NOT NULL
      AND rolled_back_at IS NULL) FROM public._prisma_migrations' t
  expect 'Migrate is seed-free' 'SELECT count(*) FROM public.synthetic_records' 0
}

check_default_authority() {
  expect 'No runtime read grant on migration history' \
    "SELECT has_table_privilege('principle_staging_runtime','public._prisma_migrations','SELECT')" f
  expect 'Issuer can call the scoped function' \
    "SELECT has_function_privilege('principle_staff_issuer','firm_access.pending_staff(bytea,text,text,uuid[])','EXECUTE')" t
  expect 'Issuer cannot call the internal read directly' \
    "SELECT has_function_privilege('principle_staff_issuer','firm_access.pending_staff_for_session(bytea,text,text)','EXECUTE')" f
  expect 'All three features start unreleased' 'SELECT count(*) FROM firm_access.feature_releases WHERE NOT released' 3
  expect 'No operator assigned' 'SELECT count(*) FROM firm_access.feature_operators' 0
  expect 'No firm enabled' 'SELECT count(*) FROM firm_access.firm_features' 0
}

check_runtime() {
  local operation output
  output=$(sql -U principle_staging_runtime -c "SELECT id || ':' || label FROM public.database_readiness
    CROSS JOIN public.synthetic_records WHERE key='sample-return'")
  [[ "$output" == '1:Sample return' ]] || fail_check 'Unexpected runtime read'
  for operation in "INSERT INTO public.synthetic_records VALUES ('other','Other')" \
                   'UPDATE public.synthetic_records SET label = NULL' \
                   'DELETE FROM public.synthetic_records' \
                   'TRUNCATE public.synthetic_records' \
                   'DELETE FROM public.database_readiness' \
                   'SELECT * FROM public._prisma_migrations'; do
    if output=$(trap - ERR; sql -U principle_staging_runtime -v VERBOSITY=verbose -c "$operation" 2>&1) ||
       ! grep -q 'ERROR:  42501:' <<<"$output"; then
      fail_check "Expected runtime denial for $operation"
    fi
  done
}

check_role_drift() {
  local staff action
  fixture_sql 'CREATE ROLE other_owner LOGIN CREATEROLE'
  # Each case changes one condition on the same approved schema, then
  # restores it before the next check. All role changes die with this cluster.
  sql -U bootstrap_owner -c 'GRANT CREATE ON DATABASE principle_staging TO principle_access_owner, principle_audit_owner'
  for action in migrate status seed; do
    reject "schema creation rights after installation ($action)" "$action"
  done
  sql -U bootstrap_owner -c 'REVOKE CREATE ON DATABASE principle_staging FROM principle_access_owner, principle_audit_owner'
  fixture_sql 'ALTER DATABASE principle_staging OWNER TO other_owner'
  reject 'staff administrator is not the database owner' migrate
  fixture_sql 'ALTER DATABASE principle_staging OWNER TO bootstrap_owner'
  fixture_sql 'GRANT bootstrap_owner TO other_owner WITH INHERIT FALSE, SET TRUE'
  reject 'delegated database owner' migrate
  fixture_sql 'REVOKE bootstrap_owner FROM other_owner'
  fixture_sql 'ALTER ROLE bootstrap_owner NOCREATEROLE'
  reject 'owner cannot manage credentials' migrate
  fixture_sql 'ALTER ROLE bootstrap_owner CREATEROLE'
  fixture_sql 'GRANT principle_staff_sender TO bootstrap_owner WITH SET TRUE'
  reject 'owner can switch into sender' migrate
  fixture_sql 'GRANT principle_staff_sender TO bootstrap_owner WITH SET FALSE, INHERIT TRUE'
  reject 'owner inherits sender privileges' migrate
  fixture_sql 'GRANT principle_staff_sender TO bootstrap_owner WITH INHERIT FALSE, ADMIN FALSE'
  reject 'missing ADMIN option' migrate
  fixture_sql 'REVOKE principle_staff_sender FROM bootstrap_owner'
  reject 'missing sender administrator' migrate
  fixture_sql 'GRANT principle_staff_sender TO bootstrap_owner WITH ADMIN TRUE, SET FALSE, INHERIT FALSE'
  fixture_sql 'GRANT other_owner TO principle_staff_issuer WITH INHERIT FALSE, SET FALSE'
  reject 'outgoing issuer membership' migrate
  fixture_sql 'REVOKE other_owner FROM principle_staff_issuer'
  sql -U postgres -d postgres -c 'ALTER DATABASE principle_staging RENAME TO other_database'
  migrator=${migrator%/*}/other_database
  reject 'staging exception in a different database' migrate
  sql -U postgres -d postgres -c 'ALTER DATABASE other_database RENAME TO principle_staging'
  migrator=${migrator%/*}/principle_staging
  migration migrate
  for staff in principle_staff_issuer principle_staff_observer principle_staff_sender; do
    sql -U bootstrap_owner -c "ALTER ROLE $staff NOLOGIN PASSWORD NULL"
    reject "disabled $staff"
    expect "Release does not re-enable $staff" "SELECT rolcanlogin FROM pg_roles WHERE rolname='$staff'" f
    sql -U bootstrap_owner -c "ALTER ROLE $staff LOGIN"
  done
}

check_privilege_drift() {
  # Modify one grant at a time. The privilege checks run against the actual
  # packaged job and use the same restricted login as a clean installation.
  local reason grant
  while IFS='|' read -r reason grant; do
    fixture_sql "GRANT $grant"
    reject "$reason"
    fixture_sql "REVOKE ${grant/ TO / FROM }"
  done <<'CASES'
unrelated history reader|SELECT ON public._prisma_migrations TO other_owner
history column reader|SELECT(id) ON public._prisma_migrations TO other_owner
audit owner reads extra identity data|SELECT(subject) ON firm_access.identities TO principle_audit_owner
unapproved staff acceptance writer|EXECUTE ON FUNCTION protected_audit.record_staff_acceptance(uuid) TO other_owner
membership scope helper|EXECUTE ON FUNCTION firm_access.member_included(uuid,text[]) TO other_owner
runtime role membership|other_owner TO principle_staging_runtime
runtime can create schemas|CREATE ON DATABASE principle_staging TO principle_staging_runtime
runtime temporary tables|TEMP ON DATABASE principle_staging TO principle_staging_runtime
staff can connect|CONNECT ON DATABASE principle_staging TO principle_staff_issuer
delegated schema owner|principle_access_owner TO other_owner
CASES
  fixture_sql 'GRANT SELECT(label) ON public.synthetic_records TO principle_staging_runtime WITH GRANT OPTION'
  reject 'runtime can delegate a column read'
  fixture_sql 'REVOKE SELECT(label) ON public.synthetic_records FROM principle_staging_runtime'
  fixture_sql 'GRANT SELECT ON public.database_readiness TO principle_staging_runtime WITH GRANT OPTION'
  reject 'runtime can delegate readiness'
  fixture_sql 'REVOKE GRANT OPTION FOR SELECT ON public.database_readiness FROM principle_staging_runtime'
  fixture_sql 'REVOKE SELECT ON firm_access.initial_checks FROM principle_audit_owner'
  reject 'missing initial delivery audit read'
  fixture_sql 'GRANT SELECT ON firm_access.initial_checks TO principle_audit_owner'
  fixture_sql 'REVOKE USAGE ON SCHEMA protected_audit FROM principle_access_owner'
  reject 'missing audit schema usage'
  fixture_sql 'GRANT USAGE ON SCHEMA protected_audit TO principle_access_owner'
  fixture_sql 'ALTER TABLE public.database_readiness ENABLE ROW LEVEL SECURITY'
  reject 'readiness rows hidden from runtime'
  fixture_sql 'ALTER TABLE public.database_readiness DISABLE ROW LEVEL SECURITY'
  migration status
}

check_schema_drift() {
  local digest
  fixture_sql 'REVOKE SELECT ON public.database_readiness FROM principle_staging_runtime'
  reject 'missing runtime readiness'
  fixture_sql 'GRANT SELECT ON public.database_readiness TO principle_staging_runtime'
  fixture_sql 'REVOKE SELECT ON public.synthetic_records FROM principle_staging_runtime'
  reject 'missing runtime sample read'
  fixture_sql 'GRANT SELECT ON public.synthetic_records TO principle_staging_runtime'
  fixture_sql 'GRANT UPDATE(label) ON public.synthetic_records TO principle_staging_runtime'
  reject 'unexpected runtime column write'
  fixture_sql 'REVOKE UPDATE(label) ON public.synthetic_records FROM principle_staging_runtime'
  fixture_sql 'GRANT SELECT(id) ON public._prisma_migrations TO principle_staging_runtime'
  reject 'unexpected runtime ledger column read'
  fixture_sql 'REVOKE SELECT(id) ON public._prisma_migrations FROM principle_staging_runtime'
  fixture_sql 'ALTER TABLE public.synthetic_records ALTER COLUMN label DROP NOT NULL'
  reject 'unexpected nullable label'
  fixture_sql 'ALTER TABLE public.synthetic_records ALTER COLUMN label SET NOT NULL'
  digest=$(fixture_sql 'SELECT checksum FROM public._prisma_migrations ORDER BY migration_name LIMIT 1')
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || fail_check 'Expected a Prisma migration checksum'
  fixture_sql "UPDATE public._prisma_migrations SET checksum=repeat('0',64) WHERE checksum='$digest'"
  reject 'modified application history'
  reject 'seed on modified application history' seed
  fixture_sql "UPDATE public._prisma_migrations SET checksum='$digest' WHERE checksum=repeat('0',64)"
}

verify_customer() {
  app=$(docker run -d --rm --pull never --network "container:$cid" -e DATABASE_URL="$runtime" -e PORT=4317 "$1")
  docker exec "$app" node --input-type=module -e '
    const origin = "http://127.0.0.1:4317";
    for (let i = 0; i < 30; i++) {
      if ((await fetch(origin + "/health/ready").catch(() => null))?.ok) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if ((await fetch(origin + "/sign-in")).status !== 404) throw new Error("unexpected customer profile");
    if (!(await fetch(origin + "/health/ready")).ok ||
        (await (await fetch(origin + "/api/records/sample-return")).json()).label !== "Sample return") process.exit(1);
  '
  docker rm -f "$app" >/dev/null
  app=''
}

start_fixture
check_cli
owner_script staging-app/prepare-onboarding.sql
concurrent_install
check_default_authority
owner_script staging-app/retire-onboarding-grants.sql
owner_script staging-app/configure-migration-access.sql
installed=$(ledger)
fixture_sql "INSERT INTO public.synthetic_records VALUES ('preserved','Before release')"

# Run the actual tools job override twice. Rollback is service-only and may
# use a supplied Prisma-compatible image. Never relaunch an old migration.
for attempt in 1 2; do
  tools sh -ec 'node src/migrate.ts migrate && node src/migrate.ts seed'
  expect "Customer release $attempt preserves existing data" \
    "SELECT label FROM public.synthetic_records WHERE key='preserved'" 'Before release'
  [[ $(ledger) == "$installed" ]] || fail_check "Release $attempt changed migration history"
done
check_runtime
verify_customer "$PRI20_APP_IMAGE"
if [[ -n "${ROLLBACK_APP_IMAGE:-}" ]]; then verify_customer "$ROLLBACK_APP_IMAGE"; fi
check_role_drift
check_privilege_drift
check_schema_drift
customer_access
customer_listener
migration migrate
[[ $(ledger) == "$installed" ]] || fail_check 'Role or schema checks changed migration history'
fixture_sql 'DELETE FROM public._prisma_migrations WHERE migration_name=(SELECT min(migration_name) FROM public._prisma_migrations)'
reject 'missing applied migration'
echo 'Verified Prisma install, concurrency, ordinary release, runtime isolation and drift guards.'
