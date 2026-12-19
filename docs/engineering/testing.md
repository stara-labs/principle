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
| Database or packaging | Run the packaged command against disposable PostgreSQL | Clean install, upgrade, rerun, rollback, old image and minimum grants |
| Documentation | Start from both entry points and follow the instructions | Check links, anchors, examples and commands against current scripts |

Record the revision, environment, steps, expected and observed results, and
limitations. For example, verify that a fresh packaged app is ready with no sample,
then explicitly seed and confirm the same image serves the sample. Record both
observations. A fixture-only result cannot establish live behavior.

## Control evidence

This snapshot covers the repository's scripts, tests and [PR checks](../../.github/workflows/pr-checks.yml).
Work performed elsewhere is unknown. The last column describes **proposed evidence**
for a specific revision and environment. Tool choice, cadence, owners and new minimum
thresholds remain open. This guide adds no gates or authorization for live testing.

| Control | What we can verify here | What a reviewer could repeat or inspect |
| --- | --- | --- |
| Linting | CI checks infrastructure formatting. No JavaScript or TypeScript lint step is configured. | Versioned rules, file scope, exclusions, invocation and diagnostics. Show that a known violation fails and the correction passes. |
| Type checking | CI builds the web app and runs tests. There is no standalone TypeScript check. | Compiler version, configuration, included workspaces and results for a known type error and its fix. |
| Performance | [PostgreSQL tests](../../tests/integration/api/postgres.test.ts) time blocked requests and outages. Browser smoke verifies behavior. Neither establishes a typical journey's latency baseline. | Repeat a defined journey with fixed data and resources. Compare median and tail latency across runs against a recorded baseline and agreed budget. |
| Pressure and load | A four-connection pool test checks queueing. Sustained capacity and recovery under load remain unverified. | Record request mix, concurrency, ramp, duration and recovery period with throughput, latency percentiles, errors and resource saturation. |
| Penetration testing | [Role isolation](../../tests/ops/staging-db-roles.test.sh) and [authorization tests](../../tests/integration/api/request-guard.ts) check specific permissions. Independent assessment status is unknown. | Authorized scope, assessor independence, examined build, dated findings, remediation and retest disposition. Keep sensitive details restricted and share only sanitized status. |
| Code coverage and minimums | Test counts are available. No measured coverage report or minimum is configured in PR checks. | Versioned file scope and exclusions, line and branch totals including untested files, uncovered paths and a comparison with approved minimums once set. Demonstrate failure below each enforced minimum. |
| Mutation testing | No mutation run or score appears in PR checks. Test sensitivity to changed logic is unmeasured here. | Repeat a fixed set of mutations against a passing suite. Report detected, surviving and uncovered mutations, justify exclusions and rerun after strengthening tests. |

## Repository checks

Run affected checks from the repository root with Node 24. Use a local Docker
daemon for integration and release tests. Match the
[CI commands](../../.github/workflows/pr-checks.yml) locally. The
[bootstrap fixture](../../tests/bootstrap/README.md) checks the merge gate only.

```sh
npm ci --ignore-scripts
env -u API_HOST npm test
npm run build --workspace apps/web
npm test --workspace apps/web
npm run test:integration
```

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
Bash and jq. The release guard test uses stubs.

```sh
bash tests/ops/staging-db-roles.test.sh
bash tests/ops/staging-app-release.test.sh
node --test tests/ops/staging-candidate.test.mjs tests/ops/staging-smoke.test.mjs
```

Follow the [packaged migration proof](../decisions/pri-40-migration-runner.md#disposable-proof)
to build the candidate and exercise the previous image. With the local candidate
tag still exported, run `node tests/ops/app-boundary.mjs "$PRI20_APP_IMAGE"` to
inspect both workspace packages and the image for test artifacts and verify
the offline configuration failure.

Staging updates the image while preserving both job commands. The final image
copies the verifier from `deploy/staging-smoke/` to a regular file for
`node src/staging-smoke.mjs`. An image-only link preserves
`node src/migrate.ts migrate && node src/migrate.ts seed` for protected synthetic
staging. The packaged service only starts the server. Keep production jobs seed-free.
See the [deployment boundary](../decisions/pri-40-migration-runner.md#tooling-and-deployment-boundary).

## Local stack

See the [local stack decision](../decisions/pri-19-local-stack.md) for networking and startup.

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

Open <http://127.0.0.1:8080/> and look for the heading **Sample record**, key
`sample-return`, and label `Sample return`. The API runs migration and seed at startup.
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

Follow the [release migration decision](../decisions/pri-40-migration-runner.md).
Append versioned SQL and its SHA-256 manifest entry. Keep applied versions immutable,
test upgrade and previous-image compatibility, and repair committed schema forward.
Destructive changes require a verified backup and a successful isolated restore
rehearsal before approval. Stop promotion on migration failure. If later smoke
fails, keep or restore the last compatible image.

With `CLOUD_SQL_INSTANCE` unset, set `DATABASE_URL` to the URL of your disposable
PostgreSQL 17 database. Run
`npm run migrate --workspace deploy/database` and then `npm run seed --workspace deploy/database`.
Start the API with `npm start --workspace apps/api`. The migration commits the schema
and version together. The seed can run again without inserting a duplicate sample.

After a migration error, correct the cause and retry. If the schema or version table of
a disposable database was modified manually and its state is uncertain, recreate that
fixture and run migration and seed again. If an interrupted integration run leaves a
container behind, remove only the `principle-api-test-*` container belonging to that run.

`GET /health` reports API liveness. `GET /health/ready` checks the required migration
version without reading the sample table. Both readiness and sample retrieval share
a 750 ms per-request
budget for acquiring a database connection and querying it. The PRI-17 `bootstrap-required`
run `48464638228` for revision `8c1f1a9aab475589892ef5155089e061bb400a7e`
measured 751.2 ms for the queued and blocked HTTP request and 3.5 ms for the outage
batch. Set PRI-19's HTTP and Compose probe budgets above the 950 ms integration
assertion ceiling.
