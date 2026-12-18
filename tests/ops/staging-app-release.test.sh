#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
export FIXTURE="$tmp" PATH="$tmp:$PATH"
export GITHUB_REPOSITORY=stara-labs/principle GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/main
export GITHUB_SHA EXPECTED_SHA
GITHUB_SHA="$(git -C "$root" rev-parse HEAD)"
EXPECTED_SHA="$GITHUB_SHA"
cat > "$tmp/gh" <<'MOCK'
#!/usr/bin/env bash
set -eu
case "$2" in
  */git/ref/heads/main) printf '%s\n' "${FIXTURE_HEAD:-$GITHUB_SHA}";;
  */deployment-branch-policies) printf '%s\n' "$FIXTURE_RULES";;
  */environments/staging-app)
    jq -nc --argjson review "${FIXTURE_REVIEW:-true}" --argjson bypass "${FIXTURE_BYPASS:-false}" '
      {can_admins_bypass:$bypass,deployment_branch_policy:{custom_branch_policies:true,protected_branches:false},
       protection_rules:[{type:"required_reviewers",prevent_self_review:$review,reviewers:[{type:"User"}]}]}';;
  */environments/staging-app-auto)
    default_rules='[{"type":"branch_policy"}]'
    jq -nc --argjson rules "${FIXTURE_AUTO_RULES:-$default_rules}" '
      {can_admins_bypass:false,deployment_branch_policy:{custom_branch_policies:true,protected_branches:false},
       protection_rules:$rules}';;
  */environments/staging-image-publish)
    default_rules='[{"type":"branch_policy"}]'
    jq -nc --argjson rules "${FIXTURE_PUBLISH_RULES:-$default_rules}" '
      {can_admins_bypass:false,deployment_branch_policy:{custom_branch_policies:true,protected_branches:false},
       protection_rules:$rules}';;
  *) exit 99;;
esac
MOCK
chmod 700 "$tmp/gh"
export FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"main","type":"branch"}]}'
cd "$root"
node --test tests/ops/staging-smoke.test.mjs
# Automatic deployment must not reuse the manual release identity (which has
# registry write access), or its federation provider.
workflow=.github/workflows/staging-image-publish.yml
candidate="$(sed -n '/^  candidate:$/,$p' "$workflow")"
grep -Fxq '    environment: staging-app-auto' <<<"$candidate"
grep -Fxq '    environment: staging-app' .github/workflows/staging-app.yml
grep -Fq 'vars.STAGING_MAIN_RELEASE_WIF_PROVIDER' <<<"$candidate"
grep -Fq 'github-staging-main/providers/principle-main' <<<"$candidate"
grep -Fq 'stage-main-release@principle-staging-202611.iam.gserviceaccount.com' <<<"$candidate"
if grep -Eq 'STAGING_APP_WIF_PROVIDER|github-staging-app/providers|stage-app-(release|publish)@' <<<"$candidate"; then exit 1; fi
grep -Fq 'vars.STAGING_APP_WIF_PROVIDER' .github/workflows/staging-app.yml

bash scripts/ci/staging-app-gate.sh
if GITHUB_REF=refs/heads/not-main bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if FIXTURE_HEAD=wrong bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if FIXTURE_REVIEW=false bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if FIXTURE_BYPASS=true bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"*","type":"branch"}]}' bash scripts/ci/staging-app-gate.sh; then exit 1; fi

bash scripts/ci/staging-app-gate.sh staging-image-publish
if bash scripts/ci/staging-app-gate.sh unknown; then exit 1; fi
if FIXTURE_PUBLISH_RULES='[{"type":"required_reviewers"}]' bash scripts/ci/staging-app-gate.sh staging-image-publish; then exit 1; fi
if FIXTURE_PUBLISH_RULES='[]' bash scripts/ci/staging-app-gate.sh staging-image-publish; then exit 1; fi
if FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"*","type":"branch"}]}' bash scripts/ci/staging-app-gate.sh staging-image-publish; then exit 1; fi
if FIXTURE_HEAD=wrong bash scripts/ci/staging-app-gate.sh staging-image-publish; then exit 1; fi

export GITHUB_WORKFLOW_REF=stara-labs/principle/.github/workflows/staging-image-publish.yml@refs/heads/main
GITHUB_EVENT_NAME=push bash scripts/ci/staging-app-gate.sh staging-app-auto
if GITHUB_EVENT_NAME=push bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if bash scripts/ci/staging-app-gate.sh staging-app-auto; then exit 1; fi
if GITHUB_EVENT_NAME=push FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"main","type":"tag"}]}' bash scripts/ci/staging-app-gate.sh staging-app-auto; then exit 1; fi
GITHUB_EVENT_NAME=push bash scripts/ci/staging-app-gate.sh staging-image-publish
if GITHUB_EVENT_NAME=pull_request bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if GITHUB_EVENT_NAME=push GITHUB_WORKFLOW_REF=untrusted bash scripts/ci/staging-app-gate.sh staging-app-auto; then exit 1; fi
if GITHUB_EVENT_NAME=push FIXTURE_HEAD=wrong bash scripts/ci/staging-app-gate.sh staging-app-auto; then exit 1; fi
if GITHUB_EVENT_NAME=push FIXTURE_AUTO_RULES='[{"type":"required_reviewers"},{"type":"branch_policy"}]' bash scripts/ci/staging-app-gate.sh staging-app-auto; then exit 1; fi

# Downstream cloud jobs consume only this canonical output, never the raw
# feature flag (Actions compares expression strings case-insensitively).
export GITHUB_OUTPUT="$tmp/github-output"
for flag in '' false TRUE true; do
  : > "$GITHUB_OUTPUT"
  if [[ -z "$flag" ]]; then
    env -u RELEASE_ENABLED GITHUB_EVENT_NAME=push bash scripts/ci/staging-main-preflight.sh
  else
    GITHUB_EVENT_NAME=push RELEASE_ENABLED="$flag" bash scripts/ci/staging-main-preflight.sh
  fi
  if [[ "$flag" == true ]]; then
    grep -Fxq 'activate=true' "$GITHUB_OUTPUT"
  else
    grep -Fxq 'activate=false' "$GITHUB_OUTPUT"
  fi
done
: > "$GITHUB_OUTPUT"
if GITHUB_EVENT_NAME=push RELEASE_ENABLED=true FIXTURE_AUTO_RULES='[]' bash scripts/ci/staging-main-preflight.sh; then exit 1; fi
[[ ! -s "$GITHUB_OUTPUT" ]]

export PROJECT=principle-staging-202611 REGION=us-central1 GITHUB_RUN_ID=42 GITHUB_RUN_ATTEMPT=1 GITHUB_STEP_SUMMARY="$tmp/summary"
export DIGEST="us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:$(printf '%064d' 0)"
cat > "$tmp/gcloud" <<'MOCK'
#!/usr/bin/env bash
set -eu
printf '%s %s %s\n' "$2" "$3" "$4" >> "$FIXTURE/calls"
if [[ "${FIXTURE_NOISY:-}" == yes ]]; then
  echo 'sensitive-cloud-error https://example.invalid/ Authorization: Bearer private-token' >&2
  if [[ "$3" == execute ]]; then echo 'sensitive-cloud-response'; fi
fi
case "$2 $3 $4" in
  "url-maps describe principle-staging-edge") printf '{"hostRules":[{"hosts":["staging.principle.tax"],"pathMatcher":"staging"}],"pathMatchers":[{"name":"staging","defaultService":"https://www.googleapis.com/compute/v1/projects/%s/global/backendServices/principle-staging-edge"}]}\n' "${FIXTURE_EDGE_PROJECT:-principle-staging-202611}" ;;
  "backend-services describe principle-staging-edge")
    [[ " $* " == *" --format=json(iap.enabled,backends[].group) "* ]] || exit 98
    [[ "${FIXTURE_EDGE_READ:-pass}" == pass ]] || exit 1
    printf '{"iap":{"enabled":%s},"backends":[{"group":"https://www.googleapis.com/compute/v1/projects/principle-staging-202611/regions/us-central1/networkEndpointGroups/principle-staging-app-neg"}]}\n' "${FIXTURE_IAP_ENABLED:-true}";;
  "network-endpoint-groups describe principle-staging-app-neg") printf '{"cloudRun":{"service":"%s","tag":"%s","urlMask":"%s"}}\n' "${FIXTURE_NEG_TARGET:-principle-staging-app}" "${FIXTURE_NEG_TAG:-}" "${FIXTURE_NEG_MASK:-}";;
  "services update-traffic principle-staging-app")
    [[ " $* " == *" --to-revisions=principle-staging-app-42-1=100 "* ]] || exit 99
    touch "$FIXTURE/promoted";;
  "docker images describe")
    [[ "$5" == "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app:$EXPECTED_SHA-42-1" ]] || exit 99
    [[ " $* " == *" --format=value(image_summary.digest) "* ]]
    printf '%s\n' "${FIXTURE_REGISTRY_DIGEST:-${DIGEST##*@}}";;
  "services describe principle-staging-app")
    if [[ -e "$FIXTURE/promoted" ]]; then
      printf '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},"status":{"url":"https://app-hash-uc.a.run.app","traffic":[{"revisionName":"%s","percent":100}]}}\n' "${FIXTURE_ROUTED_REVISION:-principle-staging-app-42-1}"
    elif [[ -e "$FIXTURE/deployed" ]]; then
      pct="${FIXTURE_PERCENT:-100}"
      printf '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},"status":{"url":"https://app-hash-uc.a.run.app","traffic":[{"revisionName":"old","percent":%s},{"revisionName":"principle-staging-app-42-1","tag":"candidate","url":"https://candidate---app-hash-uc.a.run.app"}]}}\n' "$pct"
    else
      printf '%s\n' '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},"status":{"url":"https://app-hash-uc.a.run.app","traffic":[{"revisionName":"old","percent":100}]}}'
    fi;;
  "jobs describe principle-staging-app-migration"|"jobs describe principle-staging-app-smoke")
    if [[ " $* " == *" --format=value(spec.template.spec.template.spec.containers[0].image) "* ]]; then
      echo "${FIXTURE_SMOKE_DIGEST:-$DIGEST}"
    else echo "$4"; fi;;
  "jobs update principle-staging-app-migration"|"jobs update principle-staging-app-smoke") :;;
  "jobs execute principle-staging-app-migration") [[ "${FIXTURE_MIGRATE:-pass}" == pass ]];;
  "services update principle-staging-app")
    [[ " $* " == *" --no-traffic "* && " $* " == *" --tag candidate "* ]]
    touch "$FIXTURE/deployed";;
  "revisions describe principle-staging-app-42-1") echo "${FIXTURE_DIGEST:-$DIGEST}";;
  "jobs execute principle-staging-app-smoke")
    if [[ -e "$FIXTURE/promoted" ]]; then
      [[ " $* " == *"APP_ORIGIN=https://app-hash-uc.a.run.app,APP_AUDIENCE=https://app-hash-uc.a.run.app,APP_TARGET=serving"* ]] || exit 99
      touch "$FIXTURE/serving-smoked"
      [[ "${FIXTURE_SERVING_SMOKE:-pass}" == pass ]]
    else
      if [[ "${FIXTURE_SMOKE:-pass}" == fail ]]; then exit 37; fi
      [[ " $* " == *" --wait "* && " $* " == *"APP_ORIGIN=https://candidate---app-hash-uc.a.run.app,"* ]]
    fi;;
  *) exit 99;;
esac
MOCK
chmod 700 "$tmp/gcloud"
bash scripts/ci/staging-image-handoff.sh
if FIXTURE_REGISTRY_DIGEST=unexpected bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
if DIGEST="example.invalid/app@${DIGEST##*@}" bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
if GITHUB_RUN_ATTEMPT=2 bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
if EXPECTED_SHA=wrong bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
check_candidate() {
  local expected="$1" attempted="$2" confirmed="$3" migration="$4" result=passed status=0
  shift 4
  : > "$GITHUB_STEP_SUMMARY"
  env FIXTURE_NOISY=yes "$@" bash scripts/ci/verify-staging-app-candidate.sh > "$tmp/output" 2>&1 || status=$?
  [[ "$status" == "$expected" && ! -s "$tmp/output" && ! -e "$tmp/promoted" ]]
  if (( status != 0 )); then result=failed; fi
  printf 'Staging candidate %s. Last attempted: %s. Last confirmed: %s. Migration: %s.\n' \
    "$result" "$attempted" "$confirmed" "$migration" | cmp -s - "$GITHUB_STEP_SUMMARY"
}
# An unavailable summary must not replace the original command failure.
status=0
GITHUB_STEP_SUMMARY="$tmp" FIXTURE_SMOKE=fail bash scripts/ci/verify-staging-app-candidate.sh || status=$?
[[ "$status" == 37 ]]
rm "$tmp/deployed"
: > "$tmp/calls"
check_candidate 1 configuration none unconfirmed DIGEST=invalid
check_candidate 1 migration migration-image unconfirmed FIXTURE_MIGRATE=fail
[[ ! -e "$tmp/deployed" ]]
check_candidate 1 revision-digest candidate-update confirmed FIXTURE_DIGEST=wrong
if grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"; then exit 1; fi
rm "$tmp/deployed"
check_candidate 1 candidate-routing revision-digest confirmed FIXTURE_PERCENT=80
if grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"; then exit 1; fi
rm "$tmp/deployed"
check_candidate 37 candidate-smoke smoke-image confirmed FIXTURE_SMOKE=fail
rm "$tmp/deployed"
check_candidate 0 candidate-smoke candidate-smoke confirmed
grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"
echo 'Release guards passed: branch, SHA, environment, migration, digest, traffic and private smoke.'

cat > "$tmp/curl" <<'MOCK'
#!/usr/bin/env bash
printf '%s' "${FIXTURE_EDGE_HTTP:-302 https://accounts.google.com/signin}"
MOCK
chmod 700 "$tmp/curl"
export GITHUB_EVENT_NAME=push
# Fail before updating or executing migration when the edge cannot be proved.
rm "$tmp/deployed"
for fixture in FIXTURE_EDGE_READ=denied FIXTURE_NEG_TARGET=marker FIXTURE_EDGE_HTTP='200 '; do
  : > "$tmp/calls"
  check_candidate 1 edge-preflight job-preflight unconfirmed "$fixture"
  if grep -Eq '^(jobs (update|execute)|services update)' "$tmp/calls"; then exit 1; fi
done
: > "$tmp/calls"
check_candidate 37 candidate-smoke smoke-image confirmed FIXTURE_SMOKE=fail
rm "$tmp/deployed"
check_candidate 0 candidate-smoke candidate-smoke confirmed
grep -q '^jobs execute principle-staging-app-migration$' "$tmp/calls"
if FIXTURE_HEAD=wrong bash scripts/ci/promote-staging-app.sh; then exit 1; fi
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fxq 'Staging promotion: Traffic update not attempted.'
if FIXTURE_IAP_ENABLED=false bash scripts/ci/promote-staging-app.sh; then exit 1; fi
if FIXTURE_EDGE_HTTP='200 ' bash scripts/ci/promote-staging-app.sh; then exit 1; fi
if FIXTURE_NEG_TARGET=marker bash scripts/ci/promote-staging-app.sh; then exit 1; fi
if FIXTURE_NEG_TAG=old bash scripts/ci/promote-staging-app.sh; then exit 1; fi
if FIXTURE_NEG_MASK=mask bash scripts/ci/promote-staging-app.sh; then exit 1; fi
if FIXTURE_EDGE_PROJECT=other-project bash scripts/ci/promote-staging-app.sh; then exit 1; fi
if FIXTURE_DIGEST=wrong bash scripts/ci/promote-staging-app.sh; then exit 1; fi
if FIXTURE_SMOKE_DIGEST=wrong bash scripts/ci/promote-staging-app.sh; then exit 1; fi
[[ ! -e "$tmp/promoted" ]]
if FIXTURE_ROUTED_REVISION=old bash scripts/ci/promote-staging-app.sh; then exit 1; fi
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fq 'Traffic update attempted; exact serving revision not confirmed.'
[[ -e "$tmp/promoted" && ! -e "$tmp/serving-smoked" ]]
rm "$tmp/promoted"
if FIXTURE_SERVING_SMOKE=fail bash scripts/ci/promote-staging-app.sh; then exit 1; fi
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fq 'Exact revision and digest observed at 100%; postchecks did not complete.'
[[ -e "$tmp/promoted" && -e "$tmp/serving-smoked" ]]
rm "$tmp/promoted" "$tmp/serving-smoked"
bash scripts/ci/promote-staging-app.sh
[[ -e "$tmp/serving-smoked" ]]
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fq 'private serving smoke and anonymous IAP redirects passed.'
echo 'Promotion guards passed: immutable revision, fixed IAP route, stale head, 100% traffic and private serving smoke.'
