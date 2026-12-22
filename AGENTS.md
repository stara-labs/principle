# Principle repository guidance

Start at [CONTRIBUTING.md](CONTRIBUTING.md) and use its checklist and linked guides.
They are the common instructions for people and agents working on Principle.

Read the assigned Linear issue, relevant [decisions](docs/decisions/) and any nearer
directory instructions. Follow the [authority and review guidance](docs/engineering/delivery.md#authority-and-scope)
for the affected work. Surface scope changes before coding and cite the checks that
prove the agreed behavior when handing back the result.

For every change, apply the [human readability standard](docs/engineering/standards.md#human-readability).
Authors run the [readability checks](docs/engineering/testing.md#readability-checks)
against the actual PR base and account for every warning. Independent reviewers
must read the diff, trace the behavior themselves and provide the
[role-specific review record](docs/engineering/delivery.md#readability-review)
on the exact head. Trace a decision through its output and effect. Look for
separate choices that must agree, including SQL and arguments, labels and
actions, and fixture inputs and expected outcomes. Check nested JSX, aliases
and non-JavaScript paths manually. Explain which later checks observe fresh
state and must stay in place. Flag unclear code even with zero warnings.
Return fixes to the same reviewers before human handoff.
