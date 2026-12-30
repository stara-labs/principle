import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { loseOnboardingReply } from './operator-invitations.mjs';

const primary = 'principle_staging_operator_primary';
const permission = 'EXECUTE ON FUNCTION firm_access.prepare_test_firm(bytea,text)';
const newFirm = page => page.getByRole('button', { name: 'New firm' });
const submit = page => page.getByRole('button', { name: 'Add to queue' });
const label = page => page.getByLabel('Firm name');
const card = (page, name) => page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) });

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
  await t.test('new firm dialog uses product wording', async () =>
    assert.doesNotMatch(await page.getByRole('dialog').innerText(), /test firm|test address|synthetic|staging|fictional|test ·|test administrator/i));
  await snapshot(page, 'operator-test-firm');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ forcedColors: 'active' });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = '200%'; });
  await label(page).fill('N'.repeat(48));
  await t.test('the longest preview wraps at narrow width and double text size', async () =>
    assert.equal(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth), true));
  await page.keyboard.press('Escape');
  await t.test('Escape returns focus to New firm', async () =>
    assert.equal(await newFirm(page).evaluate(button => button.matches(':focus')), true));
  await t.test('preview and cancellation make no write', () => assert.equal(posts.length, before));
  await page.emulateMedia({ forcedColors: 'none' });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function waitForReceipt(admin, blocker) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const waits = await admin.query(`SELECT FROM pg_stat_activity
      WHERE usename = $1 AND wait_event_type = 'Lock' AND $2 = ANY(pg_blocking_pids(pid))`, [primary, blocker]);
    if (waits.rowCount === 1) return;
    await delay(10);
  }
  throw new Error('Test firm assignment never waited for the protected receipt');
}

async function withdrawDuringReceipt(t, page, admin, actor) {
  const lock = await admin.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('LOCK TABLE protected_audit.verification_events IN SHARE MODE');
    const { rows } = await lock.query('SELECT pg_backend_pid() AS blocker');
    const pending = request(page, { label: 'Revoked' });
    try {
      await waitForReceipt(admin, rows[0].blocker);
      await admin.query('REVOKE ' + permission + ' FROM ' + primary);
    } finally {
      await lock.query('ROLLBACK');
      await pending;
    }
    await t.test('withdrawal while writing the receipt prevents success', async () =>
      assert.equal(await pending, 403));
  } finally {
    lock.release(true);
    await admin.query('GRANT ' + permission + ' TO ' + primary);
  }
  const approval = await admin.query("SELECT FROM firm_access.approvals WHERE work_email = 'test-admin.revoked@example.test'");
  await t.test('the interrupted approval rolls back', () => assert.equal(approval.rowCount, 0));
  const requests = await admin.query('SELECT FROM firm_access.verification_requests WHERE actor_id = $1', [actor]);
  await t.test('the interrupted request rolls back', () => assert.equal(requests.rowCount, 0));
  const evidence = await admin.query(`SELECT FROM protected_audit.verification_events
    WHERE actor_id = $1 AND action = 'assign' AND succeeded`, [actor]);
  await t.test('no successful assignment event survives withdrawal', () => assert.equal(evidence.rowCount, 0));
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

// Delay only the reply to the next real queue poll. The subsequent POST
// and its readback still go through the protected host.
async function holdPoll(page) {
  await page.evaluate(() => {
    const send = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (url !== '/internal/api/onboarding' || options?.method === 'POST') return send(url, options);
      globalThis.fetch = send;
      const response = await send(url, options);
      await new Promise(resolve => { globalThis.releasePoll = resolve; });
      return response;
    };
  });
  await page.clock.fastForward(30_000);
  await page.waitForFunction(() => typeof globalThis.releasePoll === 'function');
}

async function checkQueue(t, page, admin, actor, posts) {
  const start = posts.length;
  await loseOnboardingReply(page);
  await enqueue(page, 'Cedar Ledger');
  await t.test('a lost response refreshes the queue without a second write', () => assert.equal(posts.length, start + 1));
  await t.test('the panel reports uncertainty after interruption', async () =>
    assert.match(await page.getByRole('status').textContent(), /Request unconfirmed/));
  await t.test('the queue shows the same firm name as the dialog', async () =>
    assert.equal(await card(page, 'Cedar Ledger').getByRole('heading', { level: 2 }).textContent(), 'Cedar Ledger'));
  await t.test('a case-only replay cannot replace a request', async () =>
    assert.equal(await request(page, { label: 'CEDAR LEDGER' }), 409));
  await holdPoll(page);
  try {
    await enqueue(page, 'Maple Books');
  } finally {
    await page.evaluate(() => globalThis.releasePoll());
  }
  await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
  await t.test('an older poll cannot discard the second request after readback', async () =>
    assert.equal(await card(page, 'Maple Books').isVisible(), true));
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
  await assignment.getByText('Invitation accepted for delivery').waitFor();
  const id = await assignment.getByText(/^Firm ID /).textContent();
  await t.test(name + ' displays a firm ID', () => assert.match(id, /^Firm ID [a-f0-9-]{36}$/));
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
  const { rows } = await admin.query(`SELECT i.work_email, i.organization_id FROM operator_test.receipts r
    JOIN firm_access.initial_handoffs h ON h.attempt = r.attempt
    JOIN firm_access.invitations i ON i.id = h.invitation_id
    JOIN firm_access.verification_requests v ON v.approval_id = i.approval_id
    WHERE v.actor_id = $1 AND i.work_email LIKE 'test-admin.%' ORDER BY i.work_email`, [actor]);
  await t.test('each confirmed test address reaches the sink once', () =>
    assert.deepEqual(rows.map(row => row.work_email), [first, second]));
  await t.test('each displayed firm ID matches the invitation delivered to its own recipient', () =>
    assert.deepEqual(rows.map(row => 'Firm ID ' + row.organization_id), [cedar, maple]));
  const grants = await admin.query('SELECT FROM firm_access.feature_operators WHERE actor_id = $1', [actor]);
  await t.test('the operator has no implicit feature assignments', () => assert.equal(grants.rowCount, 0));
  const releases = await admin.query('SELECT FROM firm_access.feature_releases WHERE released');
  await t.test('the staging feature releases stay closed', () => assert.equal(releases.rowCount, 0));
}

async function testFirmFlow(t, { page, actor, posts }, admin, snapshot) {
  await checkDelegation(t, page, admin);
  await withdrawDuringReceipt(t, page, admin, actor);
  await checkAuditRollback(t, page, admin);
  await reviewForm(t, page, posts, snapshot);
  await checkQueue(t, page, admin, actor, posts);
  await checkIssuance(t, page, admin, actor);
}

export { enqueue, issue, testFirmFlow };
