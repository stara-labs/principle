# Operator authentication in the browser

[Sign-in entry](../README.md) · [Identity server](../../identity/README.md)

| File | Responsibility |
| --- | --- |
| [main.tsx](main.tsx) | Mounts the page selected by the server path, cancels pending work on departure and reloads restored pages. |
| [OperatorAccess.tsx](OperatorAccess.tsx) | `SignIn` displays the fixed operator email and asks for each factor in turn. `SignOut` asks for confirmation before ending the operator session. |
| [SetupInstructions.tsx](SetupInstructions.tsx) | `SetupInstructions` draws a QR code on a local canvas and keeps the same key available for manual entry. |
| [OperatorAccess.module.css](OperatorAccess.module.css) | Uses the [shared theme](../../../web/src/Theme.module.css) for legible fields, keyboard focus and status in light, dark and forced colors. |
| [authentication.ts](authentication.ts) | `loadOperator` reads the bound `Operator`. `verifyPassword` selects first setup or the existing challenge. `operatorTotp` defines the supported profile. `confirmSetup` discards enrollment tokens and reports confirmed rejections through `SetupRejection`. `signIn` completes verification and requests a session. `signOut` requests its removal. |

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    rect.actor { fill: #9692f520; stroke: #7874e6; rx: 6px; ry: 6px; }
    .actor-line { stroke: #80808f; }
---
sequenceDiagram
    participant View as SignIn
    participant Host as Operator service
    participant Google as Identity Platform
    View->>Host: GET /internal/sign-in/config
    Host-->>View: Bound email and browser configuration
    View->>Google: Password in operator tenant
    opt Approved first setup
        Google-->>View: Password ID token
        View->>Host: POST /internal/sign-in/setup
        Host-->>View: 204 after live check
        View->>Google: Start enrollment
        Google-->>View: Setup key, parameters and deadline
        View->>View: Show the QR code and manual key
        View->>Host: POST /internal/sign-in/setup again
        Host-->>View: 204 if still eligible
        View->>Google: Confirm setup code
        Google-->>View: Discard enrollment tokens
        View->>Google: Sign in again with password
    end
    Google-->>View: Pending challenge and enrolled factors
    View->>Google: Authenticator code for that challenge and tenant
    Google-->>View: ID token
    View->>Host: POST /internal/sign-in/session with ID token
    Host-->>View: 204 after session verification
    View->>Host: GET /internal/onboarding
```

All Google calls omit browser credentials and send only the operator origin
as the referrer for browser key restrictions. Passwords and codes go directly
to Google. The browser does not save tokens in web storage. The operator
service receives only the resulting ID token in the session request body.
The [setup check](../../../../docs/engineering/operator-service.md#first-authenticator)
accepts password proof for a single named operator during an approved window.
It returns no cookie. Only a fresh MFA sign-in can request a session.

The browser checks [Google’s enrollment parameters](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v2/accounts.mfaEnrollment/start)
against the manual time-based profile (SHA1, six digits, 30 seconds).
It removes Base32 padding once for both setup methods. The
[authenticator URI](https://github.com/google/google-authenticator/wiki/Key-Uri-Format)
uses the bound address and the same Principle Staging issuer in the label and
query. The URI never becomes a link or an image request. The QR code and key
leave the screen on submission, timeout or page exit. A missing canvas leaves
manual entry available. Never capture either credential in review evidence.

For enrollment confirmation, check the HTTP response against the numeric
error code and any [Google status](https://github.com/googleapis/googleapis/blob/master/google/rpc/code.proto).
On a consistent 400, 401, 403 or 429 response the browser uses only the
[Firebase identifier](https://github.com/firebase/firebase-js-sdk/blob/e1836b11e640215524f569b3bece650842c29178/packages/auth/src/api/errors.ts)
before the [optional detail](https://github.com/firebase/firebase-js-sdk/blob/e1836b11e640215524f569b3bece650842c29178/packages/auth/src/api/index.ts#L237).
Only recognized identifiers select specific guidance. An unrecognized identifier
confirms rejection without establishing a cause. Missing, malformed or
contradictory replies leave the outcome uncertain. Never log or display
provider response details.

Failures show a short recovery message. Starting over reads the current IAP
binding again. There is no automatic request replay. Sign-out uses
`POST /internal/sign-in/logout` and redirects only on HTTP 204. If sign-out is
unconfirmed, the operator can retry or follow a link back to sign-in.

[Offline browser request tests](../../../../tests/unit/operator/browser-challenges.test.ts)
and [setup checks](../../../../tests/unit/operator/browser-setup.test.ts)
cover malformed configuration, deadlines, challenge denials and session responses.
