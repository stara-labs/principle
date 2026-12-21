import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { complete, required } from './onboarding-evidence.mjs';

// Pin the walkthrough independently. Removing a control from the checker
// must not also remove the test requiring its evidence.
const walkthrough = {
  qa: ['uncoached-two-firms', 'fresh-non-google-mail', 'operator-delivery-reissue',
    'administrator-entry', 'member-entry', 'two-staff-same-firm', 'cancel-first', 'accept-first',
    'synthetic-notice', 'expired-invite-help',
    'mfa-setup-retry', 'before-commit', 'lost-http-reply', 'fresh-return'],
  accessibility: ['desktop-keyboard-focus', 'screen-reader', 'contrast-content-reflow', 'countdown'],
  security: ['automated-repeat', 'manual-repeat', 'intended-recipient', 'expired-canceled-used',
    'foreign-firm', 'mfa-required', 'disabled-revoked', 'refresh-same-second',
    'standing-change-during-commit', 'lookup-abort-outage', 'idle-absolute-logout',
    'immediate-cutoff-no-revival', 'staff-own-profile-only', 'staff-no-admin-access',
    'suspended-reinvite-denied', 'removed-reinvite-denied', 'last-admin', 'protected-receipts'],
  product: ['findings-disposition', 'validation-limits'],
};

for (const [role, cases] of Object.entries(walkthrough)) {
  test('require the agreed observations for ' + role, () =>
    assert.deepEqual(required[role]?.toSorted(), cases.toSorted()));
}

const id = () => randomBytes(16).toString('hex');
function fixture() {
  const candidate = { revision: 'a'.repeat(40), target: 'protected-staging', builder: id(),
    customer: 'sha256:' + 'b'.repeat(64), operator: 'sha256:' + 'c'.repeat(64), tools: 'sha256:' + 'd'.repeat(64) };
  const reviews = {};
  for (const [role, checks] of Object.entries(walkthrough)) {
    const observations = Object.fromEntries(checks.map(key => [key, { result: 'pass', record: id() }]));
    reviews[role] = { reviewer: id(), observations };
  }
  return { candidate, packet: { candidate: structuredClone(candidate), reviews } };
}

test('matching independent reviews satisfy the packet structure', () => {
  const { candidate, packet } = fixture();
  assert.equal(complete(candidate, packet), true);
});

for (const [field, value] of [
  ['revision', 'e'.repeat(40)], ['builder', id()],
  ...['customer', 'operator', 'tools'].map(key => [key, 'sha256:' + 'e'.repeat(64)]),
]) {
  test('reject a well-formed but mismatched ' + field, () => {
    const { candidate, packet } = fixture();
    packet.candidate[field] = value;
    assert.equal(complete(candidate, packet), false);
  });
}

test('reject a shared customer and tools digest even when both records agree', () => {
  const { candidate, packet } = fixture();
  candidate.tools = packet.candidate.tools = candidate.customer;
  assert.equal(complete(candidate, packet), false);
});

for (const field of ['revision', 'target', 'customer', 'operator', 'tools', 'builder']) {
  test('reject a different candidate ' + field, () => {
    const { candidate, packet } = fixture();
    packet.candidate[field] = field === 'target' ? 'disposable' : 'stale';
    assert.equal(complete(candidate, packet), false);
  });
  test('reject a malformed candidate ' + field, () => {
    const { candidate, packet } = fixture();
    candidate[field] = packet.candidate[field] = field === 'target' ? 'disposable' : 'stale';
    assert.equal(complete(candidate, packet), false);
  });
}

for (const [role, cases] of Object.entries(walkthrough)) {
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

function run(t, invalid = '') {
  const dir = mkdtempSync(join(tmpdir(), 'onboarding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { candidate, packet } = fixture();
  if (invalid !== 'missing') writeFileSync(join(dir, 'expected'), JSON.stringify(candidate));
  writeFileSync(join(dir, 'actual'), invalid === 'json' ? 'private input' : JSON.stringify(packet));
  const executable = fileURLToPath(new URL('./onboarding-evidence.mjs', import.meta.url));
  return spawnSync(process.execPath, [executable, 'expected', 'actual'], { cwd: dir, encoding: 'utf8' });
}
test('CLI accepts a matching structural example', t => assert.equal(run(t).status, 0));
test('CLI requires human verification', t => assert.match(run(t).stdout, /Human verification required/));
test('CLI fails closed on unreadable JSON', t => assert.equal(run(t, 'json').status, 1));
test('CLI excludes parser details', t => {
  const result = run(t, 'json');
  assert.equal(result.stdout + result.stderr, 'Incomplete or mismatched qualification packet.\n');
});
test('CLI fails closed on missing expected record', t => assert.equal(run(t, 'missing').status, 1));
test('CLI excludes filesystem details', t => {
  const result = run(t, 'missing');
  assert.equal(result.stdout + result.stderr, 'Incomplete or mismatched qualification packet.\n');
});
