# Preproduction checklist

Use this checklist for one candidate. Start with [PRI-26](https://linear.app/principle-tax/issue/PRI-26)
and record the decision in [PRI-42](https://linear.app/principle-tax/issue/PRI-42).
Keep this template blank. In the restricted release record, give each check
a **pass, fail or unverified** result, owner, UTC time, expected and observed
outcomes and evidence link.
Summarize gaps in Linear. Omit credentials, personal data, invitation links
and raw provider output. Recheck affected results when the candidate changes.

## Identify the candidate

- [ ] Record the commit, immutable customer, operator and database-tools digests,
  configuration versions, environment, intended users and approval boundaries.
  Verify the deployed revisions against those values before qualification.
- [ ] Confirm [synthetic workflow data](../discovery/pri-26/README.md#confirmed-boundary-and-owners),
  two test firms, restricted access and
  independent verifiers. Record the recovery target, observation period,
  thresholds, urgent contact and who can disable access. Obtain separate
  approval before each live operation.

## Back up and restore

Record these results separately. A successful backup leaves recovery unverified.

- [ ] **Baseline.** Identify the source instance, private connection, current
  ledger, role bindings, backup settings, existing recovery points and any holds.
  If the staging schedule is already enabled, stop and reconcile with the
  owner before changing anything. Agree on a cleanup owner, time limit and cost.
  Capture the [approved source and target](../../infra/staging-app/private-db-bootstrap.md#approve-the-development-rebuild) before backup.
- [ ] **Temporary backup.** Leave scheduled backups off on ephemeral staging.
  Use an approved [on-demand backup](https://docs.cloud.google.com/sql/docs/postgres/backup-recovery/backups)
  and record the exact ID, region, recovery point, duration and successful
  completion. If a test requires changing a schedule, obtain approval and
  restore its prior setting on success or failure.
- [ ] **Isolated restore.** Obtain separate approval for a new private,
  non-serving target. Confirm its identity differs from the source before
  restoring. Stop traffic, outgoing delivery and purge. Record elapsed
  time and data loss against agreed targets. Compare the ledger, sample read,
  role names and OIDs, effective permissions, protected receipts and hold
  counts with the source. Record which controls exist at that schema version.
  Have an approved custodian rotate inherited passwords on the isolated
  copy before using restored logins. Compare the original migration names
  and checksums, triggers, restricted grants and protected data before any
  migration, seed or application access. A clean install cannot prove restore.
- [ ] **Stale restore.** Follow [PRI-68](https://linear.app/principle-tax/issue/PRI-68)
  on a disposable copy predating Firm A's freeze, session cutoff and invite
  cancellation. Keep traffic, delivery and purge stopped until consumed and
  canceled offers, revoked sessions, freezes, individual audit holds and
  expired evidence reconcile against independent authoritative history.
  [Hold on missing history](../discovery/pri-31/README.md#evidence-and-deployment)
  even if isolation checks pass. Verify held items remain protected and
  expired data cannot resurface in ordinary use.
  The [disposable hold rehearsal](firm-access-and-audit.md#stale-restore-hold-pri-68)
  covers missing evidence. Leave controlled reopening unverified until
  independent history and case authority are available.
- [ ] **No access revival.** Invalidate previous sessions and any unverifiable
  pending offers. Keep access closed on uncertainty. In a controlled test
  after reconciliation, verify the old session and link remain denied, the
  freeze and case evidence survive, and Firm B can sign in afresh.
- [ ] **Access recovery.** One authorized operator can freeze only the affected
  firm. To unfreeze it or exceptionally restore administrator access, require
  verified firm authorization for that specific action through a trusted
  independent channel and approval by a different authorized Principle
  operator. Verify [emergency authority](../discovery/pri-30/README.md#audit-support-and-incident-response)
  ends on use, cancellation or expiry. Require fresh sign-in and MFA after
  recovery. Follow [PRI-28](https://linear.app/principle-tax/issue/PRI-28).
- [ ] **Cleanup.** On success or abort, reconcile test resources against the
  baseline. Remove only authorized temporary copies, instances and grants.
  Standard on-demand backups persist until deleted. Confirm the staging
  schedule is off, temporary resources are gone, and the original source,
  protection and traffic remain intact. Escalate incomplete cleanup. Preserve
  required recovery points and holds.
- [ ] **Production releases only.** Verify the separately approved backup
  schedule, retention, access controls and recovery objectives against actual
  configuration and restore evidence. Keep missing decisions open. The
  ephemeral staging exception applies only to staging.

## Rehearse change and rollback

- [ ] Follow the [migration cutover](../../infra/staging-app/README.md#independent-migration-image-pri-84).
  Pause and drain releases. Check the exact private target, cutover plan,
  dedicated Prisma tools pin and approved compatible app revision. Hold
  releases on mismatch. Keep an intact recovery target during transition.
- [ ] **Before first installation.** Rehearse on an empty PostgreSQL 17
  instance with a dedicated non-superuser owner. Check catalog and owner
  identity, role memberships, temporary privileges and bootstrap preconditions.
  Verify the Prisma deploy, repeat status, isolated seed and denial contracts.
  Retire all temporary authority even after failure. Prove a broken migration
  rolls back its transaction, blocks reuse and leaves prior work intact.
  Verify the private job, runtime and operator grants again after retirement.
- [ ] **Before a routine upgrade.** Verify the [source and digest](../../infra/staging-app/README.md#independent-migration-image-pri-84),
  [standing grants](standards.md#repeatable-migrations) and absence of
  database CREATE. Rehearse the pending migration and rerun as the migrator.
  Check for unchanged prior history, rows and permissions. Prove grant drift
  stops the job before it writes a migration attempt.
- [ ] Rehearse failures in an approved disposable environment. For the first
  rebuild, qualify the old revision, its original database and still-valid
  credentials together. It cannot serve the replacement. For subsequent
  compatible schema changes, verify the prior revision with the migrated
  schema before a traffic change. Separately simulate [failed serving smoke after the switch](../decisions/pri-77-main-staging.md).
  Read back actual traffic and contain access. Verify the recovered revision,
  digest, traffic, serving smoke and two-firm isolation before reopening.
  A failed workflow can leave the new revision serving.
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
  separately from audit storage. Verify no page for one isolated sign-in
  failure, a page for a spike at the agreed threshold, immediate paging for
  a critical control failure and escalation for missed acknowledgement.
- [ ] Record defects, untested paths, residual risk and recheck triggers.
  Hold for any missing or failed required check. Link Product acceptance by
  Sundip and Technical sign-off by John. Record the named human authority's
  go or hold, scope, operator, time and observation plan before external
  exposure. A merge or a rehearsal grants no partner access.
