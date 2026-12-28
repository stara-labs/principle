#!/usr/bin/env bash
# Disposable only. The test driver authenticates to this new cluster and checks
# its system identifier before allowing the test-only database logins.
set -euo pipefail
cd "$(dirname "$0")/../.."
source tests/ops/onboarding-scripts.sh
: "${INVITE_BROWSER:?set the file URL of the local Playwright module}"
: "${DATABASE_TOOLS_IMAGE:?set the packaged database tools image}"
start_fixture browser
owner_script staging-app/prepare-onboarding.sql
migration migrate
owner_script staging-app/retire-onboarding-grants.sql
owner_script staging-app/configure-migration-access.sql
owner_script staging-admin/bootstrap.sql
docker cp infra/staging-admin/operator-issuer.sql "$cid:/tmp/infra/staging-admin/"
owner_script staging-admin/operator-issuer.sql
tools sh -ec 'node src/migrate.ts migrate && node src/migrate.ts seed && node src/migrate.ts status'
endpoint=$(docker port "$cid" 5432/tcp)
[[ "$endpoint" =~ ^127\.0\.0\.1:[0-9]+$ ]] || fail_check 'Expected one local disposable database'
export FIXTURE_PORT="${endpoint##*:}" FIXTURE_PASSWORD="$fixture_password"
FIXTURE_SYSTEM=$(fixture_sql 'SELECT system_identifier FROM pg_control_system()')
export FIXTURE_SYSTEM
node --test tests/integration/api/operator-browser.test.mjs
