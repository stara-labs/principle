# Customer HTTP and firm access

[API workspace](../README.md) · [Repositories](database/README.md) · [Feature rules](../../../docs/engineering/standards.md#feature-availability-and-authorization)

Start with [server.ts](server.ts) for an ordinary request. For a protected
feature, first check [onboarding.ts](onboarding.ts) to see whether the host
registers its handler. A missing route and a denied request are different
outcomes.

## Default listener

| File | Input and result |
| --- | --- |
| [server.ts](server.ts) | `createApiServer(database?, webRoot?, features?)` returns a Node server. Each `RegisterRoutes` callback declares exact paths before listening. Reserved or duplicate registrations fail at startup. |
| [database-connection.ts](database-connection.ts) | `openDatabasePool` returns a PostgreSQL pool and cleanup function. A configured private instance requires the connector and verified login. `privateCredentials` validates the instance and role-specific URL for runtime and migration tools before connection. Private connector and login failures use `PrivateDatabaseStartupError`. |
| [db.ts](db.ts) | `prepareDatabase` warms Prisma with a read-only readiness query before the listener opens. `createDatabase` exposes fresh readiness checks, sample reads and cleanup. The 750 ms read budget covers the pool wait, setup, Prisma reads and commit on the same connection. |
| [database/](database/README.md) | Repositories request Prisma record reads, call protected database functions and validate returned rows. |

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
    Get["GET request"] --> Router["createApiServer"]
    Router -->|"GET /health"| Live["200, no database read"]
    Router -->|"GET /health/ready"| Ready["checkReadiness"]
    Router -->|"GET /api/records/sample-return"| Sample["readSample"]
    Ready --> Readiness["Database readiness row"]
    Sample --> Readiness
    Sample --> Record["Record or 404 if unseeded"]
    Router -->|"web root configured"| Web["Static file or 404"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Get entry
```

A missing database, missing readiness row or failed read produces 503 on the two
database paths. Static files support GET and HEAD. The root and both
preview paths (`/preview/cpa`, `/preview/client`) map to the web index.
A preview does not establish a user role.

## Protected host

The default listener never invokes `onboarding`. [Disposable onboarding](../../../tests/integration/fixtures/onboarding/activation.ts)
shows how a caller supplies settings and separate pools. With organization
entry off, the factory registers no feature routes. With it on, missing
required adapters or reused pools stop startup.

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
    Host["onboarding(candidate)"] --> Settings["resolveFeatures"]
    Staging["CUSTOMER_PROFILE=staging"] --> Config["customerProfile"]
    Config --> Login["Verify restricted logins"]
    Login --> Routes["customerRoutes"] --> Settings
    Settings -->|"organization enabled"| Register["Register feature handlers"]
    Register --> Activation["Activation and return"]
    Register --> Home["Organization and session"]
    Register -->|"staffInvitations"| Offers["Staff offers"]
    Register -->|"membershipManagement"| Changes["Membership changes"]
    Activation --> Identity["Verify proof and current account"]
    Changes -->|"administrator proof"| Identity
    Identity --> Repos["Typed repositories"]
    Home --> Repos
    Offers --> Repos
    Changes --> Repos
    Repos --> DB["PostgreSQL authorization and protected actions"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Host,Staging entry
```

| File | Responsibility |
| --- | --- |
| [customer-config.ts](customer-config.ts) | `customerProfile` validates the single staging target, bounded firm and tenant lists, browser key and separate secrets. |
| [customer.ts](customer.ts) | `stagingCustomer` verifies private logins before registering `customerRoutes`. `workloadToken` obtains the attached identity’s short-lived credential. See [staging gates](../../../infra/staging-app/README.md#managed-customer-entry). |
| [onboarding.ts](onboarding.ts) | `onboarding` builds an unstarted server from host settings, identity adapters, dedicated pools and the requested feature handlers. |
| [features.ts](features.ts) | `resolveFeatures` validates settings. `rolloutFirms` supplies database scope. `entryCapabilities` derives UI actions from verified entry, rollout and, in managed mode, current firm settings. |
| [initial-activation.ts](initial-activation.ts) | `initialActivation` handles verification, activation and return. `activationRoutes` and `memberRoutes` register the corresponding pages and APIs. |
| [identity.ts](identity.ts) | `verifiedAccount` checks signed claims, password and TOTP evidence and current account standing. `verifyFirstAdmin` and `verifyStaff` check the offer. `activateFirstAdmin` and `activateStaff` recheck before committing. `returnSession` requires existing access. |
| [managed-identity.ts](managed-identity.ts) | `managedAccounts` builds a read-only account lookup for the configured project and exact tenant and subject. |
| [organization.ts](organization.ts) | `organization` handles entry, own profile, session time, continuation and logout. `organizationRoutes` registers the main page and session APIs. |
| [request-guard.ts](request-guard.ts) | `sessionDigest` validates and hashes the handle. `sessionTime` reads the clock, `continueSession` requests an idle extension and `withFirmAccess` runs a scoped read. |
| [invitations.ts](invitations.ts) | `credential` extracts the session cookie. `invitationRoutes` registers authorized list and command handling and an optional standalone page. |
| [staff-issue.ts](staff-issue.ts) | `issueStaffInvitation`, `resendStaffInvitation` and `correctStaffInvitation` use a synthetic sender. `cancelStaffInvitation` retires an offer. `reconcileStaffSend` checks the original attempt without sending again. |
| [memberships.ts](memberships.ts) | `memberLifecycle` registers directory and membership changes, reports notification outcomes and checks for confirmed loss of access. |

### Route lookup

Each row requires organization entry. Additional settings narrow registration.
Handlers still verify access on each request. UI capability flags cannot grant it.

| Additional setting | Method and path | Successful result |
| --- | --- | --- |
| None | GET `/activate`, `/sign-in`, `/organization` | Customer web index |
| None | GET `/api/initial/provider` | Browser identity configuration |
| None | POST `/api/initial/verification` | Firm name for confirmation |
| None | POST `/api/initial/activation`, `/api/initial/sign-in` | Session cookie after activation or returning sign-in |
| None | POST `/api/organization/entry`, `/api/organization/logout` | Verified firm, membership, role and capabilities on entry, or a signed-out response |
| None | POST `/api/organization/time`, `/api/organization/continue` | Remaining time and limiting deadline. Only Continue can extend idle time. |
| `memberEntry` | GET `/join`, POST `/api/staff/verification`, `/api/staff/activation` | Join page, firm name, then session cookie on acceptance |
| `memberEntry` | POST `/api/organization/profile` | Current member's own profile |
| `staffInvitations` | GET or POST `/api/admin/invitations` | Authorized list or reference after issue, resend, correction, cancellation or status check |
| `membershipManagement` | POST `/api/admin/members`, `/api/admin/members/change` | Directory or outcome of suspension, reactivation or removal |

The protected host embeds invitations. Only an explicit standalone
`invitationRoutes` registration adds the guarded `/admin/invitations` page.
See [registration tests](../../../tests/integration/api/unit/features.test.ts)
and [the onboarding walkthrough](../../../docs/engineering/initial-onboarding.md).
