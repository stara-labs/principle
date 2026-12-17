# From a staff invitation to the right firm

[PRI-32](https://linear.app/principle-tax/issue/PRI-32) · Desktop design review · 17 December 2026

**Preflight is pending.** This is a proposed walkthrough for the staff pilot.
The [private recovery screen](../../../apps/web/private/EntryFailure.tsx) can be
checked in isolation. There is no evidence here of a working invitation mailbox,
provider, connected sign-in flow or authorized Workspace landing. Use
[PRI-44](https://linear.app/principle-tax/issue/PRI-44) for candidate results.
Keep external access closed.

## What a recipient should see

Use two synthetic firms, North and South. Start with a fresh invitation to a
non-Google work mailbox for North's first administrator. Have that administrator
invite a colleague at a **different** non-Google work mailbox. Reuse the
colleague's address only across firms, with a separate South invitation.
Never use real client records.

| Moment | Recipient experience | What the tester must verify |
| --- | --- | --- |
| Receive the invitation | The private message names the firm, intended work email, staff role and invitation purpose. It explains how to get help and warns against forwarding the link or sharing a code. | The intended recipient understands why they received it. Delivery alone proves neither reading nor identity. A shared domain grants nothing. |
| Open and verify | Verify the exact invited work email, use the managed password flow and complete required authenticator setup or challenge. Offer help without requiring a signed-in session. | An invitation opens verification only. There is no public signup, account lookup, cross-firm switcher or protected content. Reuse a verified same-firm Identity after fresh checks. For South require its own Identity and Membership. |
| Accept | After verification, make the intended firm and role clear before the person confirms membership. | Recheck the active firm, current authority, exact recipient, scoped identity and pending unexpired invitation atomically. An existing active member cannot activate twice. Race two submissions. Only one may succeed. Never leave a usable session after a partial failure. |
| Enter as the initial administrator | **North · Administrator**. “This pilot uses sample data. Don’t enter or upload real client information.” Primary action **Invite a teammate**. | Arrive at Workspace home. The action opens the protected staff management path. The [PRI-40](https://linear.app/principle-tax/issue/PRI-40) invitation path must work before accepting this result. |
| Enter as an invited colleague | **North · Firm Member**. Show the same sample-data notice. Primary action **View your profile**. | Start on Workspace home. Only the action moves to the person's own Settings profile. Try administrator actions directly and verify server denial. |
| Return | Show sign-out, privacy and accessible support on both landings. Sign out and sign back in for the intended firm. | Back, refresh and an old session cannot recover protected content. A South sign-in cannot open North. Neither role sees client work, a blank shell or another firm's identity. |

Ask without coaching, “Which firm are you in? What is your role? What can you
do next? What information can you use here?” A missing or unauthorized destination
fails the walkthrough. A successful sign-in alone cannot pass it.

**Future firm change, design check only.** If a person leaves North for South,
their new staff membership transfers no North rights. A future client would
need an explicit grant to an engagement or document without becoming staff.
Neither changing firms nor sharing a Vault original transfers ownership to a
firm. Leave portability and retention to [PRI-50](https://linear.app/principle-tax/issue/PRI-50).
The pilot adds no client accounts or tables.

## Interrupt the journey

| Exercise | Safe result and next action |
| --- | --- |
| Expired, canceled, used, forwarded, unknown or wrong-email link | Give the same neutral response without confirming the firm, account or cause. Offer both routes below. A new invitation requires the appropriate authorized issuer. |
| Mail missing or provider unavailable | Use an established contact to check delivery. For a known provider outage, wait and start fresh. Existing sessions continue only within normal limits while the server can verify current authorization. Never offer an alternate path around verification. |
| Authenticator enrollment fails | Explain that setup did not finish. Restart sign-in and complete enrollment before acceptance. Staff must ask an authorized firm administrator to reset a lost factor and enroll a replacement before access. No self-service reset. |
| Known membership loss in the current authorized context | Suspend or remove the member. Deny the next protected request, clear protected state and return to sign-in with “You no longer have access to this firm. Contact your firm administrator if you think this is a mistake.” A fresh invitation cannot bypass suspension. Removal is terminal. |
| Firm frozen or unavailable, conflicting firm context, unknown account or ambiguous activation result | Remove protected content and credentials. Deny entry without identifying another firm or confirming membership. Offer fresh sign-in and support. Never use the known-loss message to explain an unverified denial. |
| After one hour idle | Use a controlled clock. Check a non-blocking, accessible countdown showing time remaining. Verify the warning is announced without moving focus. Polling cannot reset idle. Use **Continue session** by keyboard while valid to reset idle only. Repeat without continuing and confirm server denial at expiry. |
| At eight hours from sign-in | Stay active. The accessible countdown must warn that fresh sign-in is required. No continuation can extend the deadline. Check server denial at eight hours even after an earlier idle continuation. Race revocation against continuation and verify that a revoked or expired session never revives. |
| Assistance needed | Find a keyboard-accessible support route before entry and after session loss. Ask for help without disclosing a link, code or client information. Support cannot grant access by conversation alone. |

Simulate mail, identity-provider and authorization-store failures separately.
Check that retries create no duplicate offer and outages never extend sessions.
Deny requests when current authorization cannot be verified. Restoring the
service must not revive revoked access.

If the connection drops after acceptance commits, start fresh sign-in.
Never replay acceptance or create a second membership.
Repeat the denial cases with both roles. Verify that URLs, diagnostics,
analytics and visible responses do not disclose invitation material or another
person's details. Enforce the [permission matrix](../pri-30/README.md) and
[threat checks](../pri-31/README.md) even when the UI hides an action.

## Recovery finding for PRI-60

On a rejected invitation the first administrator may have no administrator to
ask. In the [isolated fixture](../../../tests/acceptance/entry/README.md),
the focused heading's accessibility description contains only the instruction
to ask a firm administrator. Tab moves to **Back to sign-in**. The onboarding
contact appears after that button in document order. A person following the
first instruction could get stuck. This identifies an ordering risk. A screen-reader pass is still due.

Proposed reading order for every rejected invitation, independent of the cause
or person's actual role.

1. **This invitation can’t be used**
2. If you’re joining a firm, ask your firm administrator for a new invitation.
3. If you’re setting up your firm, ask your existing Principle onboarding contact for help.
4. Don’t forward the link or share a sign-in code.
5. **Back to sign-in**

[PRI-60](https://linear.app/principle-tax/issue/PRI-60) should place both routes
before the action and associate both with the heading. Verify announcement
on first render and when the state changes. The button starts fresh sign-in
only. An authorized Principle operator must independently verify the intended
first administrator through the existing contact before reissue.

## Evidence and release decisions

At base `a53d1089e425fc80d5d212eb761e61a681221ac1`, seven component assertions
passed with `npm test --workspace apps/web`. The [browser script](../../../tests/acceptance/entry/entry-smoke.mjs)
passed 20 combinations in Chromium 145.0.7632.6. Five recovery states ran at
320 and 1280 CSS pixels in light and dark schemes. Checks included focus,
accessible description, keyboard activation, doubled text size, forced colors,
overflow and axe. The current assertion compares the heading description
with the first paragraph. It cannot establish that both routes are announced.
To reproduce, open the fixture with `?case=invitation`, inspect the focused
heading's computed description, press Tab and compare the action with the
following paragraph. The destination is synthetic.

- **Product and Design** — Sundip Patel to confirm separate firm entry without
  switching and the first-admin recovery wording. Confirm each role's home
  and next action with Engineering.
- **Technical and accessibility** — John Lozano to confirm the applicable
  accessibility criteria and immutable Stara reference, review the control
  evidence and identify any self-review gap. Design and Accessibility should
  review the reading order and compact action spacing before integration.
- **Independent verification** — A non-builder runs the uncoached candidate
  on a supported desktop browser using keyboard and a real screen reader.
  Check visible focus, meaningful names, announcements, contrast, browser
  zoom and reflow on every path. Record revision, artifact digest, environment,
  configuration, browser and assistive technology versions, expected and
  observed results, redacted evidence, severity, owner, retest and limitations
  in PRI-44. Link [PRI-66](https://linear.app/principle-tax/issue/PRI-66)
  and [PRI-67](https://linear.app/principle-tax/issue/PRI-67). Missing mandatory
  evidence or a failed required path blocks exposure.
- **Pilot learning** — During separately authorized partner onboarding ask
  what was unclear before reaching home. Limit learning data to available
  delivery outcome, MFA enrollment outcome, correct entry and the step where
  someone got stuck. Exclude email addresses, codes and links. Keep protected
  [audit evidence](../pri-29/README.md) separate. Partner feedback follows
  authorization and is never a substitute for internal preflight.

[PRI-22](https://linear.app/principle-tax/issue/PRI-22) governs implementation
authority. [PRI-42](https://linear.app/principle-tax/issue/PRI-42) governs exposure.
Neither decision is made here.
