import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const required = {
  qa: ['uncoached-two-firms', 'fresh-non-google-mail', 'operator-delivery-reissue',
    'administrator-entry', 'member-entry', 'synthetic-notice', 'expired-invite-help',
    'mfa-setup-retry', 'before-commit', 'lost-http-reply', 'fresh-return'],
  accessibility: ['desktop-keyboard-focus', 'screen-reader', 'contrast-content-reflow', 'countdown'],
  security: ['automated-repeat', 'manual-repeat', 'intended-recipient', 'expired-canceled-used',
    'foreign-firm', 'mfa-required', 'disabled-revoked', 'refresh-same-second',
    'standing-change-during-commit', 'lookup-abort-outage', 'idle-absolute-logout',
    'immediate-cutoff-no-revival', 'last-admin', 'protected-receipts'],
  product: ['findings-disposition', 'validation-limits'],
};
const keys = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && isDeepStrictEqual(Object.keys(value).sort(), [...fields].sort());
const reference = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const artifacts = ['customer', 'operator', 'tools'];

function complete(candidate, packet) {
  if (!keys(candidate, ['revision', 'target', 'builder', ...artifacts]) ||
      candidate.target !== 'protected-staging' || !reference(candidate.builder) ||
      typeof candidate.revision !== 'string' || !/^[0-9a-f]{40}$/.test(candidate.revision) ||
      !artifacts.every(key => typeof candidate[key] === 'string' && /^sha256:[0-9a-f]{64}$/.test(candidate[key])) ||
      new Set(artifacts.map(key => candidate[key])).size !== artifacts.length ||
      !keys(packet, ['candidate', 'reviews']) || !isDeepStrictEqual(candidate, packet.candidate) ||
      !keys(packet.reviews, Object.keys(required))) return false;
  const people = new Set([candidate.builder]);
  for (const [role, checks] of Object.entries(required)) {
    const review = packet.reviews[role];
    if (!keys(review, ['reviewer', 'observations']) || !reference(review.reviewer) ||
        people.has(review.reviewer) || !keys(review.observations, checks)) return false;
    people.add(review.reviewer);
    for (const check of checks) {
      const observation = review.observations[check];
      if (!keys(observation, ['result', 'record']) || observation.result !== 'pass' ||
          !reference(observation.record)) return false;
    }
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
