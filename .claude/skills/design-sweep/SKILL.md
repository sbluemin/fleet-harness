---
name: design-sweep
description: Audit broad or recurring visual inconsistency across Fleet Console core and features. Use product-proposal for new UX direction and a direct fix for one already-diagnosed CSS defect.
---

# Design Sweep

A color search finds where to look, not what the user saw. Sweep core client and feature CSS in `runtime/fleet-screen` or the requested subset. Include `runtime/fleet-screen/features/*`, where core-only sweeps miss literals. Compare against current tokens, doctrine comments and `tests/design-contract.test.ts` using [detectors](references/detectors.md). A `quick` pass lists candidates and known exceptions.

For a full sweep, reproduce the affected interactions with `console-e2e` in the reported theme. Two comparisons that look similar catch different bugs:

- **Did hover register?** On the light surface capture one resting chip with the pointer away and menu closed. Hover its hit target without clicking, wait for the transition and capture the same region. Focus and menu-open styles can hide a missing wash.
- **Do peers share a fill?** In The World compare resting surfaces such as the sidebar emblem, Search and Add side by side, at the same sky phase and backdrop. Compare like roles, not glyphs, selected rows or status badges. Computed background color omits gradients, borders, shadows and glass composition.

Tie each finding to a source line, role, theme, state and screenshot. Separate unobserved candidates. For a requested fix, [change and verify the owning token or rule](references/implementation.md). Use `product-proposal` when the open question is a new visual language.
