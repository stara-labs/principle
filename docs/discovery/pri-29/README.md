# Firm access audit evidence plan

Review draft for [PRI-29](https://linear.app/principle-tax/issue/PRI-29).
The [December 16 decision](https://linear.app/principle-tax/issue/PRI-22#comment-d9f8a90b-659f-4df4-ae7d-93d3ec155615)
places historical verified work email in the restricted two-year record.
The assessment below covers source revision
`5640165d493705a58ca0eda68243fab36055c4ff` and synthetic fixtures only.
The private SQL is disabled. Pilot readiness and control sign-off remain open.

**Current finding.** Two writers append protected events. Provisioning records
creation, replacement and successful operator replay. Activation records one
combined success. A rejected request, a revoked session row or a passing test
alone gives no durable audit evidence of the attempt. The current event schema
requires an invitation, a verified actor and an onboarding reason. It cannot
represent every required event safely.

## Coverage by producer

Each row gives a synthetic case to reproduce. The last column identifies
what still needs a protected record. Links point to executable evidence or
the work item responsible for missing evidence.

| Category | Producer and example | Current evidence | Missing proof |
| --- | --- | --- | --- |
| Organization | Provisioning operator creates firm A and its first invitation | [Protected provisioning](../../../deploy/database/prisma/migrations/20261222060000_audit_onboarding/migration.sql) and [operator attribution after removal](../../../tests/integration/api/audit.ts) | Configuration change with actor and effective setting. Denied and failed provisioning currently have [local receipts](../../../deploy/database/prisma/migrations/20261222080000_firm_provisioning/migration.sql) only. |
| Invitation | Operator replaces an offer. The intended recipient accepts it. A second attempt fails. | [Replacement and operator replay](../../../tests/integration/api/audit.ts), [activation and recipient replay denial](../../../tests/integration/api/activation.ts) | Distinguish issuance replay from attempted reuse. Cover send, resend, standalone cancellation, expiry, delivery failure and rejected acceptance. [Synthetic delivery](../../../tests/integration/api/initial-invitation.ts) is fixture-only. |
| Identity and MFA | Verifier rejects a password-only attempt before Membership exists | [Signature and second-factor checks](../../../tests/integration/api/identity.ts) | Authentication success and failure, enrollment, change, recovery and failure before identity resolution. No invented actor or firm. |
| Session | Activation starts a session. The guard later rejects its use after revocation. | [Combined success](../../../deploy/database/prisma/migrations/20261222060000_audit_onboarding/migration.sql) and [revocation behavior](../../../tests/integration/api/request-guard.ts) | Prove session-specific correlation without a bearer token or digest. Cover refresh, reauthentication, logout, revocation and invalid use. |
| Membership | Initial Administrator activates. An authorized administrator later suspends a member. | [Activation snapshot](../../../tests/integration/api/activation.ts) binds Membership, firm, role and invitation | Role change, suspension, reactivation and deactivation with acting and affected Membership IDs, outcome and access context. See [PRI-39](https://linear.app/principle-tax/issue/PRI-39). |
| Authorization | Member A requests a record in firm B | [HTTP guard exercise](../../../tests/integration/api/request-guard.ts) returns identical missing and foreign responses | Restricted evidence of denial, including administrator and privilege escalation attempts. Verify no foreign resource information reaches firm A. See [PRI-67](https://linear.app/principle-tax/issue/PRI-67). |
| Support and emergency access | Named operator freezes firm A. A different operator attempts recovery without approval. | [Guard tests](../../../tests/integration/api/request-guard.ts) simulate a freeze by changing a flag | [PRI-68](https://linear.app/principle-tax/issue/PRI-68) must trace actor, target, case, approval, time bounds, action and denied or successful outcome. Also record investigation access. |
| Access configuration and deployment | Release operator changes an access setting or rolls it back | [Release checks](../../../tests/ops/staging-app-release.test.sh) test deployment safeguards | Link operator or workload identity, approved change, environment, revision, configuration version, outcome and verification to protected evidence. A workflow run alone cannot supply that record. |

## Evidence rules

- The protected Principle store owns history. Keep immutable event and
  correlation IDs, UTC time, trusted actor and Organization when established,
  action, target, outcome, source and applicable reason. Use immutable Membership
  IDs for member actions and snapshot role and verified email at event time.
  Use a distinct operator identity for operator actions. Never derive scope
  from an unverified request. Ordinary polling and routine work stay out.
- For an unattributed attempt, review a restricted, server-generated correlation
  ID and bounded failure category before adding a writer. Never substitute a
  guessed identity, claimed email or arbitrary target. Require synthetic proof
  that an aborted transaction leaves no success and that the attempt is still
  independently recorded. Reconcile retries and lost responses before enabling
  the producer. Keep the existing rollback on failed protected success writes.
- Exclude passwords, MFA and recovery codes, invite links, tokens, session
  digests, raw requests and provider errors at every tier. Use synthetic
  canaries and check the store, application logs, test output and alert payloads
  for leakage. Record only the check result outside the restricted environment.
- Keep the minimum core for two years, including restricted historical email
  for attribution across changes. Keep supplementary diagnostics for 90 days.
  [Retention tests](../../../tests/integration/api/retention.ts) exercise UTC
  cutoffs, independent tiers, concurrent purge and hold, multiple holds, release
  and rollback. Preserve only the relevant firm, case, receipt and tier under
  an incident or legal hold. After the last authorized release, apply the
  original deadline. Verify receipt copies, backups, scheduled purge and
  recovery separately.
- [PRI-74](https://linear.app/principle-tax/issue/PRI-74) must show only
  authorized same-firm history using current display names. Never fall back to
  historical email or expose cross-firm details. Test both firms and attempts
  to edit or delete history. [PRI-75](https://linear.app/principle-tax/issue/PRI-75)
  must require an approved case, purpose, firm, evidence scope, investigator,
  start and expiry. The designated approver must be independent of requester
  and investigator. Deny missing, expired and wrong-scope grants. Audit each
  read and denial. Evidence access confers no customer record access.

## Monitoring exercise for PRI-69

John Lozano owns control evidence and technical sign-off. Before
[PRI-69](https://linear.app/principle-tax/issue/PRI-69), have the technical
owner confirm the monitoring configurator, primary and backup operator,
private destination, spike count and window, acknowledgment deadline and
escalation route in the restricted operating record. Proposed split for
review: Platform configures Google Cloud Monitoring, Security reviews the
signals and independent QA observes delivery in approved synthetic staging.
No live routing or threshold is asserted here. For a repeatable synthetic
exercise, choose a count N greater than one in a fixed window W. Start each
case with an empty window. Send N−1 failures, then one more within W. Repeat
with the last failure outside W. Only the in-window crossing should page.

| Exercise | Expected result | Redacted evidence to retain |
| --- | --- | --- |
| One isolated sign-in failure | Protected failure event, no page for the full observation window | Event reference, observation window and zero notifications |
| Failure spike | Test just below the agreed threshold, then reach it within the window. Confirm dispatch only at the threshold and reset after the window. | Policy revision, window, counts, send and receipt times, operator acknowledgment and resolution |
| Critical control failure | Inject a test signal for a failed freeze cutoff. Page immediately on one occurrence without waiting for a spike. | Signal time, delivery latency, acknowledgment, containment decision and retest |
| Delivery failure | Exercise missed acknowledgment on the test route and verify escalation to the backup | Expected deadline, observed escalation and response owner |

Limit operational payloads to environment, signal class, time, count, severity
and opaque correlation reference. Operators acknowledge in the approved incident
channel, investigate under case scope and record containment and recovery.
Escalate a missed critical page or failed cutoff immediately and hold exposure.
Keep actual routes, individual contact details and restricted records out of CI.

## Review handoff

Follow the [repository setup](../../engineering/testing.md#repository-checks)
to install dependencies and generate Prisma Client. Run `npm run test:integration`
from the repository root with Node 24 and local Docker. The [PostgreSQL 17 suite](../../../tests/integration/api/postgres.test.ts)
checks disposable behavior. It cannot establish operating effectiveness.

For each row, retain the candidate commit and artifact digest, environment and
configuration revision, UTC run time, verifier, synthetic case, expected and
observed result, restricted evidence reference, exceptions and retest owner.
Link only redacted results to [PRI-22](https://linear.app/principle-tax/issue/PRI-22).
Security and Data Integrity should challenge producer coverage and retention.
Product should verify visibility. Independent QA should reproduce the claims
on the exact candidate. Recheck affected rows on writer, policy, permission,
routing or release changes. Missing evidence stays open through qualification.
