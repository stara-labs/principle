# Engineering standards

[Start here](../../CONTRIBUTING.md) · [Testing and evidence](testing.md) · [Delivery](delivery.md)

## File placement

| Responsibility | Location |
| --- | --- |
| Browser interactions and server behavior | [apps/web](../../apps/web/) and [apps/api](../../apps/api/). A private module can be inactive. Check runtime registration before claiming availability. |
| Internal operator server and panel | [apps/operator](../../apps/operator/), packaged separately from the customer app |
| Database CLI, versioned SQL and separate demo seed | [deploy/database](../../deploy/database/) |
| Staging HTTP verifier and release orchestration | [deploy/staging-smoke](../../deploy/staging-smoke/) and [scripts/ci](../../scripts/ci/) |
| API unit, database integration and web tests | [tests/integration/api/unit](../../tests/integration/api/unit/), [tests/integration/api](../../tests/integration/api/) and [tests/integration/web](../../tests/integration/web/) |
| Disposable SQL, fake senders, test identities and data | [tests/integration/fixtures](../../tests/integration/fixtures/) |
| Browser journeys and executable Gherkin scenarios | [tests/acceptance](../../tests/acceptance/). Versioned scenarios describe current behavior. Linear records the change and its rationale. |
| Deployment and packaging tests | [tests/ops](../../tests/ops/) |

Keep tests and test-only tools under `tests/`. Only test entry points may load fixtures.
Exclude them from application imports, startup, production migrations, packages and
runtime images. Authorized demos and seeds have separate entry points and environments.
See [test isolation](../decisions/pri-56-test-isolation.md) and the
[synthetic dependency inventory](../decisions/pri-81-synthetic-dependency-inventory.md).

## Test lifetime

For each permanent test, name the supported behavior that could regress and
the failure the test would catch. This includes denied access, upgrades from
supported versions, recovery and rollback.

| Kind of evidence | Where it belongs | When to revisit it |
| --- | --- | --- |
| Regression | The suite that exercises the real entry point | When the behavior or supported versions change |
| Temporary compatibility | A test beside the affected suite, with an owner and a verifiable retirement condition in the runbook or issue | When the last supported caller or restore path leaves the old mode |
| One-time cutover | The release runbook and a reviewed, pinned check run on demand | After verifying the transition, retain the receipt and any recurring safety checks |
| Discovery prototype | The discovery record with a commit link, replay instructions and limitations | When application tests take over, archive the original source in Git history |

When retiring a check, verify its callers and document the remaining coverage
or why the behavior ended. For example, after switching migration images,
reject a missing image pin and keep testing that an app rollback preserves
the migration job. See [the cutover sequence](../../infra/staging-app/README.md#independent-migration-image-pri-84).

## Implementation review

Use the simplest design that meets the agreed behavior and security needs.
Keep ordinary product logic in the app or API. Run migrations through the
release pipeline, and run tests and one-off diagnostics in CI or on demand.

Add a queue, worker, scheduler, or separate service only for a concrete need
such as work that must outlive a request, safe retries, a security boundary,
or measured load. Explain that need in the ticket and PR. Do not leave temporary
diagnostic jobs deployed by default.

## Human readability

A maintainer reading the change for the first time should be able to explain
the rule, follow a successful action and a failure, and find the evidence for
each without reconstructing the implementation from unrelated files.

- Use domain names and units. Prefer `remainingSeconds` to `value` and name
  the policy behind a complex condition. Make distinct states explicit.
- Give each module a coherent purpose. Keep the main path in execution order.
  Separate policy, I/O and presentation where that helps a reader trace effects.
  Extract a helper when its name explains a real step. Keep closely related
  operations together if splitting them hides a dependency.
- Use a ternary for a simple, single-value choice. Avoid nesting, including
  decisions hidden inside JSX. When several values must agree, select one
  named result or use an explicit branch. For example, choose a SQL signature
  with its parameters and make one query. Keep the same discipline in tests.
- Keep a new authorization or state check at the point where it is needed.
  A read after a wait or under a lock can reach a different answer. Never
  substitute an earlier result just because the predicates look alike.
- Make authority, writes, retries, error handling and cleanup visible. Explain
  **why** a constraint matters, especially when ordering preserves an invariant.
  Run independent work concurrently only when failure and cleanup stay clear.
- Name tests for the outcome. Keep the action and expected result together.
  Move reusable setup and teardown into test fixtures. A reader should be able
  to find the actor, starting state and reason for failure from the case.

For example, keep “suspended member cannot enter” separate from “another firm
remains accessible”. A fixture can create the firms. The test should still
show which member acts, which firm they select and what access they receive.
Keep a lock, competing request and release in one ordered scenario with
named observations when separating them would change the behavior.

Use the [automated signals](testing.md#readability-checks) to guide inspection.
Short code can still hide a decision. Apply [readability review](delivery.md#readability-review)
to every change, including scripts, tests and fixtures.

## Feature availability and authorization

For each protected action, answer three questions separately.

| Question | Decision |
| --- | --- |
| Is the feature enabled here? | Resolve typed, default-off [settings](../../apps/api/src/features.ts) once at startup. Reject unknown settings, invalid combinations and missing dependencies before listening. |
| Is this firm included? | Use the verified firm ID. Intersect the server rollout with the current environment release and firm setting. Missing or uncertain decisions grant nothing. |
| May this person act now? | Recheck the session, membership, role, firm and action-specific conditions on each request. Preserve transactional authorization and protected audit on writes and denials. |

**Adding a feature**

1. Add its setting, prerequisites and entitlement rule in the resolver. In the
   [protected host](../../apps/api/src/onboarding.ts), validate required adapters and
   register the feature only when enabled. A callback's presence never opts a firm in.
2. For a feature that operators can manage, add a default-off release and a
   bounded key to the [operator panel](operator-service.md#firm-features).
   Apply its decision in the same transaction as the protected operation,
   including reads and replays. Preserve denial receipts. Avoid cached grants.
3. Keep exact routes beside the [feature handler](../../apps/api/src/invitations.ts).
   Disabled routes stay absent. Keep business decisions out of the HTTP router.
4. Return only the needed action booleans on [verified entry](../../apps/api/src/organization.ts).
   Hide the control and skip its requests unless the capability is explicitly true.
   Never send rollout lists to clients or accept a UI capability as authority.
5. Test startup errors, disabled routes, included and excluded firms, unauthorized
   roles, direct reads and writes, stale UI and audit outcomes through the affected
   entry points. Include both UI states in review evidence when applicable.

**Changing availability**

Engineering owns route registration and the environment release. A startup
change requires a restart. A named, MFA-verified Principle operator can change
a released feature for one assigned firm **without a deployment**. Confirm
the firm and effect, require a reason and reject a stale version. Record the
actor, firm, time, feature, previous and new state and reason atomically.
After an uncertain response, read back the current state before another decision.

On the managed host, `{ organization: true, managed: true, staffInvitations: 'all' }`
registers invitations for all eligible firms. Each still needs its own enabled
setting. A firm ID list can narrow eligibility further. A role, session or
UI state can never override a disabled feature. Keep administrator entry
and sign-out independent. Test a change with two firms on the same running
server and resubmit an action from a stale page.

Record a temporary switch's owner, scope, rollback and removal condition in
its issue. Remove it only after its intended rollout is approved and older
clients and rollback versions no longer need it. Keep authorization in place.

## Database access

Use the [database diagrams](database.md) to check keys and firm boundaries.
Run `npm run db:erd` alongside schema changes and review the explanations.
Commit the updated guide with the migration. PR checks run
[`npm run db:erd:check`](database.md#updating-this-reference) to catch drift.

Use **typed repositories** for new or materially changed application queries.
Keep SQL out of routes, handlers and application services. Call a named operation
such as `operatorAccess.verifyPrincipal(actor, email)`. Keep the PostgreSQL client,
query text, parameters and row mapping inside the data access layer. Return only
the fields and outcomes the caller needs. Check unexpected row counts, nulls and
security-sensitive values at runtime, even when the result has a TypeScript type.

| Operation | Where it belongs |
| --- | --- |
| Ordinary reads and writes the role may perform directly | Use Prisma Client inside the owning feature’s repository. Select explicit fields from generated models. |
| Protected transitions and cross-table invariants | Call a schema-qualified PostgreSQL function through a typed repository method. Keep authorization, locking and required audit writes in the same transaction. |
| PostgreSQL-specific checks such as operator privileges | Use dedicated parameterized SQL under the owning server's database directory. Run the check as the actual principal. Keep startup and per-request checks distinct. |
| Connection management, deadlines and transaction commands | Keep these in the database adapter. Use the same checked-out client for the entire transaction. |

Bind values and allowlist any variable identifiers. Keep role-specific pools
separate. For firm data, apply the [verified scope](firm-access-and-audit.md)
and the resource key together. Never add table grants to simplify a query.
Keep credentials, query parameters and raw database errors out of diagnostics.
Treat an uncertain write as unconfirmed and follow its recovery contract.

Use [Prisma Migrate](../decisions/pri-98-prisma.md). Edit the
[models](../../deploy/database/prisma/schema.prisma), generate one named
migration per coherent change and review the SQL. Keep PostgreSQL-only
definitions in focused migrations. Do not put raw query strings in TypeScript.
Use named, parameterized `.sql` files only for operations that need a database
function or PostgreSQL-specific behavior. Transaction control belongs in the
adapter. [Sample reads](../../apps/api/src/database/records.repository.ts)
show the ordinary path.

### Repeatable migrations

Keep credentials and deployment tools out of serving images. Run Prisma
Migrate through the private tools job. Keep synthetic seed separate. Applied
migrations are immutable. Ship forward repairs in a new migration. The initial
development rebuild was a one-time decision. Never reset a shared target as
routine development.

- **Bootstrap once.** Retire temporary installation rights on every exit.
  On staging, [configure standing access](../../infra/staging-app/private-db-bootstrap.md#configure-migration-access-once)
  only after a verified installation. Only `principle_staging_migrator`
  receives standing SET rights on `principle_access_owner` and `principle_audit_owner`. Both are
  NOLOGIN roles. Require `SET TRUE, INHERIT FALSE, ADMIN FALSE` on each
  membership. No standing database CREATE for those three roles.
- **Upgrade as the migrator.** Check the [tools pin and source](../../infra/staging-app/README.md#independent-migration-image-pri-84)
  and effective grants before applying changes. Repeat permission checks
  after Prisma exits. Keep the preflight compatible with the previous schema
  and avoid holding application table locks across deployment. The
  [protected table and column grants](../../deploy/database/checks/grants.sql)
  are verified separately from the final schema. If a migration changes
  those grants, review and test the previous and resulting permissions
  explicitly before updating the expected values.
  Use `SET LOCAL ROLE` inside
  a transaction for DDL owned by a protected schema role. Reset the role
  after its work. Hold on drift. Never reopen owner access for a routine
  upgrade or give switching rights to a person, runtime or panel account.
- **Protect the job.** Anyone able to change its image or command, override
  execution, read its credential or act as its service account can affect
  protected schemas. Treat those capabilities as privileged deployment
  access. Review effective and inherited grants and require separate approval
  for changes.
- **Prove the upgrade.** Exercise fresh install, a pending migration,
  rerun, failures and denials on disposable PostgreSQL with the intended
  roles. Verify the [packaged job](testing.md#release-checks) and the application
  entry point, including preservation of existing rows and grants.

## Design and frontend

Components and interaction patterns must adhere to the
[Stara Product System](https://github.com/stara-labs/stara-product-system), our design authority.
It is access-controlled. Ask a maintainer if you need access. Do not copy private system
materials into this public repository.

Use semantic HTML and accessible React components, CSS Modules for component styles, and CSS
custom properties for shared tokens. For example, a panel collapse control is a native
button with an accessible name and a clear keyboard path to reopen it.

Use the [design task routing](https://github.com/stara-labs/stara-product-system/blob/60f949e21d0fbe82dbdda5801715dbe1172e7b1b/AGENTS.md#task-routing)
and the relevant standards and rendered examples. Record the reference revision,
local observations and unresolved discrepancies. Keep Principle domain and permission
decisions with Principle. Reviewers check design conformance and accessibility.

## TypeScript exports

For new or materially touched TypeScript modules, group explicit named
value and type exports at the bottom so readers can see the public surface together.

```ts
type Label = { text: string };

function displayLabel(label: Label) {
  return label.text;
}

export { displayLabel };
export type { Label };
```

Review this convention manually. Preserve required framework defaults and existing
external contracts. Avoid rewrites solely to move exports. No custom lint rule or
formatter enforces this layout.

Run [the same lint and type checks as CI](testing.md#repository-checks).
Record changes to established conventions in [decisions](../decisions/) and update
the relevant guide in the same PR.
