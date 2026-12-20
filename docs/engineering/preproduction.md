# Preproduction checklist

Use this checklist for one candidate. Start with [PRI-26](https://linear.app/principle-tax/issue/PRI-26)
and record the decision in [PRI-42](https://linear.app/principle-tax/issue/PRI-42).
Keep this template blank. In the restricted release record, give each check
a **pass, fail or unverified** result, owner, UTC time and evidence link.
Summarize gaps in Linear. Omit credentials, personal data, invitation links
and raw provider output. Recheck affected results when the candidate changes.

## Identify the candidate

- [ ] Record the commit, immutable customer, operator and database-tools digests,
  configuration versions, environment, intended users and approval boundaries.
  Verify the deployed revisions against those values before qualification.
- [ ] Confirm synthetic data only, two test firms, restricted access and
  independent verifiers. Record the recovery target, observation period,
  thresholds, urgent contact and who can disable access. Obtain separate
  approval before each live operation.

## Back up and restore

Record these results separately. A successful backup leaves recovery unverified.

- [ ] **Baseline.** Identify the source instance, private connection, current
  ledger, role bindings, backup settings, existing recovery points and any holds.
  Agree on a cleanup owner, time limit and cost before creating test resources.
- [ ] **Temporary backup.** Leave scheduled backups off on ephemeral staging.
  Use an approved [on-demand backup](https://docs.cloud.google.com/sql/docs/postgres/backup-recovery/backups)
  and record the exact ID, region, recovery point, duration and successful
  completion. If a test requires changing a schedule, obtain approval and
  restore its prior setting on success or failure.
- [ ] **Isolated restore.** Obtain separate approval for a new private,
  non-serving target. Confirm its identity differs from the source before
  restoring. Block customer traffic and outgoing delivery. Record elapsed
  time and data loss against agreed targets. Compare the ledger, sample read,
  role names and OIDs, effective permissions, protected receipts and hold
  counts with the source. Record which controls exist at that schema version.
  A 002 rehearsal cannot prove recovery of onboarding data.
- [ ] **No access revival.** Follow [PRI-68](https://linear.app/principle-tax/issue/PRI-68)
  on a disposable copy predating Firm A's freeze, session cutoff and invite
  cancellation. Reconcile restrictions against independently surviving evidence.
  Invalidate previous sessions and any unverifiable pending offers. Keep access
  closed on uncertainty. Verify the old session and link remain denied,
  the freeze and case evidence survive, and Firm B can sign in afresh during
  controlled testing.
- [ ] **Access recovery.** One authorized operator can freeze only the affected
  firm. To unfreeze it or exceptionally restore administrator access, require
  verified firm authorization for that specific action through a trusted
  independent channel and approval by a different authorized Principle
  operator. Follow [PRI-28](https://linear.app/principle-tax/issue/PRI-28).
- [ ] **Cleanup.** On success or abort, reconcile test resources against the
  baseline. Remove only authorized temporary copies, instances and grants.
  Standard on-demand backups persist until deleted. Confirm the staging
  schedule is off, temporary resources are gone, and the original source,
  protection and traffic remain intact. Escalate incomplete cleanup. Preserve
  required recovery points and holds.
- [ ] **Production policy.** Verify the separately approved production backup
  schedule, retention, access controls and recovery objectives against actual
  configuration and restore evidence. Keep missing decisions open. The
  ephemeral staging exception applies only to staging.

## Rehearse change and rollback

- [ ] Follow the [migration cutover](../../infra/staging-app/README.md#independent-migration-image-pri-84).
  Pause and drain releases. Verify the tools digest and saved image-only
  plan. Match the job and release pins. Prove ordinary migration preserves
  002 before separately approving the upgrade. Verify the intended ledger,
  follow-on customer release and rollback to a compatible image without
  replacing the migration job or downgrading data.
  Resume releases only after the relevant gate passes.
- [ ] Follow the [operator gates](../../infra/staging-admin/README.md#ordered-qualification-gates).
  Verify protected ingress, named MFA, session revocation, trusted recipient
  approval and least privilege under the actual principals. Confirm that a
  viewer and a firm administrator cannot provision an organization. Rehearse
  [cold start and rollback](../../infra/staging-admin/README.md#credential-cutover-and-rollback-rehearsal)
  with valid credentials and the approved numeric version. Record the actual
  serving revision and traffic after each change.

## Verify the journey and decide

- [ ] Run the [internal walkthrough](qualification.md#approved-candidate-only)
  without coaching. Verify the operator panel, fresh delivery to a controlled
  non-Google mailbox, MFA, exact firm and role, administrator and member entry,
  both activation interruptions, expiry and recovery. Record real keyboard
  and screen-reader observations in [PRI-44](https://linear.app/principle-tax/issue/PRI-44).
- [ ] Independently verify [invites and sessions](https://linear.app/principle-tax/issue/PRI-66)
  and [role and firm isolation](https://linear.app/principle-tax/issue/PRI-67).
  Include idle and absolute expiry, immediate cutoff and last-admin safety.
  Verify protected audit attribution, retention and case holds under [PRI-52](https://linear.app/principle-tax/issue/PRI-52).
- [ ] Link [performance, load and independent security evidence](testing.md#control-evidence).
  Exercise scoped freeze, recovery, notification and release disablement with
  synthetic firms. Verify [alert routing and acknowledgement](https://linear.app/principle-tax/issue/PRI-69)
  separately from audit storage.
- [ ] Record defects, untested paths, residual risk and recheck triggers.
  Hold for any missing or failed required check. Link Product acceptance by
  Sundip and Technical sign-off by John. Record the named human authority's
  go or hold, scope, operator, time and observation plan before external
  exposure. A merge or a rehearsal grants no partner access.
