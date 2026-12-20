import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { complete, required } from './onboarding-evidence.mjs';

const id = () => randomBytes(16).toString('hex');
function fixture() {
  const candidate = { revision: 'a'.repeat(40), target: 'protected-staging', builder: id(),
    customer: 'sha256:' + 'b'.repeat(64), operator: 'sha256:' + 'c'.repeat(64), tools: 'sha256:' + 'd'.repeat(64) };
  const reviews = {};
  for (const [role, checks] of Object.entries(required)) {
    const observations = Object.fromEntries(checks.map(key => [key, { result: 'pass', record: id() }]));
    reviews[role] = { reviewer: id(), observations };
  }
  return { candidate, packet: { candidate: structuredClone(candidate), reviews } };
}

for (const field of ['revision', 'target', 'customer', 'operator', 'tools', 'builder']) {
  test('reject a different candidate ' + field, () => {
    const { candidate, packet } = fixture();
    packet.candidate[field] = field === 'target' ? 'disposable' : 'stale';
    assert.equal(complete(candidate, packet), false);
  });
}

for (const [role, cases] of Object.entries(required)) {
  for (const key of cases) {
    test('require ' + role + ' / ' + key, () => {
      const { candidate, packet } = fixture();
      delete packet.reviews[role].observations[key];
      assert.equal(complete(candidate, packet), false);
    });
  }
}

for (const [name, change] of [
  ['self review', p => p.reviews.qa.reviewer = p.candidate.builder],
  ['same independent verifier', p => p.reviews.security.reviewer = p.reviews.qa.reviewer],
  ['failed control', p => p.reviews.security.observations['last-admin'].result = 'fail'],
  ['unrecorded walkthrough', p => p.reviews.qa.observations['member-entry'].record = ''],
  ['raw commentary', p => p.reviews.product.notes = 'private'],
]) {
  test('reject ' + name, () => {
    const { candidate, packet } = fixture();
    change(packet);
    assert.equal(complete(candidate, packet), false);
  });
}

function run(t, invalid) {
  const dir = mkdtempSync(join(tmpdir(), 'onboarding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { candidate, packet } = fixture();
  writeFileSync(join(dir, 'expected'), JSON.stringify(candidate));
  writeFileSync(join(dir, 'actual'), invalid ? 'private input' : JSON.stringify(packet));
  const executable = fileURLToPath(new URL('./onboarding-evidence.mjs', import.meta.url));
  return spawnSync(process.execPath, [executable, 'expected', 'actual'], { cwd: dir, encoding: 'utf8' });
}
test('CLI accepts a matching structural example', t => assert.equal(run(t, false).status, 0));
test('CLI requires human verification', t => assert.match(run(t, false).stdout, /Human verification required/));
test('CLI fails closed on unreadable JSON', t => assert.equal(run(t, true).status, 1));
test('CLI excludes parser details', t => {
  const result = run(t, true);
  assert.equal(result.stdout + result.stderr, 'Incomplete or mismatched qualification packet.\n');
});
