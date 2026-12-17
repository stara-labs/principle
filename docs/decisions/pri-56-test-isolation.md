# PRI-56 — Keep test code outside application paths

Tests and their supporting tools, SQL, fake delivery sinks and data belong under
`tests/`. A disposable exercise can resemble a real operator command. Keeping it
outside application directories makes its purpose clear and prevents a broader
source copy from accidentally shipping it.

Only test entry points may load these fixtures. Application imports, startup,
production migrations, packages and runtime images must exclude them. Explicitly
authorized demo and seed tooling has its own environment and entry point and
must remain independent of test fixtures.

For example, `npm run test:integration` loads the [operator fixtures](../../tests/integration/fixtures/operator/README.md)
into disposable PostgreSQL. When changing packaging, inspect the resulting
image for fixture files as well as running the [integration checks](../../CONTRIBUTING.md#tests).
