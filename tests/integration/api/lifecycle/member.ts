import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { command, competingChanges, now, receipt, type ServerFixture, type Session } from '../../fixtures/access/lifecycle.ts';

async function suspendMember(t: TestContext, fixture: ServerFixture) {
  const { db } = fixture;
  const { admin, firm } = await fixture.team();
  const member = await fixture.staff(admin, 'Taylor');
  const otherFirmMember = await fixture.staff((await fixture.team()).admin, 'Taylor');
  const otherSession = randomBytes(32);
  await db.query(`INSERT INTO firm_access.sessions(token_hash,organization_id,membership_id,started_at,idle_until,hard_until)
    SELECT $2,organization_id,membership_id,started_at,idle_until,hard_until FROM firm_access.sessions WHERE membership_id=$1`,
  [member.member, otherSession]);
  const target = await fixture.find(admin, member);
  const suspend = command(target, 'suspend');
  const replies = await competingChanges('member / identical suspension',
    fixture.change(admin, suspend), fixture.change(admin, suspend));
  assert.ok(replies.every(reply => reply.status === 200), 'member / both identical requests confirmed');
  const outcomes = await Promise.all(replies.map(receipt));
  await t.test('member / one change and one exact retry', () => assert.ok(isDeepStrictEqual(outcomes.sort(), ['changed','replayed'])));
  const suspended = await fixture.find(admin, member);
  assert.equal(suspended.status, 'suspended', 'member / suspended directory entry required before restoration');
  await t.test('member / suspended', async () => {
    const standing = await db.query(`SELECT FROM firm_access.memberships
      WHERE organization_id=$1 AND id=$2 AND NOT active AND removed_at IS NULL`, [firm, member.member]);
    assert.equal(standing.rowCount, 1);
  });
  await t.test('member / every handle revoked', async () => assert.equal((await db.query(
    'SELECT FROM firm_access.sessions WHERE membership_id=$1 AND revoked_at IS NOT NULL', [member.member])).rowCount, 2));
  await t.test('member / same identity in another firm unaffected', async () =>
    assert.equal((await fixture.post('organization/profile', otherFirmMember)).status, 200));
  for (const path of ['entry','profile','time','continue']) {
    const response = await fixture.post('organization/' + path, member);
    await t.test('cutoff / ' + path + ' confirmed loss', () => assert.equal(response.status, 410));
    await t.test('cutoff / ' + path + ' clears session', () =>
      assert.ok(response.headers.get('set-cookie') === '__Host-principle=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict',
        'cutoff / expected clearing cookie only'));
  }
  return { admin, member, otherFirmMember, firm, target, suspend, suspended };
}

type Suspension = Awaited<ReturnType<typeof suspendMember>>;

async function checkStaleReview(t: TestContext, fixture: ServerFixture, state: Suspension) {
  const { admin, member, firm, suspended } = state;
  const { db } = fixture;
  await t.test('member / no implicit change of role on restoration', async () => assert.equal(
    (await fixture.change(admin, { ...command(suspended, 'reactivate'), role: 'administrator' })).status, 409));
  // Simulate a separately verified address change while a confirmation is open.
  const stale = command(suspended, 'reactivate');
  const updateVerified = (email: string) => db.query(`UPDATE firm_access.identities SET verified_email=$3
    WHERE organization_id=$1 AND subject=$2`, [firm, member.subject, email]);
  const replacement = 'replacement@example.test';
  await updateVerified(replacement);
  try {
    await t.test('member / replaced address requires renewed review', async () =>
      assert.equal((await fixture.change(admin, stale)).status, 409));
    await t.test('member / only the current address is visible', async () =>
      assert.ok((await fixture.find(admin, member)).email === replacement, 'member / directory must show the verified replacement'));
  } finally {
    await updateVerified(member.email);
  }
  await t.test('member / stale confirmation remains invalid after address reversal', async () =>
    assert.equal((await fixture.change(admin, stale)).status, 409));
}

async function restoreMember(t: TestContext, fixture: ServerFixture, state: Suspension) {
  const { admin, member, firm, target, suspend } = state;
  const signIn = (token: string) => fixture.post('initial/sign-in', undefined, { token });
  const old = await fixture.sign(member);
  await t.test('member / sign-in while suspended denied', async () => assert.equal((await signIn(old)).status, 403));
  await checkStaleReview(t, fixture, state);

  const restore = command(await fixture.find(admin, member), 'reactivate');
  assert.equal((await fixture.change(admin, restore)).status, 200, 'member / restoration confirmed');
  await t.test('member / invalidated handles remain denied', async () =>
    assert.equal((await fixture.post('organization/entry', member)).status, 403));
  await t.test('member / pre-restoration proof remains denied', async () => assert.equal((await signIn(old)).status, 403));
  await t.test('member / late exact retry returns historical acknowledgement', async () =>
    assert.equal(await receipt(await fixture.change(admin, suspend)), 'replayed'));
  await t.test('member / stale confirmation cannot suspend a second time', async () =>
    assert.equal((await fixture.change(admin, command(target, 'suspend'))).status, 409));
  await t.test('member / replay cannot reverse restoration', async () => assert.equal((await fixture.find(admin, member)).status, 'active'));
  // Auth times are whole seconds. Require a strictly newer provider sign-in.
  await delay(1100);
  await t.test('member / fresh sign-in still requires MFA', async () =>
    assert.equal((await signIn(await fixture.sign(member, now(), false))).status, 403));
  const renewed = await fixture.enter(member, firm, await signIn(await fixture.sign(member)));
  await t.test('member / same immutable membership restored', () => assert.ok(renewed.member === member.member));
  return { renewed, restoreRequest: restore.requestId };
}

async function removeMember(t: TestContext, fixture: ServerFixture, state: Suspension, renewed: Session) {
  const { db } = fixture;
  const { admin, member, firm } = state;
  const target = await fixture.find(admin, member);
  assert.ok(target.id === renewed.member, 'member / removal requires the original restored membership');
  const remove = command(target, 'remove');
  assert.equal((await fixture.change(admin, remove)).status, 200, 'member / terminal removal committed');
  const removed = await fixture.find(admin, member);
  assert.equal(removed.status, 'removed', 'member / terminal entry required before checking restoration denial');
  await t.test('member / terminal standing', async () => {
    const standing = await db.query(`SELECT FROM firm_access.memberships
      WHERE organization_id=$1 AND id=$2 AND NOT active AND removed_at IS NOT NULL`, [firm, member.member]);
    assert.equal(standing.rowCount, 1);
  });
  await t.test('member / restored handle cut off immediately', async () =>
    assert.equal((await fixture.post('organization/entry', renewed)).status, 410));
  await t.test('member / terminal restoration denied', async () =>
    assert.equal((await fixture.change(admin, command(removed, 'reactivate'))).status, 409));
  await t.test('member / rehire invitation denied', async () =>
    assert.equal((await fixture.post('admin/invitations', admin,
      { operation: 'issue', firm, email: renewed.email, requestId: randomUUID() })).status, 409));
  await t.test('member / original activation retained', async () => assert.equal((await db.query(
    "SELECT FROM protected_audit.events WHERE actor_id=$1 AND outcome='activated'", [member.member])).rowCount, 1));
  await t.test('member / cutoff evidence counts both revoked sessions', async () =>
    assert.equal((await db.query(`SELECT FROM protected_audit.events e JOIN protected_audit.membership_effects x USING(receipt_id)
      WHERE e.actor_id=$1 AND e.outcome='changed' AND x.target_id=$2 AND x.sessions_revoked=2`,
    [admin.member, member.member])).rowCount, 1));
  return remove.requestId;
}

async function checkOtherFirm(t: TestContext, fixture: ServerFixture, original: Session) {
  // Reuse the original cookie. A fresh sign-in could hide an unintended cutoff.
  const response = await fixture.post('organization/entry', original);
  assert.equal(response.status, 200, 'removal / original session in the other firm still works');
  const entry = await response.json().catch(() => assert.fail('removal / invalid other firm entry'));
  await t.test('removal / original firm retained', () => assert.ok(entry?.firm === original.firm));
  await t.test('removal / original membership retained', () => assert.ok(entry?.member === original.member));
  await t.test('removal / other firm still permits the original profile read', async () =>
    assert.equal((await fixture.post('organization/profile', original)).status, 200));
}

const receiptTransitions = {
  reactivate: { prior: 'suspended', resulting: 'active' },
  remove: { prior: 'active', resulting: 'removed' },
} as const;

async function checkReceipt(t: TestContext, fixture: ServerFixture, state: Suspension,
  requestId: string, operation: keyof typeof receiptTransitions) {
  const expected = receiptTransitions[operation];
  // Follow the exact request into protected history after removal. Do not
  // filter by expected outcome or actor, which could mask extra receipts.
  const { rows } = await fixture.db.query(`
    SELECT e.organization_id, e.actor_id, e.actor_role, e.action, e.outcome,
      x.target_id, x.target_role, x.prior_state, x.resulting_state
    FROM firm_access.membership_actions a
    JOIN protected_audit.membership_effects x ON x.action_id = a.id
    JOIN protected_audit.events e USING (receipt_id)
    WHERE a.organization_id = $1 AND a.request_id = $2`, [state.firm, requestId]);
  assert.equal(rows.length, 1, operation + ' / one protected receipt for the request');
  const [event] = rows;
  await t.test('recorded in the acting firm', () => assert.ok(event.organization_id === state.firm));
  await t.test('attributed to the acting membership', () => assert.ok(event.actor_id === state.admin.member));
  await t.test('actor had administrator authority', () => assert.equal(event.actor_role, 'administrator'));
  await t.test('identifies the original member', () => assert.ok(event.target_id === state.member.member));
  await t.test('target retained the member role', () => assert.equal(event.target_role, 'member'));
  await t.test('records the requested action', () => assert.equal(event.action, 'membership.' + operation));
  await t.test('records a committed change', () => assert.equal(event.outcome, 'changed'));
  await t.test('records the prior standing', () =>
    assert.equal(event.prior_state, expected.prior));
  await t.test('records the resulting standing', () =>
    assert.equal(event.resulting_state, expected.resulting));
}

// Keep one membership throughout so historical receipts, session cutoffs
// and the final activation record all refer to the original immutable ID.
async function ordinary(t: TestContext, fixture: ServerFixture) {
  const state = await suspendMember(t, fixture);
  const { renewed, restoreRequest } = await restoreMember(t, fixture, state);
  const removeRequest = await removeMember(t, fixture, state, renewed);
  await t.test('member / removal preserves access in the other firm', t => checkOtherFirm(t, fixture, state.otherFirmMember));
  await t.test('member / reactivation receipt survives removal', t => checkReceipt(t, fixture, state, restoreRequest, 'reactivate'));
  await t.test('member / permanent removal receipt', t => checkReceipt(t, fixture, state, removeRequest, 'remove'));
}

export { ordinary };
