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

# The panel's verification permissions are a separate, OID-bound release decision.
docker cp deploy/database/checks/lock.sql "$cid:/tmp/deploy/database/checks/"
docker cp infra/staging-admin/verification-access.sql "$cid:/tmp/infra/staging-admin/"
grant_verification() {
  sql -U principle_staging_migrator "${@:2}" -v expected_database_oid="$database_oid" \
    -v expected_owner_oid="$owner_oid" -v expected_login_oid="$1" \
    -f /tmp/infra/staging-admin/verification-access.sql
}
if output=$(grant_verification "$(fixture_sql "SELECT 'principle_staging_operator_backup'::regrole::oid")" 2>&1); then
  fail_check 'A different approved role must not enable primary verification'
fi
[[ "$output" == *'Approved staging verification target required'* ]] || fail_check 'Missing role mismatch diagnostic'
expect 'Rejected grant leaves primary without confirmation' \
  "SELECT has_function_privilege('principle_staging_operator_primary',
    'firm_access.confirm_recipient(bytea,uuid,uuid,text)','EXECUTE')" f
grant_verification "$(fixture_sql "SELECT 'principle_staging_operator_primary'::regrole::oid")"
expect 'Backup cannot list pending approvals' \
  "SELECT has_function_privilege('principle_staging_operator_backup','firm_access.pending_verifications(bytea)','EXECUTE')" f
expect 'No implicit permission to start a test firm' \
  "SELECT has_function_privilege('principle_staging_operator_primary','firm_access.prepare_test_firm(bytea,text)','EXECUTE')" f
docker cp infra/staging-admin/test-firm-access.sql "$cid:/tmp/infra/staging-admin/"
grant_test_firm() {
  sql -U principle_staging_migrator "${@:2}" -v expected_database_oid="$database_oid" \
    -v expected_owner_oid="$owner_oid" -v expected_login_oid="$1" \
    -f /tmp/infra/staging-admin/test-firm-access.sql
}
if output=$(grant_test_firm "$(fixture_sql "SELECT 'principle_staging_operator_backup'::regrole::oid")" 2>&1); then
  fail_check 'A different approved role must not enable test firms'
fi
[[ "$output" == *'Approved test firm target required'* ]] || fail_check 'Missing test firm target diagnostic'
grant_test_firm "$(fixture_sql "SELECT 'principle_staging_operator_primary'::regrole::oid")"
expect 'Backup has no permission to start a test firm' \
  "SELECT has_function_privilege('principle_staging_operator_backup','firm_access.prepare_test_firm(bytea,text)','EXECUTE')" f
# Each existing script still defaults to primary. Selecting backup also
# requires its own approved OID and the earlier verification grant.
primary_oid=$(fixture_sql "SELECT 'principle_staging_operator_primary'::regrole::oid")
backup_oid=$(fixture_sql "SELECT 'principle_staging_operator_backup'::regrole::oid")
backup=principle_staging_operator_backup
if output=$(grant_verification "$primary_oid" -v expected_login="$backup" 2>&1); then
  fail_check 'Backup verification requires its own OID'
fi
[[ "$output" == *'Approved staging verification target required'* ]] || fail_check 'Missing backup target diagnostic'
if output=$(grant_test_firm "$backup_oid" -v expected_login="$backup" 2>&1); then
  fail_check 'Backup creation requires prior verification authorization'
fi
[[ "$output" == *'Approved test firm target required'* ]] || fail_check 'Missing backup prerequisite diagnostic'
grant_verification "$backup_oid" -v expected_login="$backup"
expect 'Verification does not authorize backup creation' \
  "SELECT has_function_privilege('principle_staging_operator_backup','firm_access.prepare_test_firm(bytea,text)','EXECUTE')" f
grant_test_firm "$backup_oid" -v expected_login="$backup"
expect 'Backup activation is still a separate decision' \
  "SELECT rolcanlogin FROM pg_roles WHERE rolname='principle_staging_operator_backup'" f
tools sh -ec 'node src/migrate.ts migrate && node src/migrate.ts seed && node src/migrate.ts status'
docker cp infra/staging-admin/operator-accounts.sql "$cid:/tmp/infra/staging-admin/"
owner_script staging-admin/operator-accounts.sql
migration status
sql -U postgres -c 'GRANT EXECUTE ON FUNCTION firm_access.named_operator_session(text,uuid,text,text,bytea,bigint,bigint) TO principle_staging_accounts'
if migration status; then fail_check 'Unexpected named session grant must fail verification'; fi
sql -U postgres -c 'REVOKE EXECUTE ON FUNCTION firm_access.named_operator_session(text,uuid,text,text,bytea,bigint,bigint) FROM principle_staging_accounts'
migration status
endpoint=$(docker port "$cid" 5432/tcp)
[[ "$endpoint" =~ ^127\.0\.0\.1:[0-9]+$ ]] || fail_check 'Expected one local disposable database'
export FIXTURE_PORT="${endpoint##*:}" FIXTURE_PASSWORD="$fixture_password"
FIXTURE_SYSTEM=$(fixture_sql 'SELECT system_identifier FROM pg_control_system()')
export FIXTURE_SYSTEM
node --test tests/integration/api/operator-browser.test.mjs
node --test tests/integration/api/operator-accounts.test.mjs
