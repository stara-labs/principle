# PRI-19 local stack

Docker Compose builds the existing Node 24 workspaces and runs the API against a
project-scoped PostgreSQL 17 volume. The API waits for PostgreSQL over TCP, runs the
existing migration and seed in order, and starts only after both succeed. The
standalone API defaults to `127.0.0.1`. Compose sets `API_HOST=0.0.0.0` inside the API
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

The review reports a successful CI run for commit
`125248eaa9cbe6e11fd97879dfbdda0a2a5c6dbe`. The supplied check metadata lists a reused
`fresh-clone-compose` receipt (`48cc6124-8cda-4a85-a15a-121efafee61d`, sequence 14).
The workflow link and individual step outcomes remain to be corroborated. The reported
success applies to the reviewed commit. The remaining evidence is listed below.

| Area | Evidence to record |
| --- | --- |
| Structural and component checks | Changed paths, whitespace and both syntax checks, Node 24 workspace install, API tests with `API_HOST` unset and loopback bind evidence, npm start health with `PORT` and `API_HOST` unset, web tests and build, and disposable PostgreSQL integration. |
| Clean clone and runtime | Run `docker compose up --build --wait --wait-timeout 120` from a fresh clone on the documented defaults, with an unused project name and no available GCP credentials. Record exit status, all three healthy services, image builds, non-root API execution and successful migration and seed, web output and health probes, effective port, mount and network settings, and absence of credential inputs. |
| Probes and Chromium | Record both proxied HTTP 200 JSON responses, Chromium version, document status, same-origin fixture GET and response, and visible heading, key, and label. Repeat after `down` and startup with the retained volume. Recreate only the API and repeat the proxied probes after DNS cache refresh with the existing Nginx container. |
| Missing fixture | In the disposable project remove only the `sample-return` row. Record readiness HTTP 200 and smoke failure at the fixture check. Restore the row with the existing seed and record smoke success. |
| Cleanup | Compare unrelated container, network, and volume IDs before startup and after teardown. Record project label listings for `down` with the volume retained and `down --volumes` with all three listings empty. Use the effective Compose project name. |
| PR checks and enforcement | Link the exact draft PR revision's `bootstrap-required` run with existing checks, startup, Chromium and cleanup results. Exercise a failed smoke and partial startup in disposable CI runs and record the job result, diagnostics and project resource listings. Check timeout and cancellation behavior separately. Inspect the effective rules for `main` and verify the required check context. Record any unavailable evidence and keep enforcement open until confirmed. |

## Review record

The release impact is limited to local development and PR validation. The eight scoped
paths are hand-written changes. Confirm the lockfile diff before recording the count
of generated changes. In the draft PR body, link both work items and record local
results, clean-clone evidence, exact-revision PR checks, and unresolved verification.
The draft PR and required-check confirmation are pending.
[PRI-19](https://linear.app/principle-tax/issue/pri-19/verify-the-one-command-local-stack-from-a-clean-clone) · [PRI-10](https://linear.app/principle-tax/issue/PRI-10/set-up-the-new-repo-and-environments)
