# Protected route plans

[route.tftest.hcl](route.tftest.hcl) supplies mock endpoint and service
policy data to the [app checks](../app.tf). It verifies the sole backend
target, IAP enforcement, and the service, role and principal of the invocation
grant in the [edge root](../main.tf).

```mermaid
---
config:
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 240
---
flowchart TD
    Endpoint["Mock endpoint"] --> Checks["Route checks"]
    Policy["Mock service policy"] --> Checks
    Checks --> Valid["Protected app route"]
    Checks --> Invalid["Expected plan error"]
```

Negative cases include a marker target, revision tag, URL mask, missing
or conditional invoker and public access. Run the
[parent check sequence](../README.md#check-the-configuration-locally)
for this revision. Mock plans cannot confirm actual bindings or state ownership.
