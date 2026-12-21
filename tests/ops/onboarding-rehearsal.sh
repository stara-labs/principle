#!/usr/bin/env bash
# Execute only against the integration suite's local disposable database and intercepted provider.
set -euo pipefail
revision=$(git rev-parse HEAD)
verify_source() {
  [[ "$revision" == "${1:-}" && "$revision" == "$(git rev-parse HEAD)" ]] &&
    git diff --quiet HEAD -- &&
    [[ -z "$(git ls-files --others --exclude-standard -- apps deploy tests)" ]] ||
    { echo 'Expected a clean checkout of the requested revision.' >&2; exit 1; }
}
verify_source "${1:-}"
[[ ${INVITE_BROWSER:-} == file:///* && -f "${INVITE_BROWSER#file://}" ]] ||
  { echo 'Provide the installed local Playwright module.' >&2; exit 1; }
npm run build --workspace apps/web
if [[ -z ${OPERATOR_WEB_ROOT:-} ]]; then npm run build:operator; fi
# CI supplies the operator bundle extracted from the checked Docker build.
log=$(mktemp)
trap 'rm -f -- "$log"' EXIT
node --test --test-reporter=tap tests/integration/api/postgres.test.ts | tee "$log"
for check in 'operator startup rejects role membership' 'operator startup rejects elevated login' \
    'observer startup requires sink access' 'operator-panel / stable firm' \
    'firm features / browser change opens the customer list without restart' \
    'firm features / browser withdrawal closes the customer list without restart' \
    'firm features / stale membership command cannot suspend' \
    'firm features / failed receipt rolls back feature state' \
    'activation / Work email field height' 'activation / Password field height' \
    'activation / code field height' 'activation / compact submit height' \
    'activation / enrollment grants no session' 'organization / other firm hidden' \
    'North / invitations unavailable to administrator' 'North / staff list denied' 'North / list denial attributed to North' \
    'North / protected list failure attributed' 'North / list unavailable without protected evidence' \
    'North / own firm / invitation denied' 'North / claimed South firm / invitation denied' \
    'North / claimed South firm / denial attributed to North' \
    'North / no staff offer in either firm' 'North / no staff delivery' \
    'withdrawn invitations / page denied' 'withdrawn invitations / list denied' \
    'withdrawn invitations / issue replay denied' 'withdrawn invitations / check denied' \
    'withdrawn invitations / resend denied' 'withdrawn invitations / cancel denied' \
    'withdrawn invitations / correct denied' 'withdrawn invitations / expiry unchanged' \
    'withdrawn invitations / delivery unchanged' 'withdrawn invitations / no extra send' \
    'South / invitation guidance visible' 'organization / one same-firm invitation' 'Harbor / invitation action absent after sign-in' \
    'organization / logout clears cookies' 'activation interruption / before commit / no session' \
    'activation interruption / before commit / offer unconsumed' \
    'activation interruption / after commit / one submission' \
    'activation interruption / after commit / membership count' \
    'activation interruption / after commit / activation receipt count' \
    'activation interruption / after commit / previous handle denied' \
    'activation interruption / after commit / Continue preserves absolute cap' \
    'staff recovery / previous handle retired' 'staff recovery / one protected acceptance receipt' \
    'cancel first / no session' 'accept first / no false cancellation' \
    'staff entry / distinct memberships by role' 'staff entry / correct sessions by role' \
    'staff 1 / no pending invitation access' 'staff 2 / profile reflows at double text size' \
    'excluded offer / stale confirmation denied by server' 'excluded member / fresh challenge denied' \
    'excluded administrator / profile denied' 'member entry only / no invitation route' \
    'excluded firm / no member success receipts' 'excluded offer / no membership' \
    'membership rollout / scoped refusal receipts before target lookup' \
    'membership rollout / included change revokes existing session' \
    'administrator only / active ordinary member cannot enter' 'administrator only / fresh ordinary member sign-in refused' \
    'sole administrator / fresh sign-in reaches management' 'sole administrator / repeated sign-in retires previous session' \
    'sole administrator / panel action cuts off member' 'sole administrator / both entries attributed to current administrator' \
    'membership page / excluded control count' 'membership page / denied stale confirmation' \
    'membership page / denied fresh read after withdrawal' 'membership page / stale command leaves member session open' \
    'staff access / delayed cutoff retains guidance after Back' 'staff access / Cancel restores keyboard focus' \
    'staff access / suspend hover contrast light' 'staff access / suspend hover contrast dark' \
    'staff access / remove hover contrast light' 'staff access / remove hover contrast dark' \
    'staff access / verified administrator action terminates the other handle' \
    'staff access / known cutoff message' 'staff access / restored member can sign in again' \
    'staff access / removal leaves no actions' 'audit rollback / pending offer retained' \
    'delayed cutoff / evidence records only the actual cancellation' \
    'issuer race / suspend commits first / only unaccepted offer in cancellation evidence' \
    'issuer race / accept commits first / retained active sessions' \
    'containment / cutoff committed before next request' \
    'containment / stale suspension denied' \
    'containment / member / second firm retains role capabilities' \
    'containment / administrator / next entry denied' \
    'containment / member / fresh sign-in denied' \
    'containment / member / second firm scope intact' \
    'restored standing / administrator / original cookie remains denied' \
    'restored standing / member / original cookie remains denied' \
    'restored standing / member / fresh MFA returns same membership' \
    'stale restore / original A session denied' \
    'stale restore / original A invitation denied' \
    'stale restore / original B invitation denied' \
    'stale restore / no pending staff offers' \
    'stale restore / B session held on incomplete history' \
    'stale restore / original A session retained as revoked' \
    'stale restore / original B session retained as revoked' \
    'stale restore / operator session retained as revoked' \
    'stale restore / A cancellation respected' \
    'stale restore / unconfirmed B offer retired' \
    'stale restore / initial offer retained as cancelled' \
    'stale restore / no active firms without complete history' \
    'stale restore / surviving cutoff and notice unchanged' \
    'surviving source / B fresh sign-in stays scoped' \
    'manual firm code / fresh challenge' 'manual firm code / correct organization' \
    'return / failed rotation preserves prior handle'; do
  grep -Eq "^[[:space:]]*ok [0-9]+ - $check$" "$log" ||
    { echo "Missing required browser or database observation: $check" >&2; exit 1; }
done
grep -qx '# skipped 0' "$log"
grep -qx '# todo 0' "$log"
verify_source "$1"
echo "Disposable onboarding rehearsal passed at $revision. External qualification remains open."
