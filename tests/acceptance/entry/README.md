# PRI-59 recovery screen

Run the component assertions with `npm test --workspace apps/web`. For the
isolated keyboard, reflow and axe checks, run from the repository root after
installing the workspace with Node 24.

```sh
npm install --prefix tests/acceptance/entry --ignore-scripts --no-save --no-package-lock playwright@1.58.2 axe-core@4.13.0
tests/acceptance/entry/node_modules/.bin/playwright install chromium
node tests/acceptance/entry/entry-smoke.mjs
```

Only this loopback fixture selects a message from the URL. The opt-in activation host selects a fixed reason internally. Its button opens a synthetic destination in this test.

The future host must discard protected content and credentials before showing
a failure and restart sign-in from a trusted destination. Never retry an old
request or infer the cause of a null activation. Use the neutral fallback for
that outcome, unavailable authorization, suspension, removal, freeze and
wrong-firm requests. Reserve `session` for known expired or revoked sessions
and `provider` and `enrollment` for known failures in those steps.

This exercise verifies only the recovery screen. It cannot prove server
denial, session invalidation, provider integration or assistive technology
behavior in the eventual sign-in flow.

## PRI-60 unusable invitations

Use one fixed `invitation` state after a known invitation rejection. Expired,
canceled, used, forwarded, mismatched and unknown invitations all get the
same guidance. The screen takes no invitation details. It tells intended
recipients to request a new invitation from their firm administrator and
directs first administrators to their existing Principle onboarding contact.
Only a fresh sign-in can be requested here. The screen cannot resend, accept
or retry a link.

Keep the cause, link, query string, recipient, tokens and provider details
out of the component and diagnostics. A null activation alone still takes
the neutral fallback above. The host must handle URL cleanup and log
redaction before exposing a real invitation flow.

The web tests exercise the fixed message and a synthetic URL. The disposable
PostgreSQL tests exercise denial separately through first-admin activation,
including a different verified recipient in the right tenant. No staff
acceptance endpoint or live recovery flow exists in this slice.

## PRI-59 design comparison

Compared the provider failure in Chromium at 1280 × 720 in light and dark
themes against Stara Product System revision
`60f949e21d0fbe82dbdda5801715dbe1172e7b1b`. Checked the compact text pair
and primary action in both `reference/components.html` and `reference/index.html`.
The comparison used computed styles and line-box positions. Values below
are CSS pixels, with type expressed as size / line height / weight.

| Measurement | Both specimens | Original draft | Revised screen |
| --- | --- | --- | --- |
| Heading | 13 / 16 / 500 | 20 / 27 / 600 | 13 / 16 / 500 |
| Instruction | 12 / 15 / 450 muted | 14 / 21 / 400 primary | 12 / 15 / 450 muted |
| Related text gap | 3 | 16 | 3 |
| Primary action height | 28 | 43 | 28 |
| Action label | 12 / 16 / 500 | 14 / 21 / 550 | 12 / 16 / 500 |
| Inline padding per side | 8 | 16 | 10 |

The revised primary and muted text colors, action fill and inverse label
matched both rendered themes. The button returns to sign-in without submitting
a form, so it uses the compact primary action. The Buttons section in
`standards/ELEMENT_SPECIFICATIONS.md` specifies 10px inline padding for
all variants. Neither source establishes precedence for this discrepancy.
Use the written value provisionally because it explicitly covers this variant.
The 2px difference per side remains open for design review.

The smoke checks both widths in both themes, including 200% root text size,
a long label, forced colors and keyboard activation. It checks the focused
heading's accessible description in Chromium's accessibility tree. Actual
screen-reader speech and browser-level zoom still need separate verification.
