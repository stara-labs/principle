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
// Use an isolated copy so the image remains read-only. The real startup loader
// must reject either missing file before any connection can be opened.
for (const omit of ['principal.sql', 'observer.sql', null]) {
  const probe = run('--entrypoint', 'node', image, '--input-type=module', '-e', `
    import { cpSync, unlinkSync } from 'node:fs';
    cpSync('server/database', '/tmp/database', { recursive: true });
    const omit = ${JSON.stringify(omit)};
    if (omit) unlinkSync('/tmp/database/' + omit);
    const { loadPrivilegeChecks } = await import('file:///tmp/database/operator.repository.ts');
    try {
      loadPrivilegeChecks();
      if (omit) process.exitCode = 2;
    } catch (error) {
      if (!omit || error.code !== 'ENOENT' || !error.path.endsWith('/' + omit)) process.exitCode = 3;
    }
  `);
  assert.equal(probe.status, 0, 'operator startup SQL check / ' + (omit ?? 'complete'));
}
console.log('Verified non-root operator runtime and fail-closed image entry');
