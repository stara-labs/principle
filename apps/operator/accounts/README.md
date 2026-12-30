# Internal operator accounts

[Operator app](../README.md) · [Database reference](../../../docs/engineering/database.md) · [Release gates](../../../docs/engineering/operator-accounts.md)

The isolated `operator-accounts` target serves [index.html](index.html), [main.tsx](main.tsx)
and [Directory.module.css](Directory.module.css) under `/internal/operators`. A verified
work account can open setup or request its own password reset. Listing operators
and acting on anyone else require a separate account manager permission and current MFA.

[service.ts](service.ts) loads the dedicated staging profile and connects to Cloud SQL.
[server.ts](server.ts) checks the IAP assertion, origin and body before calling
[workflow.ts](workflow.ts). [accounts.repository.ts](accounts.repository.ts)
checks the dedicated login at startup with [verify.sql](verify.sql), then binds parameters to [account.sql](account.sql). Only a committed reservation can
reach [providers.ts](providers.ts). The invitation code is hashed for storage.
The recipient's new password goes to the managed tenant, never to the inviter.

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
flowchart LR
    Browser["POST action"] --> Edge["Signed work identity"]
    Edge --> Decision["execute"]
    Decision --> DB["account.sql"]
    Startup["verify.sql"] --> Access["valid_account_service"]
    DB --> Guard["account_command"]
    Decision --> Resend["Resend invitation"]
    Decision --> Google["Tenant enrollment or reset"]
    Google --> Issuer["Separate sign-in with MFA"]
    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Browser,Startup entry
```

The query calls a protected routine. [Migration 26](../../../deploy/database/prisma/migrations/20270101000000_operator_accounts/migration.sql)
owns the definitions. A directory operator can exist without a panel login.
Account events retain identifiers even after access ends.

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    .node .label-container { fill: #9a9aa414; stroke: #80808f; }
    .node path[stroke="none"] { fill: #9a9aa414; }
    .node path[fill="none"] { stroke: #80808f; }
    .edgeLabel .label text { color-scheme: light dark; fill: #4f4f58; fill: light-dark(#4f4f58, #c9c9d0); }
    .edgeLabel rect.background { color-scheme: light dark; color: #fff; color: light-dark(#fff, #0d1117); fill: currentColor; stroke: currentColor; stroke-width: 6px; opacity: 1; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 400
  er:
    minEntityWidth: 200
---
erDiagram
    operators ||..o{ operator_sessions : "actor_id"
    operator_accounts {
        uuid actor PK
        text email UK
        text uid UK
        text subject UK
        boolean manager
        text state
    }
    operator_account_events {
        uuid id PK
        uuid actor
        uuid target
        text action
        text outcome
    }
```
