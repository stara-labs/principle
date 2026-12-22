#!/usr/bin/env bash
set -euo pipefail

stop() {
  printf 'Staging admin release stopped at %s. Check the protected revision and traffic state.\n' "$1" >&2
  exit 1
}

service=principle-staging-admin
image=us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/admin
[[ "${DIGEST:-}" == "$image"@sha256:* && "${DIGEST#*@}" =~ ^sha256:[0-9a-f]{64}$ ]] || stop 'image digest'
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || stop 'run identity'
[[ "${EXPECTED_CONFIG_VERSION:-}" =~ ^[1-9][0-9]*$ ]] || stop 'configuration pin'
suffix="r$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
candidate="$service-$suffix"

run() {
  gcloud run "$@" --project=principle-staging-202611 --region=us-central1 --quiet --format=json 2>/dev/null
}

serving() {
  run services describe "$service" | jq -er '
    select(.metadata.annotations["run.googleapis.com/ingress"] == "internal-and-cloud-load-balancing"
      and .metadata.annotations["run.googleapis.com/default-url-disabled"] == "true"
      and (.status.traffic | length) == 1 and .status.traffic[0].percent == 100
      and .status.traffic[0].tag == null)
    | .status.traffic[0].revisionName | select(startswith("principle-staging-admin-"))' 2>/dev/null
}

verify_candidate() {
  run revisions describe "$candidate" | jq -e \
    --arg image "$DIGEST" --arg revision "$candidate" --arg version "$EXPECTED_CONFIG_VERSION" '
    [.spec.volumes[] | select(.name == "config") | .secret] as $configs |
    .metadata.name == $revision and .status.imageDigest == $image and
    .spec.serviceAccountName == "stage-admin-runtime@principle-staging-202611.iam.gserviceaccount.com" and
    (.spec.containers | length) == 1 and
    [.spec.containers[0].volumeMounts[] | select(.name == "config") | .mountPath] == ["/var/run/operator"] and
    ($configs | length) == 1 and $configs[0].secretName == "staging-admin-config" and
    [$configs[0].items[] | {key, path}] == [{key: $version, path: "config.json"}] and
    any(.status.conditions[]; .type=="Ready" and .status=="True")' >/dev/null 2>&1
}

bash scripts/ci/staging-admin-gate.sh || stop 'initial gate'
previous="$(serving)" || stop 'initial traffic'
run services update "$service" --image="$DIGEST" --revision-suffix="$suffix" --no-traffic >/dev/null ||
  stop 'candidate update'
verify_candidate || stop 'candidate verification'

# Recheck both main and the serving revision before changing traffic.
bash scripts/ci/staging-admin-gate.sh || stop 'promotion gate'
current="$(serving)" || stop 'traffic read before promotion'
[[ "$current" == "$previous" ]] || stop 'traffic changed before promotion'
run services update-traffic "$service" --to-revisions="$candidate=100" >/dev/null || stop 'promotion'
promoted="$(serving)" || stop 'traffic read after promotion'
[[ "$promoted" == "$candidate" ]] || stop 'promotion verification'

printf 'Staging admin %s at %s replaced %s for %s with config version %s.\n' \
  "$candidate" "$DIGEST" "$previous" "$GITHUB_SHA" "$EXPECTED_CONFIG_VERSION" >> "$GITHUB_STEP_SUMMARY"
