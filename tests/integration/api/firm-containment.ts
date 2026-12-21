import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { containmentFixture } from '../fixtures/access/containment.ts';
import { command, now, type ServerFixture, type Setup } from '../fixtures/access/lifecycle.ts';

type Firms = Awaited<ReturnType<typeof containmentFixture>>;

async function checkStandingPermissions(t: TestContext, server: ServerFixture, setup: Setup) {
  // The notice observer cannot resolve the access schema by name.
  // Resolve the table once without granting any additional permission.
  const { rows: [table] } = await server.db.query("SELECT 'firm_access.organizations'::regclass::oid AS id");
  const roles = { operator: setup.operator, observer: setup.observer, ...server.logins };
  for (const [label, pool] of Object.entries(roles)) {
    await t.test('containment / ' + label + ' / no direct change to firm standing', async () => {
      const permissions = await pool.query(`SELECT has_column_privilege(
        current_user, $1::oid, 'active', 'UPDATE') AS allowed`, [table.id]);
      assert.equal(permissions.rows[0]?.allowed, false);
    });
  }
}

async function checkOriginalSessions(t: TestContext, server: ServerFixture, { pairs }: Firms) {
  for (const { label, actor, otherFirmActor } of pairs) {
    const prefix = 'containment / ' + label + ' / ';
    const denied = await server.post('organization/entry', actor);
    await t.test(prefix + 'next entry denied', () => assert.equal(denied.status, 403));
    await t.test(prefix + 'no firm details', async () => assert.equal((await denied.text()).length, 0));
    await t.test(prefix + 'profile denied', async () =>
      assert.equal((await server.post('organization/profile', actor)).status, 403));
    // Time and Continue deliberately return an unavailable result on ambiguous loss.
    for (const action of ['time', 'continue']) {
      await t.test(prefix + 'no session ' + action, async () =>
        assert.equal((await server.post('organization/' + action, actor)).status, 503));
    }
    const administrator = label !== 'member';
    if (administrator) {
      await t.test(prefix + 'directory denied', async () =>
        assert.equal((await server.post('admin/members', actor)).status, 403));
      await t.test(prefix + 'second firm directory remains available', async () =>
        assert.equal((await server.post('admin/members', otherFirmActor)).status, 200));
    }

    const allowed = await server.post('organization/entry', otherFirmActor);
    assert.equal(allowed.status, 200, prefix + 'second firm still admits original session');
    const entry = await allowed.json().catch(() => assert.fail('containment / malformed second firm response'));
    assert.ok(entry && typeof entry === 'object', 'containment / second firm response required');
    await t.test(prefix + 'second firm scope intact', () => assert.ok(entry.firm === otherFirmActor.firm));
    await t.test(prefix + 'second membership intact', () => assert.ok(entry.member === otherFirmActor.member));
    await t.test(prefix + 'second firm retains role capabilities', () =>
      assert.ok(isDeepStrictEqual(entry.capabilities, {
        inviteMembers: administrator, viewOwnProfile: true, manageMembers: administrator,
      })));
  }
}

function signIn(server: ServerFixture, token: string) {
  return server.post('initial/sign-in', undefined, { token });
}

async function checkSignInDuringHold(t: TestContext, server: ServerFixture, { pairs }: Firms) {
  // Provider times have whole-second resolution. Use MFA newer than the cutoff.
  await delay(1100);
  for (const { label, actor } of pairs) {
    const denied = await signIn(server, await server.sign(actor));
    await t.test('containment / ' + label + ' / fresh sign-in denied', () => assert.equal(denied.status, 403));
    await t.test('containment / ' + label + ' / no new cookie', () => assert.equal(denied.headers.has('set-cookie'), false));
  }
}

async function checkFreshReturns(t: TestContext, server: ServerFixture, { pairs, firm }: Firms, beforeCutoff: number) {
  await delay(1100);
  for (const { label, actor, otherFirmActor } of pairs) {
    const prefix = 'restored standing / ' + label + ' / ';
    await t.test(prefix + 'original cookie remains denied', async () =>
      assert.equal((await server.post('organization/entry', actor)).status, 403));
    await t.test(prefix + 'authentication before cutoff denied', async () =>
      assert.equal((await signIn(server, await server.sign(actor, beforeCutoff))).status, 403));
    await t.test(prefix + 'fresh authentication without MFA denied', async () =>
      assert.equal((await signIn(server, await server.sign(actor, now(), false))).status, 403));

    const reply = await signIn(server, await server.sign(actor));
    const fresh = await server.enter(actor, firm, reply);
    await t.test(prefix + 'fresh MFA returns same membership', () => assert.ok(fresh.member === actor.member));
    await t.test(prefix + 'fresh session cannot revive original cookie', async () =>
      assert.equal((await server.post('organization/entry', actor)).status, 403));
    await t.test(prefix + 'second firm original cookie still works', async () =>
      assert.equal((await server.post('organization/profile', otherFirmActor)).status, 200));
  }
}

// Keep the same cookies and memberships across both state changes. The outer
// lifecycle fixture owns the server and pools.
async function checkFirmContainment(t: TestContext, server: ServerFixture, setup: Setup) {
  await checkStandingPermissions(t, server, setup);
  const firms = await containmentFixture(server);
  const { pairs, firm, setActive } = firms;
  const { db } = server;
  const liveSessions = async () => (await db.query(
    'SELECT FROM firm_access.sessions WHERE organization_id=$1 AND revoked_at IS NULL', [firm])).rowCount;
  const receipts = async (action: string) => (await db.query(
    'SELECT FROM protected_audit.events WHERE organization_id=$1 AND action=$2', [firm, action])).rowCount;
  const [entries, sessions] = await Promise.all([receipts('organization.enter'), liveSessions()]);
  assert.equal(entries, pairs.length, 'containment / initial entries must be recorded');
  assert.equal(sessions, pairs.length, 'containment / all original sessions must be live');

  // The firm stays in the rollout. An action reviewed while it was active
  // still requires standing at submission, even without a deployment change.
  const { admin, member } = firms.affected;
  const pending = command(await server.find(admin, member), 'suspend');
  const beforeCutoff = now();
  await setActive(false);
  await t.test('containment / cutoff committed before next request', async () => assert.equal(await liveSessions(), 0));
  await t.test('containment / all original sessions retained as revoked', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.sessions WHERE organization_id=$1 AND revoked_at IS NOT NULL',
      [firm])).rowCount, pairs.length));
  await t.test('containment / memberships remain active', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.memberships WHERE organization_id=$1 AND active',
      [firm])).rowCount, pairs.length));

  const change = await server.change(admin, pending);
  await t.test('containment / stale suspension denied', () => assert.equal(change.status, 409));
  await t.test('containment / no recorded suspension by revoked session', async () =>
    assert.equal(await receipts('membership.suspend'), 0));
  await checkOriginalSessions(t, server, firms);
  await checkSignInDuringHold(t, server, firms);
  await t.test('containment / requests leave firm inactive', async () =>
    assert.equal((await db.query('SELECT active FROM firm_access.organizations WHERE id=$1', [firm])).rows[0]?.active, false));
  await t.test('containment / no false entry receipts', async () => assert.equal(await receipts('organization.enter'), entries));
  await t.test('containment / no false sign-in receipts', async () => assert.equal(await receipts('session.start'), 0));

  await setActive(true);
  await t.test('restored standing / no automatic session', async () => assert.equal(await liveSessions(), 0));
  await checkFreshReturns(t, server, firms, beforeCutoff);
  await t.test('restored standing / one session per fresh return', async () =>
    assert.equal(await liveSessions(), pairs.length));
  await t.test('restored standing / only fresh returns recorded', async () =>
    assert.equal(await receipts('session.start'), pairs.length));
}

export { checkFirmContainment };
