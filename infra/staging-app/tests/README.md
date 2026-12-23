# Customer infrastructure plans

Run [the offline checks](../README.md#checks-for-this-pr) from the parent
directory. OpenTofu discovers the test files here and plans
[the application root](../main.tf) against a mock Google provider.

| File | Observable behavior |
| --- | --- |
| [staging_app.tftest.hcl](staging_app.tftest.hcl) | Bootstrap omits the service and migration job. Default release plans keep the runtime on the original cluster and scope the migrator to the replacement, its own credential and tools digest. Mutable or misassigned images fail validation. |
| [observed_release.tftest.hcl](observed_release.tftest.hcl) | Plans preserve the qualified revision and each workload's own client version. Invalid revision names and missing version values fail. |
| [observed-release.json](observed-release.json) | Synthetic release inputs with distinct migration and runtime credential versions. The transition tests override only the relevant fields in each plan. |
| [runtime_transition.tftest.hcl](runtime_transition.tftest.hcl) | Check each phase’s runtime grants and service template. Reject unknown phases, missing observations and inappropriate credential pins. |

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
flowchart TD
    Inputs["Network and release inputs"] --> Plan["Mock app plan"]
    Plan --> Bootstrap["Private database bootstrap"]
    Plan --> Release["Service and job boundaries"]
    Plan --> Existing["Observed release metadata"]
    Plan --> Transition["Runtime access and target by phase"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Inputs entry
```

Each plan starts independently. `disconnected` removes both original runtime
grants. `stopped` keeps those grants absent and stops the original database.
`bound` grants access only to the replacement and keeps the original
service template. Only `prisma` reconciles the new revision’s instance and
credential reference. The plans cannot establish that an operator applied
them in order or that revocations took effect.

The tests neither execute jobs nor read current traffic. Use
[release readback](../README.md#reconcile-an-existing-release) for that evidence.
