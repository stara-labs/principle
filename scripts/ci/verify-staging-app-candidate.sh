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
# A job template and its completed execution share the same Cloud Run v1 shape.
# Check both so a change after preflight cannot authorize a service update.
matches_migration_image() {
  jq -e --arg digest "$MIGRATION_DIGEST" '
    .spec.template.spec |
    .serviceAccountName == "stage-app-migration@principle-staging-202611.iam.gserviceaccount.com" and
    (.containers | length == 1) and
    (.volumes // []) == [] and
    (.containers[0].volumeMounts // []) == [] and
    (.containers[0].workingDir // "") == "" and
    .containers[0].image == $digest and
    .containers[0].command == ["sh","-c"] and
    .containers[0].args == ["node src/migrate.ts migrate && node src/migrate.ts seed"]
  ' >/dev/null
}

matches_target() {
  jq -e --arg instance "$MIGRATION_INSTANCE" '
    .containers | select(length == 1) | .[0].env |
    [.[] | select(.name == "CLOUD_SQL_INSTANCE")] == [{name:"CLOUD_SQL_INSTANCE",value:$instance}]
  ' >/dev/null
}

matches_migration_target() {
  local run="$1"
  jq -ec '.spec.template.spec' <<<"$run" | matches_target || return 1
  jq -e --arg version "$MIGRATION_DB_SECRET_VERSION" '
    def private_network:
      .["run.googleapis.com/vpc-access-egress"] == "private-ranges-only" and
      (.["run.googleapis.com/network-interfaces"] | fromjson) ==
        [{network:"principle-staging-app",subnetwork:"principle-staging-app-central"}];

    # Cloud Run maps the secretKeyRef name to a Secret Manager path by alias.
    def migration_secret:
      .metadata.annotations["run.googleapis.com/secrets"] as $binding |
      .spec.template.spec.containers[0].env as $env |
      [$env[] | select(.name == "DATABASE_URL")] as $urls |
      $urls[0].valueFrom.secretKeyRef.name as $alias |
      "principle-staging-prisma-migration-database-url" as $secret |
      ($env | length == 2) and
      ($alias | test("^[a-zA-Z0-9_-]+$")) and
      $urls == [{name:"DATABASE_URL",valueFrom:{secretKeyRef:{name:$alias,key:$version}}}] and
      ($binding == "\($alias):projects/principle-staging-202611/secrets/\($secret)" or
       $binding == "\($alias):projects/819610010044/secrets/\($secret)");

    .spec.taskCount == 1 and .spec.parallelism == 1 and
    .spec.template.spec.maxRetries == 0 and
    (.spec.template.spec.timeoutSeconds | tostring) == "300" and
    (.metadata.annotations | private_network) and migration_secret
  ' <<<"$run" >/dev/null
}

# Do not accept a successful CLI exit with an empty or ambiguous readback.
one_record() {
  jq -cs 'if length == 1 then .[0] else error("Expected one Cloud Run record") end'
}

advance migration-image
# Only a reviewed infrastructure change can replace the migration image.
bash "$(dirname "$0")/staging-migration-source.sh" verify || exit 1
job="$(gcloud run jobs describe "$migrate" "${flags[@]}" --format=json | one_record)" || exit 1
job_uid="$(jq -er '.metadata.uid | select(type == "string" and length > 0)' <<<"$job")" || exit 1
generation="$(jq -er '.metadata.generation | select(type == "number" and . > 0)' <<<"$job")" || exit 1
template="$(jq -ec '.spec.template' <<<"$job")" || exit 1
matches_migration_image <<<"$template" || exit 1

advance database-target
# A matching old job, service and operator pin still target the wrong database.
[[ "${MIGRATION_INSTANCE:-}" == "principle-staging-202611:us-central1:principle-staging-prisma" ]] || exit 1
[[ "${MIGRATION_DB_SECRET_VERSION:-}" =~ ^[1-9][0-9]*$ ]] || exit 1
matches_migration_target "$template" || exit 1
jq -ec '.spec.template.spec' <<<"$before" | matches_target || exit 1
advance migration
execution="$(gcloud run jobs execute "$migrate" "${flags[@]}" --wait --format=json)"
advance execution-target
execution="$(one_record <<<"$execution")" || exit 1
# The name alone would also match a replaced or edited job.
jq -e --arg job "$migrate" --arg uid "$job_uid" --arg generation "$generation" '
  .metadata.labels["run.googleapis.com/job"] == $job and
  .metadata.labels["run.googleapis.com/jobUid"] == $uid and
  .metadata.labels["run.googleapis.com/jobGeneration"] == $generation and
  .status.succeededCount == 1 and
  [.status.conditions[] | select(.type == "Completed").status] == ["True"]
' <<<"$execution" >/dev/null || exit 1
matches_migration_image <<<"$execution" || exit 1
matches_migration_target "$execution" || exit 1
migration=confirmed
advance candidate-update
gcloud run services update "$service" "${flags[@]}" --image "$DIGEST" --no-traffic --tag "$tag" \
  --revision-suffix "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" >/dev/null
advance revision-digest
cold="$(gcloud run revisions describe "$revision" "${flags[@]}" --format=json)"
jq -e --arg digest "$DIGEST" '.status.imageDigest == $digest' <<<"$cold" >/dev/null || exit 1
advance revision-target
jq -ec '.spec' <<<"$cold" | matches_target || exit 1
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
