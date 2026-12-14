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
GITHUB_EVENT_NAME=push bash scripts/ci/staging-app-gate.sh
GITHUB_EVENT_NAME=push bash scripts/ci/staging-app-gate.sh staging-image-publish
if GITHUB_EVENT_NAME=pull_request bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if GITHUB_EVENT_NAME=push GITHUB_WORKFLOW_REF=untrusted bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if GITHUB_EVENT_NAME=push FIXTURE_HEAD=wrong bash scripts/ci/staging-app-gate.sh; then exit 1; fi
if GITHUB_EVENT_NAME=push FIXTURE_REVIEW=false bash scripts/ci/staging-app-gate.sh; then exit 1; fi

export PROJECT=principle-staging-202611 REGION=us-central1 GITHUB_RUN_ID=42 GITHUB_RUN_ATTEMPT=1 GITHUB_STEP_SUMMARY="$tmp/summary"
export DIGEST="us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:$(printf '%064d' 0)"
cat > "$tmp/gcloud" <<'MOCK'
#!/usr/bin/env bash
set -eu
printf '%s %s %s\n' "$2" "$3" "$4" >> "$FIXTURE/calls"
case "$2 $3 $4" in
  "docker images describe")
    [[ "$5" == "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app:$EXPECTED_SHA-42-1" ]] || exit 99
    [[ " $* " == *" --format=value(image_summary.digest) "* ]]
    printf '%s\n' "${FIXTURE_REGISTRY_DIGEST:-${DIGEST##*@}}";;
  "services describe principle-staging-app")
    if [[ -e "$FIXTURE/deployed" ]]; then
      pct="${FIXTURE_PERCENT:-100}"
      printf '{"status":{"url":"https://app-hash-uc.a.run.app","traffic":[{"revisionName":"old","percent":%s},{"revisionName":"principle-staging-app-42-1","tag":"candidate","url":"https://candidate---app-hash-uc.a.run.app"}]}}\n' "$pct"
    else
      printf '%s\n' '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},"status":{"url":"https://app-hash-uc.a.run.app","traffic":[{"revisionName":"old","percent":100}]}}'
    fi;;
  "jobs describe principle-staging-app-migration"|"jobs describe principle-staging-app-smoke") echo "$4";;
  "jobs update principle-staging-app-migration"|"jobs update principle-staging-app-smoke") :;;
  "jobs execute principle-staging-app-migration") [[ "${FIXTURE_MIGRATE:-pass}" == pass ]];;
  "services update principle-staging-app")
    [[ " $* " == *" --no-traffic "* && " $* " == *" --tag candidate "* ]]
    touch "$FIXTURE/deployed";;
  "revisions describe principle-staging-app-42-1") echo "${FIXTURE_DIGEST:-$DIGEST}";;
  "jobs execute principle-staging-app-smoke") [[ " $* " == *" --wait "* && " $* " == *"APP_ORIGIN=https://candidate---app-hash-uc.a.run.app,"* ]];;
  *) exit 99;;
esac
MOCK
chmod 700 "$tmp/gcloud"
bash scripts/ci/staging-image-handoff.sh
if FIXTURE_REGISTRY_DIGEST=unexpected bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
if DIGEST="example.invalid/app@${DIGEST##*@}" bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
if GITHUB_RUN_ATTEMPT=2 bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
if EXPECTED_SHA=wrong bash scripts/ci/staging-image-handoff.sh; then exit 1; fi
if FIXTURE_MIGRATE=fail bash scripts/ci/verify-staging-app-candidate.sh; then exit 1; fi
[[ ! -e "$tmp/deployed" ]]
if FIXTURE_DIGEST=wrong bash scripts/ci/verify-staging-app-candidate.sh; then exit 1; fi
if grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"; then exit 1; fi
rm "$tmp/deployed"
if FIXTURE_PERCENT=80 bash scripts/ci/verify-staging-app-candidate.sh; then exit 1; fi
if grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"; then exit 1; fi
rm "$tmp/deployed"
bash scripts/ci/verify-staging-app-candidate.sh
grep -q '^jobs execute principle-staging-app-smoke$' "$tmp/calls"
grep -q 'protected hostname was not changed' "$GITHUB_STEP_SUMMARY"
echo 'Release guards passed: branch, SHA, environment, migration, digest, traffic and private smoke.'
