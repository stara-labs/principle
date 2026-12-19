#!/usr/bin/env bash
set -euo pipefail
fake="$(mktemp -d)"
export fake
trap 'rm -rf -- "$fake"' EXIT
export PATH="$fake:$PATH"
export GITHUB_STEP_SUMMARY="$fake/summary"
export GITHUB_SHA="$(git rev-parse HEAD)" GITHUB_REF=refs/heads/main GITHUB_EVENT_NAME=push
export GITHUB_REPOSITORY=stara-labs/principle GITHUB_RUN_ID=11 GITHUB_RUN_ATTEMPT=1
export GITHUB_WORKFLOW_REF=stara-labs/principle/.github/workflows/staging-admin.yml@refs/heads/main
export DIGEST=us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/admin@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
cat >"$fake/gh" <<'STUB'
#!/usr/bin/env bash
case "$2" in
  */git/ref/heads/main)
    if [[ -f "$fake/update" && "$scenario" == moved ]]; then echo moved; else echo "$GITHUB_SHA"; fi ;;
  */environments/staging-admin-auto)
    echo '{"can_admins_bypass":false,"deployment_branch_policy":{"custom_branch_policies":true,"protected_branches":false},"protection_rules":[{"type":"branch_policy"}]}' ;;
  */deployment-branch-policies)
    [[ "$scenario" != unprotected ]] || exit 1
    echo '{"total_count":1,"branch_policies":[{"name":"main","type":"branch"}]}' ;;
  *) exit 1 ;;
esac
STUB
cat >"$fake/gcloud" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$*" == *"--project=principle-staging-202611 --region=us-central1"* ]]
echo sensitive-stub >&2
case "$2 $3 $4" in
  'services describe principle-staging-admin')
    suffix=prior
    if [[ -f "$fake/promoted" ]]; then suffix=r11-1; fi
    printf '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing","run.googleapis.com/default-url-disabled":"true"}},"status":{"traffic":[{"revisionName":"principle-staging-admin-%s","percent":100}]}}' "$suffix" ;;
  'services update principle-staging-admin')
    [[ "$*" == *"--image=$DIGEST --revision-suffix=r11-1 --no-traffic"* ]]
    touch "$fake/update" ;;
  'revisions describe principle-staging-admin-r11-1')
    [[ -f "$fake/update" ]]
    if [[ "$scenario" == mismatch ]]; then DIGEST=other; fi
    case "$scenario" in
      read_error) exit 1 ;;
      missing) version=null ;;
      wrong) version='"17"' ;;
      alias) version='"latest"' ;;
      *) version='"18"' ;;
    esac
    printf '{"metadata":{"name":"principle-staging-admin-r11-1"},"status":{"imageDigest":"%s","conditions":[{"type":"Ready","status":"True"}]},"spec":{"containers":[{"volumeMounts":[{"name":"config","mountPath":"/var/run/operator"}]}],"volumes":[{"name":"config","secret":{"secretName":"staging-admin-config","items":[{"key":%s,"path":"config.json"}]}}],"serviceAccountName":"stage-admin-runtime@principle-staging-202611.iam.gserviceaccount.com"}}' "$DIGEST" "$version" ;;
  'services update-traffic principle-staging-admin')
    [[ "$*" == *"--to-revisions=principle-staging-admin-r11-1=100"* ]]
    touch "$fake/promoted" ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$fake/gh" "$fake/gcloud"
fail_case() {
  printf '%s failed (%s)\n' "$scenario" "$1" >&2
  exit 1
}

for scenario in unprotected unpinned mismatch read_error missing wrong alias moved success; do
  export scenario EXPECTED_CONFIG_VERSION=18
  if [[ "$scenario" == unpinned ]]; then unset EXPECTED_CONFIG_VERSION; fi
  rm -f "$fake/update" "$fake/promoted" "$fake/summary"
  status=0
  bash scripts/ci/staging-admin-release.sh >"$fake/log" 2>&1 || status=$?
  if grep -q sensitive-stub "$fake/log"; then fail_case 'sensitive output'; fi
  if [[ "$scenario" == success ]]; then
    [[ $status == 0 ]] || fail_case 'release exit'
    [[ -f "$fake/promoted" ]] || fail_case 'promotion missing'
    grep -q "$DIGEST" "$fake/summary" || fail_case 'digest missing'
    grep -q 'config version 18' "$fake/summary" || fail_case 'pinned version missing'
  else
    [[ $status != 0 ]] || fail_case 'unexpected success'
    [[ ! -f "$fake/promoted" ]] || fail_case 'unexpected promotion'
    [[ ! -f "$fake/summary" ]] || fail_case 'unexpected success summary'
    if [[ "$scenario" == unprotected || "$scenario" == unpinned ]]; then
      [[ ! -f "$fake/update" ]] || fail_case 'unexpected update'
    else
      [[ -f "$fake/update" ]] || fail_case 'candidate step missing'
    fi
  fi
done
