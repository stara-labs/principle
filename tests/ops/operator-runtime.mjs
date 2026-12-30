import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const image = process.argv[2];
const resources = [
  'directory.sql', 'principal.sql', 'observer.sql', 'binding.sql', 'queue.sql', 'issue.sql',
  'confirm-recipient.sql',
  'test-firm-access.sql',
  'prepare-test-firm.sql',
  'features.sql', 'set-feature.sql', 'receive.sql', 'observe.sql',
];
assert.ok(image, 'operator image required');
const run = (...args) => spawnSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', ...args],
  { encoding: 'utf8', timeout: 30000 });
const result = run(image);
assert.equal(result.status, 1, 'reject missing configuration');
assert.equal(result.stderr.trim(), 'operator.startup.unavailable');
assert.equal(result.stdout, '');
const contents = run('--entrypoint', 'node', image, '-e', `
  const fs = require('node:fs');
  if (['prisma', '@prisma/client', '.prisma', 'kysely'].some(pkg => fs.existsSync('node_modules/' + pkg))) {
    throw Error('unexpected database package');
  }
  if (!process.getuid()) throw Error('operator runs as root');
  if (fs.existsSync('/var/run/operator/config.json')) throw Error('configuration embedded');
  const files = fs.readdirSync('/operator').sort();
  if (files.join(',') !== 'node_modules,package.json,server,web') throw Error('unexpected top-level files');
  if (fs.readdirSync('server').sort().join(',') !== 'database,iap.ts,operator-panel.ts,service.ts') throw Error('unexpected server files');
  const expected = ['operator.repository.ts', ...${JSON.stringify(resources)}].sort();
  if (fs.readdirSync('server/database').sort().join(',') !== expected.join(',')) throw Error('unexpected server files');
  if (!fs.readFileSync('web/index.html','utf8').includes('First administrator invitations')) throw Error('operator title missing');
`);
assert.equal(contents.status, 0, contents.stderr?.match(/Error: (unexpected top-level files|unexpected server files|operator title missing|operator runs as root|configuration embedded|unexpected database package)/)?.[1] ?? 'operator file inspection failed');
// Every resource gets a separate directory and fresh module evaluation. Keep
// role checks and application statements under the same fail-closed contract.
const inspection = run('--entrypoint', 'node', image, '--input-type=module', '-e', `
  import { cp, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises';
  const { loadPrivilegeChecks } = await import('./server/database/operator.repository.ts');
  await loadPrivilegeChecks();

  async function rejected(path, condition, file) {
    try {
      const checks = await import(path + '/operator.repository.ts?' + condition);
      await checks.loadPrivilegeChecks();
      return false;
    } catch (error) {
      if (condition === 'missing') return error.code === 'ENOENT' && error.path === file;
      return error.message === 'Operator configuration unavailable';
    }
  }

  const results = await Promise.all(${JSON.stringify(resources)}.map(async name => {
    const root = await realpath(await mkdtemp('/tmp/checks-'));
    try {
      await cp('server/database', root, { recursive: true });
      const file = root + '/' + name;
      await unlink(file);
      const missing = await rejected(root, 'missing', file);
      await writeFile(file, ' ');
      const empty = await rejected(root, 'empty', file);
      return [name, { missing, empty }];
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }));
  console.log(JSON.stringify(Object.fromEntries(results)));
`);
assert.equal(inspection.status, 0, 'operator loads the complete SQL package');
const checks = JSON.parse(inspection.stdout);
for (const file of resources) {
  for (const condition of ['missing', 'empty']) {
    assert.equal(checks[file]?.[condition], true, 'operator rejects ' + condition + ' ' + file);
  }
}
console.log('Verified non-root operator runtime and fail-closed image entry');
