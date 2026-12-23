# PRI-19 local stack

Docker Compose builds the existing Node 24 workspaces and runs the API against a
project-scoped PostgreSQL 17 volume. A separate tools service waits for PostgreSQL,
applies Prisma migrations, seeds the sample and exits. The API starts after
that service succeeds. The standalone API defaults to `127.0.0.1`. Compose sets `API_HOST=0.0.0.0` inside the API
container. PostgreSQL uses trust authentication on its unpublished internal network,
which it shares with the API.

Nginx serves the built web app on `127.0.0.1:8080` and forwards `/api/` and
`/health/ready` to the API on the web origin. Docker DNS lets Nginx resolve the API
again after container replacement. The Compose health checks cover PostgreSQL TCP,
API readiness, and the web document and proxied readiness. Chromium independently
checks the document, seeded response, and visible fixture. See the startup and browser
procedure in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Rehearsal evidence

The approved plan records that `rehearsal-diff` passed the exact changed-file and Git
whitespace checks. Syntax checks passed for `apps/api/src/server.ts` and
`tests/acceptance/local-stack.test.mjs`. The rehearsal reported no failures. It deferred
`install-workspace` because registry artifacts were unavailable, `api-health` because
it depended on that install, and `compose-runtime` because the isolated rehearsal could
not start the changed stack. These structural results apply to the rehearsal.

## Candidate verification

The supplied CI metadata reports that `bootstrap-required` succeeded in run
`49067252233`, job `150932364858`, observed for PR head
`16b0f03543eb77cced4b499987212603c59cdc6b`. The reported job head matches the PR
head, and the job tested checkout `8310222300835adace0c2de19a4ef23af004f954`.
Exact-revision CI verification remains open pending matching Git tree IDs for those
commits or a successful run with a verified checkout of the exact PR head.

The job reported success for setup and checkout, the synthetic bootstrap fixture
check, Node setup, workspace install, web build and tests, API health, and API tests
with disposable PostgreSQL 17. OpenTofu setup, staging configuration, DNS and HTTPS
validation, and marker build and verification also succeeded. Local stack startup,
Chromium smoke, teardown and cleanup verification, post-job actions, and job
completion succeeded. The local stack diagnostics step was skipped. Runtime logs
remain unavailable in the supplied evidence.

The supplied metadata reports that the PR is no longer a draft and that ruleset
`28342747` on `main` requires the `bootstrap-required` context from integration
`15368`. Whether an intentionally failing PR is blocked and whether this check was
ever the sole blocker on an otherwise eligible PR remain unverified.

| Area | Evidence to record |
| --- | --- |
| Structural and component checks | Changed paths, whitespace and both syntax checks, Node 24 workspace install, API tests with `API_HOST` unset and loopback bind evidence, npm start health with `PORT` and `API_HOST` unset, web tests and build, and disposable PostgreSQL integration. |
| Clean clone and runtime | Run `docker compose up --build --wait --wait-timeout 120` from a fresh clone on the documented defaults, with an unused project name and no available GCP credentials. Record exit status, all three healthy services, image builds, non-root API execution and successful migration and seed, web output and health probes, effective port, mount and network settings, and absence of credential inputs. |
| Probes and Chromium | Record both proxied HTTP 200 JSON responses, Chromium version, document status, same-origin fixture GET and response, and visible heading, key, and label. Repeat after `down` and startup with the retained volume. Recreate only the API and repeat the proxied probes after DNS cache refresh with the existing Nginx container. |
| Missing fixture | In the disposable project remove only the `sample-return` row. Record readiness HTTP 200 and smoke failure at the fixture check. Restore the row with the existing seed and record smoke success. |
| Cleanup | Compare unrelated container, network, and volume IDs before startup and after teardown. Record project label listings for `down` with the volume retained and `down --volumes` with all three listings empty. Use the effective Compose project name. |
| PR checks and enforcement | Establish tree equivalence between the reported PR head and tested checkout and record exact-revision CI evidence for the updated candidate. Exercise a failed smoke and partial startup in disposable CI runs and record the job result, diagnostics and project resource listings. Verify timeout and cancellation behavior separately. Enforcement against an intentionally failing PR and historical sole-blocker status remain open. |

## Review record

The release impact is limited to local development and PR validation. The eight scoped
paths are hand-written changes. Confirm the lockfile diff before recording the count
of generated changes. The PR body should link both work items and record local
results, clean-clone evidence, exact-revision PR checks, and unresolved verification.
[PRI-19](https://linear.app/principle-tax/issue/pri-19/verify-the-one-command-local-stack-from-a-clean-clone) · [PRI-10](https://linear.app/principle-tax/issue/PRI-10/set-up-the-new-repo-and-environments)
