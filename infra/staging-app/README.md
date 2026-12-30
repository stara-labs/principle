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

**Before applying this revision**, compare app state with Cloud SQL.
If the original instance is still managed, this configuration proposes
its deletion. Follow the [two retirement approvals](private-db-bootstrap.md#retire-the-previous-cluster)
first. Stop if state and actual resources disagree.
The [database root](../staging-database/) owns the Prisma instance
in separate state. The customer service and migration job must already
use that instance.

## Files and workload boundaries

| File or directory | Responsibility |
| --- | --- |
| [main.tf](main.tf) | Registry, three workload identities, service, jobs, smoke invocation grant and retirement of the original database. |
| [database-access.tf](database-access.tf) | Pairs each workload with its own database secret and limits its connector to the required instance. |
| [.terraform.lock.hcl](.terraform.lock.hcl) | Google provider selection and checksums. |
| [customer-grants.sql](customer-grants.sql) | Optional protected customer functions only. See [managed customer entry](#managed-customer-entry). |
| [bootstrap-roles.sql](bootstrap-roles.sql) | Creates the two database roles with login disabled and limits public access. |
| [verify-onboarding-owner.sql](verify-onboarding-owner.sql) | Checks the signed-off database and owner OIDs inside each owner transaction. |
| [prepare-onboarding.sql](prepare-onboarding.sql) | Prepares roles and temporary migration grants on an empty staging database. |
| [retire-onboarding-grants.sql](retire-onboarding-grants.sql) | Revokes installation rights on every exit. Also supports approved emergency suspension. |
| [configure-migration-access.sql](configure-migration-access.sql) | Grants or verifies the migrator’s two explicit role switches after a successful install and cleanup. |
| [private-db-bootstrap.md](private-db-bootstrap.md) | Initial installation, one-time migration access, routine upgrades and approved retirement. |
| [tests/](tests/) | Mock release plans, observed workloads, database isolation and invalid inputs. |

Supply `network_name` and `subnet_name` from the
[private network](../staging-app-network/). This root manages an existing
release. It requires a non-null `app_release` and exports no outputs.

| Required field in `app_release` | Source |
| --- | --- |
| `image` | Approved immutable app digest for the customer service and smoke job |
| `migration_image` | Independently approved `database-tools` digest |
| `prisma_runtime_secret_version` | Positive numeric version of the Prisma runtime secret |
| `prisma_migration_secret_version` | Positive numeric version of the separate migration secret |
| `observed_release` | [Serving revision and client versions](#reconcile-an-existing-release) read from Cloud Run |

Omit `runtime_transition` or set it to `prisma` for compatibility. Earlier
phases are invalid. Remove the original runtime version and the protection
release option from the inputs for this revision.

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
    Retire["retire-onboarding-grants.sql"] -->|After install attempt| Check
    Configure["configure-migration-access.sql"] -->|Once per database| Check
    Check -->|Verify owner and database| DB["Private Prisma database"]
    Service --> Runtime["Runtime role"] --> DB
    Grants["customer-grants.sql"] -->|Optional customer setup| DB
    Migration --> Migrator["Migrator role"] --> DB

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class App,Tools,Roles,Prepare,Retire,Configure,Grants entry
```

The smoke job has no database secret. The owner scripts create no tables.
The first migration grants runtime `SELECT` on `public.database_readiness`
and `public.synthetic_records` only. The Prisma ledger remains private. See [database migrations](../../deploy/database/)
and the [generated ERDs](../../docs/engineering/database.md) for table ownership.

## Checks for this PR

Run from this directory. Provider installation can require registry access.
These checks use no remote state or cloud credentials.

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```

## Before approving an apply or release

- Confirm the approved staging subnet and private services access. Review the
  Cloud SQL tier, ongoing cost and applicable backup policy in the
  [database root](../staging-database/). Verify the distinct migration and
  read-only runtime roles and separately provisioned connection secrets.
  Keep credential bootstrap outside OpenTofu. Never clear `app_release`
  for rollback.
- The API and migration job use the Cloud SQL connector with explicit private
  transport over Direct VPC egress. Only their two workload identities receive
  a Cloud SQL Client binding here. Each binding is scoped to
  `principle-staging-prisma`.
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
  identities need registry read and only read and execute on the migration
  job. Reserve workload updates for the service and smoke job. Execution
  overrides are for the smoke target only. Keep migration job edits,
  overrides, migration credential reads and `actAs` on the migration
  identity outside routine release authority. Verify effective permissions
  including inherited grants. Require separate approval for access changes.
  No release identity state-bucket, load balancer, IAP, Cloud SQL
  administration or marker permissions are needed.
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
Never pass passwords in command arguments, commit them or save them in state. Neither login may
inherit administrative privileges. After successful installation and cleanup,
[configure migration access once](private-db-bootstrap.md#configure-migration-access-once).
Only the migrator receives the two reviewed SET-only memberships.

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

This sequence qualifies the first Prisma release of an existing installation.
A new environment needs separate provisioning. This root requires deployed
workloads and cannot bootstrap an empty environment.

1. Verify the [network](../staging-app-network/), private services access,
   Private Google Access, registry and workload identities. For a fresh
   database, follow the [rebuild gate](private-db-bootstrap.md#approve-the-development-rebuild)
   first. Keep release automation paused and drain active runs.
2. Use the [manual staging environment](#manual-staging-environment) to
   publish both images. Verify the exact run and digests. Review the
   [job pin](#independent-migration-image-pri-84) and credential references
   before any workload change. Keep public access and promotion off.
3. Follow the [private owner procedure](private-db-bootstrap.md#apply-and-verify)
   through initial migration, seed, temporary grant retirement and
   [standing access verification](private-db-bootstrap.md#configure-migration-access-once)
   on the approved fresh cluster only. OpenTofu owns the job image, identities, secret references
   and networking. The release workflow owns subsequent customer and smoke
   image changes. The API allows up to 100 seconds for private connector
   setup and login within its 120-second startup probe. That login cannot
   prove schema readiness.
4. Check the [customer database transition](#customer-database-transition)
   against the actual serving revision. On a normal release,
   **verify-candidate** runs migration and seed again before verifying a
   private revision. It rejects mismatched instance targets. Never use it
   to bridge incompatible targets or as a retirement check.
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

The [one-time cutover procedure](https://github.com/stara-labs/principle/blob/f04bdbfef3aa5c85fd92eeac66875a7d47ad7be5/infra/staging-app/README.md#customer-database-transition)
belongs to the earlier transition revision. The current root can neither
perform that switch nor grant access to the original database. If evidence
is missing, pause both release paths and inspect actual state. Never replay
earlier phases to fill gaps.

Before retirement, verify the [private cutover receipt](private-db-bootstrap.md#one-private-cutover-receipt)
against live readback.

- Check the approved interruption, drained releases and writes, removal of
  the original runtime grants including inherited access, and the completed
  stop of the original instance. Verify it remains quiescent with activation
  policy `NEVER`. The stop and fresh denial checks must precede replacement
  access. Revocation by itself cannot close warm connections.
- Match the approved publication, tools execution and installed ledger to
  the same private target as the cold customer revision. Verify the
  compatible app digest, numbered runtime secret, instance, identity,
  network and ingress together. Do not infer installed migrations from
  current source or run newer migrations during retirement.
- Verify the numeric publication run and attempt in the revision suffix,
  the zero-traffic `candidate` tag at qualification and unchanged regular
  traffic until approved promotion. Confirm private login, readiness,
  sample and shell. Require 100% traffic to the verified revision after
  promotion, serving smoke on the untagged origin, both anonymous IAP
  redirects and signed-in sample confirmation.
- Read back the service and [smoke job](../../deploy/staging-smoke/) plus
  both completed smoke executions. Confirm the same app digest for tagged
  and serving checks and the expected origin, audience and caller for
  each. OpenTofu ignores both app and smoke image drift.

Keep both deletion protections in place until the separate
[retirement review](private-db-bootstrap.md#retire-the-previous-cluster).
The interruption leaves no live fallback to the former cluster. Do not
restart it or restore its grants. Customer verification grants no authority
to resume releases, enable operators or retire the database.

## Reconcile an existing release

A customer release records its revision name and gcloud client versions in
Cloud Run. Stale values can cause a new revision or reset job metadata.
Read these required `app_release.observed_release` fields privately before
planning.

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

   The [source check](../../scripts/ci/staging-migration-source.sh) labels
   the tools image with `tax.principle.migration-source`, a SHA-256 hash of
   the reviewed commit’s `git ls-tree -r -z` entries for the build inputs
   listed in that script. The build uses a Git archive of those inputs.
   Both candidate paths inspect the pinned Linux AMD64 image and compare
   its label with the candidate commit before executing migrations. Stop
   on a missing platform, absent label, registry read failure or mismatch.
   An unlabeled digest cannot qualify for migration 21. Republish and
   review a fresh pin when any input changes, including the Dockerfile,
   lockfile, migration SQL or checks. Customer-only changes outside those
   inputs can reuse the approved digest. The label supplements the immutable
   pin and independent build review.
3. **Review the exact plan.** Follow the [Prisma rebuild decision](../../docs/decisions/pri-98-prisma.md)
   and [private owner procedure](private-db-bootstrap.md) for any initial
   installation. For a tools upgrade, drain executions and hold every
   caller. Set `app_release.migration_image` to the approved full
   `us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:…`
   reference. Expect only an in-place migration job image update. Preserve
   the migration identity, private connector to `principle-staging-prisma`,
   numeric `prisma_migration_secret_version` for
   `principle-staging-prisma-migration-database-url` and single-task command
   `sh -c 'node src/migrate.ts migrate && node src/migrate.ts seed'`.
   Stop on any other action. Keep credential, IAM and database changes,
   including retirement, separate from tools upgrades.
4. **Verify before resuming.** Independently read back the job target,
   digest, identity, numeric secret version, private network and command.
   Use only the [approved owner procedure](private-db-bootstrap.md#prepare-the-onboarding-upgrade)
   for the first installation. Match the execution to the reviewed job and
   retire temporary installation grants even on failure. After a successful
   first install or on an existing baseline, verify [standing access](private-db-bootstrap.md#configure-migration-access-once)
   before any [routine upgrade](private-db-bootstrap.md#routine-upgrades).
   Keep the grant change separate from the job update. Leave normal releases
   paused until the service also targets the replacement with a compatible image
   and its own credentials. Set the repository
   variable `STAGING_PRISMA_DIGEST` to the same full tools reference and
   `STAGING_PRISMA_INSTANCE` to `principle-staging-202611:us-central1:principle-staging-prisma`
   and `STAGING_PRISMA_MIGRATION_SECRET_VERSION` to the approved numeric
   migration version under change control. Qualify the cold
   candidate and [bind the private receipt](private-db-bootstrap.md#one-private-cutover-receipt)
   before resuming releases.
   Repeat pin and plan review for every tools change. Installing the schema
   grants no authority to enable the [admin panel](../staging-admin/README.md#ordered-qualification-gates).
5. **Recover without downgrading.** Route only to a separately verified
   Prisma-compatible revision with valid credentials. Keep the
   tools pin and ledger intact. Use forward repairs or a separately approved
   rehearsed recovery. Never use the former runner against the new database.

## Managed customer entry

The normal app serves the sample without this profile. The optional customer
routes run **only** behind the protected staging edge, with synthetic data.
Merging the image performs none of the following provisioning. Treat each
live change as a separate approved operation and keep release rows off
until the matching routes are qualified.

1. **Before merge**, obtain approval to pause customer releases. Confirm
   `STAGING_MAIN_RELEASE_ENABLED` is off, hold manual candidates and drain
   queued and running releases. The previous pin fails the source check
   because the [committed archive](../../scripts/ci/staging-migration-source.sh)
   changes, including the shared customer access check. Follow the
   [migration image sequence](#independent-migration-image-pri-84).
   After merge use approved **publish-only** on the exact main SHA, review
   the checked tools digest and source label, then approve the image-only
   plan. Read back the actual job and match `STAGING_PRISMA_DIGEST` to
   its full immutable reference. Verify the target, command, identity and
   numeric secret version. Separately authorize migration 24, synthetic
   refresh and verification rerun before provisioning. Keep the legacy
   staff roles disconnected and preserve the previous app digest and
   default profile for rollback. Resume automatic releases only after
   the approved compatible candidate and serving checks pass with matching
   pins and the intended profile. No old tools rollback after upgrade.
2. Confirm the current private target, owner, approved roles and migration
   history. Create the seven isolated `principle_staging_customer_` logins
   in [the catalog check](../../apps/api/src/database/customer-access.sql)
   with separate generated credentials and CONNECT only. Use the restricted
   owner procedure for role administration. Apply [customer-grants.sql](customer-grants.sql)
   as the protected migrator with SET authority over both schemas, never
   the runtime. Use psql with the approved `expected_owner_oid` and
   `expected_database_oid` and preserve relative includes. The transaction
   checks effective authority before committing. Rerun the pinned migration gate.
   Missing or partial setup blocks release. No login can delegate, read
   application tables directly or manage operator settings.
3. Verify an isolated Identity Platform tenant per approved synthetic firm
   in the staging project with mandatory TOTP and controlled accounts.
   Verify each unique firm and tenant pair in `firm_access.identity_tenants`
   against the approved list. Startup rejects any mismatched pair.
   Tenant changes require closing entry, draining existing sessions and
   requalifying a cold revision. A feature withdrawal alone does not end
   administrator access. Never reuse the operator tenant. Require
   effective lookup only in those customer tenants, including inherited
   permissions, with a positive and out-of-scope check. Stop if that boundary
   cannot be proven. Restrict a separate browser key to Identity Toolkit and
   the staging customer site. Use fresh offers if previous offers expired.
4. Mount a pinned, restricted secret at `/var/run/customer/config.json` and set
   `CUSTOMER_PROFILE=staging` on a private no-traffic candidate. Use the
   [validated fields](../../apps/api/src/customer-config.ts) for the staging
   origin, project, instance, browserKey, delivery set to `synthetic-sink`,
   firms (one or two id and tenant pairs), and passwords keyed by role suffix.
   Allow for up to two connections per role in addition to the runtime pool
   per instance. Validate capacity, the cold start and the exact deployed
   revision, including the independent runtime database and sample checks.
5. Verify sign-in, activation, session expiry and denial on that candidate.
   Staff actions accept only reserved example.test addresses. A positive
   handoff means the protected staging sink committed. The protected notice
   ledger is the terminal sink for administrator changes. Neither sends mail.
   Verify handoff and notice evidence independently before approving release.
6. Follow [firm feature release and assignment](../staging-admin/README.md#verify-the-intended-panel-capabilities)
   and confirm both firms start disabled. In the operator panel enable member
   sign-in in both firms and enable invitations and membership management
   in just the first. Reload and compare both protected customer sessions.
   Verify withdrawal on the next request, including a stale mutation.
   Keep real mail, real data and partner access outside this walkthrough.

To stop, withdraw releases, revert to the previously qualified default app
without the customer mount or profile and verify sample and route isolation.
Drain the old revision before retiring its access. Keep compatible migration
tools until all seven logins and grants are retired together. Verify the
catalog and rollover again. Never downgrade the Prisma ledger.
