# Seed an owned Console

One procedure for the data a verification needs before the first navigation: commodores, theaters and, optionally, objectives. It shares **how the assets are made**, not the running environment: every objective runs its own Console through [setup.md](setup.md) and seeds its own slot. Never seed a Console you do not own.

```bash
node .claude/skills/console-e2e/scripts/seed/seed.mjs --dir "$E2E_DIR/console" --profile <name> [--commodores N] [--theaters M] [--objectives K] [--root <theater folders>] [--fake-claude-dir "$FAKE_CLAUDE_DIR"]
node .claude/skills/console-e2e/scripts/seed/seed.mjs --dir "$E2E_DIR/console" --profile ledger --fake-claude-dir "$FAKE_CLAUDE_DIR" --claude-config-dir "$E2E_DIR/claude"
```

The `ledger` profile's synthetic turns prepare a ledger or replay check; creating them does not prove that replay works or that an agent survived.
For long-group measurements, stop the owned Console after seeding `ledger`, run [`group-scale.mjs`](../scripts/seed/group-scale.mjs) through its isolated wrapper, then restart the same slot. Immediately before each measurement (including after reload), pass the intended group’s `expect` from `group-scale.json` to [`window.__fleetGroupReady.judge`](../scripts/group-ready-gate.js); proceed only on `ok: true`.

`--dir` is the owned `FLEET_CONSOLE_DATA_DIR` of a running Console (its `console.lock` names the port). For `--profile advanced --offline`, seed a new slot before its first boot through the [isolated-environment wrapper](setup.md#keep-the-real-home-out) with `--bin pnpm` (the helper starts pnpm/tsx), then boot it. stdout is one JSON object with the ids of what was created, also saved as `<dir>/seed-ids.json`; progress goes to stderr. A slot is seeded once: a run that finds `seed-ids.json` stops before creating anything, so take a fresh slot.

| Profile | Contents |
|---|---|
| `empty` | nothing (first-run states) |
| `basic` | 1 commodore, 1 theater |
| `multi` | 3 commodores, 2 theaters each |
| `objectives` | 1 commodore, 1 theater, 2 objectives, each with a roster entry and 2 missions (board data only: no member session is launched or resumed) |
| `activity` | `objectives` board data, with each commodore's first objective commenced (in-progress commander), a synthetic last reply, and that commodore in a local sidebar section |
| `details` | `activity` (1 objective by default), with brief, criteria, mission records, sealed results and shared files on its commenced objective; excludes actor-rewritten mission-resume records. |
| `advanced` | 3 commodores, no theater: auto memory and base system prompt requested on/off/unset (no saved override; product defaults apply). Running Console: on/off only (`--commodores 2`). `commodores[].advanced` separates requested, stored and effective values at seed time. |
| `inbox` | 1 commodore, 1 theater, three objectives handed to the person (one criteria proposal, one review, one open follow-up) and one open commodore question. No sidebar section and no transcript turns. |
| `taskforce` | Fixed counts: 2 commodores, 1 taskforce, no theaters or objectives. Does not change experiment settings. Needs the owned fake agent. |
| `ledger` | Fixed: 1 commodore, 1 theater, commenced objectives whose commanders and members each have several synthetic turns. No count overrides. Needs the owned fake agent and `--claude-config-dir` (the isolated-env `claude` directory, not the console data dir). |

Counts override with the flags, except profiles whose row says the counts are fixed (`taskforce`, `ledger`). Put Theater folders outside every repository as [setup.md](setup.md) requires. Pass an absolute `--root` there if the default (`<os tmpdir>/seed-theaters/<slot hash>`) is inside a checkout, as it is under the isolated wrapper. Remove the folders with the run.

- `objectives`, `inbox`, `activity`, `details`, and `ledger` need a Console already booted with the [owned fake agent](setup.md#no-cost-fake-claude). Pass that same `FAKE_CLAUDE_DIR` as `--fake-claude-dir`; the flag does not set or check the host's `CLAUDE_BIN`. Only the Commodore creates the objective, through `objective_run` (`add`). The seed does not pass a Commander model: that model is chosen at plan or commence. `inbox` also drives the fake Commander's tools and hands each waiting item to the person; `--objectives` does not apply to it.
- `activity` and `details` use the same owned fake-agent setup (no provider). Keep the Console running: stopping ends the live fake sessions; restored display/history after restart does not prove a live fake session. Read `commodores[].activity` in the seed output for `inProgressObjectiveId`, `lastResponse`, `sectionId`, and `sectionName`. `lastResponse` is the **Commodore's** seeded sidebar reply, not the objective Commander's conversation. Use `ledger` instead when the check only needs fixed synthetic Commander or member history.
  - For **one reply with text you choose** from the running fake Commander, take `id = commodores[].activity.inProgressObjectiveId` from that seed output. This objective ID is also its Commander's session ID; do not use the Commodore ID. Write the reply text to `reply-<id>.md` in that slot's `FAKE_CLAUDE_DIR` (not the shared `reply.md`).
  - Use [`openConsole(dir).api`](../scripts/seed/lib.mjs) with that same owned Console data directory: `` await openConsole(dir).api("POST", `/api/v1/agent/sessions/${id}/message`, { text }) ``, where `text` is the person's synthetic message, not the scripted reply. Send it once. Open that objective's Commander conversation and match the new assistant message body to the file text. The POST's success, file consumption, and sidebar preview do not prove the body rendered.
- For `taskforce`, start the Console with the same owned fake-agent setup as `objectives`/`inbox`; `--fake-claude-dir` neither sets nor checks the running Console's `CLAUDE_BIN`. Use only this run's seed-output IDs: `commodores[].commodoreId` and `taskforce.taskforceId`.
- Marking first-run layers as seen is a separate step: [`seed-onboarding.mts`](../scripts/seed-onboarding.mts).
- Composition lives in [`scripts/seed/lib.mjs`](../scripts/seed/lib.mjs) (API calls, ownership order) and [`fixtures.mjs`](../scripts/seed/fixtures.mjs) (profiles). Use a shared profile as the baseline; keep scenario-specific additions in the objective’s fixture, reusing the helpers.
- **Members.** The `objectives` roster is one default `worker` with no model chosen. An exact roster is not a profile option: on a fresh slot, have the Commodore `add` a new objective as [`ledger.mjs`](../scripts/seed/ledger.mjs) does, then `make.member(found.id, { role, launch: { mode: "model", model } })` for each intended member, with `model` an ID the target build offers (`make.model()`). This is the call pattern, not the `ledger` profile. For a board-only check, stop after the members: no Plan or Commence. Read back with `make.objectives`: `members[].launch` is the saved selection, while `members[].model` and `effort` are the running session's values, absent until it starts.

## Avatar for one synthetic Commodore

From the target checkout root, run this once against a fresh, running [owned Console](setup.md#isolate-the-console) before first navigation, instead of running a seed profile. Set `E2E_DIR` to that run's directory. No agent turn or provider credentials are needed.

```bash
node --input-type=module - "${E2E_DIR:?set E2E_DIR to the owned run directory}/console" <<'EOF'
import assert from "node:assert/strict";
import { assemble, openConsole } from "./.claude/skills/console-e2e/scripts/seed/lib.mjs";

const { api } = openConsole(process.argv[2]);
const commodoreId = await assemble(api).commodore("Avatar fixture");
assert.ok(typeof commodoreId === "string" && commodoreId, "Expected a commodoreId");
const key = `theater:commodore:${commodoreId}`;
const look = { base: 2, tone: "teal" };
await api("PUT", "/api/v1/avatars", { mode: "set", key, ...look });
const { avatars } = await api("GET", "/api/v1/avatars");
const avatar = avatars[key];
assert.deepEqual({ base: avatar?.base, tone: avatar?.tone }, look);
console.log(JSON.stringify({ commodoreId, key, avatar }));
EOF
```

`assemble(api).commodore(alias)` returns the create response's `commodoreId` string, not the response object. Use that ID, not the alias or a Theater ID. `mode: "set"` changes only the selected avatar; verify the saved `base` and `tone` at `avatars[key]` in the separate `GET`, not just a successful write.

## Multiple synthetic Commodores

Use a fresh isolated slot and empty throwaway folders outside every repository (`--root`). Use one seed invocation per slot; do not send other turns to those Commodores while it runs. For objective data, use `--profile objectives --commodores N` with at least one Theater per Commodore. The seed creates each folder grant and registers it on the intended owner's Theater list before preparing that owner. It never grants Claude folder trust.

- For a custom fixture, reuse [`assemble`](../scripts/seed/lib.mjs) for registration and [`prepareSeedCommodore` and `addSeedObjectives`](../scripts/seed/commodore.mjs) for the turns. Finish making description changes before calling the preparation helper. It sends an unscripted turn and waits for that message's successful zero-cost result and an idle resident session; the fake launch is matched to the owner's entity directory. An idle row on its own is not readiness.
- Pass the custom title list as one batch to `addSeedObjectives`. It checks every title against the `objective_run(add)` title rules before sending any objective creation call for that batch. This does not undo earlier fixture setup or change slot reuse and cleanup rules.
- Before each `add`, check the owner's `theaterIds` from `POST /api/v1/commodore/state`. Use the fake SDK session ID from `sdk-mcp/tools-<pid>.json`, not the Commodore ID or a possibly absent launch argument, for `sdk-calls-<sessionId>` and `reply-<sessionId>.md`. Do not use the shared `sdk-calls` or `reply.md` in a multi-Commodore seed. A timed-out, refused, or incomplete turn aborts the seed; do not rerun in the partial slot, even if no `seed-ids.json` was written.
- For first-run evidence, query `/api/v1/objectives/state` separately for each owner after the seed. Compare both the count and exact ID set against the intended count and the IDs returned by successful SDK calls (the seed verifies each before recording it). Compare the owner's Theater IDs against the grant/add results as well. A consumed control file or a title match alone is not proof of ownership or completion.

## Memory scale

On a running owned Console booted with the owned fake agent (setting the description wakes the commodore; no provider):

```bash
node .claude/skills/console-e2e/scripts/seed/memory-scale.mjs --dir "$E2E_DIR/console"
```

Writes fleet-memory only under that slot. `POST /api/v1/commodore/memory` is read-only, so there is no API write and the helper does not touch `MEMORY.md`. stdout is one JSON object, also `<dir>/memory-scale.json`, with the counts and branch distribution read back from the API. An existing `memory-scale.json` stops the run.

## Canary default-screen check

`node scripts/check-canary-screen.mjs` builds nothing: with the Console built, it serves it in a temp slot with the fake agent, seeds `basic`, loads the default screen in headless Chrome (`CHROME_BIN` or a standard path) and exits 1 on a thrown error, `console.error`, a 5xx answer or an empty screen. `--probe` prints the DOM summary instead. CI runs it as `.github/workflows/canary-screen.yml` after every canary merge and on relevant pull requests.
