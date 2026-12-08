---
name: design-sweep
description: Audit broad or recurring visual inconsistency across Fleet Console core and features. Use product-proposal for new UX direction and a direct fix for one already-diagnosed CSS defect.
---

# Design Sweep

Audit whether the product reads as one design system. Raw code values are candidates, not findings; confirm against live screens and the current design contract.

## Inputs and scope

Default `<scope>` is core client styles plus all `runtime/fleet-screen/features/*` CSS; honor a user-narrowed scope. Default `<depth>` is `full`; `quick` reports static candidates only and never repaints. Consult a prior sweep when available to avoid relitigating approved exceptions.

## Execution

1. Consult the scoped current tokens, `design-contract.test.ts`, and doctrine comments on the files you touch. Actual tokens/contracts/exceptions outrank historical figures in [Detectors and classification](references/detectors.md).
2. Use exact patterns to find raw chromatic colors, decorative signal use, brass-role drift, identity leaks into state/borders, and typography/height/radius candidates. Exclude approved near-achromatic depth effects and other sanctioned exceptions. Investigate real regressions even in test-pinned areas, but do not report their mere existence as defects.
3. For `full`, invoke `console-e2e` on an isolated build and measure affected screens in the dark and light themes. Confirm static candidates and code-invisible drift through real interactions and screenshots. Mark `quick` results as visually unverified candidates, not confirmed visual defects.
   - **Hover feedback: same chip, two states.** When checking chip feedback, capture it at rest on the affected light-theme surface, with the pointer away and any menu closed. Move the pointer onto the actual hit target without clicking and capture the same region after the transition settles. Does the intended wash visibly appear? An open menu, keyboard focus, or a matching CSS rule is not evidence of pointer hover.
   - **Shared fill: same surface and state, two or more chips.** When a surface in The World is in scope, compare resting chips side by side on that surface in the same sky phase and backdrop conditions. Choose peers by role and documented design intent, not proximity: the sidebar emblem, Search, and Add are peers where they are meant to share the round glass treatment. Exclude intentionally different treatments, such as a selected row or a status badge; compare the chip surfaces, not their glyphs.
   - Use the rendered captures to make separate judgments about hover feedback and shared fill. Computed `background-color` can help explain a difference, but it leaves out gradients, overlays, borders, shadows, and the backdrop showing through glass. If the available captures do not show the needed states and surface, leave that comparison visually unverified.
4. Classify confirmed findings as channel inversion / chroma jump / theme invariance / grammar drift. Include `file:line`, screenshot, and a role diagnosis.
5. Route material redesign (new tokens/grammar/identity) through `product-proposal` and its interactive mock. Seek approval of a concrete fix list for existing-contract conformance. Do not repeat approval already granted for that scope.

## After implementation approval

Read [Implementation and verification](references/implementation.md), then make token-first changes in a dedicated worktree. Preserve persisted-key compatibility and co-update contract tests for legitimate grammar changes. Never disable tests or erase exceptions to get green.

Run available tests/typecheck/build for affected Console and each plugin. Before delivery, compare **headed screenshots** against the approved mock in all three themes. Confirm the selected `console-e2e` driver ran headed; agent-browser defaults to headless unless `--headed` is passed. If unavailable, leave that gate unverified. Invoke `pr-workflow` only when publication is within authorized delivery scope.

## Completion

A diagnosis request ends after scope, candidates/findings, exceptions, evidence, and recommendation are delivered. An implementation request ends after all approved items, relevant functional checks, and the visual gate pass. Do not keep expanding to unrelated surfaces. Report unmeasured themes, failed checks, exclusions, and publication status separately.
