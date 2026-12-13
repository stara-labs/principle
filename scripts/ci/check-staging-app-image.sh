#!/usr/bin/env bash
set -euo pipefail
: "${PRI20_APP_IMAGE:?}" "${COMPOSE_PROJECT_NAME:?}"
docker build --platform linux/amd64 -t "$PRI20_APP_IMAGE" .
cleanup() {
  docker compose --profile packaged-smoke down --volumes
}
trap cleanup EXIT
docker compose up -d --wait db
docker compose run --rm --no-deps packaged sh -c 'node src/migrate.ts migrate && node src/migrate.ts seed'
docker compose --profile packaged-smoke up -d --no-build packaged
address="$(docker compose port packaged 4317)"
origin="http://$address"
curl -fsS --max-time 6 --retry 10 --retry-all-errors --retry-delay 1 "$origin/health/ready" | jq -e '.status == "ok"' >/dev/null
curl -fsS --max-time 6 "$origin/api/records/sample-return" | jq -e '.key == "sample-return" and .label == "Sample return"' >/dev/null
curl -fsS --max-time 6 "$origin/" | grep -q 'id="root"'
# Don't publish any other local image under this tag after the container check.
running="$(docker inspect --format '{{.Image}}' "$(docker compose ps -q packaged)")"
[[ "$running" == "$(docker image inspect --format '{{.Id}}' "$PRI20_APP_IMAGE")" ]]
