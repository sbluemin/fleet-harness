# Claude state and trust

Console selects an isolated Claude config per subscription account, or a separate signed-out config for the Anthropic API. Standalone tools can still load global skills, trust state and project settings. Use the [isolated environment](setup.md#keep-the-real-home-out) before the **host** starts. A new shell after launch will not change a running child’s environment.

- If a terminal stalls at onboarding, open the interactive CLI in the same throwaway Theater with that same isolated config. Its normal trust prompt is about the actual folder, including its instructions, hooks and integrations. A working SDK chat or fake CLI never demonstrated interactive trust.
- On macOS a config path alone is not a Keychain sandbox. Avoid real login, credential copies, token refresh and Keychain probes. With only `HOME` changed, the real `claude` opened a Keychain dialog on the user’s Mac each time it saved a token. Use an isolated machine for real login and token storage tests. If prompted, choose **Cancel** only. Never reset the keychain to its defaults. For sign-in UI use [synthetic auth states](../scripts/claude-auth-fixture.mjs); for process behavior use the [fake](setup.md#no-cost-fake-claude).
- On Windows the Objective PTY can launch `fake-claude.cmd` through `cmd.exe`. The chat SDK spawns directly and needs a native executable speaking its protocol. The `.cmd` shim hit `chat_cli_wrapper_unsupported` there. See `windowsFakeAgentExe` in `runtime/fleet-core/tests/built/fleet-built-smoke.test.ts` for a native test example.

See Claude Code [settings](https://code.claude.com/docs/en/settings) and [authentication](https://code.claude.com/docs/en/authentication) when version differences matter.
