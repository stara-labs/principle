import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
assert.ok(root);
const files = readdirSync(root, { recursive: true, withFileTypes: true });
let scripts = 0;
for (const item of files) {
  if (item.isDirectory()) continue;
  assert.ok(item.isFile());
  const path = join(item.parentPath, item.name);
  if (path === join(root, 'server/operator-panel.ts') || path === join(root, 'server/service.ts')) continue;
  if (path === join(root, 'web/Inter-OFL.txt') || path === join(root, 'web/index.html')) continue;
  assert.equal(item.parentPath, join(root, 'web/assets'));
  assert.match(item.name, /^[\w.-]+\.(js|css|woff2)$/);
  if (item.name.endsWith('.js')) {
    const code = readFileSync(path, 'utf8');
    assert.ok(code.includes('/internal/api/onboarding'));
    assert.ok(!code.includes('/api/admin/invitations') && !code.includes('/api/initial/activation'));
    scripts++;
  }
}
assert.equal(scripts, 1);
assert.match(readFileSync(join(root, 'web/index.html'), 'utf8'), /First administrator invitations/);
assert.deepEqual(readFileSync(join(root, 'server/operator-panel.ts')), readFileSync('apps/operator/server/operator-panel.ts'));
console.log('Verified isolated operator web build and exact server module');
