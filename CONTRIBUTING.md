# Contributing to Principle

Start with the existing Linear issue. Agree on one observable outcome, its boundaries
and how to prove it before changing files. Use this guide for both human and agent work.

| I need to… | Start here |
| --- | --- |
| Understand scope, ownership and approval | [Delivery workflow](docs/engineering/delivery.md) |
| Place code, tests, fixtures or deployment tools | [Engineering standards](docs/engineering/standards.md) |
| Update directory guides | [Inventory](docs/engineering/directory-inventory.md) · [Install and run the hook](#directory-guides) |
| Explore tables and relationships | [Database diagrams](docs/engineering/database.md) · [Regenerate with `npm run db:erd`](docs/engineering/database.md#updating-this-reference) |
| Add or gate a feature | [Feature availability and authorization](docs/engineering/standards.md#feature-availability-and-authorization) |
| Choose how to access PostgreSQL | [Database access standard](docs/engineering/standards.md#database-access) · [Prisma workflow](docs/decisions/pri-98-prisma.md) |
| Run the application | [Local stack and cleanup](docs/engineering/testing.md#local-stack) |
| Change the database safely | [Repeatable migrations](docs/engineering/standards.md#repeatable-migrations) · [Synthetic API database](docs/engineering/testing.md#synthetic-api-database) · [Prisma models](deploy/database/prisma/schema.prisma) |
| Verify a release or record a failure | [Staging and closeout](docs/engineering/delivery.md#staging-and-closeout) |
| Check a preproduction candidate | [Preproduction checklist](docs/engineering/preproduction.md) · [Internal walkthrough](docs/engineering/qualification.md) |

## Directory guides

Run `npm ci --ignore-scripts` and `npm run db:generate` before local checks.
Run `npm run hooks:install` once per clone.
This opts the clone and linked worktrees into [.githooks/pre-commit](.githooks/pre-commit).
If you already use hooks, preserve them and call `sh .githooks/pre-commit`
from your existing pre-commit hook, propagating failure.

Keep an authored README in every tracked directory under `apps/` and `infra/`.
Stage new files and guides, then run `npm run docs:generate`. Review and stage
the [generated inventory](docs/engineering/directory-inventory.md) yourself.
The hook checks the index without editing it. [Verification and recovery](docs/engineering/testing.md#directory-guides)
explain diagram coverage and partial staging. Use the
[Stara Mermaid templates](docs/engineering/testing.md#stara-mermaid-styles)
for diagrams throughout the repository.

## Tests

[Keep regression tests tied to supported behavior](docs/engineering/standards.md#test-lifetime).
Record when temporary checks can be removed. Archive completed prototypes with their discovery evidence.

Write [one named assertion per behavior](docs/engineering/testing.md#one-behavior-per-test).
Use fresh fixtures and register cleanup before anything can fail. Explain ordered
safety checks that must stay together.

Run [`npm run check`](docs/engineering/testing.md#repository-checks) and choose affected
[coverage suites](docs/engineering/testing.md#coverage-reports).
The [PR workflow](.github/workflows/pr-checks.yml) defines what GitHub runs.
Use synthetic data in tests and staging. Keep secrets, real tax data, private partner
materials and restricted reference content out of the repository, logs and evidence.

## Delivery checklist

- [ ] Reuse the ticket. Check current work, decisions, branches and PRs for overlap.
- [ ] Confirm the requirement, success and denial cases, plan, exclusions and approvers.
- [ ] Identify affected callers, data, permissions, packaging and rollback before coding.
- [ ] Implement the agreed outcome. Keep tests and fixtures outside application paths.
- [ ] Exercise the actual entry point and affected paths. Record results and gaps.
- [ ] Trace each decision. Keep related outputs together, preserve checks after waits and avoid nested ternaries.
- [ ] Read the diff as a new maintainer. Apply the [human readability standard](docs/engineering/standards.md#human-readability), run [readability checks](docs/engineering/testing.md#readability-checks) and record each warning's disposition.
- [ ] Open a linked draft with a Conventional Commit title, ticket reference, one release-impact label and evidence.
- [ ] For every web UI change, include screenshots of the actual tested UI in the PR before review. Show relevant states and themes using synthetic data only. Exclude secrets, personal data, credentials and invitation links. Keep screenshots outside runtime packages. Match the reviewed commit and retake them after a relevant rebase or UI change.
- [ ] Record [author and independent review evidence](docs/engineering/delivery.md#readability-review) against the exact revision. Resolve every hold.
- [ ] Resolve independent findings and verify required checks and reviews on the final head.
- [ ] Obtain explicit human merge approval. Check the head again before merging.
- [ ] On merge, add the sanitized UI screenshots or verified durable links to the corresponding Linear issue.
- [ ] Record the actual staging outcome and any outstanding human or live gates in Linear.
- [ ] Close only when the ticket's acceptance criteria and required sign-offs are satisfied.
