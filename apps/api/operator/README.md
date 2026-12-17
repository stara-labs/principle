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
