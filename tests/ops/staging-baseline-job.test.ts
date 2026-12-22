import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Connector } from '@google-cloud/cloud-sql-connector';
import { runJob } from '../../scripts/database/staging/job.ts';
import * as cloud from '../../scripts/database/staging/cloud.ts';

const project = 'principle-staging-202611';
const staging = 'principle-staging-app';
const restore = 'principle-staging-restore-fixture';
const reference = 'a'.repeat(32);
const scope = { reference, port: 5432, owner: 'fixture_owner' };
const source = { ...scope, databaseOid: 1, ownerOid: 2, migratorOid: 3, runtimeOid: 4 };
const copy = { ...source, port: 5544, reference: 'b'.repeat(32) };
const receipt = 'staging-002:' + '0'.repeat(64) + '\n';

function environment(mode: cloud.Mode) {
  const job = 'principle-staging-baseline-' + mode;
  return {
    CLOUD_RUN_JOB: job, CLOUD_RUN_EXECUTION: job + '-abcde',
    CLOUD_RUN_TASK_COUNT: '1', CLOUD_RUN_TASK_INDEX: '0', CLOUD_RUN_TASK_ATTEMPT: '0',
  };
}

function approval(mode: cloud.Mode) {
  const expiresAt = Date.now() + 60000;
  if (mode === 'compare') return { expiresAt, instance: restore, target: copy, source, receipt };
  if (mode === 'capture') return { expiresAt, instance: staging, target: source };
  const instance = mode === 'source-ids' ? staging : restore;
  return { expiresAt, instance, target: scope };
}

function loginLines(mode: cloud.Mode, instance = approval(mode).instance) {
  const { target } = approval(mode);
  const users = [target.owner];
  if (mode === 'capture' || mode === 'compare') users.push('principle_staging_migrator', 'principle_staging_runtime');
  return users.map(user => [instance, target.port, 'principle_staging', user, 'synthetic-' + user].join(':')).join('\n');
}

function boundary(mode: cloud.Mode, changes = {}, logins = loginLines(mode)) {
  const calls: string[] = [];
  const io: typeof cloud = {
    async verifyRuntime() { calls.push('identity'); },
    async readSecret(kind) {
      calls.push(kind);
      if (kind === 'logins') return logins;
      return JSON.stringify({ ...approval(mode), ...changes });
    },
    async privateAccess() {
      calls.push('connection');
      throw new Error('internal diagnostic must stay private');
    },
    async storeEvidence() { calls.push('write'); },
  };
  return { calls, io };
}

for (const [key, value] of Object.entries({
  CLOUD_RUN_JOB: 'different-job',
  CLOUD_RUN_EXECUTION: 'principle-staging-baseline-compare-abcde',
  CLOUD_RUN_TASK_COUNT: '2',
  CLOUD_RUN_TASK_INDEX: '1',
  CLOUD_RUN_TASK_ATTEMPT: '1',
  PGHOST: 'ambient',
  DATABASE_URL: 'ambient',
  GOOGLE_APPLICATION_CREDENTIALS: 'ambient',
  GCE_METADATA_HOST: 'ambient',
})) {
  test(key + ' override stops before workload identity and secrets', async () => {
    const { calls, io } = boundary('capture');
    await runJob({ ...environment('capture'), [key]: value }, io);
    assert.deepEqual(calls, []);
  });
}

test('failed identity cannot read either secret', async () => {
  const { io, calls } = boundary('capture');
  io.verifyRuntime = async () => { throw new Error('private'); };
  await runJob(environment('capture'), io);
  assert.deepEqual(calls, []);
});

for (const mode of ['source-ids', 'capture', 'restore-ids', 'compare'] as const) {
  test(mode + ' exposes only a fixed connection failure label', async () => {
    const result = await runJob(environment(mode), boundary(mode).io);
    assert.equal(result.message, 'Staging 002 job held at private connection.');
  });
}

// Match the passfile to the requested host so only the routing policy can reject it.
const wrongTargets: [cloud.Mode, string][] = [
  ['source-ids', restore], ['capture', restore],
  ['restore-ids', staging], ['compare', staging],
  ['restore-ids', 'other'], ['compare', 'other'],
];
for (const [mode, instance] of wrongTargets) {
  test(mode + ' refuses ' + instance + ' even with matching logins', async () => {
    const { calls, io } = boundary(mode, { instance }, loginLines(mode, instance));
    await runJob(environment(mode), io);
    assert.deepEqual(calls, ['identity', 'approval', 'logins']);
  });
}

const denied: [string, cloud.Mode, object, string?][] = [
  ['expired approval', 'capture', { expiresAt: 1 }],
  ['extra approval fields', 'capture', { unexpected: true }],
  ['missing owner password', 'capture', {}, ''],
  ['restore passwords on source', 'capture', {}, loginLines('compare')],
  ['catalog request supplied its own IDs', 'source-ids', { target: source }],
  ['catalog request received workload credentials', 'source-ids', {}, loginLines('capture')],
  ['reuse of source approval reference', 'compare', { target: { ...copy, reference } }],
  ['mismatched role identity', 'compare', { target: { ...copy, ownerOid: 5 } }],
  ['missing source evidence', 'compare', { receipt: undefined }],
  ['invalid receipt', 'compare', { receipt: 'invalid' }],
];
for (const [name, mode, changes, logins] of denied) {
  test(name + ' stops before any connection or write', async () => {
    const { calls, io } = boundary(mode, changes, logins);
    await runJob(environment(mode), io);
    assert.deepEqual(calls, ['identity', 'approval', 'logins']);
  });
}

test('approval expiration during connector setup closes it without opening a socket', async t => {
  const { calls, io } = boundary('capture');
  const expired = Date.now() + 120000;
  io.privateAccess = async () => {
    t.mock.method(Date, 'now', () => expired);
    return {
      stream() { calls.push('socket'); throw new Error('unexpected'); },
      close() { calls.push('closed'); },
    };
  };
  await runJob(environment('capture'), io);
  assert.deepEqual(calls.slice(3), ['closed']);
});

test('the connector requests only the private address of the pinned regional instance', async t => {
  const options: unknown[] = [];
  t.mock.method(Connector.prototype, 'getOptions', async (input: unknown) => {
    options.push(input);
    throw new Error('fixture connector unavailable');
  });
  await cloud.privateAccess(restore).catch(() => undefined);
  assert.deepEqual(options, [{ instanceConnectionName: project + ':us-central1:' + restore, ipType: 'PRIVATE' }]);
});

const meta = 'http://metadata.google.internal/computeMetadata/v1/';
const identity = {
  'project/project-id': project,
  'instance/service-accounts/default/email': 'stage-baseline-capture@' + project + '.iam.gserviceaccount.com',
  'instance/region': 'projects/12345/regions/us-central1',
};
function google(body: string) {
  return new Response(body, { headers: { 'Metadata-Flavor': 'Google' } });
}

function metadata(t: TestContext, changes: Record<string, string> = {}) {
  const values: Record<string, string> = { ...identity, ...changes };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (!url.startsWith(meta) || options.redirect !== 'error') throw new Error('unexpected destination');
    if (new Headers(options.headers).get('Metadata-Flavor') !== 'Google') throw new Error('missing header');
    return google(values[url.slice(meta.length)]);
  });
}

test('the exact staging workload can proceed from metadata verification', async t => {
  metadata(t);
  await assert.doesNotReject(cloud.verifyRuntime('capture'));
});

for (const key of Object.keys(identity)) {
  test('wrong ' + key + ' holds the staging job', async t => {
    metadata(t, { [key]: 'different' });
    await assert.rejects(cloud.verifyRuntime('capture'));
  });
}

test('a capture identity cannot compare', async t => {
  metadata(t);
  await assert.rejects(cloud.verifyRuntime('compare'));
});

test('a response without metadata provenance fails closed', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    new Response(identity[url.slice(meta.length) as keyof typeof identity]));
  await assert.rejects(cloud.verifyRuntime('capture'));
});

const bucket = project + '-baseline-evidence';
const name = 'capture/' + reference + '.json';
const stored = { name, bucket, generation: '123' };
function storage(t: TestContext, response: () => Response) {
  const attempts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL, options: RequestInit) => {
    if (url === meta + 'instance/service-accounts/default/token') return google('{"access_token":"fixture"}');
    attempts.push(String(url));
    if (options.method !== 'POST' || options.redirect !== 'error' || options.body !== 'fixture') {
      throw new Error('unexpected upload');
    }
    return response();
  });
  return attempts;
}

function upload(expiresAt = Date.now() + 60000) {
  return cloud.storeEvidence('capture', reference, 'fixture', expiresAt);
}

test('receipts require a single create-only upload at the exact protected path', async t => {
  const attempts = storage(t, () => Response.json(stored));
  await upload();
  const url = 'https://storage.googleapis.com/upload/storage/v1/b/' + bucket + '/o';
  assert.deepEqual(attempts, [url + '?uploadType=media&name=' + encodeURIComponent(name) +
    '&ifGenerationMatch=0&fields=bucket%2Cname%2Cgeneration']);
});

test('an expired approval cannot upload after token lookup', async t => {
  const attempts = storage(t, () => Response.json(stored));
  await upload(1).catch(() => undefined);
  assert.equal(attempts.length, 0);
});

test('a missing acknowledgement never causes another upload', async t => {
  const attempts = storage(t, () => { throw new Error('reply lost'); });
  await upload().catch(() => undefined);
  assert.equal(attempts.length, 1);
});

for (const [label, response] of Object.entries({
  'conflicting evidence': () => new Response(null, { status: 412 }),
  'wrong object': () => Response.json({ ...stored, name: 'wrong' }),
  'wrong bucket': () => Response.json({ ...stored, bucket: 'wrong' }),
  'missing generation': () => Response.json({ name, bucket }),
  'zero generation': () => Response.json({ ...stored, generation: '0' }),
})) {
  test(label + ' cannot confirm a successful receipt', async t => {
    storage(t, response);
    await assert.rejects(upload());
  });
}
