import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const image = process.argv[2];
assert.ok(image);
const run = (...args) => spawnSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', ...args],
  { encoding: 'utf8', timeout: 30000 });
const result = run(image);
assert.equal(result.status, 1);
assert.equal(result.stderr.trim(), 'operator.startup.unavailable');
assert.equal(result.stdout, '');
const contents = run('--entrypoint', 'node', image, '-e', `
  const fs = require('node:fs');
  if (!process.getuid() || fs.existsSync('/var/run/operator/config.json')) process.exit(1);
  const files = fs.readdirSync('/operator').sort();
  if (files.join(',') !== 'node_modules,package.json,server,web') process.exit(1);
  if (fs.readdirSync('server').sort().join(',') !== 'operator-panel.ts,service.ts') process.exit(1);
  if (!fs.readFileSync('web/index.html','utf8').includes('First administrator invitations')) process.exit(1);
`);
assert.equal(contents.status, 0);
console.log('Verified non-root operator runtime and fail-closed image entry');
