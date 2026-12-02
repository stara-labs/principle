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

Record decisions that change conventions in `docs/decisions/` and update this guide in the
same PR when the convention changes.

## Local application (PRI-10)

With Docker and Docker Compose, run the following from a fresh clone.

```sh
docker compose up --build --wait
```

Run `docker compose port app 8080` and open the printed loopback address in your
browser. The application applies the initial migration and inserts one synthetic
example at startup. The web page reads it through `/api/examples`. The named
database volume retains data across restarts. `docker compose down --volumes`
removes the local project's containers and data. Keep the Compose project name
unique if running multiple checkouts.

Local Postgres uses major version 17. When the later staging slice provisions
a database, configure it for Postgres 17 and verify version parity before
running the application's migrations there.

With Node 24, npm, Docker Compose, and Chrome installed, run the same application
checks as the PR gate. Set `CHROME_BIN` if Chrome is installed in a nonstandard
location.

```sh
npm ci --ignore-scripts
npm run check:app
npm run check:compose
```

The Compose check creates a unique project with a fresh volume and a loopback
port, then removes that project and volume on exit. Its [PRI-10 scenario](tests/acceptance/local-app.feature)
checks the API fixture, renders it in Chrome, observes HTTP 503 from readiness
with Postgres stopped, and checks the fixture count after restart.
Link PRI-10 and the `bootstrap-required` check evidence in the PR.
