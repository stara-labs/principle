# Repository readability audit and remediation plan

[Engineering standard](../engineering/standards.md#human-readability) · [Review responsibilities](../engineering/delivery.md#readability-review) · [Reproduce the measurements](../engineering/testing.md#readability-checks)

## Scope and baseline

The baseline is [11ee1960](https://github.com/stara-labs/principle/commit/11ee196000b6e490858fabb3931aa0e5f2cab9cf), after #92.
The inventory covers all 252 tracked paths. The existing rules measured 179
sources and returned 84 prompts in 49 files. These include 45 function length,
34 complexity and five file length prompts. One function can trigger two rules.

Review also covered the 19 paths outside the scanner and the documentation and
evidence inventory (36 Markdown documents and 18 screenshots). Inspect manifests,
HTML, ignore lists, service configuration, examples and expected output manually.
Treat generated lockfiles, licenses and images as artifacts. Check their provenance,
references or packaging where affected. Keep released migration bytes immutable.

## Implementation order

| Area | Files flagged | Prompts | What a reader should be able to follow |
| --- | ---: | ---: | --- |
| API and operator server | 13 | 23 | Follow a request from routing through origin, identity and role checks to the authorized effect or denial. Name checks on tokens and database rows. Retain the order of locks, writes, receipts, commit and delivery. |
| Customer and operator web | 8 | 18 | Trace the active screen, focus, request, retry and recovery. Separate panel commands from display and isolate geometry from preview interaction. Keep countdown invalidation and cleanup together. |
| Database, diagram and smoke tools | 3 | 7 | Select a profile, validate the ledger and postconditions under one lock, render the catalog and validate the smoke target. Preserve all CLI names, inputs and failure states. |
| Integration tests | 20 | 26 | Separate cluster and browser fixtures from first-admin, identity, operator, invitation, clock, retention and access scenarios. Name the prerequisite that fails and release waiters, clocks and clients on failure. |
| Browser acceptance | 3 | 8 | Follow entry, keyboard, countdown and stale-response scenarios. Keep the single-file smoke entry point used by the packaged job. |
| Operational tests | 2 | 2 | Name evidence checks and preserve the single ordered migration rehearsal. Keep each failure attributable. |

Manual review found a separate problem in the staging app infrastructure tests.
Independent startup requirements share a diagnostic, so a reader must inspect the
whole condition to determine which one failed. Give those requirements individual
checks. No change to infrastructure resources or release policy is needed.

## Verification and boundaries

Compare the old and new trees with the same rules. Inspect **every remaining
prompt** and explain retained ownership and risk in the PR. Verify static checks,
test case names, skips, per-suite coverage, schema and diagram integrity, CLI and
packaged rollback, browser behavior and sanitized captures. Confirm both success
and denial paths. Do not trade diagnostic detail or ordered safety checks for a
smaller number.

These changes target merged main only. Reconcile the open feature stack separately
after review. In particular, recheck the migration profiles, activation handlers,
session cutoff, browser controls and test fixture imports against their revised
parents. Disposable tests cannot establish live delivery, customer access or
external qualification.
