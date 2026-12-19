#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_EVENT_NAME" == push && "$GITHUB_REPOSITORY" == stara-labs/principle && "$GITHUB_REF" == refs/heads/main ]]
[[ "$GITHUB_WORKFLOW_REF" == stara-labs/principle/.github/workflows/staging-admin.yml@refs/heads/main ]]
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ && "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]]
[[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" == "$GITHUB_SHA" ]]
envpath="repos/$GITHUB_REPOSITORY/environments/staging-admin-auto"
gh api "$envpath" | jq -e '
  .can_admins_bypass == false and .deployment_branch_policy.custom_branch_policies == true and
  .deployment_branch_policy.protected_branches == false and
  [.protection_rules[].type] == ["branch_policy"]' >/dev/null
gh api "$envpath/deployment-branch-policies" | jq -e '
  .total_count == 1 and (.branch_policies | length) == 1 and
  .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"' >/dev/null
