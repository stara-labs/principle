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
the approval queue, recipient verification and issuance run as the named principal. The synthetic sink
and delivery observations run as the observer after the issue commits.
Use a TCP startup probe. The host-checked readiness route is
`/health/ready`. Serve the [panel](initial-onboarding.md) at
`/internal/onboarding` and `/internal/features` behind the dedicated HTTPS load balancer and Google
IAP. Block direct Internet ingress and limit invocation to the IAP service
agent. Never pass credentials, cookies or assertions in URLs or logs.

## Firm features

Open **Firm features** from the operator panel. Choose the assigned firm and
verify its stable ID. Select **Enable** or **Disable**, check the effect, choose
a reason and confirm. Review the refreshed status. If another operator changed
it or the response was lost, refresh before making a new decision.

| Feature | Effect |
| --- | --- |
| Staff invitations | Controls invitation reads and commands. Existing offers keep their deadlines. |
| Member sign-in | Controls staff acceptance, member sign-in and profile access. Administrator entry stays available. |
| Membership management | Controls the directory and membership changes independently of member sign-in. Existing suspensions stay in force. |

The [feature routines](../../deploy/database/prisma/migrations/20261222120000_firm_features/migration.sql)
run against the environment’s own database. The Prisma baseline starts
with releases off and no operator assignments. Installing it does not
authorize the panel or make protected routes available.
Engineering must align the protected host's `managed: true` settings and
registered routes with the environment's approved `feature_releases`.
Withdrawal masks saved choices. Check them before releasing again.
The home principal needs execute on `organization_features(bytea,text[])`.
Only approved named principals with a separate `feature_operators` assignment
use `panel_features` and `panel_set_feature`. No table grants, customer access
or release controls belong to an operator.

Changes apply on the next protected request. They never revoke a session or
change a membership. For access removal use the membership workflow. The
[availability standard](standards.md#feature-availability-and-authorization)
covers future features. These changes require separate release approval.

## Staging profile

Set OPERATOR_ENV to `staging` and mount one pinned, staging-only Secret
Manager version at `/var/run/operator/config.json`. Its JSON fields are:

| Field | Required binding |
| --- | --- |
| environment, origin | `staging`, `https://admin.staging.principle.tax` |
| project, instance, database | `principle-staging-202611`, `principle-staging-202611:us-central1:principle-staging-prisma`, `principle_staging` |
| audience | `/projects/819610010044/global/backendServices/` followed by the numeric ID of the dedicated admin backend |
| delivery | `synthetic-sink`. Only exact approved addresses ending in `@example.test` may reach the restricted database test sink. No outbound mail. |
| operators | One or two individual entries with subject (Google IAP `accounts.google.com:` ID), email (verified `@stara.co` work account), actor (stable UUID), user (backend role `principle_staging_operator_primary` or `principle_staging_operator_backup`) and password |
| observerPassword | Separate credential for `principle_staging_operator_observer`. Use unique generated passwords of 24–256 printable non-space ASCII characters. |

The two staging slots have the same possible capabilities. Each requires
its own approved binding and grants. The panel checks every configured
login before listening. An incomplete second binding stops startup for
both. Follow the [second operator rollout](../../infra/staging-admin/README.md#second-named-operator)
before adding it to the serving profile.

Verify the signed IAP JWT on each protected request against Google's ES256
keys, issuer, exact audience, time bounds, subject and email. Cross-check the
binding against the actual backend principal. An upstream approved identity
service must separately record a named MFA session with its revocation and
expiry, then set the random 32-byte base64url `__Host-operator` cookie
(Secure, HttpOnly, Path=/, SameSite=Strict, no Domain). Store only its SHA-256
digest. IAP alone never creates this session. Only the upstream service may
issue it. The app has no test login, shared operator or shell fallback.

Require the [Prisma baseline](../decisions/pri-98-prisma.md), protected
audit, operator role bootstrap and the staging-only test sink before
activation. The first [staging cutover](../../infra/staging-app/private-db-bootstrap.md)
requires separate operator approval of the exact development target.
Do not apply this baseline over the previous database or copy its data.

For recovery, disable exposure first. Preserve evidence and data. Keep the
compatible tools digest pinned. Restore only an approved service digest
verified with the current schema and still-valid pinned credentials.

## Production hold

Reserve `admin.principle.tax` for a separately approved production service.
There is no environment switcher. This release rejects production configuration.
Production requires its own project, identity and IAP audience, network,
database, roles, secret versions, provider, audit and release authority.
Never grant staging identities access. Qualify production delivery, MFA
issuance, revocation and controls before adding that profile. A staging
handoff proves only synthetic receipt. It does not satisfy mailbox qualification.

## Operator sign-in

The [identity service](../../apps/operator/identity/README.md) is a separate
build and listener. The panel workflow deploys only the panel. The
[staging infrastructure](../../infra/staging-admin/README.md) can pin the
issuer independently after its isolated IAP backend is prepared. Keep the
issuer off until its database, account lookup scope and configuration are
verified. Build and verify its image separately.

```sh
docker build -f apps/operator/Dockerfile --target operator-identity -t principle-identity:review .
node tests/ops/operator-identity-runtime.mjs principle-identity:review
```

1. **Database.** Use compatible tools for the [Prisma migration](../../deploy/database/prisma/migrations/20261223040000_operator_identity/migration.sql).
   Before migration 21, verify [standing migrator access](../../infra/staging-app/private-db-bootstrap.md#configure-migration-access-once)
   and the [reviewed tools digest](../../infra/staging-app/README.md#independent-migration-image-pri-84).
   An installed baseline needs no repeat bootstrap or temporary owner window
   for the upgrade. Verify the ledger, catalog, readiness and protected sample.
   Earlier tools reject the longer ledger. Never point them back at an upgraded database.
   After the disabled panel bootstrap, [issuer setup](../../infra/staging-admin/operator-issuer.sql)
   separately creates a passwordless NOLOGIN role with usage and execute on
   just the two entry points. Check both grants before activating any login.
2. **Named identities.** Use a dedicated staging Identity Platform tenant with
   password and mandatory TOTP. Verify each approved operator’s work email.
   For an account without an enrolled factor, follow
   [first authenticator](#first-authenticator) before panel access. Keep self-service registration, customer
   accounts and shared logins out of this path. Verify the signed UID,
   tenant, factor ID, current enrollment and account revocation response
   against the [tenant account lookup](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/projects.tenants.accounts/lookup).
   Validate the scope of `firebaseauth.users.get` on the issuer identity
   before granting it. If access would extend beyond the approved population,
   resolve that boundary before deployment. The panel needs no such permission.
3. **Configuration.** Use a separate service account and pin a separate
   secret version at `/var/run/operator-identity/config.json`. With
   `OPERATOR_ENV=staging`, set the same environment, origin, project, instance
   and database as the panel. Use the sign-in backend's own IAP `audience`,
   dedicated `tenantId`, browser `apiKey` restricted to Identity Toolkit and
   the admin origin, and only the `issuerPassword`. Each entry in `operators`
   contains the panel's exact `subject`, `email`, `actor` and `user`, plus its
   bound tenant `uid`. The browser gets only its own email, tenant ID,
   public client key and any active setup deadline. The issuer cannot read the panel's secret.
4. **Protected routing.** Route exactly `/internal/sign-in` and its descendants
   to the issuer behind IAP on the same admin origin. Keep the panel on its
   own protected backend. Check both signed audiences, the same approved IAP
   subject and email, private connectivity, no direct ingress and no alternate
   host before opening access. Never log assertions, tokens, bodies, cookies
   or request URLs containing credentials. Use a TCP startup probe.
5. **Walkthrough.** At `/internal/sign-in`, verify the named address, enter the
   password and then the authenticator code. Check the approved queue and
   sign out. The five-minute limit starts at authentication. A lost response
   requires fresh sign-in. The browser never refreshes a token. Verify that
   a revoked session cannot reopen the panel. Account standing is checked at
   issuance. Sign-in proof must postdate both the previous MFA and any
   subsequent sign-out. The same second is ambiguous and fails closed.
   For immediate withdrawal also revoke the database session and
   remove IAP access. Confirm protected receipt retention and recovery before
   enablement. The transaction records decisions after actor binding.
   Pre-binding and provider denials and rolled-back writes have no durable
   receipt here. Qualify [failure monitoring](../../infra/staging-admin/README.md#operator-failure-monitoring)
   and the [synthetic approval workflow](../../infra/staging-admin/README.md#synthetic-firm-approvals)
   before admission.
   No assignment or firm approval is created by signing in.

To isolate an incident, pause panel releases and keep bootstrap and releases
configured. Set `accounts_operators = []` and `operators = []` together. Confirm
effective denial on every IAP backend, including inherited access, and revoke
operator sessions. Preserve the ledger and audit evidence. While isolated,
pin a known-good issuer image and a compatible, still-valid configuration
version. Never restore suspect credentials. Requalify all affected services before
admitting anyone. Withdrawing the route itself requires a separate reviewed
routing change. Clearing a release or disabling bootstrap can plan resource
deletion, including a protected service.

### First authenticator

Setup is off by default. Only one named operator per revision can have a
setup deadline. The other operator keeps ordinary MFA sign-in. Setup
cannot reset a lost authenticator or add another one.

1. Before opening access, approve the exact IAP subject, verified work email,
   tenant UID and database actor. Establish the password privately. Keep
   self-service signup and deletion off. Verify `enableEmailLinkSignin=false`
   on the [operator tenant](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v2/projects.tenants).
   Firebase’s [password provider ID](https://firebase.google.com/docs/reference/js/auth.emailauthprovider)
   also covers email links. Confirm the account is new and has no factors.
   A current account read cannot establish prior enrollment history. Handle
   a lost or removed factor through approved recovery.
   Obtain approval for [Google’s enrollment notification](https://firebase.google.com/docs/reference/js/auth.multifactoruser#multifactoruserenroll)
   to the operator. The synthetic invitation sink does not intercept it.
2. With release approval, pin the optional `setupExpiresAt` on that operator
   in the **issuer** profile only. Use integer UTC Unix seconds. Setup opens
   15 minutes before this fixed deadline. Reloads and cold starts cannot extend
   it. The [staging edge](../../infra/staging-admin/README.md#protected-sign-in-release)
   admits the same named IAP users to both backends. Keep each new user
   off both lists until the services and intake are qualified and access
   is separately approved. After policy changes propagate, verify effective
   access for the named operator on both IAP backends before announcing
   readiness. Verify that IAP alone cannot open the panel.
3. At `/internal/sign-in`, check the locked address and enter the password.
   Set the device clock to automatic. In the authenticator app, scan the QR
   code or add a time-based account with the newest setup key. Enter it
   exactly as displayed, without spaces or padding. Both methods use the
   same key for the named staging account. Confirm the current six-digit
   code once. Never record the QR code, setup key, codes or tokens.
   The issuer rechecks the signed IAP binding, verified password proof,
   deadline and current account before both Google enrollment calls.
   The browser clears both setup methods by the earliest of the setup deadline,
   five-minute password limit or Google’s deadline. For a confirmed rejection,
   follow the on-screen guidance. A rejection alone cannot identify a bad
   code. If confirmation is uncertain, start over to check current enrollment.
   Never replay confirmation or collect provider error details. Stop and
   check with the identity owner on an unexpected factor or notification.
4. Confirm a single expected TOTP enrollment with the identity owner. Remove
   the setup deadline on the next approved configuration pin. Require fresh
   password and TOTP sign-in using a new code. Verify Google returns
   [the factor ID and enrollment timestamp](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/MfaEnrollment).
   Missing timestamps and authentication in or before the enrollment second
   fail closed. Confirm a revoked session stays revoked. Keep firm assignments
   withheld during the first sign-in check. When closing access, allow the
   policy changes to propagate and verify effective denial on both IAP
   backends, including inherited grants.

The issuer controls Principle’s flow and session issuance. Google controls its
enrollment API. A browser key restriction cannot enforce the operator window
on Google. Two checks cannot serialize concurrent provider writes. Protect
initial credentials and qualify the provider’s concurrent enrollment behavior.
Multiple factors block sign-in. For an unexpected account change, isolate the
operator and revoke access before recovery. A rollback to the previous issuer
requires a compatible profile without `setupExpiresAt` and leaves the enrolled
factor in place.

The [disposable browser check](../../tests/ops/operator-identity.sh) pairs two
loopback servers and a fresh PostgreSQL 17 cluster with intercepted Google
responses and locally signed assertions. It cannot qualify the live tenant,
enrollment, IAM, IAP routing, or human acceptance.
