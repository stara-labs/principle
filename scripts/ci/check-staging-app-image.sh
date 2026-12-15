#!/usr/bin/env bash
set -euo pipefail
: "${PRI20_APP_IMAGE:?}" "${COMPOSE_PROJECT_NAME:?}"
filter="label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
project_resources() {
  docker container ls --all --quiet --filter "$filter" &&
    docker network ls --quiet --filter "$filter" &&
    docker volume ls --quiet --filter "$filter"
}
if ! existing="$(project_resources)" || [[ -n "$existing" ]]; then
  echo 'The packaged check requires a new disposable Compose project.' >&2
  exit 1
fi

docker build --platform linux/amd64 -t "$PRI20_APP_IMAGE" .
checked_image="$(docker image inspect --format '{{.Id}}' "$PRI20_APP_IMAGE")"
cleanup() {
  local status=$? remaining
  trap - EXIT
  docker compose --profile packaged-smoke down --volumes || status=1
  if ! remaining="$(project_resources)" || [[ -n "$remaining" ]]; then
    echo 'Could not verify packaged check Compose cleanup.' >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT
docker compose up -d --wait db
docker compose run --rm --no-deps packaged node src/migrate.ts migrate
docker compose --profile packaged-smoke up -d --no-build packaged
address="$(docker compose port packaged 4317)"
origin="http://$address"
sample_url="$origin/api/records/sample-return"

echo 'Checking packaged startup with migrations only (no seed).'
curl -fsS --max-time 6 --retry 10 --retry-all-errors --retry-delay 1 "$origin/health/ready" | jq -e '.status == "ok"' >/dev/null
curl -fsS --max-time 6 "$origin/" | grep -q 'id="root"'
sample_status="$(curl -sS --max-time 6 -o /dev/null -w '%{http_code}' "$sample_url")"
if [[ "$sample_status" != 404 ]]; then
  echo "Expected HTTP 404 for an absent sample before seeding; got $sample_status." >&2
  exit 1
fi
record_count="$(docker compose exec -T db psql -X -U principle -d principle -At -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM public.synthetic_records')"
if [[ "$record_count" != 0 ]]; then
  echo 'Expected zero synthetic rows after migration and startup.' >&2
  exit 1
fi

echo 'Checking the same image after the explicit disposable demo seed.'
docker compose run --rm --no-deps packaged node src/migrate.ts seed
curl -fsS --max-time 6 "$sample_url" | jq -e '.key == "sample-return" and .label == "Sample return"' >/dev/null
running="$(docker inspect --format '{{.Image}}' "$(docker compose ps -q packaged)")"
[[ "$running" == "$checked_image" ]]
# The publisher saves this tag after this check. Require it to still name the checked image.
[[ "$checked_image" == "$(docker image inspect --format '{{.Id}}' "$PRI20_APP_IMAGE")" ]]
