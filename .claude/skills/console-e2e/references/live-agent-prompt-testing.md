# When the real client or provider matters

Use [fake Claude](setup.md#no-cost-fake-claude) to test how the host handles scripted replies and tool calls. To verify what a model writes or which tool it chooses, run the prompt on a real model and inspect the reply or tool call. Check the live response to confirm the provider accepts the selected route. Live turns consume quota. Keep real credentials and the person's home out of fixtures. See [Claude state](claude-state.md).

## Serve bundle freshness

The edited source and the running bundle once differed. Build from the absolute target checkout and check `grep -cF -- '<distinctive new text>' runtime/fleet-console/dist/cli.mjs` against a change-specific string that survives bundling. Exit 0 means present, 1 absent, 2 a read error. Rebuild with `pnpm --filter @dotobokuri/fleet-console... build` and restart [that host](setup.md#isolate-the-console) when stale.

## Compare the picker with the launched CLI

- In Console settings check the account and enabled models. Use [Fleet Browser](fleet-browser.md) for normal web checks. For picker states that require [pre-navigation mocks](agent-browser.md#mock-page-api-responses-before-navigation), never launch from a synthetic row. Scroll the combobox into view, find `[role=option]` under `aria-controls`, choose once and read the rendered label. A second click closes the list.
- For execution, compare the selected Fleet ID with the model and effort received by the CLI double. Codex CLI aliases need not equal the stored ID. A banner or successful picker change does not prove a launch. Use a synthetic [Theater](../../console-handoff/SKILL.md) owned by the test Commodore.
- Switch accounts or providers and verify a new process and fresh CLI conversation. Check that Fleet records remain visible. Inspect only non-sensitive fields; never include auth data, raw prompts, tool arguments or full launch environments in reports.

## Compare prompts across turns

- **Check the fake before the first run.** One fake Commodore returned another project's answer. Give each [owner](seed.md#when-the-right-data-lands-on-the-wrong-screen) a distinct synthetic fact, query each through the test route and compare the replies the Admiral receives with the expected facts. Keep each owner's reply identical across versions.
- **Try each case once before scaling up.** Within the live budget, look for the action you’ll score. In a 28-run comparison, all 14 trials that allowed members ran without one. In a routing test, a bookmark folder request elicited only questions to a silent fake Commodore. An explicit request to delegate an export feature produced approval requests. Check the records for the decision. If it’s missing, try a clearer case or script the reply. Keep pilots separate from scored runs.
- **Score the whole exchange.** Scoring only the first reply missed cross-project details the Admiral relayed later. From the first trial, save and score every user-visible response until all questions have settled and the turns triggered by automatic replies have finished. Match turn events to saved responses. Count an unsaved follow-up as unverified, never a pass.
- **Replay the value unchanged.** The model supplied `own` even when conversation search returned an unusable ID. Pair the live comparison with a [contract test](https://github.com/sbluemin/fleet-harness/pull/3696) that passes the returned `source.id` and `seq` straight to `around`.
- **Avoid overlapping runs.** We launched the same pair of Objectives twice. Before retrying, match the case to its existing Objective and check whether it’s still running. Let any child processes finish and edit a separate copy of the running script. For work confined to one process, the [macOS measurement wrapper](verification.md#compare-fps-on-a-shared-gpu) rejects a second launch. It can’t stop work already handed to a Console or a child process.
- **Check who wrote the files.** A running Console refreshed its catalog during a batch, making a shared directory diff look like a test write. Verify which [isolated home](setup.md#keep-the-real-home-out) the child actually used. Look for simultaneous updates in a synthetic home the Console manages but the test never uses.
