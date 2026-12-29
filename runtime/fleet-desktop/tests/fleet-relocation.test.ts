import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FLEET_RELOCATION_JOURNAL, FLEET_RELOCATION_SOURCE } from "../src/fleet-relocation.js";

const FLEET = ".fleet/fleets/11111111-1111-4111-8111-111111111111";
/** A fleet has one of each, on the computer that manages the machine. */
const STAYS = ["admiral/state.json", "admiral-send-receipts.json", "the-world/state.json", "remote/identity.json", "fleet-chrome/prod/ipc.json"];
const digest = (value: string): string => createHash("sha256").update(value).digest("hex");
const key = (value: string): string => value.replace(/[^a-zA-Z0-9]/gu, "-");

/** Moving a Console must keep what its records name, and undoing it must give back the same bytes. */
describe.skipIf(process.platform === "win32")("fleet relocation", () => {
  let home: string;
  let script: string;
  const lastActiveAt = Date.now();
  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-move-")));
    script = path.join(home, "relocation.cjs");
    fs.writeFileSync(script, FLEET_RELOCATION_SOURCE);
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  const run = (direction: "forward" | "back", before = ""): { readonly status: number | null; readonly stderr: string } => {
    if (before) fs.writeFileSync(path.join(home, "before.cjs"), before);
    return spawnSync(process.execPath, ["--no-warnings", ...(before ? ["--require", path.join(home, "before.cjs")] : []), script, home, ".fleet", FLEET, direction], { encoding: "utf8" });
  };
  const write = (file: string, content: string | Buffer): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content, { mode: 0o600 }); };
  /** Every file below `root` with its bytes; a database by its rows, since SQLite may lay out the same rows anew. */
  const snapshot = (root: string): Record<string, string> => Object.fromEntries((fs.readdirSync(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name !== FLEET_RELOCATION_JOURNAL && !/-(?:wal|shm)$/u.test(entry.name)).map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      if (!file.endsWith(".sqlite")) return [path.relative(root, file), fs.readFileSync(file).toString("base64")] as const;
      const database = new DatabaseSync(file);
      try { return [path.relative(root, file), JSON.stringify(database.prepare("SELECT * FROM threads").all())] as const; } finally { database.close(); }
    }).sort(([a], [b]) => a < b ? -1 : 1));

  function seed(): { readonly old: string; readonly work: string } {
    const old = path.join(home, ".fleet", "console");
    const work = `${old}/commodore/one/objectives`;
    const account = `${old}/agent-runtime/claude/accounts/a`;
    write(`${old}/server-id`, "server\n");
    write(`${old}/settings.json`, JSON.stringify({ general: { remoteAccess: { enabled: true, listenPort: { mode: "auto" } } } }, null, 2));
    for (const file of STAYS) write(`${old}/${file}`, `{"at":"${old}"}`);
    // One Console may hold files of the old layout and of the current one.
    write(`${old}/auth.json`, JSON.stringify({ home: `${old}/agent-runtime` }));
    write(`${old}/models/auth.json`, JSON.stringify({ home: `${old}/agent-runtime` }));
    write(`${old}/commodore/approvals.json`, JSON.stringify({ requests: [{ payload: { cwd: work } }] }));
    // A machine has its plugins under the old name until its Console starts on a version that moves them.
    for (const name of ["commodore-plugins", "plugins"]) for (const file of ["registry.json", "claude/plugins/cache/tool/a.json"]) write(`${old}/${name}/${file}`, JSON.stringify({ at: `${old}/${name}` }));
    write(`${old}/taskforce/room/ledger.jsonl`, `{"text":"${work}"}\n`);
    write(`${work}/goal/objective.json`, JSON.stringify({ cwd: work, theaterId: digest(work).slice(0, 12), note: `see ${work}/goal/shared/a.md, not ${old}-other/x` }, null, 2));
    write(`${work}/goal/chat-goal.jsonl`, `${JSON.stringify({ at: 1, event: { kind: "text", text: `[a](${work}/goal/shared/a.md)` } })}\n{"at":2,"cut`);
    write(`${work}/goal/shared/a.md`, `evidence names ${work}`);
    write(`${old}/commodore/one/standing-${digest(work)}.json`, JSON.stringify({ workspace: digest(work) }));
    write(`${old}/agent-runtime/chat-sessions/goal.json`, JSON.stringify({ current: { home: account, cwd: work, sessionId: "s-live", lastActiveAt } }));
    write(`${account}/projects/${key(work)}/s-live.jsonl`, `${JSON.stringify({ cwd: work, message: { content: [{ type: "thinking", thinking: `look in ${work}`, signature: "s" }, { type: "tool_use", input: { file_path: `${work}/goal/shared/a.md` } }] } })}\n`);
    write(`${account}/projects/${key(work)}/s-old.jsonl`, `${JSON.stringify({ cwd: work })}\n`);
    write(`${old}/agent-runtime/codex/accounts/a/config.toml`, `[projects."${work}"]\ntrust_level = "trusted"\n`);
    const database = new DatabaseSync(`${old}/agent-runtime/codex/accounts/a/state_5.sqlite`);
    database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, cwd TEXT NOT NULL)");
    database.prepare("INSERT INTO threads VALUES ('t', ?, ?)").run(`${old}/agent-runtime/codex/accounts/a/sessions/t.jsonl`, work);
    database.close();
    write(`${home}/.fleet/desktop/runtime/start-console.sh`, "#!/bin/sh\n");
    return { old, work };
  }

  it("keeps every record pointing at its file, and gives back the same bytes when undone", () => {
    const { old, work } = seed();
    const before = snapshot(path.join(home, ".fleet"));
    expect(run("forward")).toMatchObject({ status: 0, stderr: "" });
    expect(Object.keys(snapshot(old)).sort()).toEqual([...STAYS].sort());
    for (const file of STAYS) expect(fs.readFileSync(`${old}/${file}`, "utf8")).toBe(`{"at":"${old}"}`);
    const now = path.join(home, FLEET, "console");
    const workNow = `${now}/commodore/one/objectives`;
    const account = `${now}/agent-runtime/claude/accounts/a`;
    const goal = JSON.parse(fs.readFileSync(`${workNow}/goal/objective.json`, "utf8")) as Record<string, string>;
    expect(fs.readdirSync(now).sort()).toEqual(["agent-runtime", "auth.json", "commodore", "commodore-plugins", "models", "plugins", "server-id", "settings.json", "taskforce"]);
    for (const file of ["auth.json", "models/auth.json"]) expect(JSON.parse(fs.readFileSync(`${now}/${file}`, "utf8"))).toEqual({ home: `${now}/agent-runtime` });
    expect(JSON.parse(fs.readFileSync(`${now}/commodore/approvals.json`, "utf8"))).toEqual({ requests: [{ payload: { cwd: workNow } }] });
    // What a plugin itself brought keeps its bytes.
    for (const name of ["commodore-plugins", "plugins"]) for (const [file, at] of [["registry.json", now], ["claude/plugins/cache/tool/a.json", old]]) expect(JSON.parse(fs.readFileSync(`${now}/${name}/${file}`, "utf8"))).toEqual({ at: `${at}/${name}` });
    // Its remote access was known under an identity that stayed behind.
    expect(JSON.parse(fs.readFileSync(`${now}/settings.json`, "utf8"))).toMatchObject({ general: { remoteAccess: { enabled: false } } });
    expect(goal).toEqual({ cwd: workNow, theaterId: digest(workNow).slice(0, 12), note: `see ${workNow}/goal/shared/a.md, not ${old}-other/x` });
    expect(fs.readFileSync(`${workNow}/goal/chat-goal.jsonl`, "utf8")).toContain(`(${workNow}/goal/shared/a.md)`);
    expect(fs.readFileSync(`${workNow}/goal/shared/a.md`, "utf8")).toBe(`evidence names ${work}`);
    expect(JSON.parse(fs.readFileSync(`${now}/commodore/one/standing-${digest(workNow)}.json`, "utf8"))).toEqual({ workspace: digest(workNow) });
    expect(JSON.parse(fs.readFileSync(`${now}/agent-runtime/chat-sessions/goal.json`, "utf8"))).toEqual({ current: { home: account, cwd: workNow, sessionId: "s-live", lastActiveAt } });
    // The provider refuses a conversation whose signed thinking changed.
    expect(JSON.parse(fs.readFileSync(`${account}/projects/${key(workNow)}/s-live.jsonl`, "utf8"))).toEqual({ cwd: workNow, message: { content: [{ type: "thinking", thinking: `look in ${work}`, signature: "s" }, { type: "tool_use", input: { file_path: `${workNow}/goal/shared/a.md` } }] } });
    // One no longer continued is only carried along.
    expect(JSON.parse(fs.readFileSync(`${account}/projects/${key(workNow)}/s-old.jsonl`, "utf8"))).toEqual({ cwd: work });
    expect(fs.readFileSync(`${now}/agent-runtime/codex/accounts/a/config.toml`, "utf8")).toContain(`[projects."${workNow}"]`);
    expect(snapshot(now)["agent-runtime/codex/accounts/a/state_5.sqlite"]).toBe(JSON.stringify([{ id: "t", rollout_path: `${now}/agent-runtime/codex/accounts/a/sessions/t.jsonl`, cwd: workNow }]));

    expect(run("back")).toMatchObject({ status: 0, stderr: "" });
    expect(snapshot(path.join(home, ".fleet"))).toEqual(before);
  });

  it("finishes or undoes a move that was cut off at any step, and never merges two Consoles", () => {
    seed();
    const before = snapshot(path.join(home, ".fleet"));
    const cut = (step: number): string => `const fs = require("node:fs"); let left = ${step}; const rename = fs.renameSync; fs.renameSync = (...a) => { if (left-- === 0) process.kill(process.pid, "SIGKILL"); return rename(...a); };`;
    let steps = 0;
    for (; ; steps++) {
      if (run("forward", cut(steps)).status === 0) break;
      expect(run("back").status).toBe(0);
      expect(snapshot(path.join(home, ".fleet"))).toEqual(before);
    }
    expect(steps).toBeGreaterThan(6);
    const whole = snapshot(path.join(home, FLEET));
    expect(run("back").status).toBe(0);
    for (let step = 0; step < steps; step += 3) {
      run("forward", cut(step));
      expect(run("forward").status).toBe(0);
      expect(snapshot(path.join(home, FLEET))).toEqual(whole);
      expect(run("back").status).toBe(0);
    }

    // A Console that started there and failed leaves its own Admiral; the next try is not stopped by it.
    expect(run("forward").status).toBe(0);
    write(path.join(home, FLEET, "console", "admiral", "state.json"), "new");
    expect(run("back").status).toBe(0);
    expect(snapshot(path.join(home, ".fleet", "console"))).toEqual(Object.fromEntries(Object.entries(before).filter(([file]) => file.startsWith("console/")).map(([file, bytes]) => [file.slice("console/".length), bytes])));
    expect(run("forward").status).toBe(0);
    expect(run("back").status).toBe(0);

    fs.rmSync(path.join(home, FLEET), { recursive: true });
    write(path.join(home, FLEET, "console", "server-id"), "another\n");
    expect(run("forward").status).toBe(1);
    expect(fs.existsSync(path.join(home, FLEET, FLEET_RELOCATION_JOURNAL))).toBe(false);
    fs.rmSync(path.join(home, FLEET), { recursive: true });
    fs.rmSync(path.join(home, ".fleet", "fleets"), { recursive: true });
    expect(snapshot(path.join(home, ".fleet"))).toEqual(before);
    // Some seventy runs of Node, which a busy CI machine takes its time over.
  }, 60_000);
});
