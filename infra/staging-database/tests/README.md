# Staging database plan checks

Run [the offline checks](../README.md#check-offline) in the parent directory.
[staging_database.tftest.hcl](staging_database.tftest.hcl) plans
[the replacement database](../main.tf) with a mock Google provider.
Each named case checks one expected property.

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
    Plan["Mock database plan"] --> Target["Instance and database"]
    Plan --> Capacity["Tier and storage"]
    Plan --> Access["Private encrypted access"]
    Plan --> Safety["Deletion and backup policy"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Plan entry
```

These checks cannot establish the live resource count, VPC reachability,
permissions or target identity. Review the authorized plan and independently
verify the deployed target before any connection or cutover.
