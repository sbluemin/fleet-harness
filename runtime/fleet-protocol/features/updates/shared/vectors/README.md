Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).
- `update-progress.json`: verified against `writeConsoleUpdateProgress` + `readConsoleUpdateProgress` by `runtime/fleet-core/tests/update-progress.test.ts` and read by `fleet-screen` update progress tests.
- To update values, run the core test against `readConsoleUpdateProgress` and replace the JSON with the server's actual output.
