import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { runJob } from '../../../scripts/database/staging/job.ts';

const directory = process.env.TEST_BASELINE_DIR || '/evidence';
const [original, copy, receipt, sourceLogins, restoreLogins] = await Promise.all(
  ['source', 'restore', 'receipt', 'source.pass', 'restore.pass'].map(file => readFile(join(directory, file), 'utf8')),
);
const source = JSON.parse(original);
const restore = JSON.parse(copy);

function environment(mode) {
  const job = 'principle-staging-baseline-' + mode;
  return {
    CLOUD_RUN_JOB: job,
    CLOUD_RUN_EXECUTION: job + '-abcde',
    CLOUD_RUN_TASK_COUNT: '1',
    CLOUD_RUN_TASK_INDEX: '0',
    CLOUD_RUN_TASK_ATTEMPT: '0',
  };
}

// Replace only the connector transport. pg still authenticates all three
// identities and performs the real snapshot reads against PostgreSQL 17.
function loopbackStream(instance, target, ports) {
  return class extends Socket {
    connect(port, host) {
      if (host !== instance || port !== target.port) throw new Error('Unexpected disposable target');
      ports.push(port);
      return super.connect(port, '127.0.0.1');
    }
  };
}

function cluster(mode) {
  if (mode === 'capture' || mode === 'source-ids') {
    return { target: source, instance: 'principle-staging-app', passwords: sourceLogins, discoveryId: 'c' };
  }
  return { target: restore, instance: 'principle-staging-restore-fixture', passwords: restoreLogins, discoveryId: 'd' };
}

function inputs(mode, expected) {
  const { target, instance, passwords, discoveryId } = cluster(mode);
  const logins = passwords.replace(/^127\.0\.0\.1:/gm, instance + ':');
  const expiresAt = Date.now() + 60_000;
  if (mode === 'source-ids' || mode === 'restore-ids') {
    // The independent CLI metadata is the expectation, never an input to discovery.
    const reference = discoveryId.repeat(32);
    const request = { reference, port: target.port, owner: target.owner };
    const ownerLine = logins.split('\n').find(line => line.includes(':' + target.owner + ':'));
    if (!ownerLine) throw new Error('Missing disposable owner login');
    return {
      instance, logins: ownerLine + '\n', target: { ...target, reference },
      approval: { instance, expiresAt, target: request },
    };
  }
  const approval = { target, instance, expiresAt };
  if (mode === 'compare') Object.assign(approval, { source, receipt: expected });
  return { instance, logins, target, approval };
}

async function exercise(mode, { expected = receipt, failWrite = false } = {}) {
  const { instance, logins, target, approval } = inputs(mode, expected);
  const env = environment(mode);
  const ports = [];
  const writes = [];
  const events = [];
  const Stream = loopbackStream(instance, target, ports);
  const outcome = await runJob(env, {
    async verifyRuntime(actual) {
      if (actual !== mode) throw new Error('Unexpected identity');
      events.push('verified');
    },
    async readSecret(kind) {
      if (!events.includes('verified')) throw new Error('Missing workload verification');
      if (kind === 'approval') return JSON.stringify(approval);
      if (kind === 'logins') return logins;
      throw new Error('Unexpected secret');
    },
    async privateAccess(requested) {
      if (requested !== instance) throw new Error('Unexpected connection');
      events.push('opened');
      return { stream: () => new Stream(), close: () => events.push('closed') };
    },
    async storeEvidence(action, reference, body) {
      events.push('write');
      writes.push({ action, reference, payload: JSON.parse(body) });
      if (failWrite) throw new Error('private-fixture-value');
    },
  });
  return { outcome, writes, events, ports, instance, target, execution: env.CLOUD_RUN_EXECUTION };
}

for (const mode of ['capture', 'compare']) {
  test(mode + ' on the disposable PostgreSQL pair', async t => {
    const { outcome, writes, events, ports, instance, target, execution } = await exercise(mode);
    await t.test('reports success for independent review', () => assert.ok(isDeepStrictEqual(outcome, {
      ok: true, message: 'Staging 002 check recorded. Independent review required.',
    })));
    await t.test('all three logins use only the approved cluster', () =>
      assert.deepEqual(ports, [target.port, target.port, target.port]));
    await t.test('verifies identity and closes the connector before recording', () =>
      assert.deepEqual(events, ['verified', 'opened', 'closed', 'write']));

    assert.equal(writes.length, 1, 'expected one protected receipt before checking its contents');
    const { action, reference, payload } = writes[0];
    await t.test('stores the receipt under the approved action and target', () =>
      assert.ok(isDeepStrictEqual([action, reference], [mode, target.reference])));
    await t.test('matches the CLI fingerprint byte for byte', () => assert.ok(payload.receipt === receipt));
    await t.test('binds the receipt to the original source', () =>
      assert.ok(payload.sourceReference === source.reference));
    await t.test('includes only the approved evidence fields', () => assert.ok(isDeepStrictEqual(payload, {
      sourceReference: source.reference, execution, mode, instance, target, receipt,
    })));
  });

  test(mode + ' with a lost evidence acknowledgement', async t => {
    const { outcome, writes } = await exercise(mode, { failWrite: true });
    await t.test('holds without disclosing the storage error', () => assert.ok(isDeepStrictEqual(outcome, {
      ok: false, message: 'Staging 002 job held at protected receipt.',
    })));
    await t.test('does not retry the write', () => assert.equal(writes.length, 1));
  });
}

test('compare with a different valid fingerprint', async t => {
  const expected = receipt.replace(/[0-9a-f](?=\n$)/, digit => digit === '0' ? '1' : '0');
  const { outcome, writes, events } = await exercise('compare', { expected });
  await t.test('holds with a bounded comparison diagnostic', () => assert.ok(isDeepStrictEqual(outcome, {
    ok: false, message: 'Staging 002 job held at source and restore comparison.',
  })));
  await t.test('closes the connector without retrying', () =>
    assert.deepEqual(events, ['verified', 'opened', 'closed']));
  await t.test('never records a match', () => assert.equal(writes.length, 0));
});

for (const mode of ['source-ids', 'restore-ids']) {
  test(mode + ' discovers identifiers with only the owner login', async t => {
    const { outcome, writes, ports, instance, target, execution } = await exercise(mode);
    await t.test('completes discovery', () => assert.equal(outcome.ok, true));
    await t.test('opens a single owner connection on the intended cluster', () =>
      assert.deepEqual(ports, [target.port]));

    assert.equal(writes.length, 1, 'expected one discovery record before checking its contents');
    const { action, reference, payload } = writes[0];
    await t.test('stores the record separately from the baseline check', () =>
      assert.ok(isDeepStrictEqual([action, reference], [mode, target.reference])));
    await t.test('observed database and role identifiers match independent SQL', () =>
      assert.ok(isDeepStrictEqual(payload.target, target)));
    await t.test('does not produce a baseline receipt', () => assert.ok(!Object.hasOwn(payload, 'receipt')));
    await t.test('contains only the allowed discovery fields', () =>
      assert.ok(isDeepStrictEqual(payload, { mode, execution, instance, target })));
  });
}
