# PRI-40 acceptance evidence

Run `env -u API_HOST npm test` and `npm run test:integration` with Node 24
and local Docker. The latter runs the private TypeScript commands on fresh
PostgreSQL 17 via postgres.test.ts, firm-access.ts, identity.ts and request-guard.ts.
No mailbox, recipient sign-in or application route participates.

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
