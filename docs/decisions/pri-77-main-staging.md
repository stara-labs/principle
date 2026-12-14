# PRI-77: Start staging checks from main

A push to `main` starts the exact-commit build and checks. The protected
candidate path is dormant unless `STAGING_MAIN_RELEASE_ENABLED` is explicitly
set to `true`. Manual publish remains available.

Before enabling cloud jobs, read and independently review both staging
federation conditions. The publisher was provisioned for manual dispatch.
Allow the push event only on the exact publisher workflow, repository ID,
main ref and publisher environment. For the deployment provider, allow the
push event on that exact workflow only with the separate protected
`staging-app` environment and staging deployment principal. Preserve the
manual trusted routes, branch policy, required reviewers, no self-review,
and no admin bypass. Do not broaden principal or resource scopes. Confirm
the deployment principal can read back the immutable registry tag, and
verify public staging sign-in and anonymous denial before activation.

After publication succeeds, the same run hands the manifest digest directly
to the protected candidate job. The job does not rebuild, republish, or
download the temporary build archive. It verifies the immutable registry tag
for that run attempt, rechecks main after approval, and uses only that digest
for migration and private smoke. A rerun of a subset of jobs can leave a
different attempt tag; it fails closed rather than selecting an older image.

Candidate verification does not move serving traffic or change IAP, but
migration/seed still targets the shared staging database. For database changes,
verify compatibility with the serving revision in a disposable database and
verify it still reads correctly before approving promotion. Promotion to the
protected hostname remains separate; this change does not implement automatic
traffic promotion or modify production.

To verify a future promotion, compare positive-traffic Cloud Run allocations
with the approved candidate revision and read that revision's image digest.
Then open the exact protected hostname in a fresh authorized browser and
check the API-backed synthetic sample, confirm the request was served by that
revision, and verify the signed-out request still redirects to sign-in.
Publication, latest-ready status, and 0%-traffic smoke are not promotion proof.
