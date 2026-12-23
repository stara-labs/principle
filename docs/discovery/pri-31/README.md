# Firm access threat model for 0.1.0

[PRI-31](https://linear.app/principle-tax/issue/PRI-31) review draft against
[main at 8566f4dc](https://github.com/stara-labs/principle/commit/8566f4dc921416e6fe71ae805a96c1db2b6fad94).
**Hold external access.** The private components have synthetic coverage.
The integrated candidate, operating controls and independent reviews remain open.

## Scope and trust boundaries

The [contract §§5–14](https://linear.app/principle-tax/document/010-product-engineering-contract-5edbf96b0b6d)
covers one allowlisted staging firm, named invited staff, synthetic workflows
and minimum ordinary business contacts for onboarding. No public signup,
client or tax data, client accounts or standing support access. Test with
**two synthetic firms** even though the intended pilot has one.

| Crossing | What must be established on the receiving side |
| --- | --- |
| Recipient or browser → invitation and identity services | Links, addresses, browser IDs and tokens are untrusted inputs. Verify the managed identity, intended tenant, exact verified email, independent MFA and current offer. |
| Signed-in browser → protected operation → database | Derive firm and membership from the server session. Check active state, current capability and ownership together. Scope each resource query to that firm. |
| Support request → Principle operator → emergency action | A message opens a case. Use individual Principle work accounts with MFA. Check operator authority separately from customer roles, trusted firm verification and independent approval. |
| Application → protected audit store → reader | Preserve immutable attribution. Separate redacted firm history, restricted evidence and operational telemetry. |
| Build and migration → serving revision → provider and delivery dependencies | Verify the deployed artifact, schema, grants, tenant mapping and configuration. A successful build or provider response alone grants no firm access. |

Use the [permission matrix](../pri-30/README.md) for allowed operations and
the [December 16 decisions](https://linear.app/principle-tax/issue/PRI-22#comment-d9f8a90b-659f-4df4-ae7d-93d3ec155615)
for settings, reissue, reset and historical email. The invitation lifetime
defaults to 10 minutes (5–60) and privileged reauthentication to 10 minutes
(1–10). Test them independently. A settings change itself requires fresh
authentication under the existing policy and an audit record.

## Evidence already available

These are starting points for independent verification. The linked tests
exercise private code or fixtures, with no claim of live integration.

| Evidence | What it can establish | What remains |
| --- | --- | --- |
| [Identity](../../../tests/integration/api/identity.ts) and [invitations](../../../tests/integration/api/initial-invitation.ts) | Synthetic provider claims and invitation lifecycle | Actual mailbox delivery, replacement MFA and provider behavior in an approved environment |
| [Activation](../../../tests/integration/api/activation.ts) | One initial administrator under contention, state recheck and rollback | Staff acceptance, browser session transport and failure attribution |
| [Request guard](../../../tests/integration/api/request-guard.ts) | Two-firm fixture, session cutoff and no revival | The [guard](../../../apps/api/src/request-guard.ts) passes scope to the operation. Each feature must still enforce its role and query constraints. |
| [Audit](../../../tests/integration/api/audit.ts) and [retention](../../../tests/integration/api/retention.ts) | Protected writer, retention boundaries and case holds | [Producer gaps](../pri-29/README.md), emergency reconstruction, reader permissions and recovery |
| [Release guards](../../../tests/ops/staging-app-release.test.sh) | Mocked release decisions | [Serving identity, independent sign-in and effective permissions](../../decisions/pri-77-staging-edge-closeout.md) |

## Threats and verification plan

Ratings are initial estimates before mitigation, not measured probabilities.
**M** means medium likelihood and **H** high likelihood. **Critical** means
access, isolation or evidence can be compromised. **High** covers a service
interruption with safeguards intact. Any bypass during an outage is critical.

John Lozano owns engineering evidence and incident response across all rows.
The named specialties support verification. Numbers in the last column are
Linear issue numbers, with delivery work first and independent verification
after the arrow. Each row requires both a permitted operation and a negative
case. Compare public responses, committed state, session effects and protected
evidence. A hidden button or generic error alone cannot demonstrate denial.

### Entry, identity and session

| Threat and likelihood / impact | Required mitigation and negative case | Detection and response | Evidence |
| --- | --- | --- | --- |
| Wrong firm or existence disclosure · M / Critical | Use the same email in A and B with separate identities. Confirm the landing firm and role. As staff and admin try foreign and unknown selectors on every exposed read and write. Neither returns data, changes state nor distinguishes existence. Deny ambiguous context. | Investigate denial spikes. Contain any disclosure and verify both firms. | Data Integrity · 37, 61, 62 → 44, 67 |
| Forwarding, enumeration and replay · H / Critical | Verify exact address, firm and pending unexpired offer under lock. Compare forwarded links used by another person with unknown, mismatched, expired, canceled, replaced and used links. All fail neutrally. Concurrent accepts produce one activation and session. A delivery retry creates no second grant. | Correlate replay and send failures. Invalidate compromised offers. For first-admin reissue an authorized operator verifies the recipient through the existing onboarding contact. Contact alone is insufficient. | Domain · 40–41, 56–60 → 66 |
| Takeover or cross-firm recovery · M / Critical | Require managed password and MFA for every pilot user. Reject password alone, incomplete enrollment, wrong issuer or tenant, and an identity from B even with matching email. Never auto-link. Before reset, reauthenticate the same-firm admin, show the staff name and work email and explain firm sign-out and replacement MFA. Cancel and confirm sessions remain intact. On confirmation revoke only that membership's sessions. Require replacement enrollment and fresh sign-in. No self-reset or ordinary admin reset. | Investigate reset or sign-in spikes. Revoke affected sessions, verify the recovery channel independently and escalate suspected compromise. | Security · 57, 73, 76 → 66–68 |
| Stolen, fixed or persistent session · M / Critical | Issue a fresh handle after successful activation. Reject pre-sign-in handles. Require protected browser transport. Check URLs, storage and diagnostics for leaks. Test logout and expiry with a clock at one hour idle and eight hours total. Polling cannot refresh idle. Continue cannot extend the hard limit. Replay after suspension, removal or freeze fails on the next protected request and after restoration. | Correlate invalid use without logging the token. Revoke compromised sessions. Escalate any failed cutoff immediately. | Domain · 51, 58, 61, 63–65 → 66, 69 |
| Identity or delivery outage · M / High | Simulate provider, mail and authorization-store failures separately. No fail-open entry, MFA bypass, duplicate offer or session extension. Existing sessions continue only within normal deadlines while current authorization remains verifiable. Retry after recovery and recheck revocation. | Alert on service degradation. Pause affected entry, offer neutral recovery and reconcile delivery before retry. | Platform · 27, 40, 47, 59 → 66, 69 |

Before enabling the [private verifier](../../engineering/firm-access-and-audit.md#first-administrator-identity-pri-57),
present an otherwise valid, unexpired provider token after revocation and,
separately, after disabling the account. Require denial of activation and
new session issuance in both cases. Verify the invitation remains unconsumed
and membership state unchanged. Signed claims and expiry alone cannot
establish current account standing. Record results under PRI-57 and PRI-66.

Under PRI-59 and PRI-66, simulate a lost response after activation commits.
Show neutral recovery, clear protected browser state and require a separate
verified sign-in. Never retry the write automatically, reissue the invitation
or fall back to a previous session. Reconcile exactly one durable activation
and its protected event. Under PRI-44 check that both staff and first admins
can find their recovery route without revealing the reason for rejection.

### Membership and privileged operations

| Threat and likelihood / impact | Required mitigation and negative case | Detection and response | Evidence |
| --- | --- | --- | --- |
| Escalation or stale privilege · M / Critical | Invoke admin actions directly as staff and after demotion. Reject stale reauthentication and role injection. Test out-of-range settings and a proposed freshness change attempting to authorize itself. A denied write leaves settings and roles unchanged. Deny self-demotion and stale privilege after role changes. | Review privileged denials and configuration changes. Revoke suspect access and reconcile prior state. | Security · 43, 62, 72 → 66–67 |
| Duplicate membership or state race · M / Critical | Enforce at most one membership per firm-scoped identity. Race acceptance with cancellation and issuer suspension. Cancel only that issuer's pending offers. A new invite cannot bypass suspension or rehire a removed person. Reactivation preserves ID, confirms role and requires fresh sign-in. | Inspect conflicting transitions and unmatched outcomes. Stop affected changes and reconcile membership, offers and sessions. | Data Integrity · 40–41, 63–65 → 66 |
| Last-admin lockout · M / Critical | Check active admin count in the state-change transaction. Race demotion, removal and suspension by two admins. At least one active admin must remain. Deny self-demotion, self-suspension and self-removal. Require fresh proof and firm notification for privileged changes. | Investigate rejected races. Route a locked-out sole admin through exceptional recovery. No ordinary bypass. | Data Integrity · 39, 72, 76 → 66, 68 |
| Operator misuse or recovery-channel takeover · M / Critical | Deny unauthorized provisioning, impersonation and firm browsing. One authorized operator may freeze A immediately without affecting B or altering membership records. For unfreeze or exceptional admin recovery, verify the representative independently and record firm authorization for that action plus approval from a different authorized Principle operator. Reject contact alone, self-approval and wrong case, operator, firm or action. | Keep access locked when proof is missing. Notify a verified representative after each action. Record time, channel, delivery outcome and case review. | Platform · 28, 36, 53, 76 → 68 |

For provisioning, freeze, unfreeze and exceptional admin restoration, try
a customer admin session and an otherwise authorized operator without MFA.
Deny both before any business state change. Bind each authenticated operator
to an individual database session and recorded actor. Reject shared or
mismatched mappings and provisioning-only authority used for recovery.
Verify independent protected denial evidence with trusted attribution
where available. A customer session cannot approve a
recovery. Use a pre-established independent channel for firm verification.

Emergency authority ends on use, cancellation or short expiry, whichever
comes first. Replay each ended grant and verify denial. Expiry never unfreezes
a firm. Require fresh sign-in and MFA after restoration. Rehearse with
synthetic contacts only.

### Evidence and deployment

| Threat and likelihood / impact | Required mitigation and negative case | Detection and response | Evidence |
| --- | --- | --- | --- |
| Audit alteration, disclosure or loss · M / Critical | Deny admin edits and deletion. Show current names only in ordinary history. Deny self-approved, expired and wrong-scope investigations. Force writer failure during activation. Verify rollback with no committed success and independent evidence of the attempt using a server correlation ID and bounded reason. Reconcile uncertain commits before retry. Reconcile emergency evidence after recovery against the case, including requester, independent approver when required, executor, time, outcome and cutoff. | Compare expected events with the protected store. Preserve evidence and halt qualification on loss or unexplained gaps. Telemetry cannot substitute. | Security and Data Integrity · 29, 52, 74–75 → 67–68 |
| Secret or configuration exposure · M / Critical | Use synthetic markers to check client output, errors, logs, alerts and build artifacts. Fail for credential, raw token, invitation link or restricted history leakage. Verify least privilege for service and migration roles, including denial for retired identities. | Restrict affected output, contain exposure, rotate affected credentials and retest the path. | Security and Platform · 29, 47, 77, 80 → 67, 69 |
| Migration or rollout weakens isolation · M / Critical | Compare approved commit, digest, serving traffic, schema, grants and tenant configuration. Repeat two-firm probes before and after a disposable migration and recovery. Simulate failure before traffic change and verify the approved recovery image against the candidate schema. | On drift or isolation failure stop exposure. Inspect actual serving state. Pausing future deployments leaves existing traffic in place. Rehearse disablement or approved recovery and repeat negative probes. | Platform and Data Integrity · 21, 47, 77, 80 → 67–68 |

For the [Prisma transition](../../decisions/pri-98-prisma.md), the original
serving image is incompatible with the fresh database. Require separate
operator approval for the exact pre-release target. Rehearse recovery with
a compatible image and keep old data out of the new baseline.

Under PRI-67 and PRI-68, exercise two distinct recovery failures.

- Simulate failed serving smoke after the [traffic switch](../../../scripts/ci/promote-staging-app.sh).
  A failed workflow can leave the new revision serving. Check actual traffic,
  contain access and verify the recovered revision and isolation before reopening.
- Restore a stale snapshot in a disposable environment. Keep traffic and purge
  stopped until consumed invitations, revoked sessions, freezes, audit holds
  and expired evidence reconcile with authoritative records. Verify old links
  and sessions still fail, frozen firms stay locked, held records remain
  protected and expired data cannot reappear in ordinary use. Hold if the
  required history is missing, even when cross-firm probes pass.

## Release decision and unresolved risk

Use [PRI-44](https://linear.app/principle-tax/issue/PRI-44) for an uncoached
onboarding walkthrough. Independent QA selects and repeats checks on one
immutable candidate under [PRI-66](https://linear.app/principle-tax/issue/PRI-66)
for entry and cutoff, [PRI-67](https://linear.app/principle-tax/issue/PRI-67)
for isolation, [PRI-68](https://linear.app/principle-tax/issue/PRI-68) for
recovery and [PRI-69](https://linear.app/principle-tax/issue/PRI-69) for
alert delivery. Record an isolated sign-in failure in protected history
without paging. Page on a sign-in spike at the agreed threshold. A single
critical control failure, including failed cutoff, must page immediately.
Verify receipt, acknowledgment and backup escalation on missed acknowledgment.

**Hold for any failed or unverified mandatory safeguard.** This includes firm
isolation, invitation integrity, MFA, session cutoff, last-admin safety,
emergency approval, audit integrity, outage safety, secret protection and
operating recovery. On a breach during observation follow the
[stop and recovery plan](../pri-26/README.md). Neither risk acceptance nor a
green build can waive a mandatory gate.

| Remaining risk even after checks pass | Human decision and recheck |
| --- | --- |
| Compromised device can expose a still-valid session before detection | John assesses technical exposure and containment. Recheck on transport, session or incident changes. |
| Provider disruption can delay onboarding | Sundip Patel assesses product impact and John verifies safe failure. Both reconsider on provider or recovery changes. |
| Independent approval can delay emergency restoration | John and Sundip confirm coverage, escalation and acceptable delay. Recheck on operator changes or a missed drill. Keep access locked meanwhile. |

Record Security, Data Integrity, Product and Technical findings in PRI-31.
Name independent reviewers and flag any self-review gaps. Sundip owns product
scope and John signs code and controls. Both decide cross-domain risks.
Record the candidate commit, artifact digest, environment, configuration,
verifier, UTC time, expected and observed results, restricted evidence link,
defects and retests in [PRI-42](https://linear.app/principle-tax/issue/PRI-42).
Repeat affected checks after changes. External authority, observation and
response targets still require confirmation under PRI-26. Only the named
human authority may approve exposure for that exact candidate.
