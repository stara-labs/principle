# Principle 0.1.0 pilot qualification plan

**Partner access remains closed.** [PRI-26](https://linear.app/principle-tax/issue/PRI-26)
records the boundary and accountabilities below. The
[implementation decision](https://linear.app/principle-tax/issue/PRI-22#comment-d9f8a90b-659f-4df4-ae7d-93d3ec155615)
allows engineering work. Keep the firm off the allowlist until the named human
authority records an explicit go for the exact candidate in
[PRI-42](https://linear.app/principle-tax/issue/PRI-42).

## Confirmed boundary and owners

Controlled staging covers one allowlisted design-partner firm and only its
named, invited staff. Use synthetic workflow data throughout testing and rollout.
Limit real information to ordinary business contact details needed for onboarding.
Exclude client accounts and client, engagement, document, evidence, communication
and tax workflows. Keep live client information and tax records out of every
channel, including screenshots and support attachments. Even one real client
case requires separate legal, security, Product, Technical and release
authorization before collection or use. See the
[Product–Engineering Contract, §2](https://linear.app/principle-tax/document/010-product-engineering-contract-5edbf96b0b6d).

| Decision | Accountable human and evidence |
| --- | --- |
| Scope, design and acceptance | Sundip Patel reviews onboarding usability and accessibility, records product acceptance and states validation limits. John Lozano supplies keyboard and screen-reader evidence. |
| Technical and security readiness | John owns engineering evidence and final sign-off on every code change and control. Identify controls he built and record independent findings and remaining gaps. |
| Routine staging | John may authorize deployments within the approved boundary after required checks. Changes to external access require the separate PRI-42 decision. |
| Observation, support and incidents | John leads and makes routine operational decisions in consultation with Sundip. Sundip backs up support and incident response. [PRI-28](https://linear.app/principle-tax/issue/PRI-28) governs emergency actions. |
| Production | Outside this pilot. Sundip and John must each explicitly sign for their own area. |

## Decisions still needed from John and Sundip

Record the answers in PRI-26 before exposure. These proposals remain unapproved.

| Open question | Proposed way to verify the answer |
| --- | --- |
| Who can authorize external exposure? | Name one human and record their scope. Confirm their authority in PRI-42 before changing access. |
| How long will John observe? | Start with a staffed two-hour window from enablement and review again at 24 hours. Record UTC start, handoff and end. Agree coverage for any gap. After-hours support is best effort unless agreed otherwise. |
| Which urgent route reaches the operator? | Record one protected contact reference, test acknowledgment and backup escalation with synthetic details, and confirm the firm knows the route before use. |
| Who can disable exposure and how quickly? | Name the authorized operator and backup. Rehearse verified containment within 15 minutes of detection. Confirm a separate restoration target and escalation path. Access revocation must already hold on the next request, regardless of the incident target. |

## Qualify one candidate

Use the integrated [initial administrator](https://linear.app/principle-tax/issue/PRI-35)
and [membership lifecycle](https://linear.app/principle-tax/issue/PRI-33) flows.
A fresh QA Independent Verification Engineer selects and reruns checks using
existing suites and manual probes. Assign qualified Product Security and
Assurance review of controls, Data Integrity review of tenant and schema changes,
and Design and Accessibility review of onboarding. Exclude material builders
from independent review of their work. Agents cannot sign or serve as a second
authorized operator.

| Evidence | What the verifier must demonstrate |
| --- | --- |
| [Onboarding](https://linear.app/principle-tax/issue/PRI-44) | An uncoached internal non-builder completes administrator and member journeys across two synthetic firms, including a fresh invitation to a non-Google work mailbox. Verify firm, role, next action, sample-data notice, expired invitation recovery and MFA retry without bypass. Record desktop keyboard, actual screen reader, focus, contrast, responsive layout, instructions and recovery from errors. Gather partner feedback only after authorization. |
| [Identity and sessions](https://linear.app/principle-tax/issue/PRI-66) | Only the intended verified email succeeds once. Expired, canceled and reused invitations fail. Verify MFA, provider and delivery failures, immediate cutoff on suspension, removal or freeze, no session revival and concurrent last-active-admin protection. |
| [Tenant and role isolation](https://linear.app/principle-tax/issue/PRI-67) | Test direct API reads and writes across two synthetic firms as staff and administrator. Deny wrong-firm access without revealing existence. Check default denial, privilege escalation, secret and configuration exposure and tamper resistance of [audit history](../pri-29/README.md). |
| [Recovery](https://linear.app/principle-tax/issue/PRI-68) | Rehearse the stop and restoration steps below with two synthetic firms. Time both firm containment and release-wide disablement. Simulate notification to a verified contact through an independent channel. Preserve protected case history. |
| [Monitoring](https://linear.app/principle-tax/issue/PRI-69) | In approved staging, prove a synthetic sign-in spike and critical access-control signal reach the operator through Cloud Monitoring. Record acknowledgment and escalation. An isolated failure must stay quiet. Check payloads for secrets and unnecessary details. Retain authoritative audit evidence separately. |

## Stop and verify recovery

During observation John checks actual serving identity, allowlist scope, failed
and successful access, alerts and support reports against the qualified baseline.
Record findings at enablement, each handoff and close. Hold before exposure or
stop immediately on any failed [mandatory control](https://linear.app/principle-tax/issue/PRI-31),
candidate mismatch, prohibited data, unintended access or inability to verify
the boundary. Escalate missed targets through the agreed incident route.

1. Stop new invitations and enablement. One authorized operator may freeze the
   affected firm without standing firm access. Prove old sessions and fresh
   entry fail while the other synthetic firm stays unaffected. If scope is
   uncertain or containment fails, use the rehearsed release-wide access block.
   Keep exposure closed unless that procedure has been demonstrated.
2. Preserve restricted evidence, timestamps and operator actions. Check backup and restore implications under
   [incident readiness](https://linear.app/principle-tax/issue/PRI-47). Pausing
   [future staging deployments](../../decisions/pri-77-main-staging.md)
   leaves serving traffic in place. Inspect actual traffic, revisions, digests
   and shared schema before choosing an approved rollback or fix. Migrations
   can precede traffic changes. Verify compatibility before restoring a prior
   revision. A deployment marker alone cannot identify a safe rollback target.
3. Verify the [staging edge](../../decisions/pri-77-staging-edge-closeout.md),
   anonymous redirect, readiness, authenticated smoke on the serving URL and
   human sign-in. Repeat affected gates and negative probes. Before unfreezing a firm
   or granting or restoring administrator access through exceptional recovery,
   verify firm authority and record independent second approval from a different
   authorized Principle operator who did not initiate the action. If either
   check is missing, keep the freeze or recovery hold in place. Require fresh
   authentication, check old sessions stay denied and verify case history
   remains available. Record renewed authorization before resuming exposure.

## Record once in PRI-42

Copy these fields into the release record. Keep identities of invited staff,
contact routes, sensitive configuration and raw evidence in protected records.

- **Candidate** — SemVer, changelog, Linear and PR links, full commit SHA,
  immutable artifact digest, environment, serving revision and traffic,
  configuration, dependencies, schema, flags and proposed firm/staff allowlist reference.
- **Each check** — candidate, UTC time, verifier and independence, method,
  expected and observed results, pass/fail, evidence link and gaps.
- **Acceptance** — Sundip's product decision, John's code and control sign-off,
  defects, untested areas, exceptions, residual risks, owners and recheck dates.
  A risk entry cannot waive a mandatory failure.
- **Decision** — one explicit go or hold, named authority, scope, evidence,
  limitations, UTC time, operator and confirmed stop plan. Hold for missing
  evidence or authority. Recheck affected evidence and the decision whenever
  the artifact, environment, access scope or controls change.
- **After go** — record actual allowlist change, operator, UTC time, observed
  scope, observation log, incidents, recovery evidence and closeout decision.
