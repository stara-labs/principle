#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
project="principle-test-$(node -p 'require("node:crypto").randomUUID()')"
volume="${project}_data"
export PRINCIPLE_WEB_PORT=0 PRINCIPLE_API_PORT=0
export PRINCIPLE_TEST_PROJECT="$project"
compose=(docker compose --env-file /dev/null -f compose.yml -p "$project")

# Check both namespaces before enabling cleanup or asking Compose to start services.
existing_containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
existing_volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
volume_names=$(docker volume ls --format '{{.Name}}')
if [[ -n "$existing_containers" || -n "$existing_volumes" ]] || grep -Fxq "$volume" <<< "$volume_names"; then
  echo 'Disposable Compose project already exists.' >&2
  exit 1
fi

cleanup() {
  local status=$?
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color || true
  fi
  "${compose[@]}" down --volumes || status=1
  exit "$status"
}
trap cleanup EXIT

"${compose[@]}" config --quiet
"${compose[@]}" up --build --wait --wait-timeout 120

for service in db api web; do
  container=$("${compose[@]}" ps -q "$service")
  [[ -n "$container" ]]
  labels=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' "$container")
  [[ "$labels" == "$project/$service" ]]
  if [[ "$service" == db ]]; then
    mount=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}/{{.Name}}{{end}}{{end}}' "$container")
    [[ "$mount" == "volume/$volume" ]]
  fi
done
volume_labels=$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}/{{index .Labels "com.docker.compose.volume"}}' "$volume")
[[ "$volume_labels" == "$project/data" ]]

export PRINCIPLE_TEST_WEB="http://$("${compose[@]}" port web 5173)"
export PRINCIPLE_TEST_API="http://$("${compose[@]}" port api 3000)"
"${compose[@]}" exec -T api node --test tests/integration/api/readiness.test.js
npm run acceptance
