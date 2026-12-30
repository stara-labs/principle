import assert from 'node:assert/strict';
import { assignSyntheticFirm } from '../fixtures/operator/assignments.ts';

const endpoint = '/internal/api/onboarding';
const recipient = 'first@example.test';

async function openAssignment(page, admin, actor) {
  const { approval } = await assignSyntheticFirm(admin, actor, recipient, 'River CPA');
  await page.getByRole('button', { name: 'Check status' }).click();
  const assignment = page.locator('section').filter({ hasText: 'River CPA' });
  const verify = assignment.getByRole('button', { name: 'Record verification' });
  await verify.waitFor();
  return {
    assignment, approval, verify,
    email: assignment.getByLabel('Confirm exact work email'),
    contact: assignment.getByRole('checkbox', { name: /existing firm contact/ }),
    issue: assignment.getByRole('button', { name: 'Create firm and invite administrator' }),
  };
}

async function checkVerificationForm(t, page, { email, contact, verify, issue }) {
  await t.test('a pending assignment has no issue action', async () => assert.equal(await issue.count(), 0));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = '200%'; });
  await page.emulateMedia({ forcedColors: 'active' });
  await t.test('recipient verification fits the narrow viewport at double text size', async () =>
    assert.equal(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth), true));
  await t.test('the confirmation remains visible in forced colors', async () =>
    assert.equal(await contact.isVisible(), true));
  await page.emulateMedia({ forcedColors: 'none' });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1280, height: 800 });

  await email.fill('First@example.test');
  await contact.check();
  await verify.press('Enter');
  await t.test('a case mismatch returns focus to the exact address', async () =>
    assert.equal(await email.evaluate(el => el.matches(':focus')), true));
  await contact.uncheck();
  await email.fill(recipient);
  await verify.press('Enter');
  await t.test('an address alone cannot confirm existing-contact verification', async () =>
    assert.equal(await contact.evaluate(el => el.matches(':focus')), true));
}

async function checkBeforeIssue(t, admin, approval) {
  const invites = await admin.query('SELECT FROM firm_access.invitations WHERE approval_id = $1', [approval]);
  await t.test('recording verification alone issues no invitation', () => assert.equal(invites.rowCount, 0));
}

// Deliver the real POST through the loopback host. Lose only its successful
// response, leaving the subsequent read and all other requests untouched.
async function loseOnboardingReply(page) {
  await page.evaluate(endpoint => {
    const send = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const response = await send(url, options);
      if (url === endpoint && options?.method === 'POST' && response.status === 200) {
        globalThis.fetch = send;
        throw new TypeError('Synthetic interruption');
      }
      return response;
    };
  }, endpoint);
}

async function verifyAfterInterruption(t, page, admin, actor, posts) {
  const { approval, email, contact, verify, issue } = await openAssignment(page, admin, actor);
  await email.fill(recipient);
  await contact.check();
  const start = posts.length;
  await loseOnboardingReply(page);
  await verify.click();
  await page.getByRole('status').filter({ hasText: 'Verification response unavailable' }).waitFor();
  await issue.waitFor();
  await t.test('a fresh read after interruption exposes the verified assignment without retrying', () =>
    assert.deepEqual(posts.slice(start), [endpoint]));
  await checkBeforeIssue(t, admin, approval);
}

async function inviteAdministrator(t, page, admin, actor, posts, snapshot) {
  const review = await openAssignment(page, admin, actor);
  const { assignment, approval, email, contact, verify, issue } = review;
  await snapshot(page, 'operator-verify-recipient');
  const start = posts.length;
  await checkVerificationForm(t, page, review);
  await t.test('invalid confirmations send no request', () => assert.equal(posts.length, start));

  await contact.press('Space');
  await page.keyboard.press('Tab');
  await t.test('Tab reaches the verification button after confirming the existing contact', async () =>
    assert.equal(await verify.evaluate(el => el.matches(':focus')), true));
  await verify.press('Enter');
  await issue.waitFor();
  await t.test('verification confirms the recorded decision without claiming delivery', async () =>
    assert.equal(await page.getByRole('status').textContent(), 'Verification recorded. No invitation was sent.'));
  await t.test('the verification result receives keyboard focus', async () =>
    assert.equal(await page.getByRole('status').evaluate(el => el.matches(':focus')), true));
  await t.test('verification does not prefill the separate invitation decision', async () =>
    assert.equal(await email.inputValue(), ''));
  await checkBeforeIssue(t, admin, approval);
  await snapshot(page, 'operator-verified-recipient');

  await email.fill(recipient);
  await assignment.getByRole('checkbox', { name: /invite the named administrator/ }).check();
  await issue.press('Enter');
  await assignment.getByText('Invitation accepted for delivery').waitFor();
  await t.test('the named operator sees the new firm ID', async () =>
    assert.match(await assignment.getByText(/^Firm ID /).textContent(), /^Firm ID [a-f0-9-]{36}$/));
  await t.test('the assigned recipient has one receipt in the staging sink', async () => {
    const result = await admin.query(`SELECT FROM operator_test.receipts r
      JOIN firm_access.initial_handoffs h ON h.attempt = r.attempt
      JOIN firm_access.invitations i ON i.id = h.invitation_id
      WHERE i.approval_id = $1 AND i.work_email = $2`, [approval, recipient]);
    assert.equal(result.rowCount, 1);
  });
  await t.test('protected delivery evidence attributes the accepted attempt to the signed-in operator', async () => {
    const result = await admin.query(`SELECT e.actor_id FROM protected_audit.initial_delivery d
      JOIN protected_audit.events e USING (receipt_id)
      JOIN firm_access.initial_handoffs h ON h.reference = d.reference
      JOIN firm_access.invitations i ON i.id = h.invitation_id
      WHERE i.approval_id = $1 AND d.outcome = 'accepted'`, [approval]);
    assert.deepEqual(result.rows, [{ actor_id: actor }]);
  });
}

export { inviteAdministrator, loseOnboardingReply, verifyAfterInterruption };
