# Internal candidate walkthrough · PRI-44 and PRI-66

Use the [preproduction checklist](preproduction.md) to track the wider release
decision, including backup, isolated restore and cleanup.

## Disposable rehearsal

Use Node 24, local Docker and a clean checkout. Set `revision` to the
independently supplied full commit SHA. Run from the repository root.
The [browser smoke](testing.md#browser-smoke) uses a separate temporary
directory. Keep this rehearsal and its browser installation together.

```sh
(
  set -eu
  : "${revision:?Set revision to the expected commit SHA}"
  root="$(pwd -P)"
  unset OPERATOR_WEB_ROOT
  npm ci --ignore-scripts
  npm run check
  node --test tests/ops/onboarding-evidence.test.mjs
  smoke_dir="$(mktemp -d /tmp/principle-onboarding.XXXXXX)"
  trap 'rm -rf -- "$smoke_dir"' EXIT
  cd "$smoke_dir"
  npm install --ignore-scripts --no-save --no-package-lock playwright@1.58.2
  export PLAYWRIGHT_BROWSERS_PATH="$smoke_dir/browsers"
  ./node_modules/.bin/playwright install chromium
  cd "$root"
  INVITE_BROWSER="file://$smoke_dir/node_modules/playwright/index.mjs" \
    bash tests/ops/onboarding-rehearsal.sh "$revision"
)
```

The rehearsal builds the web clients and checks the PostgreSQL suite including
operator and observer privileges, reissue, tenant isolation, sign-in field
sizes, keyboard interaction, interruptions and session retirement. It requires
named observations for a single submission, membership and receipt after a
lost reply. Missing observations, skipped tests and pending tests fail the run.
CI supplies the packaged operator web root. Use the local build outside CI.
The provider, inbox, data and identities are synthetic.
Keep the rehearsal result separate from candidate evidence.

## Approved candidate only

1. Obtain separate approval for a protected environment, isolated data,
   controlled mailbox and real provider exercise. Freeze the revision and
   deployed customer, operator and database tools digests. Check the
   [restore and identity gates](../../infra/staging-admin/README.md#review-packet-for-the-first-protected-candidate).
   A changed build or target needs new evidence. Keep external access closed.
2. Independent QA prepares two distinct synthetic firms with an authorized
   named operator. Give the internal participant only the task and a fresh
   invitation to a controlled non-Google work mailbox. Observe without
   coaching. Record delivery and reissue, rejected previous link, first
   administrator setup, MFA retry without bypass, firm, role, next action,
   synthetic-data understanding, staff invitation and Firm Member entry.
   Have two staff recipients join one firm. Confirm that each sees the
   intended firm, Firm Member role and only their own profile. The initial
   administrator must retain the same access and membership. Test both
   cancellation orders and compare the administrator's message, membership,
   session and protected receipt. Cancellation first must block entry.
   Acceptance first must never produce an assurance that access was removed.
3. Repeat expired invitation help and [both interruption cases](initial-onboarding.md#interrupted-setup-and-return--pri-38).
   Check the same safe browser guidance, no automatic resubmission, durable
   counts and bounded signals, then fresh sign-in and old-session denial.
   Use approved fault isolation only. Missing controllable interruption
   evidence stays open. Never manipulate candidate audit storage.
4. Design and Accessibility observe keyboard order, focus recovery, contrast,
   content, text zoom, narrow layout and real screen-reader speech on supported
   desktop software. Include idle-only Continue and absolute expiry. Record
   browser and assistive technology versions privately. Obtain John's hands-on
   evidence and Sundip's interaction acceptance.
5. Independent Security repeats automated and manual checks on this same
   candidate. Verify intended recipient, foreign firm isolation, expired,
   canceled and used offers, MFA, disabled accounts, credential revocation,
   refreshed and same-second authentication, propagation during commit,
   abort and outage handling. Verify immediate cutoff, logout, idle and hard
   expiry, no revival, last administrator safety and scoped protected receipts.
   For [staff entry](https://linear.app/principle-tax/issue/PRI-41), verify
   same-firm identity reuse without cross-firm linking. Confirm that staff
   cannot access another profile, the directory or administrator actions.
   Verify a new invitation cannot reactivate a suspended or removed member.
   Check the original membership ID, retained history and revoked sessions.
   Record gaps including unimplemented controls. Never infer a pass.
6. Record pass/fail and restricted references in PRI-44 and PRI-66. Assign
   findings, recheck fixes and document Product validation limits. Required
   failures block pilot access. Keep actual partner feedback for authorized
   onboarding. PRI-42 requires separate explicit release approval.

## Check packet completeness offline

Use a private working directory outside source. The release owner supplies
the expected JSON object from approved readback. Include `revision` (40 lowercase
hex), `target` (protected-staging), `customer`, `operator` and `tools`
(each a distinct sha256 digest with prefix), and `builder` (opaque record ID).
Run the following from the repo with paths to restricted files.

```sh
node tests/ops/onboarding-evidence.mjs "$expected" "$packet"
```

The packet contains a matching `candidate` object and `reviews` keyed by the
[required roles and case names](../../tests/ops/onboarding-evidence.mjs).
Each review contains `reviewer` and `observations`. Each named observation
contains only `result` (pass required) and `record`. Use stable opaque
32-character lowercase hex IDs for people and evidence references. For
this rehearsal use separate reviewers for each role, independent of the
builder. Never include identities, mailbox details, links, keys or raw logs.

This checks structure only. Humans must verify the identity mapping, actual
independence, candidate provenance, restricted records and required approvals.
The command neither contacts a service nor authorizes a deployment.
