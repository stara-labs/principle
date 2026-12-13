#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == stara-labs/principle && "$GITHUB_REF" == refs/heads/main && "$GITHUB_EVENT_NAME" == workflow_dispatch ]] || exit 1
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ && "$GITHUB_SHA" == "$EXPECTED_SHA" && "$(git rev-parse HEAD)" == "$EXPECTED_SHA" ]] || exit 1
[[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" == "$EXPECTED_SHA" ]] || {
  echo 'The approved main commit moved. Start a new reviewed run.' >&2
  exit 1
}
# An unconfigured environment can be created automatically by GitHub, without
# reviewers. The separate preflight must reject it before the OIDC-enabled job.
gh api "repos/$GITHUB_REPOSITORY/environments/staging-app" | jq -e '
  .can_admins_bypass == false and
  .deployment_branch_policy.custom_branch_policies == true and
  .deployment_branch_policy.protected_branches == false and
  any(.protection_rules[]; .type == "required_reviewers"
    and .prevent_self_review == true and (.reviewers | length) > 0)
' >/dev/null
gh api "repos/$GITHUB_REPOSITORY/environments/staging-app/deployment-branch-policies" | jq -e '
  .total_count == 1 and (.branch_policies | length) == 1 and
  .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"
' >/dev/null
