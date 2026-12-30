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
docker build --platform linux/amd64 --target database-tools -t "$PRI20_APP_IMAGE-tools" .
checked_tools="$(docker image inspect --format '{{.Id}}' "$PRI20_APP_IMAGE-tools")"
checked_image="$(docker image inspect --format '{{.Id}}' "$PRI20_APP_IMAGE")"
restricted_container=""
cleanup() {
  local status=$? remaining
  trap - EXIT
  if [[ -n "$restricted_container" ]]; then
    docker rm -f "$restricted_container" >/dev/null || status=1
  fi
  docker compose --profile packaged-smoke down --volumes || status=1
  if ! remaining="$(project_resources)" || [[ -n "$remaining" ]]; then
    echo 'Could not verify packaged check Compose cleanup.' >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT
docker compose up -d --wait db
docker compose run --rm --no-deps packaged-tools node src/migrate.ts migrate
docker compose --profile packaged-smoke up -d --no-build packaged
address="$(docker compose port packaged 4317)"
origin="http://$address"
sample_url="$origin/api/records/sample-return"

# Wait for the listener only. A retry of /health/ready could hide a cold 503.
wait_for_listener() {
  curl -fsS --max-time 6 --retry 10 --retry-all-errors --retry-delay 1 "$1/health" |
    jq -e '.status == "ok"' >/dev/null
}
check_readiness() {
  curl -fsS --max-time 6 "$1/health/ready" | jq -e '.status == "ok"' >/dev/null
}

echo 'Checking packaged startup with migrations only (no seed).'
wait_for_listener "$origin"
check_readiness "$origin"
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
docker compose run --rm --no-deps packaged-tools node src/migrate.ts seed
curl -fsS --max-time 6 "$sample_url" | jq -e '.key == "sample-return" and .label == "Sample return"' >/dev/null
echo 'Checking readiness with a disposable readiness-only database login.'
database_admin() {
  docker compose exec -T db psql -X -U principle -d principle -v ON_ERROR_STOP=1 "$@"
}
database_admin <<'SQL'
CREATE ROLE principle_readiness_test LOGIN;
GRANT USAGE ON SCHEMA public TO principle_readiness_test;
GRANT SELECT ON public.database_readiness TO principle_readiness_test;
DO $$
BEGIN
  IF has_table_privilege('principle_readiness_test', 'public._prisma_migrations', 'SELECT') THEN
    RAISE EXCEPTION 'Readiness test login unexpectedly has migration history access';
  END IF;
  IF has_table_privilege('principle_readiness_test', 'public.synthetic_records', 'SELECT') THEN
    RAISE EXCEPTION 'Readiness test login unexpectedly has demo read access';
  END IF;
END
$$;
SQL
restricted_container="$(docker compose run -d --no-deps --publish 127.0.0.1::4317 \
  -e DATABASE_URL=postgresql://principle_readiness_test@db:5432/principle packaged)"
[[ "$(docker inspect --format '{{.Image}}' "$restricted_container")" == "$checked_image" ]]
restricted_address="$(docker port "$restricted_container" 4317/tcp)"
restricted_origin="http://$restricted_address"
expect_status() {
  local expected="$1" path="$2" actual
  actual="$(curl -sS --max-time 6 -o /dev/null -w '%{http_code}' "$restricted_origin$path")"
  if [[ "$actual" != "$expected" ]]; then
    printf 'Expected HTTP %s for %s; got %s.\n' "$expected" "$path" "$actual" >&2
    return 1
  fi
}
wait_for_listener "$restricted_origin"
check_readiness "$restricted_origin"
expect_status 503 /api/records/sample-return
database_admin -c 'DELETE FROM public.database_readiness WHERE id = 1'
expect_status 503 /health/ready
expect_status 200 /health
database_admin -c 'INSERT INTO public.database_readiness (id) VALUES (1)'
check_readiness "$restricted_origin"
docker compose stop db
expect_status 503 /health/ready
expect_status 200 /health

running="$(docker inspect --format '{{.Image}}' "$(docker compose ps -q packaged)")"
[[ "$running" == "$checked_image" ]]
# The publisher saves this tag after this check. Require it to still name the checked image.
[[ "$checked_image" == "$(docker image inspect --format '{{.Id}}' "$PRI20_APP_IMAGE")" ]]
[[ "$checked_tools" == "$(docker image inspect --format '{{.Id}}' "$PRI20_APP_IMAGE-tools")" ]]
