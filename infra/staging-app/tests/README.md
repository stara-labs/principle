# Customer infrastructure plans

Run [the offline checks](../README.md#checks-for-this-pr) from the parent
directory. Each named case plans the [app root](../main.tf) with a mock
Google provider and one expected outcome.

| File | What it checks |
| --- | --- |
| [observed-release.json](observed-release.json) | Shared synthetic release. Different image digests, credential versions and client versions make swaps visible. |
| [observed_release.tftest.hcl](observed_release.tftest.hcl) | Preserve the serving revision and each workload's client metadata. Reject incomplete inputs, unsafe pins, the wrong image and an explicit request for the retired database. |
| [staging_app.tftest.hcl](staging_app.tftest.hcl) | Keep the service and migration job on the same instance with separate identities, connector grants and credentials. Check private routing, startup, the tools digest, single-task execution and retry policy. |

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
    Inputs["Synthetic release and network"] --> Plan["Mock app plan"]
    Plan --> Existing["Serving revision and client versions"]
    Plan --> Runtime["App with runtime credential"]
    Plan --> Migration["Tools job with migration credential"]
    Runtime --> Instance["Staging Prisma instance"]
    Migration --> Instance
    Plan --> Rejected["Rejected release inputs"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Inputs entry
```

The app root no longer provisions a database or switches between instances.
The [database plans](../../staging-database/tests/) check private networking,
encryption and deletion protection. Keep the [release readback](../README.md#reconcile-an-existing-release)
separate. Mock plans cannot verify deployed images, traffic, effective IAM,
database connections or a successful migration.
