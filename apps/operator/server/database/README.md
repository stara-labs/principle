# Operator database access

[Directory lookup](directory.sql) resolves the signed subject and exact work address through a restricted function when directory mode is enabled.

[HTTP service](../README.md) · [Schema sources](../../../../deploy/database/) · [Generated ERDs](../../../../docs/engineering/database.md)

The two privilege checks run before the service begins accepting requests.
Each must return exactly one row with `valid = true` on the login it checks.
The remaining SQL files invoke protected functions with bound values.
No file in this directory defines tables, functions or grants.

| File | Inputs and result |
| --- | --- |
| [principal.sql](principal.sql) | Checks the actor ID and verified email through `operator_binding`. Requires the queue, verification and issue functions. Rejects custodian assignment and retirement privileges. Rejects direct provisioning, delivery observation, role memberships, elevated role flags and the listed table or column privileges in protected schemas. |
| [observer.sql](observer.sql) | Checks execute on `operator_test.receive` and `firm_access.observe_initial`. It does not call either function or send a message. |
| [operator.repository.ts](operator.repository.ts) | `loadPrivilegeChecks()` loads the fixed statements in parallel before any login and returns `verifyPrincipal` and `verifyObserver`. `operatorAccess(pool)` and `deliveryAccess(pool)` expose different calls. `uuid` and `featureName` validate command fields. |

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
    Load["loadPrivilegeChecks"] --> Principal["principal.sql"]
    Principal --> Binding["operator_binding reads operators and pg_roles"]
    Principal --> Catalog["Role, relation and privilege checks"]
    Load --> Observer["observer.sql"]
    Observer --> Execute["Function privilege checks only"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Directory,Load entry
```

The principal query uses PostgreSQL catalogs to check privileges. This view lists
the columns used to identify roles and tables. The query joins
`pg_class.relnamespace` to `pg_namespace.oid` and checks the current login
against `pg_auth_members` and the `pg_roles` view. These are catalog
lookups, so the diagram adds no application foreign keys.

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    .node path[stroke="none"] { fill: #9a9aa414; }
    .node path[fill="none"] { stroke: #80808f; }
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
    pg_auth_members {
        oid member
    }
    pg_roles {
        oid oid
        name rolname
        bool rolsuper
        bool rolcreaterole
        bool rolcreatedb
        bool rolreplication
        bool rolbypassrls
    }
    pg_class {
        oid oid
        oid relnamespace
        char relkind
    }
    pg_namespace {
        oid oid
        name nspname
    }
```

## Calls after startup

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
    Named["operatorAccess"] --> Binding["binding.sql"]
    Named --> Queue["queue.sql"]
    Named --> Capability["test-firm-access.sql"]
    Named --> Prepare["prepare-test-firm.sql"]
    Named --> Record["confirm-recipient.sql"]
    Named --> Issue["issue.sql"]
    Named --> Feature["features.sql, set-feature.sql"]
    Delivery["deliveryAccess"] --> Receipt["receive.sql"]
    Delivery --> Evidence["observe.sql"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Named,Delivery entry
```

| Statement | Purpose |
| --- | --- |
| [binding.sql](binding.sql) | Recheck the named operator’s verified address. |
| [queue.sql](queue.sql) | Read pending and verified assignments, current offer state and the server clock. |
| [test-firm-access.sql](test-firm-access.sql) | Check whether the named staging operator has permission to prepare test requests. A missing routine leaves the action hidden. |
| [prepare-test-firm.sql](prepare-test-firm.sql) | Bind the MFA session digest and short label. The [protected function](../../../../deploy/database/prisma/migrations/20261231010000_second_staging_operator/migration.sql) assigns a new pending request and records its verification event atomically. |
| [confirm-recipient.sql](confirm-recipient.sql) | Bind the session digest, approval, request and exact address to one protected verification. |
| [issue.sql](issue.sql) | Submit a confirmation for issue or replacement and return a bounded delivery receipt. |
| [features.sql](features.sql), [set-feature.sql](set-feature.sql) | List authorized firm settings or request a change with the expected version. |
| [receive.sql](receive.sql) | Ask the synthetic sink to acknowledge one correlated delivery attempt. |
| [observe.sql](observe.sql) | Record an observation on the original attempt. |

## Tables behind the calls

These diagrams show selected foreign keys used by the routines. Names
belong to `firm_access` except for `operator_test.receipts` and `protected_audit.verification_events`. The synthetic
sink matches an attempt in the function body. Its table has no foreign key.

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
    verification_events {
        uuid id PK
        uuid approval_id
        uuid request_id
    }
    approvals ||--o| verification_requests : "approval_id"
    approvals ||--o| initial_checks : "approval_id"
    approvals ||..o| invitations : "approval_id"
    organizations ||..o{ invitations : "organization_id"
    invitations ||--o| initial_handoffs : "invitation_id"
    receipts {
        uuid attempt PK
        timestamptz received_at
    }
```

Test preparation inserts an approval and one matching request. The protected
event retains their identifiers without foreign keys. The optional capability
query reads only PostgreSQL privilege metadata.

The [verification routines](../../../../deploy/database/prisma/migrations/20261229000000_operator_verification/migration.sql)
match the operator session and assignment by actor and login. A confirmation
inserts one initial check and one protected verification event atomically.
The event has no foreign key back to the request. See the
[generated diagrams](../../../../docs/engineering/database.md) for all columns.

Feature settings require a separate assignment. A valid operator session
alone does not authorize changes for any firm.

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    .node .label-container { fill: #9a9aa414; stroke: #80808f; }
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
    operators ||--o{ feature_operators : "actor_id"
    organizations ||--o{ feature_operators : "organization_id"
    organizations ||--o{ firm_features : "organization_id"
    feature_releases ||--o{ firm_features : "feature"
```

- **Named operator.** [Provisioning](../../../../deploy/database/prisma/migrations/20261222080000_firm_provisioning/migration.sql)
  and the [panel functions](../../../../deploy/database/prisma/migrations/20261222100000_operator_panel/migration.sql)
  resolve the login, session and verified approval. A `Confirmation` can
  produce a committed receipt and a new `Dispatch`. Replays return the
  receipt without another dispatch. See [first administrator](../../../../docs/engineering/database.md#first-administrator).
- **Observer.** The [synthetic receiver](../../../../infra/staging-admin/bootstrap.sql)
  checks the handoff, invitation, firm and approval before recording the attempt.
  `observe_initial` applies a matching `Observation` to an unknown handoff.
  A trigger records the outcome in protected audit. See [test sink](../../../../docs/engineering/database.md#baseline-and-test-sink)
  and [audit](../../../../docs/engineering/database.md#protected-audit).
- **Firm features.** [Feature routines](../../../../deploy/database/prisma/migrations/20261222120000_firm_features/migration.sql)
  use a separate assignment, the environment release and the firm decision.
  A `FeatureChange` includes the expected version. A successful change
  commits with its audit receipt. See [firm features](../../../../docs/engineering/database.md#firm-features).
