#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == stara-labs/principle && "$GITHUB_REF" == refs/heads/main ]] || exit 1
environment="${1:-staging-app}"
case "$GITHUB_EVENT_NAME:$environment" in
  workflow_dispatch:staging-app)
    workflow=staging-app
    [[ "${OPERATION:-}" == publish-only || "${OPERATION:-}" == verify-candidate ]] || exit 1
    ;;
  workflow_dispatch:staging-image-publish|push:staging-image-publish|push:staging-app-auto)
    workflow=staging-image-publish ;;
  *) exit 1 ;;
esac
[[ "${GITHUB_WORKFLOW_REF:-}" == "stara-labs/principle/.github/workflows/$workflow.yml@refs/heads/main" ]] || exit 1
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ && "$GITHUB_SHA" == "$EXPECTED_SHA" && "$(git rev-parse HEAD)" == "$EXPECTED_SHA" ]] || exit 1
[[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" == "$EXPECTED_SHA" ]] || {
  echo 'The approved main commit moved. Start a new reviewed run.' >&2
  exit 1
}
# Check the existing staging environment before requesting its OIDC identity.
# Each workflow retains its own identity and the same main-only branch policy.
gh api "repos/$GITHUB_REPOSITORY/environments/$environment" | jq -e '
  .can_admins_bypass == false and
  .deployment_branch_policy.custom_branch_policies == true and
  .deployment_branch_policy.protected_branches == false and
  ([.protection_rules[].type] == ["branch_policy"])
' >/dev/null
gh api "repos/$GITHUB_REPOSITORY/environments/$environment/deployment-branch-policies" | jq -e '
  .total_count == 1 and (.branch_policies | length) == 1 and
  .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"
' >/dev/null
