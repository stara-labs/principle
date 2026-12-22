# Staging database baseline jobs

Use these private Cloud Run jobs to check the synthetic 002 database before
backup and compare the isolated restore. Neither check needs a VM or a
connection from a laptop. Follow the [private baseline runbook](../staging-app/private-db-bootstrap.md#run-the-private-baseline-job)
for approved inputs, execution and evidence, and the [recovery checklist](../../docs/engineering/preproduction.md#back-up-and-restore)
for separate approvals.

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
    SourceIDs["Read source catalog IDs"] --> SourceReview["Independent source review"]
    SourceReview --> Capture["Approve capture separately"]
    Capture --> Receipt["Source snapshot evidence"]
    RestoreIDs["Read isolated restore IDs"] --> RestoreReview["Independent restore review"]
    RestoreReview --> Compare["Approve comparison separately"]
    Compare --> Result["Comparison evidence"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class SourceIDs,RestoreIDs entry
```

[main.tf](main.tf) manages only job definitions in `us-central1`.
The staging app state bucket has a separate `cloud-run/baseline` prefix.
Restrict state and plan access independently. The root neither provisions
prerequisites nor runs the jobs. It has no outputs.
[.terraform.lock.hcl](.terraform.lock.hcl) pins the provider and checksums.

## Plan only the approved jobs

`jobs` defaults to an empty map. Select modes individually.

| Key | Approved instance | Logins | Purpose |
| --- | --- | --- | --- |
| `source-ids` | Staging source | Owner only | Read database and role IDs before capture. |
| `capture` | Staging source | Owner, migrator, runtime | Record the baseline before backup. |
| `restore-ids` | Isolated copy | Owner only | Read restored database and role IDs. |
| `compare` | Isolated copy | Owner, migrator, runtime | Compare against verified source evidence. |

An independent human must verify the target and catalog evidence before
separately approving capture or comparison. The jobs never trigger the next
step or retry automatically. Reconcile uncertain outcomes before any rerun.

Keep every existing entry when adding another. All use the same reviewed
`staging-app-images/staging-baseline` image pinned by SHA-256 digest in `image`.
Set `approval_version` and `logins_version` to positive numeric version strings
for each mode. Never supply secret payloads in variables, state or CI output.

Each `principle-staging-baseline-<mode>` job runs the [image entry point](../../scripts/database/staging/job.ts)
with one task, one CPU, 1 GiB, a ten-minute timeout and no retries.
Cloud Run supplies the job name. Keep command, arguments and environment
overrides disabled. Direct VPC egress routes private ranges through the
[existing staging subnet](../staging-app-network/).

## Verify external prerequisites

Before approving a plan, confirm each `stage-baseline-<mode>` service account
in `principle-staging-202611` has only its own access. Check inherited grants.

- Restrict Cloud SQL get and connect to the one approved instance.
  Neither restore job may reach the source. Require the custodian to
  rotate inherited credentials on the isolated copy before either job runs.
- Grant secret access only to that mode's `staging-baseline-<mode>-approval`
  and `staging-baseline-<mode>-logins` secrets. Each ID job needs a dedicated
  single-login file with only its target owner's password. Verify the pins
  and retire stale versions. The job mounts files at `/var/run/check/approval.json`
  and `/var/run/logins/passwords`.
- Allow only object creation under `gs://principle-staging-202611-baseline-evidence/<mode>/`.
  Keep evidence readback with an independent verifier. No job needs
  object read, list, overwrite or delete access.
- Restrict deployment and service-account attachment to the approved
  provisioner. Limit execution to the approved job without override or
  update rights. Verify the deployed identity, image, mount versions
  and private routing before authorizing an execution.

## Retire a job

Stop execution access and reconcile outstanding runs and evidence first.
Deletion protection defaults to on. Obtain approval for a plan that sets
`allow_deletion = true` only on the retiring entry, leaving all pins unchanged.
After applying and verifying that change, review and approve a second plan
removing only that entry. Separately verify cleanup of temporary grants,
identities and inputs with their owners. Preserve restricted evidence under
the agreed retention policy.

## Offline checks

Run the [mock plans](tests/) from this directory. Provider installation may
require registry access. Validation and tests need no credentials or backend.

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```
