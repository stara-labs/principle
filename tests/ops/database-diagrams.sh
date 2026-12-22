#!/usr/bin/env bash
# Use only this checkout's tools image and a fresh, network-isolated cluster.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $# == 1 && ( $1 == --check || $1 == --write ) ]] || { echo 'Choose --check or --write.' >&2; exit 2; }

if [[ -n ${DOCKER_CONTEXT:-} || -z ${DOCKER_HOST:-} ]]; then
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' "${DOCKER_CONTEXT:-$(docker context show)}")
else
  endpoint=$DOCKER_HOST
fi
[[ $endpoint == unix:///* ]] || { echo 'A local Docker socket is required.' >&2; exit 1; }
# Pin the local endpoint for both the build and every container operation.
unset DOCKER_CONTEXT BUILDX_BUILDER
export DOCKER_HOST="$endpoint"
tools=$(docker build --quiet --target database-tools .)
cid=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=principle_staging postgres:17)
cleanup() { docker rm -fv "$cid" >/dev/null; }
trap cleanup EXIT
sql() { docker exec -i "$cid" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d principle_staging "$@"; }
for ((i=0; i<45; i++)); do
  if docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres -d principle_staging; then break; fi
  sleep 1
done
[[ $i -lt 45 ]] || { echo 'Disposable PostgreSQL failed to start.' >&2; exit 1; }
# Use the same owner workflow as the packaged 008 and 012 rehearsals.
source tests/ops/onboarding-scripts.sh
copy_onboarding_scripts "$cid"
sql <<'SQL'
CREATE ROLE bootstrap_owner LOGIN CREATEROLE NOSUPERUSER;
ALTER DATABASE principle_staging OWNER TO bootstrap_owner;
SQL
owner_oid=$(sql -c "SELECT 'bootstrap_owner'::regrole::oid")
database_oid=$(sql -c "SELECT oid FROM pg_database WHERE datname=current_database()")
owner() {
  sql -U bootstrap_owner -v expected_owner_oid="$owner_oid" -v expected_database_oid="$database_oid" "$@"
}
migrate() {
  docker run --rm --pull never --network "container:$cid" \
    -e DATABASE_URL=postgresql://principle_staging_migrator@127.0.0.1/principle_staging \
    "$tools" node src/migrate.ts "$1"
}
owner < infra/staging-app/bootstrap-roles.sql
owner <<< 'ALTER ROLE principle_staging_migrator LOGIN; ALTER ROLE principle_staging_runtime LOGIN'
migrate migrate
owner -f /tmp/staging-app/prepare-onboarding.sql
migrate migrate-restoration
owner -f /tmp/staging-app/retire-onboarding-grants.sql
owner -f /tmp/staging-admin/bootstrap.sql
# Require successful catalog collection before allowing a documentation write.
catalog=$(sql < scripts/database/catalog.sql)
node scripts/database/erd.ts "$1" <<< "$catalog"
if [[ "$1" == --check ]]; then
  node scripts/docs/guides.ts --catalog <<< "$catalog"
fi
