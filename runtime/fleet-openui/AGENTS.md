# Fleet OpenUI

`runtime/fleet-openui` (`@fleet-console/openui`) is the leaf package holding the shared OpenUI judgment engine and language guide imported by both `fleet-core` and `fleet-screen` so server guidance and renderer validation share one copy ([section 2](../../docs/arch-transition-contract.md#2-packages)).

## Directory index

| Path | Responsibility |
|---|---|
| `openui-actions.ts`, `openui-feedback.ts`, `openui-prune.ts` | Shared OpenUI judgment engine |
| `openui-guide.ts` | Shared OpenUI language guide |

## Package boundaries

- Import rule R6: `fleet-openui` imports npm packages only and never another workspace package (`pnpm check:package-boundary`; see [section 3](../../docs/arch-transition-contract.md#3-import-rules)). Only `fleet-core` and `fleet-screen` may import it; `fleet-protocol` and the Desktop main process may not.
- Keep this package limited to the OpenUI judgment engine and its language guide; do not add unrelated shared utilities ([section 2](../../docs/arch-transition-contract.md#2-packages), [section 3](../../docs/arch-transition-contract.md#3-import-rules)).
