# Infrastructure modules

[State ownership](../README.md#state-and-resource-map) stays with the roots.
The only module here, [environment](environment/), checks proposed state
destinations offline. It has no provider, remote state or deployment target.

```mermaid
---
config:
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 240
---
flowchart LR
    Inputs["Proposed root and state"] --> Check["environment"]
    Check --> Match["Staging match"]
    Check --> Off["Inactive production"]
    Check --> Err["Plan error"]
```

The [migration plan](../README.md#reusable-modules-and-independent-roots)
describes where resource modules would fit after independent review.
