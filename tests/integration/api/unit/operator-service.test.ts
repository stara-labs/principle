import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settings, syntheticSink } from '../../../../apps/operator/server/service.ts';
import type pg from 'pg';

test('operator service binds staging scope, named accounts and synthetic delivery', async () => {
  const operator = { subject: 'accounts.google.com:123456789012345', email: 'synthetic@stara.co',
    actor: '11111111-1111-4111-8111-111111111111', user: 'principle_staging_operator_primary', password: 'a'.repeat(32) };
  const profile = { environment: 'staging', origin: 'https://admin.staging.principle.tax', project: 'principle-staging-202611',
    instance: 'principle-staging-202611:us-central1:principle-staging-app', database: 'principle_staging',
    delivery: 'synthetic-sink', audience: '/projects/819610010044/global/backendServices/12345',
    observerPassword: 'b'.repeat(32), operators: [operator] };
  const read = (change: object) => settings('staging', JSON.stringify({ ...profile, ...change }));
  assert.equal(read({}).origin, profile.origin);
  for (const key of Object.keys(profile)) assert.throws(() => read({ [key]: undefined }));
  for (const change of [{ delivery: 'live' }, { origin: 'https://admin.principle.tax' }, { database: 'principle_production' },
    { audience: '/projects/1/global/backendServices/123' }, { operators: [operator, operator] },
    { operators: [{ ...operator, user: 'postgres' }] }]) assert.throws(() => read(change));
  assert.throws(() => settings('production', JSON.stringify(profile)));
  let calls = 0;
  const sink = syntheticSink({ async query() { calls++; return { rows: [{ accepted: true }] }; } } as unknown as pg.Pool);
  const offer = { address: 'person@other.test', attempt: 'attempt', firm: 'firm', invitation: 'offer', expiresAt: new Date() };
  const signal = AbortSignal.timeout(1000);
  assert.equal((await sink(offer, signal))?.verdict, 'failed');
  assert.equal(calls, 0);
  assert.equal((await sink({ ...offer, address: 'person@example.test' }, signal))?.verdict, 'accepted');
  assert.equal(calls, 1);
});
