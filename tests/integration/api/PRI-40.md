# PRI-40 acceptance evidence

Run `env -u API_HOST npm test` and `npm run test:integration` with Node 24
and local Docker. The latter runs the private TypeScript commands on fresh
PostgreSQL 17 via postgres.test.ts, firm-access.ts, identity.ts and request-guard.ts.
The admin API uses a disposable mail sink. No real mailbox or provider sign-in participates.

| Criterion | Required observation | Executable evidence |
| --- | --- | --- |
| Active administrator | Current same-firm administrator only. Recheck after waits. Deny staff, inactive, revoked and foreign requests neutrally. | request-guard.ts, staff-issue.ts, staff-lifecycle.ts |
| Exact intended person | Preserve exact work address. No domain access, role choice, membership or session. | staff-issue.ts, staff-restart.ts |
| Lifetime and uniqueness | Locked firm policy, one pending offer per exact address, concurrent issuance, fixed expiry, one protected expiry observation even on reissue, terminal old offer. | staff-issue.ts |
| Idempotent resend and cancel | Same offer, recipient and deadline. Single send per action even with retries. Canceled or expired offers cannot dispatch again. | staff-lifecycle.ts, staff-issue.ts |
| Correction | Retire and replace together. Preserve the original recipient and reject conflicting operations. | staff-lifecycle.ts |
| Delayed and duplicate observations | No status transfer to a replacement. No revival or deadline change. | staff-lifecycle.ts, staff-recovery.ts, staff-restart.ts |
| Failure and restart | Explicit failure, timeout, no evidence and process exit after sender acceptance. Recover only from a durable matching acknowledgment. No automatic send. | staff-issue.ts, staff-recovery.ts, staff-restart.ts |
| Protected evidence | Verified home actor snapshots even on a foreign request, bounded unattributed denials, delivery outcomes, atomic rollback and independent evidence of failed writes. | staff-issue.ts, staff-lifecycle.ts, staff-restart.ts |
| Retention | Apply two-year UTC core retention and receipt holds to scoped evidence. No raw sender, session or invitation secrets. | retention.ts, staff-restart.ts |

PRI-40 proves withdrawal at the offer boundary. A canceled reference is not
eligible for a new send or correction. No link or credential is created.
PRI-41 owns verifying the recipient and consuming a valid link, including
forwarding rejection and a race with cancellation. PRI-44 owns the candidate
walkthrough. These tests do not establish real transport or pilot readiness.

## Integrated administrator path

Build the customer app and the separate [operator panel](../../../docs/engineering/initial-onboarding.md) first. In the temporary Playwright
environment from the [local stack guide](../../../docs/engineering/testing.md#local-stack), run the following from the repository root
with the Chromium browser installed and the temporary module location set.

```sh
npm run build --workspace apps/web
npm run build:operator
INVITE_BROWSER="file://$smoke_dir/node_modules/playwright/index.mjs" npm run test:integration
```

- `admin-invites.ts` runs the [Prisma migrations](../../../deploy/database/prisma/migrations/)
  in the verified disposable cluster using a dedicated migration login.
  It checks rollback, rerun, privilege drift, two firms,
  authorized and denied HTTP requests, concurrent replay and revocation.
  The fixture supplies synthetic verifier results to the existing activation
  transaction. Only test code can supply the disposable sender.
- `invitation-page.ts` opens the built page at `/admin/invitations` with a
  secure host cookie on loopback. It uses the API and real database to check
  lost-response replay, keyboard issue, resend without extending expiry,
  cancellation, correction, failed handoff, recovery with and without durable
  evidence, and narrow forced-colors layout. Without INVITE_BROWSER the API
  and SQL cases still run. CI supplies the module in the Chromium step.

## Deployment boundary

The separate `database-tools` target carries the Prisma migrations.
The [synthetic sender acknowledgment](../fixtures/staff/handoff.ts) stays
outside the images. The [packaged test](../../ops/migration-runner.test.sh)
checks the deployed command, schema, history and rerun protections. The
[owner rehearsal](../../ops/staging-onboarding.test.sh) exercises temporary
role grants and retirement. The three dedicated staff logins have no
inherited roles or direct table access. They may execute only the scoped
functions granted by the migration.

The serving CLI supplies no invitation dependencies. Its two routes remain
unavailable. Composition requires an approved same-origin host, an existing
verified session in a Secure, HttpOnly, SameSite=Strict, Path=/ host cookie
named `__Host-principle`, dedicated database pools and a trusted sender.
The API never creates sessions. A sender acknowledgment means handoff only.
Real identity, provider evidence, recipient acceptance and live qualification
remain outside this test.
