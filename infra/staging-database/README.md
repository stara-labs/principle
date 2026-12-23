# Private staging database for Prisma

[PRI-98](../../docs/decisions/pri-98-prisma.md) needs a fresh cluster because
PostgreSQL login roles survive replacement of a database on the same instance.
[main.tf](main.tf) owns the serving Prisma instance and its database.
It uses the [existing private network](../staging-app-network/).
The customer service and migration job use this instance. The
[customer root](../staging-app/) proposes deletion of the original
instance while it is still tracked. Follow the [retirement procedure](../staging-app/private-db-bootstrap.md#retire-the-previous-cluster)
in that root. Neither removal nor traffic switching belongs here.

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
    VPC["Existing staging VPC"] --> Instance["Private PostgreSQL 17"]
    Instance --> Database["principle_staging"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class VPC entry
```

## Review the boundary

Use the default workspace in the restricted staging app bucket under the
separate `cloud-sql/prisma` prefix. This root takes no inputs, exports no
outputs and reads no other root's state. A first plan must contain exactly
two creates and no other changes.

| Address | Expected result |
| --- | --- |
| `google_sql_database_instance.prisma` | `principle-staging-prisma` in `us-central1`, Enterprise, zonal, `db-custom-1-3840`, 10 GB SSD with automatic growth. Private encrypted connections only. Public IPv4 and the Data API stay off. |
| `google_sql_database.prisma` | `principle_staging` on the Prisma instance. OpenTofu protects the database and instance from deletion. Cloud SQL also protects the instance. |

For a first install, stop if the destination already exists, the plan differs
or cost is unapproved. Once provisioned, require a no-change plan for this
root during customer cutover and retirement. Automated backups and point-in-time
recovery are off for this synthetic target. The old revision required its
own database and credential. It cannot serve as a fallback after the approved
interruption. Rebuild evidence does not prove restoration of previous records.

Follow the [rebuild approvals](../staging-app/private-db-bootstrap.md#approve-the-development-rebuild)
and [private cutover receipt](../staging-app/private-db-bootstrap.md#one-private-cutover-receipt).
Provisioning alone grants no workload access. Separate approvals cover roles,
IAM, credentials, migration, traffic and retirement.

## Check offline

Run from this directory with OpenTofu 1.13.10. The [provider lock](.terraform.lock.hcl)
pins the Google provider. Installation may need registry access on a fresh machine.
The [mock plans](tests/) use no cloud credentials or remote state.

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```
