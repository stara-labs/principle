# Protected staging HTTPS

Browser access through IAP and the service agent's invocation grant are
separate checks. The customer endpoint is the only backend target.

```mermaid
---
config:
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 240
---
flowchart TD
    IP["Reserved customer IPv4"] --> Front["HTTPS proxy and URL map"]
    Front --> Backend["IAP backend"]
    Backend --> Group["Customer endpoint"]
    Group --> Service["Customer service"]
    Agent["IAP service agent"] -->|Invoke| Service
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

This root manages the HTTPS frontend, backend and one reviewer grant.
[Two declarative imports](imports.tf) propose adopting the existing app
endpoint group and the IAP agent’s invocation grant. The [app checks](app.tf)
read the live target and service policy first. They reject a marker target,
revision tag, URL mask, missing unconditional IAP invocation or public service
binding. Verify approved membership and effective access separately.

The old marker endpoint and its grant retain their state addresses. Neither
supplies the app route. **Do not apply this root without separate approval.**
Stop for any remote change, including recreation of a missing legacy grant.
Merging runs offline PR checks and the normal customer release. The old
edge apply workflow has been retired. Do not rerun historical jobs.

## Check the configuration locally

From the repository root, run `bash tests/ops/staging-edge.test.sh`.
It validates the entire root including both imports. OpenTofu 1.13.10 mock
providers cannot import, so the route tests use a disposable copy without
`imports.tf`. They require no cloud login. Remove this workaround when the
pinned version supports mocked imports or both import blocks are retired.

For live readback, state review and the separate retirement decision,
follow the [PRI-77 sequence](../../docs/decisions/pri-77-staging-edge-closeout.md).
