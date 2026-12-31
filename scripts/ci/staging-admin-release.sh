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
# The existing staging profile omits the directory flag entirely.
case "${EXPECTED_DIRECTORY:-}" in
  '') expected_env='[{"name":"OPERATOR_ENV","value":"staging"}]' ;;
  enabled) expected_env='[{"name":"OPERATOR_ENV","value":"staging"},{"name":"OPERATOR_DIRECTORY","value":"enabled"}]' ;;
  *) stop 'directory pin' ;;
esac
suffix="r$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
candidate="$service-$suffix"
tag="verify-$suffix"

run() {
  gcloud run "$@" --project=principle-staging-202611 --region=us-central1 --quiet --format=json 2>/dev/null
}

serving() {
  # A zero-percent tag starts the private candidate without changing the
  # current allocation. Reject unrelated tags, traffic splits and stale state.
  run services describe "$service" | jq -er --arg tag "${1:-}" --arg candidate "$candidate" '
    select(.metadata.annotations["run.googleapis.com/ingress"] == "internal-and-cloud-load-balancing"
      and .metadata.annotations["run.googleapis.com/default-url-disabled"] == "true"
      and (.metadata.annotations["run.googleapis.com/invoker-iam-disabled"] // "false") == "false"
      and (.metadata.generation | type) == "number"
      and .status.observedGeneration == .metadata.generation)
    | [.status.traffic[] | select(.tag == null and .percent == 100)] as $live
    | [.status.traffic[] | select(.tag == $tag and .revisionName == $candidate and (.percent // 0) == 0)] as $test
    | select(($live | length) == 1)
    | select(if $tag == "" then (.status.traffic | length) == 1
             else (.status.traffic | length) == 2 and ($test | length) == 1 end)
    | $live[0].revisionName | select(startswith("principle-staging-admin-"))' 2>/dev/null
}

# On failure remove only our own tag, and only with a fresh observation of
# the original allocation. Never restore traffic after an uncertain write.
cleanup_candidate() {
  local current
  current="$(serving "$tag")" || return 0
  [[ "$current" == "$previous" ]] || return 0
  run services update-traffic "$service" --remove-tags="$tag" >/dev/null ||
    printf 'Check the temporary candidate tag before retrying.\n' >&2
}

verify_candidate() {
  run revisions describe "$candidate" | jq -e \
    --argjson expectedEnv "$expected_env" --arg image "$DIGEST" --arg revision "$candidate" --arg version "$EXPECTED_CONFIG_VERSION" '
    [.spec.volumes[] | select(.name == "config") | .secret] as $configs |
    .metadata.name == $revision and .status.imageDigest == $image and
    .spec.serviceAccountName == "stage-admin-runtime@principle-staging-202611.iam.gserviceaccount.com" and
    (.spec.containers | length) == 1 and
    [.spec.containers[0].volumeMounts[] | select(.name == "config") | .mountPath] == ["/var/run/operator"] and
    ($configs | length) == 1 and $configs[0].secretName == "staging-admin-config" and
    [$configs[0].items[] | {key, path}] == [{key: $version, path: "config.json"}] and
    (.spec.volumes | length) == 1 and
    (.spec.containers[0].env | sort_by(.name)) == ($expectedEnv | sort_by(.name)) and
    .spec.containers[0].startupProbe.tcpSocket.port == 8080 and
    ([.status.conditions[] | select(.status == "True") | .type] as $ready |
      (["Ready", "Active", "ContainerHealthy"] - $ready) == [])' >/dev/null 2>&1
}

bash scripts/ci/staging-admin-gate.sh || stop 'initial gate'
previous="$(serving)" || stop 'initial traffic'
trap cleanup_candidate EXIT
run services update "$service" --image="$DIGEST" --revision-suffix="$suffix" --no-traffic --tag="$tag" >/dev/null ||
  stop 'candidate update'
verify_candidate || stop 'candidate verification'

# Recheck both main and the serving revision before changing traffic.
bash scripts/ci/staging-admin-gate.sh || stop 'promotion gate'
current="$(serving "$tag")" || stop 'traffic read before promotion'
[[ "$current" == "$previous" ]] || stop 'traffic changed before promotion'
run services update-traffic "$service" --to-revisions="$candidate=100" --remove-tags="$tag" >/dev/null || stop 'promotion'
trap - EXIT
promoted="$(serving)" || stop 'traffic read after promotion'
[[ "$promoted" == "$candidate" ]] || stop 'promotion verification'

printf 'Staging admin %s at %s replaced %s for %s with config version %s.\n' \
  "$candidate" "$DIGEST" "$previous" "$GITHUB_SHA" "$EXPECTED_CONFIG_VERSION" >> "$GITHUB_STEP_SUMMARY"
