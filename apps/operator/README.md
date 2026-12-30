# Internal operator app

[Applications](../README.md) · [Service contract](../../docs/engineering/operator-service.md)

Named Principle operators use this separate web service to issue or replace a
first administrator invitation and manage released features for assigned firms.
Firm invitations use a synthetic sink. [Operator accounts](accounts/README.md) use a separately deployed service for Resend invitations. Google’s notification when an
operator enrolls an authenticator is separate. The customer application does
not host these pages.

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
flowchart LR
    Browser["Operator browser"] -->|Signed IAP| Issuer["Operator sign-in"]
    Browser -->|Password and code| Tenant["Separate operator tenant"]
    Tenant -->|ID token| Browser
    Issuer -->|Verify token and current account| Tenant
    Issuer -->|Set short-lived cookie| Browser
    Browser -->|Signed IAP and cookie| Service["Panel service"]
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
| [identity/](identity/README.md) | Verifies a separate tenant proof and creates or revokes a short-lived operator session. |
| [sign-in/](sign-in/README.md) | Builds the operator password, authenticator and sign-out screens. |
| [server/](server/README.md) | Starts the listener, verifies identity and routes requests to the appropriate database login. |
| [web/](web/README.md) | Builds both operator pages from one HTML entry point. |
| [package.json](package.json) | Declares the private workspace and server dependencies for private database connectivity, PostgreSQL and signed assertions. The sign-in build bundles `uqr` to draw setup codes. Only disposable tests use `jsqr` to decode them. |
| [Dockerfile](Dockerfile) | Builds the panel by default. Select `operator-identity` for a separate non-root sign-in image. |
| [Dockerfile.dockerignore](Dockerfile.dockerignore) | Limits the repository build context to named inputs, including the shared theme and font license. |

When adding a module, check the build context and artifact copies together.
The [artifact test](../../tests/ops/operator-artifact.mjs) checks packaged files
and route isolation. The [runtime test](../../tests/ops/operator-runtime.mjs)
exercises the image entry point.
