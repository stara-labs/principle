# Operator identity service

[Operator app](../README.md) · [Release gates](../../../docs/engineering/operator-service.md#operator-sign-in)

The [sign-in UI](../sign-in/README.md) sends the password and authenticator
code directly to Identity Platform. This service checks password proof at
`/internal/sign-in/setup` and fresh MFA proof at `/internal/sign-in/session`.
Setup cannot create a session. The [panel](../server/README.md) never gets that token or a
database login capable of issuing sessions.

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
    IAP["Signed IAP request"] --> Binding["Named operator binding"]
    Binding --> Proof["Verify tenant ID token"]
    Proof --> Account["Read current account and enrollment"]
    Account -->|Approved and unenrolled| Setup["Permit setup without a cookie"]
    Account -->|Fresh MFA| Issue["Lock operator and write session and receipt"]
    Issue --> Cookie["Secure HTTP-only cookie"]
    Binding --> Revoke["Revoke matching session on sign-out"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class IAP entry
```

| Module | Responsibility |
| --- | --- |
| [service.ts](service.ts) | Starts the sign-in listener after validating the staging profile and issuer privileges over a private database connection. |
| [profile.ts](profile.ts) | `issuerSettings` accepts only the staging profile and unique operator mappings. `activeSetupExpiry` limits first setup to the configured window. |
| [server.ts](server.ts) | `createIdentityServer` checks signed IAP on every request. Serves the protected page, assets and client configuration. Accepts same-origin JSON posts for setup checks, session creation and sign-out. |
| [proof.ts](proof.ts) | `verifySetupProof` returns a setup decision only. `verifyOperatorProof` requires fresh MFA to return a session window. |
| [account.ts](account.ts) | `lookupAccount` reads a single tenant UID using workload credentials. `matchesCurrentAccount` checks standing and requires zero factors for setup or one current TOTP enrolled before sign-in. |
| [database/](database/README.md) | Checks database permissions and invokes the session routines as the isolated issuer. |
