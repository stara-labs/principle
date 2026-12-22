# Staging bootstrap marker

The protected hostname serves the customer app. The marker image source and
its CI smoke check are [archived in Git](https://github.com/stara-labs/principle/tree/c980e9f5de0a62fc75244834e13a6e39d3ab6e97/deploy/staging-marker).
Do not apply this root, redeploy the marker or use it for rollback.

Keep this OpenTofu root and its offline validation while the resource is
managed. Leave deletion protection on until the app route has passed
independent verification and the old grant and endpoint are absent. Follow the
[edge closeout](../../docs/decisions/pri-77-staging-edge-closeout.md)
to reconcile ownership and verify the app route and IAP before a separately
approved retirement plan. Keep the shared state bucket, address and DNS intact.

## Remaining resource

[main.tf](main.tf) accepts the historical digest-pinned `image` input.
It declares one deletion-protected Cloud Run service in the bootstrap
state and exports no outputs. No new image is required for offline validation.

```mermaid
---
config:
  themeCSS: |
    .node .label-container { filter: none; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 240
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
