Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).
- `objective-clusters.json`: verified by `runtime/fleet-core/features/objectives/tests/objectives-contract.test.ts`, read by `runtime/fleet-screen/features/objectives/tests/objective-clusters-contract.test.ts`.
- To update values, run the core test against `createObjectiveStore` / `createLaunchService` and replace the JSON with the server's actual output.
