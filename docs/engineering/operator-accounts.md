# Operator account release and recovery

[PRI-102](https://linear.app/principle-tax/issue/PRI-102) · [Code](../../apps/operator/accounts/README.md) · [Operator service](operator-service.md)

This is a separate staging service. The normal two-image release cannot enable it.
Existing firm invitations stay on their synthetic transport. No production profile is supported.

## Before sending an invitation

1. Pause conflicting releases. Publish and pin the reviewed database tools for the new
   source fingerprint. Apply migration 26 and verify the ledger and unchanged protected
   grants. With separate approval, run [operator-accounts.sql](../../infra/staging-admin/operator-accounts.sql)
   after issuer bootstrap with the approved owner and database OIDs. Verify the new
   login is disabled and can execute only the permission verifier and account command in the access schema. Provision its own password,
   secret version and private connection separately.
2. Verify both original panel roles, actor IDs and exact work addresses with the
   custodian. Pre-register exactly two manager records under the access owner,
   matching the existing named actors. Use the primary's verified subject and tenant
   UID with state `active`. For the backup require the approved disabled, unused,
   unverified UID with no factors or prior password. Reserve that UID with state
   `reserved` and no subject. Stop on conflicting bindings, prior use or a reassigned
   mailbox. Never match an existing provider account by email alone. No other
   invite receives a manager permission or a panel login.
3. Verify the separate staging sending domain with Resend, including SPF, DKIM and
   DMARC alignment. Disable click and open tracking. Review vendor retention and
   restrict dashboard access. Use a sending-only key for this domain. No taxpayer
   data, reset link, authenticator material or password belongs in an invitation.
4. Build the `operator-accounts` target in [the operator Dockerfile](../../apps/operator/Dockerfile).
   Route the exact `/internal/operators` path and descendants to its own private
   IAP-protected backend. Pin that backend's audience. Allow only approved work
   identities at the edge. Administrative and sign-in backends need their own
   admission decisions. Configure the backend to overwrite
   `X-Principle-Client-IP` with the verified client address, including when a header
   already exists. Check the trusted proxy path and block direct ingress. The reset
   handler fails closed without a single IP and passes it only to Google. The existing two-user IAP configuration needs an approved
   group or equivalent enrollment policy before onboarding additional staff without
   infrastructure edits. Do not give the application IAM delegation.
5. Restrict the new service identity to the intended database, its own mounted
   secret and tenant user lookup, creation, update and reset (including tenant-scoped
   `firebaseauth.users.sendEmail`). Demonstrate effective
   denial outside that tenant before use. Do not grant project-wide user management.
   Configure `OPERATOR_ENV=staging` and mount `/var/run/operator-accounts/config.json`
   with environment, project, tenantId, audience, password, resendKey and sender
   (`operators@notify.staging.principle.tax`). Keep request bodies and authorization
   headers out of logs. Qualify bounded failure alerts and rate limits.
6. Enable `OPERATOR_DIRECTORY=enabled` on the issuer and panel together only after
   qualifying the directory. Keep the primary pinned. Use `directory` for the backup
   subject in the panel configuration with the approved backup actor, email and
   login. The issuer resolves all managed identities from PostgreSQL without a
   fallback to the static list. Retain its existing bootstrap profile. Verify the
   primary can still sign in before admitting the backup.

## Staging deployment

Operators use one admin site. The account backend holds the sending key and tenant
write permissions. The panel and sign-in service never need those credentials.
The invitation recipient reaches setup under IAP before obtaining a panel session.

Use the [staging root](../../infra/staging-admin/accounts.tf). Review each plan
and stop on changes outside the approved step. Keep all existing operator inputs.
Pause and drain automatic panel releases before changing its configuration.

1. With `accounts_bootstrap=true` only, reserve the identity, empty secret and
   protected backend. Verify no workload, connector, reader or route. Read its
   numeric ID from `accounts_audience_backend_id`.
2. Separately publish the checked `operator-accounts` target to
   `staging-admin-images/operator-accounts`. Record the immutable digest and
   source. The customer, database, panel and sign-in publications cannot supply it.
   Privately assemble one version of `staging-admin-accounts-config` with the
   fields above, including the dedicated database password and restricted Resend
   key. Keep values out of plans, logs and arguments. Verify tenant permissions,
   including inherited denials outside the operator tenant.
3. Set `accounts_release` to that digest and numbered version, leaving admission
   empty. Keep Google monitoring configured and qualify the additional frontend
   target before admission. Verify private startup, exact mount, service identity, IAP-only ingress,
   proxy header replacement, denial and failure monitoring without sending mail.
4. Pin compatible panel and issuer configurations. Set `operator_directory=true`
   and review both revisions. The switch is shared but deployments are independent.
   Use `release.observed_template` only to preserve unchanged metadata. Omit it
   when changing a revision's environment or configuration. The panel ignores
   image and traffic changes here. Check the template digest for compatibility,
   then verify actual serving traffic, image, version and flags before admission. Set the protected environment
   variable `STAGING_ADMIN_DIRECTORY=enabled` and align `STAGING_ADMIN_CONFIG_VERSION`
   before resuming automatic panel releases. An unset directory pin expects
   the original panel environment with no directory flag.
5. Admit the primary first through `accounts_operators`, a separately approved
   subset of `operators`. From a clean browser sign in again with MFA, open
   **Operators** and confirm the reserved account and **Send invitation** action.
   Verify the recipient can reach the account backend for setup and the issuer
   for onward sign-in under the approved admissions. Check the intended named
   panel binding separately. A directory entry alone grants no firm privileges.
   Close account admission on failure and follow recovery below.

## Walkthrough

Open **Operators**, review the reserved address and choose **Send invitation**.
Resend acceptance means queued for delivery. Check the controlled inbox separately.
The recipient opens the fixed setup page under their Google work account, enters
the one-time code within 24 hours of issuance and creates their own password. Complete
authenticator setup within 15 minutes of a valid claim. Confirm Google’s recorded enrollment time falls inside that window. Only a fresh password and TOTP sign-in
opens a session. Confirm the named backup can reach the panel and see only assigned
firms. Verify recovery with a controlled account before real onboarding.

## Recovery

- On uncertain delivery, check status first. Explicit resend invalidates the old
  code. Never automatically retry. A late delivery cannot change a replacement.
- If tenant mutation or its acknowledgment is uncertain, the consumed invitation
  stays blocked in `claiming`. Reconcile the exact UID, address, subject, disabled
  state and factor history privately before any separately reviewed repair.
  Never resend to bypass the hold. A confirmed account with an expired setup
  window can still sign in with an authenticator added on time. Ask the recipient
  to sign in first. Reopen setup only after review and a fresh exact tenant lookup
  confirming no factor. Uncertain lookup preserves the original window. If the
  factor was added outside the window, require separate verified recovery.
- **Stop setup** withdraws an unfinished account even while Google is processing a
  request. A late reply cannot enable it. Reconcile provider and edge permissions
  separately. Withdrawn setup has no ordinary restore path.
- Reset requests invalidate current application sessions and use Google email.
  Revoke and suspension act at the application boundary. Suspension also prevents
  future session issuance. Verify provider disablement and edge removal separately
  for offboarding. Lost MFA or identity replacement requires verified recovery.
- If qualification fails, close the account route, withdraw affected access,
  preserve the audit ledger and reconcile provider state before restoring a known
  compatible revision. Do not revert to static sign-in for a suspended actor.

## Disposable evidence

Run the Chromium lane in [PR checks](../../.github/workflows/pr-checks.yml).
[The journey](../../tests/integration/api/operator-accounts.test.mjs) uses a fresh
PostgreSQL database, signed fixture identities and captured provider requests.
A browser test cannot establish live delivery, tenant IAM isolation, real
assistive technology behavior or human approval.
