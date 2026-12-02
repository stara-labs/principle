#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
export COMPOSE_FILE=compose.yml
export COMPOSE_PROJECT_NAME="principle-verify-$$-$RANDOM"
export WEB_PORT=0 API_PORT=0

cleanup() {
  local status=$?
  trap - EXIT
  if (( status != 0 )); then
    docker compose logs --no-color >&2 || true
  fi
  if ! docker compose down --volumes; then
    exit 1
  fi
  exit "$status"
}
trap cleanup EXIT

docker compose config --quiet
docker compose up --build --wait
docker compose exec -T api npm run test:integration
npm run test:acceptance
