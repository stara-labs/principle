import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
assert.ok(root);
const files = readdirSync(root, { recursive: true, withFileTypes: true });
const serverFiles = ['iap.ts', 'operator-panel.ts', 'service.ts', 'database/operator.repository.ts',
  'database/directory.sql', 'database/principal.sql', 'database/observer.sql', 'database/binding.sql', 'database/queue.sql',
  'database/confirm-recipient.sql',
  'database/test-firm-access.sql',
  'database/prepare-test-firm.sql',
  'database/issue.sql', 'database/features.sql', 'database/set-feature.sql', 'database/receive.sql',
  'database/observe.sql'];
let scripts = 0;
for (const item of files) {
  if (item.isDirectory()) continue;
  assert.ok(item.isFile());
  const path = join(item.parentPath, item.name);
  if (serverFiles.some(name => path === join(root, 'server', name))) continue;
  if (path === join(root, 'web/Inter-OFL.txt') || path === join(root, 'web/index.html')) continue;
  assert.equal(item.parentPath, join(root, 'web/assets'));
  assert.match(item.name, /^[\w.-]+\.(js|css|woff2)$/);
  if (item.name.endsWith('.js')) {
    const code = readFileSync(path, 'utf8');
    assert.ok(code.includes('/internal/api/onboarding'));
    assert.ok(code.includes('/internal/api/features'), 'operator bundle includes firm feature controls');
    assert.ok(!code.includes('/api/admin/invitations') && !code.includes('/api/initial/activation'));
    scripts++;
  }
}
assert.equal(scripts, 1);
assert.match(readFileSync(join(root, 'web/index.html'), 'utf8'), /First administrator invitations/);
for (const name of serverFiles) {
  assert.deepEqual(readFileSync(join(root, 'server', name)), readFileSync(join('apps/operator/server', name)), name);
}
console.log('Verified isolated operator web build and exact server module');
