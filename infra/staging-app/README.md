# Isolated staging app infrastructure (review draft)

This root is the first code slice of PRI-77. It does not change the marker,
the HTTPS edge, IAP access, or the staging hostname. The existing marker
workflow remains the owner of the marker only. No workflow in this slice
publishes an app image, initializes remote state, or applies this root.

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
- The runtime role should only have connection and SELECT access needed for
  readiness and the synthetic sample. Confirm TLS server identity verification
  from Cloud Run against the approved private endpoint before rollout. The
  Cloud SQL encryption requirement alone is not proof of peer verification.
- Give the release workflow a separate staging-only identity and one owner
  for infrastructure and image changes; do not allow marker CI to mutate app
  resources. A separate change must implement main-only triggering and
  federation, protected environment approval, image publication by digest,
  and serialized migration/deploy. Verify the actual initiator and approver
  can satisfy the environment settings before running anything.
- Name an approved pre-cutover caller and network path. An internet-origin
  call to the default Cloud Run URL cannot reach this ingress mode merely
  by presenting an identity token. Prefer an existing approved internal
  caller with narrowly scoped invocation rights. If none is verified, hold
  candidate verification; do not open ingress or reroute staging to pass a check.
- Before any separately approved edge change, verify the candidate served
  revision and digest, the single successful migration, readiness, and the
  seeded sample read on the app origin. A ready revision is not evidence of
  application responses. Keep the existing marker as a manual rollback target.
  After an approved cutover, verify actual traffic and anonymous denial over
  the protected hostname. Human Google sign-in remains PRI-21.
