Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).
- `commodore-clear-state.json`: verified by `runtime/fleet-core/tests/commodore-contract.test.ts`, read by `runtime/fleet-screen/features/commodore/tests/commodore-chat-contract.test.ts`.
- To update values, run the core test against `createCommodoreStore` / `createCommodoreSupervisor` and replace the JSON with the server's actual output.
