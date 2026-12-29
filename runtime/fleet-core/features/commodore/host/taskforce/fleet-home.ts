import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import type { TaskforceState } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { TASKFORCE_ID } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { AdmiralOpenAsk } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { taskforceActionSchema, taskforceStateSchema } from "../schemas/taskforce.js";
import { safeErrorCode, TaskforceStoreError } from "../errors.js";
import { writeFileAtomic } from "../store.js";
import { MAX_TASKFORCE_POST_TEXT } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { MOVE_IMAGE, MOVE_LEDGER, type HomeRoomMessage, type MachineRoomMessage, type MoveAnswer, type MoveFile, type RoomChannel, type RoomImage, type RoomJudgings, type RoomLeave, type RoomOp } from "./fleet-link.js";
import type { TaskforceStore } from "./store.js";

/** 다른 머신에 사는 사령관에서 방이 쓰는 것. 제독의 연결이 받아 둔 명부의 한 줄이다. */
export interface FarCommodore {
  readonly commodoreId: string;
  readonly alias?: string;
  readonly label: string;
  readonly phase: "off" | "idle" | "turn" | "retrying" | "error";
  readonly acceptsMessage: boolean;
  readonly openAsks: readonly AdmiralOpenAsk[];
  readonly unreadAnsweredTaskforceIds?: readonly string[];
}

export interface RoomHomeDeps {
  readonly store: TaskforceStore;
  readonly consoleDataDir: string;
  /** 이 콘솔에 사는 사령관. 번호가 겹치면 언제나 이쪽이다. */
  readonly isLocal: (commodoreId: string) => boolean;
  readonly aliasOf: (commodoreId: string) => string | undefined;
  readonly judging: {
    readonly read: (taskforceId: string) => RoomJudgings;
    /** 그 머신에 사는 성원의 판단. `known` 뒤의 지목은 그 머신이 아직 모른다. */
    readonly report: (taskforceId: string, members: ReadonlySet<string>, judging: RoomJudgings, known: number) => void;
  };
  readonly recordFailure?: (kind: string, error: unknown) => void;
}

/** 한 번에 싣는 줄과 그림. 큰 방을 처음 보낼 때 연결 하나를 오래 붙잡지 않는다. */
const ROWS = 500;
const IMAGE_BYTES = 16 * 1024 * 1024;
const MOVE_RETRY_MS = 5_000;

interface Machine {
  readonly id: string;
  commodores: ReadonlyMap<string, FarCommodore>;
  /** 방을 아는 버전으로 이어진 적이 있다. */
  capable: boolean;
  channel: Channel | null;
}
interface Channel {
  readonly send: (message: HomeRoomMessage) => void;
  /** 방마다 보낸 데까지. */
  readonly sent: Map<string, { seq: number; state: string; names: string; judging: string }>;
  /** 머신이 가진 방과 옮길 방을 말하기 전에는 아무것도 보내지 않는다. */
  ready: boolean;
  told: string;
  moving: readonly string[];
  sealed: readonly string[];
  readonly waits: Map<number, (answer: MoveAnswer | null) => void>;
  /** 옮기는 중인 방에 한 부탁. 방을 연 뒤에 적는다. */
  held: (RoomOp | RoomLeave)[];
  timer: ReturnType<typeof setTimeout> | null;
  open: boolean;
}

/**
 * 함대 콘솔의 방을 다른 머신의 사령관에게 잇는다. 방은 이 콘솔의 저장소에만 있고, 머신에는 그 사령관이 든 방만 보낸다.
 * 머신이 부탁할 수 있는 것은 정해진 몇 가지뿐이며, 그 머신에 살고 그 방에 든 사령관의 이름으로만 한다.
 */
export function createRoomHome(deps: RoomHomeDeps) {
  const { store } = deps;
  const machines = new Map<string, Machine>();
  /** 지워진 사령관의 마지막 부탁이 명부보다 늦게 올 수 있어, 어느 머신에 살았는지 기억한다. */
  const lived = new Map<string, string>();
  const dirty = new Set<string>();
  const incoming = path.join(deps.consoleDataDir, CONSOLE_DATA_DIRECTORIES.taskforceIncoming);
  let holds: (taskforceId: string) => boolean = () => false;
  let scheduled = false;
  let requests = 0;
  let disposed = false;

  const guard = (kind: string, run: () => void) => { try { run(); } catch (error) { deps.recordFailure?.(kind, error); } };
  const ownerOf = (commodoreId: string): Machine | undefined =>
    deps.isLocal(commodoreId) ? undefined : [...machines.values()].find((machine) => machine.commodores.has(commodoreId));
  const far = (commodoreId: string): (FarCommodore & { readonly live: boolean; readonly capable: boolean }) | undefined => {
    const machine = ownerOf(commodoreId);
    return machine && { ...machine.commodores.get(commodoreId)!, live: machine.channel !== null, capable: machine.capable };
  };
  const nameOf = (id: string): string | undefined => {
    const row = ownerOf(id)?.commodores.get(id);
    return row ? row.alias ?? row.label : deps.aliasOf(id);
  };

  // ── 머신에 보내기 ────────────────────────────────────────────────────────────

  const roomsOf = (machine: Machine): readonly TaskforceState[] => store.availableTaskforces().flatMap((id) => {
    const state = store.read(id);
    return state?.members.some((member) => ownerOf(member) === machine) ? [state] : [];
  });

  /** 이 머신의 성원이 아직 읽지 않은 말과 그 말이 답한 원문의 그림. 판단 턴이 곧 읽는다. */
  const imagesFor = (machine: Machine, state: TaskforceState, seqs: ReadonlySet<number>): readonly RoomImage[] => {
    const read = Math.min(...state.members.filter((member) => ownerOf(member) === machine).map((member) => state.readSeq[member] ?? 0));
    const unread = store.entriesAfter(state.id, read).filter((entry) => seqs.has(entry.seq));
    const wanted = new Set(unread.flatMap((entry) => [entry.seq, ...(entry.replyTo !== undefined ? [entry.replyTo] : [])]));
    if (!wanted.size) return [];
    return store.entriesAfter(state.id, Math.min(...wanted) - 1).filter((entry) => wanted.has(entry.seq) && entry.images?.length)
      .flatMap((entry) => entry.images!.flatMap((image) => {
        const found = store.readImage(state.id, entry.seq, image.id);
        return found ? [{ seq: entry.seq, id: image.id, mime: found.mime, data: found.bytes.toString("base64") }] : [];
      }));
  };

  const pushRoom = (machine: Machine, channel: Channel, state: TaskforceState) => {
    const before = channel.sent.get(state.id);
    const from = before?.seq ?? 0;
    const entries = from < state.lastSeq || !before ? store.entriesAfter(state.id, from) : [];
    // 성원이었던 사람의 옛 말에도 이름이 있어야 한다.
    const named: Record<string, string> = before ? JSON.parse(before.names) as Record<string, string> : {};
    for (const id of [...state.members, ...entries.flatMap((entry) => entry.speaker.kind === "commodore" ? [entry.speaker.commodoreId, ...entry.mentions] : entry.mentions)]) {
      const name = nameOf(id);
      if (name) named[id] = name;
    }
    const judging = deps.judging.read(state.id);
    const next = { seq: entries.at(-1)?.seq ?? from, state: JSON.stringify({ ...state, judging: undefined }), names: JSON.stringify(named), judging: JSON.stringify(judging) };
    if (before && before.seq === next.seq && before.state === next.state && before.names === next.names && before.judging === next.judging) return;
    channel.sent.set(state.id, next);
    let start = from;
    for (let at = 0; at === 0 || at < entries.length; at += ROWS) {
      const rows = entries.slice(at, at + ROWS);
      const last = at + ROWS >= entries.length;
      let images = rows.length ? [...imagesFor(machine, state, new Set(rows.map((entry) => entry.seq)))] : [];
      // 그림이 많으면 줄보다 먼저 나눠 보낸다.
      for (let size = images.reduce((sum, image) => sum + image.data.length, 0); size > IMAGE_BYTES;) {
        const batch: RoomImage[] = [];
        for (let bytes = 0; images.length && bytes < IMAGE_BYTES;) { const image = images.shift()!; batch.push(image); bytes += image.data.length; size -= image.data.length; }
        channel.send({ k: "room", state, names: {}, entries: [], judging: {}, images: batch, from: start, more: true });
      }
      channel.send({ k: "room", state, names: named, entries: rows, judging, ...(images.length ? { images } : {}), from: start, ...(last ? {} : { more: true as const }) });
      start = rows.at(-1)?.seq ?? start;
    }
  };

  const flush = (machine: Machine, only?: ReadonlySet<string>) => {
    const { channel } = machine;
    if (!channel?.ready) return;
    const rooms = roomsOf(machine);
    for (const state of rooms) if (!only || only.has(state.id) || !channel.sent.has(state.id)) pushRoom(machine, channel, state);
    const ids = rooms.map((state) => state.id);
    const told = JSON.stringify(ids);
    if (told === channel.told) return;
    channel.told = told;
    for (const id of channel.sent.keys()) if (!ids.includes(id)) channel.sent.delete(id);
    channel.send({ k: "rooms", ids });
  };
  /** 이어진 사건은 한 번에 보낸다. */
  const touch = (taskforceId?: string) => {
    if (disposed || ![...machines.values()].some((machine) => machine.channel)) return;
    if (taskforceId) dirty.add(taskforceId);
    else for (const id of store.availableTaskforces()) dirty.add(id);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const only = new Set(dirty);
      dirty.clear();
      for (const machine of machines.values()) guard("taskforce_push_failed", () => flush(machine, only));
    });
  };
  const unsubscribe = store.subscribe((event) => touch(event.taskforceId));

  // ── 머신의 부탁 ──────────────────────────────────────────────────────────────

  const run = (machine: Machine, op: RoomOp | RoomLeave): number | undefined => {
    const refuse = (code: string): never => { throw new TaskforceStoreError(code); };
    if (typeof op.id !== "string" || !/^[0-9a-f-]{36}$/u.test(op.id)) return refuse("invalid_request");
    if (op.kind === "leave") {
      if (deps.isLocal(op.commodoreId) || lived.get(op.commodoreId) !== machine.id) refuse("forbidden");
      store.removeCommodoreFromAll(op.commodoreId);
      return undefined;
    }
    if (ownerOf(op.commodoreId) !== machine) refuse("forbidden");
    const state = store.read(op.taskforceId);
    if (!state) return refuse("unknown_taskforce");
    if (!state.members.includes(op.commodoreId)) refuse("unknown_taskforce");
    if (op.kind === "read") {
      if (!Number.isSafeInteger(op.through) || op.through < 0) refuse("invalid_request");
      store.advanceReadSeq(op.taskforceId, op.commodoreId, op.through);
      return undefined;
    }
    if (op.kind === "actions") {
      const replyTo = op.after !== undefined ? store.receipt(op.taskforceId, op.after) : op.replyTo;
      if (!replyTo) return refuse("invalid_request");
      return store.appendOnce(op.taskforceId, op.id, { commodoreId: op.commodoreId, actions: taskforceActionSchema.array().min(1).max(8).parse(op.actions), replyTo });
    }
    if (op.kind !== "post") return refuse("invalid_request");
    const { text, mentions, replyTo, respondingTo } = op.post;
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TASKFORCE_POST_TEXT || !Array.isArray(mentions)) refuse("invalid_request");
    return store.appendOnce(op.taskforceId, op.id, {
      speaker: { kind: "commodore", commodoreId: op.commodoreId }, text, mentions,
      ...(replyTo !== undefined ? { replyTo } : {}), ...(respondingTo !== undefined ? { respondingTo } : {}),
    });
  };

  const answer = (machine: Machine, channel: Channel, op: RoomOp | RoomLeave) => {
    try {
      const seq = run(machine, op);
      // 답보다 바뀐 방이 먼저 간다. 머신은 답을 받은 자리에서 지금 방을 읽는다.
      flush(machine);
      channel.send({ k: "done", id: op.id, ...(seq !== undefined ? { seq } : {}) });
    } catch (error) {
      if (!(error instanceof TaskforceStoreError)) deps.recordFailure?.("taskforce_op_failed", error);
      channel.send({ k: "refused", id: op.id, code: error instanceof TaskforceStoreError ? error.code : safeErrorCode(error instanceof Error ? error.message : "", "taskforce_failed") });
    }
  };
  const release = (machine: Machine, channel: Channel, taskforceId: string) => {
    const ops = channel.held.filter((op) => op.kind !== "leave" && op.taskforceId === taskforceId);
    channel.held = channel.held.filter((op) => !ops.includes(op));
    for (const op of ops) answer(machine, channel, op);
  };

  // ── 옛 방 옮기기 ─────────────────────────────────────────────────────────────

  const ask = (channel: Channel, taskforceId: string, act: { act: "open" } | { act: "done" } | { act: "file"; path: string; offset: number } | { act: "seal"; size: number; sha: string; files: number }): Promise<MoveAnswer> => {
    const req = ++requests;
    return new Promise((resolve, reject) => {
      channel.waits.set(req, (answer) => answer ? resolve(answer) : reject(new Error("machine_disconnected")));
      channel.send({ k: "move", req, taskforceId, ...act });
    });
  };
  const sizeOf = (file: string): number => { try { return fs.statSync(file).size; } catch { return 0; } };

  /** 받다 만 것은 이어서 받는다. 원장은 덧붙기만 하고 그림은 바뀌지 않는다. */
  const pull = async (channel: Channel, taskforceId: string, file: string, target: string, size: number) => {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    if (file !== MOVE_LEDGER && sizeOf(target) > size) fs.rmSync(target);
    for (let offset = sizeOf(target); offset < size; offset = sizeOf(target)) {
      const answer = await ask(channel, taskforceId, { act: "file", path: file, offset });
      const bytes = "data" in answer ? Buffer.from(answer.data, "base64") : null;
      if (!bytes?.length) throw new Error("taskforce_move_changed");
      fs.appendFileSync(target, bytes, { mode: 0o600 });
    }
  };

  /** 이어서 받을 일이 없어진 사본. 머신이 넘긴 뒤의 사본(`state.json`이 있다)은 제자리에 놓일 때까지 둔다. */
  const discard = (taskforceId: string) => {
    const dir = path.join(incoming, taskforceId);
    if (!fs.existsSync(path.join(dir, "state.json"))) fs.rmSync(dir, { recursive: true, force: true });
  };

  /** 옮겼으면 true. 답하는 사령관이 있거나 제독이 맡긴 일이 남았으면 다음에 다시 본다. */
  const move = async (channel: Channel, taskforceId: string, sealed: boolean): Promise<boolean> => {
    const target = path.join(deps.consoleDataDir, CONSOLE_DATA_DIRECTORIES.taskforce, taskforceId);
    if (fs.existsSync(target)) {
      // 넘겨받은 뒤에 끊긴 것이면 받았다고만 알린다. 아니면 번호만 같은 다른 방이라 그 머신에 그대로 둔다.
      if (sealed) await ask(channel, taskforceId, { act: "done" });
      else discard(taskforceId);
      return true;
    }
    if (!sealed && holds(taskforceId)) return false;
    const dir = path.join(incoming, taskforceId);
    const ledger = path.join(dir, MOVE_LEDGER);
    for (let wrong = 0; ;) {
      const opened = await ask(channel, taskforceId, { act: "open" });
      if ("busy" in opened) return false;
      if (!("files" in opened)) { discard(taskforceId); return true; }
      const files = opened.files.filter((file): file is MoveFile => MOVE_IMAGE.test(file.path) && Number.isSafeInteger(file.size));
      for (const file of files) await pull(channel, taskforceId, file.path, path.join(dir, file.path), file.size);
      await pull(channel, taskforceId, MOVE_LEDGER, ledger, opened.size);
      if (!sealed && holds(taskforceId)) return false;
      const sha = createHash("sha256").update(sizeOf(ledger) ? fs.readFileSync(ledger) : "").digest("hex");
      const answer = await ask(channel, taskforceId, { act: "seal", size: sizeOf(ledger), sha, files: files.length });
      if ("busy" in answer) return false;
      if ("gone" in answer) { discard(taskforceId); return true; }
      if ("changed" in answer) {
        // 말이 더 쌓였으면 이어서 받는다. 받은 것이 원본과 다르면 처음부터 다시 받는다.
        if (++wrong % 3 === 0) fs.rmSync(dir, { recursive: true, force: true });
        if (wrong > 20) throw new Error("taskforce_move_changed");
        continue;
      }
      if (!("state" in answer)) return false;
      // 여기부터 원본은 보관본이다. 이 사본은 제자리에 놓일 때까지 지우지 않는다.
      const state = taskforceStateSchema.parse(answer.state);
      if (state.id !== taskforceId) throw new Error("taskforce_move_changed");
      writeFileAtomic(path.join(dir, "state.json"), JSON.stringify(state));
      for (const file of [ledger, path.join(dir, "state.json"), ...files.map((row) => path.join(dir, row.path))]) {
        if (!fs.existsSync(file)) continue;
        const fd = fs.openSync(file, "r+");
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      if (fs.existsSync(target)) throw new Error("taskforce_exists");
      fs.renameSync(dir, target);
      store.adopt(taskforceId);
      for (const machine of machines.values()) guard("taskforce_push_failed", () => flush(machine));
      await ask(channel, taskforceId, { act: "done" });
      return true;
    }
  };

  const moveAll = async (channel: Channel) => {
    let again = false;
    for (const id of [...channel.sealed, ...channel.moving]) {
      if (!channel.open || disposed) return;
      if (!TASKFORCE_ID.test(id)) continue;
      const sealed = channel.sealed.includes(id);
      try {
        const settled = await move(channel, id, sealed);
        if (settled) { for (const machine of machines.values()) if (machine.channel === channel) release(machine, channel, id); if (sealed) channel.sealed = channel.sealed.filter((row) => row !== id); else channel.moving = channel.moving.filter((row) => row !== id); }
        else again = true;
      } catch (error) {
        if (!channel.open) return;
        again = true;
        deps.recordFailure?.("taskforce_move_failed", error);
      }
    }
    if (again) scheduleMove(channel, MOVE_RETRY_MS);
  };
  let moving: Promise<void> = Promise.resolve();
  /** 머신이 여럿이어도 한 번에 방 하나씩 옮긴다. */
  const scheduleMove = (channel: Channel, ms: number) => {
    if (channel.timer || !channel.open || !(channel.moving.length + channel.sealed.length)) return;
    channel.timer = setTimeout(() => {
      moving = moving.then(async () => { channel.timer = null; await moveAll(channel); });
    }, ms);
    channel.timer.unref?.();
  };

  // ── 연결 ────────────────────────────────────────────────────────────────────

  const machineOf = (id: string): Machine => {
    const machine = machines.get(id) ?? { id, commodores: new Map(), capable: false, channel: null };
    machines.set(id, machine);
    return machine;
  };

  return {
    far,
    /** 다른 머신에 사는 사령관의 이름. 그 머신이 꺼져 있어도 마지막 명부로 안다. */
    names: (): Record<string, string> => Object.fromEntries([...machines.values()].flatMap((machine) =>
      [...machine.commodores.values()].filter((row) => ownerOf(row.commodoreId) === machine).map((row) => [row.commodoreId, row.alias ?? row.label]))),
    /** 아직 옮기지 않을 방. 제독이 그 머신의 방에 맡긴 일을 지켜보는 동안이다. */
    connectHolds(next: (taskforceId: string) => boolean) { holds = next; },
    judgingChanged: (taskforceId: string) => touch(taskforceId),
    namesChanged: () => touch(),
    /** 명부가 바뀌었다. 끊긴 머신의 명부도 그대로 둔다. */
    roster(id: string, commodores: readonly FarCommodore[], capable: boolean) {
      const machine = machineOf(id);
      machine.capable = capable;
      machine.commodores = new Map(commodores.map((row) => [row.commodoreId, row]));
      for (const row of commodores) lived.set(row.commodoreId, id);
      touch();
    },
    /** 함대에서 뺐다. 그 사령관은 방에 이름 없이 남고, 사람이 뺀다. */
    forget(id: string) { machines.delete(id); touch(); },
    join(id: string, send: (message: HomeRoomMessage) => void): RoomChannel<MachineRoomMessage> {
      const machine = machineOf(id);
      const channel: Channel = { send, sent: new Map(), ready: false, told: "", moving: [], sealed: [], waits: new Map(), held: [], timer: null, open: true };
      machine.channel = channel;
      machine.capable = true;
      return {
        receive(message) {
          if (!channel.open) return;
          guard("taskforce_link_failed", () => {
            if (message.k === "hello") {
              // 끊기기 전에 받은 데까지 안다고 하면 그 뒤부터 보낸다. 원장은 고쳐지지 않는다.
              for (const [room, seq] of Object.entries(message.have)) {
                const state = store.read(room);
                if (state && Number.isSafeInteger(seq) && seq <= state.lastSeq) channel.sent.set(room, { seq, state: "", names: "{}", judging: "" });
              }
              channel.moving = message.moving;
              channel.sealed = message.sealed;
              channel.ready = true;
              flush(machine);
              scheduleMove(channel, 0);
            } else if (message.k === "moving") {
              channel.moving = message.ids;
              scheduleMove(channel, 0);
            } else if (message.k === "op") {
              const { op } = message;
              if (op.kind !== "leave" && !store.read(op.taskforceId) && [...channel.sealed, ...channel.moving].includes(op.taskforceId)) channel.held.push(op);
              else answer(machine, channel, op);
            } else if (message.k === "judging") {
              const state = store.read(message.taskforceId);
              if (state) deps.judging.report(state.id, new Set(state.members.filter((member) => ownerOf(member) === machine)), message.judging, message.known);
            } else if (message.k === "image") {
              const state = store.read(message.taskforceId);
              const found = state?.members.some((member) => ownerOf(member) === machine) ? store.readImage(message.taskforceId, message.seq, message.imageId) : null;
              send({ k: "image", req: message.req, image: found ? { seq: message.seq, id: message.imageId, mime: found.mime, data: found.bytes.toString("base64") } : null });
            } else if (message.k === "moved") {
              const wait = channel.waits.get(message.req);
              channel.waits.delete(message.req);
              wait?.(message.result);
            }
          });
        },
        close() {
          if (!channel.open) return;
          channel.open = false;
          if (channel.timer) clearTimeout(channel.timer);
          for (const wait of channel.waits.values()) wait(null);
          channel.waits.clear();
          if (machine.channel !== channel) return;
          machine.channel = null;
          // 끊긴 사령관을 기다리느라 다른 사령관이 멈추지 않는다.
          for (const state of roomsOf(machine)) guard("taskforce_link_failed", () => deps.judging.report(state.id, new Set(state.members.filter((member) => ownerOf(member) === machine)), {}, -1));
        },
      };
    },
    dispose() {
      disposed = true;
      unsubscribe();
      for (const { channel } of machines.values()) if (channel?.timer) clearTimeout(channel.timer);
    },
  };
}
export type RoomHome = ReturnType<typeof createRoomHome>;
