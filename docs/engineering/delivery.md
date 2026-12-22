# From Linear to verified delivery

[Checklist](../../CONTRIBUTING.md#delivery-checklist) · [Standards](standards.md) · [Testing and evidence](testing.md)

## Authority and scope

Linear holds the approved outcome, scope and current status. Read the relevant
[Principle decisions](../decisions/) and check existing branches, PRs and deployed
behavior. Reuse the existing ticket for the outcome. Propose adjacent work separately
and surface any scope change before implementing it.

For shared process, consult the restricted [engineering handbook](https://github.com/stara-labs/principle-product-engineering-handbook/tree/c9b861781751e3d09461456f0945e9ebdb4692f9),
its [risk classification](https://github.com/stara-labs/principle-product-engineering-handbook/blob/c9b861781751e3d09461456f0945e9ebdb4692f9/governance/change-classification.md)
and [review model](https://github.com/stara-labs/principle-product-engineering-handbook/blob/c9b861781751e3d09461456f0945e9ebdb4692f9/delivery/review-model.md).
Respect document status. Candidate and scaffold material needs owner confirmation
before adoption. Ask the accountable owner to resolve conflicting requirements.
Use [Stara Product System guidance](standards.md#design-and-frontend) for interface work.

**Ready to start** means the ticket identifies the product requirement, affected users,
observable success and failure cases, approved implementation plan and exclusions.
Identify the people responsible for product acceptance and technical decisions,
the highest applicable risk and the resulting review and evidence needs.
Product owns the intended user outcome. The accountable technical owner evaluates
implementation risk and release readiness. Follow the applicable
[decision rights](https://github.com/stara-labs/principle-product-engineering-handbook/blob/c9b861781751e3d09461456f0945e9ebdb4692f9/governance/decision-rights.md).

## Implementation and draft

1. Start from current `main`. If work depends on an unmerged change, identify the
   base and what must be verified again after integration.
2. Map each criterion to a check through the [affected entry point](testing.md#impact-and-evidence).
   Keep one coherent result in view. Internal milestones alone do not complete the ticket.
3. Use Conventional Commit subjects for commits and the PR title. Include the Linear
   reference in the commit body, as in this example.

   ```text
   docs(engineering): organize contributor guidance

   Refs: PRI-87
   ```

4. Open a draft linked to the ticket. Describe the outcome, changed boundaries,
   tests, coverage gaps, deployment and migration risks, rollback and outstanding
   decisions. Apply one release-impact label appropriate to the change.

## Review and merge

**Review conventions**

The author supplies the requirement, diff, base and head SHAs
and primary evidence. Reviewers check commit subjects, ticket references, file
placement and design decisions manually. Use fresh independent reviewers for the risks involved.
Engineering checks correctness and maintainability. QA challenges coverage.
Involve Product for changed outcomes, Design and Accessibility for interactions,
Security and Privacy for access or data exposure, Data Integrity for migrations,
and Platform for release or operational changes. Include architecture review when
boundaries change. Select roles according to impact.

Reviewers inspect the actual change and evidence, report findings and state limits.
Batch related corrections, rerun affected tests and return the revised SHA to the
same reviewers. Resolve blockers before handoff. Record each review's scope, result
and exact head. Agent review cannot grant human approval or accept risk.

### Readability review

Before human handoff, read the actual diff against the named base. Follow one
normal path and one failure where applicable. Record the base and head SHAs,
reviewer identity, role and a **pass**, **hold**, **justified exception** or
**not applicable** with concrete evidence for each relevant criterion below.
Explain omissions. Count distinct reviewers separately from roles.

| Owner | Evidence to record |
| --- | --- |
| Author | Self-review against [human readability](standards.md#human-readability), affected files, [scan](testing.md#readability-checks) results and disposition of each warning. |
| Independent Engineering | Explain the rule in plain language. Trace names, module boundaries, side effects and errors to specific files. Name the branch that binds related outputs. Check for hidden coupling, unnecessary indirection and stale decisions reused across waits or transactions. |
| Independent QA | Trace each changed scenario from starting state to action and named expectation. Confirm each case pairs its input with the right expected outcome. Check fixture ownership, failure labels and cleanup. Check [test lifetime](standards.md#test-lifetime), retirement conditions and any coverage lost on removal. Compare cases, skips and affected coverage for refactors. |
| Applicable specialists | Identify where a reader can verify the affected guarantee, such as authorization, transaction order, keyboard behavior or rollback. |

For example, an ordered database test can retain a long function if the record
identifies the path, why a split would hide lock ownership, the named checks
and who will recheck it when the transaction changes. Keep unresolved risks on
hold. A green build alone cannot clear a readability concern. After a fix, the
same reviewers verify the new head and update their decisions.

**Required checks**

Every change to `main` goes through a PR. The
[PR workflow](../../.github/workflows/pr-checks.yml) covers every target branch,
including stacked drafts. Verify `bootstrap-required` and any other required checks
on the current head. Repeat review and verification on the integrated head. Never push directly to `main` or bypass missing, pending or failed checks.

See the [control evidence matrix](testing.md#control-evidence) for pre-pilot gates
and sign-off responsibilities.

**Human decision**

Present the reviewed SHA, evidence and residual risk. Wait for
explicit merge approval and recheck the head before merging. Treat a hold or an
update-only instruction as a limit on the action. Separate approval is needed for
live enablement, new permissions, real data or production actions.

## Staging and closeout

A merge can start [staging automation](../../.github/workflows/staging-image-publish.yml).
Review that impact **before** merge. The main push runs preflight and build.
Automatic publication and candidate deployment depend on the protected path and
`STAGING_MAIN_RELEASE_ENABLED`. Preserve the separate [manual deployment gate](../../.github/workflows/staging-app.yml).
Follow the [staging decision](../decisions/pri-77-main-staging.md) and
[edge safety warning](../decisions/pri-77-staging-edge-closeout.md).

- Track the **merged main SHA** and run attempt. Link the run and record the
  immutable digest, migration and demo seed result, candidate smoke, promoted
  revision, traffic allocation, serving smoke and edge checks where applicable.
  Mark skipped, failed or unknown stages explicitly. Verify human sign-in separately
  when required. A signed-out redirect alone cannot prove it.
- Migration can commit against shared staging before promotion. On failure, record
  the last confirmed step and first failure. Check actual serving state before
  recovery. Follow the [rollback guidance](../decisions/pri-40-migration-runner.md#changes-and-recovery).
  Never assume automatic rollback or retry a live operation without authority.
- Update Linear with the PR, review and CI links, merge SHA, sanitized staging
  receipt, acceptance evidence and gaps with owners. Distinguish build completion,
  verified staging and human acceptance. Keep the issue open while required
  qualification or sign-off is outstanding. Close when the agreed outcome is
  verified and the required owners have accepted it.
