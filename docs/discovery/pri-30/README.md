# Firm access permissions for 0.1.0

Review draft for [PRI-30](https://linear.app/principle-tax/issue/PRI-30).
Use the [Product–Engineering Contract §§4–10](https://linear.app/principle-tax/document/010-product-engineering-contract-5edbf96b0b6d)
with the [December 16 decisions](https://linear.app/principle-tax/issue/PRI-22#comment-d9f8a90b-659f-4df4-ae7d-93d3ec155615).
Those decisions resolve the earlier questions about timing, self-actions,
directory fields, reset confirmation and first-admin reissue. This document
grants no access and records no implementation, release or control approval.

## How to apply each row

- **Deny by default on the server.** For customer requests derive the firm,
  identity and membership from the verified session. Recheck active firm,
  active membership, current role and resource ownership. Browser IDs only
  select targets. Fail closed if checks are unavailable. Recheck mutations
  under transaction locks so a concurrent change cannot bypass the rule.
- **Member** includes an active Organization Administrator using ordinary
  Firm Member capabilities in the same firm. **Admin** requires that current
  administrator role. Neither job title nor shared email confers authority.
  No client, engagement, document or evidence permissions follow from entry.
- **Fresh** requires the acting admin to reauthenticate within the firm's
  current window. If missing or stale, stop, reauthenticate and check again.
  Other member and admin rows use the valid session unless stated otherwise.
  **Operator** requires a named individual Principle work account with MFA
  and authority for the specific action. No standing customer membership.
- **Denials** leave protected state unchanged. Give actionable guidance only
  for ordinary permission failures in an authorized firm. Unknown, foreign
  and invalid resources or invitations get the same neutral response.
  For known loss of membership, return to sign-in with “You no longer have
  access to this firm. Contact your firm administrator if you think this is
  a mistake.” Keep unknown-account paths neutral.
- **Evidence** below names the event or check to inspect. For material actions
  and denials record actor, firm, immutable IDs, action, resource class, outcome,
  UTC time, source, correlation and reason where known. Preserve event-time role
  and verified email only in restricted history. Keep credentials, factors,
  tokens and invitation links out of evidence. Follow [PRI-29](../pri-29/README.md)
  for two-year core retention, 90-day diagnostics and scoped holds.

## Before firm access

Under [PRI-23](https://linear.app/principle-tax/issue/PRI-23) and
[PRI-41](https://linear.app/principle-tax/issue/PRI-41), each firm-scoped
identity has at most one membership. Create a new identity for a new firm
or reuse a verified identity only within its own firm. Check membership
state atomically at acceptance, even if the invitation was valid at issue.
Race two valid acceptance attempts for the same identity. Only one may activate a membership
and start a session. Test a new invitation against each existing state.
An active member gets no duplicate activation, a suspended member must use
reactivation, and removal is terminal even with a fresh invitation. No denied
attempt may change the existing membership or issue a session.

| Actor and operation | Allow and recovery | Denial to test | Evidence |
| --- | --- | --- | --- |
| Operator provisions firm | Approved allowlist entry and reason. Retry returns the same firm ID. | Concurrent retry creates no duplicate. Reject customer or unapproved firm. | Provisioning outcome and replay |
| Operator issues first admin invitation | Approved named work email for that firm before initial activation. Retry idempotently. | No second initial admin, membership on issue or operator entry. | Issuance and delivery outcome |
| Operator reissues expired first invitation | Use the existing Principle onboarding contact. An authorized Principle operator verifies the intended recipient before reissue. Email verification and MFA still apply. | Contact alone cannot authorize reissue. Reject unverified requests. Never reissue after activation. The old link stays invalid and replacement grants no access. | Operator ID, recipient verification outcome and reissue result |
| Unauthenticated person opens invitation | Offer verification only. Direct unusable links to the firm admin or existing first-admin onboarding contact. | No public signup, account lookup or firm session from a link. | Invalid attempt and expiry |
| Invitee verifies identity and enrolls MFA | Managed authentication, exact verified work email and required second factor. Retry incomplete enrollment. | Reject forwarded links, domain-only matches, mismatched identities and provider failure. | Verification, enrollment and failures |
| Verified invitee accepts first admin offer | Recheck current firm, approval, pending unexpired invitation and exact scoped identity together. Activate one initial admin before creating a session. | Race two accepts. Only one succeeds. Failed activation leaves no consumption or session. | Acceptance, activation and session outcome |
| Verified invitee accepts staff offer | Apply the atomic checks above for the intended Firm Member. For an unusable link, contact the firm admin. | Deny duplicate activation, suspension bypass, rehire by new invitation, canceled, expired or replayed offers, foreign identity reuse and role substitution. | Acceptance, membership, replay and failure |

## Signed-in access

| Actor and operation | Allow and recovery | Denial to test | Evidence |
| --- | --- | --- | --- |
| Returning user signs in | Managed authentication and MFA plus active firm and membership. Start a new scoped session. | Authentication alone cannot overcome suspension, freeze or unavailable authorization. | Authentication and session creation |
| Member enters landing page | Show only the verified firm's pilot experience. | Same email in a second firm grants no access there. | Entry context and isolation denial |
| Member reads profile | Own name, verified work email, role and firm only. | Reject another profile by direct ID. | Field check and denial |
| Member checks session | Own session context only. Sign in again after expiry. | No other session details or bearer material. | Invalid use |
| Member continues session | Meaningful activity before one hour idle and eight hours from sign-in. Continue resets idle only. | Polling cannot refresh. Continue never overrides hard expiry or revocation. | Refresh and expiry |
| Admin reauthenticates | Verify the acting admin through managed authentication in the current firm. Retry if unsuccessful. | Reject another actor's proof. A session refresh alone never counts as fresh authentication. | Reauthentication outcome |
| Member signs out | Invalidate own session. New access needs new sign-in. | Replay fails. A supplied foreign ID cannot end another user's session. | Logout, revocation and invalid use |

## Admin reads, settings and invitations

Use the existing settings when checking freshness. Each setting defaults
independently to 10 minutes. For every admin operation here and below, also test a direct Firm Member
request and a foreign resource through the same server entry point.

| Admin operation | Allow and recovery | Denial to test | Evidence |
| --- | --- | --- | --- |
| Read firm settings | Own firm identity and pilot settings. | No other firm or general configuration access. | Scope check and denial |
| Set invitation lifetime | Fresh, 5–60 minutes. Correct invalid value and retry. | Reject 4 or 61. Leave freshness unchanged. | Setting change and outcome |
| Set reauthentication window | Fresh, 1–10 minutes. | Reject 0 or 11. A proposed longer window cannot authorize its own change. | Setting change and outcome |
| Read staff directory | Name, current work email, role and membership status only. | No sign-in history, MFA details or historical email. | Returned fields and denial |
| Read pending invitations | Recipient email, invitation status and expiry only. | No token, link or extra recipient information. | Returned fields and denial |
| Invite staff | One pending Firm Member offer per intended exact work email in the firm. On delivery failure, check status, retry safely or escalate by error reference. | Reject duplicate live offer and admin role injection. Delivery failure grants no access. | Create, send and failure |
| Resend | Retry the same pending offer idempotently for its original recipient. | No recipient edit, duplicate offer or revival of a terminal offer. | Resend and delivery outcome |
| Cancel | Cancel a pending offer idempotently. Issue a new offer to change recipient. | A canceled link fails. Concurrent acceptance and cancellation yield one consistent outcome. | Cancellation and race result |

## Membership, role and factor changes

Apply [PRI-24](https://linear.app/principle-tax/issue/PRI-24) to every change.
Keep the membership ID and history. Admins cannot demote, suspend or remove
themselves. Another admin must act. Check the last active admin in the same
transaction as the change, including concurrent attempts. Notify the firm via
its approved channel for administrator privilege changes. Routine changes need
no second approval. A sole admin may grant a backup admin before stepping down.

| Actor or admin operation | Allow and recovery | Denial to test | Evidence |
| --- | --- | --- | --- |
| Grant admin | Fresh, active member. Apply current role on subsequent requests. | Deny stale proof or suspended target. | Actor, prior/new role and notification |
| Demote admin | Fresh, another active admin. Keep ordinary member rights. | Concurrent demotions cannot leave zero active admins. Prior privileges stop. | Role change and notification |
| Suspend | Active target. Fresh for admin target. Revoke sessions and cancel only that issuer's pending offers in this firm. | Next request fails. Other issuers and accepted memberships survive. | Suspension, cutoff, cancellations and applicable notification |
| Reactivate | Suspended only. Explicitly confirm role. Fresh to restore admin privileges. Require new sign-in and MFA without a new invitation. | Reject removed target, implicit role restoration and old sessions. | Reactivation, role and applicable notification |
| Remove | Active or suspended target. Fresh for admin target. Apply suspension cutoff and cancellation rules. Preserve terminal record. | No rehire, reactivation, old link or session revival. | Deactivation, cutoff, cancellations and applicable notification |
| Initiate staff MFA reset | Fresh. Confirm staff name and work email. Explain firm sign-out and replacement requirement. Revoke affected membership sessions. | No self-reset, admin reset or cross-firm cutoff. | Confirmation, reset and revocation |
| Affected staff member replaces factor | Complete required managed enrollment and fresh authentication before entry. Retry through approved recovery. | No access with incomplete replacement. Prior sessions stay revoked. | Enrollment and authentication outcome |

## Audit, support and incident response

Follow [PRI-28](https://linear.app/principle-tax/issue/PRI-28). One authorized
operator can freeze a firm immediately. **Unfreeze and exceptional admin
recovery** require both of the following before restoring access, even after hours.

1. Verify an authorized firm representative through a pre-established independent
   channel and record their authorization for this firm and specific action.
   Verifying the representative's identity alone is insufficient.
2. Record independent approval from a different authorized Principle operator
   who did not initiate the action. Without both approvals, keep the freeze
   or recovery hold in place. Require fresh sign-in and MFA after restoration.

Bind each emergency grant to one case, operator, firm and action. Authority ends
on first use, cancellation or short expiry, whichever comes first. Reject replay,
canceled or expired grants and scope changes. Require new authorization for
any retry after termination or change of scope. Grant expiry never lifts a freeze or revives sessions.

After each freeze, unfreeze or exceptional recovery, promptly notify a verified
firm representative of the case reference, firm, change, time and next step.
Use the independent channel if compromise is suspected. Record notification
time, channel and delivery outcome, including failure. Review every case
against its authorization, action, result and audit trail.

| Actor and operation | Allow and recovery | Denial to test | Evidence |
| --- | --- | --- | --- |
| Admin reads firm history | Redacted same-firm events. Resolve immutable membership IDs to current display names. | No historical email fallback, restricted details, edits or deletion. | Attribution after rename/removal and denial |
| Independent approver grants investigation | Approver is neither requester nor investigator. Specify case, purpose, firm, evidence, reader, start and expiry. | Reject self-approval or missing bounds. | Case and approval |
| Named investigator reads restricted history | Only approved evidence within that grant. Request fresh approval after expiry. | Wrong reader, purpose, scope or time fails. No customer browsing. | Every read and denial |
| Operator provides support | Guidance, service health and redacted diagnostics by error reference. Escalate locked-out admins. | No impersonation, credential collection, firm browsing or ordinary admin MFA reset. | Support action and outcome |
| Operator freezes one firm | One authorized operator, incident reason, immediate session invalidation including admins. Preserve memberships and records. | Next request fails. No other firm affected, no automatic thaw even if notification fails. | Freeze, reason, cutoff, notification delivery outcome and case review |
| Operator unfreezes | Exceptional recovery only. Keep frozen pending verification and approval. | Deny same-operator approval, reused or expired grants and old sessions. | Case, approvals, action, notification and review |
| Operator restores admin access exceptionally | Exceptional recovery for the specific locked-out admin. Keep pending if unavailable. | Reject contact alone, a canceled grant or approval for a different case or action. | Case, approvals, action, notification and review |

## Verification and sign-off

Start from the [request guard tests](../../../tests/integration/api/request-guard.ts)
and [activation tests](../../../tests/integration/api/activation.ts). These cover
parts of the private flow. Each feature must prove its own rows. Independent QA
should repeat the allowed and denied cases against one candidate with two
synthetic firms, including the same email in both. Check response disclosure,
persisted state, session effects and audit outcomes. Record candidate, verifier,
observations and gaps under [PRI-66](https://linear.app/principle-tax/issue/PRI-66)
and [PRI-67](https://linear.app/principle-tax/issue/PRI-67).

Sundip Patel owns Product acceptance. John Lozano owns Engineering approval and
final code and control sign-off. Independent Security/Assurance must challenge
and approve the matrix. Record each review in PRI-30 before treating it as approved.
