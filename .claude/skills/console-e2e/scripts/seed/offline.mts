// Offline seeds use product storage before the first start.
// Never run it against a Console that is up: its store caches state.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const consoleSrc = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../runtime/fleet-core");
const load = (path: string) => import(pathToFileURL(join(consoleSrc, path)).href);
const { parseArgs } = await import("./lib.mjs");
const args = parseArgs(process.argv.slice(2));
const dir = args.get("dir");
const admiral = args.has("admiral");
if (typeof dir !== "string" || !dir || admiral === args.has("replies")) throw new Error("expected --dir and either --replies or --admiral");
if (existsSync(join(dir, "console.lock"))) throw new Error(`${dir} has a console.lock: offline seeding is only for a data dir whose Console has not started`);
if (existsSync(dir) && readdirSync(dir).length) throw new Error("offline seeding requires an empty Console slot");

const { createCommodoreEntities } = await load("features/commodore/host/entities.ts");
const { createCommodoreStore } = await load("features/commodore/host/store.ts");
const { workspaceHash } = await load("features/workspace/host/theaters/theater-domain.ts");

const entities = createCommodoreEntities(join(dir, "commodore"), workspaceHash);
const store = createCommodoreStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: entities.theaterIds, replaceTheatersInIndex: entities.replaceTheatersInIndex, emit: () => {} });
if (admiral) {
  const { createAdmiralStore } = await load("features/admiral/host/store.ts");
  const ledger = createAdmiralStore({ consoleDataDir: dir });
  const commodoreId = entities.create();
  const commodoreAlias = "Seed 1";
  store.setAlias(commodoreId, commodoreAlias);

  const request = "Prepare the release notes.";
  const turnId = randomUUID();
  const message = ledger.transcriptAppend({ kind: "message", turnId, text: request });
  const delegation = ledger.createDelegation({
    task: { title: "Release notes", description: request, emoji: "📝" },
    commodoreId, commodoreAlias, request, sourceMessageSeq: message.seq, sourceTurnId: turnId,
  });
  // Reconciliation reads the owner's unsettled asks. Match its projection so enabling
  // the experiment doesn't turn a restored question into a new attention report.
  const { ask } = store.askAdd(commodoreId, {
    objective: null, turnMeta: { admiralDelegationId: delegation.id },
    reason: "Choose the audience for the release notes.",
    questions: [{ text: "Who will read the notes?", options: [{ label: "Users" }, { label: "Developers" }] }],
  });
  const entry = ledger.transcriptAppend({
    kind: "delegation", turnId, delegationId: delegation.id, commodoreId, commodoreAlias,
    status: "waiting_input", summary: ask.reason,
  });
  const { id, text, multiSelect, options } = ask.questions[0];
  const questions = [{ id, text, multiSelect, options }];
  ledger.updateDelegation(delegation.id, {
    transcriptSeq: entry.seq, status: "waiting_input", needsAttention: true, attentionReason: ask.reason,
    openAsks: [{ id: ask.id, reason: ask.reason, objectiveId: ask.objectiveId, questions }],
  });
  ledger.transcriptAppend({ kind: "text", turnId, text: [
    "```openui-lang", 'root = Card("Release team", [owner])',
    `owner = EntityCard("commodore:${commodoreId}")`, "```",
  ].join("\n") });
  ledger.transcriptAppend({ kind: "result", turnId, outcome: "ok" });
  console.log(JSON.stringify({
    commodores: [{ commodoreId, theaters: [], objectives: [] }],
    admiral: { taskId: delegation.taskId, delegationId: delegation.id, askId: ask.id },
  }));
} else {
  const { createConsoleDataPaths } = await load("core/host/bootstrap/paths.ts");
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
  const paths = createConsoleDataPaths({ env: { FLEET_CONSOLE_DATA_DIR: dir } });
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
