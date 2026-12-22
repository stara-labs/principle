import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const required = {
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
const keys = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && isDeepStrictEqual(Object.keys(value).sort(), [...fields].sort());
const reference = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const artifacts = ['customer', 'operator', 'tools'];

// These are the three deliveries in the two-firm PRI-32 walkthrough.
// The colleague reuses a mailbox across firms, never the same invitation.
const deliveries = ['northAdministrator', 'northMember', 'southMember'];

function validOffer(offer) {
  return keys(offer, ['mailbox', 'invitation', 'lifetimeMinutes'])
    && reference(offer.mailbox) && reference(offer.invitation)
    && Number.isInteger(offer.lifetimeMinutes)
    && offer.lifetimeMinutes >= 5 && offer.lifetimeMinutes <= 60;
}

function validMailPlan(plan) {
  if (!keys(plan, ['profile', 'setupOwner', ...deliveries])) return false;
  if (!reference(plan.profile) || !reference(plan.setupOwner)) return false;
  if (!deliveries.every(name => validOffer(plan[name]))) return false;
  return plan.northAdministrator.mailbox !== plan.northMember.mailbox
    && plan.northMember.mailbox === plan.southMember.mailbox
    && new Set(deliveries.map(name => plan[name].invitation)).size === deliveries.length;
}

function validCandidate(candidate) {
  if (!keys(candidate, ['revision', 'target', 'builder', 'mail', ...artifacts])) return false;
  if (candidate.target !== 'protected-staging' || !reference(candidate.builder)) return false;
  if (typeof candidate.revision !== 'string' || !/^[0-9a-f]{40}$/.test(candidate.revision)) return false;

  if (!validMailPlan(candidate.mail)) return false;
  const digests = artifacts.map(name => candidate[name]);
  return digests.every(value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value))
    && new Set(digests).size === artifacts.length;
}

function timelyInvitation(offer, observed) {
  if (!keys(observed, ['message', 'channel', 'mailbox', 'invitation', 'issueToReceiptMs', 'issueToCompletionMs'])) {
    return false;
  }
  if (observed.message !== 'principle-invitation' || observed.channel !== 'non-google-work-mailbox') return false;
  if (observed.mailbox !== offer.mailbox || observed.invitation !== offer.invitation) return false;

  // Both elapsed times start at issue, even if delivery was retried.
  const { issueToReceiptMs, issueToCompletionMs } = observed;
  return Number.isSafeInteger(issueToReceiptMs) && Number.isSafeInteger(issueToCompletionMs)
    && issueToReceiptMs >= 0 && issueToReceiptMs <= issueToCompletionMs
    && issueToCompletionMs < offer.lifetimeMinutes * 60_000;
}

function passed(check, observation, mail) {
  if (observation?.result !== 'pass' || !reference(observation.record)) return false;
  if (check !== 'fresh-non-google-mail') return keys(observation, ['result', 'record']);
  return keys(observation, ['result', 'record', 'profile', ...deliveries])
    && observation.profile === mail.profile
    && deliveries.every(name => timelyInvitation(mail[name], observation[name]));
}

function complete(candidate, packet) {
  if (!validCandidate(candidate) || !keys(packet, ['candidate', 'reviews'])) return false;
  if (!isDeepStrictEqual(candidate, packet.candidate) || !keys(packet.reviews, Object.keys(required))) return false;

  // The builder cannot review the build, and each role needs a different person.
  const participants = new Set([candidate.builder]);
  for (const [role, checks] of Object.entries(required)) {
    const review = packet.reviews[role];
    if (!keys(review, ['reviewer', 'observations'])) return false;
    if (!reference(review.reviewer) || participants.has(review.reviewer)) return false;
    participants.add(review.reviewer);
    if (!keys(review.observations, checks)) return false;
    if (!checks.every(check => passed(check, review.observations[check], candidate.mail))) return false;
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let valid = false;
  try {
    if (process.argv.length === 4) {
      const [expected, packet] = await Promise.all([
        readFile(process.argv[2], 'utf8'), readFile(process.argv[3], 'utf8'),
      ]);
      valid = complete(JSON.parse(expected), JSON.parse(packet));
    }
  } catch {
    // Never include evidence, paths or parser details in diagnostic output.
  }
  if (!valid) process.exitCode = 1;
  console.log(valid ? 'Packet structurally complete. Human verification required.' : 'Incomplete or mismatched qualification packet.');
}

export { complete, required };
