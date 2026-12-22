# Protected route plans

[route.tftest.hcl](route.tftest.hcl) supplies mock endpoint and service
policy data to the [app checks](../app.tf). It verifies the sole backend
target, IAP enforcement, and the service, role and principal of the invocation
grant in the [edge root](../main.tf).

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
    Endpoint["Mock endpoint"] --> Checks["Route checks"]
    Policy["Mock service policy"] --> Checks
    Checks --> Valid["Protected app route"]
    Checks --> Invalid["Expected plan error"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Endpoint,Policy entry
```

Negative cases include a marker target, revision tag, URL mask, missing
or conditional invoker and public access. Run the
[parent check sequence](../README.md#check-the-configuration-locally)
for this revision. Mock plans cannot confirm actual bindings or state ownership.
