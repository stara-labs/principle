# Isolated staging app infrastructure (review draft)

This root is the first code slice of PRI-77. It does not change the marker,
the HTTPS edge, IAP access, or the staging hostname. The existing marker
revision remains in place until the app cutover. The separate staging app
workflow can publish an image and verify a no-traffic app candidate after
explicit approval, but it never initializes remote state or applies this root.

The app uses the un-targeted root Dockerfile image, pinned by digest. Cloud Run
runs the web and API together; a separate, single-task Cloud Run job uses the
same image to migrate and seed. The app and the job have distinct identities
and can access only their respective database URL secrets through these bindings.
No SQL password or secret version payload belongs in this root or CI output.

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
  Marker release and infrastructure identities currently inherit project-wide
  Cloud Run developer access. Before creating app workloads, retire that
  and remove the legacy marker workflow's overlapping Cloud Run grants.
  Keep the address-only workflow and shared staging state bucket in place.
  Verify effective Cloud Run write denial after legacy runs finish and
  confirm that the existing marker still serves through IAP. See
  [the retirement checklist](../staging/README.md#retire-the-marker-release-path).
- Provision the GitHub `staging-app` environment with only the custom
  `main` branch rule, a required reviewer, and self-review disabled. Disable
  administrator bypass in the environment. Name distinct dispatch and approval
  actors and confirm both have the right access; self-review cannot satisfy
  this workflow. The release preflight rejects a missing environment, no
  reviewers, self-review enabled, or an environment that admits another ref.
- Provision the dedicated `stage-app-release` account and
  `github-staging-app/principle-app` workload identity provider. Restrict
  federation to this repository's numeric ID, `refs/heads/main`,
  `workflow_dispatch`, the `staging-app` environment, and
  `.github/workflows/staging-app.yml` at `refs/heads/main`. Then configure
  the environment variable `STAGING_APP_WIF_PROVIDER` with that provider.
  Grant Artifact Registry write only to the app repository and only the
  workload-level read, update, and job execution permissions needed for
  these three workloads. The smoke Job needs execution overrides for the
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
  remains PRI-21. Retire the marker after successful hostname verification;
  do not route back to it.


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
   are needed. Keep the existing `staging-app` reviewers and federation unchanged.
3. In a separately approved OpenTofu plan, use the published digest and
   credential references to create the app and migration and smoke Jobs.
   Do not route the protected hostname yet. The release workflow owns only
   subsequent image changes; OpenTofu owns networking, secrets, identity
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
5. Keep the marker on the staging hostname until the separately reviewed
   traffic switch. Record the verified candidate, then plan actual routing
   before PRI-21 starts. The marker is not a fallback after cutover.
