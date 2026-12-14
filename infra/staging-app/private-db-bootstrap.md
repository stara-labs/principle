# Bootstrap the private staging database

Scope: synthetic staging only. This procedure does not deploy the app, route the protected
hostname, or change production. Keep public database IPv4 and the Cloud SQL Data API disabled.

## Verify the administration path before applying

1. Prefer an existing approved client on the isolated staging VPC. Otherwise use a
   short-lived VM on that subnet, with no external IP, OS Login, and an auto-deleted
   boot disk. Use a unique administration target and allow TCP 22 only from
   [IAP's documented TCP forwarding range][iap] to that target. Do not add a
   network-wide SSH rule, a public IP, Cloud NAT, or a project-wide operator role.
   Verify effective rules, including inherited rules. Scope tunnel and OS Login
   access to the designated operator and this VM; record an expiry and cleanup owner.
   Before changing access, record what already exists. Keep a private run receipt
   of the exact resources and bindings this run creates, including whether the
   VM and disk are new or reused. Leave existing resources and grants untouched.
   Open the tunnel and check that the VM can reach the Google APIs it needs through
   Private Google Access before applying the database plan.
2. Use a dedicated temporary service account for the proxy, not the release,
   runtime, migration, or smoke identity. Grant only the connector permissions
   for the intended staging instance and read back the effective scope. Do not
   copy personal Google credentials or service account keys onto the VM.
3. Verify a pinned [Cloud SQL Auth Proxy][proxy] release through trusted release
   provenance, and transfer the binary through the existing IAP channel. The VM
   does not need internet package installation. Verify that the proxy path can
   reach the Admin API over TCP 443. After creating the instance, verify that it
   reaches the intended private endpoint over TCP 3307. Run the proxy with
   `--private-ip`, bound only to VM loopback. Reach that loopback port with SSH
   local forwarding over IAP, bound only to operator loopback. Do not expose the
   proxy port in any VPC firewall rule. The proxy verifies the Cloud SQL server;
   the operator connects to their local forwarded port.

## Apply and verify

1. Review a fresh OpenTofu plan for exact merged main with `app_release=null`.
   Expect the private Cloud SQL instance and database, the app image registry,
   and three app service accounts, with no workload, routing, or unrelated
   access changes. Stop on drift, scope expansion, or a failed preflight.
2. Through the private tunnel, verify the connected database is the empty
   synthetic staging database. Verify the session principal has CREATEROLE and
   is the database owner; do not assume the default account is the owner. Run
   [bootstrap-roles.sql](bootstrap-roles.sql) once with psql error-stop enabled.
   Stop rather than broadening privilege if the approved principal cannot run it.
3. Set different passwords for the two SQL-created roles with an approved
   secret-handling method such as interactive psql `\password`, then enable
   LOGIN for those existing roles. Do not recreate them with Cloud SQL's default
   account-creation flow, which can grant administrative role membership. Verify
   role attributes and direct and transitive membership, then make a fresh,
   separately authenticated connection as each role. Verify the migration role
   can create a uniquely named disposable table in the empty schema. Commit only
   that fixture so a separate runtime login can read it and demonstrate that
   writes and object creation are denied. Roll back the runtime probes even
   if they unexpectedly succeed. Drop the fixture as migrator on success or
   abort and confirm the application schema is empty before migration.
4. Store the two credential URLs as separate, numbered Secret Manager versions
   for the corresponding app and migration workload. The connector expects
   `localhost` as a URL placeholder, not a routable endpoint. Do not expose URLs, verifier
   strings, or credentials in commands, shell history, code, OpenTofu state, logs,
   or review artifacts. A new secret version alone does not rotate the database
   password or update a workload pinned to an older version.
## Abort and cleanup

- If a privilege check fails or credential publication is incomplete, stop
  promotion. While the private admin route is still open, roll back probe
  transactions, set the app roles enabled by this run back to `NOLOGIN`, and
  close the test sessions. Check for remaining sessions on those exact roles
  and terminate them before removing the admin route. `NOLOGIN` blocks fresh
  sessions; it does not end existing ones. Verify fresh logins are denied.
  Disable only the secret versions this run created for the failed bootstrap
  and verify no workload references them. If containment cannot be verified,
  escalate to the staging owner as unresolved and do not proceed with release.
  Before retrying, inspect current role attributes, memberships, and the schema.
  The one-time SQL commits role creation; do not rerun it blindly or drop roles
  to work around partial completion.
- On success or abort, close only this run's proxy and SSH sessions. Revoke
  only the temporary bindings and firewall rule recorded as new in the run
  receipt. Delete the VM and its auto-deleted boot disk only if this run created
  them; on a reused client leave the VM, disk, and existing grants in place.
  Verify recorded disposable resources and grants are gone and the temporary
  identity no longer has connector access. Keep only sanitized verification
  outcomes, not raw credential or network output.

The next release gate is a real cold staging candidate. Verify the API and
migration workloads use their own pinned versions, private connector TLS
works, migration and seed finish, and the runtime can read the expected sample.
Capture the first authenticated request status and latency on the cold candidate
separately from eventual readiness. Keep the hostname on its current target
until the candidate is verified and the cutover is approved.

[iap]: https://docs.cloud.google.com/compute/docs/connect/ssh-using-iap
[proxy]: https://docs.cloud.google.com/sql/docs/postgres/sql-proxy
