# Operator sign-in

[Operator app](../README.md) · [Protected server](../identity/README.md)

The server checks Google Identity-Aware Proxy (IAP) before serving this separate
browser entry. It selects a named operator and the staging operator tenant.
The form offers no editable email or tenant field. A primary operator in a
[time-limited setup window](../../../docs/engineering/operator-service.md#first-authenticator)
can add their first authenticator after proving their password. Only the server can issue
the operator session and authorize access to the [panel](../web/README.md).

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
    Login["GET /internal/sign-in"] --> Entry["index.html"]
    Leave["GET /internal/sign-in/logout"] --> Entry
    Entry --> Main["src/main.tsx"]
    Main -->|Sign in| Auth["Password and authenticator code"]
    Main -->|Sign out| Confirm["Confirm sign-out"]
    Auth -->|Approved first setup| Setup["Add authenticator"]
    Setup -->|Fresh sign-in required| Auth
    Auth -->|Session confirmed| Panel["Operator panel"]
    Confirm -->|Sign-out confirmed| Start["Sign-in page"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Login,Leave entry
```

| Path | Responsibility |
| --- | --- |
| [index.html](index.html) | Supplies the React mount, page title, referrer default and Vite entry. |
| [src/](src/README.md) | Renders the staged sign-in flow and confirmation page and handles authentication requests. |

Run `npm run build:operator-identity` from the repository root to build assets
for `/internal/sign-in/`. The HTML alone cannot
start a session. Sign-out requires a deliberate confirmation and ends the
operator session only. Google sign-in remains active.
