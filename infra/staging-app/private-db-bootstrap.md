# Bootstrap the private staging database

Use the [Prisma baseline](../../docs/decisions/pri-98-prisma.md) only on a fresh
private PostgreSQL 17 cluster for synthetic development. This is a database
release procedure. Provisioning operators use the web panel. Keep public IPv4
and the Cloud SQL Data API disabled.

For [retirement](#retire-the-previous-cluster), skip installation. Never
rerun bootstrap, migration or seed to validate retirement.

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
[database root](../staging-database/) owns `principle-staging-prisma`
in separate state on the same private network. Only a fresh, empty cluster
may receive the baseline. The [admin root](../staging-admin/main.tf) and
[operator service](../../docs/engineering/operator-service.md) require
the Prisma instance when enabled.

Keep the existing [app release](README.md#files-and-workload-boundaries)
configured. Both workloads must use Prisma with their own identities.
The [one-time customer transition](README.md#customer-database-transition)
requires a separately approved interruption. Never point a pre-Prisma
image at the Prisma database. The normal candidate workflow expects the
target already configured. Require the [private receipt](#one-private-cutover-receipt)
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

1. For first provisioning only, use the [database root](../staging-database/)
   and review the saved plan against its two expected creates. Stop on
   any other action or an existing target. Read back the project, instance,
   database, private network, encryption and protection settings before
   opening a connection. The [app root](main.tf) cannot bootstrap a database.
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

This procedure applies only to the stopped original instance
`principle-staging-app`. Both clusters use the name `principle_staging`
for their database. Match the full project, region, instance and database
IDs in each plan and in independent readback. The customer service also
shares the original instance's name. Never change it during retirement.

### Prerequisites

- Pause automatic and manual releases, drain runs and freeze other writers.
  Verify the [customer transition](README.md#customer-database-transition)
  and [private receipt](#one-private-cutover-receipt), including signed-in
  sample confirmation. Check the jobs, operator dependencies and effective
  access. Confirm no serving revision, recovery path, login or job still
  requires the original instance. Stop on missing evidence.
- Obtain explicit owner clearance that no data or audit evidence must be
  preserved and no retention obligation or hold applies to the original.
  Record actual recovery points and
  the approved recovery path. Destructive changes require a verified backup
  and [isolated restore rehearsal](../../docs/engineering/preproduction.md#back-up-and-restore).
  Without that evidence, stop before releasing protection. For this disposable
  staging source, explicitly resolve any exception with the accountable owner
  and record its scope. A rebuild-only target, a decision against a rollback
  hold and clearance of retention needs do not demonstrate restore capability.
  After any rebuild repeat affected operator, approval and receipt qualification.
- Use only the full [app root](main.tf), default workspace and
  `cloud-run/app` prefix in its private versioned bucket. Verify the state
  lineage and serial. Leave the Prisma root at `cloud-sql/prisma` alone.
  For each step refresh state and review a new locked plan with the pinned
  tools and [observed release](README.md#reconcile-an-existing-release).
  Keep plans and state private. Reject drift, unknown critical fields,
  targeted plans, skipped refresh or any unexpected action.

### 1. Release protection only

Use the [preparation commit `38d40cbd`](https://github.com/stara-labs/principle/commit/38d40cbd8356098b23d27b84fe16c1486e9853e5)
with `app_release.runtime_transition = "prisma"`, the original
`runtime_db_secret_version` and both Prisma pins. Leave the top-level
`release_original_protection` at its default `false` for the baseline.
Require zero actions, both protections on and activation policy `NEVER`.
The Prisma runtime secret reference preserves the observed project number
to avoid creating a new service revision. Stop on a template change.

With `release_original_protection = true`, expect one in-place update to
`google_sql_database_instance.app`. Only `deletion_protection` and
`settings[0].deletion_protection_enabled` may change to false. Obtain
approval for this exact saved plan before applying it. Wait for successful
completion. Verify the OpenTofu flag in state, the Cloud SQL flag on the
instance and the stopped target with `NEVER` still set. Confirm the old
grants remain absent. This step grants no deletion authority.

### 2. Delete the stopped original

Use the reviewed final revision with the [Prisma-only inputs](README.md#files-and-workload-boundaries).
Recheck all prerequisites and both protection flags. Obtain **separate
owner approval** for the exact saved plan with only these two actions.

| Address | Allowed action |
| --- | --- |
| `google_sql_database.app` | Forget the child in state using `removed` with `destroy = false`. No separate database drop or restart. |
| `google_sql_database_instance.app` | Delete the stopped original instance and its contents. This is irreversible. |

No service, job, credential, IAM, network or Prisma resource may change.
Stop if either step needs a restart. After applying the approved plan,
verify operation success and the original instance's absence independently
of state. Verify both addresses are gone, require a second plan with zero
changes and recheck Prisma protections, workload digests, traffic, pins
and access. Record the results before any separately authorized resumption.

**If interrupted**, keep releases paused. Reconcile the operation and
current state before any further action. A forgotten child alone proves
nothing about deletion. If the original remains unprotected, escalate for
prompt approved re-protection while stopped. Never restore old grants,
restart the instance, edit state by hand or replay a previous plan.

## Abort and cleanup

The following cleanup applies to installation only. For interrupted
retirement, use the [retirement procedure](#retire-the-previous-cluster).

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
