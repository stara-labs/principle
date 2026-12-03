#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
export COMPOSE_FILE=compose.yml
export COMPOSE_PROJECT_NAME="principle-verify-$$-$RANDOM"
export WEB_PORT=0 API_PORT=0

db_volume="${COMPOSE_PROJECT_NAME}_db-data"
existing_volume=$(docker volume ls --quiet --filter "name=^${db_volume}$")
existing_containers=$(docker ps --all --quiet --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME}")
if [[ -n "$existing_volume" || -n "$existing_containers" ]]; then
  echo "Compose verification project already has a database volume or containers" >&2
  exit 1
fi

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
db_container=$(docker compose ps -q db)
test -n "$db_container"
PRINCIPLE_VERIFY_PROJECT="$COMPOSE_PROJECT_NAME" \
  PRINCIPLE_VERIFY_DB_CONTAINER="$db_container" npm run test:acceptance
