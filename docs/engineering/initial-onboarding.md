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
