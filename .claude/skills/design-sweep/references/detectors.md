# Design drift detection and classification

## The design charter (the yardstick)

Living sources — read these for the target scope. The figures below are detector leads, not acceptance thresholds; verify every token, count, dimension, and exception against these sources before classifying a defect:

- `runtime/fleet-screen/core/client/src/styles/theme.css` — token vocabulary and per-theme envelopes.
- `runtime/fleet-screen/tests/design-contract.test.ts` — the machine-readable charter: what is already pinned and enforced.
- `runtime/fleet-screen/AGENTS.md` + doctrine comments inside `components.css` — approved exceptions and channel rules.

**Three-channel color charter.** Every color speaks on exactly one channel:

1. **Signal = state only** — `aurora` (awaiting), `warn` (turn/progress), `coral` (danger), `positive` (complete). Never used for identity, branding, or decoration (e.g. a LOCAL/NEW badge is not a state).
2. **Location = brass only** — current location and primary action, painted in the hueless accent ink (brass carries no gold in any theme). Hover, keyboard focus, and an open menu's anchor are neutral washes (`--wash-*`, `--focus-face`); an outline, ring, or recolored border for focus is drift, except the `forced-colors` system ring. Brass never idles at full strength ("lights-out" rule: no permanently lit brass ornaments).
3. **Identity = owner identity only** — theme-tuned ink (`--id-*`), avatar body colors and their derivatives belong on the placements allowed by `runtime/fleet-screen/AGENTS.md` and applicable doctrine. Identity never repaints signal surfaces or caption fills; borders stay state-owned outside the designated panel actions. Raw hex identity colors outside theme token definitions are defects.

**Control grammar.** The dominant control pattern is mono 10px 700 uppercase · min-height 34px · `--radius-xs` · neutral-wash hover. Popovers and menus use the `--popover-*` tokens (width, padding, row height, row radius, icon size, divider space) from `theme.css`; a menu with its own literal sizes is grammar drift. Heights snap to {24, 28, 34, 44}; radius vocabulary is {`--radius-xs`, `--radius-md`, `--radius-pill` for dots/pills only}. Raw px radii and off-snap heights are drift.

**Envelopes.** The skeleton sits at very low chroma (C≈0.012–0.02); identity tones live in a per-theme chroma envelope (instrument≈0.06 / maritime≈0.085 / carbon≈0.05). Any chromatic raw literal outside `theme.css` breaks two rules at once: it jumps the envelope and it cannot retune per theme; near-achromatic shadow/scrim/sheen depth literals are the sanctioned exception (`runtime/fleet-screen/AGENTS.md`, Design invariants).

**Defect taxonomy** — classify every finding as one of:

1. **Channel inversion** — a color speaking on a channel it does not own (identity on border/state, signal tokens as decoration, brass as identity).
2. **Chroma jump** — raw literals whose chroma breaks the skeleton envelope.
3. **Theme invariance** — hardcoded values that do not respond to the three-theme switch.
4. **Grammar drift** — controls deviating from the dominant pattern (typography, height snap, radius vocabulary).

### Static detector sweep

Run the detectors over `<scope>` — for `full` depth, sweep each surface family (in parallel when useful); for `quick`, run directly:

- **Raw color literals**: `oklch\([0-9]` and hex literals in any CSS outside `theme.css` token definitions. Near-achromatic shadow/scrim/sheen literals are doctrine-sanctioned depth effects (`runtime/fleet-screen/AGENTS.md`, Design invariants) — classify them out instead of reporting them. Always include features (`runtime/fleet-screen/features/*`); most raw literals live there.
- **Signal misuse**: `warn|aurora|positive|coral` tokens on non-state surfaces (badges, chips, avatars, identity marks, version labels).
- **Brass misuse**: brass on permanently-lit ornaments or identity roles (its only roles: location and primary action), or a chromatic brass literal in any theme block.
- **Focus outlines**: `outline:` or ring `box-shadow` in `:focus`/`:focus-visible`/`:focus-within` rules outside `forced-colors` blocks.
- **Identity leaks**: inspect text, fills, and borders that convey state, including badge variants. Match complete palette token names from `theme.css` (`--id-*` ink, avatar body colors such as `--mongle-plum`, and derivatives such as `--identity-bubble-plum`), not arbitrary `--mongle-*` names like `--mongle-size`. Trace the painted property's `var()` aliases (including `--user-accent`, fallbacks, and component-set variables) and `color-mix()` operands to their sources in the applicable theme; start at the state rule even if it names only a local variable. Treat matches as leads, not findings. An avatar or character body and the owning conversation's human bubble can legitimately use these colors; the same colors on a badge that communicates status are candidates for channel inversion. Check the current invariants and doctrine for other placements, including borders, glows, caption fills, and spines.
  - Example: Trophy Hall's merged badge mixed `--mongle-plum` into its fill and border, conveying PR state through avatar color. The corrected rule mixes `--positive` instead; the same avatar tone on the character body is not a candidate.
- **Grammar drift**: `border-radius: [0-9]` raw px values; `999px` outside `--radius-pill`; control heights off the snap; non-mono/non-uppercase text on control-class elements.

Use exact-match patterns; substring greps produce false positives that poison the report.

### Diagnose and classify

Map every confirmed finding to the defect taxonomy with `file:line` evidence and a one-line channel diagnosis ("LOCAL chip speaks warn — a state token — for what is environment identity"). Severity order: channel inversion > envelope breaks (chroma/theme) > grammar drift. Keep static candidates separate from live-screen findings (Execution steps 2–3): record the property and token chain for each candidate, and the rendered surface, state, theme, and screenshot for confirmation. If no screen was checked, mark the candidate visually unverified.
