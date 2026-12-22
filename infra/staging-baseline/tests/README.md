# Baseline job plans

Use the [offline checks](../README.md#offline-checks) in the parent directory.
Both suites plan [the job definitions](../main.tf) with a mock Google provider.

- [selection.tftest.hcl](selection.tftest.hcl) checks the empty default,
  independent opt-in for each ID and baseline job, explicit retirement and rejection of unapproved modes,
  images and secret versions.
- [contract.tftest.hcl](contract.tftest.hcl) checks all four modes together,
  including name limits, account isolation, secret mounts, private routing, execution
  bounds and deletion protection.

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
flowchart TD
    Inputs["Synthetic pins"] --> Plan["Mock job plan"]
    Plan --> Modes["Selected jobs and identities"]
    Plan --> Limits["Execution and access boundaries"]
    Plan --> Invalid["Invalid input rejected"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Inputs entry
```

These plans cannot inspect the owner-only file contents, verify effective IAM
or prove access to the database or evidence storage. Record those checks
separately before relying on a run.
