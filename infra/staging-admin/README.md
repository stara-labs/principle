# Internal staging admin · PRI-84

This root depends on [the dedicated service](../../docs/engineering/operator-service.md)
and staging network, database and private services access. It manages only
`principle-staging-202611`. Keep `admin.principle.tax` entirely separate.
No production credentials, data, audit records, IAM or delivery adapter belong here.
The operator uses only the [web panel](../../docs/engineering/initial-onboarding.md).

## Files and release inputs

| File or directory | Responsibility |
| --- | --- |
| [main.tf](main.tf) | Staging registry, panel runtime and release identities, secret container, scoped grants and the optional panel. |
| [account-authority.tf](account-authority.tf) | Optional operator tenant change alert and unbound password setup role. [Review the tenant binding separately](../../docs/engineering/operator-accounts.md#staging-tenant-authority). |
| [accounts.tf](accounts.tf) | Optional internal operator invitations, separate IAP audience, configuration and runtime identity. |
| [issuer.tf](issuer.tf) | Separate sign-in backend, runtime identity, secret and optional issuer service. |
| [edge.tf](edge.tf) | Dedicated IP, TLS frontend, panel backend and routing across the IAP backends. |
| [monitoring.tf](monitoring.tf) | Optional staging diagnostics, denial counter and failure alerts for the deployed operator services. |
| [upstream.tf](upstream.tf) | Optional Google metric warnings for the admin frontend, browser password method and operator authenticator. |
| [federation.tf](federation.tf) | Separate release identity pool restricted to the staging admin workflow on main. |
| [.terraform.lock.hcl](.terraform.lock.hcl) | Google provider selection and checksums. |
| [operator-accounts.sql](operator-accounts.sql) | Separate disabled account service grants after issuer setup. See [release sequencing](../../docs/engineering/operator-accounts.md). |
| [operator-issuer.sql](operator-issuer.sql) | Separate, approval-only grant of two Prisma functions to the disabled operator identity login. |
| [test-firm-access.sql](test-firm-access.sql) | Optional per-operator delegation to queue synthetic first invitations. |
| [verification-access.sql](verification-access.sql) | Separately approved execution of two verification functions for one approved named login. |
| [bootstrap.sql](bootstrap.sql) | Disabled database logins, function grants and synthetic delivery receipts. |
| [tests/](tests/) | Mock plans for bootstrap, protected release and rejected inputs. |

For [operator accounts](../../docs/engineering/operator-accounts.md#staging-deployment),
prepare the empty backend with `accounts_bootstrap`, then pin `accounts_release`.
The panel and issuer share the `operator_directory` switch. Separate
`accounts_operators` admission defaults to nobody.

A null `release` omits all services. A panel release requires a staging admin
`image` digest and a numeric config `version`. `operators` supplies up to
two named IAP reviewers after [monitoring qualification](#operator-failure-monitoring).
Start with the primary login. Approve the [second named operator](#second-named-operator) separately.
With a panel release, `enable_release_identity`
controls federation and both panel deployment grants together. Leave it
off for manual deployments. Use `staging_a_record` for DNS and
`audience_backend_id` for verifying the panel's IAP audience.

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
    Operator["Named operator"] --> IAP["Admin HTTPS and IAP"]
    IAP -->|Sign-in paths| Issuer["Session issuer"]
    IAP -->|Operator account paths| Accounts["Optional account service"]
    Accounts --> Signals
    IAP -->|Other paths| Panel["Operator panel"]
    IdentityConfig["Issuer config"] --> Issuer
    Config["Panel config"] --> Panel
    Panel --> Principal["Principal functions"]
    Panel --> Observer["Observer functions"]
    Panel --> Signals["Fixed failure logs"]
    Issuer --> Signals
    Signals --> Alerts["Staging diagnostics and alerts"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Operator,IdentityConfig,Config entry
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
    Test["test-firm-access.sql"] -->|Grant execution only| Primary
    Primary --> Simulate["prepare_test_firm"]
    Access["verification-access.sql"] -->|Grant execution only| Primary["Approved operator"]
    Primary --> Pending["pending_verifications"]
    Primary --> Record["confirm_recipient"]
    Directory["operator-accounts.sql"] --> AccountRole["Disabled account service"]
    Identity["operator-issuer.sql"] -->|Grant execution only| Role["Disabled issuer"]
    Role -->|After separate enablement| Change["change_operator_session"]
    Change -->|Commit together| Session["Session and audit event"]
    Match --> Receive
    Verify --> Receive
    Receive -->|Record once| Receipt["operator_test.receipts"]

    classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px
    classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500
    class Handoff,Invite,Org,Approval,DDL,Test,Access,Directory,Identity entry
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

The [identity service](../../apps/operator/identity/README.md) requires a separate
deployment decision. After the [session migration](../../deploy/database/prisma/migrations/20261223040000_operator_identity/migration.sql)
and disabled panel bootstrap, review the exact database and owner OIDs before
running `operator-issuer.sql` as that owner. It adds no password, actor or
table grant. See the [release gates](../../docs/engineering/operator-service.md#operator-sign-in).

## Protected sign-in release

1. Keep `issuer_bootstrap = false` and `issuer_release = null` for the original
   bootstrap. With separate approval, set only `issuer_bootstrap = true`.
   This creates only the `stage-admin-identity` account, empty
   `staging-admin-identity-config` secret and an IAP backend without a target.
   Check `issuer_audience_backend_id` against the backend's exact decimal ID
   before pinning the [issuer profile](../../docs/engineering/operator-service.md#operator-sign-in).
   Keep bootstrap enabled in later plans.
2. This root grants no account lookup. Before release, verify the exact
   issuer's effective `firebaseauth.users.get` scope, including inherited
   grants. Require a successful synthetic account lookup in the operator
   tenant and an out-of-scope denial with that same identity.
   If isolation cannot be proved, hold release and review an
   operator-only identity project. Never broaden access on a shared project.
3. After database and identity qualification, review both releases with
   `operators = []` and `enable_release_identity = false`. Confirm the plan
   omits both the release account's panel deployment grant and its permission
   to act as the panel runtime. The existing registry writer stays in place.
   Pin `issuer_release.image` to the reviewed
   `staging-admin-images/operator-identity` digest and `issuer_release.version`
   to the numeric version mounted at `/var/run/operator-identity/config.json`.
   Verify that only `/internal/sign-in` and `/internal/sign-in/*` reach the issuer.
   Independently verify both digests, config pins, distinct IAP audiences,
   ingress and effective IAM before admitting the same approved users on
   both backends. OpenTofu pins the issuer image. The panel workflow
   can publish to the shared registry but receives no issuer deployment rights.

## Synthetic firm approvals

Keep both IAP lists empty during setup. [Migration 22](../../deploy/database/prisma/migrations/20261229000000_operator_verification/migration.sql)
adds empty request and audit tables. It creates no operator grants or
approvals. Use compatible pinned database tools for the upgrade and every
subsequent release. Earlier tools will reject the longer migration ledger.

1. Separately approve the upgrade, verify migration 22 and rerun the pinned
   job. Verify the current database, owner and primary login OIDs. With
   specific grant approval run [verification-access.sql](verification-access.sql)
   privately as the standing staging migrator with `expected_database_oid`,
   `expected_owner_oid` and `expected_login_oid` bound to those exact OIDs.
   Review the two function grants and rerun migration status. The updated
   panel requires both grants at startup. This initial step leaves backup access disabled.
2. The onboarding authority approves a restricted list separately. Record
   the reviewer, decision time and request UUID outside the panel. Bind each
   row to a distinct approval UUID, stable partner UUID, assigned operator
   actor UUID, synthetic firm and recipient names, exact case-sensitive
   `@example.test` address, finite future UTC deadline and any prior
   invitation UUID. Check the named login binding first. Never embed the
   list in source, images, command arguments or logs.
3. Only a separately authorized deployment custodian may apply the reviewed
   list through a private parameterized transaction. Check the same target
   and release lock as the grant step. Use read committed and
   `SET LOCAL ROLE principle_access_owner`. Bind the approved values to
   `firm_access.assign_synthetic(approval, partner, request_id, actor, organization, recipient, email, expires_at, replaces)`.
   Use null for a first invitation. Commit only on true for every operation.
   Roll back on any rejection. On an unknown result, reconcile the request
   UUID and protected event before proceeding. Never silently replace an
   approval or move its deadline.
4. Only after monitoring and named access are qualified, follow the
   [panel instructions](../../docs/engineering/initial-onboarding.md#internal-operator-panel--pri-36-and-pri-84).
   Confirm the exact contact check and invitation separately. Verification
   expires at the earlier of the request deadline and the MFA session end.
   A fresh sign-in cannot extend that proof. Verify the synthetic sink
   receipt and the protected actor, request and evidence references.
5. To withdraw a pending or verified assignment, use
   `firm_access.retire_synthetic(approval)` under the same custodian controls.
   For a correction or expired proof, retire and assign fresh identifiers
   together. If an offer exists, keep the partner and firm name and bind the
   exact unconsumed invitation UUID. Recheck the recipient in the panel.
   Issuing the replacement cancels the old invitation. Stop after activation
   and follow the authorized recovery process.

The [disposable exercise](../../tests/ops/operator-identity.sh) tests the
grant, list transaction and browser path on PostgreSQL 17. Before admission,
qualify intake with separately approved synthetic data, review audit access,
retention and holds, then retire the test entries. The first sign-in can
begin with an empty queue. No panel user receives database access.

### Optional panel-created test requests

This is a separate staging delegation for fictional firms. The reviewed list
and custodian steps above still govern imported approvals and replacements.
The panel receives neither assignment nor retirement privileges for that path.

1. Obtain approval for the synthetic-only delegation before enabling it.
   Apply [migration 23](../../deploy/database/prisma/migrations/20261230000000_panel_test_firm/migration.sql)
   through the separately approved database release. Verify the ledger and
   rerun with compatible tools. This creates a function with no operator grant.
2. With a separately approved grant, use [test-firm-access.sql](test-firm-access.sql)
   privately as the migrator with the same three independently verified OIDs
   as [verification access](#synthetic-firm-approvals). Check only independently approved
   operators can execute among application logins, and rerun migration status. No service
   credentials or general assignment access are needed by the operator.
3. Verify [the staging panel](../../docs/engineering/initial-onboarding.md#internal-operator-panel--pri-36-and-pri-84)
   after the approved release. Check the two distinct IDs, synthetic receipts
   and protected assignment references. Feature assignments require separate
   authorization. Never count this simulation as real contact verification.
4. To withdraw the capability, separately approve revoking only execution of
   `firm_access.prepare_test_firm(bytea,text)` from the selected login via the
   same target and owner checks. Verify the action disappears on refresh.
   Withdrawal stops new requests. Retire existing requests separately through
   the custodian if needed. Keep the compatible database tools in place.

## Second named operator

The backup slot is an independent operator, with no shared login or automatic
copy of the first operator’s access. Use synthetic staging only. Keep personal
identifiers, subject bindings, grants and approval evidence in the restricted
release record. No new privileges or accounts are activated by the migration.

1. Keep automatic customer releases paused. Before changing the tools pin,
   record successful status with the migration 24 image and ledger. Verify
   the primary grants and confirm the backup lacks pending verification,
   confirmation and creation grants. Stop on drift. The new routine preserves
   existing grants. Follow the [migration image procedure](../staging-app/README.md#independent-migration-image-pri-84)
   for the new tools fingerprint. With approval install [migration 25](../../deploy/database/prisma/migrations/20261231010000_second_staging_operator/migration.sql)
   and rerun. Verify the same grants and absences. Keep compatible tools pinned.
2. Verify the individual work address, Google subject, new operator tenant
   UID, distinct actor UUID and disabled backup login. With separate approval
   bind the actor to the backup login and its OID. Keep existing bindings.
   For **each** authorized script supply the approved database and owner OIDs,
   `expected_login=principle_staging_operator_backup` and that role’s
   `expected_login_oid`. Omitting the name selects the primary only.
   Apply [verification access](verification-access.sql) first, then separately
   approve [firm creation](test-firm-access.sql). Verify the exact function
   grants and run the permission checks again. No table or custodian access.
3. Review the proposed firm IDs only. Withhold feature grants and assignments
   throughout enrollment and the first fresh sign-in check. Creation grants
   no feature assignments or release rights.
4. Pause automatic panel releases and drain before changing its configuration.
   Preserve the primary and observer credentials. Use an independent database
   credential for the backup. Verify both named bindings on a private candidate
   before promotion. Release the compatible issuer separately. Follow
   [first authenticator](../../docs/engineering/operator-service.md#first-authenticator)
   with a single 15-minute deadline on the new operator. Keep the existing
   operator’s access unchanged. Obtain approval for the temporary admission
   and notification. Verify fresh password and TOTP sign-in without firm
   assignments. At expiry disable the new account, remove temporary access
   and verify closure even if the check failed. Remove the setup deadline
   and qualify both services. Stop if fresh sign-in was not verified.
5. After closure follow [Firm features](#verify-the-intended-panel-capabilities).
   Separately approve and grant `panel_features` and `panel_set_feature` and
   assign each approved firm ID to the second actor. Verify the exact set.
   Approve ongoing admission separately. Check unassigned firms stay hidden.
   Verify distinct signed sessions, separate queues,
   synthetic delivery, feature changes and actor-specific audit receipts.
   Resume panel releases only after both profiles and pins are reconciled.

To withdraw the second operator, remove the identity from `accounts_operators`
before or together with `operators`. Verify effective IAP denial on the panel,
issuer and any account backend. Disable the identity and revoke its sessions. Restore verified primary-only profiles
before retiring the backup database login, assignments and optional grants.
Verify the primary still works and the removed actor cannot enter. Retain
audit evidence and the forward schema.

## Operator failure monitoring

[monitoring.tf](monitoring.tf) leaves routing, metrics and alerts off by
default. The deployed services emit fixed signals on stderr independently of the
database transaction. The panel uses `operator.` and the issuer uses
`operator.identity.`. The optional account service uses `operator.accounts.`. Filters match the exact project, region, service,
container log and complete message. No request logs, exception text, account
details or extracted labels are inputs. Protected audit receipts remain
necessary for attributable decisions.

A stale verification or feature change counts as one denial. An issue
without a receipt can mean stale authority or a rolled-back protected write.
The panel signals one control failure in either case. Reconcile protected
evidence before acting. An expired tab stops polling after a failed read
so one timeout cannot create a denial burst.

| Signal suffix | Proposed staging response |
| --- | --- |
| `access.denied` (panel and issuer), `denied` (accounts) | Count each server denial. One denial sends no notification. Warn at five across deployed services in five minutes. |
| `control.failed`, `database.unavailable`, `listener.unavailable` (panel and issuer only), `startup.unavailable` | Open a critical incident on the first matching log. Limit repeat notifications to one every five minutes. |

### Qualify before admitting operators

1. Obtain separate approval for the thresholds, incident owner, escalation
   path and one existing, enabled and verified staging notification channel.
   Confirm Logging and Monitoring availability, cost and restricted access
   to channels, incidents and logs including inherited grants, other sinks
   and `_Default`. This root leaves their permissions and retention unchanged.
2. Keep releases pinned and both admission lists empty. Set only
   `operator_notification_channel` to the approved resource name
   `projects/principle-staging-202611/notificationChannels/<numeric-id>`.
   Never supply a recipient or webhook. Review the plan for one dedicated
   90-day diagnostic bucket, one same-project sink, one counter and two
   policies. Stop on any access change. A valid name alone proves neither
   ownership nor delivery.
3. For live qualification, obtain separate approval for a temporary named
   IAP test reviewer without a panel binding, firm assignment or database
   access. Validate effective IAM on every deployed backend first. Use the protected
   sign-in page for controlled denials. Keep normal operators excluded.
   For a control failure, use a separately approved isolated revision with
   no customer traffic or credentials to exercise a failed startup. Match
   the service and container log filters. Never disrupt a serving revision.
   Remove the temporary admission immediately and verify effective denial
   before considering ordinary access.
4. Check actual container entries from those exercises. Confirm one
   isolated denial records without paging, a burst produces one warning
   across revisions and a failed control reaches the on-call owner even
   without a database receipt. Verify incident delivery, acknowledgement,
   escalation and recovery. Keep only timestamps, revisions, counts and
   restricted evidence references. Never forge service logs as proof.
5. Separately qualify [Google-side warnings](#google-side-warnings-before-operator-admission). IAP can refuse access before
   application code runs. A password or authenticator rejection directly at
   Identity Platform can bypass the issuer entirely. Verify approved,
   tenant-scoped provider and edge signals with controlled denials, safe
   fields and actual notification delivery. Avoid collecting authentication
   payloads. Hold admission if coverage, confidentiality or routing is unknown.

For a control failure or missing monitoring, pause delivery, remove named
access from every backend by clearing `accounts_operators` and `operators` together.
Verify inherited access is denied and follow the [isolation procedure](../../docs/engineering/operator-service.md#operator-sign-in).
Retain the channel and protected bucket while investigating. Clearing the
input would plan removal of retained evidence. Requalify before reopening.

### Google-side warnings before operator admission

[upstream.tf](upstream.tf) reads existing Google metrics. The proposed threshold
is **five reported responses in five minutes per row**. Each warning sums
all matching series into one count and uses the existing approved channel.
Counts can arrive late. Never add these counts to the application counter or
use them to identify an actor.

| Warning | What the counter sees | What to verify |
| --- | --- | --- |
| [Admin frontend](https://docs.cloud.google.com/monitoring/api/metrics_gcp_i_o#loadbalancing) | HTTP 401 or 403 on any deployed admin target with `NO_BACKEND_SELECTED`. | Confirm the protected frontend, URL map and proxy. Check the panel, issuer and account target when routed. This is consistent with IAP refusing a request, but other edge controls can respond too. |
| [Password](https://cloud.google.com/blog/topics/developers-practitioners/api-keys-are-open-secrets) | Identity Toolkit `SignInWithPassword` 4xx for the dedicated browser key UID. | Check the actual method and credential label. [Service Runtime](https://docs.cloud.google.com/monitoring/api/resources#consumed_api) has no tenant dimension. A key identifies the client and cannot prove tenant isolation. |
| [Authenticator enrollment](https://docs.cloud.google.com/monitoring/api/metrics_gcp_i_o#identitytoolkit) | Operator tenant TOTP enrollment attempts returning 4xx. | Check first setup separately. A 4xx can include a stale challenge. |
| Authenticator sign-in | Operator tenant TOTP sign-in attempts returning 4xx. | Confirm the tenant label and distinguish sign-in from enrollment. A count cannot diagnose an incorrect code. |

### Verify a frontend warning

Google [samples load balancer traffic](https://docs.cloud.google.com/load-balancing/docs/https/https-logging-monitoring#monitoring).
Five browser denials can yield a different metric count. The frontend warning
combines all admin targets. An open incident for that series prevents a second
one. After data stops, [Monitoring](https://docs.cloud.google.com/monitoring/alerts/concepts-indepth)
waits at least 15 minutes before starting the configured 30-minute timeout.
Automatic closure alone cannot establish recovery.

- Before an approved exercise, check for an open incident and record a quiet
  baseline. Investigate any active failure. Never suppress a policy to reset a test.
- Compare the exact filter and per-target points against the UTC exercise
  window. A redirect, a prior incident or a warning from a different target
  cannot prove coverage. If samples are absent, record the result as inconclusive.
- Match the incident ID to the delivered email and verify recovery separately.
  Keep the threshold fixed and request logging off.

### Apply and qualify the Google warnings

1. With access closed, verify the panel and issuer pins, current traffic,
   notification destination and effective access to the metrics. When gcloud
   last changed the panel template, supply the observed Cloud Run v2
   `template.revision` and `clientVersion` under `release.observed_template`
   as `revision` and `gcloud_version`. Check `client` is `gcloud`. A no-traffic
   template may differ from the serving revision. Read both again after
   releases or drills. Omit the object for provider-managed templates.
   Stop if the baseline plan changes either service.
2. Set `operator_google_monitoring` only after verifying the short operator
   `tenant_id` and `browser_key_uid` (the key resource's UUID). Verify the
   key remains restricted to Identity Toolkit and this admin origin alone.
   Keep key values and credentials out of all inputs. Leave request logging off.
   Recheck the identifiers after rotation or tenant changes.
3. Review a separate saved plan with both admission lists empty. For initial
   setup, expect exactly four new warning policies. For the timeout update
   on existing policies, expect only an in-place change to the frontend
   warning's missing-data timeout. Obtain approval for thresholds, cost,
   escalation and application. Reject changes to services, routing, access
   or log collection.
   After application, verify each enabled policy and channel. Preserve the
   inputs on later plans. To withdraw only these warnings, keep access closed
   and separately review setting `operator_google_monitoring` to null.
4. In separately approved windows, compare isolated and repeated controlled
   rejections against known successes and unrelated traffic. Read each exact
   planned filter through [time series](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.timeSeries/list).
   Allow for ingestion delay. Match the change in counts, single warning,
   notification, acknowledgement and recovery to each exercise. Keep
   sanitized evidence only. Empty series or a successful plan prove no delivery.
   Verify application denials separately with a temporarily admitted reviewer.
5. Keep ordinary admission closed until the [upstream gate](#qualify-before-admitting-operators)
   is satisfied. The password warning is supplementary. If the operator
   tenant cannot be independently distinguished, escalate for an approved
   tenant-specific source or isolated identity boundary. Do not turn on
   [activity logging](https://docs.cloud.google.com/identity-platform/docs/activity-logging)
   to fill that gap without a separate privacy review of payloads, sinks and retention.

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
2. Keep releases paused through the [Prisma cutover](../staging-app/README.md#independent-migration-image-pri-84).
   Verify the [replacement](../staging-database/) `principle-staging-prisma`
   matches both the connector grant and the [service profile](../../docs/engineering/operator-service.md).
   The VPC and subnet keep their original names. Reject an old instance in
   the pinned configuration even when the database name matches. Require [recovery evidence](../staging-app/private-db-bootstrap.md#approve-the-development-rebuild)
   and [staff login administration](../staging-app/private-db-bootstrap.md#staff-login-administration).
   On a fresh database follow the [initial installation](../staging-app/private-db-bootstrap.md#prepare-the-onboarding-upgrade)
   and retire temporary grants on every exit. Require [standing migrator access](../staging-app/private-db-bootstrap.md#configure-migration-access-once)
   before operator setup or upgrades. Verify the two SET-only memberships,
   absence of database CREATE and a successful dedicated job rerun as the
   migrator. Recheck the exact instance in the admin connector condition.
   Stop on any mismatch.
   On a new database, separately approve [bootstrap.sql](bootstrap.sql).
   Never repeat this bootstrap on an existing panel installation.
   It validates the same owner and database, uses temporary role switching and
   database CREATE only inside its transaction and leaves all operator logins
   disabled. Verify migration 21 with compatible tools. While all three
   panel roles still have NOLOGIN, separately approve
   [operator-issuer.sql](operator-issuer.sql) and verify the disabled
   issuer role. Recheck the pinned job and schema afterward. Require
   isolated database permissions, no inherited privileges and private
   connectivity. Register approved actor UUIDs against
   the exact backend role OID, login and verified email. Only the approved
   identity service can register a revocable MFA session. Qualify the
   [synthetic approval workflow](#synthetic-firm-approvals) and the issuer
   before admission. Applying this root adds no firms or recipients.
3. Provision distinct credentials for the issuer, observer and each authorized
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
4. Follow the [protected sign-in release](#protected-sign-in-release) with
   independently pinned panel and issuer images. Verify direct URLs disabled,
   only IAP invoker, restricted environment and instance access, fail-closed
   identity, negative role checks, and effective inherited policies.
   Qualify [failure monitoring](#operator-failure-monitoring) first. Admit
   only approved individual Stara users matching the server bindings. Qualify
   real IAP plus MFA, denied requests and synthetic delivery behind the edge.
5. Review the automatic panel delivery plan separately. Keep the switch off
   while configuring access. The release identity can publish to the registry,
   attach the panel runtime and replace its code, so protect it as a privileged
   deployment identity. The panel-only custom role permits service read/update
   and revision read. Never substitute Run Developer, which also grants direct
   invocation and deletion. Verify inherited access before and after applying.
   Only IAP may invoke. Reject release access to change IAM, read secret values,
   deploy the issuer or client, or attach their runtimes.

   Protect GitHub environment `staging-admin-auto` with one custom branch
   policy for `main` and no bypass. Match the repository's immutable OIDC
   subject prefix from `gh api repos/stara-labs/principle/actions/oidc/customization/sub`
   against [federation.tf](federation.tf). Keep the pool exclusive to this
   provider. Set the environment variable `STAGING_ADMIN_CONFIG_VERSION`
   to the approved numeric `release.version`. Apply the reviewed
   `enable_release_identity` plan only after approval. Set the repository
   variable `STAGING_ADMIN_RELEASE_ENABLED=true` last.

   [Automatic panel delivery](../../.github/workflows/staging-admin.yml) runs on a
   new main push. It checks the packaged web tree in Chromium, transfers the
   checked image by artifact ID and hash to an isolated OIDC job, pushes a
   unique immutable tag, and verifies the no-traffic revision, digest, service
   account and startup readiness before shifting traffic. The revision must
   mount `staging-admin-config` at `/var/run/operator/config.json` using the
   exact approved numeric version. Missing or inconsistent metadata stops
   promotion. The workflow never reads the secret payload.
   A temporary `verify-r<run>-<attempt>` tag starts the zero-percent candidate
   with direct URLs still disabled. Check active and healthy startup, the prior
   allocation and the tag before promoting and removing the tag together.
   On failure check actual traffic and tags before retrying. Cleanup attempts
   to remove only this run's tag while the prior revision still serves 100%.
   If readback is uncertain, stop and reconcile manually. Pause future releases
   by setting the repository switch to `false` and drain in-flight runs.
   A pause does not undo IAM or restore traffic. Keep sign-in on its separate
   reviewed OpenTofu pin.
   Repeat the protected browser walkthrough for release qualification.

## Verify the intended panel capabilities

A ready revision and `/health/ready` confirm startup. They cannot prove that a
named operator can use a protected page. Check the approved ledger and
effective function privileges before the synthetic walkthrough in gate 4.

- **First administrator invitations** at `/internal/onboarding` require the
  verified [Prisma baseline](../../docs/decisions/pri-98-prisma.md) and
  separate [operator bootstrap](bootstrap.sql). Verify scoped grants,
  actor bindings, no inherited roles or direct table access, and protected
  issue and reissue using fresh verified approvals. The external MFA issuer
  and trusted approval intake in gate 2 remain prerequisites.
- **Firm features** at `/internal/features` require [separate approval](../../docs/engineering/operator-service.md#firm-features).
  The schema installs feature routines. The operator bootstrap assigns no
  feature grants. Verify only approved named principals can execute
  `panel_features` and `panel_set_feature`, and check each `feature_operators`
  assignment. The customer home reader needs `organization_features`. Match
  each approved `feature_releases` entry to the managed customer routes.
  Confirm a change affects only the assigned synthetic firm and that withdrawal
  takes effect on the next protected request.

Keep unqualified capabilities off. An invitation walkthrough cannot qualify
feature management or recipient access.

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

1. **Database owner** — record the [approved rebuild](../staging-app/private-db-bootstrap.md#approve-the-development-rebuild),
   confirmation of disposable synthetic data and no holds, recovery evidence,
   release pause and exact target. Verify the migration history, catalog,
   effective privileges and sample on fresh connections. Keep the original
   source until sign-off. The [packaged checks](../../tests/ops/migration-runner.test.sh)
   use disposable PostgreSQL. They cannot establish Cloud SQL recovery,
   credential validity or effective IAM.
2. **Security and Platform** — match the saved plan, job and full repository
   pin `STAGING_PRISMA_DIGEST` to the release receipt. Verify the specific
   instance, role and database OIDs independently, including after any restore.
   Check that installation rights were retired and the migrator retains
   only the approved memberships before approving operator bootstrap, the
   synthetic sink or issuer setup. Verify a separate
   backend login per named operator with no role memberships or direct
   business, session or evidence table access. Record negative viewer,
   customer, expired-session and wrong-actor checks.
3. **Identity owner** — separately identify the upstream issuer responsible
   for MFA, logout, revocation, session freshness and cookie transport under
   the [operator contract](../../docs/engineering/operator-service.md).
   Record the operator responsible for verifying recipients and the
   separate custodian responsible for assignment and retirement. The
   panel may only confirm an assigned recipient. Absent an approved
   issuer or proof intake, stop before granting access. IAP assertion alone is insufficient.
4. **Release owner** — verify public address and active certificate, then
   follow gates 3–5 individually. Rehearse cold startup and rollback with a
   compatible image, valid pin and freshly established database connection.
   Keep the service inaccessible if any receipt is missing.
