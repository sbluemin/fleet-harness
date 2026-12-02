Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).
- `chat-journal-frames.json`: verified by `runtime/fleet-core/tests/execution/agent-chat-events.test.ts`, read by `runtime/fleet-screen/features/execution/tests/agent-chat-events-contract.test.ts`.
- `chat-session-journals.json`: verified by `runtime/fleet-core/tests/execution/agent-chat-session.test.ts`, read by `runtime/fleet-screen/features/execution/tests/agent-chat-session-contract.test.ts`.
- To update values, run the corresponding core test against the host emitters and replace the JSON with the server's actual output.
