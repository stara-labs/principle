# Isolated staging app infrastructure

This root manages the customer app and jobs. The [protected edge](../staging-edge/)
routes the staging hostname to the app. The staging app workflow can publish an
image and verify a no-traffic candidate without applying this root.

Cloud Run serves the web and API from the root Dockerfile's default image.
It contains the generated Prisma Client and no migration runner. A separate
single-task job uses the `database-tools` image for Prisma deployment and
synthetic seeding. Pin both images by digest. The app and job have distinct
identities and can access only their respective database URL secrets.
No SQL password or secret version payload belongs in this root or CI output.

**During the rebuild** the migration job targets the [Prisma replacement](../staging-database/).
Check the actual customer
revision before selecting a [runtime phase](#customer-database-transition).
Keep both release paths paused during a split. The candidate check rejects
different database targets before running migrations.

## Files and workload boundaries

| File or directory | Responsibility |
| --- | --- |
| [main.tf](main.tf) | Private database, registry, three workload identities, service, jobs and smoke invocation grant. |
| [database-access.tf](database-access.tf) | Pairs each workload with its own database secret and limits its connector to the required instance. |
| [.terraform.lock.hcl](.terraform.lock.hcl) | Google provider selection and checksums. |
| [bootstrap-roles.sql](bootstrap-roles.sql) | Creates the two database roles with login disabled and limits public access. |
| [verify-onboarding-owner.sql](verify-onboarding-owner.sql) | Checks the signed-off database and owner OIDs inside each owner transaction. |
| [prepare-onboarding.sql](prepare-onboarding.sql) | Prepares roles and temporary migration grants on an empty staging database. |
| [retire-onboarding-grants.sql](retire-onboarding-grants.sql) | Revokes migration authority and checks effective rights on completion or abort. |
| [private-db-bootstrap.md](private-db-bootstrap.md) | Approved owner path, verification and cleanup for the initial private database. |
| [tests/](tests/) | Mock bootstrap, release and existing-workload plans. |

The root takes `network_name` and `subnet_name` from the
[private network](../staging-app-network/). A non-null `app_release` adds
workloads using two image digests and two numeric secret versions. The
`bound` and `prisma` phases require a third numeric pin for the replacement
runtime. Supply
[observed metadata](#reconcile-an-existing-release) for existing workloads.
The root exports no outputs.

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    .edgeLabel .label text { color-scheme: light dark; fill: #4f4f58; fill: light-dark(#4f4f58, #c9c9d0); }
    .edgeLabel rect.background { color-scheme: light dark; color: #fff; color: light-dark(#fff, #0d1117); fill: currentColor; stroke: currentColor; stroke-width: 6px; opacity: 1; }
    .edgeLabels text { font-size: 14px; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 400
---
flowchart TD
    App["App image"] --> Service["Customer service"]
    App --> Smoke["Smoke job"]
    Smoke -->|Invoke| Service
    Tools["Database tools"] --> Migration["Migration job"]
    Roles["bootstrap-roles.sql"] -->|Before role creation| Check["verify-onboarding-owner.sql"]
    Prepare["prepare-onboarding.sql"] -->|Before install| Check
    Retire["retire-onboarding-grants.sql"] -->|After attempt| Check
    Check -->|Verify owner and database| DB["Prisma replacement"]
    Service --> Runtime["Runtime role"]
    Runtime -->|Original only| Original["Original database"]
    Runtime -->|After disconnect| DB
    Migration --> Migrator["Migrator role"] --> DB

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class App,Tools,Roles,Prepare,Retire entry
```

The smoke job has no database secret. The owner scripts create no tables.
The first migration grants runtime `SELECT` on `public.database_readiness`
and `public.synthetic_records` only. The Prisma ledger remains private. See [database migrations](../../deploy/database/)
and the [generated ERDs](../../docs/engineering/database.md) for table ownership.

## Checks for this PR

Run from this directory. Provider installation can require registry access;
initialization has no remote state and validation needs no cloud credentials.

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```

## Before approving an apply or release

- Confirm the approved staging subnet and private services access. Review the
  Cloud SQL tier, ongoing cost, and applicable backup policy. For the existing
  staging rebuild, review the [separate database plan](../staging-database/).
  Only a new environment starts with `app_release = null`. Create
  distinct migration and read-only runtime roles, then provision the two
  encrypted connection strings outside OpenTofu before supplying a reviewed
  `app_release` object. Never clear that object on an existing release as a
  rollback. That would remove the workload declarations. Keep credential
  bootstrap outside OpenTofu.
- The API and migration job use the Cloud SQL connector with explicit private
  transport over Direct VPC egress. Only their two workload identities receive
  a Cloud SQL Client binding here, each for its own target instance. The
  bootstrap plan creates no connector grants.
- For workload secrets, use a PostgreSQL URL with `localhost` as a literal
  placeholder, the corresponding `principle_staging_runtime` or
  `principle_staging_migrator` user, database `principle_staging`, and the
  percent-encoded credential. Do not set a port, query, TLS flags, or real
  hostname in the URL. The connector sets the endpoint and verifies identity.
  Verify the real API and migration clients on the private candidate before
  cutover, including cold startup and rejection of a mismatched identity.
- Use the dedicated private, versioned app state bucket rather than another
  prefix in the shared edge bucket. Before initializing, check the edge bucket
  for the app prefix. If it exists, plan an explicit state migration.
  Keep the address-only workflow and shared staging state bucket in place.
  Verify the retired marker identities still lack effective Cloud Run write
  access to the app and jobs. See the
  [retirement record](../../docs/decisions/pri-77-staging-edge-closeout.md#retirement-record).
- Verify the [manual staging environment](#manual-staging-environment)
  before dispatch. Use the single custom `main` branch rule with
  administrator bypass disabled.
- Provision the dedicated `stage-app-release` account and
  `github-staging-app/principle-app` workload identity provider. Restrict
  federation to this repository's numeric ID, `refs/heads/main`,
  `workflow_dispatch`, the `staging-app` environment, and
  `.github/workflows/staging-app.yml` at `refs/heads/main`. Then configure
  the environment variable `STAGING_APP_WIF_PROVIDER` with that provider.
  Grant Artifact Registry write only to the app repository and only the
  workload-level permissions needed for these three workloads. Both release
  identities need only read and execute on migration. Reserve updates for the
  service and smoke job. Verify effective permissions before cutover. The smoke Job needs execution overrides for the
  target, not database access. No release identity state-bucket, load balancer,
  IAP, Cloud SQL administration or marker permissions are needed.
- The `principle-staging-app-smoke` Job is the candidate caller. It uses the
  approved staging subnet, Direct VPC egress and a service-scoped Run Invoker
  grant. Verify Private Google Access and DNS/routing for the service's
  `run.app` hostname from that subnet; the release runner itself cannot
  exercise internal ingress. If the route or service identity cannot be
  verified, stop at candidate verification. Do not open ingress to get a green check.
- Before any separately approved edge change, verify the candidate served
  revision and digest, the single successful migration, readiness, and the
  seeded sample read on the app origin. A ready revision is not evidence of
  application responses. After an approved cutover, verify actual traffic
  and anonymous denial over the protected hostname. Human Google sign-in
  remains PRI-21. Never route traffic back to the marker.


## One-time database roles

Run [bootstrap-roles.sql](bootstrap-roles.sql) once, before migration, only as
the dedicated non-superuser owner of the empty synthetic staging database.
Supply both [approved OIDs](private-db-bootstrap.md#apply-and-verify) and
verify CREATEROLE. The script creates two NOLOGIN
roles, grants both CONNECT and schema USAGE, limits public schema CREATE
to the migrator among these roles, and revokes PUBLIC access. Set credentials
and enable LOGIN separately over the approved private administration path.
Never pass passwords in command arguments, commit them or save them in state. The two roles must not
be direct or indirect members of any administrative role.

Test the policy with `bash tests/ops/staging-db-roles.test.sh` at the repo root.
The test uses a disposable PostgreSQL 17 container with no network and verifies
permission errors for runtime writes and schema changes. Local success does not
prove Cloud SQL access, credential injection or TLS identity. Before starting
the live bootstrap, choose and verify the [staging-only administration path](private-db-bootstrap.md)
and a server identity verification method for both app connections. Keep any
temporary administration workload distinct from the runtime, migrator and HTTP
smoke identities.

## Manual staging environment

Use the [staging review policy](../../docs/decisions/pri-77-main-staging.md#staging-environment-review--pri-84).
Only the `staging-app` environment is used for manual app and tools preparation.
Users who can dispatch the workflow on current `main` can run either operation
without a separate environment reviewer. Confirm the authorized dispatcher
list and the intended operation before release. **verify-candidate** changes
shared staging state. **publish-only** leaves the database and workloads alone.

1. Drain manual runs. Before changing an existing environment, record the
   current rules and reviewer configuration privately for rollback. Confirm
   the matching [gate](../../scripts/ci/staging-app-gate.sh) is on `main`.
2. In GitHub **Settings → Environments → staging-app**, remove required
   reviewers. Keep administrator bypass disabled and the single custom branch
   rule for `main`. Require no wait timer, tag rules or other refs. Preserve
   the environment, secrets, variables, federation and deployment identities.
   Production keeps independent approval.
3. Read back the rules and branch list before dispatch. A missing environment,
   extra rule or stale SHA stops the run. Verify **publish-only** first on
   the approved revision and match both immutable tags and digests to the run.
   Confirm the migration and candidate steps were skipped.
4. On mismatch, hold manual dispatch. Restore the saved environment rules
   and matching gate through a reviewed revert before using the old path.
   Do not rerun earlier workflows or change the migration job.

## First release sequence

1. For a new environment, separately review the [private network](../staging-app-network/)
   and the database-only plan with `app_release = null`. Verify private
   services access, Private Google Access, registry and service identities.
   For existing staging, follow the [rebuild gate](private-db-bootstrap.md#approve-the-development-rebuild)
   first. Never apply the initial environment plan over running workloads.
2. Use the [manual staging environment](#manual-staging-environment) to
   publish both images. Verify the exact run and digests. Review the
   [job pin](#independent-migration-image-pri-84) and credential references
   before any workload change. Keep public access and promotion off.
3. Follow the [private owner procedure](private-db-bootstrap.md#apply-and-verify)
   through migration, seed and grant retirement. OpenTofu owns the job
   image, identities, secrets and networking. The release workflow owns
   subsequent customer and smoke image changes. The API allows up to
   100 seconds for private connector setup and initial login within its
   120-second startup probe. That login cannot prove schema readiness.
4. Complete the [customer database transition](#customer-database-transition)
   under separate approval before resuming routine releases. On a normal
   release, **verify-candidate** verifies a private revision only after its
   source and pinned migration job are compatible. It runs migration and
   seed again. Never dispatch it to bridge incompatible targets.
5. Review any traffic switch separately. Verify the protected hostname,
   anonymous denial, authenticated sample and actual serving revision before
   allowing automatic releases.

The separate **Publish a staging app image** workflow is app-only. Its
build has no cloud identity. The publisher checks the same-run archive
checksum and image ID before pushing. Scope `staging-image-publish` to
`main` only, no required reviewers or wait timer and no administrator bypass.
Bind `STAGING_IMAGE_PUBLISH_WIF_PROVIDER` to the dedicated
`github-staging-publish/principle-image` provider. Restrict federation to the
immutable repository ID and name, `refs/heads/main`, `workflow_dispatch`, the
publish-only environment and `.github/workflows/staging-image-publish.yml@refs/heads/main`.
Only `stage-app-publish` may be impersonated. It needs Artifact Registry Writer
on `staging-app-images` only. Keep this identity separate from the protected
candidate and automatic release identities.

## Customer database transition

Use the [private cutover receipt](private-db-bootstrap.md#one-private-cutover-receipt).
This is a planned interruption. Keep releases paused, drain work, verify the
existing protected edge, and require explicit approval for the permission
switch, original instance stop and traffic change. Verify a compatible app and tools digest pair
from the same successful publication, the completed migration execution and
the ledger on the intended database. Never infer the installed schema from
the newest commit. Do not run newer migrations as part of this transition.

For each step, use the full app root and review a fresh locked plan and the
effective permissions. Never jump directly from the original to replacement
grants. A single plan could create grants before deleting the old ones.
Keep the original `runtime_db_secret_version` until the old target is retired.

| `app_release.runtime_transition` | Expected change and required readback |
| --- | --- |
| `original` (default) | Preserve the existing service and original runtime grants. No replacement runtime version. |
| `disconnected` | Remove only the original runtime's instance-conditioned connector and secret access. Verify denial on both instances and both secrets, including inherited permissions, before continuing. |
| `stopped` | Stop the original instance only. Its activation policy changes to `NEVER` with both deletion protections intact. Keep both runtime grants absent. |
| `bound` | Add only the replacement runtime secret accessor and instance-conditioned connector. Supply the approved numeric `prisma_runtime_secret_version`. The old service template remains unchanged. Verify the old grants are still absent. |
| `prisma` | After the serving checks, reconcile the observed revision with the replacement instance, secret and pin. Require zero resource actions. Keep this selection in future plans. |

Use `observed_release` for all transition steps. Stop if either access-only
plan changes a workload, the migration identity, a network or a database.
Revoking IAM alone cannot terminate a warm database connection. Before
`bound`, require the original Cloud SQL stop operation to finish without
errors, read back `NEVER` and verify the original target is quiescent. Check
the runtime denials again. If the stop or denial is uncertain, keep both runtime
grants absent and inspect the actual state. After attempting `stopped`,
never reapply `disconnected` or `original`. Either would restart the old
instance.

Between `bound` and `prisma`, make one approved Cloud Run revision with the
verified app digest, replacement instance and new numbered credential
together. Use the approved publication’s numeric run ID and attempt as
the revision suffix (`<run>-<attempt>`). Keep regular traffic pinned to
the previous revision. Use the existing
`candidate` tag and no traffic. Verify the resolved digest, login, private
network, instance, secret mapping, readiness, sample and shell via the
[private smoke job](../../deploy/staging-smoke/). Keep the same audience,
identity and ingress. Pin the smoke job to this same app digest. Read back
the job and each completed execution for the tagged and serving checks.
The root ignores image drift, so a zero-action plan cannot prove these
digests. Stop on failure or an ambiguous result. Never reopen
the old permissions alongside the new ones.

After approval promote only the verified revision and confirm 100% traffic.
Repeat private serving smoke on the untagged origin and verify both anonymous
IAP redirects. Obtain signed-in sample confirmation and complete the
[retirement review](private-db-bootstrap.md#retire-the-previous-cluster).
Keep deletion protection intact until that separate step. The customer switch
does not enable the operator service or unpause subsequent deployments.

Engineering owns the [transition checks](tests/runtime_transition.tftest.hcl)
under PRI-98. Retire the old and intermediate modes and their fixtures when
the original cluster and the last dependency on it have been removed.
Keep steady-state coverage for runtime and migration isolation.

## Reconcile an existing release

A customer release records its revision name and gcloud client versions in
Cloud Run. Omitting them from an infrastructure plan can propose a new revision
or reset job metadata. For a new service leave `app_release.observed_release`
unset. For an existing release, record the following inputs privately.

| Input | Required evidence |
| --- | --- |
| `revision` | The exact revision at 100% traffic, matching the approved release run, attempt and digest |
| `service_gcloud_version` | Client version on the app service |
| `smoke_gcloud_version` | Client version on the smoke job |
| `migration_gcloud_version` | Client version on the migration job |

Read each workload independently. Confirm `run.googleapis.com/client-name`
is `gcloud` and read its `run.googleapis.com/client-version` annotation.
Stop if the revision, tool identity or evidence differs. Do not infer inputs
from the proposed plan or copy the local CLI version. Recheck after each
release. Never use a historical revision to undo traffic or image changes.

For [edge reconciliation](../../docs/decisions/pri-77-staging-edge-closeout.md),
require no planned change to the service, smoke job or their access. Review any migration job change separately.
**Do not apply the app plan as part of edge adoption.**

## Independent migration image (PRI-84)

1. **Hold releases before merging the incompatible change.** Confirm `STAGING_MAIN_RELEASE_ENABLED`
   is off, stop manual candidates and drain active or queued runs. Leave
   `STAGING_PRISMA_DIGEST`, `STAGING_PRISMA_INSTANCE` and
   `STAGING_PRISMA_MIGRATION_SECRET_VERSION` unset until the dedicated job is independently
   verified. Both [manual](../../.github/workflows/staging-app.yml) and
   [automatic](../../.github/workflows/staging-image-publish.yml) candidates
   [require an exact match](../../scripts/ci/verify-staging-app-candidate.sh)
   before executing the job. There is no shared-image or frozen-image fallback.
   Do not rerun earlier workflows.
2. **Publish separately.** With approval dispatch **Prepare a protected
   staging app candidate** on the reviewed main SHA with **publish-only**.
   Check both test results, immutable tags (`SHA-run-attempt`), registry
   digests and the run receipt. Publication alone cannot authorize cutover.
3. **Review the exact plan.** Follow the [Prisma rebuild decision](../../docs/decisions/pri-98-prisma.md)
   and [private owner procedure](private-db-bootstrap.md). Confirm the fresh
   private target, recovery path and separate approvals before installing.
   Drain executions and hold every caller. The [customer root](main.tf)
   changes the migration job and its two access bindings only. Preserve
   the observed customer revision, runtime credential, smoke job and traffic.
   Stop on any other changes. The approved job plan must replace the old
   migration connector binding with access to `principle-staging-prisma`
   alone. Replace its old secret grant with access to the distinct
   `principle-staging-prisma-migration-database-url` secret. Provision the
   credential separately and supply its reviewed numeric version as
   `app_release.prisma_migration_secret_version`. Never reuse the former
   secret's history. Verify effective access after the transition.
   Set `app_release.migration_image` to the approved full
   `us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:…`
   reference. Preserve the migration identity, scoped private connection,
   pinned secret and single-task command
   `sh -c 'node src/migrate.ts migrate && node src/migrate.ts seed'`.
   Review any database, identity or credential transition separately from
   a job image change. Stop on unapproved changes.
4. **Verify before resuming.** Independently read back the job target,
   digest, identity, numeric secret version, private network and command.
   Use only the [approved owner procedure](private-db-bootstrap.md#prepare-the-onboarding-upgrade)
   for the first installation. Match the execution to the reviewed job and
   retire temporary grants even on failure. Leave normal releases paused
   until the service also targets the replacement with a compatible image
   and its own credentials. Set the repository
   variable `STAGING_PRISMA_DIGEST` to the same full tools reference and
   `STAGING_PRISMA_INSTANCE` to `principle-staging-202611:us-central1:principle-staging-prisma`
   and `STAGING_PRISMA_MIGRATION_SECRET_VERSION` to the approved numeric
   migration version under change control. Qualify the cold
   candidate and [bind the private receipt](private-db-bootstrap.md#one-private-cutover-receipt)
   before resuming releases.
   Repeat pin and plan review for every tools change. Installing the schema
   grants no authority to enable the [admin panel](../staging-admin/README.md#ordered-qualification-gates).
5. **Recover without downgrading.** Preserve the original serving unit
   until the approved interruption. The no-overlap transition stops the old
   database and withdraws access. It provides no live fallback.
   On the rebuilt database, route only to a separately verified
   Prisma-compatible revision with valid credentials. Keep the
   tools pin and ledger intact. Use forward repairs or a separately approved
   rehearsed recovery. Never use the former runner against the new database.
