# Operator screens

[Web entry](../README.md) · [Request and response contracts](../../server/README.md)

| File | Responsibility |
| --- | --- |
| [main.tsx](main.tsx) | Displays the staging banner and mounts `FirmFeatures` for `/internal/features` and `OperatorPanel` for the onboarding page. |
| [NewTestFirm.tsx](NewTestFirm.tsx) | Previews a firm and uses `administratorAddress` to match the generated contact in the queue. Submits only its short name through the panel’s existing write and refresh cycle. |
| [OperatorPanel.tsx](OperatorPanel.tsx) | `OperatorPanel` loads assignments, expires stale choices, collects existing-contact verification separately from issuing an invitation, and reads back delivery status after an issue or replacement. |
| [FirmFeatures.tsx](FirmFeatures.tsx) | `FirmFeatures` shows assigned firms by label and stable ID. It offers controls for released features and asks for a reason before confirmation. |
| [useFirmFeatures.ts](useFirmFeatures.ts) | Exports `Feature`, `Setting` and `useFirmFeatures`. The hook returns rows, busy state, message, status ref, `clearMessage` and `refresh`. A refresh with a change submits the observed version before reading again. |
| [OperatorPanel.module.css](OperatorPanel.module.css) | Shares form, status and focus styles between screens and composes the [shared theme](../../../web/src/Theme.module.css). |

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    rect.actor { fill: #9692f520; stroke: #7874e6; rx: 6px; ry: 6px; }
    .actor-line { stroke: #80808f; }
---
sequenceDiagram
    participant Operator
    participant View as FirmFeatures
    participant Hook as useFirmFeatures
    participant API as /internal/api/features
    Operator->>View: Select firm, review effect and confirm reason
    View->>Hook: refresh with setting and reason
    Hook->>API: POST decision with expected version
    API-->>Hook: Saved, declined or uncertain
    Hook->>API: GET current settings
    API-->>Hook: Updated rows or read failure
    Hook-->>View: Current rows and status message
```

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
    Panel["OperatorPanel"] -->|Delegated access| Dialog["NewTestFirm"]
    Dialog -->|Confirmed label| Post["POST /internal/api/onboarding"]
    Post -->|Check current assignments| Panel

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Panel entry
```

See the [two-firm browser walkthrough](../../../../tests/integration/api/operator-test-firms.mjs).
An assigned test request still needs separate recipient verification and issuance.

Both screens refresh every 30 seconds while visible and clear stale data when
hidden. A failed read pauses polling until a successful manual refresh or new sign-in.
An uncertain reply triggers a read without repeating the write.
A feature update needs both a successful response and a fresh, changed version
with the requested state. A new selection or changed row set resets the review.

A pending assignment offers only **Record verification**. On refresh a
verified assignment has a new key. The form starts empty so the operator
must review the address and effect again. See the browser scenarios for
[verification](../../../../tests/integration/api/operator-invitations.mjs),
[first invitations](../../../../tests/integration/api/operator-panel.ts)
and [firm features](../../../../tests/integration/api/feature-page.ts).
