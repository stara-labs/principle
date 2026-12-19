# Initial administrator onboarding

## Operator command · PRI-36

The [operator entry point](../../scripts/operator/initial-invitation.ts) is a
restricted server command. There is no public route or work-account login
implementation. The [disposable exercise](../../tests/integration/api/initial-invitation.ts)
uses synthetic approvals, individual PostgreSQL logins and an in-memory mail sink.
Run `npm run test:integration` on Node 24 with local Docker. The integration
suite verifies its PostgreSQL 17 container before supplying any principals.

1. A trusted authority must bind an allowlisted partner and exact named
   recipient to an immutable approval. Record the named operator's MFA,
   verification of the recipient through the existing contact, evidence
   reference, firm name and authorization window. A contact request alone
   is insufficient. Only the disposable owner supplies these records here.
2. Run `issueInitial` with the individual operator connection, separate
   observer, trusted handoff adapter and approval ID. Grant the operator only
   schema usage and execution of `issue_initial`. The adapter alone may
   execute `observe_initial`. Neither principal can grant membership.
   Keep the unwrapped provisioning function unavailable to them.
3. The command creates or reuses one offer. Only the first committed result
   can dispatch the exact stored address. The sender receives the firm and
   invitation references for the recipient handoff. Neither grants access.
   Do not log addresses, links, action keys, tokens or adapter responses.
4. Retry a lost command response with the same approval. A null result
   can mean denial or incomplete work. Check restricted evidence before
   taking further action. An unknown receipt remains unknown until the
   trusted adapter reconciles the same attempt via `observeInitial`.
   Accepted means sender handoff only. Never send automatically on retry.
5. For a failed handoff, an unrecoverable unknown, expiry or a recipient
   change, reverify through the existing onboarding contact. Retire the
   approval and register a new one referencing the prior invitation. This
   invalidates old acceptance before atomic cancellation and replacement.
   After activation use the separately authorized recovery path in
   [PRI-28](https://linear.app/principle-tax/issue/PRI-28).

The [tooling-only migration](../../deploy/database/migrations/004-initial-delivery.sql)
requires explicit `node src/migrate.ts migrate-onboarding` in the database-tools
image with the [003 prerequisites](../../tests/integration/api/PRI-40.md).
It installs 003 first when needed. Default installations remain at 002.
Keep the upgraded tools for reruns and fixes. Do not run a shared job
against an upgraded database. Follow the [rollback and restore gates](../decisions/pri-40-migration-runner.md#changes-and-recovery).

Protected delivery observations reference the original provisioning receipt,
inherit its retention and holds, and preserve the verification reference and
lifetime. A failed receipt aborts the mutation. Denials and rolled-back commands
use restricted source events. Failed database writes may leave no receipt.
Escalate unavailable evidence before any replacement. See the
[permission matrix](../discovery/pri-30/README.md) and [audit model](../discovery/pri-29/README.md).
Real MFA binding, evidence intake, sender integration, delivery monitoring,
and candidate qualification remain unverified. No operator or provider is
configured by this change.

## Verified administrator · PRI-45, PRI-57 and PRI-58

The [disposable host](../../tests/integration/api/initial-activation.ts)
composes the [HTTP handler](../../apps/api/src/initial-activation.ts) with
the existing verifier and a dedicated activation pool. Only this test
host provides the managed sign-in callback, in-memory signing certificate,
tenant mapping and current-account reader. No production identity SDK or
real account is configured. The serving CLI omits these routes and
the Docker image excludes the verifier and handler. The browser bundle
contains the inactive screen.

The trusted sender builds `/activate#<firm>/<invitation>` from the committed
offer. The fragment is removed on entry. It is a locator only. After managed
sign-in the server checks exact email, current standing, tenant and TOTP before
returning the firm name. The explicit accept action rechecks identity and
calls the locked activation transaction. The [005 label function](../../deploy/database/migrations/005-initial-confirmation.sql)
is restricted to the trusted verifier in the exercise. The same opt-in
onboarding command now installs through 006. The ordinary job stays at 002.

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

The host must supply fresh sign-in and dispose of ended sessions before launch.
Migration 005 locks the handoff on consumption so late failure cannot pass
the earlier label check and commit access.

## Organization home · PRI-37

On confirmed activation, the browser replaces the invitation page with
`/organization`. The shell contains no firm data. The [entry handler](../../apps/api/src/organization.ts)
uses only the host cookie to resolve the administrator through the existing
locked session guard. [Migration 006](../../deploy/database/migrations/006-organization-entry.sql)
uses the approved name tied to that membership’s original invitation.
A failed protected entry receipt prevents disclosure. The new event uses
the existing core retention, hold and restricted historical-email controls.
The browser receives the role, label and scope IDs. No session handle enters
JavaScript. The invitation panel reuses PRI-40 and rejects a different firm.
The standalone staff page is disabled in this host. An unconfirmed resend
keeps its request ID across panel toggles until resolved or dismissed.

Repeat the browser command above with fresh PostgreSQL 17. Follow the prompts
by keyboard. Confirm the approved name, role and synthetic boundary, open
help, invite a synthetic Firm Member, then sign out with another tab open.
Check the old cookie, Back and refresh. Inspect entry receipts using only
the disposable owner. The test also interrupts receipt storage and checks
that restoring a revoked membership cannot renew its session.

* PRI-38 covers fresh sign-in, accessible support and verified recovery.
  The host still needs an approved sign-in destination. Explicit sign-out
  can retire the presented cookie even after a failed initial entry read. Help uses the established onboarding
  contact. There is no self-service override.
* PRI-51 supplies the countdown, read-only time checks and idle-only Continue.
  A failed read removes protected content. A lost continuation result triggers
  a fresh read. Explicit sign-out revokes the presented session and clears
  its cookie on confirmation. An uncertain reply leaves a sign-out retry.
* PRI-52 protects successful provisioning, activation and entry. Denial and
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

Only the loopback test supplies a dedicated entry login and the optional
handlers. The serving image includes inactive browser assets, excludes the
entry handler and carries only migrations 001–002. The dedicated database
tools image includes 003–006. No serving routes or live grants are enabled.
