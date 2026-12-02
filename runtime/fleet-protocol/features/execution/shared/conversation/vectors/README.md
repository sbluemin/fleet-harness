Test vectors only — never imported by product code (JSON is excluded from package `exports` and read by path in tests).
- `chat-journal-frames.json`: verified by `agent-chat-events.test.ts` (core), read by `agent-chat-events-contract.test.ts` (screen).
- `chat-session-journals.json`: verified by `agent-chat-session.test.ts` (core), read by `agent-chat-session-contract.test.ts` (screen).
- `chat-mode-frames.json`: verified by `agent-chat-mode.test.ts` (core), read by `agent-chat-mode-contract.test.ts` (screen).
- To update values, run the corresponding core test against the host emitters and replace the JSON with the server's actual output.
