# Customer API

[Applications](../README.md) · [Source and routes](src/README.md) · [Database access](src/database/README.md)

The customer API starts a Node HTTP server. By default it serves health
checks and a synthetic record. It can also serve the customer web build.
The [private staging profile](../../infra/staging-app/README.md#managed-customer-entry)
can register protected onboarding and firm features. The [operator service](../operator/README.md) has its own entry point.

| Path | Purpose |
| --- | --- |
| [package.json](package.json) | Defines the private `@principle/api` workspace, start and test scripts, PostgreSQL driver, query builder and connector dependencies. |
| [src/](src/README.md) | Contains the HTTP server, optional feature handlers, identity verification and database adapters. |

## What starts the server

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
flowchart TD
    Start["npm start in apps/api"] --> Main["server.ts"]
    Main -->|"optional database"| DB["openDatabasePool → prepareDatabase"]
    Main -->|"optional web root"| Server["createApiServer"]
    DB --> Server
    Host["Protected host only"] -->|"settings and adapters"| Onboard["onboarding"]
    Onboard -->|"web root and registered routes"| Server
    Server --> HTTP["Node HTTP server"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Start,Host entry
```

`server.ts` calls `listen` when run directly. The `onboarding` factory returns
a server for its caller to start. The default command supplies no feature
handlers. Importing a module alone cannot expose an endpoint.

## Try the default path

From the repository root with workspace dependencies installed, run
`npm start --workspace apps/api`. With the default host and port, request
`curl http://127.0.0.1:3000/health` in a second terminal. A healthy process
returns `{"status":"ok"}` even without PostgreSQL. In that case
`/health/ready` and `/api/records/sample-return` return 503.

Run `npm test --workspace apps/api` for the [unit suite](../../tests/integration/api/unit/).
See the [local stack](../../docs/engineering/testing.md#local-stack) for a
database-backed run. [Deployment tooling](../../deploy/database/) owns schema
changes and seeding.
