import type http from "node:http";
import type { Socket } from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { z } from "zod";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import { COMMODORE_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { OBJECTIVE_CHANNEL } from "@fleet-console/protocol/features/objectives/shared/types";
import { FLEET_LINK_PROTOCOL } from "@fleet-console/protocol/remote/machines";
import { QUESTION_TTL_MS } from "../commodore-questions.js";
import { createLedgerFile } from "../ledger-file.js";
import type { AdmiralCommodorePort, AdmiralObjectivesPort } from "../ports.js";
import type { RoomMachine } from "../../../commodore/host/taskforce/fleet-machine.js";
import type { ConsoleMachine } from "../../../console-use/host/link.js";
import { routeDelegation, type DelegationRouteRow } from "./routes.js";
import { clockAhead, createWire, readKey, readPatch, sentRead, type FleetCall, type HomeFrame, type MachineFrame, type MachineState, type ReadPatch, type SentRead } from "./wire.js";

/** 이어진 사건을 한 번에 읽는다. 말이 흐르는 동안에도 이보다 늦지 않는다. */
const SETTLE_MS = 120;
/** 끊긴 동안 받은 질문의 답. 본체의 질문 수보다 넉넉하다. */
const MAX_HELD_REPLIES = 32;

const id = z.string().min(1).max(200);
const routeRow = z.object({ id, commodoreId: id, taskId: id, objectiveIds: z.array(id), live: z.boolean() });
const image = z.object({ id: z.string(), mime: z.string(), bytes: z.string() }).loose();
const options = z.record(z.string(), z.unknown()).optional();

export interface FleetServeDeps {
  readonly dataDir: string;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
  readonly events: Pick<EventPort, "subscribe">;
  /** 함대 콘솔의 방에 이 콘솔의 사령관을 잇는다. */
  readonly rooms?: Pick<RoomMachine, "join">;
  /** 이 콘솔의 사령관이 함대 콘솔의 화면을 쓰게 잇는다. */
  readonly consoleUse?: Pick<ConsoleMachine, "join">;
  readonly recordFailure?: (kind: string, error: unknown) => void;
}

/**
 * 이 콘솔의 사령관을 함대의 제독에게 내준다. 관리 데스크톱이 연 연결 하나만 받는다.
 *
 * 맡은 일은 이 콘솔의 사령관 기록에 있으므로 연결이 끊겨도 계속된다. 끊긴 동안 필요한 것은 "이 일의 주인"뿐이라 그것만 파일에 남긴다.
 * 이 콘솔에 따로 있는 제독의 원장은 읽지도 쓰지도 않는다.
 */
export function createFleetServe(deps: FleetServeDeps) {
  const { commodores, objectives } = deps;
  const file = createLedgerFile(path.join(deps.dataDir, "fleet-routes.json"), z.object({ routes: z.array(routeRow) }));
  let routes: readonly DelegationRouteRow[] = file.read()?.routes ?? [];
  let reads: readonly FleetCall[] = [];
  type Wire = ReturnType<typeof createWire<MachineFrame, HomeFrame>>;
  let wire: Wire | null = null;
  /** 제독이 꺼진 본체와 이은 연결. 콘솔 화면만 오가고, 제독에게 갈 소식은 싣지 않는다. */
  let screenWire: Wire | null = null;
  let running = new Map<number, AbortController>();
  /** 마지막으로 보낸 값. 연결마다 처음부터 다시 보낸다. */
  let sent = { commodores: "", taskforces: "", objectives: new Map<string, string>(), reads: new Map<string, SentRead>() };
  /** 이어진 본체가 달라진 것만 받을 수 있다. */
  let patching = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 목표는 많고 드물게 바뀐다. 사령관의 기록만 바뀌었으면 다시 훑지 않는다. */
  let objectivesDirty = true;
  /** 이 머신의 시계가 본체보다 앞선 만큼. 본체가 준 시각을 이 머신의 기록과 견줄 때 쓴다. */
  let ahead = 0;
  const held: Extract<MachineFrame, { t: "query" }>[] = [];

  const tell = (input: Extract<MachineFrame, { t: "query" }>) => {
    if (wire?.isOpen()) wire.send(input);
    else if (input.event !== "start") held.splice(0, Math.max(0, held.push(input) - MAX_HELD_REPLIES));
  };

  /** 본체가 부탁한 읽기. 이 밖의 메서드는 값을 바꿀 수 있어 지켜보지 않는다. */
  const readOf = ([method, target, given]: FleetCall): unknown => {
    const about = options.parse(given) ?? {};
    if (method === "readCommodore") return commodores.readCommodore(id.parse(target), about);
    if (method === "readTaskforce") return commodores.readTaskforce?.(id.parse(target), about) ?? null;
    if (method === "readObjectiveClosing") {
      const { objectiveIds, afterAt, ...rest } = z.object({ objectiveIds: z.array(id), afterAt: z.number().optional() }).loose().parse(about);
      return commodores.readObjectiveClosing?.(id.parse(target), objectiveIds, { ...rest, ...(afterAt !== undefined ? { afterAt: afterAt + ahead } : {}) }) ?? null;
    }
    throw new Error("unknown_method");
  };

  const changes = (): MachineState => {
    const once = (key: "commodores" | "taskforces", rows: readonly unknown[]) => {
      const next = JSON.stringify(rows);
      if (next === sent[key]) return {};
      sent[key] = next;
      return { [key]: rows };
    };
    const rows = objectivesDirty ? new Map(objectives.listObjectives().map((row) => [row.objectiveId, row])) : null;
    objectivesDirty = false;
    const gone = rows ? [...sent.objectives.keys()].filter((key) => !rows.has(key)) : [];
    for (const key of gone) sent.objectives.delete(key);
    const set = [...rows?.values() ?? []].filter((row) => {
      const next = JSON.stringify(row);
      if (sent.objectives.get(row.objectiveId) === next) return false;
      sent.objectives.set(row.objectiveId, next);
      return true;
    });
    const read: [string, unknown][] = [];
    const patches: [string, ReadPatch][] = [];
    for (const call of reads) {
      const key = readKey(call);
      try {
        const value = readOf(call);
        const whole = JSON.stringify(value) ?? "null";
        const before = sent.reads.get(key);
        if (before?.whole === whole) continue;
        const next = patching ? sentRead(value, whole) : { whole };
        const patch = readPatch(before, next, value);
        sent.reads.set(key, next);
        if (patch) patches.push([key, patch]);
        else read.push([key, value]);
      } catch (error) { deps.recordFailure?.("fleet_read_failed", error); }
    }
    return {
      ...once("commodores", commodores.listCommodores()), ...once("taskforces", commodores.listTaskforces?.() ?? []),
      ...(set.length || gone.length ? { objectives: { set, gone } } : {}), ...(read.length ? { reads: read } : {}), ...(patches.length ? { patches } : {}),
    };
  };
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!wire?.isOpen()) return;
    const state = changes();
    if (Object.keys(state).length) wire.send({ t: "state", state });
  };
  const touch = (event: unknown) => {
    // 쓰는 중인 글은 기록이 될 때 읽는다.
    if (timer || !wire || (event as { readonly op?: unknown } | null)?.op === "live") return;
    timer = setTimeout(() => {
      try { flush(); } catch (error) { deps.recordFailure?.("fleet_state_failed", error); }
    }, SETTLE_MS);
    timer.unref?.();
  };

  const inbox = {
    start(commodoreId: string, queryId: string) {
      tell({ t: "query", event: "start", input: { commodoreId, queryId } });
      return Date.now() + QUESTION_TTL_MS;
    },
    reply: (input: Extract<MachineFrame, { t: "query" }>["input"]) => tell({ t: "query", event: "reply", input }),
    failed: (input: Extract<MachineFrame, { t: "query" }>["input"]) => tell({ t: "query", event: "failed", input }),
  };

  const imagesOf = (raw: unknown) => z.array(image).optional().parse(raw)?.map((row) => ({ ...row, bytes: Buffer.from(row.bytes, "base64") })) as Parameters<AdmiralCommodorePort["dispatchToCommodore"]>[3];
  const run = async ([method, ...args]: FleetCall, signal: AbortSignal): Promise<unknown> => {
    const at = (index: number) => id.parse(args[index]);
    const text = (index: number) => z.string().parse(args[index]);
    switch (method) {
      case "readCommodore": case "readTaskforce":
        return readOf([method, ...args]);
      case "dispatchToCommodore": {
        const [commodoreId, body, delegationId] = [at(0), text(1), at(2)];
        // 보낸 답을 받지 못한 본체가 다시 보낸 것이면 이미 받은 자리를 알려 준다.
        const seq = commodores.deliveredSeq?.({ commodoreId }, delegationId) ?? null;
        if (seq === null) return commodores.dispatchToCommodore(commodoreId, body, delegationId, imagesOf(args[3]));
        const row = commodores.listCommodores().find((item) => item.commodoreId === commodoreId);
        return { commodoreId, commodoreAlias: row?.label ?? "Commodore", seq, at: Date.now() };
      }
      case "dispatchToTaskforce": {
        const [taskforceId, body, delegationId] = [at(0), text(1), at(2)];
        const seq = commodores.deliveredSeq?.({ taskforceId }, delegationId) ?? null;
        if (seq === null) return commodores.dispatchToTaskforce!(taskforceId, body, delegationId, z.array(id).optional().parse(args[3]), imagesOf(args[4]));
        const room = commodores.listTaskforces?.().find((item) => item.taskforceId === taskforceId);
        return { taskforceId, taskforceName: room?.name ?? "TaskForce", memberIds: room?.members.map((row) => row.commodoreId) ?? [], seq, at: Date.now() };
      }
      case "postToTaskforce": return commodores.postToTaskforce!(at(0), text(1), options.parse(args[2]));
      case "answerCommodoreAsk": return commodores.answerCommodoreAsk(at(0), at(1), z.array(z.object({ questionId: z.string(), selectedOptionIds: z.array(z.string()), text: z.string() })).parse(args[2]));
      case "recallDelegation": return commodores.recallDelegation?.(at(0), at(1), z.number().optional().parse(args[2] ?? undefined)) ?? "none";
      case "askCommodore": return commodores.askCommodore!(at(0), z.object({ queryId: id, question: z.string() }).parse(args[1]), inbox);
      case "cancelAsk": return commodores.cancelAsk?.(at(0), at(1));
      case "leaveDeck": return commodores.leaveDeck?.(at(0));
      case "speakOnDeck": {
        const commodoreId = at(0);
        const turn = z.object({ planId: id }).loose().parse(args[1]);
        const said = await commodores.speakOnDeck!(commodoreId, turn as unknown as Parameters<NonNullable<AdmiralCommodorePort["speakOnDeck"]>>[1], signal);
        return { said, recalls: commodores.recallsDeck?.(commodoreId, turn.planId) === true };
      }
      default: throw new Error("unknown_method");
    }
  };

  const watch = (next: { readonly routes: readonly DelegationRouteRow[]; readonly reads: readonly FleetCall[] }) => {
    const before = JSON.stringify(routes);
    const owners = new Set([...routes, ...next.routes].map((row) => row.commodoreId));
    routes = z.array(routeRow).parse(next.routes);
    reads = next.reads;
    const keys = new Set(reads.map(readKey));
    for (const key of sent.reads.keys()) if (!keys.has(key)) sent.reads.delete(key);
    if (JSON.stringify(routes) === before) return;
    file.write({ routes: [...routes].map((row) => ({ ...row, objectiveIds: [...row.objectiveIds] })) });
    for (const owner of owners) {
      try { commodores.refreshAskRoutes?.(owner); } catch (error) { deps.recordFailure?.("admiral_ask_route_failed", error); }
    }
  };

  const accept = (socket: Duplex, head: Buffer) => {
    if (head.length) socket.unshift(head);
    wire?.close();
    screenWire?.close();
    let rooms: ReturnType<RoomMachine["join"]> = null;
    let screen: ReturnType<ConsoleMachine["join"]> | null = null;
    const mine = createWire<MachineFrame, HomeFrame>(socket, {
      closed() {
        rooms?.close();
        screen?.close();
        if (screenWire === mine) screenWire = null;
        if (wire !== mine) return;
        wire = null;
        // 갑판의 한마디는 듣는 사람이 떠나면 뜻이 없다. 맡은 일과 질문은 그대로 잇는다.
        for (const stop of running.values()) stop.abort();
        running = new Map();
      },
      frame(frame) {
        if (wire !== mine && screenWire !== mine) return;
        if (frame.t === "console") { screen?.receive(frame.m); return; }
        if (frame.t === "hello") {
          screen?.close();
          screen = deps.consoleUse?.join(frame.console ? (m) => mine.send({ t: "console", m }) : null) ?? null;
          if (!frame.routes) {
            wire = null;
            screenWire = mine;
            mine.send({ t: "hello", at: Date.now(), state: {} });
            return;
          }
          objectivesDirty = true;
          ahead = clockAhead(Date.now() - frame.at);
          patching = frame.patches === true;
          sent = { commodores: "", taskforces: "", objectives: new Map(), reads: new Map() };
          watch(frame);
          mine.send({ t: "hello", at: Date.now(), ...(deps.rooms ? { rooms: true as const } : {}), state: changes() });
          rooms?.close();
          rooms = deps.rooms?.join(frame.rooms ? (m) => mine.send({ t: "rooms", m }) : null) ?? null;
          for (const reply of held.splice(0)) mine.send(reply);
        } else if (frame.t === "watch") {
          watch(frame);
          flush();
        } else if (frame.t === "rooms") {
          // 방에서 생긴 문제로 제독의 연결까지 끊지 않는다.
          try { rooms?.receive(frame.m); } catch (error) { deps.recordFailure?.("taskforce_link_failed", error); mine.close(); }
        } else if (frame.t === "cancel") running.get(frame.id)?.abort();
        else if (frame.t === "call") {
          const stop = new AbortController();
          running.set(frame.id, stop);
          void run(frame.call, stop.signal).then((value) => {
            // 답보다 바뀐 상태가 먼저 간다. 본체는 답을 받은 자리에서 지금 상태를 읽는다.
            flush();
            mine.send({ t: "done", id: frame.id, value });
          }).catch((error: unknown) => {
            const code = error instanceof Error && /^[a-z][a-z0-9_]{1,63}$/u.test(error.message) ? error.message : "machine_call_failed";
            if (code === "machine_call_failed") deps.recordFailure?.("fleet_call_failed", error);
            mine.send({ t: "fail", id: frame.id, code });
          }).finally(() => running.delete(frame.id));
        }
      },
    });
    wire = mine;
  };

  const off = [
    commodores.connectDelegations?.((...args) => routeDelegation(routes, ...args)),
    deps.events.subscribe(COMMODORE_CHANNEL, touch),
    deps.events.subscribe(OBJECTIVE_CHANNEL, (event) => { objectivesDirty = true; touch(event); }),
  ];

  return {
    /** 관리 데스크톱인지는 부르는 쪽이 먼저 가린다. */
    handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
      if (req.headers.upgrade !== FLEET_LINK_PROTOCOL) return false;
      if ("setTimeout" in socket) (socket as Socket).setTimeout(0);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: ${FLEET_LINK_PROTOCOL}\r\n\r\n`);
      accept(socket, head);
      return true;
    },
    dispose() {
      if (timer) clearTimeout(timer);
      for (const release of off) release?.();
      wire?.close();
      screenWire?.close();
    },
  };
}
