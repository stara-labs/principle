# PRI-77: Close out the private staging cutover

**Review only. Do not write state or remove resources.** The cutover
switched the live backend to the app outside OpenTofu. The [edge
root](../../infra/staging-edge/) now looks up the existing app endpoint and
its invoker policy. The [import blocks](../../infra/staging-edge/imports.tf)
propose two state entries and leave both marker addresses in place.
An offline test or a release smoke result cannot establish state ownership.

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

| Expected configuration | State prefix | What to verify |
| --- | --- | --- |
| Address and edge | `staging-edge-ip`, `staging-edge` | IP owner, frontend, backend, IAP reviewer, old endpoint and marker grant |
| Bootstrap | `cloud-run/bootstrap` | Deletion-protected marker service |
| Separate app bucket | `cloud-run/app` | Customer service, smoke binding and any ownership of the app endpoint or IAP invocation |

Before adoption, confirm neither app resource has another owner. Never
move a marker address onto an app resource or import into two states.
Verify versioning, recovery and authorized readers of the edge state. A
future state write will persist the service policy read by the data source,
even though this root manages only the IAP agent's invocation grant.

## Review the plan without applying

Use a fresh checkout with the pinned tools and verified existing edge state.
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
3. After independent verification, review a **separate** retirement plan.
   Confirm no remaining consumers, remove only the legacy invocation grant
   and endpoint, then address deletion protection and the isolated marker
   service in the bootstrap state. Preserve the state buckets, address,
   frontend, app, approved access, shared identities and DNS. Recheck
   serving traffic, access and state after each authorized change.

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
