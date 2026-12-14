#!/usr/bin/env bash
set -euo pipefail
image=us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ && "$GITHUB_SHA" == "$EXPECTED_SHA" ]] || exit 1
[[ "$GITHUB_RUN_ID" =~ ^[1-9][0-9]*$ && "$GITHUB_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || exit 1
[[ "$DIGEST" == "$image"@* && "${DIGEST#"$image"@}" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
found="$(gcloud artifacts docker images describe "$image:$EXPECTED_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" \
  --project=principle-staging-202611 --quiet --format='value(image_summary.digest)')" || exit 1
[[ "$image@$found" == "$DIGEST" ]] || {
  echo 'Published digest does not match the immutable tag for this run and attempt.' >&2
  exit 1
}
