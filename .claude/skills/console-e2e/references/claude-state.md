# Claude state and trust

A clean Fleet slot still loaded global Claude skills. Chat inherits `CLAUDE_CONFIG_DIR` (otherwise `HOME/.claude`); that directory also holds `projects/`, settings and `.claude.json` trust state. Use the [isolated environment](setup.md#keep-the-real-home-out) before the **host** starts. A new shell after launch won't change a running child's environment.

- If a terminal stalls at onboarding, open the interactive CLI in the same throwaway Theater with that same isolated config. Its normal trust prompt is about the actual folder, including its instructions, hooks and integrations. A working SDK chat or fake CLI never demonstrated interactive trust.
- On macOS an SDK route that sets `CLAUDE_SECURESTORAGE_CONFIG_DIR` to an empty string can still address the user's Keychain. Avoid real login, credential copies, token refresh and Keychain probes. For sign-in UI use [synthetic auth states](../scripts/claude-auth-fixture.mjs); for process behavior use the [fake](setup.md#no-cost-fake-claude).
- On Windows the Objective PTY can launch `fake-claude.cmd` through `cmd.exe`. The chat SDK spawns directly and needs a native executable speaking its protocol. The `.cmd` shim hit `chat_cli_wrapper_unsupported` there. See `windowsFakeAgentExe` in `runtime/fleet-core/tests/built/fleet-built-smoke.test.ts` for a native test example.

See Claude Code [settings](https://code.claude.com/docs/en/settings) and [authentication](https://code.claude.com/docs/en/authentication) when version differences matter.
