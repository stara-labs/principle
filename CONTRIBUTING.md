# Contributing to Principle

## Change scope and evidence

Start with a Linear issue that names the product requirement, observable success criteria,
and approved implementation plan. Implement the behavior on that issue; propose adjacent
work separately. Link the issue in the PR, describe the behavior change and test evidence,
and apply one release-impact label. Call out any deployment or migration risk.

Every change to `main` goes through a PR and the required GitHub Actions checks. Do not push
directly to `main` or bypass a failed, pending, or missing check. Use only synthetic data in
fixtures and staging. Never commit secrets, real tax data, or private partner materials,
or expose them in CI output.

## Keep the design simple

Use the simplest design that meets the agreed behavior and security needs.
Keep ordinary product logic in the app or API. Run migrations through the
release pipeline, and run tests and one-off diagnostics in CI or on demand.

Add a queue, worker, scheduler, or separate service only for a concrete need:
for example, work that must outlive a request, safe retries, a security boundary,
or measured load. Explain that need in the ticket and PR. Do not leave temporary
diagnostic jobs deployed by default.

## Design and frontend

Components and interaction patterns must adhere to the
[Stara Product System](https://github.com/stara-labs/stara-product-system), our design authority.
It is access-controlled; ask a maintainer if you need access. Do not copy private system
materials into this public repository.

Use semantic HTML and accessible React components, CSS Modules for component styles, and CSS
custom properties for shared tokens. For example, a panel collapse control is a native
button with an accessible name and a clear keyboard path to reopen it.

## Local stack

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
  node --test local-stack.test.mjs
)
```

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

## Tests

Keep tests, test-only tools, SQL fixtures, fake delivery sinks and test data under
`tests/`. Application code must never import or load them. Exclude them from startup,
production migrations, package artifacts and runtime images. Keep explicitly authorized
demo and seed tooling separate from test fixtures and scoped to its approved environment.
See the [test isolation decision](docs/decisions/pri-56-test-isolation.md).

Put API/Postgres tests under `tests/integration/api/`, disposable fixtures under
`tests/integration/fixtures/` and executable Gherkin scenarios under
`tests/acceptance/`. Versioned scenarios describe current behavior; Linear records what
changed and why. Run the same checks locally and in CI. The current synthetic bootstrap
check is documented in [tests/bootstrap](tests/bootstrap/README.md); it does not prove
application behavior.

API unit tests live under `tests/integration/api/unit/` and web tests under
`tests/integration/web/`. Run `npm test --workspace apps/web` and
`node --test tests/ops/staging-candidate.test.mjs tests/ops/staging-smoke.test.mjs`.
The staging verifier lives in `deploy/staging-smoke/`. The final image copies it
to the existing job path as a regular file so both old and new images support
`node src/staging-smoke.mjs`. No job configuration change is required.
Run `node tests/ops/app-boundary.mjs IMAGE` from the repository root with the
local packaged app image to check the job offline and inspect both workspace
packages and the image for test artifacts.

With Node 24, run `npm ci --ignore-scripts` and `env -u API_HOST npm test` from the
repository root. The API tests use ephemeral loopback ports. The startup test runs
the Node entry point directly so the test owns the server process. To verify the npm
command itself, leave `PORT` and `API_HOST` unset, run `npm start --workspace apps/api`,
and request `http://127.0.0.1:3000/health`. Expect HTTP 200 and `{"status":"ok"}`.

Run `npm run test:integration` with a local Docker daemon. The test creates and removes
its own PostgreSQL 17 container with a randomly assigned loopback port. It builds its
database URL from that container and ignores `DATABASE_URL`. The integration command
fails if Docker or the fixture is unavailable. `npm test` works without PostgreSQL.

For API changes, record the local test result in the PR and link the `bootstrap-required`
job run for the exact PR revision, including the results of `Test API health` and
`Test API with disposable PostgreSQL 17`.

Record decisions that change conventions in `docs/decisions/` and update this guide in the
same PR when the convention changes.

## Synthetic API database

Follow the [release migration decision](docs/decisions/pri-40-migration-runner.md).
Append versioned SQL and its SHA-256 manifest entry. Keep applied versions immutable,
test upgrade and previous-image compatibility, and repair committed schema forward.
Destructive changes require a successful isolated restore rehearsal.

Set `DATABASE_URL` to the URL of your disposable PostgreSQL 17 database. Run
`npm run migrate --workspace deploy/database` and then `npm run seed --workspace deploy/database`.
Start the API with `npm start --workspace apps/api`. The migration commits the schema
and version together. The seed can run again without inserting a duplicate sample.

After a migration error, correct the cause and retry. If the schema or version table of
a disposable database was modified manually and its state is uncertain, recreate that
fixture and run migration and seed again. If an interrupted integration run leaves a
container behind, remove only the `principle-api-test-*` container belonging to that run.

`GET /health` reports API liveness. `GET /health/ready` checks the required migration version without reading the sample table. Both readiness
and sample retrieval share a 750 ms per-request
budget for acquiring a database connection and querying it. The PRI-17 `bootstrap-required`
run `48464638228` for revision `8c1f1a9aab475589892ef5155089e061bb400a7e`
measured 751.2 ms for the queued and blocked HTTP request and 3.5 ms for the outage
batch. Set PRI-19's HTTP and Compose probe budgets above the 950 ms integration
assertion ceiling.
