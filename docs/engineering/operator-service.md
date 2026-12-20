# Internal operator service · PRI-84

Build from the repository root. No configuration or credentials enter the build.

```sh
docker build -f apps/operator/Dockerfile -t principle-operator:review .
node tests/ops/operator-runtime.mjs principle-operator:review
```

The [entry point](../../apps/operator/server/service.ts) runs only the internal
HTTP service. The non-root process binds Cloud Run's PORT after validating
configuration, private database connectivity and individual operator mappings.
An invalid profile, missing secret or failed prerequisite stops startup.
The [operator repository](../../apps/operator/server/database/operator.repository.ts)
loads [principal](../../apps/operator/server/database/principal.sql) and
[observer](../../apps/operator/server/database/observer.sql) SQL before opening
connections. Check each login on its own pool. Request-time identity binding,
the approval queue and issuance run as the named principal. The synthetic sink
and delivery observations run as the observer after the issue commits.
Use a TCP startup probe. The host-checked readiness route is
`/health/ready`. Serve the [panel](initial-onboarding.md) only at
`/internal/onboarding` behind the dedicated HTTPS load balancer and Google
IAP. Block direct Internet ingress and limit invocation to the IAP service
agent. Never pass credentials, cookies or assertions in URLs or logs.

## Staging profile

Set OPERATOR_ENV to `staging` and mount one pinned, staging-only Secret
Manager version at `/var/run/operator/config.json`. Its JSON fields are:

| Field | Required binding |
| --- | --- |
| environment, origin | `staging`, `https://admin.staging.principle.tax` |
| project, instance, database | `principle-staging-202611`, `principle-staging-202611:us-central1:principle-staging-app`, `principle_staging` |
| audience | `/projects/819610010044/global/backendServices/` followed by the numeric ID of the dedicated admin backend |
| delivery | `synthetic-sink`. Only exact approved addresses ending in `@example.test` may reach the restricted database test sink. No outbound mail. |
| operators | One or two individual entries with subject (Google IAP `accounts.google.com:` ID), email (verified `@stara.co` work account), actor (stable UUID), user (backend role `principle_staging_operator_primary` or `principle_staging_operator_backup`) and password |
| observerPassword | Separate credential for `principle_staging_operator_observer`. Use unique generated passwords of 24–256 printable non-space ASCII characters. |

Verify the signed IAP JWT on each protected request against Google's ES256
keys, issuer, exact audience, time bounds, subject and email. Cross-check the
binding against the actual backend principal. An upstream approved identity
service must separately record a named MFA session with its revocation and
expiry, then set the random 32-byte base64url `__Host-operator` cookie
(Secure, HttpOnly, Path=/, SameSite=Strict, no Domain). Store only its SHA-256
digest. IAP alone never creates this session. Only the upstream service may
issue it. The app has no test login, shared operator or shell fallback.

Require a compatible database-tools release through 004, protected audit,
operator role bootstrap and the staging-only test sink before activation.
Do not upgrade the shared staging database while the installed shared job
supports only 001–002. Retain the compatible migration runner through
rollback. Disable exposure first and restore the last approved immutable
service digest and pinned configuration. Preserve evidence and data.

## Production hold

Reserve `admin.principle.tax` for a separately approved production service.
There is no environment switcher. This release rejects production configuration.
Production requires its own project, identity and IAP audience, network,
database, roles, secret versions, provider, audit and release authority.
Never grant staging identities access. Qualify production delivery, MFA
issuance, revocation and controls before adding that profile. A staging
handoff proves only synthetic receipt. It does not satisfy mailbox qualification.
