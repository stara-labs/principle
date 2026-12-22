#!/usr/bin/env bash
set -euo pipefail

stop() {
  printf 'Staging admin gate stopped at %s.\n' "$1" >&2
  exit 1
}

# Bash 3.2 does not consistently apply errexit to [[ ... ]].
[[ "${GITHUB_EVENT_NAME:-}" == push ]] || stop 'push event'
[[ "${GITHUB_REPOSITORY:-}" == stara-labs/principle ]] || stop 'repository'
[[ "${GITHUB_REF:-}" == refs/heads/main ]] || stop 'main branch'
[[ "${GITHUB_WORKFLOW_REF:-}" == stara-labs/principle/.github/workflows/staging-admin.yml@refs/heads/main ]] ||
  stop 'workflow'
[[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ ]] || stop 'commit format'

# A failed read can still produce output. Check its status before the value.
checkout="$(git rev-parse HEAD 2>/dev/null)" || stop 'checkout read'
[[ "$checkout" == "$GITHUB_SHA" ]] || stop 'checkout revision'
main="$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha 2>/dev/null)" || stop 'main read'
[[ "$main" == "$GITHUB_SHA" ]] || stop 'current main'

envpath="repos/$GITHUB_REPOSITORY/environments/staging-admin-auto"
gh api "$envpath" 2>/dev/null | jq -e '
  .can_admins_bypass == false and .deployment_branch_policy.custom_branch_policies == true and
  .deployment_branch_policy.protected_branches == false and
  [.protection_rules[].type] == ["branch_policy"]' >/dev/null 2>&1 || stop 'environment protection'
gh api "$envpath/deployment-branch-policies" 2>/dev/null | jq -e '
  .total_count == 1 and (.branch_policies | length) == 1 and
  .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"' >/dev/null 2>&1 ||
  stop 'main-only policy'
