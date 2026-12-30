import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerProfile, instance, origin, project, roles } from '../../../../apps/api/src/customer-config.ts';
import { workloadToken } from '../../../../apps/api/src/customer.ts';
import { managedAccounts } from '../../../../apps/api/src/managed-identity.ts';

function profile() {
  return {
    origin, project, instance, delivery: 'synthetic-sink',
    firms: [{ id: randomUUID(), tenant: 'first' }, { id: randomUUID(), tenant: 'second' }],
    passwords: Object.fromEntries(roles.map(role => [role, randomUUID()])),
    browserKey: 'AIza' + 'a'.repeat(35),
  };
}

test('customer profile / distinct staging firms', () => {
  assert.equal(customerProfile(JSON.stringify(profile()), instance).firms.length, 2);
});

const invalid: [string, (config: ReturnType<typeof profile>) => void][] = [
  ['wrong origin', config => { config.origin = 'https://other.example.test'; }],
  ['wrong project', config => { config.project = 'another-project'; }],
  ['real mail', config => { config.delivery = 'email'; }],
  ['empty browser key', config => { config.browserKey = ''; }],
  ['no scope', config => { config.firms = []; }],
  ['unbounded scope', config => { Object.assign(config.firms[0], { id: 'all' }); }],
  ['duplicate tenant', config => { config.firms[0].tenant = 'second'; }],
  ['duplicate firm', config => { config.firms[0].id = config.firms[1].id; }],
  ['missing role', config => { delete config.passwords.home; }],
  ['shared login secret', config => { config.passwords.home = config.passwords.manager; }],
  ['unrecognized switch', config => { Object.assign(config, { managed: false }); }],
];
for (const [scenario, change] of invalid) {
  test('customer profile / refuse ' + scenario, () => {
    const config = profile();
    change(config);
    assert.throws(() => customerProfile(JSON.stringify(config), instance), /Invalid customer configuration/);
  });
}

test('customer profile / require pinned private instance', () =>
  assert.throws(() => customerProfile(JSON.stringify(profile()), undefined), /Invalid customer configuration/));

test('customer identity / outside tenant never requests workload credentials', async () => {
  const account = managedAccounts(project, async () => assert.fail('unexpected metadata request'), ['first']);
  assert.equal(await account({ project, subject: 'subject', tenant: 'other' }, new AbortController().signal), null);
});

test('customer identity / authenticated metadata response', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      'workload / fixed credential endpoint');
    assert.equal(options.redirect, 'error', 'workload / do not follow redirects');
    return Response.json({ token_type: 'Bearer', access_token: 'fixture' }, { headers: { 'Metadata-Flavor': 'Google' } });
  });
  assert.equal(await workloadToken(new AbortController().signal), 'fixture');
});

test('customer identity / reject missing metadata provenance', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ token_type: 'Bearer', access_token: 'fixture' }));
  await assert.rejects(workloadToken(new AbortController().signal), /Identity unavailable/);
});
