#!/usr/bin/env bash
set -euo pipefail
root="$(mktemp -d)"
trap 'rm -rf -- "$root"' EXIT
export PATH="$root:$PATH"
GITHUB_SHA="$(git rev-parse HEAD)"
export GITHUB_SHA GITHUB_REF=refs/heads/main GITHUB_EVENT_NAME=push
export GITHUB_REPOSITORY=stara-labs/principle GITHUB_RUN_ID=11 GITHUB_RUN_ATTEMPT=1
export GITHUB_WORKFLOW_REF=stara-labs/principle/.github/workflows/staging-admin.yml@refs/heads/main
export DIGEST=us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/admin@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

cat >"$root/gh" <<'STUB'
#!/usr/bin/env bash
set -eu
echo sensitive-stub >&2
case "$2" in
  */git/ref/heads/main)
    if [[ "$scenario" == stale_main || ( -f "$state/update" && "$scenario" == moved ) ]]; then
      echo moved
    else
      echo "$GITHUB_SHA"
    fi
    # A failed API read may leave apparently valid output.
    [[ "$scenario" != main_read_error ]] || exit 1 ;;
  */environments/staging-admin-auto)
    bypass=false
    if [[ "$scenario" == allows_bypass ]]; then bypass=true; fi
    cat <<JSON
{
  "can_admins_bypass":$bypass,
  "deployment_branch_policy":{"custom_branch_policies":true,"protected_branches":false},
  "protection_rules":[{"type":"branch_policy"}]
}
JSON
    ;;
  */deployment-branch-policies)
    [[ "$scenario" != unprotected ]] || exit 1
    echo '{"total_count":1,"branch_policies":[{"name":"main","type":"branch"}]}' ;;
  *) exit 1 ;;
esac
STUB

cat >"$root/gcloud" <<'STUB'
#!/usr/bin/env bash
set -eu
echo sensitive-stub >&2
if [[ "$1 $2 $3" == 'artifacts docker images' ]]; then
  [[ "$4" == describe && "$5" == "$IMAGE:$GITHUB_SHA-11-1" ]] || exit 1
  if [[ "$scenario" == registry_mismatch ]]; then echo other; else echo "$DIGEST"; fi
  [[ "$scenario" != registry_error ]] || exit 1
  exit 0
fi
[[ "$*" == *"--project=principle-staging-202611 --region=us-central1"* ]] || exit 1

describe_service() {
  tagged=
  generation=10
  suffix=prior
  percent=100
  if [[ -f "$state/promotion" ]]; then
    suffix=r11-1
    if [[ "$scenario" == tag_retained ]]; then tagged=',{"tag":"verify-r11-1","revisionName":"principle-staging-admin-r11-1"}'; fi
    if [[ "$scenario" == promotion_not_confirmed ]]; then suffix=prior; fi
  elif [[ -f "$state/update" ]]; then
    tagged=',{"tag":"verify-r11-1","revisionName":"principle-staging-admin-r11-1"}'
    case "$scenario" in
      no_tag) tagged= ;;
      other_tag) tagged=',{"tag":"verify-r11-1","revisionName":"other"}' ;;
      allocated) tagged=',{"tag":"verify-r11-1","revisionName":"principle-staging-admin-r11-1","percent":1}' ;;
      stale_generation) generation=9 ;;
    esac
    if [[ "$scenario" == traffic_moved ]]; then suffix=changed; fi
  elif [[ "$scenario" == partial_traffic ]]; then
    percent=50
  fi
  cat <<JSON
{
  "metadata": {"generation":10,"annotations": {
    "run.googleapis.com/ingress":"internal-and-cloud-load-balancing",
    "run.googleapis.com/default-url-disabled":"true"
  }},
  "status":{"observedGeneration":$generation,"traffic":[{"revisionName":"principle-staging-admin-$suffix","percent":$percent}$tagged]}
}
JSON
  if [[ -f "$state/update" && "$scenario" == traffic_read_error ]]; then exit 1; fi
  if [[ -f "$state/promotion" && "$scenario" == final_read_error ]]; then exit 1; fi
}

describe_candidate() {
  [[ -f "$state/update" ]] || exit 1
  version='"18"'
  ready=True
  healthy=True
  directory=""
  account=stage-admin-runtime
  case "$scenario" in
    directory_on|unexpected_directory) directory=',{"name":"OPERATOR_DIRECTORY","value":"enabled"}' ;;
    mismatch) DIGEST=other ;;
    missing) version=null ;;
    wrong) version='"17"' ;;
    alias) version='"latest"' ;;
    not_ready) ready=False ;;
    unhealthy) healthy=False ;;
    wrong_identity) account=other ;;
  esac
  cat <<JSON
{
  "metadata":{"name":"principle-staging-admin-r11-1"},
  "status":{"imageDigest":"$DIGEST","conditions":[{"type":"Ready","status":"$ready"},{"type":"Active","status":"True"},{"type":"ContainerHealthy","status":"$healthy"}]},
  "spec":{
    "containers":[{"env":[{"name":"OPERATOR_ENV","value":"staging"}$directory],"startupProbe":{"tcpSocket":{"port":8080}},"volumeMounts":[{"name":"config","mountPath":"/var/run/operator"}]}],
    "volumes":[{"name":"config","secret":{"secretName":"staging-admin-config",
      "items":[{"key":$version,"path":"config.json"}]}}],
    "serviceAccountName":"$account@principle-staging-202611.iam.gserviceaccount.com"
  }
}
JSON
  [[ "$scenario" != read_error ]] || exit 1
}

case "$2 $3 $4" in
  'services describe principle-staging-admin') describe_service ;;
  'services update principle-staging-admin')
    touch "$state/update"
    [[ "$*" == *"--image=$DIGEST --revision-suffix=r11-1 --no-traffic --tag=verify-r11-1"* ]] || exit 1
    [[ "$scenario" != update_error ]] || exit 1 ;;
  'revisions describe principle-staging-admin-r11-1') describe_candidate ;;
  'services update-traffic principle-staging-admin')
    [[ "$*" == *"--remove-tags=verify-r11-1"* ]] || exit 1
    if [[ "$*" != *"--to-revisions"* ]]; then
      touch "$state/cleanup"
      exit 0
    fi
    touch "$state/promotion"
    [[ "$*" == *"--to-revisions=principle-staging-admin-r11-1=100"* ]] || exit 1
    [[ "$scenario" != promotion_error ]] || exit 1 ;;
  *) exit 1 ;;
esac
STUB
cat >"$root/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  tag) [[ "$2" == "$CHECKED_IMAGE" && "$3" == "$IMAGE:$GITHUB_SHA-11-1" ]] || exit 1 ;;
  push)
    touch "$state/push"
    [[ "$2" == "$IMAGE:$GITHUB_SHA-11-1" && "$scenario" != push_error ]] || exit 1 ;;
  image)
    [[ "$2" == inspect ]] || exit 1
    echo sensitive-stub >&2
    echo "$DIGEST"
    if [[ "$scenario" == duplicate_digest ]]; then echo "$DIGEST"; fi
    [[ "$scenario" != inspect_error ]] || exit 1 ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$root/gh" "$root/gcloud" "$root/docker"

fail_case() {
  printf '%s failed (%s)\n' "$scenario" "$1" >&2
  exit 1
}

publish_case() (
  unset EXPECTED_DIRECTORY
  export scenario="$1" state="$root/publish-$1" EXPECTED_SHA="$GITHUB_SHA"
  export CHECKED_IMAGE=principle-staging-admin:local IMAGE="${DIGEST%@*}" PROJECT=principle-staging-202611
  export GITHUB_OUTPUT="$state/output"
  mkdir "$state"
  if [[ "$scenario" == other_image ]]; then export IMAGE=other; fi
  if [[ "$scenario" == wrong_commit ]]; then export EXPECTED_SHA=other; fi
  status=0
  bash scripts/ci/staging-admin-publish.sh >"$state/log" 2>&1 || status=$?
  if grep -q sensitive-stub "$state/log"; then fail_case 'sensitive output'; fi
  if [[ "$2" == before_push ]]; then
    [[ ! -f "$state/push" ]] || fail_case 'unexpected push'
  else
    [[ -f "$state/push" ]] || fail_case 'push missing'
  fi
  if [[ "$2" == success ]]; then
    [[ $status == 0 ]] || fail_case 'publication exit'
    grep -Fxq "digest=$DIGEST" "$GITHUB_OUTPUT" || fail_case 'missing digest'
  else
    [[ $status != 0 ]] || fail_case 'unexpected publication success'
    [[ ! -f "$GITHUB_OUTPUT" ]] || fail_case 'unconfirmed digest'
    grep -Fq "stopped at $3." "$state/log" || fail_case 'wrong publication phase'
  fi
  printf 'Passed publication %s\n' "$scenario"
)

publish_case other_image before_push 'staging repository'
publish_case wrong_commit before_push 'expected commit'
publish_case main_read_error before_push 'main read'
publish_case unprotected before_push 'main-only policy'
publish_case push_error after_push 'image push'
publish_case inspect_error after_push 'local digest read'
publish_case duplicate_digest after_push 'local digest'
publish_case registry_error after_push 'registry read'
publish_case registry_mismatch after_push 'registry digest'
publish_case success success

# Each subshell owns its environment and mutation journal. Check the ordered
# observations together so a later denial cannot hide an earlier mutation.
run_case() (
  unset EXPECTED_DIRECTORY
  export scenario="$1" state="$root/$1" EXPECTED_CONFIG_VERSION=18
  export GITHUB_STEP_SUMMARY="$state/summary"
  mkdir "$state"
  case "$scenario" in
    other_event) export GITHUB_EVENT_NAME=pull_request ;;
    other_repo) export GITHUB_REPOSITORY=other/principle ;;
    other_branch) export GITHUB_REF=refs/heads/other ;;
    other_workflow) export GITHUB_WORKFLOW_REF=other ;;
    invalid_sha) export GITHUB_SHA=invalid ;;
    other_checkout) export GITHUB_SHA=0000000000000000000000000000000000000000 ;;
    bad_digest) export DIGEST="${DIGEST%?}" ;;
    wrong_registry) export DIGEST="other/${DIGEST}" ;;
    bad_run) export GITHUB_RUN_ATTEMPT=other ;;
    unpinned) unset EXPECTED_CONFIG_VERSION ;;
    latest) export EXPECTED_CONFIG_VERSION=latest ;;
    directory_on|missing_directory) export EXPECTED_DIRECTORY=enabled ;;
    bad_directory) export EXPECTED_DIRECTORY=yes ;;
  esac

  status=0
  bash scripts/ci/staging-admin-release.sh >"$state/log" 2>&1 || status=$?
  if grep -q sensitive-stub "$state/log"; then fail_case 'sensitive output'; fi
  if [[ "$2" == success ]]; then
    [[ $status == 0 ]] || fail_case 'release exit'
    grep -Fq "$DIGEST" "$state/summary" || fail_case 'digest missing'
    grep -Fq 'config version 18' "$state/summary" || fail_case 'pinned version missing'
  else
    [[ $status != 0 ]] || fail_case 'unexpected success'
    [[ ! -f "$state/summary" ]] || fail_case 'unexpected success summary'
    grep -Fq "stopped at $3." "$state/log" || fail_case 'wrong failure phase'
  fi
  if [[ "$2" == before_update ]]; then
    [[ ! -f "$state/update" ]] || fail_case 'unexpected update'
  else
    [[ -f "$state/update" ]] || fail_case 'candidate step missing'
  fi
  if [[ "$2" == after_promotion || "$2" == success ]]; then
    [[ -f "$state/promotion" ]] || fail_case 'promotion missing'
  else
    [[ ! -f "$state/promotion" ]] || fail_case 'unexpected promotion'
  fi
  case "$scenario" in
    unhealthy|moved|wrong) [[ -f "$state/cleanup" ]] || fail_case 'own tag not removed' ;;
    other_tag|allocated|traffic_moved|stale_generation|traffic_read_error|success)
      [[ ! -f "$state/cleanup" ]] || fail_case 'unsafe tag cleanup' ;;
  esac
  printf 'Passed %s\n' "$scenario"
)

run_case bad_digest before_update 'image digest'
run_case wrong_registry before_update 'image digest'
run_case bad_run before_update 'run identity'
run_case unpinned before_update 'configuration pin'
run_case latest before_update 'configuration pin'
run_case other_event before_update 'push event'
run_case other_repo before_update 'repository'
run_case other_branch before_update 'main branch'
run_case other_workflow before_update 'workflow'
run_case invalid_sha before_update 'commit format'
run_case other_checkout before_update 'checkout revision'
run_case stale_main before_update 'current main'
run_case main_read_error before_update 'main read'
run_case allows_bypass before_update 'environment protection'
run_case unprotected before_update 'main-only policy'
run_case partial_traffic before_update 'initial traffic'

run_case bad_directory before_update 'directory pin'
run_case unexpected_directory before_promotion 'candidate verification'
run_case missing_directory before_promotion 'candidate verification'
run_case directory_on success
run_case update_error before_promotion 'candidate update'
for defect in mismatch read_error missing wrong alias not_ready unhealthy wrong_identity; do
  run_case "$defect" before_promotion 'candidate verification'
done
run_case moved before_promotion 'current main'
run_case traffic_moved before_promotion 'traffic changed before promotion'
for defect in no_tag other_tag allocated stale_generation; do
  run_case "$defect" before_promotion 'traffic read before promotion'
done
run_case tag_retained after_promotion 'traffic read after promotion'
run_case traffic_read_error before_promotion 'traffic read before promotion'

run_case promotion_error after_promotion 'promotion'
run_case promotion_not_confirmed after_promotion 'promotion verification'
run_case final_read_error after_promotion 'traffic read after promotion'
run_case success success
