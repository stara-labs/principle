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
onboarding command now installs through 005. The ordinary job stays at 002.

Only a confirmed commit sets the Secure, HttpOnly, host-only, SameSite=Strict
cookie. Neither response body nor persistent browser storage holds the handle.
The server emits bounded outcome signals. Activation success has a protected
receipt. A lost reply requires reconciliation through the existing contact,
without automatic acceptance retry. No ordinary support impersonation or
manual session issue is permitted. A denied or failed attempt supplies no
firm name. Retain the existing PRI-38 recovery and PRI-52 audit follow-up for
durable failure evidence, production monitoring and operator recovery.

Run the [browser-enabled integration command](../../tests/integration/api/PRI-40.md#integrated-administrator-path)
for the actual HTTP, PostgreSQL and keyboard journey. The sink is synthetic.
Repeat on the same approved candidate under PRI-44/66 for real provider
MFA enrollment, current-account propagation, secure host behavior,
non-Google delivery, assistive technology and uncoached usability.

This test ends at setup confirmation. Workspace landing belongs to PRI-37.
A lost activation response requires fresh sign-in without repeating acceptance.
The host must supply fresh sign-in and dispose of ended sessions before launch.
Migration 005 locks the handoff on consumption so late failure cannot pass
the earlier label check and commit access.
