import assert from 'node:assert/strict';
import { loseOnboardingReply } from './operator-invitations.mjs';

const primary = 'principle_staging_operator_primary';
const permission = 'EXECUTE ON FUNCTION firm_access.prepare_test_firm(bytea,text)';
const newFirm = page => page.getByRole('button', { name: 'New test firm' });
const submit = page => page.getByRole('button', { name: 'Add to queue' });
const label = page => page.getByLabel('Firm name');
const card = (page, name) => page.locator('section').filter({ hasText: 'Test · ' + name });

async function request(page, fields) {
  return page.evaluate(async fields => {
    const response = await fetch('/internal/api/onboarding', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'prepare-test-firm', ...fields }),
    });
    return response.status;
  }, fields);
}

async function checkDelegation(t, page, admin) {
  await newFirm(page).waitFor();
  await admin.query('REVOKE ' + permission + ' FROM ' + primary);
  try {
    await t.test('a stale button cannot submit after permission is withdrawn', async () =>
      assert.equal(await request(page, { label: 'Withdrawn' }), 403));
    await page.reload();
    await page.getByText('No current assignments.').waitFor();
    await t.test('without permission the panel omits the action', async () =>
      assert.equal(await newFirm(page).count(), 0));
  } finally {
    await admin.query('GRANT ' + permission + ' TO ' + primary);
  }
  await page.getByRole('button', { name: 'Check status' }).click();
  await newFirm(page).waitFor();
  await t.test('the server rejects a caller-selected recipient', async () =>
    assert.equal(await request(page, { label: 'Wrong recipient', email: 'other@example.test' }), 403));
  for (const field of ['actor', 'approval', 'replaces']) {
    await t.test('the server rejects a nominated ' + field, async () =>
      assert.equal(await request(page, { label: 'Untrusted', [field]: '12345678-1234-1234-1234-123456789abc' }), 403));
  }
  await t.test('the server rejects a noncanonical name', async () =>
    assert.equal(await request(page, { label: 'Two  spaces' }), 403));
}

async function reviewForm(t, page, posts, snapshot) {
  const before = posts.length;
  await newFirm(page).press('Enter');
  await t.test('keyboard entry starts at the name field', async () =>
    assert.equal(await label(page).evaluate(input => input.matches(':focus')), true));
  await label(page).fill('name@example.test');
  await t.test('an address cannot become a firm name', async () => assert.equal(await submit(page).isDisabled(), true));
  await label(page).fill('Cedar Ledger');
  await page.getByText('test-admin.cedar-ledger@example.test').waitFor();
  await snapshot(page, 'operator-test-firm');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ forcedColors: 'active' });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = '200%'; });
  await label(page).fill('N'.repeat(48));
  await t.test('the longest preview wraps at narrow width and double text size', async () =>
    assert.equal(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth), true));
  await page.keyboard.press('Escape');
  await t.test('Escape returns focus to New test firm', async () =>
    assert.equal(await newFirm(page).evaluate(button => button.matches(':focus')), true));
  await t.test('preview and cancellation make no write', () => assert.equal(posts.length, before));
  await page.emulateMedia({ forcedColors: 'none' });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function checkAuditRollback(t, page, admin) {
  await admin.query('ALTER TABLE protected_audit.verification_events ADD CONSTRAINT unavailable CHECK (false) NOT VALID');
  try {
    await t.test('failure to record protected evidence cannot report success', async () =>
      assert.equal(await request(page, { label: 'Unavailable' }), 403));
  } finally {
    await admin.query('ALTER TABLE protected_audit.verification_events DROP CONSTRAINT unavailable');
  }
  const result = await admin.query("SELECT FROM firm_access.approvals WHERE work_email = 'test-admin.unavailable@example.test'");
  await t.test('a failed audit rolls back the approval', () => assert.equal(result.rowCount, 0));
}

async function enqueue(page, name) {
  await newFirm(page).click();
  await label(page).fill(name);
  await submit(page).press('Enter');
  await card(page, name).getByText('Record verification').waitFor();
}

async function checkQueue(t, page, admin, actor, posts) {
  const start = posts.length;
  await loseOnboardingReply(page);
  await enqueue(page, 'Cedar Ledger');
  await t.test('a lost response refreshes the queue without a second write', () => assert.equal(posts.length, start + 1));
  await t.test('the panel reports uncertainty after interruption', async () =>
    assert.match(await page.getByRole('status').textContent(), /Request unconfirmed/));
  await t.test('a case-only replay cannot replace a request', async () =>
    assert.equal(await request(page, { label: 'CEDAR LEDGER' }), 409));
  await enqueue(page, 'Maple Books');
  const pending = await admin.query(`SELECT r.organization_name, f.id AS firm, e.actor_id AS recorded_by
    FROM firm_access.verification_requests r JOIN firm_access.approvals a ON a.id = r.approval_id
    LEFT JOIN firm_access.organizations f ON f.partner_id = a.partner_id
    LEFT JOIN protected_audit.verification_events e ON e.request_id = r.request_id AND e.action = 'assign' AND e.succeeded
    WHERE r.actor_id = $1 ORDER BY r.organization_name`, [actor]);
  await t.test('two distinct requests survive the replay', () =>
    assert.deepEqual(pending.rows.map(row => row.organization_name), ['Test · Cedar Ledger', 'Test · Maple Books']));
  await t.test('the authenticated actor owns the protected assignment evidence', () =>
    assert.deepEqual(pending.rows.map(row => row.recorded_by), [actor, actor]));
  await t.test('queuing alone creates no firm', () => assert.deepEqual(pending.rows.map(row => row.firm), [null, null]));
}

async function issue(t, page, name, address) {
  const assignment = card(page, name);
  const email = assignment.getByLabel('Confirm exact work email');
  await email.fill(address);
  await assignment.getByRole('checkbox').check();
  await assignment.getByText('Record verification').click();
  const issue = assignment.getByText('Create firm and invite administrator');
  await issue.waitFor();
  await email.fill(address);
  await assignment.getByRole('checkbox').check();
  await issue.click();
  await assignment.getByText('Accepted for test delivery').waitFor();
  const id = await assignment.getByText(/^Firm ID /).textContent();
  await t.test(name + ' has a stable ID', () => assert.match(id, /^Firm ID [a-f0-9-]{36}$/));
  return id;
}

async function checkIssuance(t, page, admin, actor) {
  const first = 'test-admin.cedar-ledger@example.test';
  const second = 'test-admin.maple-books@example.test';
  const cedar = await issue(t, page, 'Cedar Ledger', first);
  await t.test('the second firm still requires verification', async () =>
    assert.equal(await card(page, 'Maple Books').getByText('Record verification').isVisible(), true));
  const maple = await issue(t, page, 'Maple Books', second);
  await t.test('the two requests create distinct firms', () => assert.notEqual(cedar, maple));
  const { rows } = await admin.query(`SELECT i.work_email FROM operator_test.receipts r
    JOIN firm_access.initial_handoffs h ON h.attempt = r.attempt
    JOIN firm_access.invitations i ON i.id = h.invitation_id WHERE i.work_email LIKE 'test-admin.%' ORDER BY i.work_email`);
  await t.test('each confirmed test address reaches the sink once', () =>
    assert.deepEqual(rows, [{ work_email: first }, { work_email: second }]));
  const grants = await admin.query('SELECT FROM firm_access.feature_operators WHERE actor_id = $1', [actor]);
  await t.test('the operator has no implicit feature assignments', () => assert.equal(grants.rowCount, 0));
  const releases = await admin.query('SELECT FROM firm_access.feature_releases WHERE released');
  await t.test('the staging feature releases stay closed', () => assert.equal(releases.rowCount, 0));
}

async function testFirmFlow(t, { page, actor, posts }, admin, snapshot) {
  await checkDelegation(t, page, admin);
  await checkAuditRollback(t, page, admin);
  await reviewForm(t, page, posts, snapshot);
  await checkQueue(t, page, admin, actor, posts);
  await checkIssuance(t, page, admin, actor);
}

export { testFirmFlow };
