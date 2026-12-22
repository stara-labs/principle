# Validate an environment destination

[main.tf](main.tf) checks an explicit proposal against the
[state map](../../README.md#state-and-resource-map). It returns the expected
destination only when the proposal matches.

| Input | Accepted value |
| --- | --- |
| `environment` | `staging` or `production` |
| `root` | `address`, `edge`, `network`, `application` or `operator` |
| `destination` | An object with `project`, `bucket` and `prefix` strings for staging. Supply `null` for inactive production. |

```mermaid
---
config:
  themeCSS: |
    .node .label-container { filter: none; }
    .edgeLabel rect.background { opacity: 1; filter: contrast(1.25); rx: 4px; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 240
---
flowchart TD
    Input["Environment and root"] --> Known{"Supported pair?"}
    Known -->|No| Reject["Plan error"]
    Known -->|Yes| Compare{"Destination matches?"}
    Compare -->|No| Reject
    Compare -->|Yes| Choice{"Environment?"}
    Choice --> State["Staging returns exact state"]
    Choice --> Null["Production returns null"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Input entry
```

The `destination` output has no side effects. The caller supplies the values.
This module cannot inspect a backend or prevent a client from initializing
one. No current root invokes it. Run the
[offline commands](../../README.md#check-destinations-offline) to exercise
the [plan tests](../../../tests/ops/infrastructure/environment.tftest.hcl).
