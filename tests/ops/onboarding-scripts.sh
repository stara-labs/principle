# Preserve the psql relative includes in the test's disposable database container.
copy_onboarding_scripts() {
  local container=$1 file
  docker exec "$container" mkdir -p /tmp/infra/staging-app /tmp/infra/staging-admin /tmp/deploy/database/checks
  docker cp deploy/database/checks/migration-access.sql "$container:/tmp/deploy/database/checks/"
  for file in bootstrap-roles verify-onboarding-owner configure-migration-access prepare-onboarding retire-onboarding-grants; do
    docker cp "infra/staging-app/$file.sql" "$container:/tmp/infra/staging-app/"
  done
  docker cp infra/staging-admin/bootstrap.sql "$container:/tmp/infra/staging-admin/"
}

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
  local target=${5:-principle_staging}
  sql -U "$principal" -d "$target" -v expected_owner_oid="$owner" -v expected_database_oid="$database" -f "/tmp/infra/$file"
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

migrator=postgresql://principle_staging_migrator@127.0.0.1/principle_staging

tools() {
  docker run --rm --pull never --network "container:$cid" -e DATABASE_URL="$migrator" \
    "${DATABASE_TOOLS_IMAGE:?set the packaged database tools image}" "$@"
}

migration() { tools node src/migrate.ts "$1"; }

ledger() {
  fixture_sql 'SELECT migration_name,id,checksum,started_at,finished_at,rolled_back_at
    FROM public._prisma_migrations ORDER BY migration_name,id'
}

cleanup_fixture() {
  if [[ -n "${app:-}" ]]; then docker rm -f "$app" >/dev/null; fi
  docker rm -fv "$cid" >/dev/null
}

start_owner_fixture() {
  if [[ ${1:-} == browser ]]; then
    # The host browser needs loopback only. The external connection requires SCRAM.
    fixture_password=$(openssl rand -hex 32)
    cid=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$fixture_password" postgres:17)
  else
    cid=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17)
  fi
  trap cleanup_fixture EXIT
  for ((i=0; i<45; i++)); do
    if docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres -d postgres; then break; fi
    sleep 1
  done
  [[ $i -lt 45 ]] || { echo 'Disposable PostgreSQL failed to start.' >&2; exit 1; }
  sql -U postgres -d postgres <<'SQL'
CREATE ROLE bootstrap_owner LOGIN CREATEROLE NOSUPERUSER;
CREATE DATABASE principle_staging OWNER bootstrap_owner;
SQL
  owner_oid=$(fixture_sql "SELECT 'bootstrap_owner'::regrole::oid")
  database_oid=$(fixture_sql "SELECT oid FROM pg_database WHERE datname=current_database()")
  copy_onboarding_scripts "$cid"
}

start_fixture() {
  start_owner_fixture "$@"
  owner_script staging-app/bootstrap-roles.sql
  sql -U bootstrap_owner <<'SQL'
ALTER ROLE principle_staging_migrator LOGIN;
ALTER ROLE principle_staging_runtime LOGIN;
SQL
}
