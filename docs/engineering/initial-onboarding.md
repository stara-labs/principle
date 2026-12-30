# Firm onboarding

See [firm access and audit contracts](firm-access-and-audit.md) for persistence, identity and evidence requirements.

## Internal operator panel · PRI-36 and PRI-84

Use **First administrator invitations** at `/internal/onboarding` on the
dedicated internal host. Access depends on the environment and your assigned permissions.
Operators need a named Principle account, MFA and provisioning permission.
They receive no shell, database credentials, firm membership or record access.

For a staging walkthrough, sign in and check the **Staging** banner and select **New firm** if
[delegated](../../infra/staging-admin/README.md#optional-panel-created-test-requests).
Use a unique fictional name such as Cedar Ledger. Check the generated
`test-admin.cedar-ledger@example.test` contact and choose **Add to queue**.
This queues a 24-hour request. Use the preview as the simulated contact for
the steps below. No real mail is sent. After an interruption, check the
queue before retrying. Names are reserved even after expiry or retirement.
Use another fictional name for a new exercise.

After issuance, save the firm ID. **Firm features** requires an independent
assignment for each firm and a released capability. Creating a test firm
grants neither. This walkthrough does not qualify real contact checks.

1. Sign in through the internal identity host. Review your assigned firm,
   named administrator and exact work address. Only current
   allowlisted approvals appear. Stop if any detail differs.
2. For a pending [synthetic assignment](../../infra/staging-admin/README.md#synthetic-firm-approvals),
   verify the recipient through the existing firm contact. Type the exact
   address, confirm the check and choose **Record verification**. No
   invitation is sent. If interrupted, use **Check status**. Stop if the
   assignment is missing or the result is unclear.
3. Review **Recipient verified**, the firm and the initial onboarding reason.
   Enter the address again and confirm the effect. Choose
   **Create firm and invite administrator** once. The operation
   binds the invitation to the stable firm ID and records a protected receipt.
4. Use **Check status** after interruption. Review the firm ID, expiry,
   delivery state and support reference. Accepted means handoff only.
   An unknown result stays unconfirmed until the trusted adapter reconciles
   the original attempt. Refresh never sends. A repeat submission for the
   same approval cannot dispatch twice.
5. For failure, unresolved delivery, expiry or a changed recipient, request
   fresh verification through the existing Principle onboarding contact.
   An authorized operator must verify the recipient. Contact alone cannot
   authorize reissue. The onboarding authority retires the prior approval
   and assigns a new approval for the replacement. Confirm the new assignment
   and choose **Cancel and reissue invitation**. The prior link stays invalid.
   After activation follow [PRI-28](https://linear.app/principle-tax/issue/PRI-28).

### Host and evidence

The [isolated server](../../apps/operator/server/operator-panel.ts) checks the
host-only credential against a current, individually bound MFA session and
the provisioning allowlist for each request. Only the trusted identity
service may establish or revoke sessions. The backend maps each principal
to a restricted service connection for the assigned queue, recording
verification and session-checked issuance. Either named staging operator
can separately receive the optional grant to queue a new fictional firm. A separate
trusted observer records delivery. Neither the viewer nor firm sign-in is accepted.
No general provisioning grant or session writer ships with the panel.

Build the internal UI separately with `npm run build:operator`.
The [browser exercise](../../tests/integration/api/operator-panel.ts) uses
the [browser-enabled integration command](../../tests/integration/api/PRI-40.md#integrated-administrator-path)
with disposable PostgreSQL, synthetic sessions and a mail sink.
The customer and database images carry neither the operator UI nor its
handler. The [isolated artifact build](../../apps/operator/Dockerfile)
builds a standalone non-root service and a separately inspectable web
bundle. Only the shared style tokens and font license cross from the customer
web tree. Follow the [deployment contract](operator-service.md) before
deploying the service. There is no provisioning executable. The database tools install the schema and can seed
a synthetic sample. They cannot issue an invitation. The identity host,
database owners and delivery adapter remain privileged trust boundaries.
Restrict and monitor their access independently.

The [Prisma baseline](../decisions/pri-98-prisma.md) installs the
[operator routines](../../deploy/database/prisma/migrations/20261222100000_operator_panel/migration.sql)
with the rest of the schema. The dedicated database-tools image runs the
migration. The first [staging cutover](../../infra/staging-app/private-db-bootstrap.md)
requires separate operator approval for the exact pre-release development
target. Use a fresh database without importing prior data. Keep the customer
and operator hosts offline until the schema, roles and selected images are
verified together.

Protected delivery observations reference the original provisioning receipt,
inherit its retention and holds, and preserve the verification reference and
lifetime. A failed receipt aborts the mutation. Database denials and rolled-back operations use restricted source events.
HTTP rejection signals are bounded and require a restricted host sink. Failed database writes may leave no receipt.
Escalate unavailable evidence before any replacement. See the
[permission matrix](../discovery/pri-30/README.md) and [audit model](../discovery/pri-29/README.md).
Real MFA binding, evidence intake, sender integration, delivery monitoring,
and candidate qualification remain unverified. No operator or provider is
configured by this change.

## Verified administrator · PRI-45, PRI-57 and PRI-58

The [candidate server](../../apps/api/src/onboarding.ts) binds the
[HTTP handler](../../apps/api/src/initial-activation.ts) to a restricted
activation pool, an independent entry pool, staff invitation dependencies
and [Google Identity Platform](../../apps/api/src/managed-identity.ts).
The host supplies the fixed project, a restricted public browser API key and
a short-lived OAuth token source limited to scoped account lookup. Token
acquisition and lookup share one three-second account deadline. The host
must pass the supplied abort signal through to the token request and stop
work on cancellation. Verify this with the actual provider before enablement.

Keep service credentials and user tokens out of URLs. The image includes
the customer handlers. Only protected staging startup registers them.

The upstream identity owner must pre-provision the intended account, verify
mailbox ownership and support password setup. Disable public signup and use
a separate tenant with mandatory TOTP per firm. Confirm tenant identifiers
are opaque. The tenant hint is for routing only. The server independently
resolves the expected tenant, issuer and exact email from the committed offer.
No tenant, email or provider claim from the browser selects the database
principal. Stop on missing or ambiguous current account fields. Keep the
browser key restricted to the intended origin and Identity Toolkit.

The browser talks directly to Google's [password](https://cloud.google.com/identity-platform/docs/reference/rest/v1/accounts/signInWithPassword)
and [MFA](https://cloud.google.com/identity-platform/docs/reference/rest/v2/accounts.mfaSignIn/finalize)
interfaces. A password-only result may begin setup. After enrollment the
recipient signs in again and completes a separate challenge. Principle
receives only the final ID token. Never capture the setup key or a filled
form. The [disposable test](../../tests/integration/api/initial-activation.ts)
intercepts Google requests and uses an ephemeral signing certificate.
Mailbox ownership, key restrictions and effective provider behavior remain
unqualified.

The trusted sender builds `/activate#<firm>/<invitation>/<tenant>` from the committed
offer and its provisioned tenant. The fragment is removed on entry. It is a locator only. After managed
sign-in the server checks exact email, current standing, tenant and TOTP before
returning the firm name. The explicit accept action rechecks identity and
uses the [activation repository](../../apps/api/src/database/activation.repository.ts)
to read the exact invitation before and after the account lookup. A separate
autocommit call runs the locked activation transaction. The [label function](../../deploy/database/prisma/migrations/20261222080000_firm_provisioning/migration.sql)
is restricted to the trusted verifier in the exercise.

Only a confirmed commit sets the Secure, HttpOnly, host-only, SameSite=Strict
cookie. Neither response body nor persistent browser storage holds the handle.
The server emits bounded outcome signals. Activation success has a protected
receipt. After a lost reply, start fresh sign-in. If that fails, ask the
existing contact for help. Never retry acceptance automatically. No ordinary support impersonation or
manual session issue is permitted. A denied or failed attempt supplies no
firm name. Retain the existing PRI-38 recovery and PRI-52 audit follow-up for
durable failure evidence, production monitoring and operator recovery.

Run the [browser-enabled integration command](../../tests/integration/api/PRI-40.md#integrated-administrator-path)
for the actual HTTP, PostgreSQL and keyboard journey. The sink is synthetic.
The disposable exercise leaves provider MFA enrollment, current-account
propagation, secure host behavior and the candidate checks below open.

## Interrupted setup and return · PRI-38

The composed host serves `/sign-in`. Provide the tenant code through the
established onboarding contact. It selects the managed challenge only. A
fresh password and TOTP proof must still match the current provider record
and locked active membership in that exact firm. The administrator-only
path uses [sign_in](../../deploy/database/prisma/migrations/20261222130000_firm_entry/migration.sql) through
the restricted verifier.
The migration grants no verifier login. Keep the host disabled pending approval.

The [verifier repository](../../apps/api/src/database/activation.repository.ts)
requires exactly one confirmed membership before returning a new handle.
The [home repository](../../apps/api/src/database/organization.repository.ts)
checks the firm, member, label and permitted role for entry. Only a
single positive database confirmation ends a session through logout.

One browser exercise interrupts the protected writer before commit and
drops the HTTP reply. Expect a neutral setup message, no membership,
session or success receipt, an unused offer and `activation.unconfirmed`.
A fresh sign-in fails safely and directs the user to verified help. Confirm
current state before supporting a retry or replacement. Never ask for codes.

Repeat after commit with the reply and cookie withheld. Expect the same
message, one activation request, membership and protected activation receipt,
and `activation.committed`. Sign in again explicitly. The browser first
retires any presented session. Require an authentication later than all
prior starts and revocations, including same-second ambiguity. Successful
return rotates this membership’s other sessions, records a separate protected
sign-in in the same transaction and opens the correct organization. Test
the old handle, idle warning, keyboard Continue, fixed cap and logout.
Receipt failure rolls rotation back. Repeat both cases on the approved
candidate without disabling its audit writer. Use a controlled test boundary
and restricted evidence. Operational callbacks alone cannot prove commit.


The activation transaction locks the handoff on consumption so late failure cannot pass
the earlier label check and commit access.

## Organization home · PRI-37

On confirmed activation, the browser replaces the invitation page with
`/organization`. The shell contains no firm data. The [entry handler](../../apps/api/src/organization.ts)
uses only the host cookie to resolve the administrator through the existing
locked session guard. [The entry function](../../deploy/database/prisma/migrations/20261222130000_firm_entry/migration.sql)
uses the approved name tied to that membership’s original invitation.
A failed protected entry receipt prevents disclosure. The new event uses
the existing core retention, hold and restricted historical-email controls.
The browser receives the role, label, scope IDs and `capabilities.inviteMembers`.
No session handle enters JavaScript. The [protected host](../../apps/api/src/onboarding.ts)
must explicitly enable organization entry. In the disposable rehearsal only South
can invite. An excluded administrator can still use home and sign out. The panel
reuses PRI-40 and the server independently enforces
[availability and authorization](standards.md#feature-availability-and-authorization)
on direct requests. For a restricted rollout, the [invitation routine](../../deploy/database/prisma/migrations/20261222140000_staff_invitations/migration.sql) checks the verified session’s
firm and records excluded list requests in protected history before any offer
read. The issuer keeps one executable invitation read function. Only the access
owner can call its internal helper. Keep the upgraded schema and compatible
tools during rollback. Withdraw protected routes first.
Only use a server compatible with the installed schema and rollout rules.
The standalone staff page is disabled in this host. An unconfirmed resend
keeps its request ID across panel toggles until resolved or dismissed.

Repeat the browser command above with fresh PostgreSQL 17. Follow the prompts
by keyboard using synthetic data only. Confirm the approved name, role and
wrong-firm guidance, open help, invite a synthetic Firm Member, then sign
out with another tab open.
Check the old cookie, Back and refresh. Inspect entry receipts using only
the disposable owner. The test also interrupts receipt storage and checks
that restoring a revoked membership cannot renew its session.

* PRI-38 covers fresh sign-in, accessible support and verified recovery.
  Explicit sign-out
  can retire the presented cookie even after a failed initial entry read. Help uses the established onboarding
  contact. There is no self-service override.
* PRI-51 supplies the countdown, read-only time checks and idle-only Continue.
  A failed read removes protected content. A lost continuation result triggers
  a fresh read. Explicit sign-out revokes the presented session and clears
  its cookie on confirmation. An uncertain reply leaves a sign-out retry.
* PRI-52 protects successful provisioning, activation, return and entry. Denial and
  logout signals here are bounded callbacks. Durable monitoring, failure
  attribution and retention operations still require qualification.
* Under PRI-32 and PRI-44, internal reviewers run an uncoached walkthrough
  on the exact candidate with two synthetic firms and a fresh invitation to
  a non-Google work mailbox. Check administrator and member entry, return
  sign-in and recovery using a keyboard and a real screen reader in a
  supported desktop browser.
* PRI-66 independently verifies access controls on that same candidate.
  PRI-42 requires explicit human release authorization before external
  exposure. Collect design partner feedback only during separately
  authorized onboarding. Preflight requires no partner participation.

The customer image packages the handlers and assets, without migration
tools or migrations. The [protected staging profile](../../infra/staging-app/README.md#managed-customer-entry)
checks its dedicated logins before registering routes. Ordinary startup leaves them off.
Installing the schema does not register entry routes or provision a user account.

Run the [disposable rehearsal and internal qualification walkthrough](qualification.md) before candidate review.

## Firm Member entry · PRI-41

**Disabled by default.** The [protected candidate](../../apps/api/src/onboarding.ts)
uses the [staff acceptance routines](../../deploy/database/prisma/migrations/20261222160000_staff_acceptance/migration.sql)
with separate verifier and home connections. Only the disposable test composes the full journey.
The default listener does not register `/join` or the member APIs.

Engineering owns the temporary `memberEntry` rollout for PRI-41. For one
synthetic firm set `features: { organization: true, memberEntry: [firm] }`.
Add `staffInvitations: [firm]` and separate issuer, observer and sender
adapters to issue new links. The two rollouts are independent. Disabling
issuance need not lock out existing members. An invitation outside the
entry rollout keeps the original sender contract without a join link.

The verifier and home functions receive the server’s explicit scope.
They check the actual firm on verification, activation, return, entry and
profile reads. The browser sees only the verified action booleans.
Administrators retain ordinary entry outside the rollout. Withdraw a firm
and restart to disable new member entry and profile access. Apply the
separate session revocation policy for an immediate cutoff. Retire this
setting only after all-firm acceptance and rollback review.

1. The administrator sends through **Invite a Firm Member**. The
   [issuer](../../apps/api/src/database/staff-invitations.repository.ts)
   resolves the tenant, firm and invitation from the committed, unobserved
   dispatch. Only the trusted sender receives the link as its fourth
   argument. Resend retains the original deadline. A missing row on refresh
   cannot confirm cancellation. Check the response to the exact cancellation
   request. If acceptance won, cancellation cannot remove access.
2. The recipient opens `/join`. The browser removes the routing fragment
   and uses the existing managed password and authenticator flow. The
   [verifier](../../apps/api/src/identity.ts) checks the signature, issuer,
   project, tenant, subject, exact verified work email, completed TOTP and
   current account standing. It checks the offer before and after provider
   lookup. Only then does the page show the firm name and proposed role.
3. For this disposable exercise, enter a synthetic **Display name**.
   Check that the guidance says firm administrators can see the name,
   then choose **Accept invitation**.
   The name is profile data and confers no authority. The server verifies
   again. The locked transition consumes one live offer and commits a single
   Firm Member membership, session and protected receipt together. The
   candidate sets the same secure cookie as administrator entry only on a
   confirmed commit. Lost replies require fresh sign-in. Never resubmit
   automatically. If the invitation can’t be used, ask the firm administrator
   for a new one. Never forward the link or share a sign-in code.
4. On the firm page, check the firm name, **Firm Member** role, profile
   guidance and warning against entering client information.
   **View your profile** asks the server for the signed-in member’s current
   name, verified email, role and firm. The membership header must
   match the session. The profile heading receives focus. **Back to
   organization** removes the details and restores focus. Administrators
   retain their own profile and invitation actions. Staff have no directory
   or invitation management access. The server enforces these boundaries.

The shared screens give profile and privacy guidance. For a synthetic pilot,
the [candidate walkthrough](qualification.md) still requires separate
[`synthetic-notice` evidence](../../tests/ops/onboarding-evidence.mjs).
The client-information warning alone does not satisfy that check. Keep
the pilot closed until reviewers verify the notice on the exact candidate.

### Member verification and rollback

The [browser-enabled PostgreSQL exercise](../../tests/integration/api/PRI-40.md#integrated-administrator-path)
covers the disposable identity and mail flow. Check both cancellation orders
and compare the administrator’s message with the committed invitation,
membership, session and receipt. Verify first use, replay, separate identities
across firms, rejected suspension and removal, an unchanged administrator
and two distinct Firm Members. See the [access contract](firm-access-and-audit.md#firm-member-acceptance-pri-41)
for the permission and evidence boundaries.

This path reuses the [pinned Stara Product System](standards.md#design-and-frontend)
and Principle’s existing entry and home styles. The light and dark
[rendered specimens](https://github.com/stara-labs/stara-product-system/blob/60f949e21d0fbe82dbdda5801715dbe1172e7b1b/reference/components.html)
and local Chromium showed 28px primary actions with 12px labels and 32px
fields with 13px input text. The shared action uses 10px inline padding
from the [written spec](https://github.com/stara-labs/stara-product-system/blob/60f949e21d0fbe82dbdda5801715dbe1172e7b1b/standards/ELEMENT_SPECIFICATIONS.md#buttons).
The rendered action uses 8px. This discrepancy remains open for Design.

Before exposure, require independent verification, [candidate qualification](qualification.md),
real managed-provider and mailbox checks, assistive technology evidence
and human approval. For rollback disable the member composition, stop
dispatching links and follow authorized session revocation. Retain the Prisma migration
history, compatible tools, consumed offers and protected history. Follow the
[forward repair and restore rules](../decisions/pri-98-prisma.md).

## Staff access changes (PRI-39)

Engineering owns the default-off `membershipManagement` rollout for PRI-39.
The [protected candidate](../../apps/api/src/onboarding.ts) requires organization
entry, the [membership routines](../../deploy/database/prisma/migrations/20261222180000_membership_actions/migration.sql) and restricted roles,
separate manager and observer pools and a trusted firm notification adapter.
The protected staging profile uses a committed audit sink for notices.
External notification qualification remains separate. The default listener leaves these routes off.

For a synthetic firm set
`features: { organization: true, membershipManagement: [firm] }`.
Withdrawing invitations or new member entry does not disable offboarding.
An active administrator who joined through a staff invitation can still
sign in and open the firm if the initial administrator is suspended. This
holds even with both optional entry and management settings off. Ordinary
members cannot enter while member entry is off.
Only a verified administrator in an included firm receives
`capabilities.manageMembers: true`. The database checks the session's
actual firm on every directory read, change and replay. It records a scoped
denial for an excluded actor before looking up any target.

1. As a current Organization Administrator, choose **Manage staff access**.
   Review the exact name, current work email, role and status. Staff, other
   firms and operators cannot use this action. You cannot change your own
   standing. Changing another administrator requires your own fresh managed
   password and authenticator verification under the locked firm policy.
2. **Suspend** or **Remove from firm** closes every session for that membership
   and cancels only its outstanding offers. If acceptance committed first,
   the accepted member retains access. Otherwise acceptance fails. The
   administrator count cannot fall below one. Removal is terminal.
3. **Reactivate** restores the same suspended membership only after explicit
   role confirmation. If the address changed, obtain approved verification
   before proceeding. Refresh after any change. Require fresh sign-in and
   MFA. Prior sessions and canceled invitations stay invalid.
4. The next protected request on a known, otherwise current cut-off session
   clears its cookie and returns to sign-in with firm administrator guidance.
   An unknown handle or outage cannot establish access loss. For a lost
   change reply, refresh the staff list before acting. Never retry blindly.

The [transaction](../../deploy/database/prisma/migrations/20261222180000_membership_actions/migration.sql)
serializes with invitation acceptance. It requires protected evidence before
commit. A failure rolls back the transition, sessions, offers and command
record. A confirmed replay reports a historical acknowledgment only. After
an administrator change the server requests one firm notice by opaque
reference. Missing evidence, including process loss after commit, means
unknown delivery. A failed or unconfirmed notice does not restore access.
Monitor bounded `membership.*` outcomes. Escalate failed or missing notices
through the approved restricted process and reconcile against the protected
receipt before considering any further delivery. Never send account details,
tokens or invitation links to support.

Run the [onboarding rehearsal](../../tests/ops/onboarding-rehearsal.sh)
with a clean revision and local Playwright. Its
[browser exercise](../../tests/integration/api/membership-page.ts) uses
separate signed-in contexts, synthetic provider responses and disposable
PostgreSQL. Compare included and excluded administrator homes, then withdraw
access while a confirmation is open. The stale change and fresh directory
read must both fail without ending the affected member’s session.
Set `MEMBERSHIP_CAPTURES` to an empty directory outside the checkout to recapture [review images](evidence/pri-39/). The same pinned
Stara reference above yields 44px rows, 13px/16px names, 12px/15px supporting
text and a 3px gap. The written 10px button padding and 32px destructive
action height take provisional precedence over the rendered 8px and 28px.
Design confirmation remains open.

Before enablement qualify current managed identity, the approved firm channel,
dispatch recovery, assistive technology and independent candidate review.
Role changes, policy editing and exceptional recovery are separate controls.
For rollback omit the setting and restart. Keep every cutoff, receipt
and the Prisma migration history intact. Retire the switch only after full rollout
approval and rollback review. Keep per-request authorization in place.
