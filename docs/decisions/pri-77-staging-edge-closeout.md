# PRI-77: Close out the private staging cutover

**Review only. Do not apply, import or remove resources.** The cutover
switched the live backend to the app outside OpenTofu. The [edge
root](../../infra/staging-edge/) now looks up the existing app endpoint and
its invoker policy. It leaves marker resources at their old state addresses.
An offline test or a release smoke result cannot establish state ownership.

## Verify the protected route

1. Pin the staging project and approved operator. Check the reserved address,
   DNS, certificate, TLS policy, HTTPS listener and URL map through to the
   existing backend. Verify the backend identity and Google-managed IAP,
   both approved reviewers and no additional access. Keep identities private.
2. Verify a single regional serverless endpoint for the app with no tag or
   URL mask. Confirm load-balancer ingress, effective invocation by IAP and
   the private smoke caller, and no public grant. Check the serving revision,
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

A lookup gives no write ownership. If either app resource is unmanaged,
record that explicitly before proposing adoption. Never move a marker
address onto an app resource or import into two states.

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

Inspect the full plan and refresh differences. A read failure or exit code
2 stops this review. Require explicit no changes for the existing route,
frontend, IAP, grants and marker. Verify the serving app separately in its
own scope. Reject unknown security-sensitive values and any proposed
create, update, replacement or deletion. A past backend update required
repair of managed IAP. Never hide differences with ignored fields or a
targeted plan. A plan without locks is speculative and must never be applied.

## Adoption and retirement are separate decisions

1. Obtain approval for the exact state-only plan, including any refresh
   of the old backend reference. Recheck state generations, recoverability
   and ownership before a write. Stop on any resource mutation.
2. Repeat the no-change plan and live route checks. Confirm signed-out
   redirects and the signed-in synthetic sample. Recover routing only to a
   verified app revision. Never route traffic back to the marker.
3. After independent verification, review a **separate** retirement plan.
   Confirm no remaining consumers, remove only the legacy invocation grant
   and endpoint, then address deletion protection and the isolated marker
   service in the bootstrap state. Preserve the state buckets, address,
   frontend, app, approved access, shared identities and DNS. Recheck
   serving traffic, access and state after each authorized change.

## Evidence still needed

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
