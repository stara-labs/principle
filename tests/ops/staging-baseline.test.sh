#!/usr/bin/env bash
# One isolated PostgreSQL 17 source and its physical copy. All drift is introduced
# on the copy. Never take a database or a target from the calling environment.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${DATABASE_TOOLS_IMAGE:?set the local packaged database tools image}"
: "${BASELINE_IMAGE:?set the local packaged staging baseline job image}"
umask 077
work=$(mktemp -d)
pass_host=127.0.0.1
cid=''
cleanup() {
  if [[ -n "$cid" ]]; then docker rm -fv "$cid" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "Baseline check failed: $1" >&2; exit 1; }

start_source() {
  local admin_password
  admin_password=$(node -p 'crypto.randomUUID()')
  cid=$(POSTGRES_PASSWORD=$admin_password docker run -d --rm --pull never --network none \
    -e POSTGRES_PASSWORD -e POSTGRES_INITDB_ARGS='--auth-host=scram-sha-256 --auth-local=trust' \
    -e POSTGRES_HOST_AUTH_METHOD=scram-sha-256 postgres:17)
  for ((i=0; i<45; i++)); do
    if docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres -d postgres; then return; fi
    sleep 1
  done
  fail 'disposable source startup'
}

sql() {
  docker exec -i "$cid" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d principle_staging "$@"
}

install_002() {
  DATABASE_URL="postgresql://principle_staging_migrator:$migration_password@127.0.0.1/principle_staging" \
    docker run --rm --pull never --network "container:$cid" -e DATABASE_URL \
    "$DATABASE_TOOLS_IMAGE" sh -ec 'node src/migrate.ts migrate && node src/migrate.ts seed'
}

restore_cluster() {
  docker exec -u postgres "$cid" pg_basebackup -h /var/run/postgresql -U postgres \
    --checkpoint=fast -X stream -D /tmp/restore
  docker exec -u postgres "$cid" pg_ctl -w -D /tmp/restore -l /tmp/restore.log \
    -o '-p 5544 -h 127.0.0.1' start
}

baseline() {
  local passfile=$1
  shift
  # Mount the local CLI into the disposable database tools container only.
  docker run --rm -i --pull never --user "$(id -u):$(id -g)" --network "container:$cid" \
    -v "$PWD/scripts/database/staging:/app/scripts/database/staging:ro" -v "$work:/evidence:ro" \
    -e PGHOST="$pass_host" -e PGPASSFILE="/evidence/$passfile" \
    "$DATABASE_TOOLS_IMAGE" node /app/scripts/database/staging/baseline.ts "$@"
}

packaged_job() {
  # Keep the job's own modules and SQL. Only the test driver and disposable
  # evidence are mounted, inside the two clusters' network-free namespace.
  local fixture=tests/integration/fixtures/staging-baseline-job.mjs
  docker run --rm --pull never --user "$(id -u):$(id -g)" --network "container:$cid" \
    -v "$PWD/$fixture:/app/$fixture:ro" -v "$work:/evidence:ro" \
    --entrypoint node "$BASELINE_IMAGE" --test "/app/$fixture"
}

# The physical copy initially shares the source verifiers. Rotate only the
# three fixture logins on the new target before any comparison.
fixture_passwords() {
  local port=$1 file=$2 role password encoded
  for role in bootstrap_owner principle_staging_migrator principle_staging_runtime; do
    password=$(node -p 'crypto.randomUUID()')
    encoded=$password
    if [[ $role == principle_staging_migrator ]]; then migration_password=$password; fi
    # Exercise both supported passfile escapes with an actual password challenge.
    if [[ $role == principle_staging_runtime ]]; then
      password="$password"':sample\fixture'
      encoded="$encoded"'\:sample\\fixture'
    fi
    printf "ALTER ROLE %s PASSWORD '%s';\n" "$role" "$password" | sql -p "$port" > /dev/null 2>&1 ||
      fail 'set disposable password'
    printf '%s:%s:principle_staging:%s:%s\n' "$pass_host" "$port" "$role" "$encoded" >> "$work/$file"
  done
}

capture() { baseline source.pass capture; }

compare() {
  baseline "${1:-restore.pass}" compare /evidence/source /evidence/receipt
}

source_metadata() {
  sql -c "SELECT json_build_object(
    'reference',repeat('a',32),'port',5432,'owner','bootstrap_owner',
    'databaseOid',oid::bigint,'ownerOid',datdba::bigint,
    'migratorOid','principle_staging_migrator'::regrole::oid::bigint,
    'runtimeOid','principle_staging_runtime'::regrole::oid::bigint)
    FROM pg_database WHERE datname=current_database()"
}

hold() {
  local label=$1 phase=$2 status
  shift 2
  echo "$label"
  if "$@" > "$work/out" 2> "$work/error"; then fail "$label accepted"; else status=$?; fi
  [[ $status == 1 ]] || fail "$label exit code"
  [[ ! -s "$work/out" ]] || fail "$label emitted a receipt"
  printf 'Staging 002 hold at %s.\n' "$phase" > "$work/expected"
  cmp -s "$work/expected" "$work/error" || fail "$label bounded diagnostic"
}

match() {
  echo "$1"
  compare < "$work/restore" > "$work/out" 2> "$work/error" || fail "$1 rejected"
  [[ ! -s "$work/error" ]] || fail "$1 unexpected error"
  printf 'Staging 002 baseline matches. Independent restore review required.\n' > "$work/expected"
  cmp -s "$work/expected" "$work/out" || fail "$1 receipt"
}

# The checked port belongs to the second cluster inside our isolated namespace.
restored_sql() { sql -p 5544 -c "$1"; }

drift() {
  local label=$1 phase=$2 change=$3 undo=$4
  restored_sql "$change"
  hold "$label" "$phase" compare < "$work/restore"
  restored_sql "$undo"
  match "Recovered after $label"
}

start_source
sql -d postgres <<'SQL'
CREATE ROLE bootstrap_owner LOGIN CREATEROLE NOSUPERUSER;
CREATE DATABASE principle_staging OWNER bootstrap_owner;
SQL
sql -U bootstrap_owner < infra/staging-app/bootstrap-roles.sql
sql -U bootstrap_owner <<'SQL'
ALTER ROLE principle_staging_migrator LOGIN;
ALTER ROLE principle_staging_runtime LOGIN;
SQL
fixture_passwords 5432 source.pass
install_002
source_metadata > "$work/source"
echo 'Capture emits only a versioned fingerprint'
capture < "$work/source" > "$work/receipt" 2> "$work/error" || fail 'capture'
[[ ! -s "$work/error" ]] || fail 'unexpected capture error'
grep -Exq 'staging-002:[0-9a-f]{64}' "$work/receipt" || fail 'receipt format'
[[ $(wc -c < "$work/receipt") -eq 77 ]] || fail 'unexpected capture output'

echo 'Restore a separate cluster before comparing'
restore_cluster
fixture_passwords 5544 restore.pass
sed 's/5432/5544/;s/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/' "$work/source" > "$work/restore"
match 'A fresh physical copy preserves 002 and role bindings'
packaged_job

identity='separate target and approved identities'
hold 'Source reuse is refused' "$identity" compare < "$work/source"
sed 's/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/' "$work/restore" |
  hold 'Reused approval reference is refused' "$identity" compare
sed 's/5544/5432/' "$work/restore" | hold 'Reused listener is refused' "$identity" compare
sed 's/:5544:/:5545:/' "$work/restore.pass" > "$work/offline.pass"
sed 's/5544/5545/' "$work/restore" | hold 'Unavailable target is held' 'owner connection and identity' compare offline.pass
sed 's/5432/5432, "extra":"private-fixture-value"/' "$work/source" | hold 'Unknown metadata is private' 'approved inputs' capture
for field in databaseOid ownerOid migratorOid runtimeOid; do
  sed -E "s/(\"$field\" *: *)[0-9]+/\\199999/" "$work/source" > "$work/wrong"
  phase='owner and role bindings'
  if [[ "$field" == databaseOid || "$field" == ownerOid ]]; then phase='owner connection and identity'; fi
  hold "Mismatched $field cannot produce a source receipt" "$phase" capture < "$work/wrong"
done

cp "$work/receipt" "$work/original"
printf 'private-fixture-value\n' > "$work/receipt"
hold 'Malformed receipt stays private' 'approved inputs' compare < "$work/restore"
printf 'staging-002:%064d\n' 0 > "$work/receipt"
hold 'An unrelated well-formed receipt cannot pass' 'source and restore comparison' compare < "$work/restore"
mv "$work/original" "$work/receipt"

credentials='scoped credentials'
hold 'Missing file cannot use ambient credentials' "$credentials" compare missing.pass < "$work/restore"
ln -s restore.pass "$work/linked.pass"
hold 'Symlink is not a protected passfile' "$credentials" compare linked.pass < "$work/restore"
cp "$work/restore.pass" "$work/shared.pass"
chmod 0644 "$work/shared.pass"
hold 'Shared passfile is rejected' "$credentials" compare shared.pass < "$work/restore"
sed '1d' "$work/restore.pass" > "$work/missing-user.pass"
hold 'Missing login' "$credentials" compare missing-user.pass < "$work/restore"
sed 's/:principle_staging_runtime:/:bootstrap_owner:/' "$work/restore.pass" > "$work/duplicate.pass"
hold 'Ambiguous owner entry' "$credentials" compare duplicate.pass < "$work/restore"
sed '1s/:[^:]*$/:/' "$work/restore.pass" > "$work/empty.pass"
hold 'Empty password cannot trigger fallback' "$credentials" compare empty.pass < "$work/restore"
awk -F: 'BEGIN {OFS=":"} NR==1 {first=$5} NR==2 {$5=first} {print}' "$work/restore.pass" > "$work/reuse.pass"
hold 'Shared role passwords are refused' "$credentials" compare reuse.pass < "$work/restore"
for field in 1 2 3 4; do
  awk -F: -v col="$field" 'BEGIN {OFS=":"} NR==2 {$col="*"} {print}' "$work/restore.pass" > "$work/wildcard.pass"
  hold "Wildcard in field $field" "$credentials" compare wildcard.pass < "$work/restore"
done
sed 's/:5432:/:5544:/' "$work/source.pass" > "$work/inherited.pass"
hold 'Copied source credentials fail on the isolated target' 'owner connection and identity' compare inherited.pass < "$work/restore"
for role in bootstrap_owner principle_staging_migrator principle_staging_runtime; do
  case $role in
    bootstrap_owner) phase='owner connection and identity' ;;
    principle_staging_migrator) phase='migration login and 002 ledger' ;;
    principle_staging_runtime) phase='runtime login, readiness and sample' ;;
  esac
  sed "/:$role:/s/$/-incorrect/" "$work/restore.pass" > "$work/wrong.pass"
  hold "Wrong $role password" "$phase" compare wrong.pass < "$work/restore"
done
match 'All three restored logins authenticate with scoped credentials'

roles='owner and role bindings'
access='002 tables and privileges'
ledger='migration login and 002 ledger'
recovery='source and restore comparison'
drift 'Extra workload membership' "$roles" \
  'CREATE ROLE spare NOLOGIN; GRANT spare TO principle_staging_runtime' 'DROP ROLE spare'
drift 'Owner cannot switch to the migrator' "$roles" \
  'GRANT principle_staging_migrator TO bootstrap_owner WITH SET TRUE' \
  'REVOKE SET OPTION FOR principle_staging_migrator FROM bootstrap_owner'
drift 'Unexpected public connection right' "$roles" \
  'GRANT CONNECT ON DATABASE principle_staging TO PUBLIC' 'REVOKE CONNECT ON DATABASE principle_staging FROM PUBLIC'
drift 'Onboarding already started' 'pre-onboarding state' \
  'CREATE SCHEMA firm_access' 'DROP SCHEMA firm_access'
drift 'Owner ledger read is not required' "$access" \
  'GRANT SELECT ON public.migration_history TO bootstrap_owner' 'REVOKE SELECT ON public.migration_history FROM bootstrap_owner'
drift 'Runtime column write' "$access" \
  'GRANT UPDATE(label) ON public.synthetic_records TO principle_staging_runtime' \
  'REVOKE UPDATE(label) ON public.synthetic_records FROM principle_staging_runtime'
drift 'Runtime ledger access' "$access" \
  'GRANT SELECT(name) ON public.migration_history TO principle_staging_runtime' \
  'REVOKE SELECT(name) ON public.migration_history FROM principle_staging_runtime'
drift 'Changed migrator defaults' "$access" \
  'ALTER DEFAULT PRIVILEGES FOR ROLE principle_staging_migrator IN SCHEMA public REVOKE SELECT ON TABLES FROM principle_staging_runtime' \
  'ALTER DEFAULT PRIVILEGES FOR ROLE principle_staging_migrator IN SCHEMA public GRANT SELECT ON TABLES TO principle_staging_runtime'
drift 'Extra label index' "$access" \
  'CREATE INDEX extra_label ON public.synthetic_records(label)' \
  'DROP INDEX public.extra_label'
drift 'Extra label constraint' "$access" \
  'ALTER TABLE public.synthetic_records ADD CONSTRAINT extra_label CHECK (length(label) > 0)' \
  'ALTER TABLE public.synthetic_records DROP CONSTRAINT extra_label'
drift 'Nondefault text collation' "$access" \
  'ALTER TABLE public.synthetic_records ALTER COLUMN label TYPE text COLLATE "C"' \
  'ALTER TABLE public.synthetic_records ALTER COLUMN label TYPE text COLLATE "default"'
drift 'Inherited label column' "$access" \
  'CREATE SCHEMA isolated; CREATE TABLE isolated.parent(label text); ALTER TABLE public.synthetic_records INHERIT isolated.parent' \
  'ALTER TABLE public.synthetic_records NO INHERIT isolated.parent; DROP TABLE isolated.parent; DROP SCHEMA isolated'
drift 'Unexpected table descendant' "$access" \
  'CREATE SCHEMA isolated; CREATE TABLE isolated.child() INHERITS (public.synthetic_records)' \
  'DROP TABLE isolated.child; DROP SCHEMA isolated'
drift 'Missing readiness row' 'runtime login, readiness and sample' \
  'DELETE FROM public.schema_migrations' 'INSERT INTO public.schema_migrations VALUES (1)'
drift 'Unexpected ledger entry' "$ledger" \
  "INSERT INTO public.migration_history(id,name,run_on) OVERRIDING SYSTEM VALUE VALUES (3,'private-fixture-value',now())" \
  'DELETE FROM public.migration_history WHERE id > 2'
drift 'Changed applied checksum' "$ledger" \
  "UPDATE public.migration_history SET name=name||'private-fixture-value' WHERE id=2" \
  "UPDATE public.migration_history SET name=replace(name,'private-fixture-value','') WHERE id=2"
drift 'Owner privileges differ from the source' "$recovery" \
  'ALTER ROLE bootstrap_owner CREATEDB' 'ALTER ROLE bootstrap_owner NOCREATEDB'
drift 'Valid names but different application times' "$recovery" \
  "UPDATE public.migration_history SET run_on=run_on+interval '1 second'" \
  "UPDATE public.migration_history SET run_on=run_on-interval '1 second'"
drift 'Unavailable sample' 'runtime login, readiness and sample' \
  "UPDATE public.synthetic_records SET label='private-fixture-value' WHERE key='sample-return'" \
  "UPDATE public.synthetic_records SET label='Sample return' WHERE key='sample-return'"
drift 'Changed record count' "$recovery" \
  "INSERT INTO public.synthetic_records VALUES ('another','private-fixture-value')" \
  "DELETE FROM public.synthetic_records WHERE key='another'"
echo 'Source still returns the original fingerprint'
capture < "$work/source" > "$work/rechecked"
cmp -s "$work/receipt" "$work/rechecked" || fail 'source changed'
