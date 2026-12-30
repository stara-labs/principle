# Firm access and audit contracts

## Initial firm provisioning (PRI-36)

**Disabled in every environment.** Only the database-tools image ships
the [Prisma migrations](../../deploy/database/prisma/migrations/).
Installing the schema neither registers customer routes nor enables
operator access. The [initial transition](../decisions/pri-98-prisma.md)
requires a fresh pre-release development database. No old data is converted.
Any [staging cutover](../../infra/staging-app/private-db-bootstrap.md)
requires separate operator approval for the exact target. The
[disposable proof](../../tests/integration/api/PRI-40.md) uses synthetic identities
and separate database principals. The identity verifier is a source-only dependency of the opt-in activation handler.
The separate [test exercises](../decisions/pri-56-test-isolation.md)
are never application dependencies. Run `npm run test:integration` from the root.

## Persistence contract

The only application Organization store is `firm_access.organizations`.
A trusted onboarding authority must assign a stable partner UUID and independently
verify the named administrator and exact work address. The address check is
a conservative format filter, never evidence of identity or firm affiliation.
Only that authority may register approvals or retire them. Keep their IDs,
partner, predecessor, name and address immutable. There is no user-supplied
address, role, operator identity or domain authorization in the persistence layer.
Use the [internal panel](initial-onboarding.md) for operator actions.

Under READ COMMITTED, the owner-only provisioning routine uses the individual
session login and an active operator mapping. It locks the approval then the
Organization and persists the Organization, initial administrator invitation
and restricted receipt together. The receipt links to the specific approval
and records the onboarding reason, operator identity, outcome and configured
lifetime. An invitation is a pending record only. No credentials, delivery,
Membership, session, firm data access or emergency powers are created.

- After a lost response, retry the same approval. A current invitation returns
  the same IDs and original expiry. A failure rolls back all mutations. Correct
  the underlying fault and retry unchanged. Receipt errors abort the statement.
- Denials disclose no IDs. Check operator authorization and approval state.
  Never use provisioning to restore access. A consumed invitation blocks
  replay and replacement under the Organization lock.
- For expiry or an address change, the onboarding authority must reverify the
  intended recipient, retire the approval and create a fresh one naming the
  current invitation ID as predecessor. Retirement alone does not cancel it.
  Successful replacement cancels the predecessor and inserts a new row
  atomically. A stale approval cannot revive or replace a newer invitation.

## Gates before enablement

1. Establish MFA-backed individual Principle work identities and lifecycle
   controls for the named primary and backup under [PRI-28](https://linear.app/principle-tax/issue/PRI-28).
   Require explicit provisioning permission under [PRI-30](https://linear.app/principle-tax/issue/PRI-30).
   No shared connection identity, recycled role, generic staging IAP group,
   direct operator SQL shell or public endpoint. Bind the authenticated subject
   to a backend-only connection with queue and session-checked confirmation
   access. Never grant direct provisioning. Revoke mappings before retiring accounts.
2. Review a separate approval administration path, the release migration,
   owner privileges, database defaults and recovery. Keep direct provisioning
   unavailable to operator logins. For rollback disable invocation and retain evidence and IDs.
3. Qualify [PRI-52](https://linear.app/principle-tax/issue/PRI-52) protected
   audit storage. Local receipts share the transaction and owner. They cannot
   attest to rejected connections, pre-entry errors, aborts or owner tampering.
   Independently retain attempts and restrict historical verified email for
   two years per [PRI-22](https://linear.app/principle-tax/issue/PRI-22#comment-d9f8a90b-659f-4df4-ae7d-93d3ec155615).
   Qualify the full private path and obtain independent review before use.

## Protected provisioning audit (PRI-52, first review)

The [onboarding audit functions](../../deploy/database/prisma/migrations/20261222060000_audit_onboarding/migration.sql)
and [triggers](../../deploy/database/prisma/migrations/20261222200000_invariant_triggers/migration.sql)
are installed together with the schema. The [disposable test](../../tests/integration/api/audit.ts)
checks attribution and failure handling. The separate non-login audit owner
needs restricted reads for attribution and an Organization reference.
Review temporary installation privileges, default privileges and role
inheritance before use. Neither application logins nor the provisioning
owner get audit table access.

The trigger treats a success receipt as a signal. It verifies the session
operator and the invitation, approval and Organization relationship while
the command holds its locks. Each invocation has its own receipt UUID for
correlation, including replay. The protected snapshot survives operator
removal and receipt deletion. For replay, the receipt's lifetime reflects
current configuration. Original effective lifetime is the invitation's
expires_at minus issued_at.

A failed append aborts the command including its receipt. Stop issuance,
investigate and repair the writer, then retry the same approval. For rollback
disable provisioning and preserve both stores. Never bypass a failed writer.
The trigger trusts the provisioning code and its owner for emission. It cannot
prevent a privileged owner disabling it or independently attest to a rollback.

Before closing PRI-52 or enabling this path:

- Prove protected failure and denial evidence, including aborted and pre-entry
  attempts where applicable, without retaining arbitrary request values.
  Reconcile the actual PRI-55 and PRI-58 producers with stored evidence.
  Member events require immutable firm Membership ID and event-time access context.
- Implement and verify two-year core expiry including restricted event-time
  verified email, 90-day supplementary expiry (no diagnostics collected here),
  scoped incident/legal holds and documented release. Include receipt copies
  in lifecycle review. Verify recovery and reconciliation separately.
- Keep historical email out of ordinary views. Restricted access requires
  recorded, time-limited case scope and independent approval by John or Sundip,
  neither requester nor investigator, with access itself audited. No reader
  is granted here. See [PRI-29](https://linear.app/principle-tax/issue/PRI-29).

## Audit expiry and case holds (PRI-52, second review)

The [retention functions](../../deploy/database/prisma/migrations/20261222050000_audit_retention/migration.sql)
belong to the audit owner. The [disposable PostgreSQL 17 suite](../../tests/integration/api/retention.ts)
exercises them. Installation authorizes no purge job, case operator or
application route.

- `protected_audit.purge(firm)` uses the calling statement's start time
  (`statement_timestamp()`), fixed even across a lock wait. In UTC, delete
  when event time plus two calendar years is **at or before** that instant
  (February 29 becomes February 28 in a non-leap year). This includes the
  stable IDs, role and restricted verified email. Optional elapsed milliseconds
  expire after 90 UTC days from the same event time. The diagnostic inherits
  Organization and time at insertion and can survive independently. No producer
  collects it yet. Expiry takes effect on a committed run, never on a timer here.
- An external trusted authority must document an incident or legal case,
  verify the minimum evidence needed, and register one immutable target per
  Organization, case UUID, receipt UUID and tier with a named hold actor and
  finite placement deadline. Keep case narratives outside this store.
  `change_hold(firm, case_ref, receipt, evidence, operation)` accepts
  `hold` before that deadline on existing evidence. Pending assignments
  do not preserve evidence. Commit and confirm placement before relying on it.
  An active hold never times out. Only the designated release actor can
  `release` after documented authorization. Leave release_actor null until
  authorized. Preserve actor assignments once exercised. A hold confers no
  evidence access. Independent investigation approval still applies.
- Multiple cases can protect the same item. After the last release the
  next purge applies the original deadline without a grace period. A released
  assignment cannot reopen. Unused expired assignments are removed at purge.
  This draft treats release records (including hold attribution) and purge
  counts with actor and cutoff as restricted control history for two years
  from release and cutoff respectively. Confirm that treatment before use.
- Individual custodian mappings bind session login OID and name to a stable
  actor per firm. Purge also requires can_purge. Never recycle identities or
  grant table access. Only grant the required command. READ COMMITTED and
  a common per-firm transaction lock serialize hold changes and purges.
  If purge commits first, placement on removed evidence fails. A failed purge
  rolls back both tiers and its summary. Investigate before retrying. Stop
  invocation on rollback. Committed deletion requires separately verified
  recovery and reconciliation.

Before any use review authority provisioning, default privileges, case and
release controls, receipt copies, backup expiry, restore behavior, durable
failure evidence, purge scheduling and scale. This unit covers protected
audit evidence only. It does not delete PRI-36 receipts or extend holds to
other stores. Full producer and independent qualification gates remain open.

## First administrator identity (PRI-57)

[verifyFirstAdmin](../../apps/api/src/identity.ts) is a private server call. It takes a database
pool, Organization and invitation IDs, and a Google Cloud Identity Platform ID
token, and a trusted server account reader. It returns null on failure or a transient firm and invitation reference
with issuer, tenant and subject. Never log the input or expose the result as
a credential. Never resolve a person by email or subject alone.

The verifier follows [Google's ID token checks](https://firebase.google.com/docs/auth/admin/verify-id-tokens)
against the fixed Secure Token certificate endpoint. Require password sign-in
and the TOTP sign-in claim even when an authenticator is already enrolled.
After signature verification, compare the verified email exactly, without
alias, case or domain rewriting, against the current invitation and approval.
Each Organization has one trusted project and tenant pair. Never reassign a
pair or accept mappings from a caller.

Both entry points require an uncached account lookup on each attempt. Only
the trusted server supplies the reader. After validating the token and the
invitation, pass the configured project, tenant and signed subject to a
tenant-scoped provider client. Require the same account key and exact verified
email in the result, explicit enabled standing and a positive revocation cutoff
in whole Unix seconds. Use the provider's tokens-valid-after time. Reject
missing or malformed data during conversion. Compare the original authentication
time, never the refresh or issuance time. Require a fresh sign-in when both
times fall in the same second because the order is ambiguous.

Honor the three-second abort signal and stop upstream work on cancellation.
Timeout, error, missing account and denial all return null. Recheck invitation
context and token expiry after the lookup. The provider read cannot lock the
remote account through SQL commit or revoke existing sessions. Before enabling
this path, qualify provider propagation and the race between lookup and commit
under PRI-66, including revocation during activation and subsequent access.

The [invitation context](../../deploy/database/prisma/migrations/20261222080000_firm_provisioning/migration.sql)
is available only to a separately authorized login. Verification alone
needs schema usage and execute
on initial_context only. That function can reveal the invited address, so
restrict it to the trusted service. The integration test requires OpenSSL,
creates a temporary signing key in memory and substitutes the certificate
response. A synthetic reader supplies account state. No live adapter is installed.
Run `npm run test:integration` with Node 24 and local Docker.

No HTTP route, login, tenant setup, startup migration or image change enables
this path. The customer API lists jose as a development dependency. The isolated
operator image also uses it at runtime for IAP verification.
Before enablement, qualify live tenant configuration, mailbox verification,
revocation and disabled-account checks, certificate caching and rotation,
service permissions and protected failure evidence. Disable invocation and
retain mappings on rollback. [PRI-58](https://linear.app/principle-tax/issue/PRI-58)
must independently recheck current state under lock before consumption,
membership activation and session creation. This read cannot reserve an
invitation or establish continuing authorization.

## Initial Administrator activation (PRI-58)

Disabled everywhere. The [disposable exercise](../../tests/integration/api/activation.ts)
runs [activation](../../deploy/database/prisma/migrations/20261222090000_initial_activation/migration.sql)
under the access owner and records evidence through the
[protected writer](../../deploy/database/prisma/migrations/20261222060000_audit_onboarding/migration.sql).
Staff command roles have no permission to activate an administrator.
Review installation order and privileges before use.

Call `activateFirstAdmin(pool, organizationId, invitationId, idToken, readAccount)` on the
trusted server with a dedicated autocommit pool. The server verifies the token
itself. Only this service may assert verified claims to the database. Grant it
schema usage and execution of initial_context and activate only. Keep SQL
parameters, tokens, results and errors out of logs. Never accept an identity
object from the client.

Under READ COMMITTED one statement locks the approval, active Organization,
invitation, tenant mapping and any existing scoped Identity. It checks time
after locking. The exact issuer, tenant, subject and verified work address must
agree. A conflicting binding fails closed. Provisioned firms start active.
The [initial membership index](../../deploy/database/prisma/migrations/20261222023000_members_and_staff/migration.sql)
allows one initial administrator activation per Organization. Staff can
join the same firm by [separate invitation](#firm-member-acceptance-pri-41).
Consumption is terminal even if access changes.

The winner gets Organization and Membership IDs and a fresh opaque session
token after commit. Only its SHA-256 digest is stored, with initial one-hour
idle and eight-hour hard deadlines. A restricted event attributes acceptance,
activation and session creation to the Membership ID and snapshots role and
verified email. The audit owner only reads the necessary columns. The access
owner needs schema usage and execution of record_activation. A missing or
failing writer aborts activation. Existing retention and hold rules apply.

For PRI-59, null means no session to present, including replay, service failure
or an uncertain commit. Keep the response neutral. Never infer membership,
reuse a previous session or treat a lost response as permission to reissue.
Require a separate verified sign-in or support path. PRI-61 must check current
access on each protected request. PRI-51 owns expiry enforcement and warnings.
Before enablement qualify those controls, transport, revocation, recovery,
provider checks and independent failed-attempt evidence. The transaction
cannot attest to pre-entry failures or its own rollback. Disable invocation
and preserve consumed invitations and evidence on rollback.

## Protected request guard (PRI-61)

Disabled. The [disposable HTTP exercise](../../tests/integration/api/request-guard.ts)
uses the [session authority functions](../../deploy/database/prisma/migrations/20261222110000_session_authority/migration.sql)
under restricted test grants. The serving API does not install the schema
or register this route. The test
header is a fixture detail. The existing public sample is unrelated to firms.

Use [withFirmAccess](../../apps/api/src/request-guard.ts) for each protected operation. Supply a
dedicated request pool, the opaque session token, a server-selected capability,
the requested target ID and a trusted server callback.
The request role needs schema usage and execution of `request_context(bytea, text, uuid)` only
for this check. Keep session digests and raw credentials out of logs and
responses. Never accept a digest, role, Membership or Organization as proof
from the browser.

- The guard hashes the token and checks current firm, Membership and session
  together with the current role, scoped Identity and tenant mapping
  under shared row locks in a READ COMMITTED transaction. It checks expiration
  after lock waits. It never refreshes a deadline. Deactivating a firm or
  Membership invalidates the corresponding sessions in the same transaction.
  Restoring access requires fresh sign-in.
- Only the callback gets the verified Organization and Membership IDs. Use
  the supplied client for all protected work, including capability checks.
  Constrain each resource query by the verified Organization **and** the
  requested resource key. The guard cannot constrain arbitrary feature SQL.
  Each feature owns these queries, least-privilege grants and endpoint tests.
- Keep the callback short. Never end the transaction, retain the scope, make
  external calls or send a response inside it. Return null for a denial or
  missing record to roll back. Only release a result after successful commit.
  Treat null from the guard as unavailable, including an uncertain commit.
  Do not automatically replay writes. Give missing and foreign resources the
  same response and prevent caching.

### Firm containment evidence (PRI-53)

Run the [PostgreSQL integration suite](testing.md#coverage-reports) after
building the web app. The [two-firm check](../../tests/integration/api/firm-containment.ts)
uses one running HTTP server with two synthetic tenants sharing the same
Administrator and Firm Member addresses. Both firms stay in the rollout.
The server rejects a suspension prepared before cutoff and preserves the
other firm's directory access and role-specific capabilities.
Only the [disposable fixture](../../tests/integration/fixtures/access/containment.ts)
changes firm standing. The suite checks that panel and membership logins
lack direct update rights. It verifies immediate revocation, denied return
while inactive, the unaffected firm's original sessions, and fresh MFA entry
on the same memberships after standing changes back. Prior cookies stay invalid.
Authentication from before the cutoff is rejected. Entry and sign-in
receipts cover successful access only.

### Fresh authentication after firm restoration (PRI-53)

**Emergency operations stay disabled.** The
[restoration guard](../../deploy/database/prisma/migrations/20261222090000_initial_activation/migration.sql)
enforces the [PRI-30 sign-in rule](../discovery/pri-30/README.md#audit-support-and-incident-response)
on session creation. It grants no authority to change a firm's standing.

- An inactive firm cannot admit a user. A transition back to active sets a
  pending authentication cutoff. A provider can issue proof while that
  transaction waits to commit, so its update time is too early.
- Only a later transaction for the same firm and restoration can set the
  finite cutoff. The owner-only `seal_restoration` routine reads the database
  clock. It cannot change standing. A missing completion leaves new sessions
  blocked. A duplicate or older completion cannot move the boundary.
- Require verified password and TOTP with signed `auth_time` strictly later
  than that cutoff. Reject the same second. A new token issue time cannot
  replace a fresh authentication. Both return paths and both invitation
  activations check the cutoff under the firm lock. Existing membership,
  consent, delivery, expiry, revocation and protected receipt checks still apply.

The [HTTP exercise](../../tests/integration/api/firm-restoration.ts) uses
synthetic identities and owner-controlled transitions. It checks a refreshed
proof from the hold, a proof from the uncommitted restoration, inactive and
pending states, old cookies, unaffected access in another firm, and fresh MFA.
No invitation or session is created by a denial. The test uses intact pending
offers. A restore with uncertain history must still invalidate such offers.

**Before reopening a restored database**, reconcile earlier holds and
restorations independently. The schema cannot reconstruct lost events.
Use the ten-argument `activate` function with verified authentication time
and a separately reviewed execute grant. There is no fallback signature.
Keep compatible tools pinned across application rollback and repair forward.
Keep the host offline on schema, proof, clock or permission uncertainty.

**Still required for [PRI-53](https://linear.app/principle-tax/issue/PRI-53).**
There is no trusted emergency case issuer. Neither a provisioning assignment
nor a feature setting supplies a single-use, cancellable, short-lived grant
bound to a named operator, firm and action. A freeze must persist independently
of that grant. Require verified firm authorization for the specific recovery
and approval by a different authorized operator before any restoration.
Record the protected case, decision, denial or failure, session effects,
verified-contact notification and delivery outcome, and post-action review.
Follow [PRI-28](../discovery/pri-30/README.md#audit-support-and-incident-response)
and qualify those controls independently under PRI-68. No operator command,
case workflow, verified contact source or delivery channel is provided here.

### Stale restore hold (PRI-68)

The same [integration suite](testing.md#coverage-reports) runs a
[hold rehearsal](../../tests/integration/api/stale-restore.ts). The
[fixture](../../tests/integration/fixtures/access/stale-restore.ts) takes a
sealed PostgreSQL template copy before a synthetic Administrator suspension under
[the membership change routine](../../deploy/database/prisma/migrations/20261222180000_membership_actions/migration.sql)
cancels a pending invitation. It then changes Firm A's standing on the source.
The source retains the protected suspension receipt, session count, canceled
offer ID and synthetic notification outcome. These describe the membership
action only. They cannot establish emergency authority.

A separate restored database in the same disposable cluster lacks the later
receipt. With no serving host, delivery or purge, the rehearsal closes new
connections and checks the original live sessions for both firms and the
operator, both pending staff offers and a separate pending initial invitation.
The original restricted roles check each firm's entry and staff invitation
before backup and after the hold, with the same explicit firm scope. The
rehearsal verifies the same rows carry revocation or cancellation and drops
both temporary copies. Both firms remain blocked on the restore. Fresh Firm B
entry is checked only on the surviving source.

Keep [PRI-68](https://linear.app/principle-tax/issue/PRI-68) open. Platform
and Security should reconcile independent emergency, access, hold and expiry
history and record the authorized recovery decision, verified notifications
and follow-up owner in the [candidate checklist](preproduction.md#back-up-and-restore).
Link the independent rehearsal to [PRI-47](https://linear.app/principle-tax/issue/PRI-47).
Managed backup recovery, protected emergency case evidence and fresh Firm B
entry on a reopened target remain unverified.

### Read capabilities (PRI-62)

The trusted feature selects one fixed operation per handler. Never dispatch
a callback based on a capability supplied by the browser. A target selects
a resource and cannot establish authority. The guard checks the following
[PRI-30](../discovery/pri-30/README.md) rows before calling feature code.

| Capability | Required target | Current roles | Maximum fields for a future response |
| --- | --- | --- | --- |
| `read-own-profile` | Session's own membership ID | member or administrator | Own name, verified work email, role and firm |
| `read-staff-directory` | Session's own firm ID | administrator | Name, current work email, role and membership status |

All other capabilities fail closed. Neither read authorizes a write. Use a
read-only feature grant and explicit field projection. The callback remains
trusted code, so the guard cannot enforce its SQL or response shape. Sensitive
operations must stay disabled until the server verifies recent reauthentication
for the acting admin under the current firm policy. Session age is insufficient.

The [guard exercise](../../tests/integration/api/request-guard.ts)
changes a membership’s role to test member access and verifies the schema
rejects an unknown role. Synthetic response markers isolate guard behavior.
A fixture-only update tests rollback. See the
[member candidate](#firm-member-acceptance-pri-41) for endpoint coverage.

Before enablement review transport, database timeouts, lifecycle writers,
remaining role checks, expiry and continuation (PRI-51), protected audit
evidence and each actual endpoint. The triggers protect existing sessions
when active flags change. They grant no lifecycle permissions. To roll back,
disable invocation and retain revocation state.

### Session time and explicit continuation (PRI-51, review 1)

Private and disabled. Installing the functions does not enable endpoints or grant access to the serving API.
Use a dedicated autocommit pool. Only the server chooses the operation.
Supply the opaque token and the expected Membership ID. The guard verifies
that binding and current standing under the same locks as a protected read.

- `sessionTime` is for polling. Neither it nor ordinary protected reads
  change a deadline. Keep its database role limited to schema usage and
  `session_time(bytea, uuid)` execution for this operation.
- `continueSession` requires a deliberate Continue action. Keep
  `continue_session(bytea, uuid)` execution separate from polling. Never
  grant the internal `checked_session` function. After acquiring the session
  write lock the server checks current time and validity again. Only when
  idle is limiting can it reset idle to one hour from that check, capped
  at eight hours from session creation. It cannot refresh authentication.

Both return `{ remainingMs, deadline }` at the server check. Time is rounded
up to milliseconds. Offer Continue only for `idle`. For `absolute` (including
ties) require fresh sign-in at expiry. This snapshot is advisory and confers
no access. Null means unavailable, including denied or stale continuation
and uncertain commit. Suppress stale controls, never retry a write automatically
and never infer session validity from a local timer. Future transport must
prevent caching and cross-site writes and handle stale responses. The countdown,
other meaningful activity, protected refresh/expiry audit and candidate
qualification remain separate work.

### Staff invitation actor (PRI-62)

Only the PRI-40 staff invitation command may use
`staff_invitation_actor(digest, firm)` internally. Keep it and
`checked_session` inaccessible to request roles. Call in the same READ
COMMITTED transaction as the write, after any other lock waits. Use only the
returned Organization and Membership for scope and attribution. Never cache
a result or treat an earlier successful check as permission to write.
An empty result means deny. Fail closed on errors and keep responses neutral.

The [PRI-30 matrix](../discovery/pri-30/README.md) uses a valid
administrator session for staff issuance, resend and cancellation. This check supplies no evidence of
fresh authentication. It covers neither sensitive actions nor first-admin
provisioning. The read guard cannot select these operations.

### Synthetic staff invitations (PRI-40)

Disabled. The Prisma migrations separate
[invitation commands](../../deploy/database/prisma/migrations/20261222140000_staff_invitations/migration.sql),
[delivery observations](../../deploy/database/prisma/migrations/20261222150000_staff_delivery/migration.sql)
and [protected audit](../../deploy/database/prisma/migrations/20261222070000_audit_staff/migration.sql).
The issuer, observer and sender receive separate function permissions.
PRI-40 alone enables no public route, account creation or acceptance.
The [staging profile](../../infra/staging-app/README.md#managed-customer-entry) supplies a restricted sink. No customer mail is sent.

Use `issueStaffInvitation` with separate trusted autocommit pools. Only the
issuer executes `staff_action` and only the delivery observer executes
`finish_staff_send`. Neither gets table access. The command locks the firm,
waits for any outstanding observation on the address, then rechecks the
session through the PRI-62 helper before using the locked firm lifetime.
Staff offers are member-only and use the exact work address, without trimming
or case folding. The administrator identifies the intended person. Address
syntax cannot establish ownership or whether an inbox is shared.

Retain the same UUID for one logical action. After a lost response, retry with
the same administrator, firm, UUID, operation, target and exact input. A successful retry
returns the original reference, expiry and last committed delivery observation.
It never sends again, even after expiry. These are historical action results. They cannot
establish current eligibility or reverse cancellation. Null is neutral and
does not establish whether a prior commit succeeded.

- `resendStaffInvitation` takes only the target reference and a new request
  ID beyond the caller context. It uses the stored address and original expiry.
  An unresolved send blocks another resend. No operation automatically retries.
- `cancelStaffInvitation` retires a pending offer. Repeat the same request ID
  for the original acknowledgment. A canceled offer cannot be resent.
- `correctStaffInvitation` retires the original and issues a distinct offer to
  a different address under the current lifetime in one transaction. A failed
  validation or missing protected receipt leaves the original unchanged.

Each action has a server-generated audit ID distinct from the private dispatch
handle. Only the initiating call gets both. After a three-second timeout it
records uncertainty. A late positive reply on the same promise can confirm
only its original action by matching both identifiers.

For restart recovery use separate server-owned autocommit pools.

1. At synthetic acceptance the sender calls `acceptStaffHandoff` with the
   original action ID, offer reference and exact recipient. Its restricted
   function writes one timestamp on that specific unresolved attempt.
   This commit defines acceptance in the disposable sender. A missing,
   duplicate or uncertain acknowledgment returns `unknown`. Never infer a
   negative or resend from it. Neither issuer nor observer can write this marker.
2. A fresh internal observer can call `reconcileStaffSend` with the original firm
   and request UUID. It needs no dispatch handle, sender, recipient, customer
   session or supplied status. It locks that one action. Without positive
   evidence it returns the stored state. With evidence it records any missing
   initial uncertainty, then links one protected confirmation to it. An audit
   error leaves the corresponding update unapplied. Retry observation only.
3. A customer status retry still uses the original authorized command. The
   observer is never a customer lookup. Reconciliation can confirm history
   after cancellation or correction but cannot modify either offer.

No external lookup, scheduled worker, provider trust decision or manual override
is included. Fresh disposable installations only. No live upgrade is provided.

Delivery status is specific to the requested action.

- `sent` means synthetic sender acknowledgment only. It confers no access.
- `failed` requires an explicit negative result. Retain the reference for
  support and use explicit resend if still eligible.
- `unknown` covers an unfinished attempt, a timeout, lost acknowledgment or
  unavailable outcome writer. Check the same action again. If unresolved,
  escalate by reference for reconciliation. Never infer that nothing was
  sent. Do not create another action to retry delivery.

The server-generated offer reference is not a credential. Keep the internal
dispatch identifier, session material, address and sender diagnostics out of
responses and logs. Restricted staff receipts live separately because existing
onboarding evidence requires an initial-administrator reason. They cover
creation, resend, cancellation, correction, replay, expiry, neutral denial
and sender observations. The first authorized contact with an expired,
unretired offer records its original issuance ID and the observing actor.
This neither changes the deadline nor schedules a job. For denied authority,
an independent profile check attributes a valid session to its home firm
and membership only, including when a different firm was requested.
Unverifiable sessions remain unattributed. No foreign target is copied.

Preserve the original request UUID alongside the firm for internal recovery.
An offer reference alone cannot distinguish multiple resends.

Command or observation errors roll back the attempted change inside a
subtransaction. A separate protected failure writer uses the locked actor or
original restricted snapshot. This covers a rejected receipt, including a
denial writer failure. A total database outage or aborted outer transaction
cannot preserve that record. Check committed state after recovery and never
infer success from silence.

[PRI-29](../discovery/pri-29/README.md) and the existing core
retention functions govern firm-scoped staff receipts, failures and confirmations.
Each has its own two-year UTC cutoff and exact case holds. Confirmation copies
the original restricted attribution so the earlier receipt can expire.
No supplementary detail is collected. Unattributed evidence has no firm
custodian. Before enablement, establish separate authority for its retention
and holds, operational recovery during total store loss, and retention for
operational rows. Do not let a firm purge unscoped events. Disable invocation
and preserve evidence on rollback.

See the [acceptance checks](../../tests/integration/api/PRI-40.md) for
scope, reproduction and downstream link and walkthrough qualification.

### Firm Member acceptance (PRI-41)

The [member candidate](initial-onboarding.md#firm-member-entry--pri-41) adds
the [protected acceptance functions](../../deploy/database/prisma/migrations/20261222160000_staff_acceptance/migration.sql).
Keep direct table access disabled. Only test roles exercise these permissions.
The server passes an explicit firm scope to the five member-aware functions.
They evaluate the bound firm before disclosing a profile, granting member
access or committing a member session. No browser input can enable a firm.

| Principal | Operation and evidence |
| --- | --- |
| Staff issuer | `staff_delivery` resolves a valid dispatch by attempt and action. A send alone cannot activate a membership. |
| Managed verifier | `staff_context` binds the invitation to the exact firm and verified subject. `accept_staff` rechecks current binding, valid handoff, authority and time after locking. A new identity is firm-scoped. Only the same verified identity without a membership can be reused. Suspension and terminal removal cannot be reversed by a new offer. |
| Returning verifier | `sign_in_with_members` rotates only that active membership’s handles after fresh authentication. Keep the idle and absolute limits and a separate return receipt. |
| Home | `organization_entry_with_members` records protected entry. `own_profile` uses the existing locked `read-own-profile` capability and expected membership. The [repository](../../apps/api/src/database/organization.repository.ts) returns only the four approved fields. |

The protected acceptance event binds the specific invitation, firm, immutable
membership, role and verified email. Failure rolls the transition back.
Rejected database transitions use a bounded denial record. Earlier HTTP
or provider failures may produce only `staff.unconfirmed`. Keep all signals
restricted. Neither this signal nor silence can prove whether a commit occurred.
Do not log or attach links, provider payloads, credentials, addresses or form
contents. Existing restricted retention, monitoring and outage gates still apply.
