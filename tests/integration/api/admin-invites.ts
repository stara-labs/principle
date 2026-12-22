import { resolveFeatures } from '../../../apps/api/src/features.ts';
import { invitationRoutes } from '../../../apps/api/src/invitations.ts';
import { reserveLoopback } from '../fixtures/loopback.ts';
import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import { snapshotFixture } from '../fixtures/access/stale-restore.ts';
import { checkFirmRestoration } from './firm-restoration.ts';
import { checkFirmFeatures } from './firm-features.ts';
import { checkLifecycle } from './membership-lifecycle.ts';
import { checkMemberData } from './member-data.ts';
import { checkMemberEntry } from './member-entry.ts';
import { checkPanel } from './operator-panel.ts';
import { checkInitialActivation } from './initial-activation.ts';
import { checkInitialInvitation, type Login } from './initial-invitation.ts';
import { acceptStaffHandoff } from '../fixtures/staff/handoff.ts';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createApiServer, loopback } from '../../../apps/api/src/server.ts';
import { sessionDigest } from '../../../apps/api/src/request-guard.ts';
import { migrate } from '../../../deploy/database/src/migration-runner.ts';

async function activate(db: pg.Pool) {
  const [firm, approval, partner, invite, tenant] = Array.from({ length: 5 }, () => randomUUID());
  const email = 'admin@example.test';
  const token = randomBytes(32).toString('base64url');
  await db.query("INSERT INTO firm_access.approvals(id,partner_id,administrator_name,work_email) VALUES ($1,$2,'Alex',$3)",
    [approval, partner, email]);
  await db.query('INSERT INTO firm_access.organizations(id,partner_id) VALUES ($1,$2)', [firm, partner]);
  await db.query("INSERT INTO firm_access.identity_tenants VALUES ($1,'example-project',$2)", [firm, tenant]);
  await db.query(`INSERT INTO firm_access.invitations
    (id,organization_id,approval_id,administrator_name,work_email,issued_at,expires_at)
    VALUES ($1,$2,$3,'Alex',$4,now(),now()+interval '10 minutes')`, [invite, firm, approval, email]);
  const result = await db.query(`SELECT firm_access.activate($1,$2,$3,'https://securetoken.google.com/example-project',
    $4,'alex',$5,$6,$7) AS id`, [firm, invite, approval, tenant, email, Math.floor(Date.now()/1000)+600, sessionDigest(token)]);
  assert.ok(result.rows[0].id);
  return { firm, token };
}

async function checkInvitationReadGrants(t: TestContext, db: pg.Pool, runner: pg.Pool) {
  // Simulate a pre-existing named grant that would otherwise survive the rename.
  const original = 'firm_access.pending_staff(bytea,text,text)';
  await db.query('GRANT EXECUTE ON FUNCTION ' + original + ' TO invite_migrator');
  try {
    await assert.rejects(migrate(runner, 'onboarding'), /Unexpected migration state/,
      'pre-existing read grant must roll back the upgrade');
  } finally {
    await db.query('REVOKE EXECUTE ON FUNCTION ' + original + ' FROM invite_migrator');
  }
  await migrate(runner, 'onboarding');
  const helper = 'firm_access.pending_staff_for_session(bytea,text,text)';
  const wrapper = 'firm_access.pending_staff(bytea,text,text,uuid[])';
  for (const [label, method, role] of [
    ['issuer on internal read', helper, 'principle_staff_issuer'],
    ['unexpected role on internal read', helper, 'invite_migrator'],
    ['unexpected role on scoped read', wrapper, 'invite_migrator'],
  ]) {
    await db.query('GRANT EXECUTE ON FUNCTION ' + method + ' TO ' + role);
    try {
      await t.test('invitation grants / reject ' + label, () =>
        assert.rejects(migrate(runner), /Unexpected migration state/));
    } finally {
      await db.query('REVOKE EXECUTE ON FUNCTION ' + method + ' FROM ' + role);
    }
  }
  await db.query('GRANT EXECUTE ON FUNCTION ' + wrapper + ' TO principle_staff_issuer WITH GRANT OPTION');
  try {
    await t.test('invitation grants / issuer cannot delegate the scoped read', () =>
      assert.rejects(migrate(runner), /Unexpected migration state/));
  } finally {
    await db.query('REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION ' + wrapper + ' FROM principle_staff_issuer');
  }
  await migrate(runner);
}

async function checkMigrationAndRoles(t: TestContext, db: pg.Pool, login: Login) {
  const runner = await login('invite_migrator');
  await db.query(`GRANT CREATE ON SCHEMA public TO invite_migrator;
    CREATE ROLE principle_access_owner NOLOGIN;
    CREATE ROLE principle_audit_owner NOLOGIN;
    GRANT CREATE ON DATABASE invite_test TO principle_access_owner, principle_audit_owner;
    GRANT principle_access_owner, principle_audit_owner TO invite_migrator WITH INHERIT FALSE, SET TRUE`);
  await migrate(runner);
  await assert.rejects(migrate(runner, true));
  assert.equal((await db.query("SELECT to_regnamespace('firm_access') AS ns")).rows[0].ns, null);

  const issuer = await login('principle_staff_issuer');
  const observer = await login('principle_staff_observer');
  const sender = await login('principle_staff_sender');
  await migrate(runner, true);

  // A rerun must catch drift in the ledger, schema and grants before onboarding.
  await db.query('ALTER TABLE protected_audit.staff_issuance RENAME TO held_receipts');
  await assert.rejects(migrate(runner));
  await db.query('ALTER TABLE protected_audit.held_receipts RENAME TO staff_issuance');
  await db.query('ALTER INDEX firm_access.pending_staff_address RENAME TO held_index');
  await assert.rejects(migrate(runner));
  await db.query('ALTER INDEX firm_access.held_index RENAME TO pending_staff_address');
  const { rows: [entry] } = await db.query("DELETE FROM public.migration_history WHERE name LIKE '003-%' RETURNING *");
  await assert.rejects(migrate(runner));
  await db.query('INSERT INTO public.migration_history OVERRIDING SYSTEM VALUE VALUES ($1,$2,$3)',
    [entry.id, entry.name, entry.run_on]);
  await db.query('GRANT SELECT ON firm_access.sessions TO principle_staff_issuer');
  await assert.rejects(migrate(runner, true));
  await db.query('REVOKE SELECT ON firm_access.sessions FROM principle_staff_issuer');
  await migrate(runner);

  for (const pool of [issuer, observer, sender]) {
    await assert.rejects(pool.query('SELECT * FROM firm_access.sessions'), { code: '42501' });
    await assert.rejects(pool.query('SELECT * FROM protected_audit.staff_issuance'), { code: '42501' });
  }
  await checkInvitationReadGrants(t, db, runner);
  return { runner, issuer, observer, sender };
}

function mailbox({ issuer, observer, sender }: Awaited<ReturnType<typeof checkMigrationAndRoles>>) {
  const mail: string[] = [];
  async function send(email: string, reference: string, action: string) {
    mail.push(email);
    if (email === 'failed@example.test') return 'failed' as const;
    if (email === 'unknown@example.test') return 'unknown' as const;
    const accepted = await acceptStaffHandoff(sender, email, reference, action);
    return email === 'lost@example.test' ? 'unknown' as const : accepted;
  }
  return { mail, deps: { origin: '', issuer, observer, send } };
}

type Administrator = Awaited<ReturnType<typeof activate>>;

type CheckStatus = (body: object, session: string) => Promise<Response>;

async function checkForeignStatusDenials(t: TestContext, db: pg.Pool, api: CheckStatus,
  firm: string, other: Administrator, reference: string) {
  // Compare only receipts created by these requests, including any misattributed denial.
  const before = await db.query("SELECT receipt_id FROM protected_audit.staff_issuance WHERE operation='check'");
  for (const [index, target] of [reference, randomUUID()].entries()) {
    const check = { operation: 'check', firm, reference: target, requestId: randomUUID() };
    const denied = await api(check, other.token);
    await t.test('admin-invites / conflict status ' + index, () => assert.equal(denied.status, 409));
    assert.deepEqual(await denied.json(), {});
  }
  const evidence = await db.query(`SELECT organization_id, actor_id IS NOT NULL AS attributed,
    invitation_id, target_id FROM protected_audit.staff_issuance WHERE operation='check' AND outcome='denied'
    AND receipt_id <> ALL($1::uuid[])`, [before.rows.map(row => row.receipt_id)]);
  await t.test('admin-invites / scoped denial evidence', () => assert.deepEqual(evidence.rows, Array(2).fill({
    organization_id: other.firm, attributed: true, invitation_id: null, target_id: null,
  })));
}

type InvitationHost = {
  origin: string;
  api: (body?: object, session?: string, source?: string) => Promise<Response>;
};

async function withInvitationServer(deps: ReturnType<typeof mailbox>['deps'], token: string,
  scope: 'all' | readonly string[], run: (host: InvitationHost) => Promise<void>) {
  const web = fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url));
  const { port } = await reserveLoopback();
  const origin = 'http://' + loopback + ':' + port;
  const { staffInvitations } = resolveFeatures({ organization: true, staffInvitations: scope });
  assert.ok(staffInvitations, 'standalone fixture / invitation rollout required');
  const standalone = invitationRoutes({ ...deps, origin }, staffInvitations, 'standalone');
  const server = createApiServer(undefined, web, [standalone]);
  try {
    server.listen(port, loopback);
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'admin-invites / loopback address');
    assert.equal(address.port, port, 'standalone fixture / reserved origin');
    const api = (body?: object, session = token, source = origin) => fetch(origin + '/api/admin/invitations', {
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
      headers: { cookie: '__Host-principle=' + session, origin: source, 'content-type': 'application/json' },
    });
    await run({ origin, api });
  } finally {
    const closed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await closed;
  }
}

async function expectWithdrawal(t: TestContext, label: string, response: Response, status: 403 | 409) {
  const name = 'withdrawn invitations / ' + label;
  await t.test(name + ' denied', () => assert.equal(response.status, status));
  // A denial must never print a leaked offer or page in the test log.
  const empty = await response.text() === '{}';
  await t.test(name + ' empty', () => assert.equal(empty, true));
}

async function checkWithdrawnAccess(t: TestContext, { origin, api }: InvitationHost, token: string,
  issue: { firm: string; email: string; requestId: string; operation: string }, reference: string) {
  await expectWithdrawal(t, 'list', await api(), 403);
  const page = await fetch(origin + '/admin/invitations', { headers: { cookie: '__Host-principle=' + token } });
  await expectWithdrawal(t, 'page', page, 403);
  await expectWithdrawal(t, 'issue replay', await api(issue), 409);
  const target = { firm: issue.firm, reference };
  for (const operation of ['check', 'resend', 'cancel']) {
    await expectWithdrawal(t, operation, await api({ ...target, operation, requestId: randomUUID() }), 409);
  }
  const correction = { ...target, operation: 'correct', requestId: randomUUID(), email: 'corrected@example.test' };
  await expectWithdrawal(t, 'correct', await api(correction), 409);
}

async function checkPreservedOffer(t: TestContext, response: Response, mail: string[],
  original: { reference: string; email: string; expiresAt: string }) {
  assert.equal(response.status, 200, 'withdrawn invitations / original host still authorized');
  const { offers } = await response.json();
  assert.equal(offers?.length, 1, 'withdrawn invitations / one pending offer');
  const [pending] = offers;
  await t.test('withdrawn invitations / reference unchanged', () =>
    assert.equal(pending.reference === original.reference, true));
  await t.test('withdrawn invitations / mailbox unchanged', () => assert.equal(pending.email === original.email, true));
  await t.test('withdrawn invitations / expiry unchanged', () => assert.equal(pending.expiresAt, original.expiresAt));
  await t.test('withdrawn invitations / delivery unchanged', () => assert.equal(pending.delivery, 'sent'));
  await t.test('withdrawn invitations / no extra send', () => assert.equal(mail.length, 1));
}

async function checkInviteApi(t: TestContext, db: pg.Pool, { firm, token }: Administrator,
  other: Administrator, { deps, mail }: ReturnType<typeof mailbox>) {
  await withInvitationServer(deps, token, 'all', async ({ origin, api }) => {
    const list = async () => (await api()).json();

    assert.deepEqual(await list(), { firm, offers: [] });
    const issue = { operation: 'issue', firm, requestId: randomUUID(), email: 'Case+Sales@example.test' };
    assert.equal((await api(issue, other.token)).status, 409, 'admin-invites / different firm');
    assert.equal((await api(issue, token, 'null')).status, 403, 'admin-invites / invalid origin');
    assert.equal((await api(issue, '')).status, 403, 'admin-invites / missing session');
    assert.equal((await api({ ...issue, role: 'administrator' })).status, 400, 'admin-invites / role selection');
    await t.test('admin-invites / no unauthorized mail', () => assert.equal(mail.length, 0));

    for (const reply of await Promise.all([api(issue), api(issue)])) {
      assert.equal(reply.status, 200, 'admin-invites / concurrent issue');
    }
    await t.test('admin-invites / exact mailbox', () => assert.equal(isDeepStrictEqual(mail, [issue.email]), true));
    const { offers } = await list();
    assert.equal(offers?.length, 1, 'admin-invites / one offer before status checks');
    const { reference, expiresAt } = offers[0];
    assert.deepEqual(await list(), { firm, offers: [{ reference, expiresAt, email: issue.email, delivery: 'sent' }] });
    assert.deepEqual(await (await api(undefined, other.token)).json(), { firm: other.firm, offers: [] });
    await checkForeignStatusDenials(t, db, api, firm, other, reference);

    // Keep the same session and pending offer. Only the second host's rollout changes.
    await withInvitationServer(deps, token, [other.firm], host =>
      checkWithdrawnAccess(t, host, token, issue, reference));
    await checkPreservedOffer(t, await api(), mail, offers[0]);

    const cancel = { operation: 'cancel', firm, reference, requestId: randomUUID() };
    assert.equal((await api(cancel)).status, 200, 'admin-invites / cancel');
    assert.equal((await api(cancel)).status, 200, 'admin-invites / replay cancellation');
    assert.deepEqual(await list(), { firm, offers: [] });
    if (process.env.INVITE_BROWSER) {
      const { exercisePage } = await import('./invitation-page.ts');
      await exercisePage(t, origin, token, other.token, mail);
    }
    await db.query('UPDATE firm_access.sessions SET revoked_at=now()');
    assert.equal((await api()).status, 403, 'admin-invites / revoked read');
    assert.equal((await api(issue)).status, 409, 'admin-invites / revoked write');
  });
}

// Only called after verifying the disposable Docker cluster's system identifier.
async function checkAdminInvites(t: TestContext, cluster: pg.Pool, connection: string, expectedSystemId: string) {
  await cluster.query('CREATE DATABASE invite_test');
  const url = new URL(connection);
  url.pathname = '/invite_test';
  const db = new pg.Pool({ connectionString: url.href });
  const pools = [db];
  async function login(name: string) {
    const password = randomUUID();
    await db.query("CREATE ROLE " + name + " LOGIN PASSWORD '" + password + "'");
    url.username = name;
    url.password = password;
    const pool = new pg.Pool({ connectionString: url.href });
    pools.push(pool);
    return pool;
  }
  try {
    const roles = await checkMigrationAndRoles(t, db, login);
    const onboarding = await checkInitialInvitation(t, db, login);
    const delivery = mailbox(roles);
    await checkInitialActivation(t, db, login, onboarding, { ...delivery.deps });
    const expected = process.env.INVITE_BROWSER ? ['team@example.test', 'team@example.test'] : [];
    assert.equal(isDeepStrictEqual(delivery.mail.splice(0), expected), true, 'landing / exact issue and resend deliveries');

    await checkMemberData(t, db, roles.runner, login, roles.issuer, roles.observer, onboarding);

    if (process.env.INVITE_BROWSER) {
      await t.test('managed staff invitation and entry', scenario =>
        checkMemberEntry(scenario, db, login, onboarding, roles));
    }
    const snapshot = snapshotFixture(cluster, pools, expectedSystemId);
    const logins = await checkLifecycle(t, db, roles.runner, login, roles.issuer, roles.observer, onboarding, snapshot);
    const home = await activate(db);
    const other = await activate(db);
    await checkPanel(t, db, onboarding);
    await checkInviteApi(t, db, home, other, delivery);
    await checkFirmFeatures(t, db, roles, logins, onboarding);
    await checkFirmRestoration(t, db, roles, logins, onboarding);
  } finally {
    await Promise.all(pools.map(pool => pool.end()));
  }
}

export { checkAdminInvites };
