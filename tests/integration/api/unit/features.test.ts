import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { entryCapabilities, resolveFeatures, type FeatureSettings } from '../../../../apps/api/src/features.ts';
import { onboarding } from '../../../../apps/api/src/onboarding.ts';
import { createApiServer, loopback } from '../../../../apps/api/src/server.ts';
import { reserveLoopback } from '../../fixtures/loopback.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const north = '11111111-1111-4111-8111-111111111111';
const south = '22222222-2222-4222-8222-222222222222';
const admin = { firm: north, role: 'administrator' };

for (const [reason, settings] of [
  ['ambiguous managed setting', { organization: true, managed: 'true' }],
  ['managed features without organization entry', { managed: true }],
  ['unknown option', { staffInvitation: 'all' }],
  ['string flag', { organization: 'true' }],
  ['invitation rollout without organization entry', { staffInvitations: 'all' }],
  ['ambiguous rollout', { organization: true, staffInvitations: true }],
  ['empty allowlist', { organization: true, staffInvitations: [] }],
  ['invalid firm in list', { organization: true, staffInvitations: [north, 'other'] }],
  ['member rollout without organization entry', { memberEntry: 'all' }],
  ['unscoped member flag', { organization: true, memberEntry: true }],
  ['invalid member firm', { organization: true, memberEntry: ['other'] }],
  ['empty member list', { organization: true, memberEntry: [] }],
  ['management without organization entry', { membershipManagement: 'all' }],
  ['unscoped management flag', { organization: true, membershipManagement: true }],
  ['invalid management firm', { organization: true, membershipManagement: ['other'] }],
  ['empty management list', { organization: true, membershipManagement: [] }],
  ['null settings', null],
] as const) {
  test('startup rejects ' + reason, () => {
    // Exercise values outside the TypeScript contract at the configuration boundary.
    assert.throws(() => resolveFeatures(settings as FeatureSettings), /Invalid|require/);
  });
}

for (const [name, rollout, actor, expected] of [
  ['off by default', undefined, admin, false],
  ['explicitly disabled', false, admin, false],
  ['administrator in all-firm rollout', 'all', admin, true],
  ['member has no administrator action', 'all', { ...admin, role: 'member' }, false],
  ['unknown role has no administrator action', 'all', { ...admin, role: 'other' }, false],
  ['administrator in pilot firm', [north], admin, true],
  ['administrator in unrelated firm', [south], admin, false],
] as const) {
  test('entry capabilities / ' + name, () => {
    const features = resolveFeatures({ organization: true, staffInvitations: rollout });
    assert.equal(entryCapabilities(features, actor).inviteMembers, expected);
  });
}

for (const [name, rollout, actor, expected] of [
  ['no profile by default', undefined, admin, false],
  ['explicitly off', false, admin, false],
  ['administrator included', [north], admin, true],
  ['administrator excluded', [south], admin, false],
  ['member included', [north], { ...admin, role: 'member' }, true],
  ['member excluded', [south], { ...admin, role: 'member' }, false],
  ['all firms', 'all', { ...admin, role: 'member' }, true],
  ['unknown role', 'all', { ...admin, role: 'other' }, false],
] as const) {
  test('profile capabilities / ' + name, () => {
    const features = resolveFeatures({ organization: true, memberEntry: rollout });
    assert.equal(entryCapabilities(features, actor).viewOwnProfile, expected);
  });
}

for (const [label, membershipManagement, actor, expected] of [
  ['absent', undefined, admin, false],
  ['off', false, admin, false],
  ['all firms', 'all', admin, true],
  ['included administrator', [north], admin, true],
  ['excluded administrator', [south], admin, false],
  ['ordinary member', [north], { ...admin, role: 'member' }, false],
  ['unknown role', 'all', { ...admin, role: 'other' }, false],
] as const) {
  test('membership capability / ' + label, () => {
    const features = resolveFeatures({ organization: true, membershipManagement });
    assert.equal(entryCapabilities(features, actor).manageMembers, expected);
  });
}

const enabled = { staffInvitations: true, memberEntry: true, membershipManagement: true };
for (const [reason, actor, scope, settings] of [
  ['missing decision', admin, 'all', undefined],
  ['withdrawn invitation', admin, 'all', { ...enabled, staffInvitations: false }],
  ['outside deployment scope', admin, [south], enabled],
  ['ordinary member', { firm: north, role: 'member' }, 'all', enabled],
] as const) {
  test('managed invitations deny ' + reason, () => {
    const features = resolveFeatures({ organization: true, managed: true, staffInvitations: scope });
    assert.equal(entryCapabilities(features, actor, settings).inviteMembers, false);
  });
}

test('changing the source list after startup cannot expand the rollout', () => {
  const firms = [south];
  const features = resolveFeatures({ organization: true, staffInvitations: firms });
  firms.push(north);
  assert.equal(entryCapabilities(features, admin).inviteMembers, false);
});

test('registration cannot replace another feature’s page', () => {
  assert.throws(() => createApiServer(undefined, undefined, [
    routes => routes.page('/organization'),
    routes => routes.page('/organization'),
  ]), /Duplicate feature route/);
});

test('registration cannot replace the readiness check', () => {
  assert.throws(() => createApiServer(undefined, undefined, [
    routes => routes.page('/health/ready'),
  ]), /Duplicate feature route/);
});

function candidate(t: TestContext) {
  return {
    origin: 'https://example.test', project: 'example-project', browserKey: 'synthetic',
    webRoot: 'unused', accessToken: async () => 'fixture', signal() {},
    verifier: returnedRows(t, []), home: returnedRows(t, []),
    features: { organization: true, staffInvitations: 'all' } as const,
  };
}

for (const key of ['project', 'browserKey', 'webRoot'] as const) {
  test('startup rejects blank ' + key, t => {
    assert.throws(() => onboarding({ ...candidate(t), [key]: ' ' }), /Onboarding configuration unavailable/);
  });
}

test('startup requires an invitation sender for an enabled rollout', t => {
  assert.throws(() => onboarding(candidate(t)), /Invitation delivery unavailable/);
});

test('startup rejects a shared invitation and organization login pool', t => {
  const setup = candidate(t);
  const staff = { issuer: setup.home, observer: returnedRows(t, []), send: async () => 'failed' as const };
  assert.throws(() => onboarding({ ...setup, staff }), /Separate database pools/);
});

const managementOnly = { organization: true, membershipManagement: [north] } as const;

test('management requires a notification adapter', t => {
  assert.throws(() => onboarding({ ...candidate(t), features: managementOnly }), /Membership notification unavailable/);
});

for (const shared of ['home', 'verifier', 'manager', 'issuer', 'observer'] as const) {
  test('management rejects reuse of ' + shared + ' pool for notifications', t => {
    const setup = candidate(t);
    const staff = { issuer: returnedRows(t, []), observer: returnedRows(t, []), send: async () => 'failed' as const };
    const pools = { ...setup, ...staff, manager: returnedRows(t, []) };
    const memberLifecycle = { manager: pools.manager, noticeObserver: pools[shared], notify: async () => 'unknown' as const };
    const features = { ...setup.features, ...managementOnly };
    assert.throws(() => onboarding({ ...setup, features, memberLifecycle, staff }), /Separate database pools/);
  });
}

async function host(t: TestContext, features?: FeatureSettings, staff?: Parameters<typeof onboarding>[0]['staff']) {
  const webRoot = await mkdtemp(join(tmpdir(), 'principle-features-'));
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  await writeFile(join(webRoot, 'index.html'), 'fixture');
  const { port } = await reserveLoopback();
  const origin = 'http://' + loopback + ':' + port;
  const server = onboarding({ ...candidate(t), webRoot, origin, features, staff });
  t.after(async () => {
    const closed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await closed;
  });
  server.listen(port, loopback);
  await once(server, 'listening');
  return origin;
}

for (const [method, path] of [
  ['GET', '/activate'], ['GET', '/firm'], ['GET', '/organization'],
  ['GET', '/join'], ['POST', '/api/staff/verification'], ['POST', '/api/staff/activation'],
  ['POST', '/api/organization/profile'], ['POST', '/api/admin/members'], ['POST', '/api/admin/members/change'],
  ['POST', '/api/initial/activation'], ['POST', '/api/organization/entry'],
  ['GET', '/api/admin/invitations'], ['POST', '/api/admin/invitations'],
] as const) {
  test('no rollout / absent ' + method + ' ' + path, async t => {
    const origin = await host(t);
    const response = await fetch(origin + path, { method, signal: t.signal });
    assert.equal(response.status, 404);
  });
}

for (const [method, path, status] of [
  ['GET', '/organization', 200], ['GET', '/activate', 200], ['GET', '/sign-in', 200],
  ['POST', '/api/organization/entry', 403], ['GET', '/admin/invitations', 404],
  ['GET', '/join', 404], ['POST', '/api/staff/verification', 404], ['POST', '/api/staff/activation', 404],
  ['POST', '/api/organization/profile', 404], ['POST', '/api/admin/members', 404], ['POST', '/api/admin/members/change', 404],
  ['GET', '/api/admin/invitations', 404], ['POST', '/api/admin/invitations', 404],
] as const) {
  test('organization only / ' + method + ' ' + path + ' returns ' + status, async t => {
    const origin = await host(t, { organization: true });
    const response = await fetch(origin + path, { method, signal: t.signal });
    assert.equal(response.status, status);
  });
}

for (const [label, firm] of [['included', south], ['excluded', north]]) {
  for (const [operation, status] of [
    ['issue', 409], ['resend', 409], ['correct', 409], ['cancel', 409], ['check', 503],
  ] as const) {
    test('unavailable issuer / ' + label + ' / ' + operation + ' returns ' + status, async t => {
      const issuer = returnedRows(t, []);
      t.mock.method(issuer, 'query', async () => { throw new Error('issuer unavailable'); });
      const origin = await host(t, { organization: true, staffInvitations: [south] },
        { issuer, observer: returnedRows(t, []), send: async () => 'failed' });
      const response = await fetch(origin + '/api/admin/invitations', {
        method: 'POST', signal: t.signal,
        headers: { origin, cookie: '__Host-principle=' + 'x'.repeat(43), 'content-type': 'application/json' },
        body: JSON.stringify({
          operation, firm, requestId: north,
          reference: operation === 'issue' ? undefined : south,
          email: operation === 'issue' || operation === 'correct' ? 'example@example.test' : undefined,
        }),
      });
      assert.equal(response.status, status);
    });
  }
}

for (const [method, path, status] of [
  ['GET', '/', 302], ['GET', '/firm', 302], ['GET', '/organization', 302],
  ['POST', '/', 404], ['HEAD', '/firm', 404], ['POST', '/sign-in', 404],
  ['GET', '/firm?role=administrator', 404], ['GET', '/client', 404], ['GET', '/index.html', 404],
  ['GET', '/preview/client', 404], ['GET', '/preview/cpa', 404], ['GET', '/api/records/sample-return', 404],
] as const) {
  test('signed out ' + method + ' ' + path, async t => {
    const origin = await host(t, { organization: true });
    const response = await fetch(origin + path, { method, signal: t.signal, redirect: 'manual' });
    assert.deepEqual([response.status, response.headers.get('location')], [status, status === 302 ? '/sign-in' : null]);
  });
}

for (const path of ['/', '/firm', '/organization']) {
  test('unverified cookie permits only the checking screen on ' + path, async t => {
    const origin = await host(t, { organization: true });
    const headers = { cookie: '__Host-principle=' + 'a'.repeat(43) };
    const response = await fetch(origin + path, { headers, redirect: 'manual' });
    assert.deepEqual([response.status, response.headers.get('cache-control'), await response.text()],
      [200, 'private, no-store', 'fixture']);
  });
}

test('direct sign-in resolves an existing credential before requesting a fresh proof', async t => {
  const origin = await host(t, { organization: true });
  const headers = { cookie: '__Host-principle=' + 'a'.repeat(43) };
  const response = await fetch(origin + '/sign-in', { headers, redirect: 'manual' });
  assert.deepEqual([response.status, response.headers.get('location')], [302, '/']);
});
