# Staging bootstrap marker

The protected hostname serves the customer app. The marker image source and
its CI smoke check are [archived in Git](https://github.com/stara-labs/principle/tree/c980e9f5de0a62fc75244834e13a6e39d3ab6e97/deploy/staging-marker).
Never redeploy the marker or use it for rollback. A merge does not apply this root.

Keep this OpenTofu root and its offline validation while the resource is
managed. Leave deletion protection on until the app route has passed
independent verification and the old grant and endpoint are absent. Follow the
[edge closeout](../../docs/decisions/pri-77-staging-edge-closeout.md)
to reconcile ownership and verify the app route and IAP before a separately
approved retirement plan. Keep the shared state bucket, address and DNS intact.

## Remaining resource

[main.tf](main.tf) manages one Cloud Run service and exports no outputs.
The live `image` digest and `observed_gcloud_version` preserve the existing
revision. The optional `release_marker_protection` input defaults to false.
No new image is required for offline validation.

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 400
---
flowchart LR
    Image["Archived image digest"] --> Marker["Legacy service"]
    Marker --> Probe["Startup probe at /commit.txt"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Image entry
```

The probe describes the obsolete container contract. Consult the
[ownership map](../README.md#state-and-resource-map) for the separate
customer service, edge and address.

## Review deletion protection

[This root](main.tf) keeps the service protected by default. OpenTofu also
blocks replacement while this declaration is present. Removing the declaration
removes that safeguard. Service removal requires a later review.

1. Follow [PRI-77](../../docs/decisions/pri-77-staging-edge-closeout.md#retire-the-marker-in-order).
   Confirm the old endpoint and invocation grant are gone, the protected app
   still serves the sample and only this root owns the marker. Verify state
   recovery and the current generation. Stop on a missing or changed service.
2. In a private workspace supply the **live** immutable marker image as
   `TF_VAR_image`. Match the sole serving revision to its registry digest.
   Verify the service client is `gcloud` and supply its recorded version as
   `TF_VAR_observed_gcloud_version`. The older state can predate image pushes
   and the restriction to internal ingress. Verify each refresh difference
   independently, including the disabled default URL. Stop on unexplained drift.
3. With the pinned tools, initialize the existing backend. Before release,
   leave `release_marker_protection` unset and require a full plan with no
   resource changes. For the release plan alone, explicitly set
   `-var=release_marker_protection=true`. Require a fresh locked full plan
   with exactly one in-place change, `deletion_protection` from true to false.
   Reject any change to the revision, template, image, traffic, ingress or IAM.
4. Obtain independent review and owner approval for that exact saved plan
   before applying it. Verify the flag in state and repeat the protected
   route checks. Keep the flag input out of persistent configuration. If
   deletion is deferred, review a protection-only restoration using the
   default. Never apply a historical plan.

## Retire the marker release path

The address-only workflow replaced marker deployment under PRI-80.
The [original transition checklist](https://github.com/stara-labs/principle/blob/c980e9f5de0a62fc75244834e13a6e39d3ab6e97/infra/staging/README.md#retire-the-marker-release-path)
records the former workflows and grant removals. Do not rerun them.

- Verify effective write denial for both retired CI identities against the
  app service and jobs. A disabled workflow alone cannot establish denial.
- Preserve address-only permissions, federation, IAP invocation and runtime
  identities until their owners separately review any changes.
- Keep rejecting any protected route that targets the marker. Use the
  [app release sequence](../staging-app/README.md) for app verification.
