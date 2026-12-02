# Fleet Protocol

`runtime/fleet-protocol` (`@fleet-console/protocol`) owns the versioned API contract (`api/`), shell/lifecycle/release/remote conventions, shared foundation packages (`foundation/lifecycle`, `foundation/link`, `foundation/i18n`), and per-feature shared contracts (`features/`).

## Directory index

| Directory | Responsibility |
|---|---|
| `api/` | Versioned API contract (`contract.ts`) and public read addresses (`public-addresses.ts`) ([section 2](../../docs/arch-transition-contract.md#2-packages)) |
| `desktop/`, `lifecycle/`, `release/`, `remote/` | Shell, lifecycle, release, and remote-access conventions |
| `features/` | Per-feature shared contracts |
| `foundation/` | Process lifecycle contract IO, i18n, link, and shared foundation contracts (approval, font-picker, infra) |

## Package boundaries

- Import rule R1/R6: `fleet-protocol` imports nothing outside itself — no other workspace package (including `fleet-openui`) and no npm package (`pnpm check:package-boundary`; see [section 3](../../docs/arch-transition-contract.md#3-import-rules)).
- Node-only parts: Node built-ins are allowed only in the explicit Node-only parts (`foundation/lifecycle/**`, `desktop/index.ts`, and `lifecycle/index.ts`); every other file uses no Node built-in and no DOM global, and runs unchanged in Node and in a browser ([section 3](../../docs/arch-transition-contract.md#3-import-rules)). `fleet-screen` and entry points must never import a Node-only part.

## Shared contract placement

- Host code may consume public APIs from features and foundation, but must not import any package's implementation paths. Browser code remains Node-free. Shared contracts live in `runtime/fleet-protocol/` under per-feature directories (or `foundation/` when domain-free); nothing feature-less is collected there, and do not add broad facade/barrel exports over features or foundation.
