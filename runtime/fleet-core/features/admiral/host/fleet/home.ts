import path from "node:path";
import { z } from "zod";
import type { AdmiralMachine } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { MachineLinks } from "../../../remote-access/host/machines.js";
import type { AdmiralQueryInbox } from "../../../commodore/host/admiral-query.js";
import type { RoomHome } from "../../../commodore/host/taskforce/fleet-home.js";
import type { ConsoleHome } from "../../../console-use/host/link.js";
import { createLedgerFile } from "../ledger-file.js";
import type {
  AdmiralCommodorePort, AdmiralCommodoreReadResult, AdmiralCommodoreRecord, AdmiralFleetLedger, AdmiralFleetPort, AdmiralForwardImage,
  AdmiralObjectiveClosingResult, AdmiralObjectiveDetail, AdmiralObjectivesPort, AdmiralTaskforceReadResult, AdmiralTaskforceRecord,
} from "../ports.js";
import { AdmiralRefusal } from "../refusal.js";
import { machineDisconnected, machineLabel } from "./mark.js";
import { clockAhead, createWire, patchedRead, readKey, type FleetCall, type HomeFrame, type MachineFrame, type MachineState } from "./wire.js";

const RETRY_MS = 5_000;
/** 옛 버전은 업데이트하기 전에는 달라지지 않는다. */
const OUTDATED_RETRY_MS = 60_000;

/** 보냈지만 답을 받기 전에 끊겼다. 닿았는지 모르므로 실패로 적지 않는다. */
export class FleetLinkLost extends AdmiralRefusal {
  constructor(machine: string) { super("machine_disconnected", { machine, next: "Report the disconnect now. Outcome unknown. Do not resend." }); }
}

interface Pending { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void; }
interface Link {
  /** 머신에 부탁해 둔 읽기. */
  reads: readonly FleetCall[];
  readonly wire: ReturnType<typeof createWire<HomeFrame, MachineFrame>>;
  readonly pending: Map<number, Pending>;
  live: boolean;
  /** 방을 아는 버전의 머신에만 있다. */
  rooms: ReturnType<RoomHome["join"]> | null;
  readonly screen: ReturnType<ConsoleHome["join"]> | null;
  /** 제독이 꺼진 동안의 연결. 콘솔 화면만 잇고 함대의 상태로는 이어지지 않은 것이다. */
  readonly screenOnly: boolean;
  greeted: boolean;
  /** 마지막으로 알린 것. 같으면 다시 보내지 않는다. */
  watched: string;
}
interface Machine {
  readonly id: string;
  name: string;
  readonly kind: AdmiralMachine["kind"];
  reachable: AdmiralMachine["state"];
  commodores: readonly AdmiralCommodoreRecord[];
  taskforces: readonly AdmiralTaskforceRecord[];
  readonly objectives: Map<string, AdmiralObjectiveDetail>;
  readonly reads: Map<string, unknown>;
  /** 방을 아는 버전으로 이어진 적이 있다. */
  rooms: boolean;
  /** 그 머신의 시계가 앞선 만큼. */
  ahead: number;
  link: Link | null;
  opening: boolean;
  retry: ReturnType<typeof setTimeout> | null;
}

/** 둘 이상이 쓰는 이름. */
const repeated = (names: readonly string[]) => {
  const seen = new Set<string>();
  return new Set(names.map((name) => name.trim()).filter((name) => seen.has(name) || !seen.add(name)));
};

const text = z.string();
const theaters = z.array(z.object({ theaterId: text, label: text }));
/** 끊긴 채 다시 켜져도 누가 어느 머신에 있는지는 안다. 기록과 질문은 담지 않는다. */
const rosterSchema = z.object({ machines: z.array(z.object({
  id: text, name: text, kind: z.enum(["ssh", "wsl"]), rooms: z.boolean().optional(),
  commodores: z.array(z.object({ commodoreId: text, alias: text.optional(), label: text, description: text.optional(), theaters })),
  taskforces: z.array(z.object({ taskforceId: text, name: text, topic: text, createdAt: z.number(), members: z.array(z.object({ commodoreId: text, label: text })) })),
})) });

export interface AdmiralFleetDeps {
  readonly dataDir: string;
  readonly machines: MachineLinks;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  /** 이 콘솔의 방을 머신의 사령관에게 잇는다. */
  readonly rooms?: Pick<RoomHome, "join" | "roster" | "forget" | "connectHolds">;
  /** 머신의 사령관이 이 콘솔의 화면을 쓰게 잇는다. 제독을 꺼도 이어진다. */
  readonly consoleUse?: ConsoleHome;
  readonly recordFailure?: (kind: string, error: unknown) => void;
}

/**
 * 제독이 보는 함대. 이 콘솔의 사령관은 원래 포트를 그대로 지나고, 다른 머신의 사령관은 그 머신이 보내 준 상태에서 읽는다.
 * 머신이 하나도 없으면 원래 포트와 다르지 않다.
 *
 * 끊기면 마지막 상태를 그대로 두고 아무 결론도 내리지 않는다. 새 일은 그 자리에서 거절한다.
 */
export function createAdmiralFleet(deps: AdmiralFleetDeps) {
  const { commodores: local, objectives: localObjectives } = deps;
  const file = createLedgerFile(path.join(deps.dataDir, "fleet-machines.json"), rosterSchema);
  const machines = new Map<string, Machine>();
  /** 물어볼 때만 받는 기록. 끊기면 비운다. */
  const loaded = new Map<string, unknown>();
  /** 갑판에서 한 말이 평소 세션에 남은 사령관. */
  const recalls = new Set<string>();
  let ledger: AdmiralFleetLedger | null = null;
  let inbox: AdmiralQueryInbox | null = null;
  let saved = "";
  let sequence = 0;
  let ledgerDue = false;
  let disposed = false;

  for (const row of file.read()?.machines ?? []) machines.set(row.id, {
    ...blank(row.id, row.name, row.kind), rooms: row.rooms === true,
    commodores: row.commodores.map((item) => ({ ...item, phase: "off", acceptsMessage: false, openAsks: [] })) as readonly AdmiralCommodoreRecord[],
    taskforces: row.taskforces.map((item) => ({ ...item, members: item.members.map((member) => ({ ...member, acceptsMessage: false })), judging: [], chainPaused: false, lastSeq: 0 })),
  });

  function blank(id: string, name: string, kind: AdmiralMachine["kind"]): Machine {
    return { id, name, kind, reachable: "off", commodores: [], taskforces: [], objectives: new Map(), reads: new Map(), rooms: false, ahead: 0, link: null, opening: false, retry: null };
  }
  /** 이름까지 같은 머신은 번호 앞자리로 가른다. */
  const ref = ({ id, kind, name }: Machine) => ({
    id, kind, name: [...machines.values()].some((other) => other.id !== id && other.kind === kind && other.name === name) ? `${name} #${id.slice(0, 4)}` : name,
  });
  const isLive = (id: string) => machines.get(id)?.link?.live === true;
  const guard = (run: () => void) => { try { run(); } catch (error) { deps.recordFailure?.("admiral_fleet_failed", error); } };

  const save = () => {
    const next = { machines: [...machines.values()].map(({ id, name, kind, rooms, commodores, taskforces }) => ({
      id, name, kind, ...(rooms ? { rooms } : {}),
      commodores: commodores.map((row) => ({ commodoreId: row.commodoreId, ...(row.alias ? { alias: row.alias } : {}), label: row.label, ...(row.description ? { description: row.description } : {}), theaters: row.theaters.map(({ theaterId, label }) => ({ theaterId, label })) })),
      taskforces: taskforces.map((row) => ({ taskforceId: row.taskforceId, name: row.name, topic: row.topic, createdAt: row.createdAt, members: row.members.map(({ commodoreId, label }) => ({ commodoreId, label })) })),
    })) };
    const key = JSON.stringify(next);
    if (key === saved || (!saved && !next.machines.length)) return;
    saved = key;
    guard(() => file.write(next));
  };

  // ── 연결 ────────────────────────────────────────────────────────────────────

  /** 그 머신의 시각을 이 콘솔의 시계로 옮긴다. 두 시계가 다르면 마무리를 기다리는 시간이 어긋난다. */
  const timed = <T>(machine: Machine, value: T): T => {
    if (!machine.ahead || !value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((item) => timed(machine, item)) as T;
    return Object.fromEntries(Object.entries(value).map(([key, child]) =>
      [key, (key === "at" || key === "updatedAt" || key === "createdAt") && typeof child === "number" ? child - machine.ahead : timed(machine, child)])) as T;
  };

  const apply = (machine: Machine, state: MachineState) => {
    if (state.commodores) {
      machine.commodores = state.commodores;
      guard(() => deps.rooms?.roster(machine.id, state.commodores!, machine.rooms));
    }
    if (state.taskforces) machine.taskforces = timed(machine, state.taskforces);
    for (const row of state.objectives?.set ?? []) machine.objectives.set(row.objectiveId, timed(machine, row));
    for (const id of state.objectives?.gone ?? []) machine.objectives.delete(id);
    for (const [key, value] of state.reads ?? []) machine.reads.set(key, timed(machine, value));
    for (const [key, patch] of state.patches ?? []) {
      const base = machine.reads.get(key);
      // 그만 보기로 한 읽기의 늦은 소식이다. 다시 보기로 하면 전체가 온다.
      if (base) machine.reads.set(key, patchedRead(base, timed(machine, patch)));
    }
    if (state.commodores || state.taskforces) save();
  };

  const tellWatch = (machine: Machine) => {
    const { link } = machine;
    if (!link || link.screenOnly || !ledger) return;
    const next = ledger.watch(machine.id);
    const key = JSON.stringify(next);
    if (key === link.watched) return;
    link.watched = key;
    link.reads = next.reads;
    const keys = new Set(next.reads.map(readKey));
    for (const old of machine.reads.keys()) if (!keys.has(old)) machine.reads.delete(old);
    link.wire.send({ t: "watch", ...next });
  };

  const lost = (machine: Machine, link: Link) => {
    if (machine.link !== link) return;
    machine.link = null;
    guard(() => link.rooms?.close());
    loaded.clear();
    for (const { reject } of link.pending.values()) reject(new FleetLinkLost(machineLabel(ref(machine))));
    link.pending.clear();
    if (disposed) return;
    guard(() => ledger?.machinesChanged());
    connect(machine);
  };

  const receive = (machine: Machine, link: Link, frame: MachineFrame) => {
    if (machine.link !== link) return;
    if (frame.t === "console") { link.screen?.receive(frame.m); return; }
    if (link.screenOnly) { if (frame.t === "hello") link.greeted = true; return; }
    if (frame.t === "hello") {
      machine.ahead = clockAhead(frame.at - Date.now());
      machine.objectives.clear();
      machine.reads.clear();
      machine.rooms = frame.rooms === true;
      apply(machine, frame.state);
      if (frame.rooms) link.rooms = deps.rooms?.join(machine.id, (m) => link.wire.send({ t: "rooms", m })) ?? null;
      link.live = true;
      guard(() => ledger?.machinesChanged());
      guard(() => ledger?.changed(machine.id, true));
    } else if (frame.t === "state") {
      apply(machine, frame.state);
      if (link.live) guard(() => ledger?.changed(machine.id, false));
    } else if (frame.t === "rooms") {
      link.rooms?.receive(frame.m);
    } else if (frame.t === "done" || frame.t === "fail") {
      const call = link.pending.get(frame.id);
      link.pending.delete(frame.id);
      if (frame.t === "done") call?.resolve(timed(machine, frame.value));
      else call?.reject(new AdmiralRefusal(frame.code));
    } else if (frame.t === "query") {
      const { commodoreId, queryId, text: said = "", code = "commodore_query_failed", tools = [] } = frame.input;
      // 이미 닫힌 질문이면 원장이 거절한다. 답을 돌려줄 자리는 없다.
      try {
        if (frame.event === "start") inbox?.start(commodoreId, queryId);
        else if (frame.event === "reply") inbox?.reply({ commodoreId, queryId, text: said, tools });
        else inbox?.failed({ commodoreId, queryId, code, tools });
      } catch { /* 늦은 답 */ }
    }
  };

  const connect = (machine: Machine) => {
    if (disposed || (!ledger && !deps.consoleUse) || machine.link || machine.opening || machine.retry || machines.get(machine.id) !== machine) return;
    if (deps.machines.list()?.find((row) => row.id === machine.id)?.state !== "on") return;
    machine.opening = true;
    const again = (ms: number) => {
      if (disposed) return;
      machine.retry = setTimeout(() => { machine.retry = null; connect(machine); }, ms);
      machine.retry.unref?.();
    };
    void deps.machines.open(machine.id).then((opened) => {
      machine.opening = false;
      if ("refused" in opened) {
        if (machine.reachable !== opened.refused) { machine.reachable = opened.refused; guard(() => ledger?.machinesChanged()); }
        return again(opened.refused === "outdated" ? OUTDATED_RETRY_MS : RETRY_MS);
      }
      if (disposed || machines.get(machine.id) !== machine) { opened.link.destroy(); return; }
      const wire = createWire<HomeFrame, MachineFrame>(opened.link, {
        frame: (frame) => receive(machine, link, frame),
        // 바로 다시 열면 같은 이유로 또 닫힐 수 있다.
        closed: () => {
          link.screen?.close();
          // 콘솔 화면만 이을 줄 모르는 옛 버전은 인사도 없이 끊는다.
          if (machine.link === link) again(link.screenOnly && !link.greeted ? OUTDATED_RETRY_MS : RETRY_MS);
          lost(machine, link);
        },
      });
      const watched = ledger?.watch(machine.id);
      const link: Link = {
        wire, pending: new Map(), live: false, rooms: null, reads: watched?.reads ?? [], watched: JSON.stringify(watched), screenOnly: !watched, greeted: false,
        screen: deps.consoleUse?.join(() => ({ id: machine.id, name: ref(machine).name }), (m) => wire.send({ t: "console", m })) ?? null,
      };
      machine.link = link;
      machine.reachable = "on";
      wire.send(watched
        ? { t: "hello", at: Date.now(), patches: true, ...(deps.rooms ? { rooms: true as const } : {}), ...(deps.consoleUse ? { console: true as const } : {}), ...watched }
        : { t: "hello", at: Date.now(), console: true });
    }).catch((error: unknown) => { machine.opening = false; deps.recordFailure?.("admiral_fleet_failed", error); again(RETRY_MS); });
  };

  /** 데스크톱이 알려 준 목록에 맞춘다. 아직 알려 주지 않았으면 기억한 것을 끊긴 채로 둔다. */
  const sync = () => {
    const listed = deps.machines.list();
    if (!listed || disposed) return;
    for (const machine of [...machines.values()]) {
      if (listed.some((row) => row.id === machine.id)) continue;
      machines.delete(machine.id);
      if (machine.retry) clearTimeout(machine.retry);
      machine.link?.wire.close();
      deps.rooms?.forget(machine.id);
    }
    for (const row of listed) {
      const machine = machines.get(row.id) ?? blank(row.id, row.name, row.kind);
      machines.set(row.id, machine);
      machine.name = row.name;
      if (row.state !== "on") machine.reachable = row.state;
      connect(machine);
    }
    save();
    guard(() => ledger?.machinesChanged());
    // 함대에서 뺀 머신의 위임은 더 기다리지 않는다.
    guard(() => ledger?.changed("", false));
  };
  const unsubscribe = deps.machines.subscribe(sync);
  for (const machine of machines.values()) deps.rooms?.roster(machine.id, machine.commodores, machine.rooms);
  // 제독이 지켜보는 방은 맡긴 일이 끝난 뒤에 옮긴다.
  deps.rooms?.connectHolds((taskforceId) => [...machines.values()].some((machine) => machine.link?.reads.some(([method, target]) => method === "readTaskforce" && target === taskforceId)));

  const call = <T>(machine: Machine, request: FleetCall, signal?: AbortSignal): Promise<T> => {
    const { link } = machine;
    if (!link?.live) return Promise.reject(machineDisconnected(ref(machine)));
    const id = ++sequence;
    return new Promise<T>((resolve, reject) => {
      link.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      signal?.addEventListener("abort", () => {
        if (!link.pending.delete(id)) return;
        link.wire.send({ t: "cancel", id });
        reject(new Error("cancelled"));
      }, { once: true });
      link.wire.send({ t: "call", id, call: request });
    });
  };

  // ── 포트 ────────────────────────────────────────────────────────────────────

  /** 이 콘솔의 것이 언제나 먼저다. 복제한 데이터로 번호가 겹친 머신의 사령관은 보이지 않는다. */
  const localIds = () => new Set(local.listCommodores().map((row) => row.commodoreId));
  const ownerOf = (key: "commodores" | "taskforces", id: string): Machine | undefined =>
    [...machines.values()].find((machine) => key === "commodores" ? machine.commodores.some((row) => row.commodoreId === id) : machine.taskforces.some((row) => row.taskforceId === id));
  const commodoreOwner = (id: string) => {
    const machine = ownerOf("commodores", id);
    return machine && !localIds().has(id) ? machine : undefined;
  };
  const taskforceOwner = (id: string) => {
    const machine = ownerOf("taskforces", id);
    return machine && !local.listTaskforces?.().some((row) => row.taskforceId === id) ? machine : undefined;
  };
  const encoded = (images: readonly AdmiralForwardImage[] | undefined) => images?.map((row) => ({ ...row, bytes: Buffer.from(row.bytes).toString("base64") }));

  const readCommodore: AdmiralCommodorePort["readCommodore"] = (commodoreId, options = {}) => {
    const machine = commodoreOwner(commodoreId);
    if (!machine) return local.readCommodore(commodoreId, options);
    const { stateOnly, ...asked } = options;
    const found = (machine.reads.get(readKey(["readCommodore", commodoreId, asked])) ?? loaded.get(readKey(["readCommodore", commodoreId, asked]))) as AdmiralCommodoreReadResult | null | undefined;
    if (found) return stateOnly ? { ...found, entries: [] } : found;
    const row = machine.commodores.find((item) => item.commodoreId === commodoreId)!;
    return {
      commodoreId, alias: row.label, ...(row.description ? { description: row.description } : {}), phase: row.phase, step: row.step ?? null,
      acceptsMessage: machine.link?.live === true && row.acceptsMessage, openAsks: row.openAsks, entries: [], theaters: row.theaters,
    };
  };
  const readTaskforce: NonNullable<AdmiralCommodorePort["readTaskforce"]> = (taskforceId, options = {}) => {
    const machine = taskforceOwner(taskforceId);
    if (!machine) return local.readTaskforce?.(taskforceId, options) ?? null;
    const key = readKey(["readTaskforce", taskforceId, { limit: 200 }]);
    const found = (machine.reads.get(key) ?? loaded.get(key)) as AdmiralTaskforceReadResult | null | undefined;
    if (!found) return null;
    const entries = options.stateOnly ? [] : found.entries.slice(-Math.min(Math.max(options.limit ?? 60, 1), 200)).filter((entry) => entry.seq > (options.afterSeq ?? 0));
    return { ...found, entries };
  };

  const fleet: AdmiralFleetPort = {
    machines: () => [...machines.values()].map((machine) => ({ ...ref(machine), state: machine.link?.live ? "on" : machine.reachable === "outdated" ? "outdated" : "off" })),
    isLive,
    isReadable(item) {
      if (!item.machine) {
        // 이 콘솔의 방에서 맡은 일이 끊긴 머신의 목표로 이어졌으면, 그 목표는 없는 것이 아니라 모르는 것이다.
        return item.targetKind !== "taskforce" || !item.objectives?.some((row) => {
          const owner = row.commodoreId && commodoreOwner(row.commodoreId);
          return owner && !owner.link?.live;
        });
      }
      const machine = machines.get(item.machine.id);
      // 목록을 아직 모르면 뺀 것이 아니라 끊긴 것이다.
      if (!machine) return deps.machines.list() !== null;
      if (!machine.link?.live) return false;
      // 방금 전달돼 아직 부탁하지 않았거나 값이 오지 않은 기록은 없는 것이 아니라 모르는 것이다.
      const read = machine.link.reads.find(([method, target, options]) => item.targetKind === "taskforce"
        ? method === "readTaskforce" && target === item.taskforceId
        : method === "readCommodore" && (options as { readonly delegationId?: string }).delegationId === item.id);
      return read !== undefined && machine.reads.has(readKey(read));
    },
    async load(method, id, options = {}) {
      const machine = method === "readCommodore" ? commodoreOwner(id) : taskforceOwner(id);
      if (!machine) return;
      const { stateOnly: _stateOnly, ...asked } = options as { readonly stateOnly?: boolean };
      const request: FleetCall = [method, id, method === "readTaskforce" ? { limit: 200 } : asked];
      const value = await call(machine, request);
      if (loaded.size >= 50) loaded.clear();
      loaded.set(readKey(request), value);
    },
    ledgerChanged() {
      if (ledgerDue || disposed || !machines.size) return;
      ledgerDue = true;
      queueMicrotask(() => { ledgerDue = false; if (!disposed) guard(() => { for (const machine of machines.values()) tellWatch(machine); }); });
    },
    connect(next) {
      ledger = next;
      for (const machine of machines.values()) {
        const { link } = machine;
        if (!link?.screenOnly) continue;
        machine.link = null;
        link.wire.close();
      }
      sync();
      return () => { if (ledger === next) ledger = null; };
    },
  };

  const commodores: AdmiralCommodorePort = {
    ...local,
    fleet,
    listCommodores() {
      if (!machines.size) return local.listCommodores();
      const own = local.listCommodores();
      const seen = new Set(own.map((row) => row.commodoreId));
      const others = [...machines.values()].flatMap((machine) => machine.commodores.filter((row) => !seen.has(row.commodoreId) && seen.add(row.commodoreId)).map((row) => ({
        ...row, machine: ref(machine), ...(machine.link?.live ? {} : { phase: "off" as const, step: null, acceptsMessage: false }),
      })));
      const shared = repeated([...own, ...others].map((row) => row.label));
      return [...own, ...others.map((row) => shared.has(row.label.trim()) ? { ...row, label: `${row.label} (${machineLabel(row.machine)})`, plainLabel: row.label } : row)];
    },
    listTaskforces() {
      const own = local.listTaskforces?.() ?? [];
      if (!machines.size) return own;
      const seen = new Set(own.map((row) => row.taskforceId));
      const others = [...machines.values()].flatMap((machine) => machine.taskforces.filter((row) => !seen.has(row.taskforceId) && seen.add(row.taskforceId)).map((row) => ({ ...row, machine: ref(machine) })));
      const shared = repeated([...own, ...others].map((row) => row.name));
      return [...own, ...others.map((row) => shared.has(row.name.trim()) ? { ...row, name: `${row.name} (${machineLabel(row.machine)})`, plainName: row.name } : row)];
    },
    readCommodore,
    readTaskforce,
    readObjectiveClosing(commodoreId, objectiveIds, options) {
      const none: AdmiralObjectiveClosingResult = { replies: {}, settled: [] };
      const machine = commodoreOwner(commodoreId);
      if (!machine) return local.readObjectiveClosing?.(commodoreId, objectiveIds, options) ?? none;
      const wanted = new Set(objectiveIds);
      // 지켜보는 읽기는 이어진 목표를 모두 담는다. 부르는 쪽은 그중 끝난 것만 묻는다.
      for (const [key, value] of machine.reads) {
        const [method, target, given] = JSON.parse(key) as [string, string, { readonly delegationId?: string } | undefined];
        if (method !== "readObjectiveClosing" || target !== commodoreId || given?.delegationId !== options?.delegationId || !value) continue;
        const { replies, settled } = value as AdmiralObjectiveClosingResult;
        return { replies: Object.fromEntries(Object.entries(replies).filter(([id]) => wanted.has(id))), settled: settled.filter((id) => wanted.has(id)) };
      }
      return none;
    },
    dispatchToCommodore(commodoreId, body, delegationId, images) {
      const machine = commodoreOwner(commodoreId);
      return machine ? call(machine, ["dispatchToCommodore", commodoreId, body, delegationId, encoded(images)]) : local.dispatchToCommodore(commodoreId, body, delegationId, images);
    },
    dispatchToTaskforce(taskforceId, body, delegationId, mentions, images) {
      const machine = taskforceOwner(taskforceId);
      if (machine) return call(machine, ["dispatchToTaskforce", taskforceId, body, delegationId, mentions, encoded(images)]);
      if (!local.dispatchToTaskforce) throw new AdmiralRefusal("taskforce_unavailable");
      return local.dispatchToTaskforce(taskforceId, body, delegationId, mentions, images);
    },
    postToTaskforce(taskforceId, body, options) {
      const machine = taskforceOwner(taskforceId);
      if (machine) return call(machine, ["postToTaskforce", taskforceId, body, options]);
      if (!local.postToTaskforce) throw new AdmiralRefusal("taskforce_unavailable");
      return local.postToTaskforce(taskforceId, body, options);
    },
    answerCommodoreAsk(commodoreId, askId, answers) {
      const machine = commodoreOwner(commodoreId);
      return machine ? call(machine, ["answerCommodoreAsk", commodoreId, askId, answers]) : local.answerCommodoreAsk(commodoreId, askId, answers);
    },
    recallDelegation(commodoreId, delegationId, messageSeq) {
      const machine = commodoreOwner(commodoreId);
      return machine ? call(machine, ["recallDelegation", commodoreId, delegationId, messageSeq]) : local.recallDelegation?.(commodoreId, delegationId, messageSeq) ?? "none";
    },
    connectQueryInbox(next) {
      inbox = next;
      const release = local.connectQueryInbox?.(next);
      return () => { if (inbox === next) inbox = null; release?.(); };
    },
    deliveredSeq: (target, delegationId) => ("taskforceId" in target ? taskforceOwner(target.taskforceId) : commodoreOwner(target.commodoreId)) ? null : local.deliveredSeq?.(target, delegationId) ?? null,
    refreshAskRoutes(commodoreId) { if (!commodoreOwner(commodoreId)) local.refreshAskRoutes?.(commodoreId); },
    leaveDeck(planId) {
      local.leaveDeck?.(planId);
      for (const key of recalls) if (key.startsWith(`${planId}:`)) recalls.delete(key);
      for (const machine of machines.values()) if (machine.link?.live) void call(machine, ["leaveDeck", planId]).catch(() => undefined);
    },
    recallsDeck: (commodoreId, planId) => recalls.has(`${planId}:${commodoreId}`) || local.recallsDeck?.(commodoreId, planId) === true,
    cancelAsk(commodoreId, queryId) {
      const machine = commodoreOwner(commodoreId);
      if (machine) void call(machine, ["cancelAsk", commodoreId, queryId]).catch(() => undefined);
      else local.cancelAsk?.(commodoreId, queryId);
    },
    ...(local.askCommodore ? { askCommodore: ((commodoreId, query) => {
      const machine = commodoreOwner(commodoreId);
      if (!machine) return local.askCommodore!(commodoreId, query);
      if (!machine.link?.live) throw machineDisconnected(ref(machine));
      void call(machine, ["askCommodore", commodoreId, query]).catch((error: unknown) => {
        // 닿은 뒤에 끊긴 질문은 그 머신에서 답하고 있다. 기한까지 기다린다.
        if (!(error instanceof FleetLinkLost)) inbox?.failed({ commodoreId, queryId: query.queryId, code: error instanceof Error ? error.message : "commodore_query_failed", tools: [] });
      });
      return { commodoreId, commodoreAlias: commodores.listCommodores().find((row) => row.commodoreId === commodoreId)!.label };
    }) satisfies AdmiralCommodorePort["askCommodore"] } : {}),
    ...(local.speakOnDeck ? { speakOnDeck: (async (commodoreId, turn, signal) => {
      const machine = commodoreOwner(commodoreId);
      if (!machine) return local.speakOnDeck!(commodoreId, turn, signal);
      const { said, recalls: kept } = await call<{ readonly said: string; readonly recalls: boolean }>(machine, ["speakOnDeck", commodoreId, turn], signal);
      if (kept) recalls.add(`${turn.planId}:${commodoreId}`);
      return said;
    }) satisfies AdmiralCommodorePort["speakOnDeck"] } : {}),
  };

  const objectives: AdmiralObjectivesPort = {
    listObjectives(commodoreId) {
      const own = localObjectives.listObjectives(commodoreId);
      if (!machines.size) return own;
      const seen = localIds();
      const others = [...machines.values()].flatMap((machine) => [...machine.objectives.values()].filter((row) => (!commodoreId || row.commodoreId === commodoreId) && !seen.has(row.commodoreId)));
      return others.length ? [...own, ...others].sort((a, b) => b.updatedAt - a.updatedAt) : own;
    },
  };

  return {
    commodores,
    objectives,
    dispose() {
      disposed = true;
      unsubscribe();
      for (const machine of machines.values()) {
        if (machine.retry) clearTimeout(machine.retry);
        machine.link?.wire.close();
      }
    },
  };
}
