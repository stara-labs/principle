# Operator fixtures

[Approvals](approvals.ts) and the [panel](panel.ts) exercise the same invitation
API as the browser. The [PostgreSQL integration suite](../../api/postgres.test.ts)
installs the release schema as the restricted migrator. Only its disposable
administrator provisions synthetic contacts, test grants and delivery evidence.
No separate operator database, provisioning command or schema is required.

- [Role checks, concurrent provisioning and rollback](../../api/firm-access.ts)
- [Recipient verification, retries and replacement](../../api/initial-invitation.ts)
- [Browser and authorization checks](../../api/operator-panel.ts)

Run `npm run test:integration` from the repository root.

The [sign-in fixture](identity.mjs) models the two protected staging backends
on loopback. Only the sign-in path and its descendants use the issuer.
The [browser walkthrough](../../api/operator-browser.test.mjs) submits a
verified assignment through the panel after synthetic MFA, checks the
restricted delivery receipt and attributed audit event, then signs out.
[The packaged check](../../../ops/operator-identity.sh) requires a fresh
disposable database. No identity provider or external mailbox is contacted.
