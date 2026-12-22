# Operator web entry

[Operator app](../README.md) · [HTTP routes](../server/README.md)

The protected server serves the same HTML for both pages. The browser chooses
a view from the path after the server has checked access.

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
flowchart TD
    Onboard["GET /internal/onboarding"] --> Server["Protected server read"]
    Features["GET /internal/features"] --> Server
    Server -->|Allowed| HTML["index.html"]
    HTML --> Main["src/main.tsx"]
    Main -->|Onboarding| Panel["OperatorPanel"]
    Main -->|Features| Settings["FirmFeatures"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Onboard,Features entry
```

| Path | Responsibility |
| --- | --- |
| [index.html](index.html) | Supplies the root element, initial title and module entry for Vite. |
| [src/](src/README.md) | Mounts React, renders the two pages and exchanges JSON with their same-origin endpoints. |

From the repository root, `npm run build:operator` builds the browser
assets into `apps/operator/web/dist`. The [image build](../Dockerfile)
packages that output for the operator server. A static build alone cannot
supply the protected session or API.
