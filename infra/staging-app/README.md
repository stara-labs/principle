# Isolated staging app infrastructure

This root manages the app and jobs. The protected hostname has switched to
the app. Follow the [PRI-77 edge closeout](../../docs/decisions/pri-77-staging-edge-closeout.md)
before any marker resource retirement. The staging app workflow can publish
an image and verify a no-traffic candidate without applying this root.

The app uses the un-targeted root Dockerfile image, pinned by digest. Cloud Run
runs the web and API together; a separate, single-task Cloud Run job uses the
dedicated database-tools digest to migrate and seed after cutover. The app and the job have distinct identities
and can access only their respective database URL secrets through these bindings.
No SQL password or secret version payload belongs in this root or CI output.

## Files and workload boundaries

| File or directory | Responsibility |
| --- | --- |
| [main.tf](main.tf) | Private database, registry, three workload identities, service, jobs and scoped grants. |
| [.terraform.lock.hcl](.terraform.lock.hcl) | Google provider selection and checksums. |
| [bootstrap-roles.sql](bootstrap-roles.sql) | Creates the two database roles with login disabled and limits public access. |
| [verify-onboarding-owner.sql](verify-onboarding-owner.sql) | Checks the signed-off database and owner OIDs inside each owner transaction. |
| [prepare-onboarding.sql](prepare-onboarding.sql) | Creates isolated roles and temporary migration grants after 002. |
| [retire-onboarding-grants.sql](retire-onboarding-grants.sql) | Revokes migration authority and checks effective rights on completion or abort. |
| [private-db-bootstrap.md](private-db-bootstrap.md) | Approved owner path, verification and cleanup for the initial private database. |
| [tests/](tests/) | Mock bootstrap, release and existing-workload plans. |

The root takes `network_name` and `subnet_name` from the
[private network](../staging-app-network/). A non-null `app_release` adds
workloads using two image digests and two numeric secret versions. Supply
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
    Roles["bootstrap-roles.sql"] -->|Create roles| DB["Private PostgreSQL"]
    Prepare["prepare-onboarding.sql"] -->|Before upgrade| Check["verify-onboarding-owner.sql"]
    Retire["retire-onboarding-grants.sql"] -->|After attempt| Check
    Check -->|Verify owner and database| DB
    Service --> Runtime["Runtime role"] --> DB
    Migration --> Migrator["Migrator role"] --> DB

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class App,Tools,Roles,Prepare,Retire entry
```

The smoke job has no database secret. The owner scripts create no tables.
The initial bootstrap sets default `SELECT` privileges for the runtime role on future tables
the migrator creates in `public`. See [database migrations](../../deploy/database/)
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
  Cloud SQL tier, ongoing cost, and applicable backup policy. Use an approved
  database-only plan with `app_release = null` for initial provisioning. Create
  distinct migration and read-only runtime roles, then provision the two
  encrypted connection strings outside OpenTofu before supplying a reviewed
  `app_release` object. Never clear that object on an existing release as a
  rollback; it removes the workload declarations. This draft does not
  implement credential bootstrap or store credentials in OpenTofu.
- The API and migration job use the Cloud SQL connector with explicit private
  transport over Direct VPC egress. Only their two workload identities receive
  a Cloud SQL Client binding, restricted to the one staging instance. The
  bootstrap plan creates no connector grants.
- For workload secrets, use a PostgreSQL URL with `localhost` as a literal
  placeholder, the corresponding `principle_staging_runtime` or
  `principle_staging_migrator` user, database `principle_staging`, and the
  percent-encoded credential. Do not set a port, query, TLS flags, or real
  hostname in the URL. The connector sets the endpoint and verifies identity.
  Verify the real API and migration clients on the private candidate before
  cutover, including cold startup and rejection of a mismatched identity.
- Use the dedicated private, versioned app state bucket rather than another
  prefix in the marker bucket. Confirm the app prefix has not been used in the
  old bucket before initializing, or plan an explicit state migration.
  Keep the address-only workflow and shared staging state bucket in place.
  Verify the retired marker identities still lack effective Cloud Run write
  access to the app and jobs. See [marker retirement](../staging/README.md).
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
the owner of the empty, synthetic staging database with PostgreSQL CREATEROLE
(superuser is not required). It creates two NOLOGIN
roles, grants migration writes and runtime reads, and revokes PUBLIC access
to the database and schema. Set credentials and enable LOGIN separately over
the approved private administration path; never pass passwords in command
arguments, commit them, or save them in OpenTofu state. The two roles must not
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

1. Apply the isolated `infra/staging-app-network` prerequisite separately.
   It only enables the required APIs, creates a Private Google Access subnet,
   and sets up private services access inside a new staging VPC. It does not
   touch the existing default network or create a database. Then separately
   review and approve the app bootstrap OpenTofu plan with `app_release = null`. It includes the private database, staging app
   registry and service identities, but no app workloads. Provision roles and
   pinned secret versions separately; never write a database URL to CI logs.
2. Dispatch **Publish a staging app image** against the exact current main SHA.
   It checks and builds that commit, tests the exact packaged image and publishes
   its digest. The build job has no cloud identity. A separate publish job
   verifies the same-run archive checksum and image ID without running the image.
   Configure the distinct `staging-image-publish` GitHub environment
   with only the `main` branch, no required reviewers or wait timer, and no admin
   bypass. Configure its `STAGING_IMAGE_PUBLISH_WIF_PROVIDER` variable for the
   dedicated `github-staging-publish/principle-image` pool/provider. The provider
   must restrict federation to the immutable repository ID and repository name,
   `refs/heads/main`, `workflow_dispatch`, the publish-only environment, and
   the exact `.github/workflows/staging-image-publish.yml@refs/heads/main`
   workflow. Only `stage-app-publish` may be impersonated by this pool; grant
   it Artifact Registry Writer on `staging-app-images` only. No project roles,
   Cloud Run access, secret access, or credentials from the deploy environment
   are needed. Keep the `staging-app` identity and federation separate.
3. In a separately approved OpenTofu plan, use both approved digests (see below) and
   credential references to create the app and migration and smoke Jobs.
   Do not route the protected hostname yet. The release workflow owns only
   subsequent customer and smoke image changes; OpenTofu owns networking, secrets, identity
   bindings and workload configuration.
   On cold start, the API and migration job allow up to 100 seconds for connector
   setup and an authenticated PostgreSQL login. The app's 120-second startup
   probe leaves time to log a sanitized startup error. The login preflight
   does not query application tables, which are created by step 4. Retries are
   only for transient connection failures before any migration or seed writes.
4. Dispatch **verify-candidate** for the approved current main SHA. A failed
   migration prevents deploying the candidate. The workflow then verifies
   the tagged revision, resolved digest and unchanged regular traffic, and
   runs HTTP checks from the internal Job. This is not an IAP test, browser
   sign-in test, traffic promotion, or rollback authorization.
5. Record the verified candidate. Review any traffic switch separately
   and verify the protected hostname serves the intended app revision.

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
require no planned change to the service, smoke job or their access. During
the frozen migration period the separate app-root comparison with a reviewed
tools digest can still propose the migration job image change below.
**Do not apply the app plan as part of edge adoption.**

## Independent migration image (PRI-84)

1. Before cutover, leave the repository variable `STAGING_MIGRATION_DIGEST`
   unset. Manual and automatic candidates execute the exact [75efdf23 app digest](https://github.com/stara-labs/principle/actions/runs/50551930381)
   frozen at 002 without updating it. This transition mode cannot run a tools
   job. If staging has moved, stop and review the exact pin again. Keep the database at 002. Do not rerun pre-change workflows.
2. With separate approval dispatch **Prepare a protected staging app candidate**
   on the exact reviewed main SHA with **publish-only**. This tests both
   packaged targets on disposable PostgreSQL before authentication. Record
   the immutable database-tools digest, source and run. Independently match
   the registry tag (`SHA-run-attempt`) and digest to that evidence.
3. Pause automatic and manual candidates, drain pending runs and rehearse
   restore. With explicit infrastructure approval supply that full
   `.../staging-app-images/database-tools@sha256:…` as
   `app_release.migration_image`. For existing staging accept only the
   migration job image change in the saved plan. Preserve the private
   connection, migration identity, secret version and single-task override
   `sh -c 'node src/migrate.ts migrate && node src/migrate.ts seed'`.
   Set the repository variable to the same full digest under change control.
   Verify job metadata and execute a reviewed candidate at 002 before
   resuming releases. Either half of the cutover alone blocks candidates.

   For this first transition only, the [reviewed offline check](https://github.com/stara-labs/principle/blob/47da03a7f8c35a4c877371fe827b0c34544751ce/infra/staging-app/README.md#review-the-first-migration-cutover)
   assumes the original 14 resources and frozen 002 image. Keep plan data
   private. Stop on drift and review the plan independently even if the check
   passes. After the job and variable match and the 002 candidate passes,
   the release owner can retire the frozen fallback and its
   [positive test](../../tests/ops/staging-app-release.test.sh) together.
   Require rejection of missing or mismatched pins before any job runs.

4. Ordinary migrate verifies installed history and never opts into onboarding.
   Keep the [admin qualification gates](../staging-admin/README.md#ordered-qualification-gates)
   separate, including database prerequisites and explicit schema approval.
   For this tools revision, `migrate-onboarding` includes 008. Approval through
   007 alone is insufficient. After an approved upgrade, verify each ledger
   entry against the pinned manifest and repeat candidate smoke. Repeat the
   pinned plan and variable review for each tools change.
5. For customer rollback route traffic to a verified compatible revision.
   Leave the migration image, variable and ledger untouched. Retain pinned
   tools supporting every installed migration. A runner ending at 007 cannot
   verify an 008 ledger. After 002 never use the old shared job, even for
   recovery. Use forward repairs or a separately authorized rehearsed restore.
