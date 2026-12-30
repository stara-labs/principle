# Testing and evidence

[Checklist](../../CONTRIBUTING.md#delivery-checklist) · [File placement](standards.md#file-placement) · [Delivery](delivery.md)

[Control evidence](#control-evidence) · [Repository checks](#repository-checks) · [Release checks](#release-checks) · [Local stack](#local-stack) · [Database](#synthetic-api-database)

## Impact and evidence

Trace each changed behavior to its callers, dependencies, data and permissions.
Include paths that should stay unchanged, such as older clients or deployed job
commands. Explain which checks cover those paths, where a check is inapplicable
and what remains unverified. Use synthetic inputs and disposable environments.

| Change | Exercise the actual path | Check the boundary |
| --- | --- | --- |
| UI | Use the built page and keyboard through completion | Loading, empty and failure states, focus, zoom and accessible feedback |
| API | Send a request through the server and inspect the response and stored effect | Denial, wrong scope, replay or concurrency where applicable |
| Database or packaging | Run the packaged command against disposable PostgreSQL | Clean install, rerun, schema drift, minimum grants and a compatible recovery image. Test upgrades within Prisma history. |
| Documentation | Start from both entry points and follow the instructions | Check links, anchors, examples and commands against current scripts |

Record the revision, environment, steps, expected and observed results, and
limitations. For example, verify that a fresh packaged app is ready with no sample,
then explicitly seed and confirm the same image serves the sample. Record both
observations. A fixture-only result cannot establish live behavior.

## One behavior per test

Name the scenario and expected result. Put **one assertion** in each test or
named subtest. A failure should identify the broken behavior without rerunning
with a debugger. Use table cases for independent inputs, with a safe label for
each. Keep fixture values, credentials and addresses out of failure messages.

- Share setup through test-only factories or `beforeEach`. Give every case its
  own mutable state. Register `afterEach`, `onTestFinished`, `t.after` or
  `finally` as soon as the resource exists, including when setup can fail.
- For a single race or recovery sequence, perform the action once in the parent.
  Await named checks of the same result before advancing the clock or changing
  the fixture. Keep a complete protocol value intact when its exact shape is
  the behavior. Avoid packing unrelated facts into a single comparison.

```js
const results = await Promise.all([issue(), issue()])
await t.test('same offer', () => assert.equal(results[0].reference, results[1].reference))
await t.test('original expiry', () => assert.equal(results[0].expiresAt, results[1].expiresAt))
```

Keep prerequisite guards in the parent. A failed Node subtest fails its parent
but does not stop the next statement. For example, verify the disposable cluster
identity **before** writing, and verify lock ownership before releasing a waiter.
Keep dependent PostgreSQL actions, worker exits, browser navigation and shell
or SQL release scripts ordered where continuing would invalidate later evidence.
Use a phase or case label, source location, SQLSTATE or bounded exit diagnostic
for each failure. Keep cleanup unconditional. Document exceptions in review.

To audit a revision, run `node tests/ops/assertion-audit.mjs HEAD` or substitute
a commit SHA. This counts static declarations, declarations with multiple
lexical assertion calls, all assertion sites, sites inside loops and hook sites
under `tests/`. Nested tests have separate counts. It includes guards and
helper bodies but does not follow calls, expand data tables or parse shell, SQL
or OpenTofu. Review those separately. Compare runner results, skips, timings and
per-suite coverage before and after refactors. This is a review aid only.

## Directory guides

Run these commands from the repository root after [hook setup](../../CONTRIBUTING.md#directory-guides).

```sh
npm run docs:generate                       # Update only the generated inventory
npm run docs:check                          # Check tracked working files
node scripts/docs/guides.ts --staged        # Recheck exactly what the hook sees
node --test tests/ops/directory-guides.test.ts
```

- Add each new file to Git before generating. Explain its purpose in its
  directory README and link each direct file and subdirectory. Use ordinary
  Markdown links and ATX headings. Document address files from the
  [infrastructure guide](../../infra/README.md) because that root has a
  dedicated deployment trigger.
- Include a Mermaid flowchart or sequence diagram for application code and
  OpenTofu roots. Name each SQL file in its diagram. Show the real referenced
  tables for application queries and any tables defined by bootstrap SQL.
  Link to the [database reference](database.md). Do not infer a foreign key
  from a privilege check or a join.
- The offline check compares the file list, explicit module exports, SQL name
  references, links, heading anchors, diagram presence and relationship shapes.
  It cannot verify prose, rendering or actual database privileges. Review the
  rendered README and expanded diagrams in GitHub. For schema changes, run
  [the migration-backed checks](database.md#updating-this-reference). The
  required `db:erd:check` also verifies complete child-column lists on manual
  relationship lines against the same disposable PostgreSQL catalog.
- The hook reads tracked files from the Git index, including linked targets.
  If a repair only exists on disk, stage it and repeat the staged check.
  With partially staged source changes, generate from the intended source
  and stage only matching inventory changes. Finish staging changes to the
  checker itself before committing. CI independently runs the working-file
  check and disposable hook tests.

### Stara Mermaid styles

The staged hook and CI check every Mermaid fence in tracked Markdown across
the repository, plus standalone `.mmd` and `.mermaid` files. Start with the
matching example and keep its configuration intact. The error names the file
and diagram number. Edit the source and stage the repair.

- **Flowchart** — copy the [startup chart](../../apps/api/README.md#what-starts-the-server)
  including both `classDef` lines. Replace the IDs in `class Start,Host entry`
  with the nodes that have outgoing arrows and no incoming arrows. For a
  cycle without a starting node, choose one existing node as its entry. Use
  `A -->|label| B` and keep the edge background for labeled arrows. Use
  `wrappingWidth: 400` for nodes. Keep the plural `.edgeLabels text` selector
  so Mermaid measures paths at the same size it displays them.
- **Entity relationships** — copy a [database view](database.md#firm-features).
  The generator uses the same template. Tables without relationships and
  relationships without columns can use their shorter existing templates.
- **Sequence** — copy the [operator sequence](../../apps/operator/web/src/README.md)
  with its actor and lifeline styles. Use transparent boxes for grouping.

Keep the local [style templates](../../scripts/docs/mermaid-styles.ts) as the
source of truth. Add a reviewed template and validation tests before using a
new diagram type. Avoid inline styling and initialization overrides. Check
the GitHub README and expanded viewer at narrow and wide widths in both
light and dark mode. Look for split identifiers, clipped text and stray
letters. The validator checks the template. Only a rendered preview shows
where a particular font will break a line. Edge backgrounds match GitHub's
white and dark canvases to hide the line behind the text. Other viewer
backgrounds may show the mask.

## Readability checks

Run from the repository root after installing dependencies and fetching the base.

```sh
npm run check:readability                    # origin/main
npm run check:readability -- origin/parent   # substitute the stacked PR's target
npm run check:readability -- --all           # repository audit
node --test tests/ops/readability.test.mjs
```

By default, the command compares the working tree with the merge base, including untracked
source that Git would add. CI scans the merge checkout against its first parent
(`HEAD^1`). Both measure **whole changed files**, including existing code in
those files. Deleted files are omitted.

Use `--all` for a [repository-wide audit](../decisions/pri-93-readability.md).
It measures tracked sources in the working tree and new non-ignored sources
without a base branch. Run it in a clean checkout for a revision-specific report.
The PR job still compares only changed files.

`npm run check` rejects nested conditional branches with ESLint
[`no-nested-ternary`](https://eslint.org/docs/latest/rules/no-nested-ternary).
The [related choices check](../../scripts/ci/related-choices.mjs) gives advice
when direct ternaries repeat a test in one call, constructor, array, object
or neighboring declarations. It compares tokens, ignoring comments and spacing.
For example, `query(flag ? a : b, flag ? x : y)` warrants a look. Choose the
statement and arguments together if the two values must agree.

Reviewers must still trace related choices behind aliases, JSX, functions,
intervening statements and other languages. Independent decisions and fresh
observations can look alike. Document why a repeated check is needed before
deciding to keep or change it. See the [decision audit](../decisions/pri-97-decisions.md).

| Source | Initial prompts for review |
| --- | --- |
| JavaScript and TypeScript, including JSX and TSX | Above 300 lines per file, 60 per function or cyclomatic complexity 12. ESLint ignores blank and comment-only lines for length. |
| Python, shell, SQL, CSS, Terraform, HCL, YAML and Dockerfiles | Above 300 nonblank lines per file, including comments. Inspect function length and decisions manually. |

These are advisory starting points. Review other formats manually too. Run
`npm run check` separately. Its strict lint and type gates still apply. An
unavailable base or an unmeasurable JS/TS file fails the scan. Inline lint
directives cannot suppress its findings.

For each warning, describe the fix or explain why keeping the code together
helps a reader. Identify unchanged or generated content explicitly. Use the
[review record](delivery.md#readability-review) even when there are zero
warnings. Avoid line packing, arbitrary file splits and exclusions to hit a number.

## Control evidence

Engineering produces evidence and links it to the exact revision in Linear.
Independent QA checks results and Security verifies security evidence. John retains
technical release sign-off. Product acceptance remains separate and unchanged.
Keep sensitive findings restricted and link only a sanitized disposition publicly.

| Control | Current status | Evidence to review |
| --- | --- | --- |
| Lint and types | Required on every PR through `npm run check` | Successful lint and standalone type checks. When changing these gates, verify that a known violation and type error each fail. |
| Code coverage | Report lines and branches for each suite on PRs. No percentage minimum yet. | [Suite totals](#coverage-reports), scope and gaps. Set minimums after baseline evidence. |
| Performance | Pre-pilot release gate. [Database deadline tests](../../tests/integration/api/postgres.test.ts) and browser smoke cover limited behavior. Journey budgets remain open. | Agreed budgets and repeated measurements of median and tail latency on fixed journeys, data and resources. |
| Pressure and load | Pre-pilot release gate. A four-connection queue test leaves sustained capacity unverified. | Repeatable workload, concurrency, ramp, duration, throughput, latency, errors, saturation and recovery against agreed limits. |
| Penetration testing | Independent authorized assessment required before pilot. [Role isolation](../../tests/ops/staging-db-roles.test.sh) and [authorization tests](../../tests/integration/api/request-guard.ts) alone cannot qualify a release. | Restricted scope approval, independent assessor, build, date, findings, remediation and retest disposition. |
| Mutation testing | Start with non-blocking reports for authentication, invitations and sessions. No runner configured here. | Fixed mutation set, passing baseline, detected, surviving and uncovered mutations, justified exclusions and retest results. |

The pre-pilot gates require evidence beyond this repository's PR workflow. External
results are unknown until verified. This guide authorizes no live testing. Choose
remaining tools, cadence and numerical thresholds after baseline review.

## Repository checks

From the repository root with Node 24, install once after checkout or a lockfile
change. Then run the same fast check used by [PR CI](../../.github/workflows/pr-checks.yml).

```sh
npm ci --ignore-scripts
npm run db:validate
npm run db:generate
npm run check
```

Regenerate Prisma Client after changing [the data model](../../deploy/database/prisma/schema.prisma).
Generation uses the local schema and needs no database connection.

[ESLint](../../eslint.config.mjs) applies recommended JavaScript and typescript-eslint
rules with zero warnings allowed. The generated web build is excluded.
[Strict TypeScript](../../tsconfig.json) runs separately via `tsc --noEmit` across
the applications, deployment code, scripts and tests. The shared lockfile already
includes Node 26 declarations through production dependencies. Reusing those
types preserves the production install. Verify runtime compatibility on Node 24
because newer APIs can pass the type check. Infrastructure keeps its
existing OpenTofu formatting checks. Keep the required GitHub job name
`bootstrap-required` when retiring individual steps. It runs the
[PR checks](../../.github/workflows/pr-checks.yml).

### Coverage reports

Run the affected suites with the same wrappers as CI. Each prints its own line
and branch counts, denominators and percentages in the console and GitHub job
summary. Collection and tests must succeed. There is no combined score or percentage gate.

```sh
node --test tests/ops/coverage.test.mjs
npm run build --workspace apps/web
npm run coverage -- web
env -u API_HOST npm run coverage -- unit
npm run coverage -- integration
npm run coverage -- smoke
```

| Suite | Measured source | Existing runner |
| --- | --- | --- |
| Web | TS and TSX under `apps/operator/web/src`, `apps/operator/sign-in/src` and `apps/web`, including private components | Vitest with Istanbul via `npm test --workspace apps/web` |
| API and operator unit | TS under `apps/api`, `apps/operator/server`, `apps/operator/identity` and `deploy/database/src`, plus the sign-in client `authentication.ts` | Node with V8 via `env -u API_HOST npm test` |
| PostgreSQL integration | Same server source excluding the sign-in client, measured independently | Node with V8 via `npm run test:integration` |
| Staging verifier | MJS under `deploy/staging-smoke` | Node with V8 over the two [offline tests](#release-checks) |

The [collector](../../scripts/ci/coverage.mjs) includes unexecuted source files.
The [web configuration](../../scripts/ci/web-coverage.config.mjs) instruments the
same file list before Vite transforms TS and TSX. Istanbul counts lines with
executable statements and syntax branches. Its denominators differ from earlier
V8 web reports. The [test hook](../../tests/ops/web-coverage.setup.mjs) records
each suite separately for merging. Node uses native V8 captures and
`v8-to-istanbul`. V8 branch totals can vary with loaded code. Child processes with isolated environments
may contribute no measurements. Tests, fixtures, generated output, declarations
and dependencies are outside the application scope. SQL, styles, infrastructure
and shell scripts need separate checks. Browser acceptance runs are
outside these suites. Raw reports are temporary. Only fixed labels and numeric
totals reach the summary.

The API tests use ephemeral loopback ports. The startup test runs
the Node entry point directly so the test owns the server process. To verify the npm
command itself, unset `DATABASE_URL`, `CLOUD_SQL_INSTANCE`, `PORT` and `API_HOST`.
Run `npm start --workspace apps/api` and request `http://127.0.0.1:3000/health`. Expect HTTP 200 and `{"status":"ok"}`.

Run `npm run test:integration` with a local Docker daemon. The test creates and removes
its own PostgreSQL 17 container with a randomly assigned loopback port. It builds its
database URL from that container and ignores `DATABASE_URL`. The integration command
fails if Docker or the fixture is unavailable. `npm test` works without PostgreSQL.

For API changes, record the local test result in the PR and link the `bootstrap-required`
job run for the exact PR revision, including the results of `Test API health` and
`Test API with disposable PostgreSQL 17`.


## Release checks

For staging and package changes, run the affected offline tests with Docker,
Bash and jq. The [release guard test](../../tests/ops/staging-app-release.test.sh)
uses stubs to check the tools image source, job configuration and execution
before customer promotion.

```sh
bash tests/ops/staging-db-roles.test.sh
bash tests/ops/staging-app-release.test.sh
node --test tests/ops/staging-candidate.test.mjs tests/ops/staging-smoke.test.mjs
```

Run this [packaged check](../../scripts/ci/check-staging-app-image.sh)
from the repository root with an unused local Compose project name. It builds
both images, checks the customer routes before and after seeding, and removes
its temporary Compose volume. The following tests reuse the local images.

```sh
(
  set -eu
  export COMPOSE_PROJECT_NAME="principle-review-$$"
  export PRI20_APP_IMAGE="principle-app:review-$$"
  export DATABASE_TOOLS_IMAGE="$PRI20_APP_IMAGE-tools"
  bash scripts/ci/check-staging-app-image.sh
  bash tests/ops/migration-runner.test.sh
  bash tests/ops/migration-upgrade.test.sh
  bash tests/ops/staging-onboarding.test.sh
  node tests/ops/app-boundary.mjs "$PRI20_APP_IMAGE" "$DATABASE_TOOLS_IMAGE"
)
```

The [migration test](../../tests/ops/migration-runner.test.sh) checks concurrent
installation, reruns, privilege and catalog drift, migration history and the
serving role. Set `ROLLBACK_APP_IMAGE` only to a locally available, Prisma-compatible
candidate to exercise recovery. The pre-transition service cannot read the new
schema. The [owner rehearsal](../../tests/ops/staging-onboarding.test.sh)
checks temporary owner access and retirement on disposable clusters. The
[upgrade rehearsal](../../tests/ops/migration-upgrade.test.sh) leaves the last
migration pending. It checks that missing or excessive grants stop the job
before a new ledger entry, then runs the packaged upgrade and rerun without
a further owner session. It compares prior history, rows and grants.

Only the tools image runs migrations. The customer image starts the API or
runs `node src/staging-smoke.mjs` in the verification job. Keep production
jobs seed-free. See the [Prisma decision](../decisions/pri-98-prisma.md)
and [private staging runbook](../../infra/staging-app/private-db-bootstrap.md)
before any cutover.

## Local stack

The [Compose definition](../../compose.yaml) starts PostgreSQL 17 on a
private network. Use a fresh local volume for the Prisma baseline. On first
initialization PostgreSQL runs [local-roles.sql](../../deploy/database/local-roles.sql).
The one-shot `migrate` service uses the `database-tools` target and runs
`node src/migrate.ts migrate && node src/migrate.ts seed`. The API waits for
that service to exit successfully. The web proxy waits for API readiness.

Use a running Docker daemon, Docker Compose v2 with `up --wait` support, access to
public image and npm registries, and a free host port 8080. Clone into a uniquely
named lowercase directory such as `principle-local-alex`, beginning with a letter or
digit and using only lowercase letters, digits, hyphens, and underscores. Run from
the clone root. The defaults assume no `.env`, no Compose override files, and no
Compose file or project-name overrides such as `COMPOSE_FILE`, `COMPOSE_PROJECT_NAME`,
`--project-directory`, or `-p`. Under those defaults Compose uses the clone directory
basename as its project name. The stack uses public dependencies and a local synthetic
PostgreSQL fixture. GCP credentials are unnecessary.

```sh
docker compose up --build --wait --wait-timeout 120
```

Open <http://127.0.0.1:8080/> and look for **Tax return** under **Returns**.
The browser hides the fixture key and label. The API still returns them. Starting the API alone never installs or seeds a database.
Both probes should return HTTP 200 with the JSON shown below.

```sh
curl --fail --silent --show-error --include --max-time 5 http://127.0.0.1:8080/health/ready
curl --fail --silent --show-error --include --max-time 5 http://127.0.0.1:8080/api/records/sample-return
```

- Readiness returns `{"status":"ok"}`.
- The fixture returns `{"key":"sample-return","label":"Sample return"}`.

### Browser smoke

With the stack running and Node 24 available, run the Chromium smoke from the clone
root. The subshell installs Playwright and Chromium in a temporary directory, which
it removes on exit. On Ubuntu CI the browser installer also uses `--with-deps` to
install system dependencies.

```sh
(
  set -eu
  smoke_dir="$(mktemp -d /tmp/principle-smoke.XXXXXX)"
  trap 'rm -rf -- "$smoke_dir"' EXIT
  cp tests/acceptance/local-stack.test.mjs "$smoke_dir/"
  cd "$smoke_dir"
  npm install --ignore-scripts --no-save --no-package-lock playwright@1.58.2
  export PLAYWRIGHT_BROWSERS_PATH="$smoke_dir/browsers"
  ./node_modules/.bin/playwright install chromium
  unset PRI20_APP_IMAGE
  node --test local-stack.test.mjs
)
```

### Cleanup

Use `docker compose down` to remove the project's containers and networks and keep
its database volume for the next startup. Use `docker compose down --volumes` to
remove the project's local synthetic database as well. Use the same Compose settings
for startup and teardown. When recording cleanup, use the effective project name
shown by `docker compose config` as the value of the `com.docker.compose.project`
label and check all three resource types.

```sh
project="$(basename "$PWD")" # Under the documented defaults only.
filter="label=com.docker.compose.project=$project"
docker container ls --all --quiet --filter "$filter"
docker network ls --quiet --filter "$filter"
docker volume ls --quiet --filter "$filter"
```

## Synthetic API database

For a local run outside Compose, use a new disposable PostgreSQL 17 cluster.
Follow [repository setup](#repository-checks), then set `DATABASE_URL` to the
local test database using its disposable owner. Leave `CLOUD_SQL_INSTANCE`
and `CLOUD_RUN_JOB` unset. Install the test roles once, only on that empty
local cluster. Do not reuse these credentials or roles outside the fixture.

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f deploy/database/local-roles.sql
npm run db:migrate
npm run db:status
npm run db:seed
npm start --workspace apps/api
```

`db:migrate` runs Prisma Migrate through the release wrapper. It does not
seed the sample. `db:status` reports pending migrations or a failed schema
check with a nonzero exit. `db:seed` can run again without duplicating the
sample. Never use the migration login for a deployed API.

The [Prisma baseline](../decisions/pri-98-prisma.md) starts fresh without
converting the former database. Its initial staging cutover is limited to
pre-release development and requires separate operator approval of the exact
target. Keep applied Prisma migrations immutable. Repair committed schema
forward. Destructive changes require a verified backup and isolated restore
rehearsal before approval. Stop promotion on failure and preserve evidence.
Use only an image verified against the installed schema for recovery.

If an interrupted local run leaves uncertain fixture state, recreate only
that disposable fixture. For an orphaned integration container, identify
the `principle-api-test-*` container belonging to the interrupted run first.

With a configured database the server warms Prisma once before listening.
The first model read loads the query compiler and has a separate 5 s startup
budget. The SQL statement timeout stays capped at 750 ms. A failed warmup
logs a bounded warning and leaves liveness available after the existing
connection checks. No warmup result is cached. The packaged image check waits
on liveness, then requires the first readiness response to pass without retry.

`GET /health` reports API liveness. `GET /health/ready` checks the singleton
`database_readiness` row with Prisma Client without reading the sample or
migration history. The sample endpoint checks readiness and the sample key
in one read-only snapshot. Both routes have a 750 ms per-request budget that
includes waiting for a connection, running queries and committing. The PRI-17 `bootstrap-required`
run `48464638228` for revision `8c1f1a9aab475589892ef5155089e061bb400a7e`
measured 751.2 ms for the queued and blocked HTTP request and 3.5 ms for the outage
batch. Set PRI-19's HTTP and Compose probe budgets above the 950 ms integration
assertion ceiling.
