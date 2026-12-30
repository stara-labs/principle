# Operator HTTP service

[Operator app](../README.md) · [Browser entry](../web/README.md) · [Identity contract](../../../docs/engineering/operator-service.md)

| Path | API and responsibility |
| --- | --- |
| [iap.ts](iap.ts) | Both services call `identity` to verify a signed assertion for their own IAP audience and find the exact named subject and email. |
| [service.ts](service.ts) | The process entry point. `settings` validates the profile, `principal` matches the signed IAP identity to an individual database login, and `syntheticSink` adapts observer access to a `Sender`. |
| [operator-panel.ts](operator-panel.ts) | `createOperatorServer(host)` returns a Node HTTP server. `Host` supplies identity resolution, the web root, denial and control failure signals, and delivery dependencies. `Sender` takes a `Dispatch` and abort signal and returns an observation or no evidence. |
| [database/](database/README.md) | Loads startup checks and exposes separate interfaces for operator work and delivery observations. |

Startup checks each configured login and the observer before listening.
For a protected request, the host verifies the signed Google Identity-Aware
Proxy (IAP) assertion. The separate [identity service](../identity/README.md) must already have issued the operator
session. Database routines check its digest and MFA window.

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
    Request["Incoming request"] --> Host{"Host matches?"}
    Host -->|No| Denied["403"]
    Host -->|GET /| Root{"Current operator session?"}
    Root -->|Yes| Home["Redirect to onboarding"]
    Root -->|No| Login["Redirect to operator sign-in"]
    Host -->|Health or assets| Static["Readiness or static file"]
    Host -->|Protected route| Verify["Resolve named operator and session digest"]
    Verify -->|Unavailable| Denied
    Verify -->|GET| Read["Read assignments or firm settings"]
    Read --> Page["HTML page or JSON rows"]
    Verify -->|POST| Confirm["Check origin, JSON and confirmation"]
    Confirm -->|Test firm| Prepare["Check delegation and queue synthetic request"]
    Confirm -->|Verification| Record["Check assignment and record contact verification"]
    Confirm -->|Invitation| Issue["Recheck assignment and commit issuance"]
    Issue -->|New attempt only| Observe["Synthetic sink and delivery observation"]
    Confirm -->|Feature| Set["Check assignment, release and version in transaction"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Request entry
```

| Route | Behavior |
| --- | --- |
| `GET /` | Redirect to `/internal/onboarding` after a successful protected queue read, otherwise send missing or invalid sessions to `/internal/sign-in`. Never cache the redirect. Unexpected failures deny access. |
| `GET /internal/onboarding` and `GET /internal/features` | Run the matching protected read before serving the HTML shell. |
| `/internal/api/onboarding` | GET returns keyed assignments. Only when delegated, it also returns `X-Principle-Test-Firms: allowed`. A POST with `confirm: prepare-test-firm` and a label rechecks authority and queues a test request. For pending rows, POST records existing-contact verification and returns `recorded: true`. A new key and separate issue or replacement confirmation are required for the firm ID, reference, expiry and delivery status. |
| `/internal/api/features` | GET returns assigned firms and feature states. POST checks the requested change, reason and expected version. Success returns `changed: true`. |
| `GET /health/ready` and `GET /assets/*` | Return 204 for readiness or serve supported JS, CSS and font assets after the host check. |

An unconfirmed write can return 409. The browser reads current state before
another decision. A replayed receipt carries no dispatch. A missing or late
sender response cannot establish delivery failure.
