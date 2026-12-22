# Operator infrastructure plans

[contract.tftest.hcl](contract.tftest.hcl) runs mock Google provider plans
from the [operator root](../main.tf). Use the
[offline checks](../README.md#check-without-a-cloud-account) from its directory.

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
    Inputs["Release and operators"] --> Plan["Mock operator plan"]
    Plan --> Bootstrap["No service or runtime grants"]
    Plan --> Protected["IAP and pinned config"]
    Plan --> Rejected["Expected input error"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Inputs entry
```

The bootstrap checks require no service, config access, reviewer binding
or SQL grant. The release checks verify load balancer ingress, disabled
default URL, IAP, the invocation identity, reviewer count, private-range VPC
egress and the config version. A production image or public
reviewer must fail. These checks cannot establish effective access or
qualify a real operator session.
