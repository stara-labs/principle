# Initial administrator onboarding

See [firm access and audit contracts](firm-access-and-audit.md) for persistence, identity and evidence requirements.

## Internal operator panel · PRI-36 and PRI-84

Use **First administrator invitations** at `/internal/onboarding` on the
dedicated internal host. The panel is disabled pending qualification.
Operators need a named Principle account, MFA and provisioning permission.
They receive no shell, database credentials, firm membership or record access.

1. Sign in through the internal identity host. Review your assigned firm,
   named administrator and exact verified work address. Only current
   allowlisted approvals appear. Stop if any detail differs.
2. Confirm the address, existing-contact verification and initial onboarding
   reason. Choose **Create firm and invite administrator** once. The operation
   binds the invitation to the stable firm ID and records a protected receipt.
3. Use **Check status** after interruption. Review the firm ID, expiry,
   delivery state and support reference. Accepted means handoff only.
   An unknown result stays unconfirmed until the trusted adapter reconciles
   the original attempt. Refresh never sends. A repeat submission for the
   same approval cannot dispatch twice.
4. For failure, unresolved delivery, expiry or a changed recipient, request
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
to a restricted service connection. Its only provisioning permissions are
the assigned queue and session-checked confirmation. A separate trusted
observer records delivery. Neither the viewer nor firm sign-in is accepted.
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
enabling the listener. There is no provisioning executable or deployed
operator service. The database tools
retain schema installation only. The identity host, database owners and
delivery adapter remain privileged trust boundaries. Restrict and monitor
their access independently.

The [tooling-only migration](../../deploy/database/migrations/004-initial-delivery.sql)
requires explicit `node src/migrate.ts migrate-onboarding` in the database-tools
image with the [003 prerequisites](../../tests/integration/api/PRI-40.md).
It installs 003 first when needed. Default installations remain at 002.
Keep the upgraded tools for reruns and fixes. Do not run a shared job
against an upgraded database. Follow the [rollback and restore gates](../decisions/pri-40-migration-runner.md#changes-and-recovery).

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
