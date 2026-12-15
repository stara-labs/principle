# PRI-27 managed identity discovery

Keep Google Cloud Identity Platform first in evaluation. Provider acceptance remains open. The only executed proof was a disposable single-process authorization server. It exercises a possible Principle rule and makes no claims about the deployed app.

## Evidence

On December 15, 2026 at 21:59 UTC the implementation operator ran the fixture at revision f3b34d5f238332e30f036f5c69998d07fefadcde with Node 20.19.4 on loopback. Reproduce from the repository root with `node discovery/pri-27/proof.mjs`. The actor on each protected request is synthetic staff. The harness injects suspension directly into the membership store.

| Criterion | Status | Expected and observed |
| --- | --- | --- |
| Exact invited non-Google mailbox, provider password and TOTP for staff and admins | Untested | Requires receipt at a controlled mailbox, separate password and TOTP challenges, and denial before enrollment. No approved mailbox identified or message sent. |
| Same address in two Google tenants | Untested | Requires separate Google tenant-scoped subjects and internal identity/membership mappings. Local fixture starts with separate records that share contact data. |
| Next protected request after suspension | Pass, prototype | Both A sessions and B initially returned 200. Presenting an A session to B returned 403. Immediately after suspension the first A request returned 403, the second A session returned 403 and B returned 200. |
| Reactivation | Pass, prototype | Both old A sessions still returned 403. The server checks membership generation on each request. |
| Cleanup | Pass, local | The harness closed its listener and asserted it was no longer listening. All fixture state was in process memory. No cloud resources or provider identities were created. |

## Provider and application responsibilities

Evaluate one Google tenant per firm, with Principle-owned identity, membership and audit IDs. Bind credentials by tenant, configured issuer and stable subject. The invitation should expire, be single use and be consumed only after exact verified-address matching. Approve the invitation lifetime and privileged-action freshness window before implementation. Google documents tenant-scoped authentication and TOTP enrollment for verified email users. TOTP can be phished. Enabling enrollment alone does not demonstrate mandatory second-factor sign-in. [Google multi-tenancy](https://cloud.google.com/identity-platform/docs/multi-tenancy-authentication) · [Google TOTP](https://firebase.google.com/docs/auth/web/totp-mfa)

For a follow-up, use a fresh approved project, two tenants and one controlled non-Google mailbox. Exercise receipt, wrong-address rejection, password-only denial, enrollment, subsequent challenge and independent sign-ins through the supported desktop browsers. Inspect only redacted outcomes. Do not infer tenant isolation from distinct local UUIDs.

Proposed Principle sessions use opaque server-side identifiers, rotate after authentication or privilege changes, and revoke on logout. Check current firm, membership and session on every protected request. Verify idle expiry at one hour with meaningful activity only, fixed eight-hour expiry, accessible warnings, and denial after expiry. During provider outage allow only existing verifiable sessions under normal limits; fail closed when current authorization or required fresh checks are unavailable.

Still untested: session creation/rotation/logout, distributed revocation and concurrency, expiry and continuation, fresh privileged reauthentication, authorized same-firm staff reset and mandatory replacement, exceptional administrator approval, outage behavior, keyboard and screen-reader journeys, Cloud Logging/Monitoring integration and separate firm audit. SAML/OIDC migration is deferred. Do not assume passwords or enrolled MFA factors can move between vendors without reenrollment.

## Tradeoffs and decision owners

Google fits the selected cloud and documents tenant and TOTP support. Estimate pilot expense from active users, provider mix and logging usage. No sandbox bill was incurred by this proof. Confirm the project parent, billing account, quotas and logging retention before a live run. [Google pricing](https://cloud.google.com/identity-platform/pricing)

If Google fails a mandatory check, compare Cognito with a user pool per firm against the same invitation, factor, recovery and suspension cases. Separate pools introduce per-firm configuration and a second cloud to operate. This alternative received documentation review only. Reconsider on tenant limits, reliability, customer requirements or cost. [Cognito pool isolation](https://docs.aws.amazon.com/cognito/latest/developerguide/multi-tenancy-user-pool-silo.html)

John owns the technical recommendation. Confirm an operational owner for tenant configuration, recovery and monitoring. Principal Architecture, Security and Data Integrity challenge, separate QA verification, and Technical and Security approval remain outstanding. No deployment or migration is proposed.

## No-outreach provider check

Google documents a tenant-aware Admin SDK operation, `generateEmailVerificationLink`, that returns a verification link to the caller before any application-managed email delivery. A fresh-project runner can therefore attempt provider-side verification with a reserved synthetic address, keeping the link in process memory. In each tenant, check the initial unverified state, apply the code under that tenant, reload the account and check the verified state. Use the same synthetic address in the two tenants and verify each subject with its own tenant-aware verifier. Exercise TOTP enrollment and a new password sign-in requiring a second factor. This would measure provider behavior only. Control of an invited person's mailbox and receipt of its invitation require a separate test. [Tenant-aware email action links](https://docs.cloud.google.com/identity-platform/docs/multi-tenancy-managing-tenants)

Preflight result: blocked before provisioning. The installed Google Cloud CLI required interactive reauthentication for both organization discovery and open billing-account discovery. Neither query returned an inventory, so an approved parent and billing configuration could not be established. No project creation or Identity Platform mutation was attempted. The action-link flow, tenant isolation and TOTP remain untested against Google.
