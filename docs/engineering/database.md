# Database entity relationship diagrams

[Access](#firm-access) · [Provisioning](#first-administrator) · [Staff](#staff-invitations) · [Features](#firm-features) · [Audit](#protected-audit) · [Retention](#retention-and-holds) · [Baseline](#baseline-and-test-sink)

The [PostgreSQL migrations](../../deploy/database/migrations/) define the schema.
A fresh ordinary install through **002** has three tables in `public`.
The optional staging receipt table is separate.

<!-- erd:summary -->
**Schema through 012** includes 32 tables and 30 foreign keys, including the baseline.
<!-- erd:rules 3c0f2f0185b25b239569f73a1aa32320af13faac84673b7810d8890eb80ec1e4 -->

Use the migration ledger to identify an environment's installed version.

Each line represents a declared foreign key. Read from parent to child.
A circle means optional, a bar means one and a fork means many. A solid
line means the foreign key forms part of the child's primary key. Dashed
lines are also enforced. Labels show the distinguishing child column.

**PK** marks primary key columns, **FK** foreign key columns and **UK**
single-column unique keys. Fields are required unless marked nullable.
Each table has one detailed definition. Other diagrams may repeat its name.
The text explains composite unique keys and partial unique indexes.

## Firm access

In `firm_access`, an identity belongs to one organization. Its provider key
is `(issuer, tenant, subject)`. A verified email is unique within a firm.
The tenant mapping also requires a unique `(project, tenant)` pair.

**Membership origin.** [009](../../deploy/database/migrations/009-members.sql)
supports multiple memberships per firm and a single membership per identity.
Either the initial or the staff invitation is required, never both. The
partial unique index on the firm for initial invitations permits only one
initial administrator activation, even after a role change. A staff invitation
can activate one member. Neither origin can change. A suspended membership
is inactive. Removal also sets `removed_at` and is terminal. Restoration from
suspension requires authentication after `reactivated_at`.

**Firm restoration.** [012](../../deploy/database/migrations/012-firm-restoration.sql)
adds `authentication_after` and `restoring_transaction`. Both start null.
A pending restoration pairs an infinite cutoff with its transaction ID.
After a separate completion, the finite cutoff remains and the ID clears.
The ID identifies a transition in this database. It grants no authority.
See the [authentication boundary](firm-access-and-audit.md#fresh-authentication-after-firm-restoration-pri-53)
for the adoption and rollback gates.

<!-- erd:tables firm_access organizations identity_tenants invitations identities memberships sessions -->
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
    organizations {
        uuid id PK
        uuid partner_id UK
        boolean active
        integer invitation_minutes
        integer reauthentication_minutes
        timestamptz authentication_after "nullable"
        xid8 restoring_transaction "nullable"
    }
    identity_tenants {
        uuid organization_id PK, FK
        text project
        text tenant
    }
    invitations {
        uuid id PK
        uuid organization_id FK
        uuid approval_id FK, UK
        text administrator_name
        text work_email
        timestamptz issued_at
        timestamptz expires_at
        timestamptz cancelled_at "nullable"
        timestamptz consumed_at "nullable"
    }
    identities {
        uuid id PK
        uuid organization_id FK
        text issuer
        text tenant
        text subject
        text verified_email
    }
    memberships {
        uuid id PK
        uuid organization_id FK
        uuid invitation_id FK "nullable"
        uuid identity_id FK, UK
        text role
        boolean active
        uuid staff_invitation_id FK, UK "nullable"
        text display_name "nullable"
        timestamptz removed_at "nullable"
        timestamptz reactivated_at "nullable"
        uuid access_version
    }
    sessions {
        bytea token_hash PK
        uuid organization_id FK
        uuid membership_id FK
        timestamptz started_at
        timestamptz idle_until
        timestamptz hard_until
        timestamptz revoked_at "nullable"
        boolean membership_ended
    }
    organizations ||--o| identity_tenants : "organization_id"
    approvals ||..o| invitations : "approval_id"
    organizations ||..o{ invitations : "organization_id"
    organizations ||..o{ identities : "organization_id"
    identities ||..o| memberships : "identity_id"
    invitations |o..o| memberships : "invitation_id"
    staff_invitations |o..o| memberships : "staff_invitation_id"
    memberships ||..o{ sessions : "membership_id"
```
<!-- /erd:tables -->

The optional one-to-one `invitation_id` link reflects the partial unique
index `one_initial_membership`. It applies when `invitation_id` is present,
so other memberships can still share the same firm.

All three membership foreign keys include `organization_id`, as does the session
link to membership. These composite references keep the identity, accepted
invitation, membership and session in the same firm. Each references
`(organization_id, id)` on its parent. See [activation](../../deploy/database/migrations/003-staff-invitations/activation.sql)
and [session checks](../../deploy/database/migrations/003-staff-invitations/request-guard.sql).

## First administrator

In `firm_access`, each operator session references `operators.actor_id`.
Removing the operator cascades to those sessions. The provisioning log
`firm_access.events` copies identifiers without foreign keys. Protected
receipts live in [a separate schema](#protected-audit).

<!-- erd:tables firm_access operators operator_sessions events -->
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
    operators {
        oid login_oid PK
        name login_name UK
        uuid actor_id UK
        text operator_name
        text verified_email UK
    }
    operator_sessions {
        bytea digest PK
        uuid actor_id FK
        timestamptz mfa_at
        timestamptz expires_at
        timestamptz revoked_at "nullable"
    }
    events {
        uuid id PK
        timestamptz occurred_at
        oid login_oid
        uuid actor_id "nullable"
        text operator_email "nullable"
        text action
        text reason
        uuid approval_id "nullable"
        uuid organization_id "nullable"
        uuid invitation_id "nullable"
        uuid cancelled_invitation_id "nullable"
        integer lifetime_minutes "nullable"
        text outcome
    }
    operators ||..o{ operator_sessions : "actor_id"
```
<!-- /erd:tables -->

Each approval can back at most one [initial invitation](#firm-access).
Partial unique indexes allow one current approval per partner and one
uncancelled initial invitation per organization.

<!-- erd:tables firm_access approvals initial_checks initial_handoffs -->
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
    approvals {
        uuid id PK
        uuid partner_id
        text administrator_name
        text work_email
        uuid replaces "nullable"
        boolean retired
    }
    initial_checks {
        uuid approval_id PK, FK
        uuid actor_id
        uuid evidence_id UK
        timestamptz mfa_at
        text verification
        text organization_name
        timestamptz verified_at
        timestamptz valid_until
    }
    initial_handoffs {
        uuid invitation_id PK, FK
        uuid attempt UK
        uuid reference UK
        text delivery
    }
    approvals ||--o| initial_checks : "approval_id"
    invitations ||--o| initial_handoffs : "invitation_id"
```
<!-- /erd:tables -->

The [operator flow](initial-onboarding.md) checks the approval and records
an [initial delivery attempt](../../deploy/database/migrations/004-initial-delivery.sql).

## Staff invitations

In `firm_access`, a staff offer is for the `member` role. Each action records
the affected offer in `invitation_id`. On correction, `target_id` identifies
the original offer and `invitation_id` its replacement. Only the `issue`
operation has no target. Every link below includes `organization_id` and
references the parent's `(organization_id, id)`.

<!-- erd:tables firm_access staff_invitations staff_actions membership_actions -->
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
    staff_invitations {
        uuid id PK
        uuid organization_id FK
        uuid issuer_id FK
        text work_email
        text role
        timestamptz issued_at
        timestamptz expires_at
        timestamptz retired_at "nullable"
        timestamptz accepted_at "nullable"
    }
    staff_actions {
        uuid id PK
        uuid organization_id FK
        uuid actor_id FK
        uuid request_id
        text operation
        uuid target_id FK "nullable"
        uuid invitation_id FK
        uuid attempt_id UK "nullable"
        text delivery "nullable"
        timestamptz observed_at "nullable"
        timestamptz sender_ack_at "nullable"
        bigint ordinal
    }
    membership_actions {
        uuid id PK
        uuid organization_id FK
        uuid actor_id FK
        uuid request_id
        uuid target_id FK
        uuid prior_version
        text target_role
        text operation
    }
    memberships ||..o{ staff_invitations : "issuer_id"
    memberships ||..o{ staff_actions : "actor_id"
    staff_invitations ||..o{ staff_actions : "invitation_id"
    staff_invitations |o..o{ staff_actions : "target_id"
    memberships ||..o{ membership_actions : "actor_id"
    memberships ||..o{ membership_actions : "target_id"
```
<!-- /erd:tables -->

The [staff issuance rules](../../deploy/database/migrations/003-staff-invitations/staff-issue.sql)
allow at most one unretired offer per firm and address and at most one
unresolved delivery per offer. Request IDs must be unique within a firm.
The [member migration](../../deploy/database/migrations/009-members.sql) permits
issuance to a verified identity with no membership. Only a signed-in recipient
with matching managed MFA, tenant, subject and exact address can accept.
`accepted_at` and `retired_at` coincide on acceptance. The same transaction
records the new membership, session and protected activation receipt. A
cancellation has no `accepted_at` and never removes access already granted.

### Member upgrade and recovery

The database-tools image requires explicit `node src/migrate.ts migrate-members`
for 009. Ordinary migrations still target 002, staff issuance 003 and
onboarding 008. The current tools verify an already upgraded ledger without
downgrading it. The customer image remains limited to 001 and 002. Keep
compatible tools pinned on rollback and follow the
[restore and recovery gates](../decisions/pri-40-migration-runner.md#changes-and-recovery).

The existing issuer can resolve only an exact unobserved dispatch for
delivery. No login or recipient grant is installed. In the
[disposable checks](../../tests/integration/api/member-data.ts) only the
trusted verifier has staff context, acceptance and member sign-in. A separate
home reader has member entry and own-profile access. Existing administrator
entry and return functions stay administrator-only. The host must verify MFA
and current provider standing before submitting claims.

The five member-aware functions require the [server rollout](standards.md#feature-availability-and-authorization)
as their last argument. Supply a list of canonical firm IDs or exactly
`ARRAY['all']::text[]` for an explicit all-firm release. Never take this list
from the caller. Context and acceptance each enforce scope and retain a bounded
denial on exclusion. Acceptance checks again under the firm lock. Excluded
firms retain administrator entry and sign-in. Neither role can read its own
profile through this feature in an excluded firm. Keep staff entry disabled
pending the separate API, candidate, security and human checks
for [PRI-41](https://linear.app/principle-tax/issue/PRI-41).

### Membership lifecycle upgrade

The database-tools command `node src/migrate.ts migrate-lifecycle` targets
[010](../../deploy/database/migrations/010-membership-lifecycle.sql).
It installs no runtime login or grants to customer roles. The
[disposable fixture](../../tests/integration/fixtures/access/lifecycle.ts)
separates four existing roles from the membership manager (directory,
transition and cutoff check) and the notification observer (append one
outcome). Neither gets direct table access or the internal MFA predicate.
The 010 upgrade preserves the administrator-only `organization_entry(bytea)`
contract and grants. It delegates to the 009 entry function with an empty
member scope, matching `sign_in`. This admits current administrators of
either invitation origin and denies ordinary members.
Both directory and change functions require an explicit server scope. They
use the verified session’s firm under lock, including for replay and denials.
Keep tools compatible with the highest installed version on rollback.

A confirmation names the membership, current role and `access_version`.
Changing the role, standing, name or verified address invalidates open
confirmations. Each firm may commit a request ID once and change a given
target version once. The command journal keeps opaque identifiers and
the approved operation for idempotency. It cannot authorize a new change.
A session marked `membership_ended` must be revoked. The firm's
`reauthentication_minutes` ranges from 1 to 10 and defaults to 10,
independently of invitation lifetime.

## Firm features

The database-tools command `node src/migrate.ts migrate-features` targets
[011](../../deploy/database/migrations/011-firm-features.sql). It installs
three unreleased features and leaves every firm off. It creates no operator
assignments, logins or customer permissions. Installing 011 also restricts
earlier invitation, member and management calls. Coordinate the cutover
with the [operator service](operator-service.md#firm-features) before an
upgrade. Keep 011-compatible tools for later releases and rollback. An older
profile in those tools verifies the installed ledger without downgrading it.

In `firm_access`, `feature_releases` sets the environment limit.
`feature_operators` grants a named operator responsibility for a specific
firm. An onboarding assignment alone does not grant this permission.
`firm_features` holds at most one decision per firm and feature. Disabling
keeps the row and changes its version so stale confirmations fail.
See [feature availability and authorization](standards.md#feature-availability-and-authorization)
for the checks required on each request.

<!-- erd:tables firm_access feature_releases feature_operators firm_features -->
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
    feature_releases {
        text feature PK
        boolean released
    }
    feature_operators {
        uuid actor_id PK, FK
        uuid organization_id PK, FK
    }
    firm_features {
        uuid organization_id PK, FK
        text feature PK, FK
        boolean enabled
        uuid version
    }
    operators ||--o{ feature_operators : "actor_id"
    organizations ||--o{ feature_operators : "organization_id"
    feature_releases ||--o{ firm_features : "feature"
    organizations ||--o{ firm_features : "organization_id"
```
<!-- /erd:tables -->

## Protected audit

The following tables are in `protected_audit`. The parent `organizations`
is in `firm_access`. Initial delivery outcomes reference the protected
event's `receipt_id` and cascade on deletion. Diagnostic records can expire
independently.

<!-- erd:tables protected_audit events initial_delivery diagnostics membership_effects membership_notices -->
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
    events {
        uuid receipt_id PK
        timestamptz occurred_at
        uuid organization_id FK
        uuid invitation_id
        uuid cancelled_invitation_id "nullable"
        uuid actor_id
        text verified_email
        text actor_role
        text source
        text action
        text reason
        text outcome
    }
    initial_delivery {
        uuid receipt_id PK, FK
        uuid reference
        uuid evidence_id
        timestamptz verified_at
        integer lifetime_minutes
        timestamptz observed_at
        text outcome PK
    }
    diagnostics {
        uuid receipt_id PK
        uuid organization_id FK
        timestamptz occurred_at
        integer elapsed_ms
    }
    membership_effects {
        uuid receipt_id PK, FK
        uuid action_id "nullable"
        uuid target_id "nullable"
        text target_role "nullable"
        text target_email "nullable"
        text prior_state "nullable"
        text resulting_state "nullable"
        text reason
        boolean reauthenticated "nullable"
        integer sessions_revoked
        uuid[] invitations_cancelled
        boolean notification_required
    }
    membership_notices {
        uuid receipt_id PK, FK
        timestamptz observed_at
        text outcome
    }
    organizations ||..o{ events : "organization_id"
    events ||--o{ initial_delivery : "receipt_id"
    organizations ||..o{ diagnostics : "organization_id"
    events ||--o| membership_effects : "receipt_id"
    membership_effects ||--o| membership_notices : "receipt_id"
```
<!-- /erd:tables -->

Membership receipts keep verified actor and target snapshots, the authority
or transition outcome, session count, canceled offer IDs and any required
notification. Only invitation IDs returned by the cancellation update at the
post-lock cutoff are recorded. A partial unique index permits at most one
required notice per action. Both detail tables cascade with the existing
protected core receipt under its two-year retention and case holds. The directory never
reads these historical addresses.

Staff receipts retain event-time snapshots. The copied identifiers have
no foreign keys back to staff actions or invitations. A partial unique
index limits expiry receipts to one per invitation.

<!-- erd:tables protected_audit staff_issuance staff_failures -->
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
    staff_issuance {
        uuid receipt_id PK
        timestamptz occurred_at
        uuid organization_id "nullable"
        uuid actor_id "nullable"
        text verified_email "nullable"
        text actor_role "nullable"
        text operation
        uuid action_id "nullable"
        uuid unknown_receipt_id UK "nullable"
        uuid target_id "nullable"
        uuid invitation_id "nullable"
        text reason "nullable"
        text outcome
    }
    staff_failures {
        uuid receipt_id PK
        timestamptz occurred_at
        uuid organization_id "nullable"
        uuid actor_id "nullable"
        text verified_email "nullable"
        text actor_role "nullable"
        text operation
        text stage
        uuid action_id "nullable"
    }
```
<!-- /erd:tables -->

The `protected_audit.feature_events` receipt records a named operator's
decision for one firm and feature, including the reason and previous
and resulting values. Its event-time identity survives the removal
of an assignment. Core holds and the two-year retention period apply.

<!-- erd:tables protected_audit feature_events -->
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
    feature_events {
        uuid receipt_id PK
        timestamptz occurred_at
        uuid organization_id FK
        uuid actor_id
        text verified_email
        text feature
        boolean previous_enabled
        boolean enabled
        text reason
        text outcome
    }
    organizations ||..o{ feature_events : "organization_id"
```
<!-- /erd:tables -->

## Retention and holds

In `protected_audit`, a custodian's actor ID is unique within the firm.
A hold targets a particular receipt and tier in a case. The three foreign
keys below point to `firm_access.organizations`. See the
[retention contract](firm-access-and-audit.md) for hold and purge behavior.

**Before enabling staff acceptance**, establish and verify separate retention,
hold and purge authority for unattributed denials. The protected
`staff_issuance` rows for denied acceptance have a NULL `organization_id`.
The [firm-scoped functions](../../deploy/database/migrations/003-staff-invitations/retention.sql)
cannot hold or purge them. A claimed firm must never determine custody.

<!-- erd:tables protected_audit custodians case_targets purges -->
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
    custodians {
        uuid organization_id PK, FK
        oid login_oid PK
        name login_name
        uuid actor_id
        boolean can_purge
    }
    case_targets {
        uuid organization_id PK, FK
        uuid case_id PK
        text basis
        uuid receipt_id PK
        text tier PK
        uuid hold_actor
        timestamptz hold_before
        uuid release_actor "nullable"
        timestamptz held_at "nullable"
        timestamptz released_at "nullable"
    }
    purges {
        uuid id PK
        uuid organization_id FK
        uuid actor_id
        timestamptz cutoff
        bigint core_deleted
        bigint supplementary_deleted
    }
    organizations ||--o{ custodians : "organization_id"
    organizations ||--o{ case_targets : "organization_id"
    organizations ||..o{ purges : "organization_id"
```
<!-- /erd:tables -->

## Baseline and test sink

The [runner](../../deploy/database/src/migration-runner.ts) maintains
`public.schema_migrations` for version 1 readiness and `public.migration_history`
for ordered migration history. The [sample table](../../deploy/database/migrations/001-synthetic-records.sql)
holds synthetic records. These tables have no foreign keys.

<!-- erd:tables public schema_migrations migration_history synthetic_records -->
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
    schema_migrations {
        integer version PK
    }
    migration_history {
        integer id PK
        text name
        timestamp run_on
    }
    synthetic_records {
        text key PK
        text label
    }
```
<!-- /erd:tables -->

Only the separate [staging bootstrap](../../infra/staging-admin/bootstrap.sql)
creates `operator_test.receipts`. The receive function checks the attempt
against the pending invitation. The table has no foreign key.

<!-- erd:tables operator_test receipts -->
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
    receipts {
        uuid attempt PK
        timestamptz received_at
    }
```
<!-- /erd:tables -->

## Updating this reference

Run `npm run db:erd` from the repository root with Node 24 and local Docker.
Review the diff and update the explanations in the same PR as the migration.
Run `npm run db:erd:check` to reproduce the required PR check without editing
files. Preview the diagrams in GitHub before review.

The [disposable runner](../../tests/ops/database-diagrams.sh) builds the
database tools from this checkout, applies migrations through 012 and
installs the separate staging sink inside a private PostgreSQL 17 container.
It uses no live database connection. The [catalog query](../../scripts/database/catalog.sql)
reads schema metadata and the migration version. A change to a constraint
or unique index can change the `erd:rules` fingerprint even when a relationship
looks identical. Review the migration and its effect on the prose.

The [generator](../../scripts/database/erd.ts) updates the summary and
marked Mermaid blocks. Each `erd:tables` comment lists a schema followed by
its tables in display order. Assign a new table once or remove a retired
name, then regenerate. For a new view, start with a marker followed immediately
by a Mermaid fence containing `erDiagram` and put `<!-- /erd:tables -->`
on the next line after the closing fence. Relationships appear in the child's
view. A new type or ambiguous name may need a [renderer](../../scripts/database/render.ts) change.

CI checks each pull request update. It cannot check the meaning of the prose
or verify a deployed environment. Follow the [packaged upgrade and rollback
checks](../decisions/pri-40-migration-runner.md#disposable-proof) separately.
