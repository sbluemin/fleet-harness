// Offline seeds use product storage before the first start. `replies` restores both chat histories.
// `advanced`: write per-commodore advanced options into a Console data dir that has never started,
// by running the product's own storage code (not a copy of its JSON shapes). Invoke via seed.mjs --profile advanced --offline.
//
// Values are "on" | "off" | "unset". "unset" runs none of the product's setters, so the stored key stays absent (what a
// commodore saved before the option existed looks like). The product's Console-start hooks that store auto memory false and
// base prompt off at creation (commodore/host/index.ts `create`, bootstrap `created`) are the ones deliberately not run.
// Never run it against a Console that is up: its store caches state.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const consoleSrc = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../runtime/fleet-core");
const load = (path: string) => import(pathToFileURL(join(consoleSrc, path)).href);
const args = process.argv.slice(2);
const option = (name: string) => args[args.indexOf(name) + 1];
const dir = option("--dir");
const replies = args.includes("--replies");
const states = replies ? [] : JSON.parse(option("--states") ?? "[]") as { alias: string; autoMemory: string; basePrompt: string }[];
if (!dir || (!replies && !states.length)) throw new Error("expected --dir and either --states or --replies");
if (existsSync(join(dir, "console.lock"))) throw new Error(`${dir} has a console.lock: offline seeding is only for a data dir whose Console has not started`);
if (replies && existsSync(dir) && readdirSync(dir).length) throw new Error("replies requires an empty Console slot");
for (const state of states) for (const key of ["autoMemory", "basePrompt"] as const) {
  if (!["on", "off", "unset"].includes(state[key])) throw new Error(`${key} must be on, off or unset`);
}

const { createConsoleDataPaths } = await load("core/host/bootstrap/paths.ts");
const { createCommodoreEntities } = await load("features/commodore/host/entities.ts");
const { createCommodoreStore } = await load("features/commodore/host/store.ts");
const { createConsoleSettingsStore } = await load("features/settings/host/settings-domain.ts");
const { createAgentOptionsService, createCommodoreSystemPromptService } = await load("features/settings/host/agent-options.ts");
const { workspaceHash } = await load("features/workspace/host/theaters/theater-domain.ts");

const paths = createConsoleDataPaths({ env: { FLEET_CONSOLE_DATA_DIR: dir } });
const entities = createCommodoreEntities(join(dir, "commodore"), workspaceHash);
const store = createCommodoreStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: entities.theaterIds, replaceTheatersInIndex: entities.replaceTheatersInIndex, emit: () => {} });
if (replies) {
  const { createTaskforceStore } = await load("features/commodore/host/taskforce/store.ts");
  const { TASKFORCE_NAME, TASKFORCE_TOPIC } = await import("./fixtures.mjs");
  const members = ["Seed 1", "Seed 2"].map((alias) => {
    const id: string = entities.create();
    store.setAlias(id, alias);
    return id;
  });
  const owner = members[0]!;
  const objectives = [
    { id: randomUUID(), title: "Release checklist", state: "steer" },
    { id: randomUUID(), title: "Archive notes", state: "edit" },
  ];
  // Taskforce resolves titles against the speaker's board, not just the ledger.
  // Use the unplaced Objective path from launch.ts (no registered Theater).
  const { createObjectiveStore } = await load("features/objectives/host/store.ts");
  const { createObjectiveStorage } = await load("features/objectives/host/storage.ts");
  const { createConsoleDurableStateStore } = await load("features/workspace/host/durable-state.ts");
  const { createCommodoreOwnership } = await load("features/commodore/host/ownership.ts");
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash });
  const archive = createObjectiveStorage({ directory: dir, stateStore: createConsoleDurableStateStore({ paths }), owners: ownership.objectives });
  archive.load(); // Without the archive index, boot quarantines the pending documents as index_missing.
  const board = createObjectiveStore({
    storage: archive.board, dirOf: archive.board.directory, commodoreIds: entities.ids,
    objectiveRecords: { get: () => null, list: () => [] }, emit: () => {},
  });
  const cwd = archive.board.directory(owner);
  for (const { id, title } of objectives) {
    board.adopt(id, {}, {
      commodoreId: owner, cwd, theaterId: workspaceHash(cwd), title, createdAt: Date.now(), sessionName: `objective-${id.slice(0, 6)}-cmdr`,
    });
  }
  store.transcriptAppend(owner, { kind: "wake", reasons: ["message"] });
  store.transcriptAppend(owner, { kind: "text", text: "Seed report: updated both goals.", report: { blockId: randomUUID(), objectives } });
  store.transcriptAppend(owner, { kind: "result", outcome: "ok" });

  const tf = createTaskforceStore({ root: join(dir, "taskforce"), emit: () => {} });
  const { state: { id } } = tf.create({ name: TASKFORCE_NAME, topic: TASKFORCE_TOPIC, members });
  const { entry } = tf.append(id, { speaker: { kind: "commodore", commodoreId: owner }, text: "Seed actions: updated both goals." });
  const { entry: batch } = tf.appendActions(id, owner, {
    replyTo: entry.seq, actions: objectives.map(({ id, title, state }) => ({ objectiveId: id, title, kind: state })),
  });
  for (const member of members) tf.advanceReadSeq(id, member, batch.seq);
  console.log(JSON.stringify({
    commodores: members.map((commodoreId) => ({
      commodoreId, theaters: [],
      objectives: commodoreId === owner ? objectives.map(({ id, title }) => ({ objectiveId: id, title })) : [],
    })),
    taskforce: { taskforceId: id, members },
  }));
  process.exit(0);
}

const options = createAgentOptionsService({ store: createConsoleSettingsStore({ paths }), legacyDirs: [] });
const prompts = createCommodoreSystemPromptService(options, (id: string) => entities.dirOf(id) != null);

const out = [];
for (const state of states) {
  const id: string = entities.create();
  store.setAlias(id, state.alias);
  // Auto memory: the store ignores `true` while the field is absent, so "on" is the product's own false -> true transition.
  if (state.autoMemory !== "unset") { store.setAutoMemoryEnabled(id, false); if (state.autoMemory === "on") store.setAutoMemoryEnabled(id, true); }
  if (state.basePrompt !== "unset") prompts.setBasePromptEnabled(id, state.basePrompt === "on");
  // Read back through the product's own readers. `stored` is what is on disk (absent is not "never saved": setting a default deletes the key);
  // `effective` is the product's interpretation. "on"/"off" requests are not raw true/false keys.
  const agent = options.load();
  out.push({
    commodoreId: id, alias: state.alias,
    stored: { autoMemoryEnabled: store.read(id)?.autoMemoryEnabled ?? "absent", systemPromptMode: agent.claudeCodeCommodoreSystemPrompts?.[id]?.mode ?? "absent", migrated: agent.commodoreSettingsMigrated?.[id] === true },
    effective: { autoMemory: store.read(id)?.autoMemoryEnabled !== false, basePrompt: prompts.basePromptEnabled(id) },
  });
}
console.log(JSON.stringify(out));
