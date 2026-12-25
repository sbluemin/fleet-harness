# Fleet Console

`runtime/fleet-console` is the published package (`@dotobokuri/fleet-console`) for Fleet Console with its browser screen and the `fleet` terminal launcher; it holds no source files and packs the `../fleet-core/` and `../fleet-web/` builds.

## Directory index

| Directory | Responsibility |
|---|---|
| `../fleet-core/` | Console API server, `fleet` CLI entry, host features/foundation, domain and security/state rules (`../fleet-core/AGENTS.md`) |
| `../fleet-screen/` | Shared feature screens, screen state, slots, UI foundation, and design invariants (`../fleet-screen/AGENTS.md`) |
| `../fleet-protocol/` | Versioned API contract, shell/lifecycle/release conventions, and per-feature shared contracts (`../fleet-protocol/AGENTS.md`) |
| `../fleet-openui/` | Shared OpenUI judgment engine and language guide (`../fleet-openui/AGENTS.md`) |
| `../fleet-web/` | Browser entry and web slot implementations (`../fleet-web/AGENTS.md`) |
| `../fleet-desktop/` | Electron native shell and bundled Desktop screen (`../fleet-desktop/AGENTS.md`) |
| `../fleet-mobile/` | Mobile shell and bundled Mobile screen |

## Distribution constraints

- The web build belongs to `../fleet-web/`; Desktop and Mobile carry their own bundle of `../fleet-screen/`. `@dotobokuri/fleet-console` packs `../fleet-core/` and `../fleet-web/` and owns both published bins (`fleet`, `fleet-console`). `scripts/pack-fleet-core-release.mjs` packs `@dotobokuri/fleet-core` from the same core build without `dist/client`, with its own release assets and the `fleet` bin only; an installed package updates only from its own assets. Console's own listener keeps the loopback and remote rules in [Security and state constraints](../fleet-core/AGENTS.md#security-and-state-constraints).
- Published Console artifacts are self-contained: workspace packages are bundled and must not survive as workspace-version dependencies.
- The published `./desktop-protocol` subpath is a compatibility surface for shipped Desktop shells under always-latest Console installs; keep its export surface unchanged. Keep the published bundle runnable by shipped Desktop shells' embedded Node 22.23.1 (`pnpm check:old-shell-node-floor`, also run in `@dotobokuri/fleet-console` build and `.github/workflows/core-boundary.yml`).
- Separately bundled entries (each `../fleet-core/tsup.config.ts` entry, and the packages that ship their own copy) may load separate copies of a module. Never coordinate across that boundary through module-scoped singleton state.
