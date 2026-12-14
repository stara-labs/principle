# PRI-77: Close out the private staging cutover

**Do not apply the checked-in marker-era edge configuration to live staging.**
The first live cutover switched the protected hostname to the app outside the
edge OpenTofu workflow. The [edge root](../../infra/staging-edge/main.tf) still
declares the marker backend and its IAP invoker grant. The
[edge workflow](../../.github/workflows/staging-edge.yml) rejects updates and
replacements, but that CI guard does not protect a manual apply. Do not use
the marker as a rollback target.

This note does not reconcile state, authorize an apply, or close the tickets.

## Review and adopt the existing route

1. From a fresh checkout, read the existing staging URL map, backend and its
   serverless endpoint group, IAP configuration and membership, and the app's
   ingress and invoker bindings. Independently read the serving revision and
   image digest. Confirm this is staging and that the endpoint group targets
   the app; a published registry digest or a latest-ready revision is not
   evidence of what is serving. Stop if read access or evidence is unavailable.
2. In an isolated checkout, prepare configuration matching the observed
   live route. Determine which state owns the app endpoint group and IAP
   invoker binding before preparing any imports. Do not put either resource
   under two states. Preserve the current URL map, backend identity and
   Google-managed IAP, approved principals, HTTPS frontend, DNS and
   certificate. Do not remove the marker within the adoption plan.
3. Review a speculative plan without applying it. Show the proposed state
   adoption separately from remote actions. Require an explicit no-op for
   the existing backend, URL map, HTTPS frontend, IAP access and serving app
   resources. Reject any change to a live binding even if it appears unrelated
   to traffic: a backend update during cutover required repair of managed IAP.
   If the plan shows drift, unknown security-sensitive values, or a remote
   mutation to a live binding, stop rather than widening the guard. State
   adoption also requires its own approved plan and verification.
4. Only after a reviewed adoption, rerun the plan and confirm the live
   route and IAP are unchanged. Test the signed-in synthetic sample and the
   signed-out redirect again. Keep any marker resource retirement separate.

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
