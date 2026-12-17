# Provision the synthetic firm

This SQL command is for a disposable PostgreSQL 17 cluster only. It is absent
from the application image, startup migrations, seed and HTTP routes. Do not
install it on a shared, customer or staging cluster. The single approved
request is `synthetic-firm-01` with configuration `synthetic-only` and reason
`synthetic-onboarding`. It creates no Membership, invitation or data grant.

Run `npm run test:integration` from the repository root with Node 24 and local
Docker for the complete disposable exercise. The fixture uses separate
authenticated connections and destroys the cluster afterwards.

## Operator procedure

A fixture administrator creates a fresh `principle_synthetic` database and
runs `provision.sql` once as a dedicated non-login owner with CREATE on that
database and no inherited privileges. Leave default PostgreSQL privileges
unchanged. Installation is atomic. It authorizes nobody.

Only for a named, approved synthetic operator with an individual, unprivileged
login, the administrator runs the following using the assigned stable actor
UUID and login as psql variables. Never share, recycle or pool that login.

```sql
BEGIN;
INSERT INTO provisioning.operators (login_oid, actor_id)
VALUES (quote_ident(:'login')::regrole, :'actor_id'::uuid);
GRANT USAGE ON SCHEMA provisioning TO :"login";
GRANT EXECUTE ON FUNCTION provisioning.provision_synthetic() TO :"login";
COMMIT;
```

As that login, run in autocommit at READ COMMITTED and wait for completion:

```sql
SELECT * FROM provisioning.provision_synthetic();
```

Only `created` or `replayed` with an Organization UUID indicate success.
On `denied`, stop and have the administrator check authorization. On `failed`
or a database error, correct the fixture failure and retry the same command.
After a lost response, retry unchanged. Never drop or reseed to fix a retry.
To withdraw authorization, delete the operator mapping and revoke EXECUTE and
schema USAGE before retiring the login. To undo the exercise, discard only
the disposable cluster.

## PRI-52 handoff

The local receipt records event UUID, time, authenticated login OID, mapped
actor UUID when known, action, source, request key, approved configuration,
reason, outcome and committed Organization UUID where applicable. The request
key correlates retries. The Organization UUID is the resource ID. Keep that
reference and the atomic write when integrating the protected audit writer.

This is not the authoritative audit store. SQL permission failures before
entry, client rollbacks, cancellations and unavailable receipt storage cannot
be durably recorded by this transaction. A failed receipt prevents creation.
Independent failure capture, retention, holds and protected access remain
outside this fixture. No pilot exposure is authorized.

## Initial Administrator invitation (PRI-56)

The same disposable exercise continues with the Organization UUID returned
by `provision_synthetic()`. Run `npm run test:integration` to exercise both
steps. This simulates the pre-activation phase only. There is no customer
identity, Membership, session, acceptance credential, network send or
operator MFA integration.

In that database only, install `first-admin.sql` once as the same non-login
owner. Existing operator mappings do not confer either invitation action.
The fixture administrator grants the approved actions to the individually
mapped login (omit any action that was not approved):

```sql
BEGIN;
GRANT EXECUTE ON FUNCTION provisioning.first_admin(text,uuid,text,uuid) TO :"login";
INSERT INTO provisioning.invitation_permissions (login_oid, action)
VALUES (quote_ident(:'login')::regrole, 'issue'),
       (quote_ident(:'login')::regrole, 'cancel');
COMMIT;
```

Delete the corresponding permission rows to revoke individual actions.
Removing the operator mapping also removes both permissions. Revoke EXECUTE
when retiring the login.

As that operator, use autocommit at READ COMMITTED. Set the psql variable
`org` to the returned UUID. Save the returned `invitation_id` as `prior`
before cancelling. Only these two exact synthetic addresses are eligible.

```sql
SELECT * FROM provisioning.first_admin('issue', :'org', 'alex.lee@firm.example', NULL);
-- Only for an explicit replacement:
SELECT * FROM provisioning.first_admin('cancel', :'org', NULL, :'prior');
SELECT * FROM provisioning.first_admin('issue', :'org', 'sam.chen@firm.example', :'prior');
```

- `issued` means one new offer and one capture in the private test table.
  `replayed` returns the same ID without another capture or lifetime extension.
  The Organization's fixture setting defaults to 10 minutes, accepts 5–60,
  and is read only at creation. Operators cannot set it.
- For `delivery_failed`, repair the test sink and repeat the exact issue call.
  `delivered` confirms capture of the existing offer. For a lost issue
  response or statement error, retry unchanged after resolving the cause.
- `expired` prevents delivery. Explicitly cancel and reissue even for the
  same recipient. After `cancelled`, name that cancelled ID on the replacement.
  Each predecessor permits one successor. Old retries cannot reopen offers.
- On `denied`, stop. Have the fixture administrator check permissions,
  Organization, exact address and predecessor against committed receipts,
  including after a lost cancellation response. Never edit a recipient.

The invitation and delivery receipts correlate through the invitation UUID.
They contain no address, token or exception detail. Receipt failure aborts
the statement. The PRI-52 limits above also apply here. Discard the disposable
cluster to undo this exercise.
