import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const image = process.argv[2];
assert.ok(image, 'Pass the locally built operator-identity image');

function run(...args) {
  return spawnSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', ...args],
    { encoding: 'utf8', timeout: 30_000 });
}

// Exercise the real entry point without mounting any configuration. Never
// include unexpected process output in a public assertion failure.
const startup = run('--env', 'OPERATOR_ENV=staging', image);
test('identity startup rejects missing configuration', () => assert.equal(startup.status, 1));
test('identity startup emits only its bounded diagnostic', () =>
  assert.ok(startup.stderr?.trim() === 'operator.identity.startup.unavailable'));
test('identity startup leaves stdout empty', () => assert.ok(startup.stdout === ''));

// Keep one read-only snapshot so each check names the precise packaging failure.
// Return filenames and digests, never the contents of files in the image.
const inspection = run('--entrypoint', 'node', image, '--input-type=module', '-e', `
  import { existsSync, readFileSync, readdirSync } from 'node:fs';
  import { createHash } from 'node:crypto';

  const list = path => readdirSync(path).sort();
  const files = {};
  for (const directory of ['identity', 'identity/database', 'server']) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.isDirectory() && directory === 'identity' && item.name === 'database') continue;
      const path = directory + '/' + item.name;
      files[path] = item.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
    }
  }
  const assets = list('sign-in/assets');
  const html = readFileSync('sign-in/index.html', 'utf8');
  const fonts = assets.filter(name => name.endsWith('.woff2'));
  const styles = assets.filter(name => name.endsWith('.css')).map(name =>
    readFileSync('sign-in/assets/' + name, 'utf8')).join('');
  const scripts = assets.filter(name => name.endsWith('.js'));
  const code = scripts.map(name => readFileSync('sign-in/assets/' + name, 'utf8')).join('');
  const unexpectedPackages = ['prisma', '@prisma/client', '.prisma', 'kysely']
    .filter(name => existsSync('node_modules/' + name));
  console.log(JSON.stringify({
    uid: process.getuid(),
    root: list('/operator'),
    identityConfig: existsSync('/var/run/operator-identity/config.json'),
    panelConfig: existsSync('/var/run/operator/config.json'),
    files,
    unexpectedPackages,
    web: list('sign-in'),
    assets,
    fonts,
    linked: assets.filter(name => (html + styles).includes('/internal/sign-in/assets/' + name)),
    signInTitle: html.includes('Operator sign-in'),
    signInCode: code.includes('/internal/sign-in/config'),
    setupQr: code.includes('otpauth://totp/'),
    testDecoder: code.includes('inversionAttempts'),
    qrPackages: ['uqr', 'jsqr'].filter(name => existsSync('node_modules/' + name)),
    qrLicense: createHash('sha256').update(readFileSync('sign-in/uqr-LICENSE.txt')).digest('hex'),
    panelCode: code.includes('/internal/api/onboarding') || code.includes('/internal/api/features'),
  }));
`);
assert.equal(inspection.status, 0, 'operator identity image must be readable by its configured user');
const snapshot = JSON.parse(inspection.stdout);

test('identity runs as a non-root user', () => assert.ok(snapshot.uid > 0));
test('identity excludes the panel web directory and tooling', () =>
  assert.deepEqual(snapshot.root, ['identity', 'node_modules', 'package.json', 'server', 'sign-in']));
test('identity configuration is supplied outside the image', () => assert.equal(snapshot.identityConfig, false));
test('panel configuration is absent from the identity image', () => assert.equal(snapshot.panelConfig, false));
test('identity excludes migration and legacy query packages', () => assert.deepEqual(snapshot.unexpectedPackages, []));

const modules = [
  'identity/account.ts', 'identity/database/directory.sql', 'identity/database/issue.sql', 'identity/database/issuer.repository.ts',
  'identity/database/revoke.sql', 'identity/database/verify.sql', 'identity/profile.ts',
  'identity/proof.ts', 'identity/server.ts', 'identity/service.ts', 'server/iap.ts',
];
test('identity ships its own server and SQL with only IAP shared from the panel', () =>
  assert.deepEqual(Object.keys(snapshot.files).sort(), modules));
for (const path of modules) {
  test('identity packages the reviewed ' + path, () => {
    const expected = createHash('sha256').update(readFileSync('apps/operator/' + path)).digest('hex');
    assert.equal(snapshot.files[path], expected);
  });
}

test('sign-in ships only the entry page, assets and licenses', () =>
  assert.deepEqual(snapshot.web, ['Inter-OFL.txt', 'assets', 'index.html', 'uqr-LICENSE.txt']));
test('the QR license matches the pinned encoder', () => {
  const license = readFileSync('node_modules/uqr/LICENSE');
  assert.equal(snapshot.qrLicense, createHash('sha256').update(license).digest('hex'));
});
test('the identity server has no QR packages', () => assert.deepEqual(snapshot.qrPackages, []));
test('the sign-in bundle builds a local TOTP URI', () => assert.equal(snapshot.setupQr, true));
// The independent jsQR decoder exposes this option even in minified builds.
test('the sign-in bundle excludes the test decoder', () => assert.equal(snapshot.testDecoder, false));
test('the entry page identifies operator sign-in', () => assert.equal(snapshot.signInTitle, true));
test('the entry page loads the packaged assets from the sign-in path', () =>
  assert.deepEqual(snapshot.linked, snapshot.assets));
test('the CSS references a local Inter font', () =>
  assert.ok(snapshot.fonts.some(name => name.startsWith('inter-latin-wght-normal-'))));
test('non-font assets are one script and one stylesheet', () => {
  const entries = snapshot.assets.filter(name => !snapshot.fonts.includes(name));
  assert.deepEqual(entries.map(name => name.split('.').at(-1)).sort(), ['css', 'js']);
});
test('the browser loads the bound operator configuration', () => assert.equal(snapshot.signInCode, true));
test('the browser bundle excludes both panel APIs', () => assert.equal(snapshot.panelCode, false));
