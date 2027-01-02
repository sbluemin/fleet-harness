# Seed the scene you need

Use `S` and `R` from the [fake-backed server](setup.md#isolate-the-console). The `objectives`, `activity`, `details`, `inbox`, `taskforce` and `ledger` profiles need the [default fake login](setup.md#fake-account-for-live-turns). Seed a fresh slot once before navigating. Put `THEATERS` in a throwaway folder outside any repository. A changing `cwd` can make the child load unrelated project instructions.

```bash
node "$S/seed/seed.mjs" --dir "$R/console" --profile activity --root "$THEATERS" --fake-claude-dir "$R/fake-claude"
```

| If the screen needs… | [Profile](../scripts/seed/fixtures.mjs) |
|---|---|
| First run, one Theater, several owners | `empty`, `basic`, `multi` (3 × 2) |
| Boards vs real activity | `objectives` creates two boards. `activity` commences the first. [`details`](../scripts/seed/details.mjs) starts one Voyage with shared files, a log and image sealed on the first criterion and a second criterion still open. |
| Decisions (결정) | Run [`inbox`](../scripts/seed/inbox.mjs), open `/console/objectives` and select **Decisions** in the sidebar. Look for the question **Include internal refactors in the note?** and **Inbox review** with **Complete after review** (검토 후 완료). |
| A taskforce | `taskforce` makes two Commodores without Theaters. |
| Admiral task, delegation and pending question | [`admiral --offline`](#restore-an-admiral-question) links a Commodore, an OpenUI card and one unanswered ask. It creates **no Objective records**. For a running Objective to rename, use `activity`. |
| Related goals on Commodore and taskforce replies | `replies --offline` restores both JSONL histories and two pending goals on the speaker's board. No count overrides or live turns. For one in-progress card see the [offline variant](#show-a-commenced-objective-offline). |
| Restored group conversations | `ledger` sends synthetic turns to the fake children and Console records them in Fleet journals. Replay isn't a live model session. |

New Swarms skip planning. For the review to appear in **Decisions**, the Commander submits `swarm_report` and the Commodore calls `objective_review` with `hand_to_person` targeting `review`. The question comes from a separate `ask` on **Inbox question**.

`--commodores`, `--theaters`, `--objectives` vary counts where supported; ledger and taskforce have fixed shapes. For a different roster or custom goals see [custom taskforces](#custom-taskforces) or [offline boards](#customize-an-offline-seed). The fake directory argument points at controls; it doesn't select the running host's executable. For tours use [seed-onboarding](../scripts/seed-onboarding.mts) on the running slot.

Reusing a single-use folder grant broke a custom seed. Use `assemble(api).theater(commodoreId, folder)` from [lib.mjs](../scripts/seed/lib.mjs) for each addition, including retries. It requests a fresh `folderGrantId` each time.

A script reran after reading the wrong ID fields. For the live `objectives` profile, read `commodores[].commodoreId` and that entry's `objectives[].objectiveId` from `seed-ids.json`.

## Call the Console API

Pass `METHOD /path [JSON]` to the running slot. Quote the body as one argument. Success writes the response body to stdout. An HTTP failure writes the status and full body to stderr and exits nonzero.

```bash
node "$S/console.mjs" api --run-dir "$R" POST /api/v1/commodore/list '{}'
```

## Custom taskforces

Creating a taskforce wakes its members. On the running [signed-in fake](setup.md#fake-account-for-live-turns), use `const { api } = openConsole(consoleDir)` and `const make = assemble(api)` from [lib.mjs](../scripts/seed/lib.mjs). As in [seed.mjs](../scripts/seed/seed.mjs), pass an array of Commodore ID strings from `await make.commodore(alias)` as `members`. Objective roster objects won't work. `await make.taskforce({ name, topic, members })` returns `{ taskforceId, members }`. Match that ID to `taskforces[].id` from [the API command](#call-the-console-api) with `POST /api/v1/taskforce/list '{}'` and compare the stored members. The helper echoes the input array.

## Restore an Admiral question

Stop at the new, empty `R` in [setup](setup.md#isolate-the-console), before `serve`. Both offline profiles have fixed counts.

```bash
node "$S/isolated-env.mjs" --run-dir "$R" --fresh --bin pnpm -- node "$S/seed/seed.mjs" --dir "$R/console" --profile admiral --offline
```

Run `node "$S/console.mjs" serve --run-dir "$R"`. Once ready, you can [skip onboarding](setup.md#first-start-with-existing-data).

At `/console/objectives`, click the Admiral avatar floating over the page (or press ⌘K and choose Admiral). In its chat look for **Release notes** in Activity, **Seed 1** in the delegation and **Who will read the notes?** above the composer. The **Release team** card opens the same Commodore. After restart, match the `admiral` IDs from `seed-ids.json` against [the API response](#call-the-console-api) for `POST /api/v1/admiral/state '{}'` — `tasks[].id` (attention), `delegations[].id` (waiting_input) and `openAsks[].id` on that delegation.

The monitor in `runtime/fleet-core/features/admiral/host/delegations.ts` rereads the owner when Admiral starts. A missing owner can yield `commodore_unavailable`. Removing the owner’s ask while keeping `admiral/tasks.json` dropped the question and reverted this delegation to `working`. [offline.mts](../scripts/seed/offline.mts) uses `askAdd` with the matching `admiralDelegationId`. This verifies restoration. Answer delivery and report generation need a [live turn check](setup.md#fake-account-for-live-turns) with new turn and result evidence.

## Compare reply actions

Before first `serve`, use a new empty run from [setup](setup.md#isolate-the-console):

```bash
node "$S/isolated-env.mjs" --run-dir "$R" --fresh --bin pnpm -- node "$S/seed/seed.mjs" --dir "$R/console" --profile replies --offline
```

Run `node "$S/console.mjs" serve --run-dir "$R"`. At `/console/objectives` select **Seed 1** (`report.objectives`) and **Seed taskforce** (`actions` linked by `replyTo`) in turn. Check the reply above its text for **Release checklist** (steer) and **Archive notes** (edit). The taskforce resolves titles against the speaker's board: transcript IDs alone showed missing goals. This checks restored labels, not live collection or entrance motion.

### Show a commenced Objective offline

For a screen-only check, run only the [offline seed command](#compare-reply-actions) above. Before first `serve`, take the first Commodore and first Objective IDs from `$R/console/seed-ids.json`. In `$R/console/commodore/<owner>/objectives/<id>/objective.json`, remove `pending`, set `commenced` to `true` and keep the generated `session.sessionName` while setting `session.harness` to `"claude-code"` and `session.startedAt` to a current ISO timestamp. Changing `commenced` alone left both goals under “Not started”.

Start [the same run](setup.md#isolate-the-console) and open **Release checklist** under in-progress in Seed 1’s right panel. **Archive notes** should still be fresh. This simulates the panel state only. Use `activity` to launch the fake.

## Customize an offline seed

Handwriting an Objective produced `objective_unreadable`. For custom pending goals before first launch, follow the `replies` branch of [offline.mts](../scripts/seed/offline.mts) in an empty, stopped slot. Keep `archive.load()` before `board.adopt` so startup finds the archive index. For an unplaced goal use the owner's `archive.board.directory(owner)` as `cwd`, derive `theaterId` with `workspaceHash(cwd)` and give each goal a fresh ID and session name. Save the generated IDs and expected titles.

For a deadline, pass `{ dueDate: "2030-02-03" }` as the second argument to `board.adopt`. The store defaults `requestSource` to `{ kind: "direct" }`. A hand-written `{ kind: "taskforce" }` without `taskforceId` gave a 404 on detail lookup. To catch mistakes before startup, use `objectiveRequestSourceSchema.parse(source)` and `patchObjectiveSchema.shape.dueDate.parse(date)` from `runtime/fleet-core/features/objectives/host/schemas/types.ts`.

For an Admiral delegation linked to a board, `objectiveId` alone left the link list empty. Pass `objectives` to `ledger.createDelegation` as an array of summaries from the owner’s board (`AdmiralCommodoreObjectiveSummary` in `runtime/fleet-protocol/features/admiral/shared/contracts.ts`). After startup, match `delegations[].objectives[].objectiveId` in Admiral state to the board ID.

To check all seeded Objectives before `serve`, run [check-objectives](../scripts/seed/check-objectives.mts) on the stopped slot. It opens a temporary copy through both product readers and reports rejected files. A `/public/artifacts/` URL once passed startup silently. The board reader moved `objective.json` aside and a completed goal appeared in progress.

```bash
node "$S/isolated-env.mjs" --run-dir "$R" --bin pnpm --set TSX_TSCONFIG_PATH="$S/seed/offline.tsconfig.json" \
  -- pnpm --dir "$W/runtime/fleet-core" exec node --import tsx "$S/seed/check-objectives.mts"
```

Start [the same run](setup.md#isolate-the-console). With [openConsole](../scripts/seed/lib.mjs), compare the `id` values in `await assemble(api).objectives(owner)` with the IDs saved for **that owner**. For a detail view also POST `{ objectiveId }` to `/api/v1/objectives/objective/get` and check `objective.id`, `objective.commodoreId` and `objective.title`. A title in the transcript alone can mask a missing board.

Follow [seed.mjs](../scripts/seed/seed.mjs). Its child runs `node --import tsx` from `runtime/fleet-core` with `TSX_TSCONFIG_PATH` set to the absolute `$S/seed/offline.tsconfig.json`. For a completed mission, each `missions[].records[]` entry (`StoredRecord` in `runtime/fleet-protocol/features/objectives/shared/types.ts`) has `id`, `at` (milliseconds) and `lines` (one to three strings).

## Warm up a live fake turn

After restart, the first scripted entry timed out in a reported case: SDK initialization can lag server readiness. Before timing entry or staging a reply, call [prepareSeedCommodore](../scripts/seed/commodore.mjs) again with the reopened slot's `api`, `consoleDir`, `fakeDir` and target `commodoreId`. Its unscripted warm-up waits for the message's result and an idle session, then checks the current SDK launch. Use the returned turn, not a pre-restart session ID. Skip warm-up when measuring cold start itself.

## When the right data lands on the wrong screen

- A folder doesn't identify its Commodore. [assemble](../scripts/seed/lib.mjs) returns the new ID from `commodore(alias)`; use it for `theater:commodore:<id>` in `PUT /api/v1/avatars` with `mode: "set"`, `base` and `tone`, then check that key on GET. For multiple owners, [prepareSeedCommodore and addSeedObjectives](../scripts/seed/commodore.mjs) scope fake calls by SDK session. Compare the actual Theater IDs and `POST /api/v1/objectives/state` ID set **per owner** with `seed-ids.json`.
- An 18-Theater seed got `400 invalid_avatar_write` when it omitted `tone` for a promoted Commodore. Send `tone: null` explicitly in that `set` write.
- For a specific Commander reply, write `reply-<id>.md` under the fake directory using `commodores[].activity.inProgressObjectiveId`, not the Commodore ID. Send `{text}` to `POST /api/v1/agent/sessions/<id>/message`. Inspect the conversation body, not just the sidebar preview.
- A new objective starts with an empty roster. Put members in the stopped fixture's `objective.json`, or have the fake Commodore call its board tool's `member_add`. For a legacy restoration check, seed with a v1.365.0 build, stop it, and open the same data directory with the target build.
- A restored roster entry alone didn't make a member conversation. A v1.365.0 board pairs `members[].id` with `sessions[].id` in the generated `commodore/<uuid>/objectives/<id>/objective.json`, not `state.json`. A custom stopped fixture needs the matching child `cwd`, `session.harness`, `session.sessionName` and timestamps. Expand the owner and group after restart. A restored idle name is not a running child.
- A roster without commencement and an open mission never stalled. The all-resting check counts 30 minutes from `boardUpdatedAt` (fallback `createdAt`) with no pending decision or criteria hold. The separate Commander-rest check needs a running/background member and 15 minutes of **observed** rest in one process, sampled every five minutes. Backdating the board or using a 120-second `SLOW` turn won't exercise it.

## Scale and replay

Stop after `ledger`, run [group-scale](../scripts/seed/group-scale.mjs) through the wrapper with `--dir "$R/console"`, then restart. Compare Alpha (500 turns) and Beta (30) using each `expect` in `group-scale.json` and [group-ready-gate.js](../scripts/group-ready-gate.js). A correct sidebar label can coexist with old rows: wait for that group's visible markers, not just mounted wrappers. Reload invalidates earlier observations.

`node "$S/seed/memory-scale.mjs" --dir "$R/console"` creates slot-local memory data. The memory POST reads rather than writes; changing the description can wake the fake. For the default-screen smoke check, `node scripts/check-canary-screen.mjs` uses an already-built Console and synthetic slot, not the canary listener.
