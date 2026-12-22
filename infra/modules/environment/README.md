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
```

The `destination` output has no side effects. The caller supplies the values.
This module cannot inspect a backend or prevent a client from initializing
one. No current root invokes it. Run the
[offline commands](../../README.md#check-destinations-offline) to exercise
the [plan tests](../../../tests/ops/infrastructure/environment.tftest.hcl).
