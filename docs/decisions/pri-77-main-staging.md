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

Candidate verification does not move serving traffic, but migration/seed
already targets the shared staging database. For database changes, verify
compatibility with the serving revision in a disposable database. Review the
live migration implications before approval.

The same protected, serialized job checks the fixed edge/backend/NEG route
and anonymous redirects, rechecks exact main, and assigns 100% of Cloud Run
traffic to the verified app revision. Before enabling, verify the deployment
identity can read those exact route resources and update app traffic. It
must not be able to modify Compute edge/IAP or production. If the expected
reads are denied, keep the flag off; do not widen permissions ad hoc.

After promotion, check the 100% revision allocation and exact digest, run
the existing identity-authenticated smoke against the untagged Cloud Run
URL, and recheck the edge and anonymous Google redirects. This is not a
human sign-in test through IAP; independently verify that through the exact
hostname. Failures halt the job and do not automatically roll traffic back.
If a promotion fails after the traffic update, verify live serving state
before choosing the next action.
