import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';

const image = process.argv[2];
assert.ok(image, 'Provide a locally built packaged app image');
const testPath = /(^|\/)(?:tests?|fixtures)(\/|$)|\.(?:test|spec)\.|stalled-connector\.mjs$/;
function clean(paths) {
  assert.ok(paths.length);
  assert.deepEqual(paths.filter(path => testPath.test(path)), []);
}

const packages = JSON.parse(execFileSync('npm',
  ['pack', '--ignore-scripts', '--dry-run', '--json', '--workspaces'], { encoding: 'utf8' }));
for (const name of ['api', 'web', 'operator', 'database-tools']) {
  assert.ok(packages.some(pack => pack.name === '@principle/' + name), name + ' package manifest');
}
for (const { name: workspace, files: entries } of packages) {
  const files = entries.map(file => file.path);
  clean(files);
  assert.ok(!files.some(file => file.includes('scripts/operator') || file.endsWith('initial-invitation.ts')),
    workspace + ' excludes operator commands');
  const panel = workspace === '@principle/operator' ? ['server/operator-panel.ts'] : [];
  assert.deepEqual(files.filter(file => file.endsWith('operator-panel.ts')), panel,
    workspace + ' respects the operator panel boundary');
  assert.ok(!files.includes('local-roles.sql'), workspace + ' excludes Compose-only role bootstrap');
  assert.ok(!files.includes('src/staging-smoke.mjs'));
  console.log(workspace, files.length, 'package entries checked');
}

const args = ['run', '--rm', '--pull', 'never', '--network', 'none', image, 'node'];
function imageFiles(tag, tools) {
  const report = execFileSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', tag, 'node', '-e', `
    const { createHash } = require('node:crypto');
    const fs = require('node:fs');
    const contents = fs.readdirSync('/app', { recursive: true });
    const installed = name => contents.some(path => path.endsWith('node_modules/' + name + '/package.json'));
    const files = contents.filter(path => !path.split('/').includes('node_modules'));
    if (process.getuid() === 0) process.exit(1);
    const resources = {};
    for (const path of files) {
      if (path.startsWith('apps/operator/')) process.exit(1);
      if (path.endsWith('.sql') || path === 'deploy/database/checks/catalog.json' ||
          path === 'deploy/database/checks/grants.json') {
        const bytes = fs.readFileSync('/app/' + path);
        if (!bytes.length) process.exit(1);
        resources[path] = createHash('sha256').update(bytes).digest('hex');
      }
      if (['.js','.html','.ts'].some(ext => path.endsWith(ext))) {
        const code = fs.readFileSync('/app/' + path, 'utf8');
        if (code.includes('/internal/api/onboarding') || code.includes('/internal/api/features')
            || code.includes('createOperatorServer')
            || code.includes('__Host-operator=') || code.includes('First administrator invitations')) process.exit(1);
      }
    }
    console.log(JSON.stringify({
      paths: files, resources,
      cli: installed('prisma'), engine: installed('@prisma/engines'),
      legacy: installed('kysely') || installed('node-pg-migrate'),
      client: typeof require('@prisma/client').PrismaClient === 'function',
    }));
  `], { encoding: 'utf8' });
  const { paths, resources, cli, engine, legacy, client } = JSON.parse(report);
  assert.equal(cli, tools, 'only the tools image needs Prisma CLI');
  assert.equal(engine, tools, 'only the tools image needs the migration engine');
  assert.equal(legacy, false, 'retired database packages are excluded');
  assert.equal(client, true, 'the generated Prisma Client resolves offline');
  clean(paths);
  assert.ok(!paths.some(path => path.includes('/private/') || path.includes('scripts/operator') ||
    path.endsWith('/handoff.ts') || path.endsWith('/operator-panel.ts') || path.endsWith('/initial-invitation.ts')));
  if (tools) for (const module of ['customer', 'customer-config', 'database/customer.repository', 'features', 'identity', 'organization', 'initial-activation', 'database/activation.repository',
    'database/organization.repository', 'managed-identity', 'onboarding', 'memberships', 'database/memberships.repository']) {
    assert.ok(!paths.some(path => path.endsWith('/' + module + '.ts')), module + ' excluded from migration tools');
  }
  return { paths, resources };
}

function verifyResources(actual, expected) {
  assert.deepEqual(Object.keys(actual).sort(), expected.sort(), 'packaged database resource allowlist');
  for (const name of expected) {
    const digest = createHash('sha256').update(readFileSync(name)).digest('hex');
    assert.equal(actual[name], digest, 'packaged bytes for ' + name);
  }
}

const { paths: files, resources } = imageFiles(image, false);
assert.ok(files.includes('apps/api/src/database/records.repository.ts'), 'customer reads packaged');
assert.ok(!files.some(path => path.startsWith('deploy/') || path.endsWith('/migrate.ts') ||
  path.endsWith('/seed-demo.ts')), 'serving image has no deployment code');
const statementNames = [
  'accept-staff-handoff', 'accept-staff', 'activate', 'change-membership',
  'customer-access', 'end-session', 'initial-context', 'initial-label',
  'member-directory', 'membership-ended', 'observe-membership-notice', 'organization-entry-with-members',
  'organization-entry', 'organization-features', 'own-profile', 'sign-in-with-members',
  'sign-in', 'staff-context',
  'customer-principal', 'customer-bindings', 'read-deadline', 'session-time', 'continue-session', 'request-context', 'deny-staff-check', 'deny-staff-action',
  'staff-action', 'list-staff', 'list-staff-for-firms', 'staff-delivery', 'check-staff',
  'finish-staff-send', 'confirm-staff-send', 'reconcile-staff-send',
];
verifyResources(resources, statementNames.map(name => 'apps/api/src/database/' + name + '.sql'));
for (const module of [
  'customer-config', 'customer', 'database/activation.repository', 'database/customer.repository',
  'database/memberships.repository', 'database/organization.repository', 'features', 'identity',
  'initial-activation', 'managed-identity', 'memberships', 'onboarding',
  'organization',
  'invitations', 'request-guard', 'staff-issue', 'database/identifier',
  'database/session.repository', 'database/staff-invitations.repository']) {
  assert.ok(files.includes('apps/api/src/' + module + '.ts'), module + ' packaged for the customer API');
}
const imports = spawnSync('docker', [...args, '--input-type=module', '-e',
  "await Promise.all([import('./src/customer.ts'), import('./src/invitations.ts'), import('./src/request-guard.ts'), import('./src/staff-issue.ts')]);"],
{ encoding: 'utf8', timeout: 30000 });
assert.equal(imports.status, 0, 'customer image resolves session and invitation dependencies offline');
if (process.argv[3]) {
  const { paths: tools, resources: toolResources } = imageFiles(process.argv[3], true);
  const migrations = globSync('deploy/database/prisma/migrations/*/migration.sql');
  const checks = globSync('deploy/database/checks/*.sql');
  assert.ok(migrations.length, 'the Prisma history must not be empty');
  assert.ok(checks.length, 'owner and role checks are packaged');
  verifyResources(toolResources, [...migrations, ...checks, 'apps/api/src/database/customer-access.sql',
    'deploy/database/checks/catalog.json', 'deploy/database/checks/grants.json']);
  for (const path of ['prisma.config.ts', 'prisma/schema.prisma', 'prisma/migrations/migration_lock.toml',
    'src/migrate.ts', 'src/verify.ts', 'src/seed-demo.ts']) {
    assert.ok(tools.includes('deploy/database/' + path), 'tooling contains ' + path);
  }
  assert.deepEqual(tools.filter(path => path.startsWith('apps/api/src/')).sort(), [
    'apps/api/src/database', 'apps/api/src/database-connection.ts', 'apps/api/src/database/customer-access.sql',
  ]);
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
