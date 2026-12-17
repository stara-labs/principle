# PRI-59 recovery screen

Run the component assertions with `npm test --workspace apps/web`. For the
isolated keyboard, reflow and axe checks, run from the repository root after
installing the workspace with Node 24.

```sh
npm install --prefix tests/acceptance/entry --ignore-scripts --no-save --no-package-lock playwright@1.58.2 axe-core@4.13.0
tests/acceptance/entry/node_modules/.bin/playwright install chromium
node tests/acceptance/entry/entry-smoke.mjs
```

Only this loopback fixture selects a message from the URL. The component has
no application route. Its button opens a synthetic destination in this test.

The future host must discard protected content and credentials before showing
a failure and restart sign-in from a trusted destination. Never retry an old
request or infer the cause of a null activation. Use the neutral fallback for
that outcome, unavailable authorization, suspension, removal, freeze and
wrong-firm requests. Reserve `session` for known expired or revoked sessions
and `provider` and `enrollment` for known failures in those steps.

This exercise verifies only the recovery screen. It cannot prove server
denial, session invalidation, provider integration or assistive technology
behavior in the eventual sign-in flow.
