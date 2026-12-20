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
  if (fs.readdirSync('server').sort().join(',') !== 'operator-panel.ts,service.ts') throw Error('unexpected server files');
  if (!fs.readFileSync('web/index.html','utf8').includes('First administrator invitations')) throw Error('operator title missing');
`);
assert.equal(contents.status, 0, contents.stderr?.match(/Error: (unexpected top-level files|unexpected server files|operator title missing|operator runs as root|configuration embedded|customer query builder in operator image)/)?.[1] ?? 'operator file inspection failed');
console.log('Verified non-root operator runtime and fail-closed image entry');
