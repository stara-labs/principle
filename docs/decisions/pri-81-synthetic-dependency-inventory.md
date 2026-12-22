# PRI-81: Synthetic dependency inventory

The 0.1.0 pilot is still limited to the data and access authorized in PRI-26 and
PRI-42. This inventory does not authorize real client data or establish that the
app is ready for production. Keep test fixtures and the protected staging demo
working until their replacements have independent release evidence.

| Surface | Current dependency | Production work still needed |
| --- | --- | --- |
| Web entry and previews | `apps/web/index.html`, `App.tsx` and `ShellPreview.tsx` render sample content. CPA and client preview URLs are hard-coded audience views, not authorization. Node and local nginx deliberately serve those URLs. | Replace the home sample with a genuine, authenticated workspace and empty states. Ship no demo routes or data as production app entry points; test direct links, reloads, and absence of bundled demo content. |
| API and readiness | `apps/api/src/server.ts` exposes `/api/records/sample-return`. Readiness currently calls the same database method; its query references the demo table but does not require a populated row. | Separate schema/readiness checks from demo retrieval before removing the demo table. Add session, organization and office checks for real APIs; enforce them on the server. Do not turn a preview URL or IAP access into product authorization. |
| Schema and seed | `001-synthetic-records.sql` creates the demo table; the separate `seed` action in `migrate.ts` adds the sample. The Dockerfile's local API target runs both; the packaged app target starts only the server. | Keep migration history intact. Separate demo tools from production jobs and runtime packaging; verify production release credentials and commands cannot seed it. |
| Staging release and checks | `infra/staging-app/main.tf` explicitly migrates and seeds protected staging. The private staging HTTP smoke checks the sample; edge scripts check the protected route. | Keep the staging demo explicit. Use readiness and non-client service checks on production; separate any production migration job from demo seeds. The PRI-81 check does not change deployed commands. |
| Tests and marker | Integration, browser and role tests use disposable fixtures. The marker image is retired. | Under PRI-89, replace sample-specific assertions when the app and smoke checks stop using the sample. Preserve unseeded startup and protected-route coverage. Track [marker resources](pri-77-staging-edge-closeout.md) separately. |

## What the packaged check proves

The PR check and the staging image publisher use the same script. On fresh
PostgreSQL, it applies schema migrations, starts the packaged image, checks
readiness and the served HTML, confirms the sample endpoint returns 404, and
verifies zero demo rows in PostgreSQL. Only then does it seed the disposable
database and verify the existing sample response from the same image. The
isolated Compose containers, networks and volumes are removed and checked on
exit. No cloud credentials or production data are needed.

This is **unseeded startup evidence**, not proof that the production UI is
demo-free. The unseeded web check verifies HTML delivery, not its rendered
content. For a live-data release, separately prove production does not ship
demo routes or seed jobs, authorization boundaries hold, and operational
recovery is tested. Vault ownership and transfers remain in PRI-50.
