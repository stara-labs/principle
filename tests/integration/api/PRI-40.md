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

- `admin-invites.ts` starts with version 003 in the verified disposable cluster
  and upgrades through 008 and [009](../../../docs/engineering/database.md#member-upgrade-and-recovery)
  with separate logins. It checks rollback, rerun, privilege drift, two firms,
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

The shared service and job image includes the inactive invitation server
modules and built web UI. It contains 001 and 002 SQL only. The separate
`database-tools` target carries all ten [003 inputs](../../../deploy/database/migrations/003-staff-invitations/)
and no serving implementation. The [synthetic sender acknowledgment](../fixtures/staff/handoff.ts)
stays outside both images. Use the [packaged proof](../../../docs/decisions/pri-40-migration-runner.md#disposable-proof)
to check the default job, staff opt-in, modified input rejection and rerun.
Version 003 requires explicit `migrate-staff`. Its digest covers the expanded
SQL, including the transaction bodies of the nine SQL fragments. Freeze
those files with this version and apply future changes as new migrations.
The two NOLOGIN owners need database CREATE and the migration login must
be authorized to SET ROLE to each. The three dedicated staff logins get
schema usage and only the named functions in 003 at that version. The
009 upgrade adds `staff_delivery` for the issuer only. They must have no role
memberships or special privileges. The [staging owner rule](../../../infra/staging-app/private-db-bootstrap.md#staff-login-administration)
limits who may administer those logins. No runtime role setup occurs here.
After installation reruns check the longer ledger and effective privileges.
The shared job refuses an installed 003. Before any live use, separately
approve and verify a dedicated migration image and job contract. Keep the
003-capable tooling for rollback and roll the service back independently. Rehearse restore
before any destructive change.

The serving CLI supplies no invitation dependencies. Its two routes remain
unavailable. Composition requires an approved same-origin host, an existing
verified session in a Secure, HttpOnly, SameSite=Strict, Path=/ host cookie
named `__Host-principle`, dedicated database pools and a trusted sender.
The API never creates sessions. A sender acknowledgment means handoff only.
Real identity, provider evidence, recipient acceptance and live qualification
remain outside this test.
