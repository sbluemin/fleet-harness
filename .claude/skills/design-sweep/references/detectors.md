# Trace the painted value

Read `runtime/fleet-screen/AGENTS.md`, `core/client/src/styles/theme.css` under that package and the relevant design-contract cases. Old theme counts and pixel recipes drift; compare the current component and its documented exceptions.

- **Channel inversion.** Trophy Hall used `--mongle-plum` in a merged badge's border and fill. That tone identifies an avatar; `--positive` conveys the PR state. Start at the painted property and follow `var()` fallbacks, component variables, `--user-accent` and both `color-mix()` operands in each theme. Match actual palette names (`--id-*`, avatar colors and identity derivatives), not every `--mongle-*` property: `--mongle-size` isn't ink. Check identity placements such as the owning human bubble before flagging a match.
- **Decoration mistaken for state.** Check `aurora`, `warn`, `positive` and `coral` on labels like LOCAL or NEW. Hueless brass indicates location or primary action; hover and focus use neutral treatments. Distinguish forced-colors system focus from a stray ring.
- **Chroma or theme drift.** Search core and feature CSS for hex and numeric `oklch()` outside theme definitions. A hardcoded chromatic fill can't retune with the theme. Near-neutral depth shadows, scrims and sheen are different.
- **Grammar drift.** Compare control height, radius, type scale, weight, focus and menu geometry with the current shared recipes and `--popover-*` variables. A local literal can match today and diverge at the next theme change.
