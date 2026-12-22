# Keeping related decisions together

[PRI-97](https://linear.app/principle-tax/issue/PRI-97) · [Standard](../engineering/standards.md#human-readability) · [Checks](../engineering/testing.md#readability-checks)

## Baseline and method

The [merged baseline](https://github.com/stara-labs/principle/commit/7b103633a6ef03c5fcebe33a31745a5d2399725b) includes
the changes through #108. Its 435 tracked paths include 271 files measured by
`npm run check:readability -- --all`. Review generated files and documentation
as outputs. Keep released SQL byte-for-byte stable.

In the 175 JavaScript and TypeScript sources a syntax-tree pass found 280
conditional expressions. Eleven sat inside another conditional in the same
function, including JSX and object fields. Four triggered ESLint's narrower
`no-nested-ternary` rule. A separate pass compared each condition's source
text with earlier ternaries in its function or at module scope. That yielded
27 repeated occurrences. These prompts overlap. Review each occurrence in context.

For other formats, inspect the operators in context. The existing scan measures
length in Python, shell, HCL, workflows, CSS, Dockerfiles and SQL. It cannot
determine whether two decisions need the same answer.

## Decisions and evidence

| Area | What belongs together | How to check |
| --- | --- | --- |
| Firm access | Choose the organization entry signature and its bindings together. Keep one call and no fallback on denial. Choose one outcome per activation. | Exercise administrator, selected-firm and all-firm bindings, plus denial and lost-reply recovery. |
| Operator service | Resolve page or API and permission at the same point. Both representations must require the chosen permission. | Refuse each permission in isolation. Verify the corresponding page and API both deny access. |
| Customer interface | Pair setup route, role and support contact. Keep confirmation separate from verification. Match sign-in fields, labels, focus and effect, including suspended or removed staff. | Run web tests and the two-firm Chromium workflow with a synthetic identity provider. Compare controls, messages and recovery screens. |
| Operator interface | Keep enable and disable wording with the intended state. Explicitly distinguish unreleased settings, missing assignments and uncertain delivery. | Confirm both commands, lose a reply, check one write and verify readback. Exercise invitation confirmation and status. |
| Migration tools | Choose the 003 directory reader or a single SQL file with its file-kind check. Name the legacy and tracked schemas. Keep the rollback image with its diagnostic. | Run the packaged installation, upgrade, rejection and rollback cases. Preserve parallel reads, ordered checksums, locks and grant checks. |
| Tests and supporting scripts | Give each case its expected response, evidence, colors or controls. Name the export parser's alternatives. | Run the actual entry points, assertion audit, hook and generated-inventory checks. Keep fail-fast setup before dependent work. |

## Deliberate boundaries

Four repeated expressions remain in the same-function comparison. The credentials
and challenge branches in `Authenticator` each need a label. The activation
transport error in `InitialActivation` distinguishes an uncertain write from a
failed verification. `Invitations` gives different cancellation guidance on a
success and a conflict. In the migration runner, a sequence check precedes
the final classification after separate grant and ledger reads.

Keep standing checks after account resolution and inside the transaction,
response-generation checks after waits and the countdown's fresh read after an
uncertain write. A previous result might be stale. Keep separate smoke, edge,
traffic and digest checks before and after promotion for the same reason.
The staging resource counts and maps in OpenTofu have separate resource addresses
and output types. They use simple choices. Keep the additional release-identity
opt-in independent. This review changes no infrastructure, workflow or database grants.

Seven prior length prompts remain. Migrations 009–011 are immutable. The migration
runner and its shell rehearsal keep lock, version, rollback and cleanup order
visible. The local stack browser test follows one session. The lifecycle fixture
owns its dependent setup and teardown. Recheck these boundaries with the next
change to each path. New complexity in these files still requires review.
