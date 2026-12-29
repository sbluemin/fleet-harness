import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CONSOLE_DATA_DIRECTORIES, CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import { z } from "zod";
import type { TaskforceEvent, TaskforceLedgerEntry, TaskforceState, TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { TaskforceStoreError } from "../errors.js";
import { writeFileAtomic } from "../store.js";
import { MOVE_CHUNK, MOVE_IMAGE, MOVE_LEDGER, type HomeRoomMessage, type MachineRoomMessage, type MoveAnswer, type RoomChannel, type RoomImage, type RoomJudgings, type RoomLeave, type RoomOp } from "./fleet-link.js";
import { ledgerPage, pendingEntries, taskforceSummary, type TaskforceAppendInput, type TaskforceStore } from "./store.js";

/** 이어지면 보낼 말. 아직 번호가 없다. */
export interface QueuedPost { readonly queued: true; readonly after: string; }
export type RoomPosted = { readonly entry: { readonly seq: number } } | QueuedPost;

/** 사령관 실행기와 도구가 읽고 쓰는 방 전부. 이 콘솔의 방과, 함대 콘솔에 있는 방의 사본이다. */
export interface MemberTaskforces extends Pick<TaskforceStore, "list" | "read" | "readLedger" | "pending" | "readImage" | "advanceReadSeq" | "saveJudging" | "subscribe"> {
  append(taskforceId: string, input: TaskforceAppendInput): RoomPosted | Promise<RoomPosted>;
  appendActions(taskforceId: string, commodoreId: string, input: Parameters<TaskforceStore["appendActions"]>[2] & { readonly after?: string }): void;
  /** 함대 콘솔에 있는 방. */
  isFar(taskforceId: string): boolean;
  /** 이 사령관이 든 방 중에 지금 읽을 수 없는 것이 있으면 던진다. 없는 방과 닿지 못하는 방은 다르다. */
  assertReachable(commodoreId: string, taskforceId?: string): void;
  /** 이 콘솔에 없는 그림을 곧 동기로 읽을 수 있게 받아 둔다. */
  fetchImages(imageIds: readonly string[]): Promise<void>;
}

export interface RoomMachineDeps {
  readonly local: TaskforceStore;
  readonly consoleDataDir: string;
  readonly isLocal: (commodoreId: string) => boolean;
  /** 이 방의 말을 읽고 답하는 중인 사령관이 있다. */
  readonly isBusy: (taskforceId: string) => boolean;
  readonly judging: {
    /** 이 콘솔에 사는 성원의 판단. */
    readonly read: (taskforceId: string, members: ReadonlySet<string>) => RoomJudgings;
    /** 다른 콘솔에 사는 성원의 판단. */
    readonly peers: (taskforceId: string, judging: RoomJudgings) => void;
  };
  /** 처음 받은 방에 아직 읽지 않은 말이 있을 수 있다. */
  readonly requeue: (commodoreIds: readonly string[]) => void;
  readonly recordFailure?: (kind: string, error: unknown) => void;
}

const id = z.string().min(1).max(200);
const opSchema = z.object({ id, kind: z.enum(["post", "actions", "read", "leave"]), commodoreId: id }).loose();
/** 답을 받지 못한 부탁과, 끊긴 채 다시 켜져도 알아야 하는 것. 방의 내용은 두지 않는다. */
const fileSchema = z.object({
  /** 마지막으로 이어진 함대 콘솔이 방을 맡는다. */
  fleet: z.boolean(),
  known: z.array(z.object({ id, members: z.array(id) })),
  ops: z.array(opSchema),
  /** 넘겼지만 받았다는 말을 듣지 못한 방. */
  sealed: z.array(id),
});

interface Room {
  state: TaskforceState;
  names: Readonly<Record<string, string>>;
  entries: TaskforceLedgerEntry[];
  readonly images: Map<string, RoomImage>;
  /** 나눠 오는 중이라 아직 보이지 않는다. */
  whole: boolean;
  /** 나눠 온 줄 중에서 아직 알리지 않은 것. */
  fresh: TaskforceLedgerEntry[];
}

/** 옛 방을 옮기는 머신인가. "이전"을 고른 머신의 자료는 `fleets/<함대 ID>/console`에 있다. */
export const isFleetDirectory = (consoleDataDir: string): boolean => /[\\/]fleets[\\/][^\\/]+[\\/]console[\\/]?$/u.test(consoleDataDir);

/**
 * 함대 콘솔의 방을 이 콘솔의 사령관이 자기 방처럼 읽고 쓰게 한다.
 *
 * 사본은 메모리에만 있다. 끊긴 동안 한 말과 읽은 자리는 작은 파일에 적어 두었다가 이어지면 차례대로 보낸다.
 * 함대에 든 적이 없는 콘솔에서는 이 콘솔의 저장소를 그대로 지나는 것과 다르지 않다.
 */
export function createRoomMachine(deps: RoomMachineDeps) {
  const { local } = deps;
  const file = path.join(deps.consoleDataDir, CONSOLE_DATA_FILES.taskforceFleet);
  const archive = path.join(deps.consoleDataDir, CONSOLE_DATA_DIRECTORIES.taskforceMoved);
  const moves = isFleetDirectory(deps.consoleDataDir);
  const rooms = new Map<string, Room>();
  const listeners = new Set<(event: TaskforceEvent) => void>();
  const posts = new Map<string, (result: RoomPosted | Error) => void>();
  const images = new Map<number, () => void>();
  /** 보고한 판단. 같으면 다시 보내지 않는다. */
  const reported = new Map<string, string>();
  let saved = read();
  let ops = saved.ops as unknown as readonly (RoomOp | RoomLeave)[];
  let send: ((message: MachineRoomMessage) => void) | null = null;
  let requests = 0;

  function read(): z.output<typeof fileSchema> {
    try { return fileSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        deps.recordFailure?.("taskforce_outbox_unreadable", error);
        try { fs.renameSync(file, `${file}.broken-${Date.now()}`); } catch { /* 다음 저장이 덮는다 */ }
      }
      return { fleet: false, known: [], ops: [], sealed: [] };
    }
  }
  const save = (next: Partial<z.output<typeof fileSchema>> = {}) => {
    const value = { ...saved, ...next, ops: ops as unknown as z.output<typeof opSchema>[] };
    if (JSON.stringify(value) === JSON.stringify(saved)) return;
    writeFileAtomic(file, JSON.stringify(value));
    saved = value;
  };

  const roomOf = (taskforceId: string): Room | undefined => { const room = rooms.get(taskforceId); return room?.whole ? room : undefined; };
  const mine = (state: TaskforceState) => state.members.filter(deps.isLocal);
  /** 보내지 못한 읽은 자리까지 읽은 것이다. */
  const readThrough = (state: TaskforceState): TaskforceState => {
    const waiting = ops.filter((op): op is RoomOp & { kind: "read" } => op.kind === "read" && op.taskforceId === state.id && state.members.includes(op.commodoreId));
    if (!waiting.length) return state;
    const readSeq = { ...state.readSeq };
    for (const op of waiting) readSeq[op.commodoreId] = Math.max(readSeq[op.commodoreId] ?? 0, Math.min(op.through, state.lastSeq));
    return { ...state, readSeq };
  };
  const tell = (event: TaskforceEvent) => {
    for (const listener of listeners) try { listener(event); } catch (error) { deps.recordFailure?.("taskforce_event_failed", error); }
  };
  const ask = (op: RoomOp | RoomLeave) => {
    // 읽은 자리는 마지막 것만 남는다.
    ops = [...ops.filter((row) => !(op.kind === "read" && row.kind === "read" && row.taskforceId === op.taskforceId && row.commodoreId === op.commodoreId)), op];
    save();
    send?.({ k: "op", op });
  };
  const settle = (opId: string) => {
    const op = ops.find((row) => row.id === opId);
    if (!op) return undefined;
    ops = ops.filter((row) => row !== op);
    save();
    return op;
  };

  const report = (taskforceId: string) => {
    const room = roomOf(taskforceId);
    if (!room || !send) return;
    const judging = deps.judging.read(taskforceId, new Set(mine(room.state)));
    const known = room.entries.at(-1)?.seq ?? 0;
    const key = JSON.stringify([known, judging]);
    if (reported.get(taskforceId) === key) return;
    reported.set(taskforceId, key);
    send({ k: "judging", taskforceId, known, judging });
  };

  const drop = (taskforceId: string) => {
    if (!rooms.delete(taskforceId)) return;
    reported.delete(taskforceId);
    tell({ op: "taskforce-removed", taskforceId });
  };

  const receiveRoom = (message: Extract<HomeRoomMessage, { k: "room" }>) => {
    const before = rooms.get(message.state.id);
    // 받은 데가 이어지지 않으면 처음부터 다시 받는다.
    if ((before?.entries.at(-1)?.seq ?? 0) < message.from) throw new Error("taskforce_gap");
    const room: Room = before ?? { state: message.state, names: {}, entries: [], images: new Map(), whole: false, fresh: [] };
    rooms.set(message.state.id, room);
    for (const image of message.images ?? []) room.images.set(`${image.seq}/${image.id}`, image);
    const last = room.entries.at(-1)?.seq ?? 0;
    const received = message.entries.filter((entry) => entry.seq > last);
    room.entries.push(...received);
    room.fresh.push(...received);
    if (message.more) return;
    const fresh = room.fresh;
    room.fresh = [];
    const first = !room.whole;
    const members = room.state.members;
    room.state = readThrough(message.state);
    room.names = { ...room.names, ...message.names };
    room.whole = true;
    // 모두 읽은 그림은 놓는다. 다시 쓰려면 그때 받는다.
    const read = Math.min(...mine(room.state).map((member) => room.state.readSeq[member] ?? 0));
    const kept = new Set(room.entries.filter((entry) => entry.seq > read).flatMap((entry) => [entry.seq, entry.replyTo ?? 0]));
    for (const [key, image] of room.images) if (!kept.has(image.seq)) room.images.delete(key);
    deps.judging.peers(room.state.id, message.judging);
    const change = first ? "created" as const
      : room.state.members.some((member) => !members.includes(member)) ? "member-added" as const
      : members.some((member) => !room.state.members.includes(member)) ? "member-removed" as const : "updated" as const;
    tell({ op: "taskforce-state", taskforceId: room.state.id, state: room.state, change });
    if (!first) for (const entry of fresh) tell({ op: "taskforce-ledger", taskforceId: room.state.id, entry });
    remember();
    if (first) deps.requeue(mine(room.state));
    report(room.state.id);
  };
  const remember = () => {
    const known = [...rooms.values()].filter((room) => room.whole).map((room) => ({ id: room.state.id, members: mine(room.state) }));
    save({ known: [...known, ...saved.known.filter((row) => saved.sealed.includes(row.id) && !rooms.has(row.id))] });
  };

  // ── 옛 방 넘기기 ─────────────────────────────────────────────────────────────

  const movable = (): readonly string[] => moves ? local.availableTaskforces() : [];
  const sealedDir = (taskforceId: string) => path.join(archive, taskforceId);
  /** 방 폴더 안에 실제로 있는 파일만. 링크로 바뀐 폴더를 따라 다른 방의 그림을 넘기지 않는다. */
  const isContained = (dir: string, file: string): boolean => {
    try {
      const target = path.join(fs.realpathSync.native(dir), file);
      return fs.realpathSync.native(target) === target && fs.lstatSync(target).isFile();
    } catch { return false; }
  };
  const filesOf = (dir: string) => {
    const found: { path: string; size: number }[] = [];
    let seqs: string[] = [];
    try { seqs = fs.readdirSync(path.join(dir, "images")); } catch { /* 그림이 없는 방 */ }
    for (const seq of seqs) {
      let names: string[] = [];
      try { if (fs.lstatSync(path.join(dir, "images", seq)).isDirectory()) names = fs.readdirSync(path.join(dir, "images", seq)); } catch { continue; }
      for (const name of names) {
        const file = `images/${seq}/${name}`;
        if (!MOVE_IMAGE.test(file)) continue;
        if (isContained(dir, file)) found.push({ path: file, size: fs.lstatSync(path.join(dir, file)).size });
      }
    }
    return found;
  };
  const ledgerOf = (dir: string): Buffer => {
    return isContained(dir, MOVE_LEDGER) ? fs.readFileSync(path.join(dir, MOVE_LEDGER)) : Buffer.alloc(0);
  };
  const moveStep = (message: Extract<HomeRoomMessage, { k: "move" }>): MoveAnswer => {
    const { taskforceId } = message;
    const sealed = saved.sealed.includes(taskforceId);
    if (message.act === "done") {
      save({ sealed: saved.sealed.filter((row) => row !== taskforceId) });
      return { ok: true };
    }
    if (!sealed && !movable().includes(taskforceId)) return { gone: true };
    const dir = sealed ? sealedDir(taskforceId) : path.join(deps.consoleDataDir, CONSOLE_DATA_DIRECTORIES.taskforce, taskforceId);
    if (message.act === "open") return { size: ledgerOf(dir).byteLength, files: filesOf(dir) };
    if (message.act === "file") {
      if ((message.path !== MOVE_LEDGER && !MOVE_IMAGE.test(message.path)) || !isContained(dir, message.path)) throw new Error("invalid_request");
      const target = path.join(dir, message.path);
      const fd = fs.openSync(target, "r");
      try {
        const bytes = Buffer.alloc(MOVE_CHUNK);
        return { data: bytes.subarray(0, fs.readSync(fd, bytes, 0, MOVE_CHUNK, message.offset)).toString("base64") };
      } finally { fs.closeSync(fd); }
    }
    // 여기부터 이름을 바꿀 때까지 한 번에 돈다. 그 전에 쓴 말은 복사에 들어 있고, 그 뒤의 말은 옮겨졌다는 답을 받는다.
    if (!sealed && deps.isBusy(taskforceId)) return { busy: true };
    const ledger = ledgerOf(dir);
    if (ledger.byteLength !== message.size || createHash("sha256").update(ledger).digest("hex") !== message.sha || filesOf(dir).length !== message.files) return { changed: true };
    const state = sealed
      ? JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")) as TaskforceState
      : { ...local.read(taskforceId)! };
    // 판단 중 표시는 실행기의 것이라 새 방에서 다시 선다.
    const answer = { state: { ...state, ...(state.judging ? { judging: { judging: [], outcomes: state.judging.outcomes, at: state.judging.at } } : {}) } };
    if (!sealed) {
      fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
      if (fs.existsSync(sealedDir(taskforceId))) fs.renameSync(sealedDir(taskforceId), `${sealedDir(taskforceId)}.${Date.now()}`);
      // 넘긴다고 먼저 적는다. 적고 나서 옮기기 전에 꺼지면 켤 때 되돌린다.
      save({ sealed: [...saved.sealed, taskforceId], known: [...saved.known, { id: taskforceId, members: mine(state) }] });
      local.release(taskforceId, sealedDir(taskforceId));
    }
    return answer;
  };
  /** 적기만 하고 옮기지 못한 방은 아직 이 콘솔의 방이다. */
  if (saved.sealed.length) save({ sealed: saved.sealed.filter((row) => fs.existsSync(sealedDir(row))) });

  const away = (taskforceId: string): boolean => !roomOf(taskforceId) && (saved.sealed.includes(taskforceId) || saved.known.some((row) => row.id === taskforceId)) && local.read(taskforceId) === null;

  // ── 이 콘솔의 방과 합친 것 ───────────────────────────────────────────────────

  const taskforces: MemberTaskforces = {
    isFar: (taskforceId) => rooms.has(taskforceId) || away(taskforceId),
    list() {
      const own = local.list();
      const far = [...rooms.values()].filter((room) => room.whole).map((room): TaskforceSummary => taskforceSummary(room.state, room.entries.at(-1) ?? null));
      return far.length ? [...own, ...far] : own;
    },
    read: (taskforceId) => roomOf(taskforceId)?.state ?? local.read(taskforceId),
    readLedger(taskforceId, options) {
      const room = roomOf(taskforceId);
      return room ? ledgerPage(room.entries, options) : local.readLedger(taskforceId, options);
    },
    pending(taskforceId, commodoreId) {
      const room = roomOf(taskforceId);
      return room ? pendingEntries(room.state, room.entries, commodoreId) : local.pending(taskforceId, commodoreId);
    },
    readImage(taskforceId, seq, imageId) {
      const room = roomOf(taskforceId);
      if (!room) return local.readImage(taskforceId, seq, imageId);
      const image = room.images.get(`${seq}/${imageId}`);
      return image ? { bytes: Buffer.from(image.data, "base64"), mime: image.mime, name: `${imageId}.${image.mime === "image/jpeg" ? "jpg" : image.mime.slice("image/".length)}` } : null;
    },
    async fetchImages(imageIds) {
      const wanted = new Set(imageIds);
      const found = [...rooms.values()].filter((room) => room.whole).flatMap((room) => room.entries.flatMap((entry) =>
        (entry.images ?? []).filter((image) => wanted.has(image.id) && !room.images.has(`${entry.seq}/${image.id}`)).map((image) => ({ room, seq: entry.seq, imageId: image.id }))));
      await Promise.all(found.map(({ room, seq, imageId }) => new Promise<void>((resolve) => {
        if (!send) return resolve();
        const req = ++requests;
        images.set(req, resolve);
        send({ k: "image", req, taskforceId: room.state.id, seq, imageId });
      })));
    },
    append(taskforceId, input) {
      const room = roomOf(taskforceId);
      if (!room && !away(taskforceId)) return local.append(taskforceId, input);
      const { speaker, text, mentions = [], replyTo, respondingTo } = input;
      if (speaker.kind !== "commodore") throw new TaskforceStoreError("invalid_request");
      if (room && !room.state.members.includes(speaker.commodoreId)) throw new TaskforceStoreError("invalid_request");
      const op: RoomOp = { id: randomUUID(), kind: "post", taskforceId, commodoreId: speaker.commodoreId, post: {
        text, mentions, ...(replyTo !== undefined ? { replyTo } : {}), ...(respondingTo !== undefined ? { respondingTo } : {}),
      } };
      if (!send) { ask(op); return { queued: true, after: op.id }; }
      return new Promise((resolve, reject) => {
        posts.set(op.id, (result) => result instanceof Error ? reject(result) : resolve(result));
        ask(op);
      });
    },
    advanceReadSeq(taskforceId, commodoreId, through) {
      const room = roomOf(taskforceId);
      if (!room) return local.advanceReadSeq(taskforceId, commodoreId, through);
      const next = Math.min(Math.floor(through), room.state.lastSeq);
      if (next > (room.state.readSeq[commodoreId] ?? 0)) {
        room.state = { ...room.state, readSeq: { ...room.state.readSeq, [commodoreId]: next } };
        ask({ id: randomUUID(), kind: "read", taskforceId, commodoreId, through: next });
      }
      return room.state;
    },
    appendActions(taskforceId, commodoreId, { actions, replyTo, after }) {
      if (!roomOf(taskforceId) && !away(taskforceId)) { local.appendActions(taskforceId, commodoreId, { actions, replyTo }); return; }
      ask({ id: randomUUID(), kind: "actions", taskforceId, commodoreId, actions, ...(after ? { after } : { replyTo }) });
    },
    saveJudging(taskforceId, snapshot) {
      const room = roomOf(taskforceId);
      if (!room) return local.saveJudging(taskforceId, snapshot);
      const { judging, reviewing, outcomes, at } = snapshot;
      room.state = { ...room.state, judging: { judging: [...judging], ...(reviewing ? { reviewing: [...reviewing] } : {}), outcomes: { ...outcomes }, at } };
      report(taskforceId);
      return room.state;
    },
    assertReachable(commodoreId, taskforceId) {
      if (taskforceId !== undefined ? away(taskforceId) : saved.known.some((row) => row.members.includes(commodoreId) && away(row.id))) throw new TaskforceStoreError("taskforce_unavailable");
    },
    subscribe(listener) {
      listeners.add(listener);
      const off = local.subscribe(listener);
      return () => { listeners.delete(listener); off(); };
    },
  };

  const offLocal = local.subscribe((event) => {
    if (moves && send && event.op === "taskforce-state" && event.change === "created") send({ k: "moving", ids: movable() });
  });

  return {
    taskforces,
    /** 다른 머신에 사는 동료의 이름. */
    nameOf(commodoreId: string): string | undefined {
      for (const room of rooms.values()) if (room.names[commodoreId]) return room.names[commodoreId];
      return undefined;
    },
    /** 함대에 든 머신이다. 새 방은 함대 콘솔에서 만든다. */
    createsAtFleet: () => moves && saved.fleet,
    /** 함대 콘솔로 넘긴 방. */
    isMoved: (taskforceId: string) => away(taskforceId) || rooms.has(taskforceId) || (moves && local.read(taskforceId) === null && fs.existsSync(sealedDir(path.basename(taskforceId)))),
    /** 사령관이 지워졌다. */
    leave(commodoreId: string) {
      if (rooms.size || saved.known.some((row) => row.members.includes(commodoreId))) ask({ id: randomUUID(), kind: "leave", commodoreId });
    },
    /** 이어진 함대 콘솔이 방을 모르면 `null`이다. */
    join(next: ((message: MachineRoomMessage) => void) | null): RoomChannel<HomeRoomMessage> | null {
      save({ fleet: next !== null });
      if (!next) { for (const taskforceId of [...rooms.keys()]) drop(taskforceId); return null; }
      send = next;
      reported.clear();
      for (const [taskforceId, room] of rooms) if (!room.whole) rooms.delete(taskforceId);
      next({
        k: "hello", have: Object.fromEntries([...rooms].map(([taskforceId, room]) => [taskforceId, room.entries.at(-1)?.seq ?? 0])),
        moving: movable(), sealed: saved.sealed,
      });
      for (const op of ops) next({ k: "op", op });
      let open = true;
      return {
        receive(message) {
          if (!open) return;
          if (message.k === "room") receiveRoom(message);
          else if (message.k === "rooms") {
            for (const taskforceId of [...rooms.keys()]) if (!message.ids.includes(taskforceId)) drop(taskforceId);
            remember();
          } else if (message.k === "done") {
            settle(message.id);
            const wait = posts.get(message.id);
            posts.delete(message.id);
            if (message.seq !== undefined) wait?.({ entry: { seq: message.seq } });
          } else if (message.k === "refused") {
            const op = settle(message.id);
            const wait = posts.get(message.id);
            posts.delete(message.id);
            // 말한 사령관이 듣고 있으면 그 자리에서 알린다. 나중에 보낸 말은 돌려줄 자리가 없다.
            if (wait) wait(new TaskforceStoreError(message.code));
            else if (op?.kind === "post") deps.recordFailure?.("taskforce_queued_refused", new Error(`${message.code} ${op.taskforceId} ${op.commodoreId}`));
          } else if (message.k === "image") {
            if (message.image) for (const room of rooms.values()) if (room.entries.some((entry) => entry.seq === message.image!.seq && entry.images?.some((image) => image.id === message.image!.id))) room.images.set(`${message.image.seq}/${message.image.id}`, message.image);
            images.get(message.req)?.();
            images.delete(message.req);
          } else if (message.k === "move") {
            let result: MoveAnswer;
            try { result = moveStep(message); } catch (error) { deps.recordFailure?.("taskforce_move_failed", error); result = { busy: true }; }
            next({ k: "moved", req: message.req, result });
          }
        },
        close() {
          if (!open) return;
          open = false;
          if (send !== next) return;
          send = null;
          for (const [opId, resolve] of posts) resolve({ queued: true, after: opId });
          posts.clear();
          for (const resolve of images.values()) resolve();
          images.clear();
        },
      };
    },
    dispose: offLocal,
  };
}
export type RoomMachine = ReturnType<typeof createRoomMachine>;
