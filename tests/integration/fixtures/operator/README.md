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
