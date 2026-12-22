# Internal staging admin · PRI-84

This root depends on [the dedicated service](../../docs/engineering/operator-service.md)
and staging network, database and private services access. It manages only
`principle-staging-202611`. Keep `admin.principle.tax` entirely separate.
No production credentials, data, audit records, IAM or delivery adapter belong here.
The operator uses only the [web panel](../../docs/engineering/initial-onboarding.md).

## Files and release inputs

| File or directory | Responsibility |
| --- | --- |
| [main.tf](main.tf) | Staging registry, runtime and release identities, secret container, scoped grants and the optional service. |
| [edge.tf](edge.tf) | Separate IP, TLS frontend, IAP backend, named access and the service attachment. |
| [federation.tf](federation.tf) | Separate release identity pool restricted to the staging admin workflow on main. |
| [.terraform.lock.hcl](.terraform.lock.hcl) | Google provider selection and checksums. |
| [bootstrap.sql](bootstrap.sql) | Disabled database logins, function grants and synthetic delivery receipts. |
| [tests/](tests/) | Mock plans for bootstrap, protected release and rejected inputs. |

A null `release` omits the service. A release requires a staging admin
`image` digest and a numeric config `version`. `operators` supplies up to
two named IAP reviewers. `enable_release_identity` permits federation only
with a release. The outputs are `staging_a_record` for DNS and
`audience_backend_id` for verifying the IAP audience.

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
    Operator["Named operator"] --> IAP["Admin HTTPS and IAP"]
    IAP --> Panel["Operator service"]
    Config["Pinned config"] --> Panel
    Panel --> Principal["Principal functions"]
    Panel --> Observer["Observer functions"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Operator,Config entry
```

IAP admission alone grants no panel action. The service also checks the
operator identity and session. See the
[database access checks](../../apps/operator/server/database/README.md).

## Synthetic receipt schema

The SQL grants the two named backend roles access to `operator_binding`,
`operator_queue` and `panel_issue`. Only the observer role among these three
can call `observe_initial` and `operator_test.receive`. This bootstrap grants
no firm feature management rights.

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
    Handoff["initial_handoffs"] --> Match["Match pending invitation"]
    Invite["invitations"] --> Match
    Org["organizations"] --> Verify["Check firm and approval"]
    Approval["approvals"] --> Verify
    DDL["bootstrap.sql"] -->|Define| Receive["operator_test.receive"]
    Match --> Receive
    Verify --> Receive
    Receive -->|Record once| Receipt["operator_test.receipts"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Handoff,Invite,Org,Approval,DDL entry
```

The receiver checks the [first administrator records](../../docs/engineering/database.md#first-administrator)
for the original unknown attempt, active firm, current approval and matching,
unexpired invitation. Only a synthetic `example.test` address can pass.
The receiver records a timestamp once per attempt. No email is sent.
The function joins the source records at execution time. The
[receipt table](../../docs/engineering/database.md#baseline-and-test-sink)
has no foreign key.

```mermaid
---
config:
  themeCSS: |
    .node, .node *, .actor { filter: none !important; }
    .node path[stroke="none"] { fill: #9a9aa414; }
    .node path[fill="none"] { stroke: #80808f; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 400
  er:
    minEntityWidth: 200
---
erDiagram
    receipts {
        uuid attempt PK
        timestamptz received_at
    }
```

## Check without a cloud account

From this directory, using OpenTofu 1.13.10 and the committed provider lock:

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```

From the repository root, run `bash tests/ops/staging-admin-release.test.sh`
with Git and jq on PATH. Use Bash 5 on Ubuntu to match CI and Bash 3.2 for
the macOS regression check. Put the same Bash first on PATH for child scripts.
The test replaces GitHub, Docker and Google Cloud commands with local stubs. Keep
explicit exits for failed conditions because Bash 3.2 can continue after a
failed `[[ ... ]]` under `set -e`.

PR checks run these mock plans, [release stubs](../../tests/ops/staging-admin-release.test.sh)
and [sink checks](../../tests/ops/operator-sink.sql) in disposable PostgreSQL.
They cannot establish effective cloud permissions, DNS, real identity or delivery.

## Ordered qualification gates

Require separate owner approval for each live change. No apply in CI.

1. Review the isolated state prefix and access to it. Bootstrap with release
   unset and no operators. Reserve the IPv4 address, IAP backend and certificate,
   registry, empty secret and isolated service accounts. There is no workload,
   federation or runtime access yet. A DNS owner separately verifies and approves
   the A record for `admin.staging.principle.tax`. Verify the managed certificate,
   Google-managed IAP client and service agent. Reject inherited or broad access.
2. Hold the database upgrade until the shared 002 job and rollback path are
   replaced by [compatible tooling](../staging-app/README.md#independent-migration-image-pri-84).
   Use the [private 002 checks](../staging-app/private-db-bootstrap.md#run-the-private-baseline-job)
   for the restore rehearsal. Rehearse [staff login administration](../staging-app/private-db-bootstrap.md#staff-login-administration).
   Follow the [owner procedure](../staging-app/private-db-bootstrap.md#prepare-the-onboarding-upgrade)
   to install the approved onboarding profile through 008 as migrator. Retire
   migration rights even on failure. Separately approve [bootstrap.sql](bootstrap.sql).
   It validates the same owner and database, uses temporary role switching and
   database CREATE only inside its transaction and leaves all operator logins
   disabled. Recheck ordinary migration before resuming releases. Require
   isolated database permissions, no inherited privileges and private
   connectivity. Register approved actor UUIDs against
   the exact backend role OID, login and verified email. Only the approved
   identity service can register a revocable MFA session. The trusted approval
   process must supply verified firm and recipient evidence. Neither exists in
   this infrastructure. Keep access off until both are qualified.
3. Provision distinct backend credentials for the observer and each authorized
   principal outside OpenTofu. Leave unused roles NOLOGIN. Pin the dedicated
   secret version per the service contract using the numeric backend ID output.
   Keep only authorized versions enabled. The runtime can read the dedicated
   secret. Treat both the runtime and anyone able to replace its image as
   privileged. No human operator receives those credentials. Test only with
   synthetic firms. The database sink records an attempt and timestamp after
   checking the exact pending offer. No external mail leaves staging. Unknown
   outcomes require protected review against receipts before resolution. Never
   retry a send automatically. Maintain restricted receipts with the staging
   evidence and its approved retention and purge process.
4. Bootstrap a separately reviewed staging image by digest. Set release.image
   and release.version, initially without users. Verify direct URL disabled,
   only IAP invoker, restricted environment and instance access, fail-closed
   identity, negative role checks, and effective inherited policies. Admit
   only approved individual Stara users matching the server bindings. Qualify
   real IAP plus MFA, denied requests and synthetic delivery behind the edge.
5. After approval, protect GitHub environment `staging-admin-auto` with the
   main-only branch policy and no bypass. Keep the dedicated federation pool
   exclusive to this provider. Set enable_release_identity and separately
   set the protected environment variable `STAGING_ADMIN_CONFIG_VERSION`
   to the approved numeric `release.version`. Enable the repository variable
   `STAGING_ADMIN_RELEASE_ENABLED=true` only after review.
   [Automatic delivery](../../.github/workflows/staging-admin.yml) runs on a
   new main push. It checks the packaged web tree in Chromium, transfers the
   checked image by artifact ID and hash to an isolated OIDC job, pushes a
   unique immutable tag, and verifies the no-traffic revision, digest, service
   account and startup readiness before shifting traffic. The revision must
   mount `staging-admin-config` at `/var/run/operator/config.json` using the
   exact approved numeric version. Missing or inconsistent metadata stops
   promotion. The workflow never reads the secret payload.
   Repeat the protected browser walkthrough for release qualification.

## Verify the intended panel capabilities

A ready revision and `/health/ready` confirm startup. They cannot prove that a
named operator can use a protected page. Check the approved ledger and
effective function privileges before the synthetic walkthrough in gate 4.

- **First administrator invitations** at `/internal/onboarding` use the
  `migrate-onboarding` profile through 008. [Bootstrap](bootstrap.sql) creates
  disabled logins for named backends and the observer, with scoped onboarding
  and synthetic delivery functions. It grants no feature controls. Verify
  the actor binding, no role memberships or direct table access, and a
  protected issue and reissue using fresh verified approvals. The external
  MFA issuer and trusted approval intake in gate 2 remain prerequisites.
- **Firm features** at `/internal/features` require a separately approved
  [011 profile](../../docs/engineering/operator-service.md#firm-features)
  and compatible pinned tools. `migrate-features` initially releases nothing
  and assigns no operator. Verify only approved named principals can execute
  `panel_features` and `panel_set_feature`, and check each `feature_operators`
  assignment. The customer home reader needs `organization_features`. Match
  each approved `feature_releases` entry to the managed customer routes.
  Confirm a change affects only the assigned synthetic firm and that withdrawal
  takes effect on the next protected request.

Keep unqualified capabilities off. An 008 walkthrough cannot qualify 011.

## Credential cutover and rollback rehearsal

Require separate approval for the rehearsal and each actual cutover. Use
staging only. The process reads configuration once at startup. A warm pool
can hide invalid credentials. Keeping a Secret Manager version enabled does
not restore a rotated PostgreSQL password.

1. Pause image-only releases, drain or stop queued and active runs, and
   restrict access. Record the current traffic and approved recovery image,
   compatible schema and credential plan. Stop on uncertainty.
2. Under database and secret owner control, prepare valid credentials and a
   pinned configuration. Update the protected version expectation separately.
   Keep values outside logs, workflow inputs and state. Do not assume
   OpenTofu configuration changes preserve the serving traffic split.
3. Before admitting users, verify the actual candidate revision, immutable
   digest, runtime identity and mounted numeric version. Force a cold start
   and verify fresh database connections for every required principal.
   Exercise the protected panel with named IAP and MFA, a synthetic assignment
   and test receipt. Check denied access and protected audit evidence.
4. Rehearse recovery with a known-good image, still-valid credentials and
   compatible schema. If needed create a new revision of that image with a
   new authorized pin. Never restore suspect credentials. Repeat the cold
   start and protected checks before authorizing traffic. Read back the
   actual traffic after any change or interruption. Use forward schema
   repair. Never downgrade the ledger or repeat provisioning.
5. Record revision, digest, numeric version, traffic and verification receipt
   in the restricted release record. Resume automation only when the approved
   pin matches serving configuration and recovery has been qualified.

Offline tests exercise the metadata guard only. Live rotation, cold starts
and the protected walkthrough require separate qualification.

## Review packet for the first protected candidate

Leave release unset during preparation. Record the owner, approved source,
artifact digest, environment, evidence reference and stop condition for each
decision. Keep raw records in restricted storage.

1. **Database owner** — follow the [tools cutover](../staging-app/README.md#independent-migration-image-pri-84).
   The packaged PostgreSQL test restores a 002 dump into a new database in
   the isolated cluster, verifies the original ledger and sample before
   writing, then repeats the pinned command and upgrades that copy through
   008 with this tools revision. Approval through 007 does not authorize
   the new target. For Cloud SQL, use the [backup and restore checklist](../../docs/engineering/preproduction.md#back-up-and-restore).
   Rehearse on a private isolated restore with outgoing
   delivery disabled. Record the backup point, recovery duration, roles,
   schema, receipt and hold counts, compatibility reads, and teardown.
   Same-cluster testing preserves role OIDs. On a replacement instance
   recheck each login OID independently and invalidate prior sessions.
   Stop for any discrepancy. Keep the original source until sign-off.
2. **Security and Platform** — review a saved job-image-only plan against
   the release receipt. Drain all candidate jobs before changing the digest.
   Recheck 002 before separately approving onboarding, role bootstrap and
   the synthetic sink. Require an individual operator login with no role
   memberships or direct business, session or evidence table access. Record
   negative viewer, customer, expired-session and wrong-actor checks.
3. **Identity owner** — separately identify the upstream issuer responsible
   for MFA, logout, revocation, session freshness and cookie transport under
   the [operator contract](../../docs/engineering/operator-service.md).
   Record who verifies the named recipient and who retires approvals. Do
   not give either writer to the panel. Absent an approved issuer or proof
   intake, stop before granting access. IAP assertion alone is insufficient.
4. **Release owner** — verify public address and active certificate, then
   follow gates 3–5 individually. Rehearse cold startup and rollback with a
   compatible image, valid pin and freshly established database connection.
   Keep the service inaccessible if any receipt is missing.
