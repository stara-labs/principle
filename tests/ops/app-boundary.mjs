import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';

const image = process.argv[2];
assert.ok(image, 'Provide a locally built packaged app image');
const testPath = /(^|\/)(?:tests?|fixtures)(\/|$)|\.(?:test|spec)\.|stalled-connector\.mjs$/;
function clean(paths) {
  assert.ok(paths.length);
  assert.deepEqual(paths.filter(path => testPath.test(path)), []);
}

for (const workspace of ['apps/api', 'apps/web']) {
  const [pack] = JSON.parse(execFileSync('npm',
    ['pack', '--ignore-scripts', '--dry-run', '--json', '--workspace', workspace], { encoding: 'utf8' }));
  const files = pack.files.map(file => file.path);
  clean(files);
  assert.ok(!files.some(file => file.includes('scripts/operator') || file.endsWith('initial-invitation.ts') || file.endsWith('operator-panel.ts')));
  assert.ok(!files.includes('src/staging-smoke.mjs'));
  console.log(workspace, files.length, 'package entries checked');
}

const args = ['run', '--rm', '--pull', 'never', '--network', 'none', image, 'node'];
function imageFiles(tag) {
  const { paths, queryBuilder } = JSON.parse(execFileSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', tag, 'node', '-e', `
  const fs = require('node:fs');
  const contents = fs.readdirSync('/app', { recursive: true });
  const queryBuilder = contents.some(path => path.endsWith('node_modules/kysely/package.json'));
  const files = contents
    .filter(path => !path.split('/').includes('node_modules'));
  if (process.getuid() === 0) process.exit(1);
  for (const path of files.filter(path => path.endsWith('.sql'))) {
    if (!fs.readFileSync('/app/' + path).length) process.exit(1);
  }
  for (const path of files) {
    if (path.startsWith('apps/operator/')) process.exit(1);
    if (['.js','.html','.ts'].some(ext => path.endsWith(ext))) {
      const code = fs.readFileSync('/app/' + path, 'utf8');
      if (code.includes('/internal/api/onboarding') || code.includes('/internal/api/features')
          || code.includes('createOperatorServer')
          || code.includes('__Host-operator=') || code.includes('First administrator invitations')) process.exit(1);
    }
  }
  console.log(JSON.stringify({ paths: files, queryBuilder }));
`], { encoding: 'utf8' }));
  assert.equal(queryBuilder, tag === image, 'only the customer API image needs Kysely');
  clean(paths);
  assert.ok(!paths.some(path => path.includes('/private/') || path.includes('scripts/operator') || path.endsWith('/handoff.ts') || path.endsWith('/operator-panel.ts') || path.endsWith('/initial-invitation.ts')));
  for (const module of ['features', 'identity', 'organization', 'initial-activation', 'database/activation.repository',
    'database/organization.repository', 'managed-identity', 'onboarding', 'memberships', 'database/memberships.repository']) {
    assert.ok(!paths.some(path => path.endsWith('/' + module + '.ts')), module + ' excluded from shared images');
  }
  return paths;
}

const files = imageFiles(image);
assert.ok(files.includes('apps/api/src/database/records.repository.ts'), 'customer reads packaged');
const base = ['001-synthetic-records.sql', '002-readiness-bridge.sql'];
function migrations(paths) {
  return paths.filter(path => path.endsWith('.sql')).map(path => path.replace(/^deploy\/database\/migrations\//, '')).sort();
}
assert.deepEqual(migrations(files), base);
for (const module of ['invitations', 'request-guard', 'staff-issue', 'database/identifier',
  'database/session.repository', 'database/staff-invitations.repository']) {
  assert.ok(files.includes('apps/api/src/' + module + '.ts'), module + ' packaged for the customer API');
}
const imports = spawnSync('docker', [...args, '--input-type=module', '-e',
  "await Promise.all([import('./src/invitations.ts'), import('./src/request-guard.ts'), import('./src/staff-issue.ts')]);"],
{ encoding: 'utf8', timeout: 30000 });
assert.equal(imports.status, 0, 'customer image resolves session and invitation dependencies offline');
if (process.argv[3]) {
  const tools = imageFiles(process.argv[3]);
  const parts = ['activation-audit', 'activation', 'audit', 'firm-access', 'identity',
    'install', 'request-guard', 'retention', 'staff-issue-audit', 'staff-issue'];
  const expected = [
    ...base, ...parts.map(name => '003-staff-invitations/' + name + '.sql'),
    '004-initial-delivery.sql', '005-initial-confirmation.sql', '006-organization-entry.sql',
    '007-return.sql', '008-invitation-rollout.sql', '009-members.sql',
    '010-membership-lifecycle.sql', '011-firm-features.sql', '012-firm-restoration.sql',
  ];
  assert.deepEqual(migrations(tools), expected.sort(), 'database tools contain only reviewed migrations');
  assert.deepEqual(tools.filter(path => path.startsWith('apps/api/src/')), ['apps/api/src/database-connection.ts']);
  // npm workspace metadata is shared by every installation target.
  assert.deepEqual(tools.filter(path => path.startsWith('apps/web/')), ['apps/web/package.json']);
}
assert.ok(files.includes('apps/api/src/server.ts') && files.includes('apps/web/dist/index.html'));

// A skipped main guard or missing module must fail this check.
const result = spawnSync('docker', [...args, 'src/staging-smoke.mjs'], { encoding: 'utf8', timeout: 60000 });
assert.equal(result.status, 1);
assert.equal(result.stdout, '');
assert.match(result.stderr, /^\{"phase":"configuration","outcome":"failed","elapsedMs":\d+\}\n$/);
console.log('Verified packaged file isolation and offline configuration failure');
