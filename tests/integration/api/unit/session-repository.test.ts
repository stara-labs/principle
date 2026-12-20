import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import { continueSession, sessionTime, withFirmAccess } from '../../../../apps/api/src/request-guard.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const token = 'a'.repeat(43);
const firm = '11111111-1111-4111-8111-111111111111';
const member = '22222222-2222-4222-8222-222222222222';
const scope = { organization_id: firm, membership_id: member };
const time = { remaining_ms: 3000, deadline: 'idle' };

for (const [kind, measure] of [['read', sessionTime], ['continue', continueSession]] as const) {
  for (const [reason, rows] of [
    ['missing', []], ['ambiguous', [time, time]], ['expired', [{ ...time, remaining_ms: 0 }]],
    ['over one hour', [{ ...time, remaining_ms: 3_600_001 }]], ['non-integer', [{ ...time, remaining_ms: 1.5 }]],
    ['invalid deadline', [{ ...time, deadline: 'other' }]], ['string duration', [{ ...time, remaining_ms: '3000' }]],
  ] as const) {
    test('session ' + kind + ' withholds ' + reason + ' result', async t =>
      assert.equal(await measure(returnedRows(t, rows), token, member) === null, true));
  }
  test('session ' + kind + ' returns only the public timing contract', async t =>
    assert.equal(isDeepStrictEqual(await measure(returnedRows(t, [{ ...time, ...scope }]), token, member),
      { remainingMs: 3000, deadline: 'idle' }), true, 'expected only the public response fields'));
}

test('an uncertain continuation is attempted only once', async t => {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const query = t.mock.method(pool, 'query', async () => { throw new Error('unavailable'); });
  await continueSession(pool, token, member);
  assert.equal(query.mock.callCount(), 1);
});

function transaction(t: TestContext, rows: readonly unknown[], failure?: 'disconnect' | 'lost commit' | 'rollback') {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const commands: string[] = [];
  const release = t.mock.fn((discard: boolean) => commands.push(discard ? 'DISCARD' : 'RELEASE'));
  const client = Object.assign(new pg.Client(), { release });
  t.mock.method(pool, 'connect', async () => client);
  t.mock.method(client, 'query', async (sql: string) => {
    const verb = sql.split(' ')[0];
    commands.push(verb);
    if (verb === 'COMMIT') {
      if (failure === 'disconnect') client.emit('error', new Error('disconnected'));
      if (failure === 'lost commit') throw new Error('response lost');
      if (failure === 'rollback') return { command: 'ROLLBACK' };
    }
    return { command: verb, rows };
  });
  const read = t.mock.fn(async () => 'permitted');
  return { pool, client, commands, release, read };
}

for (const [reason, rows] of [
  ['absent scope', []], ['multiple scopes', [scope, scope]], ['invalid firm', [{ ...scope, organization_id: 1 }]],
  ['wrong firm', [{ ...scope, organization_id: member }]], ['invalid member', [{ ...scope, membership_id: 'bad' }]],
] as const) {
  test('request guard skips the protected read for ' + reason, async t => {
    const { pool, read } = transaction(t, rows);
    await withFirmAccess(pool, token, 'read-staff-directory', firm, read);
    assert.equal(read.mock.callCount(), 0);
  });
}

test('a profile must match the authorized membership', async t => {
  const { pool, read } = transaction(t, [scope]);
  assert.equal(await withFirmAccess(pool, token, 'read-own-profile', firm, read), null);
});

test('a denied scope rolls back before releasing the client', async t => {
  const { pool, commands, read } = transaction(t, []);
  await withFirmAccess(pool, token, 'read-staff-directory', firm, read);
  assert.deepEqual(commands, ['BEGIN', 'SELECT', 'ROLLBACK', 'RELEASE']);
});

test('the protected operation uses the client holding the guard locks', async t => {
  const { pool, client } = transaction(t, [scope]);
  const same = await withFirmAccess(pool, token, 'read-staff-directory', firm, async current => current === client);
  assert.equal(same, true);
});

for (const failure of ['lost commit', 'disconnect', 'rollback'] as const) {
  test('a ' + failure + ' at commit withholds the operation result', async t => {
    const { pool, read } = transaction(t, [scope], failure);
    assert.equal(await withFirmAccess(pool, token, 'read-staff-directory', firm, read), null);
  });
}

for (const failure of ['lost commit', 'disconnect'] as const) {
  test('a ' + failure + ' discards the checked-out client', async t => {
    const { pool, read, release } = transaction(t, [scope], failure);
    await withFirmAccess(pool, token, 'read-staff-directory', firm, read);
    assert.deepEqual(release.mock.calls.map(call => call.arguments[0]), [true]);
  });
}
