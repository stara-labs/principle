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

## Run the private baseline job

Use this route for the synthetic 002 release check. A dedicated Cloud Run
job connects through the existing private subnet. It needs no local client,
tunnel or VM. The [alternative CLI](#compare-the-002-restore-before-migration)
needs its own connection approval. Provisioning operators use only the panel.

1. Follow the [recovery checklist](../../docs/engineering/preproduction.md#back-up-and-restore).
   Agree on scope, expiry, cost and cleanup. Pause and drain releases and writes.
   Verify each resource independently, including the instance identity, region,
   private address and the named non-superuser owner. Keep the Data API and
   public database access off.
2. Build the [dedicated image](../../Dockerfile) from reviewed main with
   `docker build --target staging-baseline -t staging-baseline:review .`.
   Verify the [package](../../tests/ops/staging-baseline-image.test.sh) and
   [physical restore test](../../tests/ops/staging-baseline.test.sh) as in
   [PR checks](../../.github/workflows/pr-checks.yml). Obtain separate approval
   to publish and verify the immutable digest. The app release never deploys
   or executes this image.
3. For **each** step below, review the [isolated root and prerequisites](../staging-baseline/).
   Require separate approval for resources, credentials, access, the exact
   plan and execution. The root starts empty. Keep approvers, secret writers,
   job administrators, runners and evidence reviewers separate. Limit secret
   exposure to the approved window. These passwords retain the roles' underlying
   privileges even though the checker uses only read-only transactions.
4. Match the deployed digest, identity, network, mounts, task and retry limits
   to the reviewed plan. Execute just the approved job, once, without overrides.
   For example, for an approved source ID check only, use
   `gcloud run jobs execute principle-staging-baseline-source-ids --project=principle-staging-202611 --region=us-central1 --wait`.
   Recheck the execution and configuration before trusting the result.

| Order | Approved operation | Required review |
| --- | --- | --- |
| 1 | `source-ids` | Owner login only. Confirm the four observed IDs independently against the source and owner. Discovery alone cannot authorize capture. |
| 2 | `capture` | Issue a new approval with those IDs. Verify the 002 fingerprint and the source execution before backup. |
| 3 | Backup and restore outside these jobs | Separately approve the backup and isolated restore. Verify the copy, keep workloads disconnected and require a custodian to rotate inherited passwords on the copy before any restored login. |
| 4 | `restore-ids` | Owner login on the copy only. Independently confirm its instance and all four IDs before comparison. |
| 5 | `compare` | Use fresh copy credentials and verified source evidence. This job only opens the copy. Review the result before any migration, seed or permission changes. |

### Approved job inputs and private evidence

Mount the two pinned versions described in the [job contract](../staging-baseline/).
Use UTF-8, at most 16 KiB per file. Keep contents out of Git, plans, arguments,
environment variables, logs and tickets.

- Approval JSON contains `instance`, `expiresAt` (integer Unix milliseconds)
  and `target`. Use `principle-staging-app` for the source. Restores require
  `principle-staging-restore-` plus 2–37 lowercase letters, digits or hyphens,
  starting and ending with a letter or digit. Check the actual restore provenance.
  A valid name alone proves nothing about the database.
- For either ID check, supply only `reference`, `port` and `owner` in `target`.
  For capture or comparison, use all [seven target fields](#compare-the-002-restore-before-migration).
  Use a fresh reference per approval. In the jobs, `port` is a logical
  passfile key, distinct across source and restore. The Cloud SQL connector
  selects the private endpoint and establishes TLS.
- Comparison also requires `source` and `receipt` from the independently
  verified capture object's `target` and `receipt`, preserving the final newline.
- Use the [scoped passfile format](../../scripts/database/staging/passfile.ts)
  with the exact short instance name in place of loopback. Supply just the owner
  line for ID discovery or all three distinct login lines for capture and compare.

The [entry point](../../scripts/database/staging/job.ts) checks the
[Cloud Run identity and task context](https://docs.cloud.google.com/run/docs/container-contract).
It records a create-only object at `<mode>/<reference>.json` in the restricted
evidence bucket. A reviewer verifies object generation, creator, execution,
instance, observed or approved target, time window and the pinned versions.
Only capture and comparison include a receipt and source reference. Record
the verified generation with the independent approval. The fingerprint is
unsigned and covers only the [checks below](#compare-the-002-restore-before-migration).

On timeout, a missing acknowledgement or a conflicting object, hold the
release. Reconcile the execution and exact object privately before deciding
whether to issue a fresh approval. Never retry blindly, overwrite an object
or treat a job exit alone as proof. [Retire temporary access and jobs](../staging-baseline/#retire-a-job)
on success or failure. The jobs cannot back up, restore, change passwords,
prepare roles, migrate, bootstrap operators or authorize the panel.

## Compare the 002 restore before migration

This is the alternate CLI path for the database release team on synthetic staging.
The [private job](#run-the-private-baseline-job) uses the same checks without a tunnel.
Provisioning operators use only the internal panel. Keep the
[backup and restore checklist](../../docs/engineering/preproduction.md#back-up-and-restore)
open throughout. A match supplies one part of the recovery decision.

1. Obtain separate approval for source inspection, backup and isolated restore.
   Pause and drain releases and writes. Keep the target private with traffic,
   delivery and purge off. Independently verify each instance and its own
   [private tunnel](#verify-the-administration-path-before-applying) before
   connecting. Use distinct local ports. Two port numbers, OIDs or reference
   IDs cannot establish that two tunnels reach different instances.
2. Use one reviewed checkout with Node 24 and `npm ci --ignore-scripts`.
   Use a separate [scoped passfile](../../scripts/database/staging/passfile.ts)
   for each approved target. Each must be a private regular UTF-8 file
   (mode 0600, current user, no links, at most 16 KiB). Supply exactly
   three PostgreSQL passfile lines, one per approved login. Match the
   host `127.0.0.1`, forwarded port, `principle_staging` and role name
   literally. Provide distinct nonempty passwords. Escape colons and
   backslashes in passwords with a backslash. Omit wildcards, comments
   and blank lines. Each login must receive a password challenge.
   Remove temporary passfiles under the approved cleanup procedure
   even if verification fails. Never put passwords in command arguments,
   output, source control or the evidence packet.
3. Keep the approvals, inputs and receipts outside Git in restricted storage.
   For each target prepare a JSON file from independently checked metadata.
   Use only the seven fields below. Never copy the source file as proof of
   the restore's role bindings.

   | Field | Required value |
   | --- | --- |
   | `reference` | Unique 32-character lowercase hex reference to that target's approval record |
   | `port` | Approved local forwarded port as an integer |
   | `owner` | Approved non-superuser database owner login, lowercase letters, digits and underscores |
   | `databaseOid`, `ownerOid` | Positive integer catalog IDs of the staging database and its owner |
   | `migratorOid`, `runtimeOid` | Positive integer role IDs for `principle_staging_migrator` and `principle_staging_runtime` |

   For independent review the authorized database administrator can read
   just the four IDs in a fresh, approved owner connection. Compare the
   owner login, target and bindings with the restricted approval record.
   Stop on any missing ID or difference. Discovery cannot approve itself.

   ```sql
   BEGIN READ ONLY;
   SET LOCAL search_path = pg_catalog;
   SELECT oid, datdba, to_regrole('principle_staging_migrator')::oid,
          to_regrole('principle_staging_runtime')::oid
   FROM pg_catalog.pg_database
   WHERE datname = current_database() AND datname = 'principle_staging'
     AND datdba = session_user::regrole AND current_user = session_user;
   ROLLBACK;
   ```

4. From the repository root use a clean shell with only `PGHOST` and
   `PGPASSFILE` as PostgreSQL settings. Use absolute paths for the passfiles.
   Use a new receipt path. Stop on a nonzero exit or missing receipt.
   Read only the bounded result into the restricted record.

   ```sh
   umask 077
   set -C
   PGHOST=127.0.0.1 PGPASSFILE="$source_passfile" \
     node scripts/database/staging/baseline.ts capture < "$source_approval" > "$receipt"
   ```

5. After the separately approved backup and isolated restore, independently
   verify the target again. Physical restores can inherit source password
   verifiers. Keep the copy isolated and inaccessible to workloads. Before
   using any of the three logins on the copy, require a separately approved
   database custodian with an independent administration path to rotate
   those passwords on the copy alone. Obtain the new passfile through
   the protected credential channel. Preserve role IDs, memberships and
   grants. Stop if this cannot be done or independently verified. The
   checker cannot rotate passwords, authorize access or prove that the
   custodian used fresh credentials.
6. Repeat the independent catalog checks. Before any migration, seed or
   onboarding preparation, compare using the restore's tunnel and its
   new credentials. The comparison does not reconnect to the source.

   ```sh
   PGHOST=127.0.0.1 PGPASSFILE="$restore_passfile" \
     node scripts/database/staging/baseline.ts compare "$source_approval" "$receipt" < "$restore_approval"
   ```

The [shared checker](../../scripts/database/staging/checker.ts) uses three direct
PostgreSQL 17 logins sharing one read-only snapshot per target. The owner
verifies [bindings](../../scripts/database/staging/roles.sql) and
[002 structures and permissions](../../scripts/database/staging/access.sql).
Require the exact indexes, constraints, column types, identities, collations
and absence of inheritance checked by the [migration runner](../../deploy/database/src/migration-runner.ts).
The migrator reads the two ordered ledger entries and verifies each name
against the SHA-256 of the reviewed SQL. The runtime verifies readiness
version 1 and the expected synthetic sample. The source fingerprint binds
the approval, OIDs, owner attributes, migration IDs, checksums, timestamps
and record count. Protect its provenance separately. It is unsigned.

On a hold, keep releases paused and reconcile the named phase. Never
repair the ledger or change grants to clear the check. Record the exact
revision, approved endpoints, backup ID, UTC times and outcome privately.
A match cannot verify the cloud resource, all row contents, backup age,
cleanup or effective cloud permissions. Protected receipts and holds are
unavailable at 002. Later schemas, stale recovery and onboarding require
their own evidence. Continue the checklist, including cleanup on failure.

The [disposable test](../../tests/ops/staging-baseline.test.sh) uses a
physical copy and synthetic drift. Keep the check and test while 002 is
a supported staging recovery point. The release owner can retire them
together after the last such restore path closes.

## Staff login administration

This is a separate prerequisite for the [onboarding upgrade](../staging-admin/README.md#ordered-qualification-gates).
Leave 002 in place until the tools cutover, isolated restore and role rehearsal
are approved and verified. Never use disposable fixture SQL on a live instance.

1. Independently match the approved administrator's login and OID to the
   owner of `principle_staging` on the intended PostgreSQL 17 instance.
   Require a dedicated, non-superuser LOGIN with CREATEROLE, no replication
   or RLS bypass and no members of its own. Keep this identity separate
   from every workload, operator and migration login. Recheck after restore.
2. Verify the three 003 staff roles (issuer, sender and observer) are members
   of no roles. Each must have exactly one incoming membership, the database
   owner with ADMIN only, recorded under the system grantor. Reject SET,
   INHERIT, additional members and partial coverage. Keep staff CONNECT and
   credentials off on the staging source. The [role check](../../deploy/database/src/migration-runner.ts)
   reads the catalog at upgrade and rerun. It grants no membership and
   cannot establish human approval or the history of a grant. Migration 003
   still grants limited schema usage and function execution. The superuser
   fixture and other databases require zero incoming staff memberships.
3. Treat ADMIN as privileged. The owner can change credentials and grant
   access. Restrict and audit its use. The [packaged rehearsal](../../tests/ops/migration-runner.test.sh)
   uses passwordless staff roles without CONNECT and verifies that the
   owner can issue `NOLOGIN PASSWORD NULL`. On a separately approved isolated
   disposable restore, rehearse rotation with synthetic credentials, fresh
   login checks, emergency NOLOGIN, ending existing sessions and recovery.
   NOLOGIN stops migration at 003 and later. Keep releases paused until
   approved recovery restores the expected state. Never re-enable a suspect
   login to make a check pass.
   Permanent removal requires a reviewed forward change to the role contract.
4. Record only sanitized outcomes. Verify the packaged checks and the
   private restore rehearsal before proceeding. A catalog mismatch or
   an owner that cannot manage the logins stops the upgrade.

## Prepare the onboarding upgrade

Only use this procedure for the [approved onboarding window](../staging-admin/README.md#ordered-qualification-gates).
Rehearse on an isolated restore first. Keep automated and manual releases,
traffic to the panel and operator access paused. Retain a separate working
owner connection for cleanup. Stop on an unexplained difference.

1. Match the private target, owner login, owner OID and database OID with the
   independently reviewed baseline. Supply the approved OIDs to each owner
   script. A name or OID alone cannot distinguish a restore from its source.
   Have the separate migration login verify the exact 002 ledger with the
   qualified database tools. The owner has no ledger read grant.
2. From the repository root use a fresh owner connection and the approved
   private tunnel. Supply the connection through the protected PostgreSQL
   client configuration. Never put credentials on the command line.

   ```sh
   psql -X -v ON_ERROR_STOP=1 -v expected_owner_oid="$owner_oid" \
     -v expected_database_oid="$database_oid" -f infra/staging-app/prepare-onboarding.sql
   ```

   Preparation is atomic. It creates two non-login schema owners, three
   passwordless staff principals without staging CONNECT, and temporary
   migration rights. Never reuse existing role names. On an ambiguous
   result inspect the catalog before proceeding. Never drop existing roles.
3. After successful preparation, use the migration login for the separately
   approved `migrate-onboarding` job through 008. Whether the job succeeds,
   fails or stops, drain its sessions and run the same owner command with
   `-f infra/staging-app/retire-onboarding-grants.sql`. Confirm the migration
   login has no membership in either schema owner and neither owner has
   database CREATE. Repeat cleanup after an interrupted attempt. This removes
   temporary rights and preserves created roles and installation history.
4. Stop on failure. Reconcile actual ledger, roles and grants before any
   recovery. Repeating preparation after a committed setup is unsupported.
   On success have the migration login verify 008, rerun ordinary migration
   and seed, and verify the customer sample with its own role.
5. After separate approval, run the same owner command with
   `-f infra/staging-admin/bootstrap.sql`. Its transaction briefly allows
   switching to the access owner and creating the receipt schema. It removes
   both rights before commit. The database owner needs no direct schema
   USAGE. Verify on a fresh connection after success or failure that no
   temporary authority remains. All new operator roles must be NOLOGIN.
   Keep synthetic delivery and panel access off until separately qualified.

Use files from one reviewed checkout. The scripts include their shared owner
check relative to the SQL file, so use `psql -f` and preserve the directory layout.
The [disposable rehearsal](../../tests/ops/staging-onboarding.test.sh) checks
the 008 path. No test fixture belongs on a staging or production database.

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
