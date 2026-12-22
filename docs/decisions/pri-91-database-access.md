# PRI-91 · Database access audit and refactor plan

[Engineering standard](../engineering/standards.md#database-access) · [Linear](https://linear.app/principle-tax/issue/PRI-91)

**Decision.** Keep the application API small and typed. Use Kysely for ordinary
table access, PostgreSQL functions for protected operations and dedicated SQL
for privilege checks. Existing functions already own most of the work. Rebuilding
their internals in an ORM would duplicate authorization and transaction logic.
The first implementation adds Kysely to the API. It changes no migration,
route or permission.

## Integrated inventory

After [#81](https://github.com/stara-labs/principle/pull/81) and the
[#76–79 onboarding changes](https://github.com/stara-labs/principle/tree/651e70584349386486bbd3cadaa36d1b9a917187),
the final extraction moves 11 calls out of three application modules.
PRI-94 adds a firm-restricted list and two denial statements to the staff repository. The
application has **31 direct calls** in six files. Deployment has 31 calls
in two files and tests have 398 in 30 files.

| Owner | Sites | Boundary |
| --- | ---: | --- |
| [Read adapter](../../apps/api/src/db.ts) | 4 | Runs the two compiled Kysely reads on the existing client, one per transaction. |
| [Operator repository](../../apps/operator/server/database/operator.repository.ts) | 7 | Checks each login under its own privileges. Keeps operator, observer and sink responsibilities separate. |
| [Activation repository](../../apps/api/src/database/activation.repository.ts) | 4 | Context, label, activation and return sign-in. |
| [Organization repository](../../apps/api/src/database/organization.repository.ts) | 2 | Audited entry and scoped logout. |
| [Session repository](../../apps/api/src/database/session.repository.ts) | 5 | Poll and Continue each execute once. Guarded reads keep the context check and operation on the same client until commit or rollback. |
| [Staff invitation repository](../../apps/api/src/database/staff-invitations.repository.ts) | 9 | Three pending-offer queries, one protected action, initial and late observations, reconciliation and two denial paths. |

An excluded command calls the existing protected function once with no
matchable target. The denial stays attributable without forwarding an address
or reference. The extraction adds no database round trips. A list or status check makes one
issuer call. Only an unknown status needs the observer lookup. A new send
follows a committed action and records its outcome separately. A late matching
acknowledgement may confirm an unknown result. Replaying a command never
dispatches again. Repeat the inventory commands below with `ref=HEAD` for
the integrated revision.

### PRI-41 member entry

The [optional member path](../engineering/initial-onboarding.md#firm-member-entry--pri-41)
adds four protected function calls to the integrated application inventory.
The activation repository now has six sites including staff context and
acceptance. Organization has three including own profile. Staff invitations
has ten including the committed delivery lookup. Return and entry each
choose one fixed function for the configured host. There are 35 application
sites across the same six files. No feature handler gains SQL or table grants.

### PRI-39 membership lifecycle

The [membership repository](../../apps/api/src/database/memberships.repository.ts)
adds four parameterized function calls, bringing the application inventory to
39 sites in seven files. A restricted manager checks a membership cutoff,
reads the scoped directory and executes a confirmed change. Both read and
change receive a server-defined rollout. Only the separate observer records
a notification outcome after commit. No handler receives table access or
chooses a firm from user input.

### PRI-53 firm restoration

The [activation repository](../../apps/api/src/database/activation.repository.ts)
still has six call sites. The existing initial context read identifies the
installed activation signature. The final write passes signed authentication
time on 012 without a new round trip. Both activation signatures and both
return paths enforce the [firm cutoff](../engineering/firm-access-and-audit.md#fresh-authentication-after-firm-restoration-pri-53)
on that profile. The [deployment check](../../deploy/database/src/restoration-profile.ts)
uses two catalog query sites and reads no firm rows.

## Original audit of main

[Baseline b51e118](https://github.com/stara-labs/principle/tree/b51e118501197f692e7268a8860c93dd920f0aa2)
has **27 application calls to `.query()` in nine files**. By primary purpose,
18 call functions, two check startup privileges, six manage transactions or
timeouts and one executes two ordinary read shapes. The operator startup check
also calls a binding function. It counts once. These are source locations,
not execution frequencies or distinct SQL statements.

Paths below are relative to [apps/api/src](../../apps/api/src/) or
[apps/operator/server](../../apps/operator/server/). Numbers identify baseline
call lines. The last column names the proposed owner and what must survive.

| File and lines | Sites | Current work | Target and invariant |
| --- | ---: | --- | --- |
| API `db.ts` 61, 65, 67, 69 | 4 | Read-only transaction, timeout, shared read, commit | Read adapter plus readiness and sample repository. Preserve one snapshot per read and the shared deadline. |
| API `identity.ts` 53, 99 | 2 | `initial_context`, `activate` | Activation repository. Repeat the context read around provider verification and retain the locked activation. |
| API `initial-activation.ts` 43 | 1 | `initial_label` | Same activation repository. Disclose a label only after successful verification. |
| API `organization.ts` 35, 42 | 2 | `organization_entry`, `end_session` | Organization repository. Keep audited entry and logout of the presented session only. |
| API `request-guard.ts` 18, 56, 57, 60, 67 | 5 | One executor for `session_time` and `continue_session`, guarded transaction and `request_context` | Separate read and Continue methods. Bind protected work to the guard's client and verified scope until commit or rollback. |
| API `invitations.ts` 23, 85 | 2 | List and single-offer forms of `pending_staff` | Issuer repository. Distinguish an authorized empty list from denial. Keep internal recovery data out of browser responses. |
| API `staff-issue.ts` 39, 82, 90, 103 | 4 | `staff_action`, two `finish_staff_send` calls, `reconcile_staff_send` | Issuer and observer repositories. Preserve the original attempt, late acknowledgement and unknown status without another send. |
| Operator `operator-panel.ts` 28, 42, 113 | 3 | `observe_initial`, `panel_issue`, `operator_queue` | Separate operator and observer repositories. Commit before handoff and keep the database clock sample. |
| Operator `service.ts` 63, 74, 79, 109 | 4 | Staging sink, per-request binding, startup principal and observer checks | Separate sink, principal and observer methods. Preserve the actual database identity for both startup queries. |

The [customer startup path](../../apps/api/src/server.ts) supplies only the
readiness and sample database dependency. Staff modules are packaged but
inactive there. Activation and organization handlers are excluded from the
shared images. The operator has a separate image. No browser database calls
were found. The application uses fixed query text and bound values. Handlers and
services currently know SQL, row shapes and pool roles. A change to a
function result can therefore require changes in HTTP handlers. Classify
operations by their effects. A function invoked with `SELECT` can write data.

### Other SQL owners

- [Deployment](../../deploy/database/) has 26 runner calls plus one separate
  demo seed. The runner also submits reviewed SQL via `pgm.sql`. Six versions
  span 15 SQL files, including the 003 inputs, with 33 function definitions.
  Keep the migration lock, history, checksums and login separate from app code.
- [App bootstrap](../../infra/staging-app/bootstrap-roles.sql) and
  [operator bootstrap](../../infra/staging-admin/bootstrap.sql) own role and
  synthetic sink setup. Keep them outside the repository refactor.
- [Integration tests and fixtures](../../tests/integration/) have 354 direct
  calls in 20 files. Keep independent setup, failure injection and readback.
  Five test SQL files and the shell checks in `scripts/ci/check-staging-app-image.sh`,
  `tests/ops/migration-runner.test.sh` and `tests/ops/staging-db-roles.test.sh`
  exercise database state directly. Keep those checks independent of the code under test.

### Draft differences at the original audit

Compare each head to its immediate parent. Counts are cumulative.

| Draft head | App / deployment / test calls | Effect on this plan |
| --- | --- | --- |
| [#76](https://github.com/stara-labs/principle/pull/76) `e0c87de9` | 27 / 27 / 356 | Expands the existing principal query to cover role memberships, elevated attributes and table or column access. Preserve it when extracting the SQL. |
| [#77](https://github.com/stara-labs/principle/pull/77) `e7c670c4` | 27 / 27 / 356 | Candidate composition keeps verifier, home, issuer and observer pools distinct. |
| [#78](https://github.com/stara-labs/principle/pull/78) `86192bd8` | 28 / 29 / 371 | Adds `sign_in` in `identity.ts`, two runner checks and opt-in 007. Preserve session rotation and the separate return receipt. |
| [#79](https://github.com/stara-labs/principle/pull/79) `4cc45aae` | 28 / 29 / 371 | Rehearsal reuses the suite. No new database calls. |

To reproduce the baseline from the repository root, count direct calls and
inspect the corresponding source and SQL owners. Repeat for each integrated
revision. The line scan matches the TypeScript syntax-tree count here. It can
miss indirect calls or count multiple calls on a line only once.

```sh
ref=b51e118501197f692e7268a8860c93dd920f0aa2
git grep -cE '\.query[(<]' "$ref" -- apps deploy tests
git grep -nE '\.query[(<]|SELECT |INSERT INTO |UPDATE |DELETE FROM ' "$ref" -- apps
git ls-tree -r --name-only "$ref" | grep '\.sql$'
git grep -nE 'psql|pgm\.sql' "$ref" -- scripts deploy tests/ops
```

## After the ordinary reads change

The [record repository](../../apps/api/src/database/records.repository.ts)
compiles two reads. The existing adapter still has one execution site for
both. The application and deployment counts remain 27 each. Test calls
increase to 361 in 21 files for schema checks and HTTP failure cases.
Each ordinary read still makes four calls on one client, including transaction
setup, the statement timeout, one data query and commit.

## Original refactor order and proof

1. **Prove the small read path first.** Pin a Node 24 compatible Kysely release
   in the API workspace. Start with minimal types for `public.schema_migrations`
   and `public.synthetic_records`. Compare columns, nullability and driver value
   types against a disposable migrated schema in CI. Compile parameterized reads
   and run them on the already checked-out client. Keep one pool owner, the 750 ms
   budget including acquisition, local timeout and discard on failure.
   Exercise `/health/ready` and `/api/records/sample-return` with a missing
   version, no seed, a seed and a stalled connection. Preserve readiness without
   sample access. Replace the SQL spelling assertion in
   [server.test.ts](../../tests/integration/api/unit/server.test.ts) with proof
   that the intended read started, stalled and released the failed client.
2. **Extract the operator queries against the reconciled #76 baseline.**
   Move the two startup checks to named SQL files under
   `apps/operator/server/database/`. Bind actor and email and run each check
   on its own login. Do not change effective privileges with a definer wrapper.
   Keep request-time binding, queue, issue, observation and test sink separate.
   Update the [operator build](../../apps/operator/Dockerfile), its ignore file
   and the exact [artifact](../../tests/ops/operator-artifact.mjs) and
   [runtime](../../tests/ops/operator-runtime.mjs) allowlists together.
   Verify missing SQL fails startup, incorrect grants deny access, and the
   browser can issue and reissue with a named synthetic operator.
3. **Move session and invitation access behind typed methods.** Preserve
   [firm and audit controls](../engineering/firm-access-and-audit.md).
   Exercise foreign scope, revoked access, concurrent writes, receipt rollback,
   read-only polling, fixed absolute expiry, lost replies and late delivery.
   Keep external calls outside database transactions. No automatic write retry.
4. **Move activation and organization entry last.** Recheck #77–79 against
   the integrated source. Prove exact recipient and MFA, one membership,
   correct firm and role, separate return, logout and previous-session denial.
   Repeat both interruption cases through the browser where available and
   preserve the [commit-loss test](../../tests/integration/api/activation-handoff.ts).

For each change, refresh the inventory and run `npm run check`. Test through
the affected entry points with restricted disposable PostgreSQL logins.
Compare [per-suite coverage](../engineering/testing.md#coverage-reports),
query counts and round trips before and after the change.
Check the customer, operator and tools images for unintended dependencies or
SQL. At baseline the operator installed the API workspace dependencies.
The first read change isolates its [runtime dependencies](../../apps/operator/package.json)
so only the API runtime installs Kysely. Keep the [image checks](../../tests/ops/app-boundary.mjs)
and disabled registrations intact. Require independent review and CI on the
integrated head. Revert application code to the prior compatible build if a
contract changes. Any necessary schema change follows the separate
[forward migration and recovery process](pri-40-migration-runner.md#changes-and-recovery).
