# PRI-77: Start staging checks from main

A push to `main` starts the exact-commit build and checks. The protected
candidate path is dormant unless `STAGING_MAIN_RELEASE_ENABLED` is explicitly
set to `true`. Manual publish remains available.

## Enable or pause automatic staging deploys

1. Complete the staging federation checks below. Confirm the first
   `main` run passes preflight and build while deployment is off.
2. In the Principle repository, open **Settings → Secrets and variables →
   Actions → Variables**. Create or edit the **repository variable**
   `STAGING_MAIN_RELEASE_ENABLED` and set its value to exactly `true`
   (lowercase). Use a variable, not a secret or an environment variable.
3. The next push to `main` (including a PR merge) starts the automatic path.
   Saving the variable does not deploy the commit already on `main`.
   In **Actions → Publish a staging app image**, open the push run for the
   exact commit and check that `preflight`, `build`, `publish`, and
   `candidate` passed. Confirm the expected revision is serving staging
   and verify Google sign-in through the staging hostname.

To pause future automatic deploys, set the same repository variable to
`false`. Future pushes still run preflight and build but skip automatic
publish and deploy. Pausing does not cancel a run already in progress or
roll back staging traffic. Manual publication and manual candidate verification
remain available. This switch does not control production.

## Staging environment review · PRI-84

Staging uses reviewed code on `main` and automated checks without a second
GitHub environment reviewer. Production requires independent deployment
approval. These workflows have no production target. PR review, human merge
approval, authorization for live changes and pilot sign-off still apply.

An authorized dispatcher selects **publish-only** or **verify-candidate**
on the [manual staging workflow](../../.github/workflows/staging-app.yml).
The first tests and publishes the app and tools images. The second publishes
the app, runs the pinned migration and seed, and verifies a private candidate.
Neither manual operation promotes traffic. Verify the [environment and
transition](../../infra/staging-app/README.md#manual-staging-environment) first.

## Deployment safeguards

Before enabling cloud jobs, independently review staging federation. Preserve
the publisher's existing manual dispatch route. Allow push only for the
exact publisher workflow, numeric repository ID, main ref and publisher
environment. The automatic `staging-app-auto` job uses its own push-only pool and
`stage-main-release` identity, with the provider configured through
`STAGING_MAIN_RELEASE_WIF_PROVIDER`. Keep the manual deployment identity
separate. Configure `staging-app-auto` with only the exact `main`
branch policy and no required deployment reviewers. Its cloud federation
accepts only that environment on the named workflow's main push.
The reviewed merge and automated checks replace the per-run approval.
The automatic identity reads the app registry repository
but cannot publish. Verify the separate identity and permissions before
activation, including denial outside the approved staging scope.

After publication succeeds, the same run hands the app digest directly
to the protected candidate job. The job verifies the immutable registry tag
for that run attempt and rechecks current main before mutation. An attempt
tag mismatch stops the run. The service and smoke job use the new app digest.
Migration and seed use the [independently pinned image](../../infra/staging-app/README.md#independent-migration-image-pri-84).
The job and execution must match the approved Prisma tools digest in
`STAGING_PRISMA_DIGEST`, replacement in `STAGING_PRISMA_INSTANCE` and migration
credential version in `STAGING_PRISMA_MIGRATION_SECRET_VERSION`.
Missing or stale pins stop the release before database execution. Keep
automatic releases paused until the private database cutover is verified.

Candidate verification does not move serving traffic, but migration/seed
already targets the shared staging database. For database changes, verify
compatibility with the serving revision in a disposable database. Review the
staging migration implications before merging.

The same protected, serialized job checks the fixed edge/backend/NEG route
and anonymous redirects, rechecks exact main, and assigns 100% of Cloud Run
traffic to the verified app revision. Limit update permissions to the named
Cloud Run app service and smoke job. Those permissions cover the whole
resource. Both release identities require only read and execute on the
migration job. Verify effective permissions before cutover.
The automatic identity may read the fixed backend and the staging project's
URL maps, network endpoint groups and Cloud Run operation status. It must never
modify Compute edge/IAP, publish to the registry, or access production. If
authorized reads are denied, keep the flag off and investigate rather than
widening the role.

After promotion, check the 100% revision allocation and exact digest, run
the existing identity-authenticated smoke against the untagged Cloud Run
URL, and recheck the edge and anonymous Google redirects. This is not a
human sign-in test through IAP; independently verify that through the exact
hostname. Failures halt the job and do not automatically roll traffic back.
If a promotion fails after the traffic update, verify live serving state
before choosing the next action.

## Customer staging evidence · PRI-21

On an automatic push, the `candidate` job records the serving revision only
after promotion, digest and traffic checks, private serving smoke and the
anonymous IAP redirects succeed. The [receipt writer](../../scripts/ci/staging-receipt.py)
uses the existing Actions read permission to identify exactly one candidate
job in that run attempt. It writes a single `result.json` at the root of
`harness-staging-result-<attempt>`. A rerun cannot overwrite an earlier
attempt. Manual publication and candidate-only verification emit no receipt.

The v1 receipt pins the repository, merge SHA, environment, service, revision,
image digest, numeric run, attempt and job IDs. It records only
`private-serving-smoke` and `anonymous-iap-redirects`. The first exercises
readiness and the synthetic sample with a workload identity. The second
checks the protected edge while signed out.

1. Verify the successful push, job and attempt, then match the immutable
   registry tag, revision, digest and all serving traffic to the same receipt.
   The harness needs its attempt-aware target configuration for this workflow.
2. If recording or upload fails, the release job fails **after** promotion.
   Check current traffic, image and smoke results before any action. Keep
   verification pending on absent, expired or mismatched evidence. Never
   redeploy solely to fill in an old result.
3. For independent acceptance, use an approved internal Google account on
   the protected hostname. Verify readiness and the synthetic sample, and
   confirm the same serving revision and digest before and after. Retain the
   reviewer, time, outcomes and release reference in restricted evidence.
   Do not put cookies, accounts or signed-in data into the artifact. A new
   serving revision requires a fresh check. Keep PRI-21 open until that
   independent result is recorded.

Run `bash tests/ops/staging-app-release.test.sh` locally to exercise the
promotion boundary and receipt writer with synthetic inputs.
