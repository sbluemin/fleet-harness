# Copied Slot & API Contract Types (Temporary)

These files are verbatim, unmodified copies from integration branch `feat/arch-transition` because `feat/arch-transition` is not yet buildable after the package rename.

- **Source commit:** `fac7e0ef0f0a581cc9b515dad6ef4cfaa0207204` (Contract v0.25; `slots/index.ts` last changed at `72d3512e6a7676b9926aec1d979d2aa54519d818`, Contract v0.24)
- **Copied files:**
  - `index.ts` ← `feat/arch-transition:runtime/fleet-screen/slots/index.ts`
  - `api-contract.ts` ← `feat/arch-transition:runtime/fleet-protocol/api/contract.ts`
- **Rules:**
  - Do NOT edit `index.ts` or `api-contract.ts`. When `feat/arch-transition` changes them, re-copy verbatim and update this commit hash.
  - All desktop screen modules import slot types exclusively through `screen/slots/contract.ts`.
  - When a buildable base commit arrives on `arch/desktop`, delete `screen/.slots-contract/`, remove the `@fleet-console/protocol/api/contract` alias from `tsconfig.screen.json` and `vite.screen.config.ts`, and point `screen/slots/contract.ts` at `@fleet-console/screen`.
