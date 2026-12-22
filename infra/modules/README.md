# Infrastructure modules

[State ownership](../README.md#state-and-resource-map) stays with the roots.
The only module here, [environment](environment/), checks proposed state
destinations offline. It has no provider, remote state or deployment target.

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
    Inputs["Proposed root and state"] --> Check["environment"]
    Check --> Match["Staging match"]
    Check --> Off["Inactive production"]
    Check --> Err["Plan error"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Inputs entry
```

The [migration plan](../README.md#reusable-modules-and-independent-roots)
describes where resource modules would fit after independent review.
