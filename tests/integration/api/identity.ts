import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { certificate } from '../fixtures/identity/certificate.ts';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mock } from 'node:test';
import { SignJWT } from 'jose';
import pg from 'pg';
import { checkRequestGuard } from './request-guard.ts';
import { checkActivationHandoff } from './activation-handoff.ts';
import { checkActivation } from './activation.ts';
import { verifyFirstAdmin, type AccountReader } from '../../../apps/api/src/identity.ts';

type Invitation = { id: string; organization_id: string; work_email: string };
type Target = { invitation_id: string; organization_id: string };

async function identityProfile(first: Invitation, reader: pg.Pool) {
  const project = 'example-project';
  const issuer = 'https://securetoken.google.com/' + project;
  const firebase = { tenant: 'tenant-a', sign_in_provider: 'password', sign_in_second_factor: 'totp' };
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: issuer, aud: project, sub: 'same-subject', email: first.work_email, email_verified: true,
    auth_time: now - 10, iat: now, exp: now + 600, firebase,
  };
  const { privateKey, cert } = certificate();
  const sign = (changes = {}, kid = 'fixture', key = privateKey) =>
    new SignJWT({ ...claims, ...changes }).setProtectedHeader({ alg: 'RS256', kid }).sign(key);
  const account = {
    project, tenant: firebase.tenant, subject: claims.sub, email: first.work_email,
    emailVerified: true, disabled: false, validAfterSeconds: now - 60,
  };
  const readAccount: AccountReader = async ({ tenant }) =>
    tenant === 'tenant-b' ? { ...account, tenant: 'tenant-b' } : account;
  const verify = (token: string, firm = first.organization_id, invite = first.id) =>
    verifyFirstAdmin(reader, firm, invite, token, readAccount);
  const valid = await sign();
  const keys = mock.method(globalThis, 'fetch', async (endpoint: string) => {
    assert.equal(endpoint, 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
    return Response.json({ fixture: cert });
  });
  return { first, reader, project, issuer, firebase, now, claims, account, privateKey, sign,
    readAccount, verify, valid, keys };
}

type IdentityProfile = Awaited<ReturnType<typeof identityProfile>>;

async function checkTenantIsolation(db: pg.Pool, operator: pg.Pool, profile: IdentityProfile) {
  const { first, project, firebase, valid, verify, reader } = profile;
  const approval = randomUUID();
  await db.query(`INSERT INTO firm_access.approvals (id, partner_id, administrator_name, work_email)
    VALUES ($1, gen_random_uuid(), 'Other Firm', $2)`, [approval, first.work_email]);
  const { rows: [target] } = await operator.query<Target & { outcome: string }>(
    'SELECT * FROM firm_access.provision($1)', [approval]);
  assert.equal(target?.outcome, 'created', 'identity / second firm');
  const map = (firm: string, tenant: string) =>
    db.query('INSERT INTO firm_access.identity_tenants VALUES ($1, $2, $3)', [firm, project, tenant]);
  await map(first.organization_id, firebase.tenant);
  await assert.rejects(map(target.organization_id, firebase.tenant), { code: '23505' });
  assert.equal(await verify(valid), null); // No execute grant.
  await db.query('GRANT EXECUTE ON FUNCTION firm_access.initial_context(uuid,uuid) TO identity_reader');
  await assert.rejects(reader.query('SELECT * FROM firm_access.invitations'), { code: '42501' });
  await assert.rejects(reader.query('UPDATE firm_access.identity_tenants SET tenant = NULL'), { code: '42501' });
  assert.equal(await verify(valid, target.organization_id, target.invitation_id), null);
  await map(target.organization_id, 'tenant-b');
  return { target, approval };
}

async function checkAccountStanding(t: TestContext, db: pg.Pool, profile: IdentityProfile) {
  const { first, reader, issuer, firebase, claims, valid, account, verify, now, project } = profile;
  const expected = { organizationId: first.organization_id, invitationId: first.id,
    issuer, tenant: firebase.tenant, subject: claims.sub };
  assert.deepEqual(await verify(valid), expected);
  const observe = (read: AccountReader) => verifyFirstAdmin(reader, first.organization_id, first.id, valid, read);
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
  try {
    assert.equal(await observe(async () => {
      await db.query('UPDATE firm_access.invitations SET cancelled_at = now() WHERE id = $1', [first.id]);
      return account;
    }), null);
  } finally {
    await db.query('UPDATE firm_access.invitations SET cancelled_at = NULL WHERE id = $1', [first.id]);
  }
  return expected;
}

async function checkProofScope(profile: IdentityProfile, target: Target,
  expected: Awaited<ReturnType<typeof checkAccountStanding>>) {
  const { first, valid, verify, sign, firebase } = profile;
  assert.equal(await verify(valid, target.organization_id, target.invitation_id), null);
  assert.equal(await verify(valid, target.organization_id), null);
  assert.equal(await verify(valid, first.organization_id, randomUUID()), null);
  const targetProof = await sign({ firebase: { ...firebase, tenant: 'tenant-b' } });
  assert.equal(await verify(targetProof), null);
  assert.deepEqual(await verify(targetProof, target.organization_id, target.invitation_id), {
    ...expected, organizationId: target.organization_id, invitationId: target.invitation_id, tenant: 'tenant-b',
  });
  return targetProof;
}

async function checkClaims(t: TestContext, profile: IdentityProfile) {
  const { first, now, project, firebase, claims, valid, verify, sign, privateKey, keys } = profile;
  for (const [index, changes] of [
    { email: first.work_email.toUpperCase() }, { email: 'wrong@work.example' }, { email: undefined },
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
}

async function checkWithdrawnApprovals(db: pg.Pool, profile: IdentityProfile,
  target: Target, targetProof: string, approval: string) {
  const { first, valid, verify } = profile;
  try {
    await db.query('UPDATE firm_access.approvals SET retired = true WHERE id = $1', [approval]);
    assert.equal(await verify(targetProof, target.organization_id, target.invitation_id), null);
    await db.query('UPDATE firm_access.invitations SET cancelled_at = now() WHERE id = $1', [first.id]);
    assert.equal(await verify(valid), null);
    await db.query(`UPDATE firm_access.invitations SET cancelled_at = NULL,
      issued_at = now() - interval '10 minutes', expires_at = now() - interval '5 minutes' WHERE id = $1`, [first.id]);
    assert.equal(await verify(valid), null);
  } finally {
    await db.query('UPDATE firm_access.approvals SET retired = false WHERE id = $1', [approval]);
    await db.query(`UPDATE firm_access.invitations SET issued_at = now(), expires_at = now() + interval '5 minutes'
      WHERE id = $1`, [first.id]);
  }
}

async function activateVerifiedAccounts(t: TestContext, db: pg.Pool, operator: pg.Pool, profile: IdentityProfile,
  target: Target, targetProof: string) {
  const { first, reader, account, firebase, now, sign, readAccount, valid } = profile;
  const handoff = { ...firebase, tenant: 'tenant-c' };
  const [forwarded, passwordOnly, handoffProof, passwordOnlyHandoff] = await Promise.all([
    sign({ email: 'different@work.example', sub: 'different-recipient' }),
    sign({ firebase: { ...firebase, sign_in_second_factor: undefined } }),
    sign({ firebase: handoff }),
    sign({ firebase: { ...handoff, sign_in_second_factor: undefined } }),
  ]);
  const sessions = await checkActivation(t, {
    db, operator, service: reader, readAccount, issuedAt: now, first, target,
    firstProof: valid, targetProof, forwarded, passwordOnly,
  });
  await checkActivationHandoff(t, db, operator, reader, { ...account, tenant: handoff.tenant },
    handoffProof, passwordOnlyHandoff);
  return sessions;
}

async function checkIdentity(t: TestContext, db: pg.Pool, operator: pg.Pool, connection: string, first: Invitation) {
  const migration = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/identity.sql', import.meta.url), 'utf8');
  const url = new URL(connection);
  url.username = 'identity_reader';
  url.password = randomUUID();
  const reader = new pg.Pool({ connectionString: url.href });
  let sessions: Awaited<ReturnType<typeof checkActivation>>;
  let profile: IdentityProfile | undefined;
  try {
    profile = await identityProfile(first, reader);
    await db.query(`
      SET ROLE access_owner;
      ${migration}
      RESET ROLE;
      CREATE ROLE identity_reader LOGIN PASSWORD '${url.password}';
      GRANT USAGE ON SCHEMA firm_access TO identity_reader;
    `);
    const { target, approval } = await checkTenantIsolation(db, operator, profile);
    // All proof checks are read-only. Only the subsequent activation consumes an offer.
    const invitations = async () => (await db.query('SELECT * FROM firm_access.invitations ORDER BY id')).rows;
    const before = await invitations();
    const expected = await checkAccountStanding(t, db, profile);
    const targetProof = await checkProofScope(profile, target, expected);
    await checkClaims(t, profile);
    assert.deepEqual(await invitations(), before);
    await checkWithdrawnApprovals(db, profile, target, targetProof, approval);
    sessions = await activateVerifiedAccounts(t, db, operator, profile, target, targetProof);
  } finally {
    profile?.keys.mock.restore();
    await reader.end();
  }
  await checkRequestGuard(t, db, connection, ...sessions);
}

export { checkIdentity };
