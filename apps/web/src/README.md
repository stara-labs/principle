# Customer views

[Web workspace](../README.md) · [API modules](../../api/src/README.md)

[main.tsx](main.tsx) mounts the default export of [App.tsx](App.tsx) in
`#root`. `App` reads the browser pathname once the host serves the HTML.
A React branch alone cannot make a path available on the server.

## Sample and previews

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
  App["App reads pathname"] -->|Home| Record["SampleRecordView"]
  App -->|CPA preview| CPA["ShellPreview with sample child"]
  App -->|Client preview| Client["ShellPreview with example content"]
  CPA --> Record
  CPA --> Layout["usePreviewLayout"]
  Client --> Layout
  Record --> API["GET /api/records/sample-return"]
  API -->|Valid record| Fields["Key and label"]
  API -->|Recognized missing record| Empty["Empty state"]
  API -->|Other failure| Alert["Error alert"]

  classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
  classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
  class App entry
```

The sample view inside [App.tsx](App.tsx) accepts only a record with string
`key` and `label` fields. It shows the empty state only for a 404 with the
expected JSON error. Both preview audiences are illustrative and confer no access.

| Module | Interface |
| --- | --- |
| [ShellPreview.tsx](ShellPreview.tsx) | The default `ShellPreview` takes an audience and optional children. It renders the navigation, workspace and details panel. |
| [usePreviewLayout.ts](usePreviewLayout.ts) | `usePreviewLayout(homeHref, hasContext)` returns layout measurements, focus references and resize and toggle actions. |

## Protected pages

[onboarding.ts](../../api/src/onboarding.ts) composes the protected routes
from [server settings](../../api/src/features.ts). The default listener
does not register them. The server checks each request even when a button
is visible.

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
  Invite["/activate or /join"] --> Setup["InitialActivation"]
  Return["/sign-in"] --> SignIn["SignIn"]
  Setup -->|Tenant| Auth["Authenticator"]
  SignIn -->|Tenant| Auth
  Auth -->|Completion callback| Caller["Calling view"]
  Caller -->|Invitation| Check["Verify firm, then confirm activation"]
  Caller -->|Returning user| Login["Request a session"]
  Check -->|Success| Home["/organization"]
  Login -->|Success| Home
  Home --> Scope["Load firm, role and capabilities"]
  Scope --> Timer["SessionCountdown"]
  Scope -->|Own profile| Profile["POST /api/organization/profile"]
  Scope -->|Invite members| Offers["Invitations"]
  Scope -->|Manage members| Staff["StaffAccess"]

  classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
  classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
  class Invite,Return entry
```

| Module | Input, action and outcome |
| --- | --- |
| [InitialActivation.tsx](InitialActivation.tsx) | `InitialActivation` reads and clears the invitation fragment. It uses `/api/initial/` for the first administrator or `/api/staff/` for a member, calling `verification` before `activation`. `SignIn` uses `/api/initial/sign-in` for returning users. |
| [Authenticator.tsx](Authenticator.tsx) | `Authenticator` uses the tenant and `/api/initial/provider` configuration for managed sign-in and authenticator verification. Its completion callback supplies proof or a failure reason to the caller. |
| [EntryFailure.tsx](EntryFailure.tsx) | `EntryFailure` maps a reason to a focused message and calls `startSignIn` when the user chooses to return. |
| [Organization.tsx](Organization.tsx) | `Organization` loads the firm and role from `/api/organization/entry`, offers permitted actions and calls `onAccessEnded` after loss of access. It also exports `Help` and `retirePresentedSession`, which requests logout during recovery. |
| [SessionCountdown.tsx](SessionCountdown.tsx) | `SessionCountdown` uses the host's `read` and `continueSession` callbacks. The host calls `/api/organization/time` and `/api/organization/continue`. Only an idle warning offers continuation. |
| [Invitations.tsx](Invitations.tsx) | `Invitations` reads pending offers and submits issue, resend, correction, cancellation and delivery checks to `/api/admin/invitations`. |
| [Members.tsx](Members.tsx) | `StaffAccess` opens the directory from `/api/admin/members` and submits suspension, reactivation or removal to `/api/admin/members/change`. A change to an administrator’s access also requires the acting administrator to verify their own account with `Authenticator`. |

**Two useful traces**

- A lost activation response leaves completion uncertain. Recovery requests
  logout before fresh sign-in and avoids replaying activation.
- The protected organization view embeds invitations for eligible administrators.
  The separate `/admin/invitations` page requires explicit standalone registration
  in [invitationRoutes](../../api/src/invitations.ts).

## Styles

| CSS module | Responsibility |
| --- | --- |
| [Theme.module.css](Theme.module.css) | Shared light and dark colors, typography, spacing and control sizes. |
| [ShellPreview.module.css](ShellPreview.module.css) | Preview layout, navigation rail, context panel and sizing variables read by the layout hook. |
| [EntryFailure.module.css](EntryFailure.module.css) | Entry messages, sign-in fields and activation forms. |
| [Organization.module.css](Organization.module.css) | Organization home, profile and access states. |
| [SessionCountdown.module.css](SessionCountdown.module.css) | Session warning, timer and continuation control. |
| [Invitations.module.css](Invitations.module.css) | Recipient forms, offer rows and delivery status. |
| [Members.module.css](Members.module.css) | Member identities, actions and confirmation panel. |

See the [component tests](../../../tests/integration/web/) and
[browser scenarios](../../../tests/acceptance/) for the behavior behind these views.
