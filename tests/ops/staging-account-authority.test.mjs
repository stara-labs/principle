import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { beforeEach, test } from 'node:test';
import { reconcile } from '../../scripts/ci/staging-account-authority.mjs';

const project = 'projects/principle-staging-202611';
const tenant = project + '/tenants/operator-fixture';
const endpoint = 'https://identitytoolkit.googleapis.com/v2/' + tenant;
const principal = 'serviceAccount:stage-admin-accounts@principle-staging-202611.iam.gserviceaccount.com';
const role = project + '/roles/PrincipleStagingOperatorAccountSetup';
const metric = 'staging_operator_tenant_admin';
const config = {
  tenant, principal, role, metric,
  alert: project + '/alertPolicies/123',
  channel: project + '/notificationChannels/456',
  log_filter: '"' + tenant + '" AND "TenantManagementService.UpdateTenant"',
  alert_filter: 'metric.type="logging.googleapis.com/user/' + metric + '"',
};
const original = [
  { role: project + '/roles/PrincipleStagingOperatorAccounts', members: [principal] },
  {
    role: project + '/roles/PrincipleStagingOperatorLookup',
    members: ['serviceAccount:stage-admin-identity@principle-staging-202611.iam.gserviceaccount.com'],
  },
];
const dedicated = { role, members: [principal] };

const channel = 'https://monitoring.googleapis.com/v3/' + config.channel + '?fields=enabled,verificationStatus,type';
const accountRole = 'https://iam.googleapis.com/v1/' + original[0].role;
const issuerRole = 'https://iam.googleapis.com/v1/' + original[1].role;

function provider() {
  const responses = {
    [channel]: { type: 'email', enabled: true, verificationStatus: 'VERIFIED' },
    [accountRole]: {
      name: original[0].role, stage: 'GA',
      includedPermissions: ['firebaseauth.users.get', 'firebaseauth.users.update', 'firebaseauth.users.create', 'firebaseauth.users.sendEmail'],
    },
    [issuerRole]: { name: original[1].role, stage: 'GA', includedPermissions: ['firebaseauth.users.get'] },
    ['https://iam.googleapis.com/v1/' + role]: {
      name: role, stage: 'GA', includedPermissions: ['identitytoolkit.tenants.update'],
    },
    ['https://cloudresourcemanager.googleapis.com/v1/' + project + ':getIamPolicy']: { bindings: [] },
    ['https://identitytoolkit.googleapis.com/v2/' + project + '/tenants?pageSize=100&fields=nextPageToken,tenants(name)']: {
      tenants: [{ name: 'projects/819610010044/tenants/operator-fixture' }],
    },
    ['https://logging.googleapis.com/v2/' + project + '/metrics/' + metric]: { filter: config.log_filter },
    ['https://monitoring.googleapis.com/v3/' + config.alert]: {
      name: config.alert, enabled: true, notificationChannels: [config.channel],
      severity: 'CRITICAL', alertStrategy: { autoClose: '1800s' },
      conditions: [{
        conditionThreshold: {
          filter: config.alert_filter, comparison: 'COMPARISON_GT', duration: '0s',
          aggregations: [{ alignmentPeriod: '60s', perSeriesAligner: 'ALIGN_SUM', crossSeriesReducer: 'REDUCE_SUM' }],
        },
      }],
    },
    [endpoint + ':getIamPolicy']: { etag: 'original', bindings: structuredClone(original) },
  };
  const writes = [];
  const request = async (url, body) => {
    if (url === endpoint + ':setIamPolicy') {
      writes.push({ url, body });
      responses[endpoint + ':getIamPolicy'] = { ...body.policy, etag: 'new' };
      return {};
    }
    if (!Object.hasOwn(responses, url)) throw new Error('Unexpected provider path');
    return structuredClone(responses[url]);
  };
  return { responses, writes, request };
}

let api;
let approval;
beforeEach(async () => {
  api = provider();
  approval = (await reconcile(config, 'grant', undefined, api.request)).digest;
});

test('planning leaves tenant IAM untouched', () => assert.equal(api.writes.length, 0));

test('approved write preserves both bindings and adds exactly the dedicated tenant member under etag', async () => {
  await reconcile(config, 'grant', approval, api.request);
  assert.deepEqual(api.writes, [{
    url: endpoint + ':setIamPolicy',
    body: {
      policy: { version: 1, bindings: [original[1], original[0], dedicated], etag: 'original' },
      updateMask: 'bindings,etag',
    },
  }]);
});

test('replaying a completed grant does not issue a second write', async () => {
  await reconcile(config, 'grant', approval, api.request);
  await reconcile(config, 'grant', approval, api.request);
  assert.equal(api.writes.length, 1);
});

test('revocation keeps the original roles even when monitoring has failed', async () => {
  await reconcile(config, 'grant', approval, api.request);
  delete api.responses['https://monitoring.googleapis.com/v3/' + config.alert];
  const plan = await reconcile(config, 'revoke', undefined, api.request);
  await reconcile(config, 'revoke', plan.digest, api.request);
  assert.deepEqual(api.writes[1].body.policy.bindings, [original[1], original[0]]);
});

const tenantRead = endpoint + ':getIamPolicy';
const tenantList = 'https://identitytoolkit.googleapis.com/v2/' + project + '/tenants?pageSize=100&fields=nextPageToken,tenants(name)';
const monitor = 'https://monitoring.googleapis.com/v3/' + config.alert;
function threshold(data) {
  return data[monitor].conditions[0].conditionThreshold;
}

test('an explicit single-series trigger still alerts on the first event', async () => {
  threshold(api.responses).trigger = { count: 1 };
  const result = await reconcile(config, 'grant', undefined, api.request);
  assert.equal(result.outcome, 'plan only');
});

for (const [scenario, change, error] of [
  ['different principal', target => { target.principal = 'serviceAccount:other@example.test'; }, /binding/],
  ['unexpected tenant', target => { target.tenant = project + '/tenants/unrelated'; }, /inventory/],
  ['additional role permission', (_, data) => { data['https://iam.googleapis.com/v1/' + role].includedPermissions.push('other'); }, /role/],
  ['project grant', (_, data) => { data['https://cloudresourcemanager.googleapis.com/v1/' + project + ':getIamPolicy'].bindings.push(dedicated); }, /project binding/],
  ['partial tenant inventory', (_, data) => { data[tenantList].nextPageToken = 'more'; }, /inventory/],
  ['second tenant', (_, data) => { data[tenantList].tenants.push({ name: 'other' }); }, /inventory/],
  ['disabled counter', (_, data) => { data['https://logging.googleapis.com/v2/' + project + '/metrics/' + metric].disabled = true; }, /metric/],
  ['issuer permission drift', (_, data) => { data[issuerRole].includedPermissions.push('firebaseauth.users.update'); }, /role contents/],
  ['unverified channel', (_, data) => { data[channel].verificationStatus = 'UNVERIFIED'; }, /channel/],
  ['weaker severity', (_, data) => { data[monitor].severity = 'WARNING'; }, /alert strategy/],
  ['unreachable trigger', (_, data) => { threshold(data).trigger = { count: 2 }; }, /alert trigger/],
  ['grouped counter', (_, data) => { threshold(data).aggregations[0].groupByFields = ['resource.type']; }, /alert aggregation/],
  ['longer aggregation', (_, data) => { threshold(data).aggregations[0].alignmentPeriod = '300s'; }, /alert aggregation/],
  ['delayed warning', (_, data) => { threshold(data).duration = '300s'; }, /alert threshold/],
  ['disabled alert', (_, data) => { data[monitor].enabled = false; }, /alert/],
  ['wrong destination', (_, data) => { data[monitor].notificationChannels = []; }, /alert/],
  ['missing policy etag', (_, data) => { delete data[tenantRead].etag; }, /unexpected tenant bindings/],
  ['additional grant', (_, data) => { data[tenantRead].bindings.push({ role: 'unknown' }); }, /unexpected tenant bindings/],
  ['concurrent IAM edit', (_, data) => { data[tenantRead].etag = 'different'; }, /stale plan/],
]) {
  test('refuses ' + scenario + ' before writing', async () => {
    const target = { ...config };
    change(target, api.responses);
    const readOnly = async (url, body) => {
      if (url.endsWith(':setIamPolicy')) throw new Error('Unexpected write');
      return api.request(url, body);
    };
    await assert.rejects(reconcile(target, 'grant', approval, readOnly), error);
  });
}

test('an acknowledgement without matching fresh policy is unconfirmed', async () => {
  const unchanged = (url, body) => url.endsWith(':setIamPolicy') ? {} : api.request(url, body);
  await assert.rejects(reconcile(config, 'grant', approval, unchanged), /readback/);
});

test('lost write acknowledgement', async t => {
  const ambiguous = async (url, body) => {
    const result = await api.request(url, body);
    if (url.endsWith(':setIamPolicy')) throw new Error('lost acknowledgement');
    return result;
  };
  const [result] = await Promise.allSettled([reconcile(config, 'grant', approval, ambiguous)]);
  const writeCount = api.writes.length;
  await t.test('the grant remains unconfirmed', () => assert.match(result.reason?.message, /lost acknowledgement/));
  await t.test('the command never retries the write', () => assert.equal(writeCount, 1));
});

// Intercept both process and HTTP boundaries before importing the real CLI.
function runCli(responses) {
  const stub = `
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const responses = ${JSON.stringify(responses)};
    child.execFileSync = (name, args) => {
      if (name === 'tofu' && args.join(' ') === '-chdir=infra/staging-admin output -json account_setup') return ${JSON.stringify(JSON.stringify(config))};
      if (name === 'gcloud' && args.join(' ') === 'auth print-access-token --project=principle-staging-202611') return 'private-fixture-token';
      throw new Error('Unexpected command');
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url, options) => {
      if (!responses[url] || options.headers.Authorization !== 'Bearer private-fixture-token') throw new Error('private-fixture-token');
      return Response.json(responses[url]);
    };
  `;
  return spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(stub), 'scripts/ci/staging-account-authority.mjs', 'grant',
  ], { encoding: 'utf8', env: {} });
}

test('CLI with no approval returns only the digest and plan status', () => {
  const result = runCli(api.responses);
  assert.deepEqual(JSON.parse(result.stdout), { operation: 'grant', outcome: 'plan only', digest: approval });
});

test('CLI fails closed without exposing provider error content or credentials', () => {
  const result = runCli({});
  assert.deepEqual([result.status, result.stdout, result.stderr], [1, '',
    'Operator authority unconfirmed. Review the staging role, monitoring and tenant policy before re-planning.\n']);
});
