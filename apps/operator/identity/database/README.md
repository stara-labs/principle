# Operator session store

[Directory lookup](directory.sql) resolves the signed subject and exact work address through a restricted function when directory mode is enabled.

The [identity service](../README.md) verifies the signed IAP subject, tenant UID,
work email and current authenticator proof. The [repository](issuer.repository.ts)
passes only the actor UUID, login, exact email, cookie digest and proof times
to PostgreSQL. It returns a boolean on a confirmed decision. A database error
or an unexpected reply leaves the change unconfirmed.

| Entry point | Statement and effect |
| --- | --- |
| `verifyIssuer(pool)` | [verify.sql](verify.sql) checks the dedicated issuer login and its execution privileges before the listener starts. |
| `issuerAccess(pool).issue` | [issue.sql](issue.sql) requires MFA after all previous sign-ins and revocations, excluding the same second. The deadline is at most 300 seconds from that time. A successful insert revokes the actor’s previous sessions. |
| `issuerAccess(pool).revoke` | [revoke.sql](revoke.sql) revokes only the matching actor and digest. The row stays in the replay check after sign-out. |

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
    Directory["directory.sql"] --> Lookup["Signed subject and email lookup"]
    Startup["verifyIssuer"] --> Verify["verify.sql"] --> Role["valid_operator_issuer"]
    Store["issuerAccess"] --> Issue["issue.sql"] --> Change["change_operator_session"]
    Store --> Revoke["revoke.sql"] --> Change
    Change --> Role
    Change --> Check["Lock actor and verify login"]
    Check --> Session["Session and audit transaction"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Directory,Startup,Store entry
```

## Database boundary

These statements call routines from the [Prisma migration](../../../../deploy/database/prisma/migrations/20261223040000_operator_identity/migration.sql).
The [staging role setup](../../../../infra/staging-admin/operator-issuer.sql) grants execution separately.
They define no schema. The database serializes decisions on the operator row,
then checks the registered login’s name, current role OID and permissions.
The issuer has no direct table access or permission to act as the panel login.

The [generated reference](../../../../docs/engineering/database.md) covers the
`firm_access` relationship below. The separate audit-owned `protected_audit.operator_session_events`
table records action outcomes after a valid binding. It retains the actor ID
without a foreign key so deleting an operator cannot erase the evidence.
There is no firm purge path for these unscoped events.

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
    operator_accounts {
        uuid actor PK
        text email UK
        text subject UK
    }
    operators ||..o{ operator_sessions : "actor_id"
    operator_session_events {
        uuid id PK
        timestamptz occurred_at
        uuid actor_id
        text action
        boolean succeeded
    }
```
