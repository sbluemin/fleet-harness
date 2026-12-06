# Fleet Web

`runtime/fleet-web` (`@fleet-console/web`) owns the browser entry (`index.html`, `src/`, `vite.config.ts`, `public/`) and web slot implementations; it holds no feature screens.

## Directory index

| Directory | Responsibility |
|---|---|
| `src/` | Browser entry and web slot implementations |
| `public/` | Static browser entry assets (`favicon.svg`, `theme-boot.js`) |

## Package boundaries

- Import rule R4/R1/R6: as an entry point, `fleet-web` imports workspace code only from `fleet-screen`, non-Node-only parts of `fleet-protocol`, and itself — never `fleet-core`, `fleet-openui`, `fleet-desktop`, `fleet-mobile`, or `fleet-console`, and through declared `exports` only (`pnpm check:package-boundary`; see [section 3](../../docs/arch-transition-contract.md#3-import-rules)).
- See [Shared contract placement](../fleet-protocol/AGENTS.md#shared-contract-placement) for browser Node-free rules, [Design invariants](../fleet-screen/AGENTS.md#design-invariants) for shared screen rules, and [Distribution constraints](../fleet-console/AGENTS.md#distribution-constraints) for how `@dotobokuri/fleet-console` packs the web build.
