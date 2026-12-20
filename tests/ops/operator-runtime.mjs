import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const image = process.argv[2];
assert.ok(image, 'operator image required');
const run = (...args) => spawnSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', ...args],
  { encoding: 'utf8', timeout: 30000 });
const result = run(image);
assert.equal(result.status, 1, 'reject missing configuration');
assert.equal(result.stderr.trim(), 'operator.startup.unavailable');
assert.equal(result.stdout, '');
const contents = run('--entrypoint', 'node', image, '-e', `
  const fs = require('node:fs');
  if (fs.existsSync('node_modules/kysely')) throw Error('customer query builder in operator image');
  if (!process.getuid()) throw Error('operator runs as root');
  if (fs.existsSync('/var/run/operator/config.json')) throw Error('configuration embedded');
  const files = fs.readdirSync('/operator').sort();
  if (files.join(',') !== 'node_modules,package.json,server,web') throw Error('unexpected top-level files');
  if (fs.readdirSync('server').sort().join(',') !== 'database,operator-panel.ts,service.ts') throw Error('unexpected server files');
  if (fs.readdirSync('server/database').sort().join(',') !== 'observer.sql,operator.repository.ts,principal.sql') throw Error('unexpected server files');
  if (!fs.readFileSync('web/index.html','utf8').includes('First administrator invitations')) throw Error('operator title missing');
`);
assert.equal(contents.status, 0, contents.stderr?.match(/Error: (unexpected top-level files|unexpected server files|operator title missing|operator runs as root|configuration embedded|customer query builder in operator image)/)?.[1] ?? 'operator file inspection failed');
// Exercise the packaged loader in one offline container, with a fresh copy per case.
const resources = run('--entrypoint', 'node', image, '--input-type=module', '-e', `
  import { cp, mkdtemp, realpath, unlink, writeFile } from 'node:fs/promises';
  const files = ['principal.sql', 'observer.sql'];
  const { loadPrivilegeChecks } = await import('./server/database/operator.repository.ts');
  await loadPrivilegeChecks();
  const results = await Promise.all(files.map(async name => {
    const root = await realpath(await mkdtemp('/tmp/checks-'));
    await cp('server/database', root, { recursive: true });
    const checks = await import(root + '/operator.repository.ts');
    await unlink(root + '/' + name);
    const missing = await checks.loadPrivilegeChecks().then(() => false,
      error => error.code === 'ENOENT' && error.path === root + '/' + name);
    await writeFile(root + '/' + name, ' ');
    const empty = await checks.loadPrivilegeChecks().then(() => false,
      error => error.message === 'Operator configuration unavailable');
    return [name, { missing, empty }];
  }));
  console.log(JSON.stringify(Object.fromEntries(results)));
`);
assert.equal(resources.status, 0, 'operator loads the complete SQL package');
const checks = JSON.parse(resources.stdout);
for (const file of ['principal.sql', 'observer.sql']) {
  for (const condition of ['missing', 'empty']) {
    assert.equal(checks[file]?.[condition], true, 'operator rejects ' + condition + ' ' + file);
  }
}
console.log('Verified non-root operator runtime and fail-closed image entry');
