#!/usr/bin/env bash
set -euo pipefail

stop() {
  printf 'Staging admin publication stopped at %s. Verify the registry before retrying.\n' "$1" >&2
  exit 1
}

[[ "${EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ && "${GITHUB_SHA:-}" == "$EXPECTED_SHA" ]] || stop 'expected commit'
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || stop 'run identity'
[[ "$PROJECT" == principle-staging-202611 && "$CHECKED_IMAGE" == principle-staging-admin:local ]] ||
  stop 'staging image'
[[ "$IMAGE" == us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/admin ]] ||
  stop 'staging repository'
tagged="$IMAGE:$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
docker tag "$CHECKED_IMAGE" "$tagged" || stop 'image tag'
bash scripts/ci/staging-admin-gate.sh || stop 'publication gate'
docker push "$tagged" || stop 'image push'

# Check the read status independently. Require one digest for this repository
# even when the local image also has tags in another repository.
digests="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$tagged" 2>/dev/null)" ||
  stop 'local digest read'
match="$(grep -F "$IMAGE@sha256:" <<< "$digests")" || stop 'local digest'
[[ "$match" == "$IMAGE"@sha256:* && "${match#*@}" =~ ^sha256:[0-9a-f]{64}$ ]] || stop 'local digest'
remote="$(gcloud artifacts docker images describe "$tagged" --project="$PROJECT" \
  --format='value(image_summary.fully_qualified_digest)' 2>/dev/null)" || stop 'registry read'
[[ "$remote" == "$match" ]] || stop 'registry digest'
printf 'digest=%s\n' "$match" >> "$GITHUB_OUTPUT"
