#!/usr/bin/env bash
# Local build and OCI readback fixture for staging-app-release.test.sh.
set -euo pipefail
if [[ "$1" == build ]]; then
  [[ "$2 $3 $4" == '--target database-tools --label' ]]
  [[ "$5" =~ ^tax[.]principle[.]migration-source=[a-f0-9]{64}$ ]]
  [[ "$6 $7 $8" == '-t principle-database-tools:checked -' ]]
  tar tf - > "$FIXTURE/migration-inputs"
  printf '%s\n' "${5#*=}" > "$FIXTURE/migration-label"
  exit 0
fi
[[ "$1 $2 $3 $4" == 'buildx imagetools inspect --format' ]]
[[ "$5" == '{{json .Image}}' && "$6" == "$MIGRATION_DIGEST" ]]
jq -e '.credHelpers["us-central1-docker.pkg.dev"] == "gcloud"' "$DOCKER_CONFIG/config.json" >/dev/null
label="$(cat "$FIXTURE/migration-label")"
arch=amd64
case "${FIXTURE_SOURCE:-matched}" in
  missing) echo '{"architecture":"amd64","os":"linux"}'; exit 0;;
  stale) label="$(printf '%064d' 2)";;
  other-platform) arch=arm64;;
  empty) exit 0;;
esac
jq -nc --arg sourceHash "$label" --arg arch "$arch" '
  {architecture:$arch,os:"linux",config:{Labels:{"tax.principle.migration-source":$sourceHash}}}'
# Even valid metadata must not be trusted if its readback failed.
if [[ "${FIXTURE_SOURCE:-matched}" == failed ]]; then exit 1; fi
