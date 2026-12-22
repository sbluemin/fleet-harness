// Ledger profile: one commodore's commenced objectives with several synthetic turns on every commander.
// New objectives have no members. The commodore transcript is not extended.
// The running Console records fake turns in its own journals. Never write into a running host’s journal.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { addSeedObjectives } from "./commodore.mjs";
import { until } from "./lib.mjs";

const OBJECTIVES = [
  { title: "Ledger Alpha" },
  { title: "Ledger Beta" },
];
const TURNS = 2;

function turnsFor(label) {
  return Array.from({ length: TURNS }, (_, index) => {
    const n = index + 1;
    return { user: `${label} note ${n}`, assistant: `${label} synthetic reply ${n}` };
  });
}

function logRows(fakeDir) {
  try {
    return readFileSync(path.join(fakeDir, "log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function commanderLaunch(fakeDir, objectiveId) {
  return logRows(fakeDir).reverse().find((row) => row.event === "launch" && row.callerSessionId === objectiveId && row.mcpServers?.some((server) => server.name === "fleet-commander")) ?? null;
}

async function seedTurns(api, fakeDir, id, label) {
  for (const { user, assistant } of turnsFor(label)) {
    const child = await until(() => logRows(fakeDir).reverse().find((row) => row.event === "launch" && row.callerSessionId === id), 30_000, `fake launch ${label}`);
    if (!/^[0-9a-f-]{36}$/i.test(child.sessionId)) throw new Error(`missing fake session ID for ${label}`);
    const file = `reply-${child.sessionId}.md`;
    const offset = logRows(fakeDir).length;
    writeFileSync(path.join(fakeDir, file), assistant, { flag: "wx" });
    await api("POST", `/api/v1/agent/sessions/${id}/message`, { text: user });
    await until(() => {
      const rows = logRows(fakeDir).slice(offset).filter((row) => row.pid === child.pid);
      const reply = rows.findIndex((row) => row.event === "scripted-reply" && row.file === file);
      return reply >= 0 && rows.slice(reply + 1).some((row) => row.event === "turn-end" && !row.error && !row.interrupted);
    }, 30_000, `fake turn ${user}`);
  }
}

export async function seedLedger({ api, make, commodoreId, theater, fakeDir, turn }) {
  const objectives = [];

  for (const spec of OBJECTIVES) {
    const [found] = await addSeedObjectives(turn, make, commodoreId, theater.theaterId, [spec.title]);
    await make.mission(found.id, { text: `${spec.title} fixture mission` });
    await make.commence(found.id);
    await until(async () => {
      const row = (await make.objectives(commodoreId)).find((item) => item.id === found.id);
      return row?.commenced === true && (row.commander?.started === true || row.hasSession === true) ? row : null;
    }, 60_000, `in-progress commander ${spec.title}`);
    objectives.push({ objectiveId: found.id, title: spec.title, sessionId: found.id, members: [], turns: TURNS });
  }

  for (const entry of objectives) {
    await until(() => commanderLaunch(fakeDir, entry.objectiveId), 90_000, `commander launch ${entry.title}`);
    await seedTurns(api, fakeDir, entry.sessionId, `Commander ${entry.title}`);
  }
  return objectives;
}
