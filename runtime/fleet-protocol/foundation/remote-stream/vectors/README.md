Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).

- `remote-stream.json`: canonical binary WebSocket wire packets (positive + negative finite-size/malformed cases), target mode negotiation cases, and common receiver/publisher fallback and resubscribe transition vectors.
- Verified by `runtime/fleet-protocol/tests/remote-stream.test.ts` (`pnpm --filter @fleet-console/protocol test`) and consumable by `fleet-core`, `fleet-desktop`, and `fleet-screen` tests.
