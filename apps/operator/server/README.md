# Operator HTTP service

[Operator app](../README.md) · [Browser entry](../web/README.md) · [Identity contract](../../../docs/engineering/operator-service.md)

| Path | API and responsibility |
| --- | --- |
| [service.ts](service.ts) | The process entry point. `settings` validates the profile, `principal` matches the signed IAP identity to an individual database login, and `syntheticSink` adapts observer access to a `Sender`. |
| [operator-panel.ts](operator-panel.ts) | `createOperatorServer(host)` returns a Node HTTP server. `Host` supplies identity resolution, the web root, denial reporting and delivery dependencies. `Sender` takes a `Dispatch` and abort signal and returns an observation or no evidence. |
| [database/](database/README.md) | Loads startup checks and exposes separate interfaces for operator work and delivery observations. |

Startup checks each configured login and the observer before listening.
For a protected request, the host verifies the signed Google Identity-Aware
Proxy (IAP) assertion. An upstream service must already have issued the operator
session. Database routines check its digest and MFA window.

```mermaid
---
config:
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 240
---
flowchart TD
    Request["Incoming request"] --> Host{"Host matches?"}
    Host -->|No| Denied["403"]
    Host -->|Health or assets| Static["Readiness or static file"]
    Host -->|Protected route| Verify["Resolve named operator and session digest"]
    Verify -->|Unavailable| Denied
    Verify -->|GET| Read["Read assignments or firm settings"]
    Read --> Page["HTML page or JSON rows"]
    Verify -->|POST| Confirm["Check origin, JSON and confirmation"]
    Confirm -->|Invitation| Issue["Recheck assignment and commit issuance"]
    Issue -->|New attempt only| Observe["Synthetic sink and delivery observation"]
    Confirm -->|Feature| Set["Check assignment, release and version in transaction"]
```

| Route | Behavior |
| --- | --- |
| `GET /internal/onboarding` and `GET /internal/features` | Run the matching protected read before serving the HTML shell. |
| `/internal/api/onboarding` | GET returns assignments with selection keys. POST confirms the selected recipient, purpose and issue or replacement action. A successful response carries the firm ID, reference, expiry and delivery status. |
| `/internal/api/features` | GET returns assigned firms and feature states. POST checks the requested change, reason and expected version. Success returns `changed: true`. |
| `GET /health/ready` and `GET /assets/*` | Return 204 for readiness or serve supported JS, CSS and font assets after the host check. |

An unconfirmed write can return 409. The browser reads current state before
another decision. A replayed receipt carries no dispatch. A missing or late
sender response cannot establish delivery failure.
