# Invoked by the packaged migration rehearsal inside its disposable network.
customer_access() {
  local role
  for role in home verifier manager notices issuer observer sender; do
    fixture_sql "CREATE ROLE principle_staging_customer_$role LOGIN;
      GRANT CONNECT ON DATABASE principle_staging TO principle_staging_customer_$role"
  done
  reject 'unqualified customer logins'
  sql -U postgres < infra/staging-app/customer-grants.sql
  migration migrate
  fixture_sql 'GRANT EXECUTE ON FUNCTION firm_access.membership_ended(bytea) TO principle_staging_customer_home'
  reject 'customer home cannot gain management functions'
  fixture_sql 'REVOKE EXECUTE ON FUNCTION firm_access.membership_ended(bytea) FROM principle_staging_customer_home'
  fixture_sql 'REVOKE USAGE ON SCHEMA protected_audit FROM principle_staging_customer_notices'
  reject 'customer notice sink requires its own grant'
  fixture_sql 'GRANT USAGE ON SCHEMA protected_audit TO principle_staging_customer_notices'
  migration migrate
}

customer_listener() {
  app=$(docker run --rm -d --pull never --network "container:$cid" --tmpfs /run/customer:uid=1000 \
    -e PGHOST=127.0.0.1 -e PORT=4317 -e CUSTOMER_PROFILE=staging \
    -e CLOUD_SQL_INSTANCE=principle-staging-202611:us-central1:principle-staging-prisma \
    -e DATABASE_URL=postgresql://principle_staging_runtime:fixture@localhost/principle_staging \
    "$PRI20_APP_IMAGE" node --import "data:text/javascript;base64,$(base64 < tests/integration/fixtures/customer/connector.mjs | tr -d '\n')" src/server.ts)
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
    for (const path of ["/health/ready", "/api/records/sample-return", "/sign-in", "/join", "/activate"]) await status(path, 200);
    for (const path of ["/api/admin/invitations", "/api/admin/members", "/api/organization/profile"]) await status(path, 403);
    await status("/internal/features", 404);
  '
  docker rm -f "$app" >/dev/null
  app=''
}
