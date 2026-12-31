import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const project = 'principle-staging-202611';
const parent = 'projects/' + project;
const projectNumber = '819610010044';
const role = parent + '/roles/PrincipleStagingOperatorAccountSetup';
const permission = 'identitytoolkit.tenants.update';
const principal = 'serviceAccount:stage-admin-accounts@' + project + '.iam.gserviceaccount.com';
const setup = { role, members: [principal] };
const accounts = { role: parent + '/roles/PrincipleStagingOperatorAccounts', members: [principal] };
const issuer = {
  role: parent + '/roles/PrincipleStagingOperatorLookup',
  members: ['serviceAccount:stage-admin-identity@' + project + '.iam.gserviceaccount.com'],
};
const tenantApi = 'https://identitytoolkit.googleapis.com/v2/';
const metric = 'staging_operator_tenant_admin';

function requireMatch(ok, step) {
  if (!ok) throw new Error(step);
}

function validateTarget(config) {
  const id = config.tenant.split('/').at(-1);
  requireMatch(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(id) && config.tenant === parent + '/tenants/' + id, 'tenant');
  requireMatch(config.role === role && config.principal === principal, 'binding');
  return id;
}

function google(token) {
  return async (url, body) => {
    const result = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'X-Goog-User-Project': project, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    requireMatch(result.ok, 'provider');
    return result.json();
  };
}

const accessRoles = [
  { name: role, permissions: [permission] },
  { name: issuer.role, permissions: ['firebaseauth.users.get'] },
  {
    name: accounts.role,
    permissions: ['firebaseauth.users.create', 'firebaseauth.users.get', 'firebaseauth.users.sendEmail', 'firebaseauth.users.update'],
  },
];

async function checkRole(expected, request) {
  const actual = await request('https://iam.googleapis.com/v1/' + expected.name);
  requireMatch(actual.name === expected.name && actual.stage === 'GA' && !actual.deleted, 'role identity');
  requireMatch(isDeepStrictEqual(actual.includedPermissions.toSorted(), expected.permissions), 'role contents');
}

async function checkScope(id, request) {
  const [policy, inventory] = await Promise.all([
    request('https://cloudresourcemanager.googleapis.com/v1/' + parent + ':getIamPolicy', { options: { requestedPolicyVersion: 3 } }),
    request(tenantApi + parent + '/tenants?pageSize=100&fields=nextPageToken,tenants(name)'),
  ]);
  const projectGrant = policy.bindings.some(binding => accessRoles.some(expected => expected.name === binding.role));
  requireMatch(!projectGrant, 'project binding');
  requireMatch(!inventory.nextPageToken && inventory.tenants.length === 1 &&
    inventory.tenants[0].name === 'projects/' + projectNumber + '/tenants/' + id, 'inventory');
}

async function checkMonitoring(config, request) {
  const monitorId = (kind, name) => new RegExp('^' + parent + '/' + kind + '/[1-9][0-9]*$').test(name);
  requireMatch(config.metric === metric && monitorId('alertPolicies', config.alert) &&
    monitorId('notificationChannels', config.channel), 'monitoring inputs');
  const monitoring = 'https://monitoring.googleapis.com/v3/';
  const [counter, alert, channel] = await Promise.all([
    request('https://logging.googleapis.com/v2/' + parent + '/metrics/' + metric),
    request(monitoring + config.alert),
    request(monitoring + config.channel + '?fields=enabled,verificationStatus,type'),
  ]);
  requireMatch(channel.type === 'email' && channel.enabled === true && channel.verificationStatus === 'VERIFIED', 'channel');
  requireMatch(!counter.disabled && counter.filter.trim() === config.log_filter.trim() &&
    counter.filter.includes('"' + config.tenant + '"') && counter.filter.includes('TenantManagementService.UpdateTenant"'), 'metric');
  checkAlert(config, alert);
}

function checkAlert(config, alert) {
  requireMatch(alert.name === config.alert && alert.enabled === true && alert.conditions.length === 1 &&
    isDeepStrictEqual(alert.notificationChannels, [config.channel]), 'alert');
  requireMatch(alert.severity === 'CRITICAL' && alert.alertStrategy?.autoClose === '1800s', 'alert strategy');
  const threshold = alert.conditions[0].conditionThreshold;
  requireMatch(threshold.filter === config.alert_filter && threshold.filter.includes('/user/' + metric + '"') &&
    threshold.comparison === 'COMPARISON_GT' && threshold.duration === '0s' && (threshold.thresholdValue ?? 0) === 0, 'alert threshold');
  checkFirstEvent(threshold);
}

function checkFirstEvent(threshold) {
  // One reduced series can never satisfy a trigger requiring two or more.
  requireMatch(isDeepStrictEqual(threshold.aggregations, [{
    alignmentPeriod: '60s', perSeriesAligner: 'ALIGN_SUM', crossSeriesReducer: 'REDUCE_SUM',
  }]), 'alert aggregation');
  requireMatch(threshold.trigger === undefined || isDeepStrictEqual(threshold.trigger, { count: 1 }), 'alert trigger');
}

function matches(policy, expected) {
  return policy.etag && !policy.auditConfigs && policy.bindings.length === expected.length &&
    expected.every(binding => policy.bindings.some(row => isDeepStrictEqual(row, binding)));
}

async function reconcile(config, operation, approval, request) {
  requireMatch(['grant', 'revoke'].includes(operation), 'operation');
  const id = validateTarget(config);
  const grant = operation === 'grant';
  // Revocation must remain possible when the alert or custom role has drifted.
  if (grant) {
    await Promise.all([
      ...accessRoles.map(expected => checkRole(expected, request)),
      checkScope(id, request),
      checkMonitoring(config, request),
    ]);
  }
  const resource = tenantApi + config.tenant;
  const read = () => request(resource + ':getIamPolicy', { options: { requestedPolicyVersion: 3 } });
  const policy = await read();
  const base = [issuer, accounts];
  const enabled = [...base, setup];
  const desired = grant ? enabled : base;
  if (matches(policy, desired)) return { operation, outcome: 'already matched' };
  requireMatch(matches(policy, grant ? base : enabled), 'unexpected tenant bindings');
  const change = { policy: { version: policy.version ?? 1, bindings: desired, etag: policy.etag }, updateMask: 'bindings,etag' };
  const digest = createHash('sha256').update(JSON.stringify({ config, operation, change })).digest('hex');
  if (!approval) return { operation, outcome: 'plan only', digest };
  requireMatch(approval === digest, 'stale plan');
  // Never retry a write on a lost reply. Re-plan using a fresh policy and etag.
  await request(resource + ':setIamPolicy', change);
  requireMatch(matches(await read(), desired), 'readback');
  return { operation, outcome: 'binding verified', digest };
}

function command(program, args) {
  return execFileSync(program, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000 }).trim();
}

async function main([operation, approval, ...extra]) {
  requireMatch(extra.length === 0, 'usage');
  const config = JSON.parse(command('tofu', ['-chdir=infra/staging-admin', 'output', '-json', 'account_setup']));
  const token = command('gcloud', ['auth', 'print-access-token', '--project=' + project]);
  const result = await reconcile(config, operation, approval, google(token));
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Operator authority unconfirmed. Review the staging role, monitoring and tenant policy before re-planning.');
    process.exitCode = 1;
  });
}

export { reconcile };
