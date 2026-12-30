#!/usr/bin/env bash
set -euo pipefail

# Reuse a reviewed tools digest across customer-only changes. Include every
# database-tools build input, including the workspace manifests copied by Docker.
inputs=(
  Dockerfile .dockerignore package.json package-lock.json
  apps/api/package.json apps/web/package.json apps/api/src/database-connection.ts
  apps/api/src/database/customer-access.sql
  deploy/database/package.json deploy/database/prisma.config.ts
  deploy/database/prisma deploy/database/checks deploy/database/src
)
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ && "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]] || exit 1
fingerprint="$(git ls-tree -r -z "$GITHUB_SHA" -- "${inputs[@]}" | LC_ALL=C shasum -a 256 | cut -d' ' -f1)"
[[ "$fingerprint" =~ ^[a-f0-9]{64}$ ]] || exit 1
label=tax.principle.migration-source

case "${1:-}" in
  build)
    # Use the same committed inputs for the build and its label. The workspace
    # may also contain files produced by earlier test and generation steps.
    git archive "$GITHUB_SHA" -- "${inputs[@]}" |
      docker build --target database-tools --label "$label=$fingerprint" -t "$DATABASE_TOOLS_IMAGE" -
    ;;
  verify)
    [[ "$MIGRATION_DIGEST" =~ ^us-central1-docker\.pkg\.dev/principle-staging-202611/staging-app-images/database-tools@sha256:[0-9a-f]{64}$ ]] || exit 1
    config="$(mktemp -d)"
    trap 'rm -rf -- "$config"' EXIT
    export DOCKER_CONFIG="$config"
    printf '%s\n' '{"credHelpers":{"us-central1-docker.pkg.dev":"gcloud"}}' > "$config/config.json"
    # Fetch the pinned manifest and image config only. Neither registry
    # labels on a different platform nor an older unlabeled build qualify.
    docker buildx imagetools inspect --format '{{json .Image}}' "$MIGRATION_DIGEST" |
      jq -es --arg name "$label" --arg expected "$fingerprint" '
        length == 1 and (
          .[0] | (.["linux/amd64"] // .) |
          .architecture == "amd64" and .os == "linux" and .config.Labels[$name] == $expected
        )
      ' >/dev/null
    ;;
  *) exit 1;;
esac
