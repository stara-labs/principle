# Customer database repositories

[HTTP and firm access](../README.md) · [Database standard](../../../../docs/engineering/standards.md#database-access) · [Generated ERDs](../../../../docs/engineering/database.md)

These TypeScript modules translate application operations into PostgreSQL
calls and validate their results. [Versioned migrations](../../../../deploy/database/migrations/)
define the tables, functions, constraints and grants. No schema is installed
by importing a repository.

## Follow a call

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
    Read["Readiness or sample"] --> Records["createRecordRepository"]
    Records -->|"Compiled Kysely statement"| Adapter["db.ts readOne"]
    Adapter -->|"Read-only transaction"| Public["public schema"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Read entry
```

The protected paths use separate operations for the acting user and the
delivery observer.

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
    Identity["Fresh identity proof"] --> Activation["activationAccess or signIn"]
    Session["Session digest and target"] --> Access["organizationAccess or session operations"]
    Admin["Administrator command"] --> Actions["staffIssuer or memberships"]
    Observer["Delivery evidence"] --> Evidence["staffObserver or observeNotice"]
    Activation --> Firm["firm_access functions"]
    Access --> Firm
    Actions --> Firm
    Evidence --> Firm
    Evidence --> Audit["protected_audit.observe_membership_notice"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Identity,Session,Admin,Observer entry
```

| File | API and result |
| --- | --- |
| [records.repository.ts](records.repository.ts) | The module compiles the version and sample queries once at load time. `createRecordRepository` binds them to the injected [adapter](../db.ts). The required version is 1. A valid ledger with no sample yields `null`. |
| [identifier.ts](identifier.ts) | `identifier` and `workEmail` narrow unknown values to strings with the expected UUID or address shape. They establish no identity or authority. |
| [activation.repository.ts](activation.repository.ts) | `activationAccess` loads initial or staff invitation context, reads a label and submits verified activation with a session digest. `signIn` rotates handles for an existing membership. The [012 contract](../../../../docs/engineering/firm-access-and-audit.md#fresh-authentication-after-firm-restoration-pri-53) passes the verified authentication time on initial activation too. |
| [organization.repository.ts](organization.repository.ts) | `organizationAccess` maps session entry to firm and role, optionally with managed features. It also reads the caller's profile and ends a session. |
| [session.repository.ts](session.repository.ts) | `readSessionTime` and `continueIdleSession` return remaining milliseconds and the limiting deadline, or `null` if unconfirmed. `runScopedRead` holds locks on one client through the authorized operation. |
| [staff-invitations.repository.ts](staff-invitations.repository.ts) | `staffIssuer` lists, checks, cancels and prepares offers and resolves delivery destinations. `staffObserver` records and reconciles delivery evidence. `recordInvitationDenial` submits denied operations for protected handling. |
| [memberships.repository.ts](memberships.repository.ts) | `memberships` checks access cutoff, loads a scoped directory and requests a versioned membership change. `observeNotice` records the notice outcome through a separate observer. |

For a scoped read, the callback receives the checked-out client and verified
firm and membership IDs. A missing scope or null result rolls back the
transaction. For a write, the protected database function owns authorization,
locking and the required receipt. An uncertain send uses the original
attempt for reconciliation.

## How an invitation becomes a session

This subset of the [firm access](../../../../docs/engineering/database.md#firm-access)
and [staff](../../../../docs/engineering/database.md#staff-invitations) diagrams
shows actual foreign keys. Labels identify the child columns.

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
    organizations ||..o{ identities : "organization_id"
    organizations ||..o{ invitations : "organization_id"
    identities ||..o| memberships : "organization_id, identity_id"
    invitations |o..o| memberships : "organization_id, invitation_id"
    memberships ||..o{ staff_invitations : "organization_id, issuer_id"
    staff_invitations |o..o| memberships : "organization_id, staff_invitation_id"
    memberships ||..o{ sessions : "organization_id, membership_id"
```

An identity can have one membership. Each membership comes from exactly one
initial or staff invitation. [Migration 009](../../../../deploy/database/migrations/009-members.sql)
limits the initial activation to one per firm while allowing additional
staff memberships. The issuer and recipient are different references. A
staff invitation records the issuing membership, and the accepting membership
records that invitation. Composite keys keep these links in the same firm.

See [membership changes](../../../../deploy/database/migrations/010-membership-lifecycle.sql),
[firm features](../../../../docs/engineering/database.md#firm-features) and
[protected audit](../../../../docs/engineering/database.md#protected-audit)
for changes after entry. The [baseline diagram](../../../../docs/engineering/database.md#baseline-and-test-sink)
covers the independent readiness and sample tables. The sample lookup joins
by a fixed key and creates no foreign key between those tables.
