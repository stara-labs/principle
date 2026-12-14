#!/usr/bin/env bash
set -euo pipefail
# Read-only preflight for the main-triggered staging release.
[[ "$PROJECT" == principle-staging-202611 && "$REGION" == us-central1 &&
   "$GITHUB_EVENT_NAME" == push ]] || exit 1
service=principle-staging-app
flags=(--project "$PROJECT" --region "$REGION" --quiet)
global=(--project "$PROJECT" --global --quiet)
host=staging.principle.tax
edge=principle-staging-edge
neg=principle-staging-app-neg

# Select only non-secret topology fields; never fetch OAuth credentials or policies.
gcloud compute url-maps describe "$edge" "${global[@]}" --format='json(hostRules,pathMatchers)' |
  jq -e --arg host "$host" --arg backend "https://www.googleapis.com/compute/v1/projects/$PROJECT/global/backendServices/$edge" '
    [.hostRules[] | select(.hosts == [$host]) | .pathMatcher] as $matches |
    ($matches|length) == 1 and
    ([.pathMatchers[] | select(.name == $matches[0] and
      (.defaultService == $backend) and
      ((.pathRules // [])|length) == 0 and ((.routeRules // [])|length) == 0)]|length) == 1
  ' >/dev/null || exit 1
gcloud compute backend-services describe "$edge" "${global[@]}" --format='json(iap.enabled,backends[].group)' |
  jq -e --arg expected "/projects/$PROJECT/regions/$REGION/networkEndpointGroups/$neg" '
    .iap.enabled == true and (.backends|length) == 1 and
    ((.backends[0].group // "") | endswith($expected))
  ' >/dev/null || exit 1
gcloud compute network-endpoint-groups describe "$neg" "${flags[@]}" --format='json(cloudRun.service,cloudRun.tag,cloudRun.urlMask)' |
  jq -e --arg service "$service" '
    .cloudRun.service == $service and (.cloudRun.tag // "") == "" and (.cloudRun.urlMask // "") == ""
  ' >/dev/null || exit 1
for path in / /api/records/sample-return; do
  observed="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}' "https://$host$path")"
  read -r status location <<<"$observed"
  [[ "$status" == 302 && "$location" == https://accounts.google.com/* ]] || exit 1
done
