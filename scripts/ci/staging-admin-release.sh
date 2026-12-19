#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Staging admin release stopped. Check the protected revision and traffic state." >&2' ERR
service=principle-staging-admin
image=us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/admin
[[ "$DIGEST" == "$image"@sha256:* && "${DIGEST#*@}" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ && "$GITHUB_RUN_ATTEMPT" =~ ^[0-9]+$ ]]
[[ "${EXPECTED_CONFIG_VERSION:-}" =~ ^[1-9][0-9]*$ ]]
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
    | .status.traffic[0].revisionName | select(startswith("principle-staging-admin-"))'
}
bash scripts/ci/staging-admin-gate.sh
previous="$(serving)"
run services update "$service" --image="$DIGEST" --revision-suffix="$suffix" --no-traffic >/dev/null
run revisions describe "$candidate" | jq -e --arg image "$DIGEST" --arg revision "$candidate" --arg version "$EXPECTED_CONFIG_VERSION" '
  [.spec.volumes[] | select(.name == "config") | .secret] as $configs |
  .metadata.name == $revision and .status.imageDigest == $image and
  .spec.serviceAccountName == "stage-admin-runtime@principle-staging-202611.iam.gserviceaccount.com" and
  (.spec.containers | length) == 1 and
  [.spec.containers[0].volumeMounts[] | select(.name == "config") | .mountPath] == ["/var/run/operator"] and
  ($configs | length) == 1 and $configs[0].secretName == "staging-admin-config" and
  [$configs[0].items[] | {key, path}] == [{key: $version, path: "config.json"}] and
  any(.status.conditions[]; .type=="Ready" and .status=="True")' >/dev/null
bash scripts/ci/staging-admin-gate.sh
[[ "$(serving)" == "$previous" ]]
run services update-traffic "$service" --to-revisions="$candidate=100" >/dev/null
[[ "$(serving)" == "$candidate" ]]
printf 'Staging admin %s at %s replaced %s for %s with config version %s.\n' "$candidate" "$DIGEST" "$previous" "$GITHUB_SHA" "$EXPECTED_CONFIG_VERSION" >> "$GITHUB_STEP_SUMMARY"
