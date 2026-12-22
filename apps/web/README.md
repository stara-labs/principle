# Customer web app

[Applications](../README.md) · [React source](src/README.md) · [Customer API](../api/README.md)

This workspace builds the browser interface for firms. The [operator panel](../operator/README.md)
has its own build and server.

## What serves a request?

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
  Input["index.html, React source and public assets"] --> Vite["Vite build"]
  Vite --> Files["dist"]
  Files --> Web["Compose web target • nginx"]
  Files --> Packaged["Packaged app target • Node"]
  Web -->|Static files| Browser["Browser mounts App"]
  Packaged -->|Static files| Browser
  Browser -->|Same-origin request in Compose| Web
  Web -->|API and readiness proxy| Service["Compose API service"]
  Browser -->|Same-origin request in packaged app| Packaged

  classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
  classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
  class Input entry
```

The [root Dockerfile](../../Dockerfile) builds both targets. In [Compose](../../compose.yaml),
nginx serves the bundle and forwards `/api/` requests and `/health/ready` to the API.
The packaged app uses [server.ts](../api/src/server.ts) for both jobs.
Both serve the sample page at `/` and the review pages at `/preview/cpa` and
`/preview/client`. Ordinary startup leaves onboarding and firm administration
routes disabled. See [how route registration works](src/README.md#protected-pages).

## Files and directories

| Path | Purpose |
| --- | --- |
| [index.html](index.html) | Defines the `root` mount point and loads [main.tsx](src/main.tsx). |
| [nginx.conf](nginx.conf) | Configures static files, the two preview paths and the API proxy. Unknown files return 404. |
| [package.json](package.json) | Defines the Vite development and build commands, React and font dependencies, and the Vitest command. |
| [public/](public/README.md) | Holds the Inter license. The Docker build copies that license explicitly. |
| [src/](src/README.md) | Maps browser paths to views and calls the API for data and actions. |

## Verify a change

Run `npm run build --workspace apps/web` and `npm run test --workspace apps/web`
from the repository root. The [component tests](../../tests/integration/web/)
run in jsdom. Use the [local stack](../../docs/engineering/testing.md#local-stack)
to check the nginx proxy and sample response together.
