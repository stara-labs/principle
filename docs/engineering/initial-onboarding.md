# Initial administrator onboarding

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
exports a browser bundle and a server factory. Only the shared style tokens
and font license cross from the customer web tree. A dedicated internal
identity host must provide authenticated connections, the trusted adapter
and the internal origin, then bind the listener. There is no standalone
provisioning executable or deployed operator service. The database tools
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
