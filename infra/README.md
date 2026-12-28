# Infrastructure ownership and environment separation

[PRI-96](https://linear.app/principle-tax/issue/PRI-96) proposes sharing
resource definitions while keeping a separate state and deployment identity
for each environment and responsibility. **This is a migration plan.** The
six staging roots below own their configuration. The
[offline destination check](#check-destinations-offline) covers the five
original roots. No current root calls it. Production has no configured
destination or deployment path.

## How the staging roots connect

Thicker indigo borders mark starting points. Arrows show dependencies
between configured resources. The [database root](staging-database/) owns
the Prisma instance used by the customer service and migration job. The
[customer app root](staging-app/) can propose deletion of the former
instance while it remains in state. Follow the [separate retirement
approvals](staging-app/private-db-bootstrap.md#retire-the-previous-cluster).
The protected route excludes the marker.
The [modules directory](modules/) contains the standalone destination check.
None of these roots imports it.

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
    Config["staging-edge-ip/main.tf"] --> Address["Customer IPv4"]
    Address --> Edge["Customer HTTPS and IAP"]
    Edge --> App["Customer service"]
    Admin["Gated operator service"] --> Prisma["Private Prisma database"]
    App --> Prisma
    Migration["Migration job"] --> Prisma
    Network --> Prisma
    Network["Private network"] --> App
    Network --> Admin
    Network --> Migration

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Config,Network entry
```

### Customer address files

The [address root](staging-edge-ip/) has no input variables. Its
[main.tf](staging-edge-ip/main.tf) reserves a single IPv4 address and exposes
`staging_a_record`. The [provider lock](staging-edge-ip/.terraform.lock.hcl)
pins the Google provider. The [DNS handoff](staging-edge-ip/README.md)
explains the external A record. Keep file documentation here because changes
inside that directory can trigger the address workflow on main.
The DNS handoff refers to a former marker check. The current
[PR workflow](../.github/workflows/pr-checks.yml) validates the address
and HTTPS roots separately. The marker check retired with its root.

## State and resource map

Keep the existing staging GCS locations and default workspace. In project
`principle-staging-202611`, **edge** means bucket
`principle-staging-202611-tofu-state` and **app** means
`principle-staging-202611-app-tofu-state`. Each row names a separate state.
The proposed directories are relative to `infra/environments/staging/`.

| Current owner | Bucket and prefix | Proposed directory | Responsibility |
| --- | --- | --- | --- |
| [Network](staging-app-network/) | app · `network/bootstrap` | `network/` | API enablement, VPC, subnet, private service range and peering |
| [Customer app](staging-app/) | app · `cloud-run/app` | `application/` | Registry, service, migration and smoke jobs, scoped identities and grants. Retires the original instance if still tracked |
| [Prisma database](staging-database/) | app · `cloud-sql/prisma` | Outside the five-root move | Serving PostgreSQL instance and database. Migrations own the schema |
| [Customer address](staging-edge-ip/) | edge · `staging-edge-ip` | `address/` | Only `google_compute_global_address.staging`, at its existing root address |
| [Customer HTTPS](staging-edge/) | edge · `staging-edge` | `edge/` | Forwarding, proxy, certificate, TLS policy, URL map, backend, IAP reviewer binding and verified app attachment |
| [Operator](staging-admin/) | app · `cloud-run/operator` | `operator/` | Separate address, HTTPS and IAP, registry, secret container, identities and gated service, grants and federation |

The [edge root](staging-edge/) declares
`google_compute_region_network_endpoint_group.app` and
`google_cloud_run_v2_service_iam_member.app_iap_invoker` in the edge state.
The app attachment is already managed. Stop if a plan proposes creating it.

[PRI-77](../docs/decisions/pri-77-staging-edge-closeout.md#retirement-record)
retired the marker endpoint, its IAP invocation grant and the service.
The edge bucket retains the empty `cloud-run/bootstrap` state and its history.
Keep that prefix out of new configurations and migrations.

Keep the customer IP in separate state. A frontend replacement must leave its
reservation and external DNS A record intact. The edge reads the address by
name. Retain `prevent_destroy`, the literal resource configuration, output
and [address plan guard](../scripts/ci/verify-staging-address-plan.py).
Removing the resource block also removes its lifecycle protection. Review
the reservation ID, IP, forwarding rule and DNS before and after any move.
Keep the operator IP under its own existing owner and verify it separately.
Its reservation currently lacks the customer's lifecycle guard. Reject any
operator address change in the plan and review added protection separately.

## Reusable modules and independent roots

Use one child under `infra/modules/` for each of `network`, `application`,
`edge` and `operator`. Each root supplies its provider, pinned versions,
environment-specific names and explicit dependency IDs. Pass the network
and database identifiers to their consumers and the app service name to
the edge. Retain scoped readback checks. Avoid granting access to another
root's full state. Keep migration tools, customer and operator images distinct
and coordinate production packaging with [PRI-89](https://linear.app/principle-tax/issue/PRI-89).

When separately authorized, mirror those four roots and the address root
under `infra/environments/production/`. Require a separate project, state
buckets, keys, access policies, network, data, backups, audit sinks, secrets,
registries, hostnames and identities. Keep customer and operator services,
IAP audiences, release accounts and database roles distinct within each
environment. Never copy staging data, reviewers or seed jobs to production.

**Before authentication or backend initialization**, a future release must
bind the reviewed root path to its fixed project, backend bucket and prefix.
Compare the actual provider and backend declarations with the approved
destination. Reject overrides and non-default workspaces. Start with a clean
OpenTofu data directory. Restrict federation by numeric repository ID, workflow,
ref, event and protected environment. Deny staging principals production
impersonation, state access and resource permissions. Verify effective access
separately. Require independent production approval for the exact revision
before issuing credentials. No environment selector on a staging job.

## Deployment triggers

- [PR checks](../.github/workflows/pr-checks.yml) validate existing roots
  offline. Include the destination tests and all consuming roots in CI before
  adopting modules. Shared changes must exercise every consumer.
- On main, [address detection](../.github/workflows/staging.yml) watches the
  address root and guard. [Reservation](../.github/workflows/staging-infra.yml)
  allows only the single IPv4 create or no-op. A move requires **no-op**.
  No workflow applies the full edge, network, application or operator root.
- [Customer main releases](../.github/workflows/staging-image-publish.yml)
  build on push. `STAGING_MAIN_RELEASE_ENABLED` gates automatic publication,
  candidate verification and promotion. [Manual operations](../.github/workflows/staging-app.yml)
  never promote traffic. The [operator release](../.github/workflows/staging-admin.yml)
  has its own `STAGING_ADMIN_RELEASE_ENABLED` gate and
  [qualification sequence](staging-admin/README.md#ordered-qualification-gates).
  Even a documentation merge can start enabled releases.
- Retain [staging review rules](../docs/decisions/pri-77-main-staging.md#staging-environment-review--pri-84).
  A future production deployment requires its own explicitly approved workflow.

## Staging comparison and move sequence

[PR #97](https://github.com/stara-labs/principle/pull/97) recorded an earlier
read-only comparison across six states. The edge plan had two imports and
eleven no-op managed actions. The app comparison preserved the service and
smoke job but proposed a migration image change for the supplied tools digest.
Keep that [cutover](staging-app/README.md#independent-migration-image-pri-84)
separate. **Stop a move if any such change remains.** This plan changes no
existing staging configuration. At baseline `f8eecf46`, the five retained
roots’ provider projects and GCS destinations matched the offline map. The
earlier comparison cannot qualify a future move or establish current live state.

1. For each move, obtain separate authorization, freeze writers, drain releases
   and check all workspaces for duplicate owners. Verify versioning and recovery.
   Retain restricted backups of affected states, recording object generation,
   lineage, serial, resource IDs and IAM members. Keep raw state and plans private.
2. Run full, untargeted comparisons against the current configuration and
   proposed root using the same verified inputs. Follow the [route checks](../docs/decisions/pri-77-staging-edge-closeout.md#verify-the-protected-route)
   and [workload readback](staging-app/README.md#reconcile-an-existing-release).
   Compare refreshed state, effective access, DNS, IPs, TLS, IAP, backend,
   exact serving revision, traffic, job images and pinned secret versions.
   Resolve drift separately, including changes hidden by lifecycle rules.
3. Move one directory at a time, keeping backend, providers, lockfile,
   resource addresses and outputs unchanged. Update callers, test discovery,
   path filters and working directories together. Start with network, then
   application, operator, edge and finally address. Require a no-change plan.
   No state copy, workspace switch or backend migration is needed.
4. Extract a child in a separate review per root. Prefix **every retained
   managed address** in that root with `module.<directory>.`, preserving
   names, indices and keys. For example, `google_cloud_run_v2_service.app[0]`
   becomes `module.application.google_cloud_run_v2_service.app[0]`. Keep the
   address root flat. Record each mapping with a root-level `moved` block.
   Review a fresh locked plan against the backups and the complete address
   list. Accept only expected moves with no-op managed actions. Reject
   imports, unknown critical values, output surprises or any remote mutation.
5. After separate approval of that exact plan, verify the new state mapping,
   unchanged remote IDs, a zero-change second plan and repeat the readbacks.
   Test signed-out redirects and signed-in synthetic journeys before resuming
   releases. Before a write, abandon a failed plan and restore the prior code.
   After a write, freeze again and review inverse moves against the new serial.
   Recover a previous state generation only under a reviewed recovery plan
   after reconciling intervening writes. Never restore the old marker route.

## Check destinations offline

From the repository root with OpenTofu 1.13.10, run the [module](modules/environment/main.tf)
against its [native tests](../tests/ops/infrastructure/environment.tftest.hcl).
OpenTofu uses the module directory as the working directory, so pass the
relative test directory explicitly to discover tests under `tests/ops/`.

```sh
tofu fmt -check infra/modules/environment
tofu fmt -check tests/ops/infrastructure
tofu -chdir=infra/modules/environment init -backend=false -input=false
tofu -chdir=infra/modules/environment validate
tofu -chdir=infra/modules/environment test -test-directory=../../../tests/ops/infrastructure
```

These provider-free plans check the five proposed staging destinations and
require a null production destination. They reject mixed inputs, including
staging state in production and customer state for the operator. They do
not inspect a caller's actual backend, verify cloud permissions or run a
production plan. OpenTofu initializes backends before evaluating module
conditions, so the pre-authentication check above remains necessary.
