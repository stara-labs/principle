# PRI-27 managed identity discovery

Keep Google Cloud Identity Platform first in evaluation. Provider acceptance remains open. The Google run used an isolated, disposable cloud project. A separate loopback server exercised Principle-side membership checks. Integration between the two remains untested.

## Evidence

### Archived loopback prototype

On December 15, 2026 at 21:59 UTC the implementation operator ran revision
`f3b34d5f238332e30f036f5c69998d07fefadcde` with Node 20.19.4.
The [archived source](https://github.com/stara-labs/principle/blob/c980e9f5de0a62fc75244834e13a6e39d3ab6e97/tests/integration/fixtures/pri-27/proof.mjs)
is byte-identical to that prototype. It served synthetic staff on loopback and
injected suspension into its own in-memory store. It did not call the application
or an identity provider.

To replay the historical observation, use Bash and Node from a checkout
containing the archived commit.

```bash
(
  set -o pipefail
  git show c980e9f5de0a62fc75244834e13a6e39d3ab6e97:tests/integration/fixtures/pri-27/proof.mjs | node --input-type=module
)
```

For regression coverage, run `npm run test:integration` with the
[disposable database](../../engineering/testing.md#synthetic-api-database).
See [membership changes](../../../tests/integration/api/lifecycle/member.ts)
and [firm containment](../../../tests/integration/api/firm-containment.ts)
for session revocation, fresh sign-in and isolation between firms.

| Criterion | Status | Expected and observed |
| --- | --- | --- |
| Exact invited non-Google mailbox, provider password and TOTP for staff and admins | Untested | Requires receipt at a controlled mailbox, separate password and TOTP challenges, and denial before enrollment. No approved mailbox identified or message sent. |
| Internal identity and membership mapping | Untested end to end | The local fixture starts with separate records that share contact data. The Google run below checks tenant and subject separation. |
| Next protected request after suspension | Pass, prototype | Both A sessions and B initially returned 200. Presenting an A session to B returned 403. Immediately after suspension the first A request returned 403, the second A session returned 403 and B returned 200. |
| Reactivation | Pass, prototype | Both old A sessions still returned 403. The server checks membership generation on each request. |
| Cleanup | Pass, local | The harness closed its listener and asserted it was no longer listening. All fixture state was in process memory. The Google run has a separate cleanup record below. |

## Provider and application responsibilities

Evaluate one Google tenant per firm, with Principle-owned identity, membership and audit IDs. Bind credentials by tenant, configured issuer and stable subject. The invitation should expire, be single use and be consumed only after exact verified-address matching. Approve the invitation lifetime and privileged-action freshness window before implementation. Google documents tenant-scoped authentication and TOTP enrollment for verified email users. TOTP can be phished. Enabling enrollment alone does not demonstrate mandatory second-factor sign-in. [Google multi-tenancy](https://cloud.google.com/identity-platform/docs/multi-tenancy-authentication) · [Google TOTP](https://firebase.google.com/docs/auth/web/totp-mfa)

For a follow-up, use a fresh approved project, two tenants and one controlled non-Google mailbox. Exercise receipt, wrong-address rejection, password-only denial, enrollment, subsequent challenge and independent sign-ins through the supported desktop browsers. Inspect only redacted outcomes. Do not infer tenant isolation from distinct local UUIDs.

Proposed Principle sessions use opaque server-side identifiers, rotate after authentication or privilege changes, and revoke on logout. Check current firm, membership and session on every protected request. Verify idle expiry at one hour with meaningful activity only, fixed eight-hour expiry, accessible warnings, and denial after expiry. During provider outage allow only existing verifiable sessions under normal limits; fail closed when current authorization or required fresh checks are unavailable.

Still untested: session creation/rotation/logout, distributed revocation and concurrency, expiry and continuation, fresh privileged reauthentication, authorized same-firm staff reset and mandatory replacement, exceptional administrator approval, outage behavior, keyboard and screen-reader journeys, Cloud Logging/Monitoring integration and separate firm audit. SAML/OIDC migration is deferred. Do not assume passwords or enrolled MFA factors can move between vendors without reenrollment.

## Tradeoffs and decision owners

Google fits the selected cloud and documents tenant and TOTP support. Estimate pilot expense from active users, provider mix and logging usage. The proof used synthetic email/password accounts and authenticator codes. The final invoiced amount was not measured. Confirm quotas and logging retention before pilot rollout. [Google pricing](https://cloud.google.com/identity-platform/pricing)

If Google fails a mandatory check, compare Cognito with a user pool per firm against the same invitation, factor, recovery and suspension cases. Separate pools introduce per-firm configuration and a second cloud to operate. This alternative received documentation review only. Reconsider on tenant limits, reliability, customer requirements or cost. [Cognito pool isolation](https://docs.aws.amazon.com/cognito/latest/developerguide/multi-tenancy-user-pool-silo.html)

John owns the technical recommendation. Confirm an operational owner for tenant configuration, recovery and monitoring. Principal Architecture, Security and Data Integrity challenge, separate QA verification, and Technical and Security approval remain outstanding. No deployment or migration is proposed.

## Google provider run

On December 16, 2026 during the 16:00–17:59 UTC test window, the implementation operator used a new test project under the authorized organization and billing account. The runner held passwords, action codes, TOTP secrets and tokens in memory. Only redacted results are recorded.

| Check | Status | Observation |
| --- | --- | --- |
| Uninvited signup | Pass in both Google tenants | Both tenant configurations returned mandatory MFA and disabled client signup. Each tenant rejected an anonymous client password signup with the admin-only operation error. |
| Exact address verification | Pass for Google account state | For each admin-created user, lookup returned unverified. The runner requested a verification link with returnOobLink, applied the code in the matching tenant and reloaded the user. Both the exact reserved address and verified flag matched. |
| Same address in two tenants | Pass for Google user records | Separate tenant IDs and user IDs. Neither tenant resolved the other tenant’s subject in a scoped lookup. |
| Fresh TOTP sign-in | Pass in both Google tenants | After enrollment, password sign-in returned a pending MFA credential and no ID token. A fresh TOTP completed the challenge. For each ID token received directly from Google over TLS, the runner checked the project audience, expected subject, tenant and TOTP second-factor claim. A separate server-side signature verification was not exercised. |
| Invitation and mailbox ownership | Untested | No email sent. Invitation consumption, wrong-address rejection and receipt at a controlled non-Google mailbox still need an end-to-end test. |

### Reproducing the provider observations

1. In a newly authorized disposable Identity Platform project, enable tenants. Use an Identity Toolkit-restricted client API key. Create two tenants with password sign-in, disabled client signup, mandatory MFA and TOTP enabled. Read back each configuration.
2. In each tenant attempt an uninvited client signup and expect denial. Admin-create the same reserved synthetic address in each tenant. Read the initial verification state, request an in-memory verification action link, apply its code in the tenant context and check the final address and state. Look up each subject in the opposite tenant and expect no matching user.
3. Sign in with the tenant password. Call the Identity Toolkit v2 mfaEnrollment:start and mfaEnrollment:finalize operations with a display name and an authenticator code. Start a new password sign-in. Require a pending MFA credential and absence of an ID token. Finalize with a fresh TOTP and inspect the Google response for the expected subject, project audience, tenant and second-factor claim. Keep codes and tokens out of logs.
4. Before granting any Principle session, the future server must verify the ID token signature and claims, including the required second factor. Google issued a password-stage token for first enrollment even with mandatory MFA configured. Treating that token as sufficient for application access would violate the pilot requirement. Application enforcement for staff and administrators remains untested.

[Tenant-aware email action links](https://docs.cloud.google.com/identity-platform/docs/multi-tenancy-managing-tenants)

### Cleanup readback

The operator removed the synthetic users, confirmed empty user lists, removed the two tenants and confirmed an empty tenant list. The disposable client key disappeared from the active key list. Billing read back disabled after unlinking. The project then returned DELETE_REQUESTED. Google controls final purge. An earlier run used replacement test tenants within the same project after an enrollment retry; the final empty project tenant list covered those as well.
