# Invoked by the packaged migration rehearsal inside its disposable network.
customer_access() {
  local role
  docker exec "$cid" mkdir -p /tmp/apps/api/src/database
  docker cp apps/api/src/database/customer-access.sql "$cid:/tmp/apps/api/src/database/"
  docker cp infra/staging-app/customer-grants.sql "$cid:/tmp/infra/staging-app/"
  for role in home verifier manager notices issuer observer sender; do
    sql -U bootstrap_owner -c "CREATE ROLE principle_staging_customer_$role LOGIN;
      GRANT CONNECT ON DATABASE principle_staging TO principle_staging_customer_$role"
  done
  reject 'unqualified customer logins'
  local grants=staging-app/customer-grants.sql
  expect_rejection 'wrong database for customer grants' 'Unexpected customer database' \
    "$grants" principle_staging_migrator "$owner_oid" 0
  fixture_sql 'CREATE SCHEMA operator_test; GRANT USAGE ON SCHEMA operator_test TO principle_staging_customer_home'
  expect_rejection 'unexpected operator schema access' 'Unexpected customer privileges' "$grants" principle_staging_migrator
  expect 'Rejected bootstrap rolls back customer grants' \
    "SELECT has_schema_privilege('principle_staging_customer_verifier','firm_access','USAGE')" f
  fixture_sql 'REVOKE USAGE ON SCHEMA operator_test FROM principle_staging_customer_home'
  owner_script "$grants" principle_staging_migrator
  migration migrate
  fixture_sql 'GRANT EXECUTE ON FUNCTION firm_access.membership_ended(bytea) TO principle_staging_customer_home'
  reject 'customer home cannot gain management functions'
  fixture_sql 'REVOKE EXECUTE ON FUNCTION firm_access.membership_ended(bytea) FROM principle_staging_customer_home'
  fixture_sql 'REVOKE USAGE ON SCHEMA protected_audit FROM principle_staging_customer_notices'
  reject 'customer notice sink requires its own grant'
  fixture_sql 'GRANT USAGE ON SCHEMA protected_audit TO principle_staging_customer_notices'
  migration migrate
}

start_customer() {
  app=$(docker run -d --pull never --network "container:$cid" --tmpfs /run/customer:uid=1000 \
    --mount "type=bind,src=$PWD/tests/integration/fixtures/customer/connector.mjs,dst=/app/apps/api/connector.mjs,readonly" \
    -e SWAP_TENANTS="$1" -e PGHOST=127.0.0.1 -e PORT=4317 -e CUSTOMER_PROFILE=staging \
    -e CLOUD_SQL_INSTANCE=principle-staging-202611:us-central1:principle-staging-prisma \
    -e DATABASE_URL=postgresql://principle_staging_runtime:fixture@localhost/principle_staging \
    "$PRI20_APP_IMAGE" node --import ./connector.mjs src/server.ts)
}

reject_swapped_tenants() {
  local i
  start_customer yes
  for ((i=0; i<30; i++)); do
    if [[ $(docker inspect "$app" --format '{{.State.Status}}') == exited ]]; then break; fi
    sleep 1
  done
  [[ $i -lt 30 ]] || fail_check 'Customer listener did not reject swapped tenant bindings'
  [[ $(docker wait "$app") == 1 ]] || fail_check 'Expected binding rejection before listen'
  [[ $(docker logs "$app" 2>&1) == 'API database initialization failed.' ]] || fail_check 'Unexpected startup diagnostic'
  docker rm "$app" >/dev/null
  app=''
}

customer_listener() {
  sql -U postgres <<'SQL'
INSERT INTO firm_access.organizations(id, partner_id) VALUES
  ('00000000-0000-4000-8000-000000000001', gen_random_uuid()),
  ('00000000-0000-4000-8000-000000000002', gen_random_uuid());
INSERT INTO firm_access.identity_tenants VALUES
  ('00000000-0000-4000-8000-000000000001', 'principle-staging-202611', 'one'),
  ('00000000-0000-4000-8000-000000000002', 'principle-staging-202611', 'two');
SQL
  local paired
  paired=$(sql -U principle_staging_customer_verifier -c "
    SELECT firm_access.customer_binding('00000000-0000-4000-8000-000000000001', 'principle-staging-202611', 'two')")
  [[ "$paired" == f ]] || fail_check 'Swapped customer tenant accepted'
  start_customer no
  docker exec "$app" node --input-type=module -e '
    import assert from "node:assert/strict";
    const url = "http://127.0.0.1:4317";
    for (let i = 0; i < 30; i++) {
      if ((await fetch(url + "/health").catch(() => null))?.ok) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    async function status(path, expected) {
      const reply = await fetch(url + path, { redirect: "error" });
      assert.equal(reply.status, expected, "packaged customer " + path);
    }
    for (const path of ["/health/ready", "/sign-in", "/join", "/activate"]) await status(path, 200);
    for (const path of ["/api/admin/invitations", "/api/admin/members", "/api/organization/profile"]) await status(path, 403);
    await status("/api/records/sample-return", 404);
    await status("/internal/features", 404);
  '
  docker rm -f "$app" >/dev/null
  app=''
  reject_swapped_tenants
}
