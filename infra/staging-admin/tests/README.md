# Operator infrastructure plans

[contract.tftest.hcl](contract.tftest.hcl) runs mock Google provider plans
from the [operator root](../main.tf). Use the
[offline checks](../README.md#check-without-a-cloud-account) from its directory.

```mermaid
---
config:
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 240
---
flowchart TD
    Inputs["Release and operators"] --> Plan["Mock operator plan"]
    Plan --> Bootstrap["No service or runtime grants"]
    Plan --> Protected["IAP and pinned config"]
    Plan --> Rejected["Expected input error"]
```

The bootstrap checks require no service, config access, reviewer binding
or SQL grant. The release checks verify load balancer ingress, disabled
default URL, IAP, the invocation identity, reviewer count, private-range VPC
egress and the config version. A production image or public
reviewer must fail. These checks cannot establish effective access or
qualify a real operator session.
