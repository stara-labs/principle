#!/usr/bin/env bash
set -euo pipefail
gate="$(dirname "$0")/staging-app-gate.sh"
bash "$gate" staging-image-publish || exit 1
activate=false
if [[ "$GITHUB_EVENT_NAME" == push && "${RELEASE_ENABLED:-}" == true ]]; then
  bash "$gate" staging-app-auto || exit 1
  activate=true
fi
printf 'activate=%s\n' "$activate" >> "$GITHUB_OUTPUT"
