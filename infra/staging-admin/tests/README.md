# Operator infrastructure plans

Run the [offline checks](../README.md#check-without-a-cloud-account) from the
[operator root](../main.tf). Each case plans against a mock Google provider.
Use `tofu test -filter=tests/contract.tftest.hcl` to repeat just the service checks.

| File | Starting state and expected behavior |
| --- | --- |
| [accounts.tftest.hcl](accounts.tftest.hcl) | Verify protected account setup, private release, matched directory switch and explicit subset admission. Check the optional tenant alert and single-permission setup role. |
| [bootstrap.tftest.hcl](bootstrap.tftest.hcl) | Leave both releases unset. The default omits the issuer. With `issuer_bootstrap`, reserve its identity, empty secret container and protected backend for the audience ID. Keep the service, route and access grants absent. |
| [paired-release.json](paired-release.json) | Synthetic panel, issuer and account inputs use different image digests and numbered config versions. |
| [contract.tftest.hcl](contract.tftest.hcl) | Check service ingress, startup, workload identities, secret mounts, deployment grants and instance restrictions. Reject incompatible or mutable pins. |
| [federation.tftest.hcl](federation.tftest.hcl) | Check the panel deployment role, immutable workflow subject, main-only push and disabled federation path. |
| [monitoring.tftest.hcl](monitoring.tftest.hcl) | Verify the closed default, staging-only channel, event filters, aggregate threshold and admission guard before opening either backend. |
| [upstream.tftest.hcl](upstream.tftest.hcl) | Plan [Google-side warnings](../README.md#google-side-warnings-before-operator-admission) with distinct synthetic scope inputs. Check exact filters, aggregation, channel, closed access and observed panel metadata. |
| [routing.tftest.hcl](routing.tftest.hcl) | Follow the sign-in paths through IAP to the issuer. Verify matching named admission, then reject incomplete releases and disallowed reviewers. |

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
    Inputs["Release and operator inputs"] --> Plan["Mock operator plan"]
    Plan --> Bootstrap["Default or issuer bootstrap"]
    Plan --> Protected["Pinned panel and issuer"]
    Protected --> Route["Sign-in paths to issuer"]
    Protected --> Directory["Optional account service and explicit admission"]
    Protected --> Monitoring["Monitoring before access"]
    Monitoring --> Access["Same named users on both backends"]
    Plan --> Rejected["Expected input or pairing error"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Inputs entry
```

Distinct synthetic identities, backend IDs and config versions make swaps
visible. The [edge](../edge.tf) must send only `/internal/sign-in` and its
descendants to the [issuer](../issuer.tf). The panel remains the default.
With no named operators, neither backend grants reviewer access.

Use `tofu test -filter=tests/monitoring.tftest.hcl` for the [failure monitoring](../README.md#operator-failure-monitoring) cases.
The plans check declarations only. Verify inherited permissions, issuer
account-lookup scope, mounted credentials, signed audiences and an actual
operator session through the [qualification gates](../README.md#ordered-qualification-gates).
