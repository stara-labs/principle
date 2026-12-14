# PRI-9: Build a styled preview without public artifacts

The public Principle build keeps the synthetic fallback. The Stara Product
System overlay is an internal evaluation of the CPA and client shells, not
a claim of full Product System conformance.

- Product System: `stara-product-system` 0.1.0
- Revision: `60f949e21d0fbe82dbdda5801715dbe1172e7b1b`
- Token source: `tokens/tokens.json`; build input: `tokens/tokens.css`
- Reference: `reference/index.html`
- Validated: false

## Build and verify

On an authorized workstation with a local Docker engine and access to the
pinned Product System checkout, run:

```sh
image="$(bash scripts/staging/build-private-preview.sh "$STARA_PRODUCT_SYSTEM_CHECKOUT" "$PRINCIPLE_COMMIT_SHA")"
```

Use a full, reviewed Principle commit SHA. The script exports only the
committed app source, overlays the pinned stylesheet and font in a
disposable directory, and loads the image into the local engine. It includes
the font license and attaches both source revisions as OCI labels. It does
not push, deploy, upload an artifact, or export a cache. It refuses CI and
remote Docker endpoints.

Use the packaged Chromium smoke against that image with a disposable synthetic
database. From the Principle checkout with Playwright installed for the
acceptance test:

```sh
PRI20_APP_IMAGE="$image" PRI9_EXPECT_STARA=true node --test tests/acceptance/local-stack.test.mjs
```

The private-mode assertions check that the font, its license and pinned frame
tokens are present in the packaged image. Verify both preview routes load and reload with the pinned tokens
and font, then compare light and dark themes and panel behavior with the
reference. Record both revisions, the tested image identity, and the result.

## Private handoff boundary

The public GitHub workflow uploads a complete checked image as an artifact,
even with auto-deploy off. Do not inject internal assets into that workflow.
An approved private handoff must keep the compiled assets private end to end,
including image storage, CI artifacts and caches, and access to the running
app. If published, verify the tested digest in a restricted registry and use
that exact digest for staging. Keep staging sign-in in place.

This builder does not enable a private deploy path. Before serving a styled
revision, approve the private publisher and promotion path and make sure a
later automatic public fallback build cannot silently replace it.
