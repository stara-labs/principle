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

## Tests

Put unit and component tests beside their source, API/Postgres tests under
`tests/integration/api/`, and executable Gherkin acceptance scenarios under
`tests/acceptance/`. Versioned scenarios describe current behavior; Linear records what
changed and why. Run the same checks locally and in CI. The current synthetic bootstrap
check is documented in [tests/bootstrap](tests/bootstrap/README.md); it does not prove
application behavior.

With Node 24, run `npm ci --ignore-scripts` and `npm test` from the repository root.
The API tests use ephemeral loopback ports. The startup test runs the Node entry point directly so the test owns the server process. To verify the npm command itself, run
`npm start --workspace apps/api` and request `http://127.0.0.1:3000/health`.
Expect HTTP 200 and `{"status":"ok"}`.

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

Set `DATABASE_URL` to the URL of your disposable PostgreSQL 17 database. Run
`npm run migrate --workspace apps/api` and then `npm run seed --workspace apps/api`.
Start the API with `npm start --workspace apps/api`. The migration commits the schema
and version together. The seed can run again without inserting a duplicate sample.

After a migration error, correct the cause and retry. If the schema or version table of
a disposable database was modified manually and its state is uncertain, recreate that
fixture and run migration and seed again. If an interrupted integration run leaves a
container behind, remove only the `principle-api-test-*` container belonging to that run.

`GET /health` reports API liveness. `GET /health/ready` checks the database schema and
migration version. Both readiness and sample retrieval share a 750 ms per-request
budget for acquiring a database connection and querying it. The PRI-17 `bootstrap-required`
run `48464638228` for revision `8c1f1a9aab475589892ef5155089e061bb400a7e`
measured 751.2 ms for the queued and blocked HTTP request and 3.5 ms for the outage
batch. Set PRI-19's HTTP and Compose probe budgets above the 950 ms integration
assertion ceiling.
