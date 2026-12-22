# PRI-40 PostgreSQL release migrations

Use node-pg-migrate with reviewed, ordered plain SQL. The existing separate
Cloud Run migration job runs `node src/migrate.ts migrate` with the candidate
image digest and migration-only login through the private Cloud SQL connector.
[Candidate verification](../../scripts/ci/verify-staging-app-candidate.sh)
waits for job success before candidate checks and traffic promotion. Protected
synthetic staging still explicitly chains the separate seed command after a
successful migration. The packaged service starts only the server. Do not
include the staging seed in a production job.

## Tooling and deployment boundary

The `deploy/database` workspace owns the CLI, runner, SQL, demo seed and
node-pg-migrate dependency. It reuses the existing private connection factory.
The server has no migration import. Use `npm run migrate --workspace deploy/database`
for a disposable database. Only synthetic environments may run the separate
`npm run seed --workspace deploy/database` command.

The standalone Docker target `database-tools` contains no server or web
bundle. Its default command migrates without seeding. Staging still uses one
checked digest for the service, migration job and smoke job. The release
updates the job image only. An image-only symlink preserves the existing
working directory and the job's exact override
`node src/migrate.ts migrate && node src/migrate.ts seed`. This works with
both the previous and revised images. No job change is required to land this
move. Local Compose uses the deployment CLI directly.

Only the separate tooling target includes the [003 installation file and nine
inputs](../../deploy/database/migrations/003-staff-invitations/). Each input also
runs in a standalone disposable exercise. The loader checks the ordered list,
removes only the outer transaction wrappers and verifies the expanded digest
before execution. Treat every input as immutable. The shared image contains
the CLI, manifest and checks for history, but only 001 and 002 SQL. It refuses
`migrate-staff` and databases already at 003. The tooling image requires an
explicit `node src/migrate.ts migrate-staff` to install 003 and can subsequently
verify it with ordinary `migrate`. See the [disposable role and rollback
contract](../../tests/integration/api/PRI-40.md#deployment-boundary).

Keep the link until a separately reviewed release contract verifies and
publishes a dedicated tool digest and switches the migration job independently
of the app and smoke digest. Verify both old and new job/image pairings on a
disposable database before changing that contract. Retain the old command
and image together as the fallback until the rollback window closes.

## Adoption and compatibility

- The outer transaction owns the original advisory lock, including during
  initial creation. Use the same connected client throughout. The custom
  loader turns off the library's inner transactions and second lock to keep
  adoption, SQL, history and postconditions inside that single transaction.
- A clean dedicated public schema runs 001. A legacy database must match
  the original tables, owners, columns, constraints and single version 1.
  In staging, verify the dedicated migrator and effective runtime read-only
  access to both tables, including column privileges, before and after adoption.
  Reject unexpected runtime access to the new ledger or sequence.
  Only then may the library mark precisely 001 applied without executing it.
  This verifies the resulting schema. The old ledger cannot attest to the
  historical bytes. Preserve the original file and its pinned SHA-256.
  Keep [001 adoption tests](../../tests/ops/migration-runner.test.sh)
  while any supported upgrade or restore can start from a legacy database.
  Clean installs, ledger checks and rollback still need coverage afterward.
- Migration 002 fixes the compatibility ledger at version 1. The prior app
  can still probe readiness and read records. The marker prevents treating
  a missing new history table as a legacy installation. Migration history
  names bind ordered SQL filenames and SHA-256 digests. The migrator removes
  the staging default runtime read grant on history before commit.
- Reject unknown or partial history, changed files and unexpected schema.
  Investigate drift with the database owner. Never delete history, fake
  another baseline or edit applied SQL to get through a release.

## Changes and recovery

Append a numbered SQL file, its digest in `deploy/database/src/migration-runner.ts`
and its image allowlist entry. Extend the catalog checks for each supported
starting and ending version. Keep SQL transaction-safe and schema-qualified.
Do not use transaction control, down scripts, embedded seeds, application
fixtures or private definitions. Explicitly restrict any new object before
commit given the staging default privileges. Review migration login authority
and runtime access separately.

Expand first. Prove the prior image still works after the change, deploy the
reader, then retire old readers before contracting. If migration fails, stop
promotion, inspect committed history and retry only after correcting the cause.
If later smoke fails, keep or restore the last compatible image. Repair committed
schema with a new forward version. A destructive change requires a verified
backup and a successful isolated restore rehearsal before approval. Record the
restore point, timing, integrity and row checks, application readback, rollback
owner and recovery decision. Stop if the rehearsal or compatibility check fails.

## Disposable proof

Run `npm run test:integration` and the packaged checks below with Docker and
unique local tags. For the optional legacy adoption check use the last pre-runner
image. A current main image already has 002 and cannot produce a 001 fixture. Only use trusted local images. Both jobs share the private
loopback of a fresh PostgreSQL 17 container. No cloud connection is needed.

```sh
git archive 4426ed8886537322ef08bbad177be2815f25d33e | docker build --platform linux/amd64 -t principle-prior:local -
export PRI20_APP_IMAGE=principle-candidate:local
COMPOSE_PROJECT_NAME=principle-migration-local bash scripts/ci/check-staging-app-image.sh
export DATABASE_TOOLS_IMAGE="$PRI20_APP_IMAGE-tools"
docker build --target database-tools -t "$DATABASE_TOOLS_IMAGE" .
PREVIOUS_APP_IMAGE=principle-prior:local bash tests/ops/migration-runner.test.sh
```

With no previous image supplied, CI constructs the original 001 schema and
runs the candidate service for readback. The lock fixture waits until PostgreSQL
reports two migration clients blocked on the legacy advisory key. The previous-image check additionally
uses the earlier job for setup and earlier runtime for HTTP verification.
