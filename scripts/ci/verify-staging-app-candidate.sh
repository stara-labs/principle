#!/usr/bin/env bash
set -euo pipefail
# Provider diagnostics can contain origins, credentials or response content.
# Report only the fixed milestones below, including on early exits.
exec 2>/dev/null
attempted=configuration
confirmed=none
migration=unconfirmed
advance() {
  confirmed="$attempted"
  attempted="$1"
}
summary() {
  printf 'Staging candidate %s. Last attempted: %s. Last confirmed: %s. Migration: %s.\n' \
    "$1" "$attempted" "$confirmed" "$migration" >> "${GITHUB_STEP_SUMMARY:-}"
}
on_exit() {
  local status=$?
  if (( status != 0 )); then
    summary failed || true
  fi
  exit "$status"
}
trap on_exit EXIT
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
advance service-preflight
before="$(gcloud run services describe "$service" "${flags[@]}" --format=json)"
jq -e '
  .metadata.annotations["run.googleapis.com/ingress"] == "internal-and-cloud-load-balancing" and
  (.status.url | test("^https://[a-z0-9.-]+[.]run[.]app$"))
' <<<"$before" >/dev/null
allocations() {
  jq -ec '[.status.traffic[] | select((.percent // 0) > 0) | {revisionName,percent}] | sort_by(.revisionName,.percent)'
}
baseline="$(allocations <<<"$before")"
advance job-preflight
gcloud run jobs describe "$migrate" "${flags[@]}" --format='value(metadata.name)' | grep -Fxq "$migrate"
gcloud run jobs describe "$smoke" "${flags[@]}" --format='value(metadata.name)' | grep -Fxq "$smoke"
# In the automatic release, prove the protected serving route before
# operating on the shared migration job. Promotion still rechecks the edge.
if [[ "${GITHUB_EVENT_NAME:-}" == push ]]; then
  advance edge-preflight
  bash "$(dirname "$0")/verify-staging-edge.sh" || exit 1
fi
advance migration-image
# Only an approved infrastructure cutover can change the migration image.
# Before cutover, preserve the existing frozen 002 job. A tools job always
# requires its own exact pin, even when rolling back a customer revision.
job="$(gcloud run jobs describe "$migrate" "${flags[@]}" --format=json)" || exit 1
image="$(jq -er '
  .spec.template.spec.template.spec |
  select(.serviceAccountName == "stage-app-migration@principle-staging-202611.iam.gserviceaccount.com") |
  .containers | select(length == 1) | .[0] |
  select(.command == ["sh","-c"] and .args == ["node src/migrate.ts migrate && node src/migrate.ts seed"]) |
  .image
' <<<"$job")" || exit 1
if [[ -n "${MIGRATION_DIGEST:-}" ]]; then
  [[ "$image" =~ ^us-central1-docker\.pkg\.dev/principle-staging-202611/staging-app-images/database-tools@sha256:[0-9a-f]{64}$ ]] || exit 1
  [[ "$image" == "$MIGRATION_DIGEST" ]] || exit 1
else
  # Frozen at main 75efdf23, protected staging run 50551930381.
  [[ "$image" == "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:4cd8cc11fe7971b2b91d3dd1703b3f17eef8e321723dcb64b8a3297bf2fefb79" ]] || exit 1
fi
advance migration
gcloud run jobs execute "$migrate" "${flags[@]}" --wait >/dev/null
migration=confirmed
advance candidate-update
gcloud run services update "$service" "${flags[@]}" --image "$DIGEST" --no-traffic --tag "$tag" \
  --revision-suffix "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" >/dev/null
advance revision-digest
actual="$(gcloud run revisions describe "$revision" "${flags[@]}" --format='value(status.imageDigest)')"
[[ "$actual" == "$DIGEST" ]] || exit 1
advance candidate-routing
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
advance smoke-image
gcloud run jobs update "$smoke" "${flags[@]}" --image "$DIGEST" >/dev/null
advance candidate-smoke
gcloud run jobs execute "$smoke" "${flags[@]}" --update-env-vars "APP_ORIGIN=$url,APP_AUDIENCE=$audience" --wait >/dev/null
confirmed="$attempted"
summary passed
