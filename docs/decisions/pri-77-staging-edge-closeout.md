# PRI-77: Close out the private staging cutover

**No live change is authorized by this document.** The original cutover
switched the backend from the marker to the app outside OpenTofu. Keep
the [adoption revision](https://github.com/stara-labs/principle/tree/f8eecf4667f487959d525e7b3f90769d0ac8b72a/infra/staging-edge)
and [retirement configuration](../../infra/staging-edge/) separate.
Do not use retirement configuration to import or repair the app route.

## Retirement record

On December 22, 2026, the approved plan removed the detached staging marker
service. Cloud Run returned `NOT_FOUND` and the regional service list confirmed
absence. The bootstrap state had no resources or outputs. Its previous
generation remained readable and the other five state generations were unchanged.

The protected route still served the verified app revision. The edge plan
showed no changes. Anonymous requests redirected to Google sign-in and the
signed-in reviewer confirmed Sample return after deletion.

The [former bootstrap root](https://github.com/stara-labs/principle/tree/b6e2b4f0771dfbc8e89e9c9f04d021afc6ec1870/infra/staging)
and its dedicated offline validation retired together. Keep the empty state
and its history. The [edge checks](../../infra/staging-edge/app.tf) still
reject a marker target. Recover only to a verified customer app revision.

Use the route checks below for ongoing verification. The adoption and
retirement steps document the completed transition. Do not replay them.

## Verify the protected route

1. Pin the staging project and approved operator. Check the reserved address,
   DNS, certificate, TLS policy, HTTPS listener and URL map through to the
   existing backend. Verify the backend identity and Google-managed IAP,
   both approved reviewers and no additional access. Keep identities private.
2. Verify a single regional serverless endpoint for the app with no tag or
   URL mask. Confirm load-balancer ingress, Cloud Run invoker IAM enforcement,
   effective access for IAP and the private smoke caller, and no public grant. Check the serving revision,
   traffic and digest independently against the release receipt.
3. Inspect current states in **both** staging buckets, including workspaces.
   Record state generations privately. Check resources by remote ID, role
   and principal, even under different names. Stop on missing evidence,
   overlapping ownership or concurrent writes.

| Before adoption | State prefix | What to verify |
| --- | --- | --- |
| Address and edge | `staging-edge-ip`, `staging-edge` | IP owner, frontend, backend, IAP reviewer, old endpoint and marker grant |
| Bootstrap | `cloud-run/bootstrap` | Deletion-protected marker service |
| Separate app bucket | `cloud-run/app` | Customer service, smoke binding and any ownership of the app endpoint or IAP invocation |

Before adoption, confirm neither app resource has another owner. Never
move a marker address onto an app resource or import into two states.
Verify versioning, recovery and authorized readers of the edge state. A
future state write will persist the service policy read by the data source,
even though this root manages only the IAP agent's invocation grant.

## Review adoption before retirement

Use a fresh checkout of the adoption revision with the pinned tools and
verified edge state.
Supply the existing approved reviewer through the protected
`TF_VAR_staging_iap_member` environment variable. Run privately in
`infra/staging-edge`, outside CI. Keep logs and plan files restricted.

```sh
umask 077
tofu init -input=false -lockfile=readonly
tofu plan -input=false -lock=false -detailed-exitcode
```

Inspect the full plan. An unlocked plan is speculative. Never apply it.

- Before adoption, expect exit 2 **only** for two imports, the existing app
  endpoint and the IAP agent's individual invoker grant. Confirm the exact IDs
  in the plan. After adoption expect exit 0 with no imports.
- In either case require no remote changes across the entire root. Verify
  the existing backend, URL map, HTTPS frontend, IAP, approved grants and
  marker individually. Check the [serving app separately](../../infra/staging-app/README.md#reconcile-an-existing-release).
- Compare refresh differences with independent readback. The saved backend
  can reference the old marker even when the live route is correct. Inspect
  IAP metadata and grant changes carefully. An earlier backend update required
  repair of managed IAP. Stop on unexplained drift, missing evidence, unknown
  security-sensitive values or any create, update, replacement or deletion.
  Never mask differences with ignored fields or a targeted plan.

## Adoption and retirement are separate decisions

1. Obtain approval for the exact state-only plan, including any refresh
   of the old backend reference. Recheck state generations, recoverability
   and ownership. Require a fresh locked plan matching the reviewed imports
   and refresh differences before any write. Stop on any resource mutation.
2. Repeat the no-change plan and live route checks. Confirm signed-out
   redirects and the signed-in synthetic sample. Recover routing only to a
   verified app revision. Never route traffic back to the marker or revert
   wholesale to a commit that restores automatic edge applies.
3. Verify no consumers remain, including other load balancers, direct callers
   and old jobs. Confirm effective denial for retired CI identities. Record
   the approved recovery path, current state generations and rollback owner.

## Retire the marker in order

Use a fresh full plan for **each** change. Require independent review and
owner approval for that exact locked plan. Stop on unexpected differences,
unknown values, stale evidence or changes in another root. Keep operator
plans, identities and rollback evidence private. No targeted plans, state
removals or whole-root destroy commands.

1. **Detach the marker.** In `staging-edge` require precisely these two
   deletes and nine unchanged managed resources, with no imports. Check
   both remote IDs before deleting anything.

   | Address | Required target |
   | --- | --- |
   | `google_cloud_run_v2_service_iam_member.iap_invoker` | IAP agent's individual invoker grant on `principle-staging-marker` only |
   | `google_compute_region_network_endpoint_group.marker` | Legacy regional endpoint `principle-staging-edge` targeting the marker |

   Preserve the same-named global frontend and backend, app endpoint and
   invocation grant, reviewers, TLS, DNS, static address, shared identities
   and both state buckets. Confirm a clean edge plan and that neither
   legacy resource remains. The bootstrap service stays protected here.
2. **Release deletion protection separately.** In `cloud-run/bootstrap`
   require exactly one resource, `google_cloud_run_v2_service.marker`.
   Verify the existing service, immutable image, template and traffic.
   Only the deletion protection flag may change from true to false.
   Reject a new revision, image, grant or traffic change. Verify the flag
   is false in the saved state before considering deletion.
3. **Remove the service.** With protection released, retain the original
   backend and provider and omit the service declaration. Require a single
   delete for the exact marker service. Check its attached policy before
   deletion. Verify the service is absent and the bootstrap state is empty
   before removing the root and its dedicated offline check from the repo.

After each change, verify the protected route, serving revision, digest,
signed-in sample, signed-out redirects and state ownership again. On a
partial result, stop and reconcile actual resources against state. Do not
replay a stale plan. If the service survives a failed or deferred deletion,
review a protection-only restoration. Keep customer traffic on a verified
app revision throughout.

## Evidence to retain

- **PRI-77**: Link the exact observed serving revision/digest, migration and
  smoke results, and signed-in/signed-out route checks in the approved
  evidence location. Track state reconciliation and the marker handoff
  separately from publication of the tested image.
- **PRI-21**: Retain independent acceptance of Google sign-in, readiness and
  the synthetic sample on the protected hostname. Publish machine-readable
  CI evidence tied to the serving revision and deployed digest. A manual
  browser check is useful but does not replace those remaining checks.
- **PRI-80**: Verify effective denial for the retired marker identities on
  the actual app service and jobs. Check update, invocation and job execution
  permissions as applicable using policy evaluation, not a live mutation.
  A missing resource or inconclusive policy result is not a denial.

Keep raw plans, state, identity details and cloud diagnostic output out of the
public repository and public CI. Do not change production or widen access.
