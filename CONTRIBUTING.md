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

## Local application

Install Docker Engine with the Compose v2 plugin, or Docker Desktop, and start the Docker daemon.
From a fresh clone with local ports 5173 and 3000 available, run:

```sh
docker compose up --build --wait
```

Open <http://127.0.0.1:5173> to see the synthetic record. The API exposes the same
record at <http://127.0.0.1:3000/api/records/sample-return> and reports database
readiness at <http://127.0.0.1:3000/health/ready>. Startup applies the database
migration and inserts the synthetic records. The local PostgreSQL 17 instance uses
trust authentication on the private Compose network and has no published port. Local
startup requires no GCP credentials.

`docker compose down` stops the stack and preserves local data. `docker compose down --volumes`
also erases the disposable database for this Compose project.

The later staging application slice should use PostgreSQL major 17 and check the same API
readiness endpoint against the migrated staging database. The endpoint returns HTTP 200
when the application schema is queryable and the initial migration is recorded, and
HTTP 503 when the database is unreachable or the application schema is missing.

## Tests

Put unit and component tests beside their source, API/Postgres tests under
`tests/integration/api/`, and executable Gherkin acceptance scenarios under
`tests/acceptance/`. Versioned scenarios describe current behavior; Linear records what
changed and why. Run the same checks locally and in CI. The current synthetic bootstrap
check is documented in [tests/bootstrap](tests/bootstrap/README.md); it does not prove
application behavior.

Install Node.js 24 and use the npm version bundled with it. The `bootstrap-required` job
runs the same application and Compose entry points as developers run locally:

```sh
npm ci
npm run check
npx --no-install playwright install chromium
npm run check:compose
```

On Linux, install Playwright's Chromium system dependencies as needed. The Compose
verifier uses a unique project and dynamically assigned loopback ports. It validates
project ownership before integration, checks an empty-schema PostgreSQL fixture read-only,
and removes the test project's containers and volume when it exits.

Link application check evidence and the corresponding PR to
[PRI-10](https://linear.app/principle-tax/issue/PRI-10/set-up-the-new-repo-and-environments).
Record the app-only failure and corrected success with their exact head SHAs and Actions
runs when verifying the required GitHub gate.

Record decisions that change conventions in `docs/decisions/` and update this guide in the
same PR when the convention changes.
