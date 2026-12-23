import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settings, syntheticSink } from '../../../../apps/operator/server/service.ts';


function fixture() {
  const operator = { subject: 'accounts.google.com:123456789012345', email: 'synthetic@stara.co',
    actor: '11111111-1111-4111-8111-111111111111', user: 'principle_staging_operator_primary', password: 'a'.repeat(32) };
  const profile = { environment: 'staging', origin: 'https://admin.staging.principle.tax', project: 'principle-staging-202611',
    instance: 'principle-staging-202611:us-central1:principle-staging-prisma', database: 'principle_staging',
    delivery: 'synthetic-sink', audience: '/projects/819610010044/global/backendServices/12345',
    observerPassword: 'b'.repeat(32), operators: [operator] };
  const read = (change: object) => settings('staging', JSON.stringify({ ...profile, ...change }));
  return { read, profile, operator };
}

test('staging binds the exact origin', () => {
  const { read, profile } = fixture();
  assert.equal(read({}).origin, profile.origin);
});

test('staging accepts the replacement instance', () => {
  const { read, profile } = fixture();
  assert.equal(read({}).instance, profile.instance);
});

for (const key of Object.keys(fixture().profile)) {
  test('requires ' + key, () => assert.throws(() => fixture().read({ [key]: undefined })));
}

const { operator } = fixture();
for (const [reason, change] of Object.entries({
  'live delivery': { delivery: 'live' },
  'production origin': { origin: 'https://admin.principle.tax' },
  'previous staging instance': { instance: 'principle-staging-202611:us-central1:principle-staging-app' },
  'production database': { database: 'principle_production' },
  'foreign audience': { audience: '/projects/1/global/backendServices/123' },
  'duplicate principal': { operators: [operator, operator] },
  'unapproved role': { operators: [{ ...operator, user: 'postgres' }] },
})) {
  test('rejects ' + reason, () => assert.throws(() => fixture().read(change)));
}

test('rejects production profile', () => assert.throws(() => settings('production', JSON.stringify(fixture().profile))));

async function deliver(address: string) {
  let calls = 0;
  const sink = syntheticSink({ async receive() { calls++; return true; }, async observe() { throw new Error('unexpected observation'); } });
  const offer = { address, attempt: 'attempt', firm: 'firm', invitation: 'offer', expiresAt: new Date() };
  const signal = AbortSignal.timeout(1000);
  const result = await sink(offer, signal);
  return { verdict: result?.verdict, calls };
}

for (const [label, address, verdict, count] of [
  ['outside sink', 'person@other.test', 'failed', 0],
  ['synthetic sink', 'person@example.test', 'accepted', 1],
] as const) {
  test(label + ' returns ' + verdict, async () => assert.equal((await deliver(address)).verdict, verdict));
  test(label + ' makes ' + count + ' sink calls', async () => assert.equal((await deliver(address)).calls, count));
}
