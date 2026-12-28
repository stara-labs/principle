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
source tests/ops/onboarding-scripts.sh
DATABASE_TOOLS_IMAGE=$(docker build --quiet --target database-tools .)
start_fixture
owner_script staging-app/prepare-onboarding.sql
# Regeneration starts with the pinned Prisma CLI because a new migration
# necessarily changes the expected catalog. Checks use the full release job.
if [[ "$1" == --write ]]; then
  tools /app/node_modules/.bin/prisma migrate deploy --config prisma.config.ts
else
  migration migrate
fi
owner_script staging-app/retire-onboarding-grants.sql
owner_script staging-app/configure-migration-access.sql
owner_script staging-admin/bootstrap.sql
# Require successful catalog collection before allowing a documentation write.
expected=deploy/database/checks/catalog.json
permissions=deploy/database/checks/grants.json
grants=$(sql -U principle_staging_migrator < deploy/database/checks/grants.sql)
[[ -n "$grants" ]] || fail_check 'Expected protected grants'
integrity=$(sql -U principle_staging_migrator < deploy/database/checks/catalog.sql)
[[ -n "$integrity" ]] || fail_check 'Expected a PostgreSQL integrity catalog'
catalog=$(sql -U postgres < scripts/database/catalog.sql)
if [[ "$1" == --check ]]; then
  diff -u "$expected" - <<< "$integrity"
  diff -u "$permissions" - <<< "$grants"
  # PostgreSQL introspection needs visibility across all three schemas.
  # Use the owner only on this isolated fixture, without granting the job access.
  migrator=postgresql://postgres@127.0.0.1/principle_staging \
    tools /app/node_modules/.bin/prisma migrate diff --from-config-datasource \
      --to-schema prisma/schema.prisma --config prisma.config.ts --exit-code
else
  printf '%s\n' "$integrity" > "$expected"
  printf '%s\n' "$grants" > "$permissions"
fi
node scripts/database/erd.ts "$1" <<< "$catalog"
if [[ "$1" == --check ]]; then
  node scripts/docs/guides.ts --catalog <<< "$catalog"
fi
