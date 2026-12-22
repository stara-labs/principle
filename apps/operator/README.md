# Internal operator app

[Applications](../README.md) · [Service contract](../../docs/engineering/operator-service.md)

Named Principle operators use this separate web service to issue or replace a
first administrator invitation and manage released features for assigned firms.
Its staging profile supports synthetic delivery only. The customer application
does not host these pages.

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
flowchart LR
    Browser["Operator browser"] -->|Protected HTTPS| Service["Node service"]
    Service -->|Page and assets| UI["Built React panel"]
    UI -->|Same-origin requests| Service
    Service -->|Named login| Work["Assignments and firm decisions"]
    Service -->|Observer login| Sink["Synthetic delivery and evidence"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Browser entry
```

| Path | Responsibility |
| --- | --- |
| [server/](server/README.md) | Starts the listener, verifies identity and routes requests to the appropriate database login. |
| [web/](web/README.md) | Builds both operator pages from one HTML entry point. |
| [package.json](package.json) | Declares the private workspace and server dependencies for private database connectivity, PostgreSQL and signed assertions. |
| [Dockerfile](Dockerfile) | Builds the panel, collects the server and SQL files, then starts `server/service.ts` as a non-root user. |
| [Dockerfile.dockerignore](Dockerfile.dockerignore) | Limits the repository build context to named inputs, including the shared theme and font license. |

When adding a module, check the build context and artifact copies together.
The [artifact test](../../tests/ops/operator-artifact.mjs) checks packaged files
and route isolation. The [runtime test](../../tests/ops/operator-runtime.mjs)
exercises the image entry point.
