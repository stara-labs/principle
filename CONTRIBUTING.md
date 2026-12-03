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

## Local application

Install Docker with the Compose v2 plugin (including `up --wait`). From the root of a fresh
clone run:

```sh
docker compose up --build --wait
```

Open `http://localhost:5173` to view the synthetic record. The API exposes records at
`http://localhost:3000/api/records` and readiness at `http://localhost:3000/ready`.
The API applies migrations and inserts the synthetic seed during initial startup. Compose
keeps data across restarts in its project volume. Use `docker compose down --volumes` to
remove the local stack and its disposable data. Startup requires no GCP credentials.

The local and CI database uses PostgreSQL 16 on an internal Compose network. The staging
application slice should select PostgreSQL 16 for its database, run the same migrations
through the release workflow, and use the same schema-dependent API readiness endpoint.

With Node.js 22 and npm installed, run `npm ci` and `npm run check` from the repository root.
For Compose verification, install the Playwright Chromium browser and its OS dependencies
with `npm exec -- playwright install --with-deps chromium` on CI Linux. On a supported
workstation with browser dependencies installed, use `npm exec -- playwright install chromium`.
Run `npm run verify:compose` to exercise a separate disposable stack with dynamically assigned
ports. The verifier exercises API readiness, browser rendering, and persistence across a full
stop and start, and removes its Compose volume on exit.

Record Compose and app check evidence for the exact PR revision in
[PRI-10](https://linear.app/principle-tax/issue/PRI-10/set-up-the-new-repo-and-environments).
Use `release:none` for this slice. Record the failed app-only and corrected revisions with
their `bootstrap-required` results and GitHub merge eligibility when available.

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
