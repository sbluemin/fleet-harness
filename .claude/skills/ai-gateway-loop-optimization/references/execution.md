# Choose the execution surface

### Standalone provider-loop runner

For router or provider behavior, build `pnpm --filter @fleet-console/ai-gateway build` in the test worktree. `scripts/provider-loop-e2e.mjs` imports the package's **ESM dist**, not the source. Yesterday's marker survives today's failed rebuild. Before a live trial and after each edit check something the latest edit adds:

```sh
OUT=$(grep -cF -- '<new literal>' runtime/fleet-core/features/ai-gateway/runtime/dist/index.js); rc=$?
printf '%s\nrc=%s\n' "$OUT" "$rc"
```

Look for a positive count and exit 0; rebuild and retry on a miss. For a pure removal record the rebuild result. The Console host uses a different artifact: rebuild and restart that host when testing its wiring.

```sh
pnpm --filter @fleet-console/ai-gateway e2e:provider-loop -- --help
```

Help loads neither credentials nor a model. For live runs replace `--help` with `--model <exact-discovery-id> --effort <supported-level> --operations 3 --trials 5 --confirm-live-provider`. Codex also takes `--auth-path <console-slot>/auth.json` (required). The confirmation flag spends real quota; keep it out of routine tests. `--timeout-ms` covers a whole trial. Raw wire logs can contain prompts and tool results; prefer counters. Keep any requested raw capture isolated in scratch, without credentials.

### When synthetic results hide the bug

- The runner returns fixed `ok` results. Use a built-adapter probe for unusual shapes. For real signatures, tools or resume, use the headless path in `console-e2e`'s live-agent reference. Keep the slot, config and model-visible directory fixed and alternate builds. Use a real Objective for host turns or process lifetime.
- For tool formatting, [caller-tool-fixture.mjs](../scripts/caller-tool-fixture.mjs) serves scripted `tool_use` steps locally (`--steps <steps.json> --port-file <path>`). Use synthetic files and an isolated CLI config pointing `env.ANTHROPIC_BASE_URL` to the fixture. Name Grep and Glob in `--allowedTools` if hidden. Inspect actual transcript `tool_result` values, then remove the temporary override so the next trial reaches the gateway.
