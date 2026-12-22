import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';
import { migrate } from '../../../deploy/database/src/migration-runner.ts';
import type { Logins, Roles, Setup } from '../fixtures/access/firm-features.ts';
import { issuerName, now } from '../fixtures/access/lifecycle.ts';
import { beginRestoration, hold, seal, withRestoration, type Restoration } from '../fixtures/access/restoration.ts';

async function upgrade(t: TestContext, db: Pool, runner: Pool) {
  const ledger = async () => (await db.query('SELECT count(*)::int AS entries FROM public.migration_history')).rows[0].entries;
  assert.equal(await ledger(), 11, 'restoration / upgrade starts with 011');
  await db.query('ALTER DEFAULT PRIVILEGES FOR ROLE principle_access_owner GRANT EXECUTE ON FUNCTIONS TO initial_operator');
  try {
    await assert.rejects(migrate(runner, 'restoration'), /Unexpected migration state/,
      'restoration / unexpected grants must abort the upgrade');
  } finally {
    await db.query('ALTER DEFAULT PRIVILEGES FOR ROLE principle_access_owner REVOKE EXECUTE ON FUNCTIONS FROM initial_operator');
  }
  assert.equal(await ledger(), 11, 'restoration / failed migration preserves the ledger');
  await migrate(runner, 'restoration');
  await migrate(runner, 'restoration');
  await migrate(runner, 'features');
  assert.equal(await ledger(), 12, 'restoration / older requests retain the installed barrier');
  for (const [reason, change, reset] of [
    ['relaxed verifier arguments',
      'ALTER FUNCTION firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea) CALLED ON NULL INPUT',
      'ALTER FUNCTION firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea) STRICT'],
    ['disabled barrier', 'ALTER TABLE firm_access.organizations DISABLE TRIGGER await_restoration_commit',
      'ALTER TABLE firm_access.organizations ENABLE TRIGGER await_restoration_commit'],
    ['operator cutoff write', 'GRANT UPDATE(authentication_after) ON firm_access.organizations TO initial_operator',
      'REVOKE UPDATE(authentication_after) ON firm_access.organizations FROM initial_operator'],
    ['operator completion', 'GRANT EXECUTE ON FUNCTION firm_access.seal_restoration(uuid,xid8) TO initial_operator',
      'REVOKE EXECUTE ON FUNCTION firm_access.seal_restoration(uuid,xid8) FROM initial_operator'],
  ]) {
    await db.query(change);
    try {
      await t.test('restoration / release refuses ' + reason, () => assert.rejects(migrate(runner), /Unexpected migration state/));
    } finally {
      await db.query(reset);
    }
  }
  await migrate(runner);
}

async function permissions(t: TestContext, db: Pool, runner: Pool, logins: Logins, setup: Setup) {
  // Resolve the OID as the fixture owner. Some logins cannot even name
  // this schema, and PostgreSQL can fold a strict call on NULL to NULL.
  const { rows: [routine] } = await db.query("SELECT 'firm_access.seal_restoration(uuid,xid8)'::regprocedure::oid AS id");
  for (const [label, login] of Object.entries({ ...logins, operator: setup.operator, observer: setup.observer })) {
    await t.test('restoration / ' + label + ' has no completion authority', async () =>
      assert.equal((await login.query("SELECT has_function_privilege($1::oid,'EXECUTE') AS allowed",
        [routine.id])).rows[0]?.allowed, false));
    await t.test('restoration / ' + label + ' cannot change the cutoff', () =>
      assert.rejects(login.query('UPDATE firm_access.organizations SET authentication_after=NULL WHERE false'), { code: '42501' }));
  }
  const timed = 'firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea)';
  assert.equal((await logins.verifier.query("SELECT has_function_privilege($1,'EXECUTE') AS allowed",
    [timed])).rows[0].allowed, false, 'restoration / no implicit verifier grant');
  // Only the disposable fixture supplies this additional verifier permission.
  await db.query('GRANT EXECUTE ON FUNCTION ' + timed + ' TO lifecycle_verifier');
  await migrate(runner);
}

function entryPaths({ server, north, member, staff, initial }: Restoration) {
  const signIn = (token: string) => server.post('initial/sign-in', undefined, { token });
  return [
    { label: 'administrator', person: north, firm: north.firm, original: north, send: signIn },
    { label: 'member', person: member, firm: member.firm, original: member, send: signIn },
    { label: 'staff invitation', person: staff.person, firm: staff.firm,
      send: (token: string) => server.post('staff/activation', undefined, {
        token, firm: staff.firm, invitation: staff.invitation, displayName: staff.displayName,
      }) },
    { label: 'initial invitation', person: initial.person, firm: initial.firm,
      send: (token: string) => server.post('initial/activation', undefined, {
        token, firm: initial.firm, invitation: initial.invitation,
      }) },
  ];
}

async function denied(t: TestContext, label: string, response: Response) {
  await t.test(label + ' / neutral refusal', () => assert.equal(response.status, 403));
  await t.test(label + ' / no session cookie', () => assert.equal(response.headers.has('set-cookie'), false));
  await t.test(label + ' / no details', async () => assert.equal((await response.text()).length, 0));
}

async function changeStanding(t: TestContext, { server, north, south }: Restoration, previous: string) {
  const { db } = server;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const transition = await beginRestoration(client, north.firm);
    assert.equal(await seal(client, north.firm, transition), false, 'restoration / same transaction must remain blocked');
    // A token authenticated during this wait predates the committed change.
    await delay(1100);
    const duringCommit = await server.sign(north);
    await client.query('COMMIT');
    const attempt = (token: string) => server.post('initial/sign-in', undefined, { token });
    await denied(t, 'pending cutoff', await attempt(await server.sign(north)));
    await t.test('restoration / earlier transition for same firm cannot clear a later hold', async () =>
      assert.equal(await seal(db, north.firm, previous), false));
    await t.test('restoration / different firm cannot complete the barrier', async () =>
      assert.equal(await seal(db, south.firm, transition), false));
    assert.equal(await seal(db, north.firm, transition), true, 'restoration / commit required before cutoff');
    await t.test('restoration / duplicate completion has no effect', async () =>
      assert.equal(await seal(db, north.firm, transition), false));
    await denied(t, 'authentication during uncommitted restoration', await attempt(duringCommit));
    const { rows: [boundary] } = await db.query(`SELECT floor(extract(epoch FROM authentication_after))::integer AS second
      FROM firm_access.organizations WHERE id=$1`, [north.firm]);
    assert.ok(Number.isInteger(boundary?.second), 'restoration / finite database cutoff required');
    await denied(t, 'authentication in the cutoff second', await attempt(await server.sign(north, boundary.second)));
  } finally {
    client.release(true);
  }
}

async function previousVerifier(t: TestContext, { server, initial }: Restoration) {
  const { firm, invitation, approval, person } = initial;
  const result = await server.logins.verifier.query(
    'SELECT firm_access.activate($1,$2,$3,$4,$5,$6,$7,$8,$9) IS NULL AS denied',
    [firm, invitation, approval, issuerName, person.tenant, person.subject, person.email, now() + 300, randomBytes(32)]);
  await t.test('restoration / legacy call without auth_time cannot activate', () => assert.equal(result.rows[0].denied, true));
}

async function rejectedProofs(t: TestContext, scenario: Restoration, duringHold: number) {
  const { server, north, initial } = scenario;
  const { db, sign } = server;
  const sessions = () => db.query('SELECT FROM firm_access.sessions WHERE organization_id IN ($1,$2) AND revoked_at IS NULL',
    [north.firm, initial.firm]);
  await previousVerifier(t, scenario);
  const legacy = await server.logins.verifier.query(
    'SELECT firm_access.sign_in($1,$2,$3,$4,$5,$6,$7) IS NULL AS denied',
    [issuerName, north.tenant, north.subject, north.email, duringHold, now() + 300, randomBytes(32)]);
  await t.test('restoration / administrator-only return also rejects old MFA', () => assert.equal(legacy.rows[0].denied, true));
  for (const { label, person, send, original } of entryPaths(scenario)) {
    if (original) await denied(t, label + ' original cookie', await server.post('organization/entry', original));
    // A new iat/exp on an otherwise valid old authentication is not a new sign-in.
    await denied(t, label + ' refreshed proof from hold', await send(await sign(person, duringHold)));
    await denied(t, label + ' fresh password only', await send(await sign(person, now(), false)));
  }
  await t.test('restoration / denials create no live sessions', async () => assert.equal((await sessions()).rowCount, 0));
  await t.test('restoration / denials create no return receipts', async () =>
    assert.equal((await db.query("SELECT FROM protected_audit.events WHERE organization_id=$1 AND action='session.start'",
      [north.firm])).rowCount, 0));
  await t.test('restoration / initial invitation remains pending', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.invitations WHERE id=$1 AND consumed_at IS NULL',
      [initial.invitation])).rowCount, 1));
  await t.test('restoration / staff invitation remains pending', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.staff_invitations WHERE id=$1 AND retired_at IS NULL',
      [scenario.staff.invitation])).rowCount, 1));
}

async function freshEntries(t: TestContext, scenario: Restoration) {
  const { server, north, south } = scenario;
  for (const { label, firm, person, original, send } of entryPaths(scenario)) {
    const session = await server.enter(person, firm, await send(await server.sign(person)));
    await t.test(label + ' / fresh MFA enters exact firm', () => assert.ok(session.firm === firm));
    if (original) {
      await t.test(label + ' / original membership retained', () => assert.ok(session.member === original.member));
      await denied(t, label + ' cookie after fresh sign-in', await server.post('organization/entry', original));
    }
  }
  await t.test('restoration / two verified return receipts', async () =>
    assert.equal((await server.db.query("SELECT FROM protected_audit.events WHERE organization_id=$1 AND action='session.start'",
      [north.firm])).rowCount, 2));
  await t.test('restoration / other firm still admits its original session', async () =>
    assert.equal((await server.post('organization/entry', south)).status, 200));
}

// One ordered history keeps the original cookies, unconsumed offers and
// provider identities across upgrade, two holds and the final fresh returns.
async function checkFirmRestoration(t: TestContext, db: Pool, roles: Roles, logins: Logins, setup: Setup) {
  await withRestoration(db, roles, logins, setup, async scenario => {
    const { server, north, south, initial } = scenario;
    await upgrade(t, db, roles.runner);
    await permissions(t, db, roles.runner, logins, setup);
    assert.equal((await server.post('organization/entry', north)).status, 200, 'restoration / upgrade preserves active session');
    await hold(db, north.firm);
    const previous = await beginRestoration(db, north.firm);
    await hold(db, north.firm);
    await hold(db, initial.firm);
    await delay(1100);
    const duringHold = now();
    await denied(t, 'restoration / active hold', await server.post('initial/sign-in', undefined, { token: await server.sign(north) }));
    await t.test('restoration / separate firm stays open', async () =>
      assert.equal((await server.post('organization/entry', south)).status, 200));
    const current = await beginRestoration(db, initial.firm);
    await t.test('restoration / wrong transition cannot clear pending cutoff', async () =>
      assert.equal(await seal(db, initial.firm, previous), false));
    assert.equal(await seal(db, initial.firm, current), true, 'restoration / pending initial firm cutoff required');
    await changeStanding(t, scenario, previous);
    // Provider authentication times have whole-second resolution.
    await delay(1100);
    await rejectedProofs(t, scenario, duringHold);
    await freshEntries(t, scenario);
  });
}

export { checkFirmRestoration };
