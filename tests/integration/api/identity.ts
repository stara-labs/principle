import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mock } from 'node:test';
import { SignJWT } from 'jose';
import pg from 'pg';
import { checkRequestGuard } from './request-guard.ts';
import { checkActivationHandoff } from './activation-handoff.ts';
import { checkActivation } from './activation.ts';
import { verifyFirstAdmin, type AccountReader } from '../../../apps/api/private/identity.ts';

type Invitation = { id: string; organization_id: string; work_email: string };

export async function checkIdentity(t: TestContext, db: pg.Pool, operator: pg.Pool, connection: string, a: Invitation) {
  const migration = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/identity.sql', import.meta.url), 'utf8');
  const url = new URL(connection);
  url.username = 'identity_reader';
  url.password = randomUUID();
  const reader = new pg.Pool({ connectionString: url.href });
  const project = 'example-project';
  const issuer = 'https://securetoken.google.com/' + project;
  const firebase = { tenant: 'tenant-a', sign_in_provider: 'password', sign_in_second_factor: 'totp' };
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: issuer, aud: project, sub: 'same-subject', email: a.work_email, email_verified: true,
    auth_time: now - 10, iat: now, exp: now + 600, firebase,
  };
  // Generate both in memory. Only the certificate reaches the transport mock.
  const pem = execFileSync('openssl', [
    'req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', '-', '-subj', '/CN=fixture',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const privateKey = createPrivateKey(pem);
  const cert = pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----'));
  const sign = (changes = {}, kid = 'fixture', key = privateKey) =>
    new SignJWT({ ...claims, ...changes }).setProtectedHeader({ alg: 'RS256', kid }).sign(key);
  const account = {
    project, tenant: firebase.tenant, subject: claims.sub, email: a.work_email,
    emailVerified: true, disabled: false, validAfterSeconds: now - 60,
  };
  const readAccount: AccountReader = async ({ tenant }) =>
    tenant === 'tenant-b' ? { ...account, tenant: 'tenant-b' } : account;
  const verify = (token: string, firm = a.organization_id, invite = a.id) =>
    verifyFirstAdmin(reader, firm, invite, token, readAccount);
  const valid = await sign();
  let sessions: Awaited<ReturnType<typeof checkActivation>>;
  const keys = mock.method(globalThis, 'fetch', async (endpoint: string) => {
    assert.equal(endpoint, 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
    return Response.json({ fixture: cert });
  });
  try {
    await db.query(`
      SET ROLE access_owner;
      ${migration}
      RESET ROLE;
      CREATE ROLE identity_reader LOGIN PASSWORD '${url.password}';
      GRANT USAGE ON SCHEMA firm_access TO identity_reader;
    `);
    const approval = randomUUID();
    await db.query(`INSERT INTO firm_access.approvals (id, partner_id, administrator_name, work_email)
      VALUES ($1, gen_random_uuid(), 'Other Firm', $2)`, [approval, a.work_email]);
    const { rows: [b] } = await operator.query('SELECT * FROM firm_access.provision($1)', [approval]);
    await t.test('identity / second firm', () => assert.equal(b.outcome, 'created'));
    const map = (firm: string, tenant: string) =>
      db.query('INSERT INTO firm_access.identity_tenants VALUES ($1, $2, $3)', [firm, project, tenant]);
    await map(a.organization_id, firebase.tenant);
    await assert.rejects(map(b.organization_id, firebase.tenant), { code: '23505' });
    assert.equal(await verify(valid), null); // No execute grant.
    await db.query('GRANT EXECUTE ON FUNCTION firm_access.initial_context(uuid,uuid) TO identity_reader');
    await assert.rejects(reader.query('SELECT * FROM firm_access.invitations'), { code: '42501' });
    await assert.rejects(reader.query('UPDATE firm_access.identity_tenants SET tenant = NULL'), { code: '42501' });
    assert.equal(await verify(valid, b.organization_id, b.invitation_id), null);
    await map(b.organization_id, 'tenant-b');

    const invitations = async () => (await db.query('SELECT * FROM firm_access.invitations ORDER BY id')).rows;
    const before = await invitations();
    const expected = { organizationId: a.organization_id, invitationId: a.id,
      issuer, tenant: firebase.tenant, subject: claims.sub };
    assert.deepEqual(await verify(valid), expected);
    const observe = (read: AccountReader) => verifyFirstAdmin(reader, a.organization_id, a.id, valid, read);
    for (const [index, changes] of [
      { disabled: true }, { validAfterSeconds: now - 5 },
      { validAfterSeconds: claims.auth_time }, { validAfterSeconds: NaN }, { validAfterSeconds: -1 },
      { tenant: 'tenant-b' }, { project: 'other-project' }, { subject: 'another-subject' },
      { email: 'changed@work.example' }, { emailVerified: false },
    ].entries()) {
      const actual = await observe(async () => ({ ...account, ...changes }));
      await t.test('deny account ' + Object.keys(changes)[0] + ' case ' + index, () => assert.equal(actual, null));
    }
    // @ts-expect-error The reader contract requires a boolean. Reject a malformed runtime reply too.
    assert.equal(await observe(async () => ({ ...account, disabled: undefined })), null);
    assert.equal(await observe(async () => null), null);
    assert.equal(await observe(async () => { throw new Error('unavailable'); }), null);
    let aborted = false;
    assert.equal(await observe((_key, signal) => new Promise(() => {
      signal.addEventListener('abort', () => { aborted = true; });
    })), null);
    assert.ok(aborted);
    let lookup: Parameters<AccountReader>[0] | undefined;
    assert.deepEqual(await observe(async key => {
      lookup = key;
      return account;
    }), expected);
    await t.test('identity / exact account lookup', () => assert.deepEqual(lookup, { project, tenant: firebase.tenant, subject: claims.sub }));
    assert.equal(await observe(async () => {
      await db.query('UPDATE firm_access.invitations SET cancelled_at = now() WHERE id = $1', [a.id]);
      return account;
    }), null);
    await db.query('UPDATE firm_access.invitations SET cancelled_at = NULL WHERE id = $1', [a.id]);
    assert.equal(await verify(valid, b.organization_id, b.invitation_id), null);
    assert.equal(await verify(valid, b.organization_id), null);
    assert.equal(await verify(valid, a.organization_id, randomUUID()), null);
    const other = await sign({ firebase: { ...firebase, tenant: 'tenant-b' } });
    assert.equal(await verify(other), null);
    assert.deepEqual(await verify(other, b.organization_id, b.invitation_id), {
      ...expected, organizationId: b.organization_id, invitationId: b.invitation_id, tenant: 'tenant-b',
    });
    for (const [index, changes] of [
      { email: a.work_email.toUpperCase() }, { email: 'wrong@work.example' }, { email: undefined },
      { email_verified: false }, { email_verified: 'true' }, { sub: '' }, { sub: 'x'.repeat(129) },
      { iss: 'https://example.invalid' }, { aud: 'other' }, { aud: [project] },
      { iat: now + 600 }, { exp: now }, { exp: undefined }, { auth_time: now + 600 },
      { auth_time: undefined }, { firebase: undefined }, { firebase: { ...firebase, tenant: undefined } },
      { firebase: { ...firebase, sign_in_provider: 'custom' } },
      { firebase: { ...firebase, sign_in_second_factor: undefined, second_factor_identifier: 'enrolled' } },
      { firebase: { ...firebase, sign_in_second_factor: 'phone' } },
    ].entries()) {
      const actual = await verify(await sign(changes));
      await t.test('deny claim ' + Object.keys(changes)[0] + ' case ' + index, () => assert.equal(actual, null));
    }
    assert.equal(await verify('invalid'), null);
    const wrongAlgorithm = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS512', kid: 'fixture' }).sign(privateKey);
    assert.equal(await verify(wrongAlgorithm), null);
    assert.equal(await verify(await sign({}, 'unknown')), null);
    const forged = generateKeyPairSync('rsa', { modulusLength: 2048 });
    assert.equal(await verify(await sign({}, 'fixture', forged.privateKey)), null);
    keys.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    assert.equal(await verify(valid), null);
    assert.deepEqual(await invitations(), before);
    await db.query('UPDATE firm_access.approvals SET retired = true WHERE id = $1', [approval]);
    assert.equal(await verify(other, b.organization_id, b.invitation_id), null);
    await db.query('UPDATE firm_access.invitations SET cancelled_at = now() WHERE id = $1', [a.id]);
    assert.equal(await verify(valid), null);
    await db.query(`UPDATE firm_access.invitations SET cancelled_at = NULL,
      issued_at = now() - interval '10 minutes', expires_at = now() - interval '5 minutes' WHERE id = $1`, [a.id]);
    assert.equal(await verify(valid), null);
    await db.query('UPDATE firm_access.approvals SET retired = false WHERE id = $1', [approval]);
    await db.query(`UPDATE firm_access.invitations SET issued_at = now(), expires_at = now() + interval '5 minutes'
      WHERE id = $1`, [a.id]);
    const forwarded = await sign({ email: 'different@work.example', sub: 'different-recipient' });
    sessions = await checkActivation(t, db, operator, reader, readAccount, now, a, b, valid, other, forwarded,
      await sign({ firebase: { ...firebase, sign_in_second_factor: undefined } }));
    const handoff = { ...firebase, tenant: 'tenant-c' };
    await checkActivationHandoff(t, db, operator, reader, { ...account, tenant: handoff.tenant },
      await sign({ firebase: handoff }),
      await sign({ firebase: { ...handoff, sign_in_second_factor: undefined } }));
  } finally {
    keys.mock.restore();
    await reader.end();
  }
  await checkRequestGuard(t, db, connection, ...sessions);
}
