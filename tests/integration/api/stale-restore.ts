import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { Client, Pool } from 'pg';
import { containmentFixture } from '../fixtures/access/containment.ts';
import { command, type ServerFixture, type Session, type Setup } from '../fixtures/access/lifecycle.ts';
import { pendingAdministrator, type RestoredCopy, type Snapshot } from '../fixtures/access/stale-restore.ts';

// Keep the original firm explicitly included on each call. Denials on the
// restored copy must reflect its hold, independent of the rollout.
async function usableOffers(verifier: Pool | Client, issuer: Session, invitation: string) {
  const result = await verifier.query("SELECT FROM firm_access.staff_context($1,$2,'pending',$3)",
    [issuer.firm, invitation, [issuer.firm]]);
  return result.rowCount;
}

async function allowedEntries(home: Pool | Client, actor: Session) {
  const result = await home.query('SELECT FROM firm_access.organization_entry_with_members($1,$2)',
    [actor.digest, [actor.firm]]);
  return result.rowCount;
}

// A and B have the same recipient but separate issuers and pending offers.
// Only A changes between the backup and the recovery exercise.
async function prepareBackup(server: ServerFixture, setup: Setup) {
  const { affected: { admin, backup: issuer }, control, firm, setActive } = await containmentFixture(server);
  const initial = await pendingAdministrator(setup);
  const offer = await server.issue(issuer, 'pending@example.test');
  const controlOffer = await server.issue(control.admin, 'pending@example.test');
  const { home, verifier } = server.logins;
  assert.equal(await allowedEntries(home, admin), 1, 'restore / A entry must be allowed at backup');
  assert.equal(await allowedEntries(home, control.admin), 1, 'restore / B entry must be allowed at backup');
  assert.equal(await usableOffers(verifier, issuer, offer), 1, 'restore / A offer must be usable at backup');
  assert.equal(await usableOffers(verifier, control.admin, controlOffer), 1, 'restore / B offer must be usable at backup');
  const issue = await server.db.query(`SELECT receipt_id FROM protected_audit.staff_issuance
    WHERE organization_id=$1 AND actor_id=$2 AND invitation_id=$3 AND outcome='created'`, [firm, issuer.member, offer]);
  assert.equal(issue.rowCount, 1, 'restore / original issue must be recorded');
  const suspensionHistory = async () => (await server.db.query(`SELECT e.receipt_id, e.occurred_at, n.observed_at, n.outcome
    FROM protected_audit.events e JOIN protected_audit.membership_effects x USING(receipt_id)
    JOIN protected_audit.membership_notices n USING(receipt_id)
    WHERE e.organization_id=$1 AND e.actor_id=$2 AND e.action='membership.suspend' AND e.outcome='changed'
      AND x.target_id=$3 AND x.sessions_revoked=1 AND $4=ANY(x.invitations_cancelled)
      AND x.notification_required AND n.outcome='accepted'`, [firm, admin.member, issuer.member, offer])).rows;
  const firmActive = async (db: Pool | Client) =>
    (await db.query('SELECT active FROM firm_access.organizations WHERE id=$1', [firm])).rows[0]?.active;
  const pendingOffers = async (db: Pool | Client, id: string) => (await db.query(
    'SELECT FROM firm_access.staff_invitations WHERE id=$1 AND retired_at IS NULL AND accepted_at IS NULL', [id])).rowCount;

  async function advanceSource() {
    // A real Administrator suspension cancels the issuer's offer and records
    // the synthetic notice. It does not authorize or attest to a firm freeze.
    const action = command(await server.find(admin, issuer), 'suspend', await server.sign(admin));
    assert.equal((await server.change(admin, action)).status, 200, 'restore / source suspension must commit');
    assert.equal(await pendingOffers(server.db, offer), 0, 'restore / source cancellation required');
    await setActive(false);
    assert.equal((await server.post('organization/entry', admin)).status, 403, 'restore / source A cutoff required');
  }

  return {
    admin, issuer, control, offer, controlOffer, initial, issueReceipt: issue.rows[0].receipt_id,
    suspensionHistory, firmActive, pendingOffers, advanceSource,
  };
}

type Scenario = Awaited<ReturnType<typeof prepareBackup>>;

function restoredRows(copy: Client, initial: Scenario['initial']) {
  // Read only bounded states for these specific rows. A deleted or
  // unrelated record cannot stand in for retained revocation evidence.
  const session = async (actor: Session) => (await copy.query(`SELECT CASE
    WHEN revoked_at IS NOT NULL THEN 'revoked'
    WHEN started_at<=now() AND least(idle_until,hard_until)>now() THEN 'live' END AS state
    FROM firm_access.sessions WHERE organization_id=$1 AND membership_id=$2 AND token_hash=$3`,
  [actor.firm, actor.member, actor.digest])).rows[0]?.state;
  const operatorSession = async () => (await copy.query(`SELECT CASE
    WHEN revoked_at IS NOT NULL THEN 'revoked'
    WHEN mfa_at<=now() AND expires_at>now() THEN 'live' END AS state
    FROM firm_access.operator_sessions WHERE digest=$1`, [initial.operator])).rows[0]?.state;
  const staffOffer = async (issuer: Session, id: string) => (await copy.query(`SELECT CASE
    WHEN retired_at IS NOT NULL THEN 'retired'
    WHEN issued_at<=now() AND expires_at>now() THEN 'pending' END AS state
    FROM firm_access.staff_invitations WHERE organization_id=$1 AND issuer_id=$2 AND id=$3 AND accepted_at IS NULL`,
  [issuer.firm, issuer.member, id])).rows[0]?.state;
  const initialOffer = async () => (await copy.query(`SELECT CASE
    WHEN cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN issued_at<=now() AND expires_at>now() THEN 'pending' END AS state
    FROM firm_access.invitations WHERE organization_id=$1 AND approval_id=$2 AND id=$3 AND consumed_at IS NULL`,
  [initial.firm, initial.approval, initial.invitation])).rows[0]?.state;
  return { session, operatorSession, staffOffer, initialOffer };
}

async function checkNoRemainingAccess(t: TestContext, copy: Client) {
  await t.test('stale restore / no active firms without complete history', async () =>
    assert.equal((await copy.query('SELECT FROM firm_access.organizations WHERE active')).rowCount, 0));
  await t.test('stale restore / no customer sessions retained as valid', async () =>
    assert.equal((await copy.query('SELECT FROM firm_access.sessions WHERE revoked_at IS NULL')).rowCount, 0));
  await t.test('stale restore / no operator sessions retained as valid', async () =>
    assert.equal((await copy.query('SELECT FROM firm_access.operator_sessions WHERE revoked_at IS NULL')).rowCount, 0));
  await t.test('stale restore / no pending staff offers', async () =>
    assert.equal((await copy.query('SELECT FROM firm_access.staff_invitations WHERE retired_at IS NULL')).rowCount, 0));
  await t.test('stale restore / no pending initial offers', async () =>
    assert.equal((await copy.query('SELECT FROM firm_access.invitations WHERE cancelled_at IS NULL AND consumed_at IS NULL')).rowCount, 0));
}

async function inspectCopy(t: TestContext, state: Scenario, restored: RestoredCopy) {
  const { owner: copy, home, verifier, hold } = restored;
  const { admin, issuer, control, offer, controlOffer, initial } = state;
  const { issueReceipt, suspensionHistory, firmActive } = state;
  const { session, operatorSession, staffOffer, initialOffer } = restoredRows(copy, initial);
  const source = await suspensionHistory();
  assert.equal(source.length, 1, 'restore / surviving cutoff, cancellation and notice receipt required');
  assert.equal(await firmActive(copy), true, 'restore / witness predates A standing change');
  assert.equal(await session(admin), 'live', 'restore / live A session required');
  assert.equal(await session(control.admin), 'live', 'restore / live B session required');
  assert.equal(await operatorSession(), 'live', 'restore / live operator session required');
  assert.equal(await staffOffer(issuer, offer), 'pending', 'restore / pending A offer required');
  assert.equal(await staffOffer(control.admin, controlOffer), 'pending', 'restore / pending B offer required');
  assert.equal(await initialOffer(), 'pending', 'restore / pending initial offer required');
  const missing = await copy.query('SELECT FROM protected_audit.events WHERE receipt_id=$1', [source[0].receipt_id]);
  assert.equal(missing.rowCount, 0, 'restore / witness lacks the surviving protected decision');

  // The source survived separately. Its membership receipt cannot replace
  // an emergency case or establish complete independent history for B.
  await hold();
  await t.test('stale restore / A remains closed', async () => assert.equal(await firmActive(copy), false));
  await t.test('stale restore / original A session denied', async () =>
    assert.equal(await allowedEntries(home, admin), 0));
  await t.test('stale restore / B session held on incomplete history', async () =>
    assert.equal(await allowedEntries(home, control.admin), 0));
  await t.test('stale restore / original A invitation denied', async () =>
    assert.equal(await usableOffers(verifier, issuer, offer), 0));
  await t.test('stale restore / original B invitation denied', async () =>
    assert.equal(await usableOffers(verifier, control.admin, controlOffer), 0));
  await t.test('stale restore / original A session retained as revoked', async () =>
    assert.equal(await session(admin), 'revoked'));
  await t.test('stale restore / original B session retained as revoked', async () =>
    assert.equal(await session(control.admin), 'revoked'));
  await t.test('stale restore / operator session retained as revoked', async () => assert.equal(await operatorSession(), 'revoked'));
  await t.test('stale restore / A cancellation respected', async () => assert.equal(await staffOffer(issuer, offer), 'retired'));
  await t.test('stale restore / unconfirmed B offer retired', async () =>
    assert.equal(await staffOffer(control.admin, controlOffer), 'retired'));
  await t.test('stale restore / initial offer retained as cancelled', async () => assert.equal(await initialOffer(), 'cancelled'));
  await checkNoRemainingAccess(t, copy);

  await t.test('stale restore / original protected issue retained', async () => assert.equal((await copy.query(
    'SELECT FROM protected_audit.staff_issuance WHERE receipt_id=$1 AND invitation_id=$2 AND outcome=\'created\'',
    [issueReceipt, offer])).rowCount, 1));
  await t.test('stale restore / no fabricated notice', async () => assert.equal((await copy.query(
    'SELECT FROM protected_audit.membership_notices WHERE receipt_id=$1', [source[0].receipt_id])).rowCount, 0));
  await t.test('stale restore / surviving cutoff and notice unchanged', async () =>
    assert.ok(isDeepStrictEqual(await suspensionHistory(), source)));
}

async function checkStaleRestore(t: TestContext, server: ServerFixture, setup: Setup, snapshot: Snapshot) {
  const state = await prepareBackup(server, setup);
  const { advanceSource, firmActive, pendingOffers, controlOffer, control } = state;
  const started = performance.now();
  await snapshot(server, advanceSource, restored => inspectCopy(t, state, restored));
  t.diagnostic('Stale restore hold and cleanup completed in ' + (performance.now() - started).toFixed(1) + ' ms');
  await t.test('surviving source / A still inactive', async () => assert.equal(await firmActive(server.db), false));
  await t.test('surviving source / B offer untouched', async () => assert.equal(await pendingOffers(server.db, controlOffer), 1));
  const reply = await server.post('initial/sign-in', undefined, { token: await server.sign(control.admin) });
  const renewed = await server.enter(control.admin, control.admin.firm, reply);
  await t.test('surviving source / B fresh sign-in stays scoped', () => assert.ok(renewed.member === control.admin.member));
}

export { checkStaleRestore };
