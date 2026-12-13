# When the real client or provider matters

Use [fake Claude](setup.md#no-cost-fake-claude) for host behavior. For a provider-only question, the [standalone provider-loop runner](../../ai-gateway-loop-optimization/references/execution.md#standalone-provider-loop-runner) removes the UI and PTY. Use a live route for actual prompt, routing or continuation behavior; it consumes quota. Keep real credentials and the person's home out of fixtures. See [Claude state](claude-state.md).

## Serve bundle freshness

The edited source and the running bundle once differed. Build from the absolute target checkout and check `grep -cF -- '<distinctive new text>' runtime/fleet-console/dist/cli.mjs` against a change-specific string that survives bundling. Exit 0 means present, 1 absent, 2 a read error. Rebuild with `pnpm --filter @dotobokuri/fleet-console... build` and restart [that host](setup.md#isolate-the-console) when stale. For standalone runs check the built Gateway package instead.

## Why the picker and wire disagree

- A fresh slot starts signed out with no exposed Gateway models. In Settings → AI Gateway, add one in the provider row before launching. For [pre-navigation mocks](agent-browser.md#mock-page-api-responses-before-navigation) use the fallback, not a live provider call. Scroll the combobox into view; the accessibility snapshot sometimes omitted its options. Find `[role=option]` under `aria-controls`, choose once, and read the label after render. A second click closes it. The slot's `ai-gateway.json` stores v1 `models[].id` without `claude-gateway--` or trailing `[1m]`; no extra `enabled` flag. `hostOnly` affects delegation.
- Launch with `--set CLAUDE_BIN=<absolute-cli>` in place of the fake. `--set 'FLEET_AI_GATEWAY_MODEL=<roster-id>'` forces the whole server even if the header still shows Claude. To test the picker or alias handling leave it unset. Confirm the **resolved** model and upstream dispatch, not the banner. A fresh [Theater](../../console-handoff/SKILL.md) belongs to one Commodore; the folder picker is a page dialog, not Finder.
- `--set FLEET_GATEWAY_WIRE_LOG=<private-path>` on `serve` is a fallback. A stored off toggle suppresses it; on writes `console/ai-gateway/wire-log.jsonl` under the run. No file until the first call. Record the offset and inode: 16 MB rotation leaves one `.1`. The sibling `wire-tool-inputs.jsonl` holds assembled Anthropic tool input (32 MB rotation). Raw captures include prompts and tool arguments; extract only the fields needed.
- Match `anthropic.request` (`model`, `resolvedModel`), `canonical.request`, `<provider>.wire.request` and `canonical.event` by request. A one-token probe can have no tools. Inspect the real prompt's catalog, `reasoning.effort` and streamed arguments. Picker effort choices don't pin the wire. Truncated argument JSON once appeared in roughly one in five runs; distinguish upstream bytes from adapter translation rather than declaring success from one clean sample.

## Headless Claude Code against the isolated Console

`fleet.mjs -p` returned `Unknown fleet command: -p`: run the CLI itself. From the synthetic Theater, use the current [test port](setup.md#read-the-lock-without-the-token) and rewrite the settings file after each restart:

```bash
printf '{"env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:%s/api/v1/ai-gateway"}}' "$PORT" > "$R/gateway-settings.json"
node "$S/isolated-env.mjs" --run-dir "$R" --bin "$(command -v claude)" --set ANTHROPIC_API_KEY=sk-ant-fleet-local \
  -- claude -p "$PROMPT" --settings "$R/gateway-settings.json" --model "$MODEL" --effort "$EFFORT" --output-format stream-json --verbose
```

The placeholder is local, not provider authentication; SDK chat strips it. With **no server pin**, `claude-gateway--nope--nope` should return `API Error: 400 Unknown AI gateway model`. With a pin the same probe can spend quota because the override applies **before** alias validation. `Invalid API key` suggests the client missed the Gateway. `-p` skips interactive trust; even `--no-session-persistence` created a project directory.

`--resume --model <other>` dropped earlier thinking blocks. To reproduce cross-provider reasoning metadata, keep the client model fixed and change the Gateway pin underneath it. Match the production base prompt and verify both requests in the trace.
