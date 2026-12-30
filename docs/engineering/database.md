# Database entity relationship diagrams

[Access](#firm-access) · [Provisioning](#first-administrator) · [Staff](#staff-invitations) · [Features](#firm-features) · [Audit](#protected-audit) · [Retention](#retention-and-holds) · [Baseline](#baseline-and-test-sink)

Start with [Prisma models](../../deploy/database/prisma/schema.prisma).
The [migration history](../../deploy/database/prisma/migrations/) also enforces PostgreSQL
constraints and privileges. The optional staging receipt table is separate.

<!-- erd:summary -->
**After 26 Prisma migrations** the database includes 37 tables and 31 foreign keys, including the baseline.
<!-- erd:rules b33f728d64b7b810161370df64f9112f9b8edde825d051dbaae0a5d268ea6e68 -->

Use `npm run db:status` against an approved target to check the installed history.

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

**Membership origin.** [Firm relationships](../../deploy/database/prisma/migrations/20261222040000_firm_relationships/migration.sql)
supports multiple memberships per firm and a single membership per identity.
Either the initial or the staff invitation is required, never both. The
partial unique index on the firm for initial invitations permits only one
initial administrator activation, even after a role change. A staff invitation
can activate one member. Neither origin can change. A suspended membership
is inactive. Removal also sets `removed_at` and is terminal. Restoration from
suspension requires authentication after `reactivated_at`.

**Firm restoration.** [Restoration protection](../../deploy/database/prisma/migrations/20261222090000_initial_activation/migration.sql)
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
        timestamptz(6) authentication_after "nullable"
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
        timestamptz(6) issued_at
        timestamptz(6) expires_at
        timestamptz(6) cancelled_at "nullable"
        timestamptz(6) consumed_at "nullable"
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
        timestamptz(6) removed_at "nullable"
        timestamptz(6) reactivated_at "nullable"
        uuid access_version
    }
    sessions {
        bytea token_hash PK
        uuid organization_id FK
        uuid membership_id FK
        timestamptz(6) started_at
        timestamptz(6) idle_until
        timestamptz(6) hard_until
        timestamptz(6) revoked_at "nullable"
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
`(organization_id, id)` on its parent. See [activation](../../deploy/database/prisma/migrations/20261222090000_initial_activation/migration.sql)
and [session checks](../../deploy/database/prisma/migrations/20261222110000_session_authority/migration.sql).

## First administrator

In `firm_access`, each operator session references `operators.actor_id`.
Removing the operator cascades to those sessions. The provisioning log
`firm_access.events` copies identifiers without foreign keys. Protected
receipts live in [a separate schema](#protected-audit).

<!-- erd:tables firm_access operators operator_sessions events operator_accounts -->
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
        timestamptz(6) mfa_at
        timestamptz(6) expires_at
        timestamptz(6) revoked_at "nullable"
    }
    events {
        uuid id PK
        timestamptz(6) occurred_at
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
    operator_accounts {
        uuid actor PK
        text email UK
        text display_name
        text subject UK "nullable"
        text uid UK "nullable"
        boolean manager
        text state
        bytea challenge UK "nullable"
        timestamptz deadline "nullable"
        uuid attempt "nullable"
        text delivery "nullable"
        timestamptz last_login "nullable"
        timestamptz withdrawn "nullable"
        timestamptz last_reset "nullable"
        bytea session_key UK "nullable"
        timestamptz session_end "nullable"
    }
    operators ||..o{ operator_sessions : "actor_id"
```
<!-- /erd:tables -->

Each approval can back at most one [initial invitation](#firm-access).
Partial unique indexes allow one current approval per partner and one
uncancelled initial invitation per organization. A staging assignment binds
one approval to a verification request with its own deadline. Only the
assigned operator can record the initial check. The actor and login OID
are checked at execution time.

<!-- erd:tables firm_access approvals verification_requests initial_checks initial_handoffs -->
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
    verification_requests {
        uuid approval_id PK, FK
        uuid request_id UK
        uuid actor_id
        oid login_oid
        text organization_name
        timestamptz expires_at
    }
    initial_checks {
        uuid approval_id PK, FK
        uuid actor_id
        uuid evidence_id UK
        timestamptz(6) mfa_at
        text verification
        text organization_name
        timestamptz(6) verified_at
        timestamptz(6) valid_until
    }
    initial_handoffs {
        uuid invitation_id PK, FK
        uuid attempt UK
        uuid reference UK
        text delivery
    }
    approvals ||--o| verification_requests : "approval_id"
    approvals ||--o| initial_checks : "approval_id"
    invitations ||--o| initial_handoffs : "invitation_id"
```
<!-- /erd:tables -->

The [operator flow](initial-onboarding.md) checks the approval and records
an [initial delivery attempt](../../deploy/database/prisma/migrations/20261222080000_firm_provisioning/migration.sql).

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
        timestamptz(6) issued_at
        timestamptz(6) expires_at
        timestamptz(6) retired_at "nullable"
        timestamptz(6) accepted_at "nullable"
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
        timestamptz(6) observed_at "nullable"
        timestamptz(6) sender_ack_at "nullable"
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

The [staff issuance rules](../../deploy/database/prisma/migrations/20261222140000_staff_invitations/migration.sql)
allow at most one unretired offer per firm and address and at most one
unresolved delivery per offer. Request IDs must be unique within a firm.
The [member migration](../../deploy/database/prisma/migrations/20261222040000_firm_relationships/migration.sql) permits
issuance to a verified identity with no membership. Only a signed-in recipient
with matching managed MFA, tenant, subject and exact address can accept.
`accepted_at` and `retired_at` coincide on acceptance. The same transaction
records the new membership, session and protected activation receipt. A
cancellation has no `accepted_at` and never removes access already granted.

### Member upgrade and recovery

A clean install includes member entry. Installing the schema leaves the
feature off. Keep compatible tools pinned on rollback and follow the
[restore and recovery gates](../decisions/pri-98-prisma.md#changes-and-recovery).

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

See [Membership actions](../../deploy/database/prisma/migrations/20261222180000_membership_actions/migration.sql).
It installs no runtime login or grants to customer roles. The
[disposable fixture](../../tests/integration/fixtures/access/lifecycle.ts)
separates four existing roles from the membership manager (directory,
transition and cutoff check) and the notification observer (append one
outcome). Neither gets direct table access or the internal MFA predicate.
The API preserves the administrator-only `organization_entry(bytea)`
contract and grants. It delegates to the member entry function with an empty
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

[Feature checks](../../deploy/database/prisma/migrations/20261222120000_firm_features/migration.sql)
apply to invitation, entry and membership calls. Three features start
unreleased, with no firm assignments or customer permissions. Coordinate
activation with the [operator service](operator-service.md#firm-features).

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
        timestamptz(6) occurred_at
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
        timestamptz(6) verified_at
        integer lifetime_minutes
        timestamptz(6) observed_at
        text outcome PK
    }
    diagnostics {
        uuid receipt_id PK
        uuid organization_id FK
        timestamptz(6) occurred_at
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
        uuid[] invitations_cancelled "nullable"
        boolean notification_required
    }
    membership_notices {
        uuid receipt_id PK, FK
        timestamptz(6) observed_at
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
        timestamptz(6) occurred_at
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
        timestamptz(6) occurred_at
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

Operator sign-in and sign-out decisions have no firm. Their separate
`operator_session_events` rows retain the actor ID, time, operation and
outcome without an email, cookie or digest. They have no foreign key and
no firm-based purge path. The same applies to `verification_events`, which
correlates assignment, retirement and confirmation through stable references.
The calling login OID identifies the custodian or operator, while the actor
ID identifies the assigned operator when known. Confirm retention and hold
handling before enabling access.

<!-- erd:tables protected_audit feature_events operator_session_events verification_events operator_account_events -->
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
        timestamptz(6) occurred_at
        uuid organization_id FK
        uuid actor_id
        text verified_email
        text feature
        boolean previous_enabled
        boolean enabled
        text reason
        text outcome
    }
    operator_session_events {
        uuid id PK
        timestamptz occurred_at
        uuid actor_id
        text action
        boolean succeeded
    }
    verification_events {
        uuid id PK
        timestamptz occurred_at
        oid login_oid
        uuid actor_id "nullable"
        text action
        uuid approval_id "nullable"
        uuid request_id "nullable"
        uuid evidence_id "nullable"
        boolean succeeded
    }
    operator_account_events {
        uuid id PK
        timestamptz occurred_at
        uuid actor "nullable"
        uuid target "nullable"
        text action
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
The [firm-scoped functions](../../deploy/database/prisma/migrations/20261222050000_audit_retention/migration.sql)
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
        timestamptz(6) hold_before
        uuid release_actor "nullable"
        timestamptz(6) held_at "nullable"
        timestamptz(6) released_at "nullable"
    }
    purges {
        uuid id PK
        uuid organization_id FK
        uuid actor_id
        timestamptz(6) cutoff
        bigint core_deleted
        bigint supplementary_deleted
    }
    organizations ||--o{ custodians : "organization_id"
    organizations ||--o{ case_targets : "organization_id"
    organizations ||..o{ purges : "organization_id"
```
<!-- /erd:tables -->

## Baseline and test sink

Prisma Migrate owns `public._prisma_migrations`. The API can read the
`database_readiness` sentinel and the optional sample in `synthetic_records`.
It has no ledger grant. These tables have no foreign keys.

<!-- erd:tables public database_readiness _prisma_migrations synthetic_records -->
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
    database_readiness {
        integer id PK
    }
    _prisma_migrations {
        character_varying(36) id PK
        character_varying(64) checksum
        timestamptz finished_at "nullable"
        character_varying(255) migration_name
        text logs "nullable"
        timestamptz rolled_back_at "nullable"
        timestamptz started_at
        integer applied_steps_count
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
database tools from this checkout, applies all Prisma migrations and
installs the separate staging sink inside a private PostgreSQL 17 container.
It uses no live database connection. The [catalog query](../../scripts/database/catalog.sql)
reads schema metadata and counts completed migrations. The same run refreshes
the [PostgreSQL integrity checks](../../deploy/database/checks/catalog.sql). A change to a constraint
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
or verify a deployed environment. Follow the [packaged deployment and rollback
checks](../decisions/pri-98-prisma.md#disposable-proof) separately.
