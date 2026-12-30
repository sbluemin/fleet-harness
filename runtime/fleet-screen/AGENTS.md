# Fleet Screen

`runtime/fleet-screen` (`@fleet-console/screen`) owns the shared feature screens, screen state, slot definitions (`slots/`), UI/markdown/font-picker foundation, and screen assembly.

## Directory index

| Directory | Responsibility |
|---|---|
| `core/client/` | Shared screen composition, global chrome, and feature integration |
| `slots/` | Slot definitions (`ScreenSlots`) and `MountScreen` signature for runtime-provided capabilities ([section 6](../../docs/arch-transition-contract.md#6-slots)) |
| `connection/` | Shared connection behavior and transport seam across web and Desktop runtimes ([section 7.1](../../docs/arch-transition-contract.md#71-remote-attach-credentials-flow-and-signals)) |
| `features/` | Vertical product owners (client): character (every Mongle and the Admiral), execution, Models, Browser, Computer Use, Remote Access, Workbench, Settings, Updates, Onboarding, Commodore, Objectives, Quota |
| `assets/` | Models and images: `character/` and `icons/` ship in the apps. `world/` is used only by the World scene and is downloaded, so read it with `worldAsset()` ([README](assets/world/README.md)) |
| `foundation/` | Generic React UI helpers, Markdown, and Font Picker |
| `tests/` | Screen and integration contracts |

## Package boundaries

- Import rule R3/R1/R6: `fleet-screen` never imports `fleet-core`, `fleet-web`, `fleet-desktop`, `fleet-console`, or any Node-only part of `fleet-protocol`, and consumes other packages through declared `exports` only (`pnpm check:package-boundary`; see [section 3](../../docs/arch-transition-contract.md#3-import-rules)). It may import `@fleet-console/openui` and non-Node-only `@fleet-console/protocol` exports.
- Platform neutrality and slots: the screen never detects its runtime from the user agent, a global, or a URL, and receives all runtime capabilities through `ScreenSlots` (`slots/index.ts`, with absent capabilities represented as `null`; OS keyboard conventions are allowed in one module of `fleet-screen` only; see [section 6](../../docs/arch-transition-contract.md#6-slots)).
- See [Domain boundaries](../fleet-core/AGENTS.md#domain-boundaries) for feature ownership, global/window chrome, and feature-pane boundaries, [Security and state constraints](../fleet-core/AGENTS.md#security-and-state-constraints) for browser DTO/static-asset sensitive-data limits and volatile browser preferences, and [Shared contract placement](../fleet-protocol/AGENTS.md#shared-contract-placement) for browser Node-free and shared-contract rules.

## Security and rendering constraints

- Shared markdown and Mermaid output must remain sanitized before DOM insertion; Mermaid stays strict with HTML labels disabled, and renderer-supplied bind functions are never executed.

- `features/console-use` lets an agent press what a person would see. Put `data-person-only` on a control or region that only the person may use: answers, approvals, chat composers, sign-in, trust and permanent deletion. Core refuses those requests as well ([person-only routes](../fleet-core/AGENTS.md#security-and-state-constraints)), so a missing mark is a wasted step rather than a hole. A person-only request that waits before it is sent keeps who started it with `keepActor()` (`connection/actor.ts`).

## Design invariants

- Use **seamless minimalism** for new and redesigned UI. Make the background and content read as one continuous surface. Use spacing and typographic hierarchy rather than nested cards or rows of chips to distinguish groups. Reveal controls when needed. Keep the glass treatment on separate layers such as popovers, modals and overlays where the theme and surface tokens support it.
  - The World (`features/the-world`) is exempt from seamless minimalism.
- Every color speaks on exactly one channel: signal tokens (`aurora`/`warn`/`coral`/`positive`) carry state only, and global `brass` is a hueless accent ink for location and primary action only. Identity tones color caption title ink, pastel mongle bodies, and the owning conversation's right-hand human bubbles, composer send/stop controls, and dedicated panel actions; they never repaint signal surfaces or caption fills, and borders outside those dedicated panel actions remain state-owned. Commodore role marks retain their independent gold tone and commander antennae their fixed bulb tone on both hosts.
- Hover, keyboard focus, and an open menu's anchor speak through neutral washes (`--wash-*`, `--focus-face`), except text-entry fields: keep their background unchanged and emphasize only the neutral outer edge; composite fields own that edge on the wrapper, never again on the inner input. Other controls use no outline, ring, or recolored border; `forced-colors` restores the system focus ring. Popovers and menus share the `--popover-*` size and surface tokens in `theme.css`.
- Core and feature CSS consume colors only as theme tokens via `var()`/`color-mix`; chromatic raw literals live solely in `theme.css` token definitions so the dark and light themes retune together. Near-achromatic shadow, scrim, and sheen literals that carry depth rather than hue are the sanctioned exception.
- Feature stylesheets load into the whole Console document with no automatic scoping. In Objectives and Quota, scope new or changed selectors under a class the feature owns, prefixed with its name (such as `.objectives-`), and restyle a shared core class such as `.markdown-body` only beneath such a class. Do not couple feature styles to internal host classes.
- `tests/design-contract.test.ts` pins the design grammar: a legitimate grammar change updates the contract together with the change, and intentional exceptions are recorded as doctrine comments beside the exempted CSS rule.
