# PRI-98 · Developing with Prisma

Start with [the model](../../deploy/database/prisma/schema.prisma) for fields,
types, relations and indexes. Follow its `@@map` and `@@schema` to find the
PostgreSQL object in the [migration history](../../deploy/database/prisma/migrations/).
Use the [ERD](../engineering/database.md) to check both ends of a relationship.

John chose a fresh development database before production launch. The previous
ledger, staged profiles and automatic history adoption have been retired. No
old data is imported. This decision covers the first development rebuild only.

## Make a change

Use Node 24 and a disposable PostgreSQL 17 cluster. A clean
[Compose project](../engineering/testing.md#local-stack) demonstrates the app
without exposing a database port. For interactive schema work use your own
isolated local cluster, set `DATABASE_URL` privately to an empty database and
initialize [local roles](../../deploy/database/local-roles.sql) once as the
local cluster administrator. Prisma development commands need a shadow
database. Never give the deployed migration account those development rights.

1. Run `npm ci --ignore-scripts`, then `npm run db:generate`. Apply the
   existing history with `npm run db:migrate`. `npm run db:status` lists
   pending names and fails on pending or inconsistent history.
2. Edit a model. For example, add an optional field to `SyntheticRecord`.
   Run `npm run db:new -- --name add_record_description`. Inspect the new
   `migration.sql`, especially any drops, inferred renames and scope changes.
   The command creates the proposed migration after reconciling development
   history. Stop on a reset prompt and check the target.
3. Keep the change focused. Review generated constraints, apply schema-owner
   roles explicitly where required and group atomic changes in a transaction.
   PostgreSQL checks, triggers, protected routines and minimum grants need
   reviewed SQL. Keep these close to the change. Avoid dumping a whole schema
   into a new migration.
4. Regenerate the client. Run `npm run db:erd` on a local Docker daemon.
   It deploys from zero in isolation and refreshes the diagrams and fingerprints
   for columns, constraints, indexes, triggers, routines and cross-owner grants. Inspect the resulting
   diff against the migration. Never generate expectations from a shared system.
5. Run `npm run db:migrate`, `npm run db:status` and the affected application
   tests. Run `npm run db:seed` only to add the synthetic sample. Use
   `npm run db:studio` only with a disposable local database. Commit the model,
   new history, catalog, guides and behavior tests together. Generated clients
   belong in build output.

## How the code fits together

| Responsibility | Entry point | What to review |
| --- | --- | --- |
| Ordinary data access | [Record repository](../../apps/api/src/database/records.repository.ts) | Generated Prisma Client, explicit selectors, typed results, bounded connection |
| Firm and session actions | [API repositories](../../apps/api/src/database/) | A named method binds values to a reviewed PostgreSQL operation. The database rechecks authority under lock and commits required evidence atomically. |
| Operator requests | [Operator repositories](../../apps/operator/server/database/) | The separate operator service uses narrow function grants and checks effective permissions at startup. |
| Private release | [Tools entry point](../../deploy/database/src/migrate.ts) | The migration identity performs Prisma Migrate deploy through a private connection. The separate seed command uses the generated client. |
| Runtime contract | [Release checks](../../deploy/database/checks/) | The job verifies the packaged migration checksums, catalog and effective permissions. Readiness reads a sentinel. Services have no need to inspect migration history. |

Keep routine calls parameterized and outside TypeScript. A generated model does
not confer permission to perform direct writes. Do not turn on table access
for queries that depend on a protected database function.

## Tooling and deployment boundary

Build `database-tools` separately. The customer image has the generated client
and the operator image contains only its permitted operations. Neither carries
the migration CLI. Both manual and automatic candidate checks require the
approved `STAGING_PRISMA_DIGEST`, `STAGING_PRISMA_INSTANCE` and
`STAGING_PRISMA_MIGRATION_SECRET_VERSION`. The job runs
`node src/migrate.ts migrate && node src/migrate.ts seed` on synthetic staging.
Use the migration command alone for a seed-free deployment. The CLI shares
the private connector through a process-local Unix socket. A job must supply
its approved instance and restricted database identity.

Pause and drain releases before merging the incompatible change. Maintain
[one restricted cutover receipt](../../infra/staging-app/private-db-bootstrap.md#one-private-cutover-receipt)
during [the initial rebuild](../../infra/staging-app/private-db-bootstrap.md#approve-the-development-rebuild).
A fresh database on the old instance can still have colliding cluster roles.
Approve the exact private target and recovery plan first. Confirm no data,
holds or identity bindings need preservation. Verify the new role baseline,
deploy as the migrator, remove temporary owner rights even after failure,
then repeat status and the app checks. Operator access and credentials need
separate authorization. Do not retire the original target until recovery and
the replacement have been verified.

**PRI-99 update.** The procedure above covers the initial rebuild. After
successful installation and cleanup, [configure migration access once](../../infra/staging-app/private-db-bootstrap.md#configure-migration-access-once).
The [repeatable migration standard](../engineering/standards.md#repeatable-migrations)
supersedes temporary grant windows for later upgrades, including migration 21.

### Updating Prisma

Upgrade the client, adapter and CLI together. Prisma 7.10.1 pins two
dependencies below their patched releases. The [workspace](../../package.json)
limits overrides to this CLI and config version for
[effect](https://github.com/advisories/GHSA-7589-6fvf-x4pw) and
[mysql2](https://github.com/advisories/GHSA-f763-mv98-7rv9). PostgreSQL
is the only application database. Remove each override when upstream
ships a fixed version. Recheck the lockfile, isolated service install,
client generation, migration creation and packaged deploy on upgrade.

## Changes and recovery

Once this history is in use, ship forward repairs in new migrations. Expand
before contracting. Prove old and new app compatibility for subsequent changes.
The pre-Prisma service expects an incompatible ledger. Its recovery requires
the prior database, service and valid credentials together. Never direct it to the new schema.

Stop on checksum, catalog, privilege or incomplete migration errors. Inspect
restricted evidence with the database owner. After a transactional failure,
verify actual objects and the failed Prisma row before an approved
[Prisma recovery](https://www.prisma.io/docs/orm/prisma-migrate/workflows/patching-and-hotfixing).
If the first migration fails, the wrapper holds even after a rolled-back
first attempt because no completed baseline exists. Rehearse recovery on
a separately approved empty target or have the database owner supervise
native Prisma recovery before verifying status. Do not manually delete ledger rows or mark work applied without evidence.
For destructive changes require the [restore rehearsal](../engineering/preproduction.md#back-up-and-restore)
and hold verification first. Keep traffic and delivery stopped on uncertainty.

## Disposable proof

Run `npm run db:validate`, `npm run check`, `npm run db:erd:check` and
[application tests](../engineering/testing.md). Schema comparison uses the
owner of the isolated fixture for full visibility. On shared infrastructure
the job checks catalog metadata without reading protected rows. The
[packaged release test](../../tests/ops/migration-runner.test.sh) and
[onboarding proof](../../tests/ops/staging-onboarding.test.sh) exercise the
real job command, repeat deployment, concurrent requests, transaction failure,
temporary authority removal and drift. CI repeats the same compatible app by default. A
different previous image requires an explicit `ROLLBACK_APP_IMAGE` rehearsal.
The private cloud connection, real
restore, live release and user acceptance each require independent evidence.
