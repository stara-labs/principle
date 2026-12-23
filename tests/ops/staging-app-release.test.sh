#!/usr/bin/env bash
set -euo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
expect_rejection() {
  local scenario="$1"
  shift
  local status=0
  "$@" || status=$?
  if [[ "$status" == 0 || "$status" == 126 || "$status" == 127 || ( "$1" == grep && "$status" != 1 ) ]]; then
    printf 'Unexpected result at line %s (%s)\n' "${BASH_LINENO[0]}" "$scenario" >&2
    exit 1
  fi
}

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
    [[ "${FIXTURE_MANUAL_READ:-ok}" == ok ]] || exit 1
    default_rules='[{"type":"branch_policy"}]'
    jq -nc --argjson rules "${FIXTURE_MANUAL_RULES:-$default_rules}" --argjson bypass "${FIXTURE_BYPASS:-false}" '
      {can_admins_bypass:$bypass,deployment_branch_policy:{custom_branch_policies:true,protected_branches:false},
       protection_rules:$rules}';;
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
expect_rejection 'customer gate must exclude candidate identities' grep -Eq 'STAGING_APP_WIF_PROVIDER|github-staging-app/providers|stage-app-(release|publish)@' <<<"$candidate"
grep -Fq 'vars.STAGING_APP_WIF_PROVIDER' .github/workflows/staging-app.yml
echo 'Manual preflight and candidate receive the same operation input'
sed -n '/^env:$/,/^jobs:$/p' .github/workflows/staging-app.yml | grep -Fxq '  OPERATION: ${{ inputs.operation }}'

export GITHUB_WORKFLOW_REF=stara-labs/principle/.github/workflows/staging-app.yml@refs/heads/main
export OPERATION=publish-only
echo 'Manual staging accepts publish-only with main branch protection alone'
bash scripts/ci/staging-app-gate.sh
echo 'Manual staging accepts explicit candidate verification with the same protection'
OPERATION=verify-candidate bash scripts/ci/staging-app-gate.sh
OPERATION='' expect_rejection 'missing manual operation' bash scripts/ci/staging-app-gate.sh
OPERATION=deploy expect_rejection 'unknown manual operation' bash scripts/ci/staging-app-gate.sh
GITHUB_WORKFLOW_REF=untrusted expect_rejection 'wrong manual workflow' bash scripts/ci/staging-app-gate.sh
expect_rejection 'production environment is outside staging' bash scripts/ci/staging-app-gate.sh production
GITHUB_REF=refs/heads/not-main expect_rejection 'non-main ref' bash scripts/ci/staging-app-gate.sh
FIXTURE_HEAD=wrong expect_rejection 'stale head' bash scripts/ci/staging-app-gate.sh
FIXTURE_MANUAL_READ=fail expect_rejection 'manual environment unavailable' bash scripts/ci/staging-app-gate.sh
FIXTURE_MANUAL_RULES='[]' expect_rejection 'missing manual branch protection' bash scripts/ci/staging-app-gate.sh
FIXTURE_MANUAL_RULES='[{"type":"required_reviewers"},{"type":"branch_policy"}]' expect_rejection 'manual policy transition incomplete' bash scripts/ci/staging-app-gate.sh
FIXTURE_BYPASS=true expect_rejection 'bypass enabled' bash scripts/ci/staging-app-gate.sh
FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"*","type":"branch"}]}' expect_rejection 'wildcard policy' bash scripts/ci/staging-app-gate.sh
FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"main","type":"tag"}]}' expect_rejection 'manual policy names a tag' bash scripts/ci/staging-app-gate.sh
FIXTURE_RULES='{"total_count":2,"branch_policies":[{"name":"main","type":"branch"},{"name":"other","type":"branch"}]}' expect_rejection 'extra permitted ref' bash scripts/ci/staging-app-gate.sh

expect_rejection 'manual app workflow cannot select the publisher' bash scripts/ci/staging-app-gate.sh staging-image-publish
export GITHUB_WORKFLOW_REF=stara-labs/principle/.github/workflows/staging-image-publish.yml@refs/heads/main
expect_rejection 'publisher cannot select the manual app environment' bash scripts/ci/staging-app-gate.sh
bash scripts/ci/staging-app-gate.sh staging-image-publish
expect_rejection 'unknown gate' bash scripts/ci/staging-app-gate.sh unknown
FIXTURE_PUBLISH_RULES='[{"type":"required_reviewers"}]' expect_rejection 'publish lacks branch policy' bash scripts/ci/staging-app-gate.sh staging-image-publish
FIXTURE_PUBLISH_RULES='[]' expect_rejection 'publish lacks protection' bash scripts/ci/staging-app-gate.sh staging-image-publish
FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"*","type":"branch"}]}' expect_rejection 'publish wildcard policy' bash scripts/ci/staging-app-gate.sh staging-image-publish
FIXTURE_HEAD=wrong expect_rejection 'publish stale head' bash scripts/ci/staging-app-gate.sh staging-image-publish

GITHUB_EVENT_NAME=push bash scripts/ci/staging-app-gate.sh staging-app-auto
GITHUB_EVENT_NAME=push expect_rejection 'push on manual gate' bash scripts/ci/staging-app-gate.sh
expect_rejection 'manual trigger on automatic gate' bash scripts/ci/staging-app-gate.sh staging-app-auto
GITHUB_EVENT_NAME=push FIXTURE_RULES='{"total_count":1,"branch_policies":[{"name":"main","type":"tag"}]}' expect_rejection 'tag policy on automatic gate' bash scripts/ci/staging-app-gate.sh staging-app-auto
GITHUB_EVENT_NAME=push bash scripts/ci/staging-app-gate.sh staging-image-publish
GITHUB_EVENT_NAME=pull_request expect_rejection 'pull request event' bash scripts/ci/staging-app-gate.sh
GITHUB_EVENT_NAME=push GITHUB_WORKFLOW_REF=untrusted expect_rejection 'untrusted workflow' bash scripts/ci/staging-app-gate.sh staging-app-auto
GITHUB_EVENT_NAME=push FIXTURE_HEAD=wrong expect_rejection 'automatic release stale head' bash scripts/ci/staging-app-gate.sh staging-app-auto
GITHUB_EVENT_NAME=push FIXTURE_AUTO_RULES='[{"type":"required_reviewers"},{"type":"branch_policy"}]' expect_rejection 'automatic gate with incompatible reviewers' bash scripts/ci/staging-app-gate.sh staging-app-auto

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
GITHUB_EVENT_NAME=push RELEASE_ENABLED=true FIXTURE_AUTO_RULES='[]' expect_rejection 'enabled release without protection' bash scripts/ci/staging-main-preflight.sh
[[ ! -s "$GITHUB_OUTPUT" ]]

export PROJECT=principle-staging-202611 REGION=us-central1 GITHUB_RUN_ID=42 GITHUB_RUN_ATTEMPT=1 GITHUB_STEP_SUMMARY="$tmp/summary"
export DIGEST="us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:$(printf '%064d' 0)"
export MIGRATION_DIGEST="${DIGEST%/*}/database-tools@sha256:$(printf '%064d' 1)"
export FIXTURE_JOB_IMAGE="$MIGRATION_DIGEST"
export MIGRATION_INSTANCE="$PROJECT:$REGION:synthetic-fixture"
cat > "$tmp/gcloud" <<'MOCK'
#!/usr/bin/env bash
set -eu
printf '%s %s %s\n' "$2" "$3" "$4" >> "$FIXTURE/calls"
if [[ "${FIXTURE_NOISY:-}" == yes ]]; then
  echo 'sensitive-cloud-error https://example.invalid/ Authorization: Bearer private-token' >&2
  if [[ "$3" == execute && "$4" == *-smoke ]]; then echo 'sensitive-cloud-response'; fi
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
      jq -n --arg target "${FIXTURE_SERVICE_TARGET-$MIGRATION_INSTANCE}" '
        {metadata:{annotations:{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},
          spec:{template:{spec:{containers:[{env:[{name:"CLOUD_SQL_INSTANCE",value:$target}]}]}}},
          status:{url:"https://app-hash-uc.a.run.app",traffic:[{revisionName:"old",percent:100}]}}'
    fi;;
  "jobs describe principle-staging-app-migration")
    if [[ " $* " == *" --format=json "* ]]; then
      [[ "${FIXTURE_READ:-ok}" == ok ]] || exit 1
      jq -n --arg target "${FIXTURE_JOB_TARGET-$MIGRATION_INSTANCE}" --arg image "$FIXTURE_JOB_IMAGE" --arg action "${FIXTURE_ACTION:-migrate}" '
        {spec:{template:{spec:{template:{spec:{
          serviceAccountName:"stage-app-migration@principle-staging-202611.iam.gserviceaccount.com",
          containers:[{image:$image,env:[{name:"CLOUD_SQL_INSTANCE",value:$target}],command:["sh","-c"],args:[("node src/migrate.ts " + $action + " && node src/migrate.ts seed")]}]
        }}}}}}'
    else echo "$4"; fi;;
  "jobs describe principle-staging-app-smoke")
    if [[ " $* " == *" --format=value(spec.template.spec.template.spec.containers[0].image) "* ]]; then
      echo "${FIXTURE_SMOKE_DIGEST:-$DIGEST}"
    else echo "$4"; fi;;
  "jobs update principle-staging-app-smoke") :;;
  "jobs execute principle-staging-app-migration")
    [[ "${FIXTURE_MIGRATE:-pass}" == pass ]] || exit 1
    jq -n --arg target "${FIXTURE_EXECUTION_TARGET-$MIGRATION_INSTANCE}" --arg image "$FIXTURE_JOB_IMAGE" '
      {spec:{template:{spec:{containers:[{image:$image,env:[{name:"CLOUD_SQL_INSTANCE",value:$target}]}]}}}}';;
  "services update principle-staging-app")
    [[ " $* " == *" --no-traffic "* && " $* " == *" --tag candidate "* ]]
    touch "$FIXTURE/deployed";;
  "revisions describe principle-staging-app-42-1")
    if [[ " $* " == *" --format=json "* ]]; then
      jq -n --arg target "${FIXTURE_COLD_TARGET-$MIGRATION_INSTANCE}" --arg digest "${FIXTURE_DIGEST:-$DIGEST}" '
        {status:{imageDigest:$digest},spec:{containers:[{env:[{name:"CLOUD_SQL_INSTANCE",value:$target}]}]}}'
    else echo "${FIXTURE_DIGEST:-$DIGEST}"; fi;;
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
FIXTURE_REGISTRY_DIGEST=unexpected expect_rejection 'unexpected registry digest' bash scripts/ci/staging-image-handoff.sh
DIGEST="example.invalid/app@${DIGEST##*@}" expect_rejection 'foreign image' bash scripts/ci/staging-image-handoff.sh
GITHUB_RUN_ATTEMPT=2 expect_rejection 'repeat run' bash scripts/ci/staging-image-handoff.sh
EXPECTED_SHA=wrong expect_rejection 'wrong commit' bash scripts/ci/staging-image-handoff.sh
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
# Both paths execute the job without ever replacing its image.
for fixture in FIXTURE_READ=fail FIXTURE_ACTION=migrate-onboarding FIXTURE_JOB_IMAGE="$DIGEST" \
    MIGRATION_DIGEST= MIGRATION_DIGEST="$DIGEST" FIXTURE_JOB_IMAGE="${MIGRATION_DIGEST%:*}:$(printf '%064d' 2)"; do
  : > "$tmp/calls"
  echo "Reject migration drift: $fixture"
  check_candidate 1 migration-image job-preflight unconfirmed "$fixture"
  expect_rejection 'migration drift must stop before writes' grep -Eq '^(jobs (update|execute)|services update)' "$tmp/calls"
done
# Neither a previously frozen job nor a customer image is a Prisma tool.
: > "$tmp/calls"
check_candidate 1 migration-image job-preflight unconfirmed MIGRATION_DIGEST= FIXTURE_JOB_IMAGE="$DIGEST"
expect_rejection 'legacy app cannot run migrations' grep -q '^jobs execute' "$tmp/calls"
: > "$tmp/calls"
for drift in MIGRATION_INSTANCE= FIXTURE_SERVICE_TARGET=another FIXTURE_JOB_TARGET=another FIXTURE_JOB_TARGET=; do
  : > "$tmp/calls"
  echo "Reject unbound target: $drift"
  check_candidate 1 database-target migration-image unconfirmed "$drift"
  expect_rejection 'target mismatch before execution' grep -Eq '^(jobs (update|execute)|services update)' "$tmp/calls"
done
check_candidate 1 migration database-target unconfirmed FIXTURE_MIGRATE=fail
check_candidate 1 execution-target migration unconfirmed FIXTURE_EXECUTION_TARGET=another
[[ ! -e "$tmp/deployed" ]]
check_candidate 1 revision-digest candidate-update confirmed FIXTURE_DIGEST=wrong
expect_rejection 'smoke ran after digest mismatch' grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"
rm "$tmp/deployed"
check_candidate 1 revision-target revision-digest confirmed FIXTURE_COLD_TARGET=another
expect_rejection 'smoke ran against another database' grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"
rm "$tmp/deployed"
check_candidate 1 candidate-routing revision-target confirmed FIXTURE_PERCENT=80
expect_rejection 'smoke ran after routing mismatch' grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"
rm "$tmp/deployed"
check_candidate 37 candidate-smoke smoke-image confirmed FIXTURE_SMOKE=fail
rm "$tmp/deployed"
check_candidate 0 candidate-smoke candidate-smoke confirmed
grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"
expect_rejection 'manual release must preserve the migration job' grep -q '^jobs update principle-staging-app-migration' "$tmp/calls"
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
  expect_rejection 'unexpected changes during readback' grep -Eq '^(jobs (update|execute)|services update)' "$tmp/calls"
done
: > "$tmp/calls"
check_candidate 37 candidate-smoke smoke-image confirmed FIXTURE_SMOKE=fail
rm "$tmp/deployed"
check_candidate 0 candidate-smoke candidate-smoke confirmed
expect_rejection 'automatic release must preserve the migration job' grep -q '^jobs update principle-staging-app-migration' "$tmp/calls"
grep -q '^jobs execute principle-staging-app-migration$' "$tmp/calls"
export GITHUB_OUTPUT="$tmp/promotion-output"
FIXTURE_HEAD=wrong expect_rejection 'promotion stale head' bash scripts/ci/promote-staging-app.sh
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fxq 'Staging promotion: Traffic update not attempted.'
FIXTURE_IAP_ENABLED=false expect_rejection 'disabled IAP' bash scripts/ci/promote-staging-app.sh
FIXTURE_EDGE_HTTP='200 ' expect_rejection 'unprotected edge' bash scripts/ci/promote-staging-app.sh
FIXTURE_NEG_TARGET=marker expect_rejection 'marker target' bash scripts/ci/promote-staging-app.sh
FIXTURE_NEG_TAG=old expect_rejection 'stale tag' bash scripts/ci/promote-staging-app.sh
FIXTURE_NEG_MASK=mask expect_rejection 'unexpected mask' bash scripts/ci/promote-staging-app.sh
FIXTURE_EDGE_PROJECT=other-project expect_rejection 'foreign project' bash scripts/ci/promote-staging-app.sh
FIXTURE_DIGEST=wrong expect_rejection 'candidate digest mismatch' bash scripts/ci/promote-staging-app.sh
FIXTURE_SMOKE_DIGEST=wrong expect_rejection 'smoke digest mismatch' bash scripts/ci/promote-staging-app.sh
[[ ! -e "$tmp/promoted" ]]
FIXTURE_ROUTED_REVISION=old expect_rejection 'stale traffic' bash scripts/ci/promote-staging-app.sh
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fq 'Traffic update attempted; exact serving revision not confirmed.'
[[ -e "$tmp/promoted" && ! -e "$tmp/serving-smoked" ]]
rm "$tmp/promoted"
FIXTURE_SERVING_SMOKE=fail expect_rejection 'failed serving smoke' bash scripts/ci/promote-staging-app.sh
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fq 'Exact revision and digest observed at 100%; postchecks did not complete.'
[[ -e "$tmp/promoted" && -e "$tmp/serving-smoked" ]]
rm "$tmp/promoted" "$tmp/serving-smoked"
[[ ! -s "$GITHUB_OUTPUT" ]] || { echo 'Failed promotion emitted a verified revision' >&2; exit 1; }
bash scripts/ci/promote-staging-app.sh
[[ "$(cat "$GITHUB_OUTPUT")" == 'verified_revision=principle-staging-app-42-1' ]] || {
  echo 'Verified revision did not match the serving attempt' >&2
  exit 1
}
[[ -e "$tmp/serving-smoked" ]]
tail -n1 "$GITHUB_STEP_SUMMARY" | grep -Fq 'private serving smoke and anonymous IAP redirects passed.'
echo 'Promotion guards passed: immutable revision, fixed IAP route, stale head, 100% traffic and private serving smoke.'
python3 tests/ops/staging-receipt.test.py
