Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).
- `chat-journal-frames.json`: verified against host `chat-events.ts` by `runtime/fleet-core/tests/execution/agent-chat-events.test.ts` and read by `runtime/fleet-screen/features/execution/tests/agent-chat-events-contract.test.ts`.
- To update values, run the core test against the host emitters and replace the JSON with the server's actual output.
