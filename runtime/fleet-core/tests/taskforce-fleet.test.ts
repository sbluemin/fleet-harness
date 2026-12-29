import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { duplexPair } from "node:stream";
import type http from "node:http";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAdmiralFleet, createFleetServe, type AdmiralCommodorePort } from "../features/admiral/host/index.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import { TF_PERSON_QUIET_MS, createCommodoreSupervisor, type CommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import { createRoomHome, type FarCommodore } from "../features/commodore/host/taskforce/fleet-home.js";
import type { HomeRoomMessage, MachineRoomMessage } from "../features/commodore/host/taskforce/fleet-link.js";
import { createRoomMachine } from "../features/commodore/host/taskforce/fleet-machine.js";
import { createTaskforceRoutes, type TaskforceRouteContext } from "../features/commodore/host/taskforce/routes.js";
import { createTaskforceStore } from "../features/commodore/host/taskforce/store.js";
import type { AgentEvent } from "../features/execution/shared/agent.js";
import type { ConsoleMcpTool } from "../features/execution/shared/tools.js";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";

/**
 * 함대에 하나뿐인 방의 필수 계약. 다른 머신의 사령관이 같은 방에서 읽고 답하고, 어디서 끊기거나 꺼져도 말은 한 번만 적히며,
 * 옛 방은 바이트까지 그대로 옮겨진다. 가짜 모델과 시계만 쓴다.
 */

const dirs: string[] = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-rooms-")); dirs.push(dir); return dir; };

interface Session { readonly name: string; readonly sent: string[]; readonly images: number[]; readonly tools: ReadonlyMap<string, ConsoleMcpTool>; finish(): void; }

/** 콘솔 하나. 조립은 `commodore/host/index.ts`와 같다. */
function consoleAt(dir: string, commodores: Readonly<Record<string, string>>) {
  const failures: string[] = [];
  const recordFailure = (kind: string, error: unknown) => { failures.push(`${kind}: ${error instanceof Error ? error.message : String(error)}`); };
  const isLocal = (id: string) => id in commodores;
  const store = createCommodoreStore({ dirOf: (id) => isLocal(id) ? path.join(dir, "commodore", id) : null, theatersOf: () => [], theaterIdsOf: () => [], emit: () => undefined });
  for (const [id, alias] of Object.entries(commodores)) if (!store.read(id)?.alias) store.setAlias(id, alias);
  const local = createTaskforceStore({ root: path.join(dir, "taskforce"), emit: () => undefined });
  const sessions: Session[] = [];
  let supervisor: CommodoreSupervisor;
  const home = createRoomHome({
    store: local, consoleDataDir: dir, isLocal, aliasOf: (id) => store.read(id)?.alias, recordFailure,
    judging: { read: (id) => supervisor.taskforceJudging.read(id), report: (...args) => supervisor.taskforceJudging.report(...args) },
  });
  const machine = createRoomMachine({
    local, consoleDataDir: dir, isLocal, recordFailure, isBusy: (id) => supervisor.taskforceBusy(id),
    judging: {
      read: (id, members) => supervisor.taskforceJudging.read(id, members),
      peers: (id, judging) => supervisor.taskforceJudging.report(id, machine.taskforces.read(id)!.members.filter((member) => !isLocal(member)), judging, Infinity),
    },
    requeue: (ids) => supervisor.requeueTaskforces(ids),
  });
  supervisor = createCommodoreSupervisor({
    store, theaterIds: () => [], cwd: () => dir, experiments: () => DEFAULT_EXPERIMENT_SETTINGS, theater: () => ({ label: "x", root: dir }), emit: () => undefined,
    board: () => ({ tools: () => [], objective: () => null, watch: () => ({ recount: () => new Map(), scope: () => null, brief: () => null, attribute: (tool) => tool, empty: () => false, dispose: () => undefined }) }),
    taskforce: machine.taskforces,
    farCommodore: (id) => {
      const row = home.far(id);
      if (row) return { alias: row.label, live: row.live };
      const alias = machine.nameOf(id);
      return alias ? { alias, live: true } : undefined;
    },
    onTaskforceEvent: (event) => { if (!machine.taskforces.isFar(event.taskforceId)) home.judgingChanged(event.taskforceId); },
    agent: { createSession: async (options) => {
      let finish = () => undefined as void;
      const session: Session = {
        name: options.sessionName ?? "", sent: [], images: [], finish: () => finish(),
        tools: new Map((options.tools?.custom?.find((group) => group.name === "fleet-commodore")?.tools ?? []).map((tool) => [tool.name, tool])),
      };
      sessions.push(session);
      return {
        send: async (input) => {
          session.sent.push(typeof input === "string" ? input : input.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n"));
          session.images.push(typeof input === "string" ? 0 : input.filter((block) => block.type === "image").length);
          await new Promise<void>((resolve) => { finish = resolve; });
          options.onEvent?.({ kind: "result", isError: false, source: "message" } as AgentEvent);
        },
        steer: () => false, cancel: () => undefined, dispose: async () => undefined,
      };
    } },
  });
  supervisor.sync("started");
  const route = async (name: string, body: Record<string, unknown>) => {
    let result = { status: 0, value: {} as Record<string, unknown> };
    const ctx = { host: { security: { isTerminalAuthorized: () => true }, http: { readJsonBody: async () => body, writeJson: (_res: unknown, status: number, value: Record<string, unknown>) => { result = { status, value }; } } } } as unknown as TaskforceRouteContext;
    const target = createTaskforceRoutes(ctx, local, {
      isKnownCommodore: (id) => isLocal(id) || home.far(id) !== undefined,
      fleet: { canJoin: (id) => isLocal(id) || home.far(id)?.capable === true, createsAtFleet: machine.createsAtFleet, isMoved: machine.isMoved, names: home.names },
    }).find((row) => row.name === `taskforce/${name}`)!;
    await target.handler({ req: { method: "POST", headers: {} } as never, res: {} as never, pathname: "" });
    return result;
  };
  return {
    dir, store, local, home, machine, supervisor, sessions, failures, route,
    roster: (): FarCommodore[] => Object.entries(commodores).map(([commodoreId, label]) => ({ commodoreId, label, phase: "idle", acceptsMessage: true, openAsks: [] })),
    session: (name: string) => sessions.findLast((row) => row.name.includes(name))!,
    /** 꺼진다. 남는 것은 파일뿐이다. */
    async stop() { home.dispose(); machine.dispose(); const done = supervisor.dispose(); for (const session of sessions) session.finish(); await done; },
  };
}
type Console = ReturnType<typeof consoleAt>;

/** 두 콘솔 사이의 연결. `drop`이 참을 돌려준 말은 닿지 않고 그 자리에서 끊긴다. */
function link(home: Console, machine: Console, drop: (message: HomeRoomMessage | MachineRoomMessage, from: "home" | "machine") => boolean = () => false, before?: (message: HomeRoomMessage | MachineRoomMessage) => void) {
  let open = true;
  const seen: string[] = [];
  const carry = <M extends HomeRoomMessage | MachineRoomMessage>(from: "home" | "machine", to: () => { receive(message: M): void } | null) => (message: M) => {
    const text = JSON.stringify(message);
    queueMicrotask(() => {
      if (!open) return;
      seen.push(message.k === "move" ? `move:${message.act}` : message.k);
      before?.(message);
      if (drop(message, from)) { cut(); return; }
      to()?.receive(JSON.parse(text) as M);
    });
  };
  home.home.roster("m1", machine.roster(), true);
  const homeEnd = home.home.join("m1", carry<HomeRoomMessage>("home", () => machineEnd));
  const machineEnd = machine.machine.join(carry<MachineRoomMessage>("machine", () => homeEnd))!;
  function cut() { if (!open) return; open = false; homeEnd.close(); machineEnd.close(); }
  return { cut, seen, isOpen: () => open };
}
const settle = (ms = 10) => vi.advanceTimersByTimeAsync(ms);
const texts = (console: Console, room: string) => console.local.readLedger(room).entries.filter((entry) => entry.text && entry.speaker.kind !== "system").map((entry) => entry.text);
const post = async (session: Session, args: object) => JSON.parse((await session.tools.get("taskforce")!.execute({ action: "post", ...args }, {} as never) as { content: { text: string }[] }).content[0]!.text) as Record<string, unknown>;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

describe("a room with Commodores of two machines", () => {
  const near = randomUUID();
  const far = randomUUID();
  const pair = () => {
    const home = consoleAt(tempDir(), { [near]: "Gull" });
    const machine = consoleAt(tempDir(), { [far]: "Osprey" });
    return { home, machine };
  };

  it("lets both read, answer and call each other, each word written once", async () => {
    const { home, machine } = pair();
    expect(Object.keys((await home.route("list", {})).value)).toEqual(["taskforces"]);
    const wire = link(home, machine);
    await settle();
    const { value } = await home.route("create", { name: "Dock", topic: "Harbor", members: [near, far] });
    const room = (value.taskforce as { id: string }).id;
    const image = Buffer.from(PNG).toString("base64");
    await home.route("post", { taskforceId: room, text: "How is the build?", mentions: [far], images: [{ name: "a.png", mime: "image/png", dataBase64: image }] });
    await settle(TF_PERSON_QUIET_MS + 50);
    expect(home.sessions).toHaveLength(0);
    const osprey = machine.session("Osprey");
    expect(osprey.sent[0]).toContain("How is the build?");
    expect(osprey.sent[0]).toMatch(/Members: Gull \(M1\), Osprey \(M2\)/);
    expect(osprey.images).toEqual([1]);
    expect(home.supervisor.taskforceJudging.read(room)[far]).toMatchObject({ reviewing: true });

    expect(await post(osprey, { taskforceId: "T1", text: "Green. Gull, ship it?", to: ["M1"], replyTo: 2 })).toEqual({ taskforceId: "T1", seq: 3 });
    osprey.finish();
    await settle(5_000);
    expect(home.supervisor.taskforceJudging.read(room)[far]).toMatchObject({ outcome: { outcome: "spoke" } });
    expect(home.local.read(room)!.readSeq[far]).toBe(2);
    const gull = home.session("Gull");
    expect(gull.sent[0]).toContain("Osprey: Green. Gull, ship it?");
    expect(await post(gull, { taskforceId: "T1", text: "Shipping.", to: ["M2"] })).toMatchObject({ seq: 4 });
    gull.finish();
    await settle(5_000);
    expect(osprey.sent.at(-1)).toContain("Gull: Shipping.");
    osprey.finish();
    await settle();
    expect(texts(home, room)).toEqual(["How is the build?", "Green. Gull, ship it?", "Shipping."]);
    // 머신이 꺼져 있어도 화면은 성원의 이름을 안다.
    wire.cut();
    expect((await home.route("list", {})).value.farNames).toEqual({ [far]: "Osprey" });
    // 방은 함대 콘솔에만 있다.
    expect(fs.readdirSync(path.join(machine.dir, "taskforce"))).toEqual(["fleet.json"]);
    expect([...home.failures, ...machine.failures]).toEqual([]);
  });

  it("writes a post once wherever the connection or a Console breaks", async () => {
    // 함대 콘솔이 받기 전, 받아 적은 뒤, 자리만 적은 뒤, 원장까지 적고 상태를 못 적은 뒤.
    for (const at of ["before", "after", "receipt", "ledger"] as const) {
      const homeDir = tempDir();
      const machineDir = tempDir();
      let home = consoleAt(homeDir, { [near]: "Gull" });
      let machine = consoleAt(machineDir, { [far]: "Osprey" });
      let armed = false;
      const line = link(home, machine, (message, from) => armed && (at === "before" ? message.k === "op" && message.op.kind === "post" : from === "home" && message.k !== "image"));
      await settle();
      const room = ((await home.route("create", { name: "Dock", topic: "Harbor", members: [near, far] })).value.taskforce as { id: string }).id;
      await home.route("post", { taskforceId: room, text: "Report", mentions: [far] });
      await settle(TF_PERSON_QUIET_MS + 50);
      const osprey = machine.session("Osprey");
      const state = fs.readFileSync(path.join(homeDir, "taskforce", room, "state.json"), "utf8");
      const ledger = fs.readFileSync(path.join(homeDir, "taskforce", room, "ledger.jsonl"), "utf8");
      armed = true;
      expect(await post(osprey, { taskforceId: "T1", text: "Done here", to: "none" })).toEqual({ taskforceId: "T1", queued: true });
      expect(line.isOpen()).toBe(false);
      osprey.finish();
      await settle();
      // 이 말에서 논의 상한에 닿는다.
      const near15 = at === "ledger" ? { ...JSON.parse(state) as object, chain: { count: 14, limit: 15, paused: false } } : null;
      // 끊긴 동안에도 방은 그대로다.
      await home.route("post", { taskforceId: room, text: "Anyone?", mentions: [near] });
      await home.stop();
      await machine.stop();
      if (at === "receipt" || at === "ledger") {
        fs.writeFileSync(path.join(homeDir, "taskforce", room, "state.json"), near15 ? JSON.stringify(near15) : state);
        if (at === "receipt") fs.writeFileSync(path.join(homeDir, "taskforce", room, "ledger.jsonl"), ledger);
        else fs.writeFileSync(path.join(homeDir, "taskforce", room, "ledger.jsonl"), fs.readFileSync(path.join(homeDir, "taskforce", room, "ledger.jsonl"), "utf8").split("\n").slice(0, 3).join("\n") + "\n");
      }
      home = consoleAt(homeDir, { [near]: "Gull" });
      machine = consoleAt(machineDir, { [far]: "Osprey" });
      // 이어지기 전에는 없는 방이 아니라 닿지 못하는 방이다.
      expect(() => machine.machine.taskforces.assertReachable(far)).toThrow("taskforce_unavailable");
      link(home, machine);
      await settle(TF_PERSON_QUIET_MS + 50);
      expect(texts(home, room).filter((text) => text === "Done here"), at).toHaveLength(1);
      expect(home.local.read(room)!.readSeq[far], at).toBe(2);
      expect(home.local.read(room)!.chain.paused, at).toBe(at === "ledger");
      expect(home.local.read(room)!.lastSeq, at).toBe(home.local.readLedger(room).entries.at(-1)!.seq);
      // 이미 답한 말로 다시 깨지 않는다.
      expect(machine.sessions, at).toHaveLength(0);
      expect(JSON.parse(fs.readFileSync(path.join(machineDir, "taskforce", "fleet.json"), "utf8")).ops, at).toEqual([]);
      await home.stop();
      await machine.stop();
    }
  });

  it("wakes a member called early in a long absence", async () => {
    const { home, machine } = pair();
    const line = link(home, machine);
    await settle();
    const { id: room } = home.local.create({ name: "Dock", topic: "Harbor", members: [near, far] }).state;
    await settle();
    line.cut();
    home.local.append(room, { speaker: { kind: "person" }, text: "Osprey?", mentions: [far] });
    for (let count = 0; count < 700; count += 1) home.local.append(room, { speaker: { kind: "admiral" }, text: "tick", mentions: [near] });
    link(home, machine);
    await settle(TF_PERSON_QUIET_MS + 50);
    expect(machine.session("Osprey").sent[0]).toContain("Osprey?");
    expect(machine.machine.taskforces.read(room)!.lastSeq).toBe(702);
  });

  it("accepts only room work, in the name of a member living on that machine", async () => {
    const { home, machine } = pair();
    const outsider = randomUUID();
    const answers: HomeRoomMessage[] = [];
    home.home.roster("m1", machine.roster(), true);
    home.home.roster("m2", [{ commodoreId: outsider, label: "Tern", phase: "idle", acceptsMessage: true, openAsks: [] }], true);
    const wire = home.home.join("m1", (message) => answers.push(message));
    wire.receive({ k: "hello", have: {}, moving: [], sealed: [] });
    const { id: room } = home.local.create({ name: "Dock", topic: "Harbor", members: [near, far] }).state;
    const { id: closed } = home.local.create({ name: "Private", topic: "Harbor", members: [near, outsider] }).state;
    await settle();
    const ask = (op: object) => { const id = randomUUID(); wire.receive({ k: "op", op: { id, taskforceId: room, commodoreId: far, kind: "post", post: { text: "x", mentions: [] }, ...op } as never }); return answers.findLast((row) => "id" in row && row.id === id); };
    expect(ask({ commodoreId: near })).toMatchObject({ k: "refused", code: "forbidden" });
    expect(ask({ commodoreId: outsider, taskforceId: closed })).toMatchObject({ k: "refused", code: "forbidden" });
    expect(ask({ taskforceId: closed })).toMatchObject({ k: "refused", code: "unknown_taskforce" });
    expect(ask({ kind: "delete" })).toMatchObject({ k: "refused", code: "invalid_request" });
    expect(ask({ kind: "leave", commodoreId: outsider })).toMatchObject({ k: "refused", code: "forbidden" });
    expect(answers.some((row) => row.k === "room" && row.state.id === closed)).toBe(false);
    expect(ask({})).toMatchObject({ k: "done", seq: 2 });
    expect(home.local.readLedger(room).entries.at(-1)!.speaker).toEqual({ kind: "commodore", commodoreId: far });
    expect(home.local.read(closed)!.lastSeq).toBe(1);
  });
});

describe("moving a machine's rooms to the fleet's home Console", () => {
  const [one, two, near] = [randomUUID(), randomUUID(), randomUUID()];
  const crew = { [one]: "Osprey", [two]: "Heron" };
  /** 함대 폴더를 쓰는 머신에 대화가 쌓인 방 하나. */
  function settled(directory = "fleets/f1/console") {
    const dir = path.join(tempDir(), directory);
    fs.mkdirSync(dir, { recursive: true });
    const store = createTaskforceStore({ root: path.join(dir, "taskforce"), emit: () => undefined });
    const { id } = store.create({ name: "Dock", topic: "Harbor", members: [one, two] }).state;
    const images = store.saveImages(id, 2, [{ name: "a.png", mime: "image/png", bytes: PNG }]);
    store.append(id, { speaker: { kind: "person" }, text: "Look", images });
    store.append(id, { speaker: { kind: "commodore", commodoreId: one }, text: "Seen", mentions: [two], replyTo: 2 });
    store.advanceReadSeq(id, one, 3);
    store.advanceReadSeq(id, two, 2);
    return { dir, id, image: images[0]!.id };
  }
  const bytes = (dir: string, id: string) => fs.readFileSync(path.join(dir, "taskforce", id, "ledger.jsonl"), "utf8");
  const facts = (dir: string, id: string) => {
    const { judging: _judging, ...state } = JSON.parse(fs.readFileSync(path.join(dir, "taskforce", id, "state.json"), "utf8")) as Record<string, unknown>;
    return state;
  };

  it("carries words, pictures, members and read places over, and keeps the original", async () => {
    const { dir, id, image } = settled();
    const ledger = bytes(dir, id);
    const state = facts(dir, id);
    const home = consoleAt(tempDir(), { [near]: "Gull" });
    const machine = consoleAt(dir, crew);
    link(home, machine);
    await settle(50);
    expect(bytes(home.dir, id)).toBe(ledger);
    expect(facts(home.dir, id)).toEqual(state);
    expect(home.local.readImage(id, 2, image)!.bytes.equals(PNG)).toBe(true);
    expect(fs.readFileSync(path.join(dir, "taskforce", "moved", id, "ledger.jsonl"), "utf8")).toBe(ledger);
    expect(machine.local.availableTaskforces()).toEqual([]);
    expect(await machine.route("post", { taskforceId: id, text: "Late" })).toMatchObject({ status: 409, value: { error: "taskforce_moved" } });
    expect(await machine.route("create", { name: "New", topic: "t", members: [one, two] })).toMatchObject({ status: 409, value: { error: "taskforce_at_fleet" } });
    // 읽지 않은 지목은 새 방에서 이어진다.
    await settle(5_000);
    expect(machine.sessions).toHaveLength(1);
    const heron = machine.session("Heron");
    expect(heron.sent[0]).toContain("Osprey: Seen");
    expect(await post(heron, { taskforceId: "T1", text: "Agreed", to: "none" })).toMatchObject({ seq: 4 });
    expect(texts(home, id)).toEqual(["Look", "Seen", "Agreed"]);
    expect([...home.failures, ...machine.failures]).toEqual([]);
  });

  it("hands over nothing that lies outside the room's directory", async () => {
    const { dir, id } = settled();
    const other = path.join(dir, "elsewhere");
    fs.renameSync(path.join(dir, "taskforce", id, "images"), other);
    fs.symlinkSync(other, path.join(dir, "taskforce", id, "images"));
    const home = consoleAt(tempDir(), { [near]: "Gull" });
    link(home, consoleAt(dir, crew));
    await settle(50);
    expect(texts(home, id)).toEqual(["Look", "Seen"]);
    expect(fs.existsSync(path.join(home.dir, "taskforce", id, "images"))).toBe(false);
  });

  it("loses nothing wherever it is cut off, with the person writing meanwhile", async () => {
    // 옮기는 동안 오가는 말 하나하나에서 끊고, 번갈아 두 콘솔을 다시 켠다.
    let cuts = 0;
    let waited = 0;
    for (let at = 1; ; at += 1) {
      const { dir, id, image } = settled();
      const homeDir = tempDir();
      let home = consoleAt(homeDir, { [near]: "Gull" });
      let machine = consoleAt(dir, crew);
      const said: string[] = [];
      let count = 0;
      const line = link(home, machine, (message) => (message.k === "move" || message.k === "moved") && ++count === at, (message) => {
        if (message.k !== "move" || message.act !== "file" || said.length) return;
        machine.local.append(id, { speaker: { kind: "person" }, text: "Meanwhile" });
        said.push("Meanwhile");
      });
      await settle(50);
      const finished = line.isOpen();
      if (!finished) {
        cuts += 1;
        // 완전한 사본이 언제나 하나는 있고, 두 콘솔에 살아 있는 방은 많아야 하나다.
        const live = [dir, homeDir].filter((root) => fs.existsSync(path.join(root, "taskforce", id)));
        expect(live.length, String(at)).toBeLessThanOrEqual(1);
        expect(live.length === 1 || fs.existsSync(path.join(dir, "taskforce", "moved", id, "ledger.jsonl")), String(at)).toBe(true);
        // 넘긴 방에 한 말은 새 방이 열릴 때까지 보관한다.
        if (!machine.local.read(id) && machine.machine.taskforces.isFar(id)) {
          expect(machine.machine.taskforces.append(id, { speaker: { kind: "commodore", commodoreId: one }, text: "While away" })).toMatchObject({ queued: true });
          said.push("While away");
          waited += 1;
        }
        if (at % 3 !== 1) { await home.stop(); home = consoleAt(homeDir, { [near]: "Gull" }); }
        if (at % 3 !== 2) { await machine.stop(); machine = consoleAt(dir, crew); }
        link(home, machine);
        await settle(50);
      }
      expect(texts(home, id), String(at)).toEqual(["Look", "Seen", ...said]);
      expect(home.local.readImage(id, 2, image)!.bytes.equals(PNG)).toBe(true);
      expect(machine.local.availableTaskforces(), String(at)).toEqual([]);
      expect(JSON.parse(fs.readFileSync(path.join(dir, "taskforce", "fleet.json"), "utf8")).sealed, String(at)).toEqual([]);
      await home.stop();
      await machine.stop();
      if (finished) break;
    }
    expect(cuts).toBeGreaterThan(8);
    expect(waited).toBeGreaterThan(1);
  });

  it("leaves a room where it is while someone is answering, when the number is taken, on an old Console and outside a fleet directory", async () => {
    const taken = settled();
    const home = consoleAt(tempDir(), { [near]: "Gull" });
    fs.cpSync(path.join(taken.dir, "taskforce", taken.id), path.join(home.dir, "taskforce", taken.id), { recursive: true });
    home.local.append(taken.id, { speaker: { kind: "person" }, text: "Another room" });
    const machine = consoleAt(taken.dir, crew);
    const busy = machine.local.create({ name: "Busy", topic: "t", members: [one, two] }).state.id;
    machine.local.append(busy, { speaker: { kind: "person" }, text: "Think", mentions: [one] });
    await settle(TF_PERSON_QUIET_MS + 50);
    // 받다 만 사본. 이어서 받을 일이 없으므로 치운다.
    const stale = path.join(home.dir, "taskforce", "incoming", taken.id);
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, "ledger.jsonl"), "part");
    link(home, machine);
    await settle(1_000);
    expect(fs.existsSync(stale)).toBe(false);
    expect(texts(home, taken.id)).toEqual(["Look", "Seen", "Another room"]);
    expect(texts(machine, taken.id)).toEqual(["Look", "Seen"]);
    expect(home.local.read(busy)).toBeNull();
    for (const session of machine.sessions) session.finish();
    await settle(20_000);
    for (const session of machine.sessions) session.finish();
    await settle(20_000);
    expect(texts(home, busy)).toEqual(["Think"]);
    expect(machine.local.availableTaskforces()).toEqual([taken.id]);

    // 옛 버전의 함대 콘솔과 이어진 머신은 지금처럼 자기 방을 만들고 쓴다.
    const old = consoleAt(settled().dir, crew);
    old.machine.join(null);
    expect(await old.route("create", { name: "New", topic: "t", members: [one, two] })).toMatchObject({ status: 200 });
    // "이전"을 고르지 않은 머신의 방은 옮기지 않는다.
    const apart = settled("console");
    const own = consoleAt(apart.dir, crew);
    link(consoleAt(tempDir(), { [near]: "Gull" }), own);
    await settle(1_000);
    expect(texts(own, apart.id)).toEqual(["Look", "Seen"]);
    expect(await own.route("create", { name: "New", topic: "t", members: [one, two] })).toMatchObject({ status: 200 });
  });

  it("waits on the Admiral's own link until the work the Admiral gave that room is over", async () => {
    const { dir, id } = settled();
    // 연결의 소켓은 가짜 시계와 따로 흐른다.
    const sail = async () => { for (let step = 0; step < 200; step += 1) { await settle(100); for (const session of machine.sessions) session.finish(); } };
    const home = consoleAt(tempDir(), { [near]: "Gull" });
    const machine = consoleAt(dir, crew);
    const port = (console: Console): AdmiralCommodorePort => ({
      listCommodores: () => console.roster().map((row) => ({ ...row, theaters: [] })),
      listTaskforces: () => console.local.list().map((row) => ({ ...row, taskforceId: row.id, members: [], chainPaused: false })),
      readTaskforce: (room) => console.local.read(room) as never,
      dispatchToCommodore: () => { throw new Error("unused"); }, readCommodore: () => null, answerCommodoreAsk: () => { throw new Error("unused"); },
    });
    const objectives = { listObjectives: () => [] };
    const serve = createFleetServe({ dataDir: path.join(dir, "admiral"), commodores: port(machine), objectives, events: { subscribe: () => () => undefined }, rooms: machine.machine });
    const fleet = createAdmiralFleet({
      dataDir: path.join(home.dir, "admiral"), commodores: port(home), objectives, rooms: home.home,
      machines: {
        list: () => [{ id: "m1", name: "build", kind: "ssh", state: "on" }], subscribe: () => () => undefined,
        async open() {
          const [link, far] = duplexPair();
          const [desktop, core] = duplexPair();
          serve.handleUpgrade({ headers: { upgrade: "fleet-link" } } as http.IncomingMessage, core, Buffer.alloc(0));
          desktop.once("data", (head: Buffer) => { desktop.unshift(head.subarray(head.indexOf("\r\n\r\n") + 4)); far.pipe(desktop).pipe(far); });
          return { link };
        },
      },
    });
    let reads: readonly (readonly [string, ...unknown[]])[] = [["readTaskforce", id, { limit: 200 }]];
    fleet.commodores.fleet!.connect({ watch: () => ({ routes: [], reads }), changed: () => undefined, machinesChanged: () => undefined });
    await sail();
    expect(fleet.commodores.fleet!.isLive("m1")).toBe(true);
    expect(texts(machine, id)).toEqual(["Look", "Seen"]);
    expect(home.local.read(id)).toBeNull();
    expect(fleet.commodores.listTaskforces!().map((row) => [row.taskforceId, row.machine?.name])).toEqual([[id, "build"]]);

    reads = [];
    fleet.commodores.fleet!.ledgerChanged();
    await sail();
    expect(texts(home, id)).toEqual(["Look", "Seen"]);
    expect(machine.local.read(id)).toBeNull();
    // 같은 번호가 이제 이 콘솔의 방이다. 제독의 기록은 같은 방을 가리킨다.
    expect(fleet.commodores.listTaskforces!().map((row) => [row.taskforceId, row.machine?.name])).toEqual([[id, undefined]]);
    expect([...home.failures, ...machine.failures]).toEqual([]);
    fleet.dispose();
    serve.dispose();
  });
});
