import assert from 'node:assert/strict';
import { origin, serveOperator } from '../fixtures/operator/identity.mjs';
import { registerOperator } from './operator-issuer.ts';
import { enqueue, issue } from './operator-test-firms.mjs';
import { submitSetup } from './operator-setup.mjs';

async function open(t, browser, fixture, entries, binding) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  context.setDefaultTimeout(10000);
  const account = { uid: binding.uid, enrolled: !binding.setupExpiresAt };
  await serveOperator(t, context, binding, fixture, account, entries);
  return context.newPage();
}

async function submit(page, endpoint, body) {
  return page.evaluate(async ({ endpoint, body }) => {
    const response = await fetch('/internal/api/' + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return response.status;
  }, { endpoint, body });
}

async function ownedRequest({ page, name, email }) {
  await enqueue(page, name);
  const queue = await page.evaluate(async () => (await fetch('/internal/api/onboarding')).json());
  const pending = queue.filter(item => item.verificationRequired);
  assert.equal(pending.length, 1, name + ' needs exactly one pending request');
  assert.equal(pending[0].email, email, name + ' requires its own recipient');
  return { key: pending[0].key, email, confirm: 'verify', reason: 'existing_contact_confirmed' };
}

async function onboard(t, admin, primary, backup) {
  const first = await ownedRequest(primary);
  const second = await ownedRequest(backup);
  await t.test('primary cannot verify the backup request', async () =>
    assert.equal(await submit(primary.page, 'onboarding', second), 403));
  await t.test('backup cannot verify the primary request', async () =>
    assert.equal(await submit(backup.page, 'onboarding', first), 403));
  for (const operator of [primary, backup]) {
    const { name, email, actor, page } = operator;
    const displayed = await issue(t, page, name, email);
    const { rows } = await admin.query(`SELECT e.actor_id, i.organization_id
      FROM operator_test.receipts r JOIN firm_access.initial_handoffs h ON h.attempt = r.attempt
      JOIN firm_access.invitations i ON i.id = h.invitation_id
      JOIN protected_audit.verification_events e ON e.approval_id = i.approval_id
      WHERE i.work_email = $1 AND e.succeeded AND e.action = 'confirm'`, [email]);
    assert.equal(rows.length, 1, name + ' needs one delivery with verification evidence');
    await t.test(name + ' confirmation records its own operator', () => assert.equal(rows[0].actor_id, actor));
    await t.test(name + ' invitation reached the displayed firm', () =>
      assert.equal(displayed, 'Firm ID ' + rows[0].organization_id));
    operator.firm = rows[0].organization_id;
  }
}

async function featureGrants(t, admin, actors) {
  t.after(async () => {
    await admin.query('DELETE FROM firm_access.feature_operators WHERE actor_id=ANY($1::uuid[])', [actors]);
    await admin.query(`UPDATE firm_access.feature_releases SET released=false WHERE feature='memberEntry';
      REVOKE EXECUTE ON FUNCTION firm_access.panel_features(bytea),
        firm_access.panel_set_feature(bytea,uuid,text,boolean,uuid,text)
        FROM principle_staging_operator_primary, principle_staging_operator_backup`);
  });
  await admin.query(`UPDATE firm_access.feature_releases SET released=true WHERE feature='memberEntry';
    GRANT EXECUTE ON FUNCTION firm_access.panel_features(bytea),
      firm_access.panel_set_feature(bytea,uuid,text,boolean,uuid,text)
      TO principle_staging_operator_primary, principle_staging_operator_backup`);
}

async function deniedChange(t, { page, name }, firm, scenario) {
  const change = { firm, feature: 'memberEntry', enabled: true, expected: null,
    reason: 'approved_rollout', confirm: 'enable' };
  await t.test(name + ' operator ' + scenario, async () =>
    assert.equal(await submit(page, 'features', change), 409));
}

async function featureAccess(t, admin, primary, backup) {
  const actors = [primary.actor, backup.actor];
  const ids = [primary.firm, backup.firm];
  await featureGrants(t, admin, actors);
  for (const creator of [primary, backup]) {
    await deniedChange(t, creator, creator.firm, 'cannot change an unassigned firm they created');
  }
  await admin.query(`INSERT INTO firm_access.feature_operators(actor_id,organization_id)
    SELECT * FROM unnest($1::uuid[], $2::uuid[])`, [actors, ids]);
  await deniedChange(t, primary, backup.firm, 'cannot change the backup-only firm');
  await deniedChange(t, backup, primary.firm, 'cannot change the primary-only firm');
  await admin.query(`INSERT INTO firm_access.feature_operators(actor_id,organization_id)
    SELECT * FROM unnest($1::uuid[], $2::uuid[])`, [actors, [backup.firm, primary.firm]]);
  for (const { page, name } of [primary, backup]) {
    await page.goto(origin + '/internal/features');
    const selector = page.getByRole('combobox', { name: 'Firm', exact: true });
    await selector.waitFor();
    await t.test(name + ' operator sees both assigned firms', async () => {
      const listed = await selector.locator('option').evaluateAll(options => options.map(o => o.value).filter(Boolean));
      assert.deepEqual(listed.sort(), [...ids].sort());
    });
  }
  for (const firm of ids) {
    const { page } = backup;
    await page.getByRole('combobox', { name: 'Firm', exact: true }).selectOption(firm);
    await page.getByRole('button', { name: 'Enable member sign-in' }).click();
    await page.getByRole('combobox', { name: 'Reason' }).selectOption('approved_rollout');
    await page.getByRole('button', { name: 'Confirm enabling member sign-in' }).click();
    await page.getByRole('button', { name: 'Disable member sign-in' }).waitFor();
  }
  const events = await admin.query(`SELECT organization_id FROM protected_audit.feature_events
    WHERE actor_id=$1 AND outcome='changed' AND enabled AND feature='memberEntry'`, [backup.actor]);
  await t.test('both changes are attributed to the second operator', () =>
    assert.deepEqual(events.rows.map(row => row.organization_id).sort(), [...ids].sort()));
}

// Each synthetic browser gets its own signed edge and provider responses.
// Both services resolve the same pair of bindings against distinct database logins.
async function secondOperator(t, browser, fixture, { startSetup, submitPassword, submitChallenge }) {
  const { admin, panel, second } = fixture;
  const first = await registerOperator(t, admin);
  const next = await registerOperator(t, admin, 'second@example.test', 'principle_staging_operator_backup');
  next.setupExpiresAt = Math.floor(Date.now() / 1000) + 600;
  const entries = [[first, panel], [next, second]];
  const [other, page] = await Promise.all([first, next].map(binding => open(t, browser, fixture, entries, binding)));
  await other.goto(origin + '/internal/sign-in');
  await submitPassword(other);
  await submitChallenge(other);
  await startSetup(page);
  await submitSetup(page);
  await page.getByText('Authenticator added. Sign in again with your password and a new code.').waitFor();
  await t.test('enrollment alone gives the second operator no session', async () =>
    assert.equal((await page.context().cookies()).length, 0));
  await submitPassword(page);
  await submitChallenge(page);
  const primary = { page: other, actor: first.actor, name: 'Alpine CPA', email: 'test-admin.alpine-cpa@example.test' };
  const backup = { page, actor: next.actor, name: 'Birch Advisors', email: 'test-admin.birch-advisors@example.test' };
  await onboard(t, admin, primary, backup);
  await t.test('explicit feature assignments', child => featureAccess(child, admin, primary, backup));
}

export { secondOperator };
