#!/usr/bin/env bash
set -euo pipefail
[[ "$PROJECT" == principle-staging-202611 && "$REGION" == us-central1 ]] || exit 1
[[ "$DIGEST" =~ ^us-central1-docker\.pkg\.dev/principle-staging-202611/staging-app-images/app@sha256:[0-9a-f]{64}$ ]] || exit 1
flags=(--project "$PROJECT" --region "$REGION" --quiet)
service=principle-staging-app
migrate=principle-staging-app-migration
smoke=principle-staging-app-smoke
revision="$service-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
tag=candidate
# Check all prerequisites before any workload write. No project, edge,
# IAM, database or secrets are created by this workflow.
before="$(gcloud run services describe "$service" "${flags[@]}" --format=json)"
jq -e '
  .metadata.annotations["run.googleapis.com/ingress"] == "internal-and-cloud-load-balancing" and
  (.status.url | test("^https://[a-z0-9.-]+[.]run[.]app$"))
' <<<"$before" >/dev/null
allocations() {
  jq -ec '[.status.traffic[] | select((.percent // 0) > 0) | {revisionName,percent}] | sort_by(.revisionName,.percent)'
}
baseline="$(allocations <<<"$before")"
gcloud run jobs describe "$migrate" "${flags[@]}" --format='value(metadata.name)' | grep -Fxq "$migrate"
gcloud run jobs describe "$smoke" "${flags[@]}" --format='value(metadata.name)' | grep -Fxq "$smoke"
# In the automatic release, prove the protected serving route before
# operating on the shared migration job. Promotion still rechecks the edge.
if [[ "${GITHUB_EVENT_NAME:-}" == push ]]; then
  if ! bash "$(dirname "$0")/verify-staging-edge.sh"; then
    printf '%s\n' 'Protected staging edge preflight failed before workload changes.' >&2
    exit 1
  fi
fi
gcloud run jobs update "$migrate" "${flags[@]}" --image "$DIGEST" >/dev/null
gcloud run jobs execute "$migrate" "${flags[@]}" --wait >/dev/null
gcloud run services update "$service" "${flags[@]}" --image "$DIGEST" --no-traffic --tag "$tag" \
  --revision-suffix "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" >/dev/null
actual="$(gcloud run revisions describe "$revision" "${flags[@]}" --format='value(status.imageDigest)')"
[[ "$actual" == "$DIGEST" ]] || exit 1
state="$(gcloud run services describe "$service" "${flags[@]}" --format=json)"
[[ "$(allocations <<<"$state")" == "$baseline" ]] || exit 1
audience="$(jq -er '.status.url' <<<"$state")"
url="$(jq -er --arg rev "$revision" --arg tag "$tag" '
  [.status.traffic[] | select(.revisionName == $rev and .tag == $tag and (.percent // 0) == 0)]
  | if length == 1 then .[0].url else error("candidate tag or traffic did not match") end
' <<<"$state")"
[[ "$audience" =~ ^https://[a-z0-9.-]+[.]run[.]app$ && "$url" =~ ^https://candidate---[a-z0-9.-]+[.]run[.]app$ ]] || exit 1
# Only the checked app image can supply the smoke program. The job has its
# own invoker identity and no connection string. Its only destination inputs
# are the Cloud Run service and tag returned above.
gcloud run jobs update "$smoke" "${flags[@]}" --image "$DIGEST" >/dev/null
gcloud run jobs execute "$smoke" "${flags[@]}" --update-env-vars "APP_ORIGIN=$url,APP_AUDIENCE=$audience" --wait >/dev/null
printf 'Migration and private candidate HTTP smoke passed. The app candidate receives no regular traffic. The protected hostname was not changed.\n' >> "$GITHUB_STEP_SUMMARY"
