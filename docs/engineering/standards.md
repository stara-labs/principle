# Engineering standards

[Start here](../../CONTRIBUTING.md) · [Testing and evidence](testing.md) · [Delivery](delivery.md)

## File placement

| Responsibility | Location |
| --- | --- |
| Browser interactions and server behavior | [apps/web](../../apps/web/) and [apps/api](../../apps/api/). A private module can be inactive. Check runtime registration before claiming availability. |
| Database CLI, versioned SQL and separate demo seed | [deploy/database](../../deploy/database/) |
| Staging HTTP verifier and release orchestration | [deploy/staging-smoke](../../deploy/staging-smoke/) and [scripts/ci](../../scripts/ci/) |
| API unit, database integration and web tests | [tests/integration/api/unit](../../tests/integration/api/unit/), [tests/integration/api](../../tests/integration/api/) and [tests/integration/web](../../tests/integration/web/) |
| Disposable SQL, fake senders, test identities and data | [tests/integration/fixtures](../../tests/integration/fixtures/) |
| Browser journeys and executable Gherkin scenarios | [tests/acceptance](../../tests/acceptance/). Versioned scenarios describe current behavior. Linear records the change and its rationale. |
| Deployment and packaging tests | [tests/ops](../../tests/ops/) |

Keep tests and test-only tools under `tests/`. Only test entry points may load fixtures.
Exclude them from application imports, startup, production migrations, packages and
runtime images. Authorized demos and seeds have separate entry points and environments.
See [test isolation](../decisions/pri-56-test-isolation.md) and the
[synthetic dependency inventory](../decisions/pri-81-synthetic-dependency-inventory.md).

## Implementation review

Use the simplest design that meets the agreed behavior and security needs.
Keep ordinary product logic in the app or API. Run migrations through the
release pipeline, and run tests and one-off diagnostics in CI or on demand.

Add a queue, worker, scheduler, or separate service only for a concrete need
such as work that must outlive a request, safe retries, a security boundary,
or measured load. Explain that need in the ticket and PR. Do not leave temporary
diagnostic jobs deployed by default.

## Design and frontend

Components and interaction patterns must adhere to the
[Stara Product System](https://github.com/stara-labs/stara-product-system), our design authority.
It is access-controlled. Ask a maintainer if you need access. Do not copy private system
materials into this public repository.

Use semantic HTML and accessible React components, CSS Modules for component styles, and CSS
custom properties for shared tokens. For example, a panel collapse control is a native
button with an accessible name and a clear keyboard path to reopen it.

Use the [design task routing](https://github.com/stara-labs/stara-product-system/blob/60f949e21d0fbe82dbdda5801715dbe1172e7b1b/AGENTS.md#task-routing)
and the relevant standards and rendered examples. Record the reference revision,
local observations and unresolved discrepancies. Keep Principle domain and permission
decisions with Principle. Reviewers check design conformance and accessibility.

## Proposed TypeScript convention

**For review by John.** For new or touched TypeScript modules, group explicit named
value and type exports at the bottom so readers can see the public surface together.

```ts
type Label = { text: string };

function displayLabel(label: Label) {
  return label.text;
}

export { displayLabel };
export type { Label };
```

This is a proposal. It requires no source rewrite or changes to existing import
contracts. Tool selection is deferred. The current [PR workflow](../../.github/workflows/pr-checks.yml)
has no dedicated JavaScript or TypeScript lint or formatting check and no standalone
TypeScript type check. It does run `tofu fmt -check` for infrastructure.

Record changes to established conventions in [decisions](../decisions/) and update
the relevant guide in the same PR.
