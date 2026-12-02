#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

# Reserve a unique project identity for containers, the network and the database volume.
project_dir="$(mktemp -d "${TMPDIR:-/tmp}/pri10.XXXXXXXX")"
project="pri10-$(basename "$project_dir" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')"
compose=(docker compose -f compose.yml -p "$project")
cleanup() {
  local status=$?
  trap - EXIT
  if ! "${compose[@]}" down --volumes --rmi local; then
    status=1
  fi
  rmdir "$project_dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"${compose[@]}" up --build -d --wait --wait-timeout 60
address="$("${compose[@]}" port app 8080)"
PRI10_APP_URL="http://$address" PRI10_COMPOSE_PROJECT="$project" \
  ./node_modules/.bin/cucumber-js --import tests/acceptance/local-app.steps.mjs \
  tests/acceptance/local-app.feature
