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
function mailPlan() {
  const colleague = id();
  return {
    profile: id(),
    setupOwner: id(),
    northAdministrator: { mailbox: id(), invitation: id(), lifetimeMinutes: 10 },
    northMember: { mailbox: colleague, invitation: id(), lifetimeMinutes: 5 },
    southMember: { mailbox: colleague, invitation: id(), lifetimeMinutes: 60 },
  };
}

function received({ mailbox, invitation }) {
  return {
    message: 'principle-invitation', channel: 'non-google-work-mailbox', mailbox, invitation,
    issueToReceiptMs: 30_000, issueToCompletionMs: 120_000,
  };
}

function fixture() {
  const mail = mailPlan();
  const candidate = { revision: 'a'.repeat(40), target: 'protected-staging', builder: id(), mail,
    customer: 'sha256:' + 'b'.repeat(64), operator: 'sha256:' + 'c'.repeat(64), tools: 'sha256:' + 'd'.repeat(64) };
  const reviews = {};
  for (const [role, checks] of Object.entries(walkthrough)) {
    const observations = Object.fromEntries(checks.map(key => [key, { result: 'pass', record: id() }]));
    reviews[role] = { reviewer: id(), observations };
  }
  const observed = reviews.qa.observations['fresh-non-google-mail'];
  observed.profile = mail.profile;
  observed.northAdministrator = received(mail.northAdministrator);
  observed.northMember = received(mail.northMember);
  observed.southMember = received(mail.southMember);
  return { candidate, packet: { candidate: structuredClone(candidate), reviews }, observed };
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

// Keep the readback and the submitted copy in sync so these checks exercise
// the plan itself, independent of the ordinary candidate mismatch check.
for (const [reason, change] of [
  ['no profile', plan => delete plan.profile],
  ['no setup owner', plan => delete plan.setupOwner],
  ['named owner', plan => plan.setupOwner = 'private name'],
  ['address in the plan', plan => plan.northMember.mailbox = 'private@example.test'],
  ['unscoped reference', plan => plan.northMember.invitation = 'not-a-record'],
  ['absent invitation', plan => delete plan.southMember.invitation],
  ['missing lifetime', plan => delete plan.northAdministrator.lifetimeMinutes],
  ['lifetime below policy', plan => plan.northMember.lifetimeMinutes = 4],
  ['lifetime above policy', plan => plan.southMember.lifetimeMinutes = 61],
  ['fractional minutes', plan => plan.northMember.lifetimeMinutes = 5.5],
  ['same mailbox within North', plan => plan.northAdministrator.mailbox = plan.northMember.mailbox],
  ['different colleague in South', plan => plan.southMember.mailbox = id()],
  ['same invitation across firms', plan => plan.southMember.invitation = plan.northMember.invitation],
]) {
  test('mail plan rejects ' + reason, () => {
    const { candidate, packet, observed } = fixture();
    change(candidate.mail);
    packet.candidate = structuredClone(candidate);
    observed.profile = candidate.mail.profile;
    for (const name of ['northAdministrator', 'northMember', 'southMember']) {
      observed[name] = received(candidate.mail[name]);
    }
    assert.equal(complete(candidate, packet), false);
  });
}

for (const [reason, change] of [
  ['generic pass with a current plan', f => {
    f.packet.reviews.qa.observations['fresh-non-google-mail'] = { result: 'pass', record: f.observed.record };
  }],
  ['changed setup owner', f => f.packet.candidate.mail.setupOwner = id()],
  ['changed lifetime', f => f.packet.candidate.mail.northMember.lifetimeMinutes = 60],
  ['changed profile', f => f.observed.profile = id()],
  ['failed observation', f => f.observed.result = 'fail'],
  ['missing evidence reference', f => delete f.observed.record],
  ['missing administrator delivery', f => delete f.observed.northAdministrator],
  ['missing North staff delivery', f => delete f.observed.northMember],
  ['missing South staff delivery', f => delete f.observed.southMember],
  ['database sink', f => f.observed.northAdministrator.channel = 'synthetic-sink'],
  ['provider verification', f => f.observed.northMember.message = 'provider-verification'],
  ['another mailbox', f => f.observed.northMember.mailbox = id()],
  ['another invitation', f => f.observed.southMember = f.observed.northMember],
  ['missing receipt time', f => delete f.observed.northMember.issueToReceiptMs],
  ['missing completion time', f => delete f.observed.southMember.issueToCompletionMs],
  ['negative receipt time', f => f.observed.northAdministrator.issueToReceiptMs = -1],
  ['fractional receipt time', f => f.observed.northMember.issueToReceiptMs = 1.5],
  ['text completion time', f => f.observed.southMember.issueToCompletionMs = '40000'],
  ['completion before receipt', f => f.observed.northMember.issueToCompletionMs = 29_999],
  ['completion at expiry', f => f.observed.northMember.issueToCompletionMs = 300_000],
  ['completion past original expiry', f => f.observed.northAdministrator.issueToCompletionMs = 600_001],
  ['raw payload', f => f.observed.southMember.body = 'private'],
]) {
  test('walkthrough rejects ' + reason, () => {
    const evidence = fixture();
    change(evidence);
    assert.equal(complete(evidence.candidate, evidence.packet), false);
  });
}

test('completion is valid through the last millisecond of the individual offer', () => {
  const { candidate, packet, observed } = fixture();
  observed.northMember.issueToCompletionMs = 299_999;
  observed.southMember.issueToCompletionMs = 3_599_999;
  assert.equal(complete(candidate, packet), true);
});

function run(t, invalid = '') {
  const dir = mkdtempSync(join(tmpdir(), 'onboarding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { candidate, packet } = fixture();
  const observed = packet.reviews.qa.observations['fresh-non-google-mail'];
  if (invalid === 'old') {
    delete candidate.mail;
    delete packet.candidate.mail;
    packet.reviews.qa.observations['fresh-non-google-mail'] = { result: 'pass', record: observed.record };
  }
  if (invalid === 'sink') observed.northAdministrator.channel = 'synthetic-sink';
  if (invalid === 'late') observed.northMember.issueToCompletionMs = 300_000;
  if (invalid === 'sensitive') observed.southMember.address = 'private@example.test';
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

test('CLI holds a legacy packet with a generic mailbox pass', t => assert.equal(run(t, 'old').status, 1));
test('CLI holds a sink receipt', t => assert.equal(run(t, 'sink').status, 1));
test('CLI holds a completion at expiry', t => assert.equal(run(t, 'late').status, 1));
test('CLI excludes mailbox details from all diagnostics', t => {
  const result = run(t, 'sensitive');
  assert.equal(result.stdout + result.stderr, 'Incomplete or mismatched qualification packet.\n');
});
