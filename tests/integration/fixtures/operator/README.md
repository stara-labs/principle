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

[Issuer HTTP fixtures](issuer-http.ts) provide local signed IAP and identity
assertions for isolated [server tests](../../../unit/operator/identity-server.test.ts).

The [sign-in fixture](identity.mjs) models the two protected staging backends
on loopback. Only the sign-in path and its descendants use the issuer.
The [browser walkthrough](../../api/operator-browser.test.mjs) rejects a
mismatched operator, sets up a first authenticator without creating a session
and requires a fresh password and authenticator challenge. The
[setup checks](../../api/operator-setup.mjs) decode the rendered canvas in memory
with an independent test-only decoder and compare its account and key to the
synthetic inputs. The fixture tests manual fallback, expiry, page exit and
confirmation failures. Set `CAPTURE_OPERATOR=setup` on the packaged check to
capture only first setup and rejected-code recovery in light and dark mode.
Captures mask both the canvas and manual key.
A returning operator submits a verified assignment,
checks the restricted delivery receipt and attributed audit event, then signs out.
[The packaged check](../../../ops/operator-identity.sh) requires a fresh
disposable database. No identity provider or external mailbox is contacted.
