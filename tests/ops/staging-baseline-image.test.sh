#!/usr/bin/env bash
# Inspect the final images without a database, credentials or network.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${BASELINE_IMAGE:?set the locally built staging-baseline image}"
: "${DATABASE_TOOLS_IMAGE:?set the locally built database-tools image}"
: "${PRI20_APP_IMAGE:?set the locally built app image}"
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
offline=(docker run --rm --network none --pull never)
fail() { echo "Staging baseline image check failed: $1" >&2; exit 1; }

check_payload() {
  cat > "$work/expected" <<'FILES'
./deploy/database/migrations/001-synthetic-records.sql
./deploy/database/migrations/002-readiness-bridge.sql
./scripts/database/staging/access.sql
./scripts/database/staging/checker.ts
./scripts/database/staging/cloud.ts
./scripts/database/staging/job.ts
./scripts/database/staging/package.json
./scripts/database/staging/passfile.ts
./scripts/database/staging/roles.sql
FILES
  "${offline[@]}" --entrypoint sh "$BASELINE_IMAGE" -ec '
    cd /app
    find . -path ./node_modules -prune -o ! -type d -print
  ' | LC_ALL=C sort > "$work/actual" || fail 'inspect job files'
  cmp -s "$work/expected" "$work/actual" || fail 'only the checker and approved SQL may ship'

  "${offline[@]}" --entrypoint sh "$BASELINE_IMAGE" -ec '
    cd /app/node_modules
    for package in kysely node-pg-migrate typescript react; do
      test ! -e "$package"
    done
  ' || fail 'unexpected app, development or migration dependencies'

  # Check actual bytes, including the migration inputs used by the ledger check.
  xargs shasum -a 256 < "$work/expected" > "$work/source-hashes"
  "${offline[@]}" -i --entrypoint sh "$BASELINE_IMAGE" -ec 'cd /app && xargs sha256sum' \
    < "$work/expected" > "$work/image-hashes" || fail 'read files as job user'
  cmp -s "$work/source-hashes" "$work/image-hashes" || fail 'job files differ from source'
}

check_entrypoint() {
  local command defaults status=0
  command=$(docker image inspect --format '{{json .Config.Entrypoint}}' "$BASELINE_IMAGE")
  [[ "$command" == '["node","/app/scripts/database/staging/job.ts"]' ]] || fail 'job entrypoint'
  defaults=$(docker image inspect --format '{{json .Config.Cmd}}' "$BASELINE_IMAGE")
  [[ "$defaults" == null || "$defaults" == '[]' ]] || fail 'unexpected job arguments'
  "${offline[@]}" --entrypoint node "$BASELINE_IMAGE" -e 'if (process.getuid() === 0) process.exit(1)' ||
    fail 'job must run without root privileges'

  # Exercise the unmodified command. A missing module or a Docker error must not pass.
  "${offline[@]}" "$BASELINE_IMAGE" > "$work/stdout" 2> "$work/stderr" || status=$?
  [[ "$status" == 1 ]] || fail 'unconfigured job exit status'
  [[ ! -s "$work/stdout" ]] || fail 'unconfigured job wrote to stdout'
  printf 'Staging 002 job held at configuration.\n' > "$work/message"
  cmp -s "$work/message" "$work/stderr" || fail 'bounded configuration diagnostic'
}

check_exclusion() {
  local label=$1 image=$2
  "${offline[@]}" --entrypoint sh "$image" -ec 'test ! -e /app/scripts/database/staging' ||
    fail "$label contains the baseline job"
}

check_payload
check_entrypoint
check_exclusion 'customer image' "$PRI20_APP_IMAGE"
check_exclusion 'database tools image' "$DATABASE_TOOLS_IMAGE"
echo 'Staging baseline image isolation and offline entrypoint passed.'
