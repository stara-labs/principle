# Principle applications

Start with the browser that sends the request. The customer site and internal
operator panel use separate servers. A page in the source tree is available
only when its server registers the route and the caller has access.

| Directory | Responsibility | Start tracing here |
| --- | --- | --- |
| [web](web/README.md) | Customer pages | [App.tsx](web/src/App.tsx) selects a view from the browser path. |
| [api](api/README.md) | Customer HTTP server and database access | [server.ts](api/src/server.ts) handles built-in requests and accepts additional route registrations. |
| [operator](operator/README.md) | Internal onboarding and firm feature controls | [service.ts](operator/server/service.ts) assembles the operator server separately from the customer API. |

## Follow a request

Start at a box with a thicker indigo border in each flowchart. Follow the
arrows to see which component handles each step. The labels on the arrows
describe requests, conditions or results.

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    .edgeLabel .label text { color-scheme: light dark; fill: #4f4f58; fill: light-dark(#4f4f58, #c9c9d0); }
    .edgeLabel rect.background { color-scheme: light dark; color: #fff; color: light-dark(#fff, #0d1117); fill: currentColor; stroke: currentColor; stroke-width: 6px; opacity: 1; }
    .edgeLabels text { font-size: 14px; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 400
---
flowchart TB
    Web["Customer browser"] -->|"POST /api/organization/entry"| API["Customer API"]
    API --> Records["Organization repository"]
    Records -->|"Protected entry function"| DB[("PostgreSQL")]
    Panel["Operator browser"] -->|"Internal requests"| Server["Operator server"]
    Server -->|"Verified operator"| Repo["Operator repository"]
    Repo -->|"Scoped routines"| DB

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Web,Panel entry
```

The [customer build](../Dockerfile) can serve the web bundle from the API.
The [operator build](operator/Dockerfile) has its own entry point. Sharing
a database does not share a session or grant one service the other's rights.

## Find the database contract

- [Customer repositories](api/src/database/README.md) connect module calls to
  stored data. Start here for a readiness check, membership change or session check.
- [Operator database checks](operator/server/database/README.md) explain the
  two startup privilege checks and the calls available to each login.
- The [Prisma schema](../deploy/database/prisma/schema.prisma) defines the
  models. [Versioned migrations](../deploy/database/prisma/migrations/) install
  tables, constraints and protected routines through the separate tools image. Use the [generated ERDs](../docs/engineering/database.md)
  to verify actual foreign keys and the [update instructions](../docs/engineering/database.md#updating-this-reference)
  when the schema changes.

For setup and verification, see [local testing](../docs/engineering/testing.md#local-stack)
and the [contribution guide](../CONTRIBUTING.md).
