import assert from 'node:assert/strict';
import { test } from 'node:test';
import { managedAccounts } from '../../../../apps/api/src/managed-identity.ts';

const key = { project: 'example-project', tenant: 'north', subject: 'member' };
const user = { tenantId: key.tenant, localId: key.subject, email: 'admin@example.test',
  emailVerified: true, validSince: '1577836800', disabled: false };
const read = managedAccounts(key.project, async () => 'fixture');

for (const [reason, users] of Object.entries({
  absent: [], ambiguous: [user, user], disabled: [{ ...user, disabled: true }],
  malformed: [{ ...user, disabled: 'false' }], unknown: [{ ...user, disabled: null }], unverified: [{ ...user, emailVerified: false }],
  tenant: [{ ...user, tenantId: 'south' }], subject: [{ ...user, localId: 'other' }],
  cutoff: [{ ...user, validSince: '0' }],
})) {
  test('account lookup denies ' + reason, async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ users }));
    assert.equal(await read(key, t.signal), null);
  });
}

test('account lookup normalizes an omitted enabled-account flag', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ users: [{ ...user, disabled: undefined }] }));
  assert.equal((await read(key, t.signal))?.disabled, false);
});

test('another project never requests credentials', async t => {
  const credentials = t.mock.fn(async () => 'fixture');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ users: [] }));
  await managedAccounts(key.project, credentials)({ ...key, project: 'other-project' }, t.signal);
  assert.equal(credentials.mock.callCount(), 0);
});
