#!/usr/bin/env bash
set -euo pipefail
promotion_status='Traffic update not attempted.'
report_promotion() {
  printf 'Staging promotion: %s\n' "$promotion_status" >> "$GITHUB_STEP_SUMMARY"
}
trap report_promotion EXIT
[[ "$PROJECT" == principle-staging-202611 && "$REGION" == us-central1 &&
   "$GITHUB_EVENT_NAME" == push ]] || exit 1
[[ "$DIGEST" =~ ^us-central1-docker\.pkg\.dev/principle-staging-202611/staging-app-images/app@sha256:[0-9a-f]{64}$ ]] || exit 1
[[ "$GITHUB_RUN_ID" =~ ^[1-9][0-9]*$ && "$GITHUB_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || exit 1
service=principle-staging-app
revision="$service-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
smoke=principle-staging-app-smoke
flags=(--project "$PROJECT" --region "$REGION" --quiet)

check_revision() {
  local actual
  actual="$(gcloud run revisions describe "$revision" "${flags[@]}" --format='value(status.imageDigest)')"
  [[ "$actual" == "$DIGEST" ]] || return 1
}

bash "$(dirname "$0")/verify-staging-edge.sh" || exit 1
check_revision || exit 1
before="$(gcloud run services describe "$service" "${flags[@]}" --format=json)"
audience="$(jq -er --arg rev "$revision" '
  select(.metadata.annotations["run.googleapis.com/ingress"] == "internal-and-cloud-load-balancing") |
  select(([.status.traffic[] | select(.tag == "candidate" and .revisionName == $rev and (.percent // 0) == 0)]|length) == 1) |
  select(([.status.traffic[] | .percent // 0]|add) == 100) |
  .status.url
' <<<"$before")"
[[ "$audience" =~ ^https://[a-z0-9.-]+[.]run[.]app$ ]] || exit 1

[[ "$(gcloud run jobs describe "$smoke" "${flags[@]}" --format='value(spec.template.spec.template.spec.containers[0].image)')" == "$DIGEST" ]] || exit 1

# This flag must not trigger an edge or IAM mutation. Recheck main at the
# write boundary. The protected job serializes with candidate preparation.
bash "$(dirname "$0")/staging-app-gate.sh" staging-app-auto || exit 1
promotion_status='Traffic update attempted; exact serving revision not confirmed. Check staging before retrying.'
gcloud run services update-traffic "$service" "${flags[@]}" --to-revisions="$revision=100" >/dev/null
after="$(gcloud run services describe "$service" "${flags[@]}" --format=json)"
jq -e --arg revision "$revision" --arg audience "$audience" '
  .metadata.annotations["run.googleapis.com/ingress"] == "internal-and-cloud-load-balancing" and
  .status.url == $audience and
  ([.status.traffic[] | select((.percent // 0) > 0) | {revisionName,percent}] ==
    [{revisionName:$revision,percent:100}])
' <<<"$after" >/dev/null
check_revision || exit 1
promotion_status='Exact revision and digest observed at 100%; postchecks did not complete. Check staging before retrying.'
bash "$(dirname "$0")/verify-staging-edge.sh" || exit 1
# Execute the already digest-pinned smoke job against the untagged URL, so
# this checks the traffic-serving service rather than rechecking a tag.
[[ "$(gcloud run jobs describe "$smoke" "${flags[@]}" --format='value(spec.template.spec.template.spec.containers[0].image)')" == "$DIGEST" ]] || exit 1
gcloud run jobs execute "$smoke" "${flags[@]}" --update-env-vars "APP_ORIGIN=$audience,APP_AUDIENCE=$audience,APP_TARGET=serving" --wait >/dev/null
promotion_status='Exact revision and digest observed at 100%; private serving smoke and anonymous IAP redirects passed. Human Google sign-in is separate.'
printf 'verified_revision=%s\n' "$revision" >> "$GITHUB_OUTPUT"
