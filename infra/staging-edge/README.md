# Protected staging HTTPS

Browser access through IAP and the service agent's invocation grant are
separate checks. The customer endpoint is the only backend target.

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
    IP["Reserved customer IPv4"] --> Front["HTTPS proxy and URL map"]
    Front --> Backend["IAP backend"]
    Backend --> Group["Customer endpoint"]
    Group --> Service["Customer service"]
    Agent["IAP service agent"] -->|Invoke| Service

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class IP,Agent entry
```

[main.tf](main.tf) reads the existing address, configures the TLS frontend
and backend, and takes one sensitive `staging_iap_member` input for the
reviewer binding. The `staging_a_record` output reports the address owned by
the separate reservation root. [app.tf](app.tf) checks the target and
service policy and declares the endpoint and individual invocation grant.
[.terraform.lock.hcl](.terraform.lock.hcl) pins the provider.
[tests/](tests/) covers routing and access with a mock provider.

`staging.principle.tax` sends requests through Google-managed IAP to the
customer app. The [address root](../staging-edge-ip/) owns the static IP.
The [app root](../staging-app/) owns the service and private smoke caller.

This root manages the HTTPS frontend, backend, one reviewer grant, the
customer app endpoint and the IAP agent's individual invocation grant.
The [app checks](app.tf) reject a marker target, revision tag, URL mask,
missing unconditional IAP invocation or public service binding. Verify
approved membership and effective access separately.

**Only use this revision after verified adoption.** The [original import
declarations](https://github.com/stara-labs/principle/blob/f8eecf4667f487959d525e7b3f90769d0ac8b72a/infra/staging-edge/imports.tf)
are retained in history. A proposed creation of either app resource is a
stop. [PRI-77](../../docs/decisions/pri-77-staging-edge-closeout.md#retirement-record)
retired the marker endpoint, invocation grant and service. Recover only to
a verified app revision. A merge does not apply this root. Do not rerun
historical apply jobs.

## Check the configuration locally

From this directory with OpenTofu 1.13.10, run the same offline checks as CI.

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```

All route and grant checks run on the complete root. With no imports the
mock provider no longer needs the temporary copy used during adoption.
