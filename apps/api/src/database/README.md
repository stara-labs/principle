# Customer database repositories

[HTTP and firm access](../README.md) · [Database standard](../../../../docs/engineering/standards.md#database-access) · [Generated ERDs](../../../../docs/engineering/database.md)

These TypeScript modules translate application operations into PostgreSQL
calls and validate their results. [Prisma migrations](../../../../deploy/database/prisma/migrations/)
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
    Records -->|"Read-only snapshot"| Adapter["db.ts readSnapshot"]
    Adapter --> Budget["read-deadline.sql"]
    Adapter -->|"One checked-out connection"| Prisma["Prisma Client"]
    Prisma --> Ready["database_readiness"]
    Prisma -->|"Only for the sample"| Sample["synthetic_records"]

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
| [records.repository.ts](records.repository.ts) | `createRecordRepository` uses the [Prisma models](../../../../deploy/database/prisma/schema.prisma) through the [adapter](../db.ts). Startup and request reads share `requireReadiness`, which checks for the singleton row with ID 1. A ready database without a sample yields `null`. |
| [read-deadline.sql](read-deadline.sql) | Set the remaining statement budget on the current read transaction. No tables or persistent settings change. |
| [customer.repository.ts](customer.repository.ts) | `verifyCustomerLogin` checks the protected login contract. `acceptStaffHandoff` records a correlated staging handoff. |
| [statements.ts](statements.ts) | `loadStatements` reads a repository’s fixed SQL files in parallel when the module loads. Only bound parameter values vary per call. |
| [identifier.ts](identifier.ts) | `identifier` and `workEmail` narrow unknown values to strings with the expected UUID or address shape. They establish no identity or authority. |
| [activation.repository.ts](activation.repository.ts) | `activationAccess` loads initial or staff invitation context, reads a label and submits verified activation with a session digest. `signIn` rotates handles for an existing membership. The [firm restoration contract](../../../../docs/engineering/firm-access-and-audit.md#fresh-authentication-after-firm-restoration-pri-53) passes the verified authentication time on initial activation too. |
| [organization.repository.ts](organization.repository.ts) | `organizationAccess` maps session entry to firm and role, optionally with managed features. It also reads the caller's profile and ends a session. |
| [session.repository.ts](session.repository.ts) | `readSessionTime` and `continueIdleSession` return remaining milliseconds and the limiting deadline, or `null` if unconfirmed. `runScopedRead` holds locks on one client through the authorized operation. |
| [staff-invitations.repository.ts](staff-invitations.repository.ts) | `staffIssuer` lists, checks, cancels and prepares offers and resolves delivery destinations. `staffObserver` records and reconciles delivery evidence. `recordInvitationDenial` submits denied operations for protected handling. |
| [memberships.repository.ts](memberships.repository.ts) | `memberships` checks access cutoff, loads a scoped directory and requests a versioned membership change. `observeNotice` records the notice outcome through a separate observer. |

For a scoped read, the callback receives the checked-out client and verified
firm and membership IDs. A missing scope or null result rolls back the
transaction. For a write, the protected database function owns authorization,
locking and the required receipt. An uncertain send uses the original
attempt for reconciliation.

## Staging access and delivery

[customer-principal.sql](customer-principal.sql) confirms the active login and database.
[customer-bindings.sql](customer-bindings.sql) checks each approved firm and
tenant together through [customer_binding](../../../../deploy/database/prisma/migrations/20261231000000_customer_binding/migration.sql).
The function returns a boolean without exposing a directory.
[customer-access.sql](customer-access.sql) inspects PostgreSQL catalogs for
the complete set of restricted logins and privileges. It changes no schema.
[accept-staff-handoff.sql](accept-staff-handoff.sql) invokes the
[existing handoff](../../../../deploy/database/prisma/migrations/20261222150000_staff_delivery/migration.sql).
The function matches the offer and exact recipient before recording a sink
acknowledgement. See the existing invitation relationships below and in the
[database](../../../../docs/engineering/database.md).

## Protected SQL calls

These statements invoke the protected functions in the migrations. They
create no tables, relationships or grants. A repository chooses the call,
binds parameters and validates the returned shape. The application never
chooses a filename from a request.

### Invitation and return sign-in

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
    Initial["Initial administrator"] --> Initial0["initial-context.sql, initial-label.sql"]
    Initial --> Initial1["activate.sql"]
    Staff["Staff acceptance"] --> Staff0["staff-context.sql"]
    Staff --> Staff1["accept-staff.sql"]
    Returning["Return sign-in"] --> Returning0["sign-in.sql, sign-in-with-members.sql"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Initial,Staff,Returning entry
```

| Statement | Purpose |
| --- | --- |
| [initial-context.sql](initial-context.sql), [initial-label.sql](initial-label.sql) | Read the approved invitation context and firm label. |
| [activate.sql](activate.sql) | Submit the verified identity, authentication time and session digest together. |
| [staff-context.sql](staff-context.sql) | Check the staff invitation, identity and firm rollout. |
| [accept-staff.sql](accept-staff.sql) | Accept a verified invitation and set the member display name. |
| [sign-in.sql](sign-in.sql), [sign-in-with-members.sql](sign-in-with-members.sql) | Rotate a handle for an administrator or a released member scope. |

### Organization, session and membership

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
    Entry["Organization entry"] --> Entry0["organization-entry.sql, organization-entry-with-members.sql"]
    Entry --> Entry1["organization-features.sql"]
    Entry --> Entry2["own-profile.sql, end-session.sql"]
    Session["Session authority"] --> Session0["request-context.sql"]
    Session --> Session1["session-time.sql, continue-session.sql"]
    Member["Membership administration"] --> Member0["membership-ended.sql, member-directory.sql"]
    Member --> Member1["change-membership.sql"]
    Observer["Notice observer"] --> Observer0["observe-membership-notice.sql"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Entry,Session,Member,Observer entry
```

| Statement | Purpose |
| --- | --- |
| [organization-entry.sql](organization-entry.sql), [organization-entry-with-members.sql](organization-entry-with-members.sql) | Resolve an administrator or a released role. |
| [organization-features.sql](organization-features.sql) | Return entry with the firm feature decisions. |
| [own-profile.sql](own-profile.sql), [end-session.sql](end-session.sql) | Read the current profile or end the specified session. |
| [request-context.sql](request-context.sql) | Lock and check the requested firm or member before a scoped read. |
| [session-time.sql](session-time.sql), [continue-session.sql](continue-session.sql) | Read remaining time or request bounded idle continuation. |
| [membership-ended.sql](membership-ended.sql), [member-directory.sql](member-directory.sql) | Check access cutoff or read the scoped directory. |
| [change-membership.sql](change-membership.sql) | Submit the authorized change with the expected version. |
| [observe-membership-notice.sql](observe-membership-notice.sql) | Record the delivery outcome in protected audit. |

### Staff invitations and delivery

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
    Startup["Verify customer roles"] --> Login["customer-principal.sql"]
    Startup --> Check["customer-access.sql"]
    Check --> Bindings["customer-bindings.sql"]
    Sender["Staging sink"] --> Handoff["accept-staff-handoff.sql"]
    Issuer["Invitation issuer"] --> Issuer0["list-staff.sql, list-staff-for-firms.sql"]
    Issuer --> Issuer1["check-staff.sql, staff-delivery.sql"]
    Issuer --> Issuer2["staff-action.sql"]
    Issuer --> Issuer3["deny-staff-action.sql, deny-staff-check.sql"]
    Observer["Delivery observer"] --> Observer0["finish-staff-send.sql, confirm-staff-send.sql"]
    Observer --> Observer1["reconcile-staff-send.sql"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Startup,Sender,Issuer,Observer entry
```

| Statement | Purpose |
| --- | --- |
| [list-staff.sql](list-staff.sql), [list-staff-for-firms.sql](list-staff-for-firms.sql) | List offers under the all-firms or selected-firms rollout. |
| [check-staff.sql](check-staff.sql), [staff-delivery.sql](staff-delivery.sql) | Check an offer or resolve the exact dispatch and correlation. |
| [staff-action.sql](staff-action.sql) | Issue, resend, cancel or replace an offer. |
| [deny-staff-action.sql](deny-staff-action.sql), [deny-staff-check.sql](deny-staff-check.sql) | Record denial without passing untrusted target details. |
| [finish-staff-send.sql](finish-staff-send.sql), [confirm-staff-send.sql](confirm-staff-send.sql) | Record the outcome or confirm the original correlated attempt. |
| [reconcile-staff-send.sql](reconcile-staff-send.sql) | Read the protected result after uncertain delivery. |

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
    staff_invitations ||..o{ staff_actions : "organization_id, invitation_id"
    staff_invitations |o..o{ staff_actions : "organization_id, target_id"
    memberships ||..o{ sessions : "organization_id, membership_id"
```

An identity can have one membership. Each membership comes from exactly one
initial or staff invitation. [The initial membership index](../../../../deploy/database/prisma/migrations/20261222023000_members_and_staff/migration.sql)
limits the initial activation to one per firm while allowing additional
staff memberships. The issuer and recipient are different references. A
staff invitation records the issuing membership, and the accepting membership
records that invitation. Composite keys keep these links in the same firm.

See [membership changes](../../../../deploy/database/prisma/migrations/20261222180000_membership_actions/migration.sql),
[firm features](../../../../docs/engineering/database.md#firm-features) and
[protected audit](../../../../docs/engineering/database.md#protected-audit)
for changes after entry. The [baseline diagram](../../../../docs/engineering/database.md#baseline-and-test-sink)
covers the independent readiness and sample tables. Each physical connection reuses a Prisma client. The adapter checks readiness
and looks up the sample key in one read-only repeatable-read transaction,
with no foreign key between the tables. A stalled request discards the
connection. Neither read inspects Prisma’s migration history.
