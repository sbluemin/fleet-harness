---
name: product-proposal
description: Compare interactive alternatives for an undecided Fleet Console feature or UX direction. Use console-e2e for reproduction and design-sweep for recurring inconsistencies.
---

# Product Proposal

A request for a confirmation dialog may really be about recovering lost work. Quote the constraint, reproduce the action in an isolated `console-e2e` build, and distinguish what you saw (steps, screenshots, counts or source) from what you infer. If the design is already settled, implement it directly.

## Make the choice testable

1. Try the delivery path early in a new Fleet Browser tab. A private Artifact may show login, `file://` may fail and a local server may be unreachable. Test the actual URL. A served local copy of a mock needs its own doctype and UTF-8 declaration.
   - For byte-exact single HTML delivery through Claude.ai, smoke-test a small synthetic file first. When using a chat container, attach the file and copy it with `cp` to the output instead of regenerating the markup. Compare the local SHA-256 (`shasum -a 256` on macOS) with `sha256sum` on the output and hash the downloaded published file too. Repeat for the final HTML. A matching container copy alone doesn't prove the publisher left the bytes intact.
2. Compare plausible alternatives on the same task. For destructive actions, try prevention, confirmation or undo: what can actually be recovered, at what cost in clicks, discoverability, accessibility and implementation? `quick` narrows the evidence and options; `full` explores the affected surfaces.
3. Build an interactive proposal with `frontend-design` and current Console tokens. Follow the “Design invariants” section of `runtime/fleet-screen/AGENTS.md`. Use synthetic content, label it as a mock, match product language in the controls and explain trade-offs in the conversation language. Exercise the important success and recovery paths and inspect screenshots.
   - Open each portaled menu or tooltip. A selector like `.mock svg` and variables on `.mock` won't reach a portal under `body`. Inspect computed SVG size, fill and stroke at the actual mount. Scope the rules and tokens to the portal root rather than styling every SVG on the page.
4. Open and select the verified proposal in the Objective's Fleet Browser. Use a new tab rather than replacing someone's page; [coordinate shared viewport changes](../console-e2e/references/fleet-browser.md#coordinate-viewport-changes). Keep the tab and its server available. If that browser is unavailable, exercise the mock headlessly and give the URL with the limitation: a working headless run doesn't mean the person can see the tab.

Give a recommendation, the evidence that favors it and what remains uncertain. For a working Console rather than a design comparison, use `console-handoff`.
