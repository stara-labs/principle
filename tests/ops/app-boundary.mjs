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
  assert.ok(!files.includes('src/staging-smoke.mjs'));
  console.log(workspace, files.length, 'package entries checked');
}

const args = ['run', '--rm', '--pull', 'never', '--network', 'none', image, 'node'];
const files = JSON.parse(execFileSync('docker', [...args, '-e', `
  const fs = require('node:fs');
  console.log(JSON.stringify(fs.readdirSync('/app', { recursive: true })
    .filter(path => !path.split('/').includes('node_modules'))));
`], { encoding: 'utf8' }));
clean(files);
assert.ok(files.includes('apps/api/src/server.ts') && files.includes('apps/web/dist/index.html'));

// A skipped main guard or missing module must fail this check.
const result = spawnSync('docker', [...args, 'src/staging-smoke.mjs'], { encoding: 'utf8', timeout: 60000 });
assert.equal(result.status, 1);
assert.equal(result.stdout, '');
assert.match(result.stderr, /^\{"phase":"configuration","outcome":"failed","elapsedMs":\d+\}\n$/);
console.log('Verified packaged file isolation and offline configuration failure');
