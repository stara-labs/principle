# PRI-9: Principle owns the preview theme

The standard local and staging builds use the same Principle-owned shell theme
for both synthetic previews. The Stara Product System remains the reference for
design review, but its private files are not build inputs. The former local
private overlay has been retired.

The CSS module defines the shell's semantic values, spacing, colors, and frame
sizes. The variable Inter font comes from the pinned public npm package; its SIL
Open Font License is shipped with the app. No private repository, credentials,
or separate release workflow are needed.

Verify the packaged CPA and client routes in Chromium using the standard
acceptance test, including both themes, the rendered frame, and panel controls.
Staging uses the existing protected release path and synthetic data only.
