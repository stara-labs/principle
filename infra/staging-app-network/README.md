# Private staging network

[main.tf](main.tf) enables the Cloud SQL Admin and Secret Manager APIs,
creates the VPC and subnet, and reserves an internal peering range for
private services access. The [provider lock](.terraform.lock.hcl) pins the
Google provider. This root creates no database, workload or IAM grant.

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
    VPC["Staging VPC"] --> Subnet["Regional subnet"]
    VPC --> Range["Internal range"]
    Range --> Peer["Private services access"]
    VPC --> Peer
    Subnet --> Workloads["Direct VPC egress"]
    Peer --> DB["Private Cloud SQL"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class VPC entry
```

There are no input variables or exported outputs. The
[customer root](../staging-app/) takes the existing network and subnet
names as inputs. The [operator service](../staging-admin/main.tf) names
the same resources explicitly. Review both callers before changing either
name. The internal range is separate from the [public address](../staging-edge-ip/).

From this directory, validate the pinned configuration without loading
remote state. Provider installation may need registry access.

```sh
tofu fmt -check
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
```
