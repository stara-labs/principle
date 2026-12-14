#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == stara-labs/principle && "$GITHUB_REF" == refs/heads/main ]] || exit 1
case "$GITHUB_EVENT_NAME" in
  workflow_dispatch) ;;
  push)
    [[ "${GITHUB_WORKFLOW_REF:-}" == stara-labs/principle/.github/workflows/staging-image-publish.yml@refs/heads/main ]] || exit 1
    ;;
  *) exit 1 ;;
esac
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ && "$GITHUB_SHA" == "$EXPECTED_SHA" && "$(git rev-parse HEAD)" == "$EXPECTED_SHA" ]] || exit 1
[[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" == "$EXPECTED_SHA" ]] || {
  echo 'The approved main commit moved. Start a new reviewed run.' >&2
  exit 1
}
# A job referencing an unknown environment may create it automatically.
# Preflight requires the exact branch policy before any job can obtain OIDC.
case "$GITHUB_EVENT_NAME:${1:-staging-app}" in
  workflow_dispatch:staging-app)
    gh api "repos/$GITHUB_REPOSITORY/environments/staging-app" | jq -e '
      .can_admins_bypass == false and
      .deployment_branch_policy.custom_branch_policies == true and
      .deployment_branch_policy.protected_branches == false and
      any(.protection_rules[]; .type == "required_reviewers"
        and .prevent_self_review == true and (.reviewers | length) > 0)
    ' >/dev/null
    environment=staging-app
    ;;
  workflow_dispatch:staging-image-publish|push:staging-image-publish|push:staging-app-auto)
    environment="$1"
    gh api "repos/$GITHUB_REPOSITORY/environments/$environment" | jq -e '
      .can_admins_bypass == false and
      .deployment_branch_policy.custom_branch_policies == true and
      .deployment_branch_policy.protected_branches == false and
      ([.protection_rules[].type] == ["branch_policy"])
    ' >/dev/null
    ;;
  *) exit 1 ;;
esac
gh api "repos/$GITHUB_REPOSITORY/environments/$environment/deployment-branch-policies" | jq -e '
  .total_count == 1 and (.branch_policies | length) == 1 and
  .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"
' >/dev/null
