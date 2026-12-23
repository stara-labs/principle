# Bootstrap the private staging database

Use the [Prisma baseline](../../docs/decisions/pri-98-prisma.md) only on a fresh
private PostgreSQL 17 cluster for synthetic development. This is a database
release procedure. Provisioning operators use the web panel. Keep public IPv4
and the Cloud SQL Data API disabled.

## Approve the development rebuild

1. Record the approved project, region, source and destination instance IDs,
   database `principle_staging`, exact main SHA, tools digest, change window
   and recovery owner in the restricted release record. Check the actual
   targets independently. Names, tunnel ports and catalog IDs alone cannot
   distinguish a source from a replacement.
2. Obtain explicit approval for the exact scope and cost. Confirm that all
   affected data is disposable and synthetic and that no holds, retention
   obligations or unresolved audit evidence would be lost. Stop on uncertainty.
   Agree on recovery and verify it against the
   [backup and restore checklist](../../docs/engineering/preproduction.md#back-up-and-restore).
   Keep the source isolated and available until the approved interruption. A backup, restore
   rehearsal or later retirement each needs its own approval.
3. Before merging the incompatible change, [hold releases](README.md#independent-migration-image-pri-84),
   drain active runs and writes, and restrict access. Keep delivery and purge
   off. Rehearse the complete setup, cleanup on failure and recovery in
   isolation. On any restored copy rotate inherited credentials under separate
   authority before using them. Never point workloads at an unverified copy.

Roles belong to a **cluster**. Recreating only the database can leave old
login names and grants behind. Stop on an existing role, schema or ledger.
Do not adopt, copy, reset or replay the prior database. The
[app root](main.tf) protects the serving instance `principle-staging-app`.
The [database root](../staging-database/) creates `principle-staging-prisma`
in separate state on the same private network. Only the new cluster may
receive the fresh baseline. The [admin root](../staging-admin/main.tf)
and [operator service](../../docs/engineering/operator-service.md) require the
replacement when enabled.

Keep the current app release configured. Clearing `app_release` would remove
workloads. The [migration job transition](README.md#independent-migration-image-pri-84)
leaves the customer service on its original instance. Preserve the serving
revision, scoped access, credentials and original database together until
the approved interruption. For a [no-overlap cutover](README.md#customer-database-transition),
verify the old grants are gone and the original instance is stopped before
granting replacement access. Keep traffic pinned to the old revision while
preparing a zero-traffic revision with the compatible app
digest, replacement connection and new credential version together. Never
change just the connection on the old image. The normal candidate workflow
expects the target already configured. Require the private receipt below
before promotion.

## Verify the administration path before applying

Prefer an approved client on the isolated staging network. Require a private
connection authenticated to the exact instance. Keep administration separate
from the release, runtime, migration and smoke identities. Grant only scoped
connector access and verify effective permissions. Never transfer personal
cloud credentials or service account keys.

For an approved temporary Cloud Run job use a reviewed digest, Direct VPC
egress, private connector, a dedicated time-limited identity and a numbered
secret mount. Verify the exact command, database, login and instance before
execution. Run one task with no retries. Keep role changes separate from
read-only catalog checks. Remove the temporary job, grants, credentials
and principals on completion or abort and verify their absence.

If a temporary VM is separately approved, record its owner, expiry and exact
resources and grants created for this run. Use the private subnet, no external
IP, OS Login and an auto-deleted boot disk. Restrict SSH to the designated
administrator and VM through [IAP TCP forwarding][iap] on port 22. Check
inherited rules. Require Private Google Access and a dedicated temporary proxy
identity. Do not add broad SSH rules, Cloud NAT or project-wide roles.

For VM access use a verified pinned [Cloud SQL Auth Proxy][proxy] with `--private-ip`.
Check reachability of the Admin API over TCP 443 and the private endpoint
over TCP 3307. Bind the proxy and any local SSH forwarding over IAP to
loopback only. Never open the proxy port in a VPC firewall. Use separate
connections and ports for the source and replacement.

## Apply and verify

1. For the **existing staging rebuild**, use only the [database root](../staging-database/)
   and review the saved plan against its two expected creates. Stop on
   any other action. Read back the project, instance, database, private
   network, encryption and protection settings before opening a connection.
   Only a [new environment](README.md#first-release-sequence) starts with
   `app_release = null`. Never clear an existing release.
2. Confirm the fresh database is empty. Independently approve and record the
   destination database and owner OIDs. Use a fresh connection as the
   dedicated non-superuser owner of `principle_staging` with LOGIN and
   CREATEROLE, no members of its own, replication or RLS bypass. Keep it
   separate from every application, migration, staff and operator login.
   A shared Cloud SQL administrator cannot be the dedicated owner. If a
   transfer is required, authorize it separately on the empty target. Remove
   the temporary custodian and verify the new owner, schema ownership and
   membership catalog on a fresh connection before approving the new OIDs.
3. In a reviewed checkout with protected client settings, run once with
   independently verified values. Keep the sibling owner check beside the file.

   ```sh
   psql -X -v ON_ERROR_STOP=1 -v expected_database_oid="$database_oid" \
     -v expected_owner_oid="$owner_oid" -f infra/staging-app/bootstrap-roles.sql
   ```

   [The script](bootstrap-roles.sql) creates the migration and runtime roles
   with NOLOGIN and removes public access. Verify no administrative membership,
   role inheritance or default reads on future tables.
4. Use the approved credential path to set distinct passwords and separately
   enable LOGIN for those two roles. Verify fresh connections as each role.
   Confirm only the migrator can create objects in the empty public schema.
   Roll back probes and recheck emptiness. Runtime reads are granted to
   specific tables **during migration**.
5. Keep the two URL secrets in separate numbered Secret Manager versions per
   the [connection contract](README.md#before-approving-an-apply-or-release).
   Never put credentials, URLs or verifier strings in commands, history, logs,
   source, state or review artifacts. A new secret version alone cannot
   rotate a database password or update an existing pin.

## Staff login administration

The [owner check](verify-onboarding-owner.sql) compares the supplied OIDs
inside each owner transaction. Use the independently approved destination
values. The [role check](../../deploy/database/checks/roles.sql) also validates
the three staff principals and their limited function privileges on deployment
and rerun. Neither check establishes human approval.

For issuer, sender and observer, require no memberships in other roles and
exactly one incoming membership from the database owner with ADMIN only
under the system grantor. Reject SET, INHERIT or extra members. Keep passwords
unset and CONNECT off. Treat ADMIN as privileged and audit its use. Rehearse
credential rotation, emergency NOLOGIN, session termination and recovery only
on a separately approved isolated copy. NOLOGIN blocks new connections and
fails the migration checks. It cannot end existing sessions. Keep releases
paused until recovery is verified. Never restore a suspect credential to
satisfy a check.

## Prepare the onboarding upgrade

Keep a separate working owner connection for cleanup. Use one reviewed
checkout and `psql -f` so relative includes resolve. For each authorized step,
run the following from the repository root with the specified script path
in `owner_script`. Supply connection settings privately.

```sh
psql -X -v ON_ERROR_STOP=1 -v expected_owner_oid="$owner_oid" \
  -v expected_database_oid="$database_oid" -f "$owner_script"
```

1. **Prepare once.** Use [infra/staging-app/prepare-onboarding.sql](prepare-onboarding.sql).
   The transaction creates two non-login schema owners and three staff roles
   without passwords or staging CONNECT. It grants temporary schema creation
   and role switching for installation. Stop on collisions. If the result is
   uncertain, inspect actual grants before proceeding.
2. **Install.** With the separately approved [tools pin](README.md#independent-migration-image-pri-84)
   and migration identity, run the existing single-task job. It runs
   `node src/migrate.ts migrate && node src/migrate.ts seed` in
   `/app/deploy/database`. The first command deploys and verifies the Prisma
   history and catalog. Only the second writes the synthetic sample.
3. **Retire temporary grants on every exit.** After preparation commits,
   even if deployment fails or never starts, drain migration sessions and use
   [infra/staging-app/retire-onboarding-grants.sql](retire-onboarding-grants.sql).
   Verify the migrator has no membership in either schema owner and neither
   owner retains database CREATE. Repeat cleanup after an interruption.
   Stop on failure. Reconcile actual history, grants and target before any retry.
4. **Verify without temporary authority.** After success, rerun the same
   approved job and confirm unchanged history, expected schema, role checks
   and one sample. Verify that the runtime can read `public.database_readiness`
   and `public.synthetic_records` but cannot read `public._prisma_migrations`,
   create objects or write data. Check cold customer readiness and sample
   responses through the [candidate path](README.md#first-release-sequence).
5. **Qualify the panel separately.** Only after independent approval use
   [infra/staging-admin/bootstrap.sql](../staging-admin/bootstrap.sql).
   This transaction creates disabled operator principals and the synthetic
   receipt sink. Recheck temporary rights on a fresh connection after success
   or failure. Verify all operator principals remain NOLOGIN and reverify the
   tools job after success. Keep access off pending the
   [admin gates](../staging-admin/README.md#ordered-qualification-gates).

The [packaged rehearsal](../../tests/ops/migration-runner.test.sh) uses
disposable PostgreSQL. Never run a test fixture against staging.

## Retire the previous cluster

Before any removal verify the new customer route, job, admin dependencies
and recovery path. Confirm no serving revision, required fallback, login or
job still needs the old target. Record the owner's explicit clearance for
data, holds and audit evidence. Review the exact retirement plan and release
deletion protection separately. A synthetic target without recovery points
is rebuild-only. After a rebuild repeat affected operator, approval and
receipt qualification before reuse.

## Abort and cleanup

- Hold release and promotion on failure. Preserve evidence and the source.
  Retire any temporary migration authority before closing the owner path.
  Never rerun role creation blindly, edit the ledger or broaden grants.
- If credentials or grants are uncertain, contain only the new target. Roll
  back probes, set newly enabled roles to NOLOGIN, terminate their sessions
  and verify fresh login denial. Disable only failed bootstrap secret versions
  created for this run after checking workload references. Escalate to the
  staging owner if containment or recovery cannot be verified.
- On success or abort, close this run's tunnels, proxy and sessions. Remove
  only recorded temporary resources, including any new VM, boot disk,
  firewall rule and connector grants. Verify cleanup and preserve pre-existing
  resources and access. Keep sanitized outcomes in the restricted record.

Before resuming automation verify the exact revision, digest, separate pinned
secret versions, private connector TLS, migration and seed results. Record
the first authenticated cold request status and latency separately from
eventual readiness. Keep traffic changes subject to explicit approval.

[iap]: https://docs.cloud.google.com/compute/docs/connect/ssh-using-iap
[proxy]: https://docs.cloud.google.com/sql/docs/postgres/sql-proxy


## One private cutover receipt

Record the entire transition in **one restricted release record**. Keep
connection identifiers, secret version references and the migration list
out of public logs, PRs and artifacts. Never capture credential values.

1. Record the approved target, release SHA, release pause, drained runs,
   recovery owner and original revision, database and still-valid secret
   version references together. Preserve this record through sign-off.
   For an approved interruption, record the original access revocation and
   completed instance stop. The original revision cannot serve after this point.
2. Match the completed migration execution to the tools digest, instance,
   database name, database OID, owner and migration login. From that exact
   private target record the verified completed Prisma names and checksums,
   status, catalog verification and confirmation of temporary grant removal.
3. Record the same run and attempt, cold no-traffic revision and app digest,
   runtime identity, numeric secret version, observed instance and database.
   Verify a fresh runtime login against that instance and database, readiness
   and the protected sample smoke. Compare its database identity to step 2.
   The release guard checks instance metadata on both templates, the execution
   and the revision. This cannot independently establish a live login or
   replace the private ledger comparison.
4. Stop on any mismatch or missing evidence. Keep automatic release disabled.
   Do not promote, repoint credentials, restore a suspect secret or retire
   the source. Have the release owner approve the matched receipt before
   resuming releases. Record the serving check separately in that record.
