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
verify_customer() {
  app=$(docker run -d --rm --pull never --network "container:$cid" -e DATABASE_URL="$runtime" -e PORT=4317 "${ROLLBACK_APP_IMAGE:-${PREVIOUS_APP_IMAGE:-$PRI20_APP_IMAGE}}")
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
  sql -d postgres -c 'CREATE DATABASE principle_staging'
  sql <<'SQL'
REVOKE ALL ON DATABASE principle_staging FROM PUBLIC;
GRANT CONNECT ON DATABASE principle_staging TO principle_staging_migrator, principle_staging_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO principle_staging_migrator;
GRANT USAGE ON SCHEMA public TO principle_staging_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE principle_staging_migrator IN SCHEMA public GRANT SELECT ON TABLES TO principle_staging_runtime;
CREATE ROLE principle_access_owner NOLOGIN;
CREATE ROLE principle_audit_owner NOLOGIN;
CREATE ROLE principle_staff_issuer LOGIN;
CREATE ROLE principle_staff_observer LOGIN;
CREATE ROLE principle_staff_sender LOGIN;
GRANT CREATE ON DATABASE principle_staging TO principle_access_owner, principle_audit_owner;
GRANT principle_access_owner, principle_audit_owner TO principle_staging_migrator WITH INHERIT FALSE, SET TRUE;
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
  job "$DATABASE_TOOLS_IMAGE" migrate-staff
  job "$DATABASE_TOOLS_IMAGE" migrate
  [[ $(sql -c 'SELECT name FROM public.migration_history WHERE id = 3') == \
    003-staff-invitations-1995a7679cebe2b4ef130edb7c6f2e85d4993ed53ddfeed8547d57cd7f9b1ec8 ]]
  reject
  job "$DATABASE_TOOLS_IMAGE" migrate-onboarding
  job "$DATABASE_TOOLS_IMAGE" migrate
  [[ $(sql -c 'SELECT count(*) FROM public.migration_history') == 7 ]]
  reject
  upgraded=$(ledger)
  echo 'Checking follow-on customer release at 007'
  release_job
  [[ $(ledger) == "$upgraded" ]]
  if [[ -n "${ROLLBACK_APP_IMAGE:-${PREVIOUS_APP_IMAGE:-}}" ]]; then
    echo 'Checking supplied rollback image against upgraded schema'
  else
    echo 'Checking current customer image against upgraded schema'
  fi
  verify_customer
  [[ $(ledger) == "$upgraded" ]]
  sql < infra/staging-admin/bootstrap.sql
  sql < tests/ops/operator-sink.sql
  echo 'Verified staging-only receipt and backend grants.'
  echo 'Verified tooling-only staff upgrade, digest, rerun and shared-job refusal.'
fi
