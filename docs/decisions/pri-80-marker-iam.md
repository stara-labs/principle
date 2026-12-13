# PRI-80: Isolate the staging marker's Cloud Run permissions

## Proposed policy

Keep the existing marker service and its CI workflows. Replace the two marker
CI identities' **unconditional project-level** Cloud Run Developer binding with
the same role on the existing marker service only. Move the release identity's
project-level Cloud Run Invoker binding to that service. Preserve the marker's
existing IAP binding and the separate staging-address, Artifact Registry,
state-bucket, and runtime identity bindings.

The two marker identities receive a project custom role,
`PrincipleMarkerOperationReader`, containing only `run.operations.get` and
`resourcemanager.projects.get`, for asynchronous operation polling and project
lookup. This role cannot update, create, delete or invoke a workload. It
replaces neither Cloud Run service roles nor Artifact Registry access.
Recreating the marker with `run.services.create` is a separately authorized
recovery operation, not a steady-state CI ability.

## Evidence and gates

- Ordinary releases call Cloud Run v1 ReplaceService, then read the service and
  revision, run the authenticated SHA smoke, and verify anonymous denial.
- Infrastructure maintenance calls Cloud Run v2 Get/UpdateService and polls its
  operation. Its reviewed plan/apply and separate address workflow are not
  tested by a green ordinary marker release. Historical audit reads showed
  updates and an initial CreateService. The latter grant is intentionally not
  retained.
- Check test coverage in the [Policy Simulator replay](https://docs.cloud.google.com/policy-intelligence/docs/simulate-iam-policies),
  not just reported diffs. A skipped or unsupported marker access is not a
  pass. A successful replay cannot prove denial on a service that does not exist.
- Apply only after review of a fresh project/service policy pair, simulator
  outcome and a safe validation window. Confirm no marker release is active.
  Install marker-local grants first while the old grants still work. Apply the
  reviewed project patch second, preserving unrelated members, policy version,
  audit config and etags. Use additive service bindings or an etag-guarded
  service policy; never overwrite an unrelated change to IAP.
- After narrowing, verify effective access before counting a marker release as
  evidence. [IAM changes propagate asynchronously](https://docs.cloud.google.com/iam/docs/access-change-propagation);
  neither policy readback nor a fixed delay proves the old access is gone.
  Record the removal time and check both identities: marker update must be
  allowed on the marker, release invocation must be allowed there, and
  project-level service creation must not be allowed for either identity.
  If any result is indeterminate, do not count a release as proof. Then check
  the next authorized normal marker release at its exact commit and its smoke
  checks. For maintenance, verify the
  effective permissions and run a read-only OpenTofu refresh/plan; do not
  apply infrastructure just to prove access. Once the synthetic app exists,
  verify its identity and effective update/invocation/job-execution denial for
  both old principals. The hostname stays on the marker throughout this work.

If marker verification fails, restore only the two removed project Developer
memberships and the release identity's project Invoker membership using fresh
policy etags. Remove the scoped additions only if necessary and confirmed to
have been added by this operation. Do not restore an entire old policy over
anyone else's changes. Reverify IAP and the marker's serving revision.

## Read-only policy preparation

`scripts/ops/marker_iam_plan.py` takes fresh live project and service policy
snapshots and emits two proposed policies and a combined replay request.
Use a private directory, keep those files out of Git and PR logs, and do not
copy policy data into Linear. The helper never changes IAM. It rejects
missing etags, unexpected base grants, and known alternate broad Run grants.
The helper only inspects the supplied policy documents. It cannot rule out
custom-role or inherited permissions; verify effective access separately.

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests/ops -p test_marker_iam_plan.py
```

## December 13 staging checkpoint

The overlap grants were written and read back: both marker CI identities have
service-local Developer and project operation-read access; the release
identity also has marker-local Invoker. Their prior project Developer grants
and the old release Invoker grant are still in place. The IAP binding was not
changed. These are redundant grants, not evidence of effective isolation.

The combined Policy Simulator replay succeeded but sampled only two
historical accesses, both unchanged. That does not cover both marker CI paths
and is not a removal authorization. The marker WIF providers accept only
their designated workflows on a main push; no alternate dispatch or broader
federation is needed. Coordinate the removal with a controlled ordinary main
release and rollback, and confirm maintenance through a separately scoped
read-only check. Do not use a marker infrastructure apply as the test.
