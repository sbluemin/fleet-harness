import {
  COMMODORE_ROUTES,
  type CommodoreListResponse,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  COMMODORE_CHANNEL,
  isAdmiralDelegationEntry,
  type CommodoreAsk,
  type CommodoreEvent,
  type CommodoreStateView,
  type CommodoreTranscriptEntry,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { stripCommodoreReportMarkers } from "@fleet-console/protocol/features/commodore/shared/report-markers";
import { AVATARS_API_PATH, isWorldAdmiralHat, sanitizeAvatarBook, type AvatarBook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import {
  THE_WORLD_CHANNEL, THE_WORLD_STATE_PATH, sanitizeWorldWardrobe, type TheWorldPersistedState, type WorldOutfit,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { TASKFORCE_ROUTE_NAMES, type TaskforceEvent, type TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { OBJECTIVE_CHANNEL, type Objective, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import { parseConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import { MACHINES_PATH, machineConnectionId, parseMachines } from "@fleet-console/protocol/remote/machines";

import type { SocketLike } from "../../../slots/index.js";
import { outfitHat, renderOutfits } from "../../character/props/prop-outfit.js";
import { projectWorldCommodoreActor } from "../../the-world/shared/world-actor-identity.js";
import type { AdmiralSpeech } from "./admiral-speech.js";
import type { CompanionAdmiralSource } from "./companion-admiral-source.js";
import { commodoreWorkKinds, type CompanionWorkKind } from "./companion-work.js";
import type { CompanionActorSpec, CompanionHostTransport, CompanionNotice } from "../shared/companion-types.js";

/**
 * 바탕화면에 꺼낸 사령관의 상태와 말. 제독의 소스와 같은 모양으로 답해 같은 무대가 그린다.
 * 한 서버의 사령관을 여럿 꺼내도 소켓과 조회는 하나를 나눠 쓴다. 차림은 함대의 대표에서 읽는다.
 */

const COMMODORE_STATE_PATH = "/api/v1/commodore/state";
const COMMODORE_STATES_PATH = "/api/v1/commodore/states";
const OBJECTIVES_STATE_PATH = "/api/v1/objectives/state";
const OBJECTIVES_STATES_PATH = "/api/v1/objectives/states";
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const EMPTY_LIST_READS = 5;
const EMPTY_LIST_RETRY_MS = 2_000;
const ROOM_LIST_PATH = `/api/v1/${TASKFORCE_ROUTE_NAMES.list}`;
const RELAY_ERROR_HEADER = "x-fleet-relay-error";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 사람의 말과 그 답을 짝짓고, 목표 보고처럼 사령관이 먼저 꺼낸 말도 턴이 끝날 때 한 번 알린다.
 * 제독이 맡긴 일과 단체방의 말은 저마다 보이는 곳이 있다. 목표 화면에서 보낸 말은 여기서 건넨 말이 아니다.
 */
export function createCommodoreSpeechReader(): (entry: CommodoreTranscriptEntry) => AdmiralSpeech | null {
  let turn: string | null = null;
  /** 이 말보다 먼저 돌던 턴. 그 턴의 말은 이 말의 답이 아니다. */
  let before: string | null = null;
  let asked: number | null = null;
  let waiting = false;
  /** 돌던 턴이 이 말을 받았다. */
  let joined = false;
  /** 이번 턴의 말. 보고는 모두 남기고, 하는 중에 적은 말은 다음 말이 대신한다. */
  let said: { readonly text: string; readonly report: boolean }[] = [];
  /** 연결이 끊겨 끝을 보지 못한 턴의 말이 다음 턴에 섞이지 않게 한다. */
  const enter = (turnId: string | null): void => {
    if (turnId === null || turnId === turn) return;
    turn = turnId;
    said = [];
  };
  return (entry) => {
    if (isAdmiralDelegationEntry(entry) || ("taskforceId" in entry && entry.taskforceId)) return null;
    const turnId = "turnId" in entry ? entry.turnId ?? null : null;
    switch (entry.kind) {
      case "message":
        if (entry.threadObjectiveId) return null;
        waiting = true;
        joined = false;
        before = turn;
        asked = entry.seq;
        return { kind: "said", text: referencePlainText(entry.text, entry.references?.map(({ id, title }) => ({ id, label: title }))) };
      case "wake":
        turn = turnId;
        said = [];
        return null;
      case "delivered":
        // 돌던 턴이 이 말을 받았다. 이제부터는 그 턴의 말이 답이다.
        if (asked !== null && entry.seqs.includes(asked)) { joined = waiting; before = null; said = []; }
        return null;
      case "text": {
        enter(turnId);
        const text = stripCommodoreReportMarkers(entry.text).trim();
        if (text) said = [...(said.at(-1)?.report === false ? said.slice(0, -1) : said), { text, report: entry.report !== undefined }];
        return null;
      }
      case "undelivered":
      case "skipped":
        if (!waiting || asked === null || !entry.seqs.includes(asked)) return null;
        waiting = false;
        return { kind: "silent" };
      case "result": {
        enter(turnId);
        const reply = said.map(({ text }) => text).join("\n\n");
        // 사람의 말을 받지 않고 끝난 턴(`wake`)은 기다리는 말의 답이 아니다. 도중에 말을 받았으면 답이다.
        const answers = waiting && (joined || entry.source !== "wake") && (turnId === null || turnId !== before);
        turn = null;
        before = null;
        joined = false;
        said = [];
        if (answers) {
          waiting = false;
          return reply ? { kind: "replied", text: reply } : { kind: "silent" };
        }
        return reply && entry.outcome === "ok" ? { kind: "relayed", text: reply, fixes: 0 } : null;
      }
      default:
        return null;
    }
  };
}

interface FeedListener {
  /** `null`이면 더 월드의 소식만 듣는다. */
  readonly commodoreId: string | null;
  readonly changed: () => void;
  readonly spoke?: (entry: CommodoreTranscriptEntry) => void;
  /** 이 단체방과 그 구성원의 소식을 듣는다. */
  readonly roomId?: string;
  /** 이 리스너가 진행 중인 목표를 함께 살필 사령관들(단체방 구성원). */
  readonly members?: () => readonly string[];
  /** 서버가 이 사령관이나 단체방은 없다고 했다. */
  readonly gone?: () => void;
}

export type CommodoreFeedRoom = Pick<TaskforceSummary, "name" | "members">;

export interface CommodoreFeed {
  row(commodoreId: string): ConsoleCommodoreSummary | null;
  room(taskforceId: string): CommodoreFeedRoom | null;
  asks(commodoreId: string): readonly CommodoreAsk[];
  book(): AvatarBook | null;
  outfit(commodoreId: string): WorldOutfit | undefined;
  /** 진행 중인 목표의 종류. 연결이 끊긴 동안에는 마지막으로 안 것이다. */
  work(commodoreId: string): readonly CompanionWorkKind[];
  /** 이 머신에 있는 사령관들이 해당 단체방에서 만든 목표들. */
  roomObjectives(taskforceId: string): readonly Objective[];
  refreshAvatars(): void;
  refresh(): Promise<void>;
  /** 마지막 구독이 떠나면 소켓을 닫는다. */
  subscribe(listener: FeedListener): () => void;
}

function createCommodoreFeed(connectionId: string, transport: CompanionHostTransport, onIdle: () => void): CommodoreFeed {
  const rows = new Map<string, ConsoleCommodoreSummary>();
  const asks = new Map<string, readonly CommodoreAsk[]>();
  const rooms = new Map<string, CommodoreFeedRoom>();
  const objectives = new Map<string, Objective>();
  const listeners = new Set<FeedListener>();
  let avatarBook: AvatarBook | null = null;
  let outfits: Readonly<Record<string, WorldOutfit>> = {};
  let socket: SocketLike | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let emptyReads = 0;
  let rereadTimer: ReturnType<typeof setTimeout> | null = null;
  let missedRooms = 0;
  let roomTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  /** 조회하는 동안 도착한 소식이 더 새것이다. */
  let version = 0;
  const touched = new Map<string, number>();
  /** 목록보다 먼저 온 소식. 목록이 준 줄 위에 얹는다. */
  const early = new Map<string, Partial<ConsoleCommodoreSummary>>();

  const request = async (path: string, body?: unknown): Promise<unknown> => {
    try {
      const response = await transport.request(connectionId, path, body === undefined
        ? { method: "GET", headers: { Accept: "application/json" } }
        : { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
      return response.ok && !response.headers.get(RELAY_ERROR_HEADER) ? await response.json() : null;
    } catch {
      return null;
    }
  };
  const watched = (): Set<string> => new Set([...listeners].flatMap(({ commodoreId }) => commodoreId ?? []));
  const watchedObjectives = (): Set<string> => {
    const ids = watched();
    for (const listener of listeners) {
      if (listener.roomId !== undefined) {
        for (const id of rooms.get(listener.roomId)?.members ?? []) if (rows.has(id)) ids.add(id);
      }
      for (const id of listener.members?.() ?? []) if (rows.has(id)) ids.add(id);
    }
    return ids;
  };
  const loadedObjectives = new Set<string>();
  const ensureMemberObjectives = (memberIds: readonly string[]): void => {
    const missing = [...new Set(memberIds)].filter((id) => rows.has(id) && !loadedObjectives.has(id));
    if (missing.length === 0) return;
    if (missing.length === 1) {
      void readObjectives(missing[0]!);
      return;
    }
    void readObjectivesBatch(missing).then((ok) => {
      if (!ok && !closed) void Promise.all(missing.map((id) => readObjectives(id)));
    });
  };
  const notify = (commodoreId?: string): void => {
    for (const listener of [...listeners]) {
      if (commodoreId === undefined || listener.commodoreId === commodoreId
        || (listener.roomId !== undefined && rooms.get(listener.roomId)?.members.includes(commodoreId))
        || listener.members?.().includes(commodoreId) === true) listener.changed();
    }
  };
  const roomListeners = (taskforceId?: string): readonly FeedListener[] =>
    [...listeners].filter(({ roomId }) => roomId !== undefined && (taskforceId === undefined || roomId === taskforceId));
  const readRooms = async (): Promise<void> => {
    if (roomListeners().length === 0) return;
    const at = version;
    const list = await request(ROOM_LIST_PATH, {});
    if (closed || !isRecord(list) || !Array.isArray(list.taskforces)) return;
    const known = new Set<string>();
    for (const { id, name, members } of list.taskforces as readonly TaskforceSummary[]) {
      known.add(id);
      if ((touched.get(id) ?? 0) <= at) rooms.set(id, { name, members });
    }
    const missing = roomListeners().filter(({ roomId }) => !known.has(roomId!) && (touched.get(roomId!) ?? 0) <= at);
    if (missing.length === 0) missedRooms = 0;
    // 막 켜진 서버의 빈 목록에 속지 않게 몇 번 더 물어본 뒤에야 지운 것으로 본다.
    else if (missedRooms < EMPTY_LIST_READS) {
      missedRooms += 1;
      roomTimer ??= setTimeout(() => {
        roomTimer = null;
        if (!closed) void readRooms();
      }, EMPTY_LIST_RETRY_MS);
    } else {
      missedRooms = 0;
      for (const listener of missing) listener.gone?.();
    }
    for (const listener of roomListeners()) {
      ensureMemberObjectives(rooms.get(listener.roomId!)?.members ?? []);
      listener.changed();
    }
  };
  const readRoomEvent = (event: TaskforceEvent): void => {
    const { taskforceId: id } = event;
    if (event.op !== "taskforce-state" && event.op !== "taskforce-removed") return;
    version += 1;
    touched.set(id, version);
    if (event.op === "taskforce-removed") {
      rooms.delete(id);
      for (const listener of roomListeners(id)) listener.gone?.();
      return;
    }
    rooms.set(id, { name: event.state.name, members: event.state.members });
    if (roomListeners(id).length > 0) ensureMemberObjectives(event.state.members);
    for (const listener of roomListeners(id)) listener.changed();
  };
  const drop = (commodoreId: string): void => {
    rows.delete(commodoreId);
    asks.delete(commodoreId);
    for (const [id, objective] of [...objectives]) if (objective.commodoreId === commodoreId) objectives.delete(id);
    for (const listener of [...listeners]) if (listener.commodoreId === commodoreId) listener.gone?.();
  };
  const setAsks = (commodoreId: string, all: readonly CommodoreAsk[] | undefined): void => {
    asks.set(commodoreId, (all ?? []).filter((ask) => !ask.settled && ask.admiralDelegationId === undefined && ask.taskforceId === undefined));
  };
  const readWorld = (state: unknown): void => {
    if (!isRecord(state) || !("wardrobe" in state)) return;
    outfits = renderOutfits(sanitizeWorldWardrobe(state.wardrobe), (state as Partial<TheWorldPersistedState>).collection);
  };

  const readState = async (commodoreId: string): Promise<void> => {
    const at = version;
    const view = await request(COMMODORE_STATE_PATH, { commodoreId }) as CommodoreStateView | null;
    if (closed || !isRecord(view?.state) || (touched.get(commodoreId) ?? 0) > at) return;
    setAsks(commodoreId, view.state.asks);
    notify(commodoreId);
  };
  const readObjectives = async (commodoreId: string): Promise<void> => {
    const at = version;
    const board = await request(OBJECTIVES_STATE_PATH, { commodoreId });
    if (closed || !isRecord(board) || !Array.isArray(board.objectives)) return;
    loadedObjectives.add(commodoreId);
    const fresh = (id: string): boolean => (touched.get(id) ?? 0) <= at;
    for (const [id, objective] of [...objectives]) if (objective.commodoreId === commodoreId && fresh(id)) objectives.delete(id);
    for (const objective of board.objectives as readonly Objective[]) if (fresh(objective.id)) objectives.set(objective.id, objective);
    notify(commodoreId);
  };
  const readObjectiveEvent = (event: ObjectiveEvent): void => {
    const owner = event.op === "remove" ? objectives.get(event.objectiveId)?.commodoreId : event.objective?.commodoreId;
    if (event.op === "remove") objectives.delete(event.objectiveId);
    else if (event.objective) objectives.set(event.objectiveId, event.objective);
    else return;
    version += 1;
    touched.set(event.objectiveId, version);
    if (owner) notify(owner);
  };
  let avatarSeq = 0;
  const refreshAvatars = async (): Promise<void> => {
    const seq = ++avatarSeq;
    const payload = await request(AVATARS_API_PATH);
    if (closed || seq !== avatarSeq || !isRecord(payload)) return;
    avatarBook = sanitizeAvatarBook(payload.avatars);
    notify();
  };
  const readStatesBatch = async (ids: readonly string[]): Promise<boolean> => {
    const at = version;
    const batch = await request(COMMODORE_STATES_PATH, { commodoreIds: ids });
    if (closed) return true;
    if (!isRecord(batch) || !isRecord(batch.views)) return false;
    for (const commodoreId of ids) {
      const view = batch.views[commodoreId] as CommodoreStateView | undefined;
      if (!isRecord(view?.state) || (touched.get(commodoreId) ?? 0) > at) continue;
      setAsks(commodoreId, view.state.asks);
      notify(commodoreId);
    }
    return true;
  };
  const readObjectivesBatch = async (ids: readonly string[]): Promise<boolean> => {
    const at = version;
    const batch = await request(OBJECTIVES_STATES_PATH, { commodoreIds: ids });
    if (closed) return true;
    if (!isRecord(batch) || !isRecord(batch.boards)) return false;
    const fresh = (id: string): boolean => (touched.get(id) ?? 0) <= at;
    for (const commodoreId of ids) {
      const list = batch.boards[commodoreId];
      if (!Array.isArray(list)) continue;
      loadedObjectives.add(commodoreId);
      for (const [id, objective] of [...objectives]) if (objective.commodoreId === commodoreId && fresh(id)) objectives.delete(id);
      for (const objective of list as readonly Objective[]) if (fresh(objective.id)) objectives.set(objective.id, objective);
      notify(commodoreId);
    }
    return true;
  };
  const refresh = async (): Promise<void> => {
    void readRooms();
    const at = version;
    const [list, world] = await Promise.all([
      request(COMMODORE_ROUTES.list, {}) as Promise<CommodoreListResponse | null>,
      request(THE_WORLD_STATE_PATH),
      refreshAvatars(),
    ]);
    if (closed) return;
    if (isRecord(world)) readWorld(world.state);
    if (Array.isArray(list?.commodores)) {
      for (const row of list.commodores) {
        const { commodoreId } = row;
        if ((touched.get(commodoreId) ?? 0) <= at) rows.set(commodoreId, row);
        else if (!rows.has(commodoreId)) rows.set(commodoreId, { ...row, ...early.get(commodoreId) });
        early.delete(commodoreId);
      }
      // 막 켜진 서버는 아직 읽지 못한 목록을 빈 채로 준다. 몇 번 더 물어본 뒤에야 지운 것으로 본다.
      if (list.commodores.length === 0 && emptyReads < EMPTY_LIST_READS) {
        emptyReads += 1;
        rereadTimer ??= setTimeout(() => {
          rereadTimer = null;
          if (!closed) void refresh();
        }, EMPTY_LIST_RETRY_MS);
        return;
      }
      emptyReads = 0;
      const known = new Set(list.commodores.map(({ commodoreId }) => commodoreId));
      for (const id of watched()) {
        if (!known.has(id) && (touched.get(id) ?? 0) <= at) drop(id);
      }
    }
    notify();
    const stateTargets = [...watched()];
    const objectiveTargets = [...watchedObjectives()];
    if (stateTargets.length === 0 && objectiveTargets.length === 0) return;
    const stateWork = stateTargets.length === 0
      ? Promise.resolve(true)
      : stateTargets.length === 1
        ? readState(stateTargets[0]!).then(() => true)
        : readStatesBatch(stateTargets);
    const objectiveWork = objectiveTargets.length === 0
      ? Promise.resolve(true)
      : objectiveTargets.length === 1
        ? readObjectives(objectiveTargets[0]!).then(() => true)
        : readObjectivesBatch(objectiveTargets);
    const [statesOk, objectivesOk] = await Promise.all([stateWork, objectiveWork]);
    if (closed) return;
    const fallback: Promise<void>[] = [];
    if (!statesOk) fallback.push(...stateTargets.map((id) => readState(id)));
    if (!objectivesOk) fallback.push(...objectiveTargets.map((id) => readObjectives(id)));
    if (fallback.length > 0) await Promise.all(fallback);
  };

  const readEvent = (event: CommodoreEvent): void => {
    const { commodoreId } = event;
    if (event.op === "removing" || event.op === "removed") {
      drop(commodoreId);
      return;
    }
    if (event.op === "transcript") {
      for (const listener of [...listeners]) if (listener.commodoreId === commodoreId) listener.spoke?.(event.entry);
      return;
    }
    const row = rows.get(commodoreId);
    let change: Partial<ConsoleCommodoreSummary>;
    if (event.op === "run") change = { run: event.run };
    else if (event.op === "state") {
      const { alias, world } = event.state;
      change = { ...(alias ? { alias } : {}), ...(world ? { world } : {}) };
      setAsks(commodoreId, event.state.asks);
    } else return;
    if (row) rows.set(commodoreId, { ...row, ...change });
    else early.set(commodoreId, { ...early.get(commodoreId), ...change });
    version += 1;
    touched.set(commodoreId, version);
    notify(commodoreId);
  };

  const connect = (): void => {
    if (closed) return;
    transport.openEventsSocket(connectionId).then((opened) => {
      if (closed) {
        try { opened.close(1000, "companion_stopped"); } catch { /* ignore */ }
        return;
      }
      socket = opened;
      attempt = 0;
      // 끊긴 사이에 지나간 소식은 다시 읽는다.
      void refresh();
      opened.onmessage = ({ data }) => {
        const frame = typeof data === "string" ? parseConsoleEventFrame(data) : null;
        if (!frame || (frame.event !== COMMODORE_CHANNEL && frame.event !== THE_WORLD_CHANNEL && frame.event !== OBJECTIVE_CHANNEL)) return;
        let payload: unknown;
        try { payload = JSON.parse(frame.data); } catch { return; }
        if (!isRecord(payload)) return;
        if (frame.event === THE_WORLD_CHANNEL) {
          readWorld(payload.state);
          notify();
        } else if (frame.event === OBJECTIVE_CHANNEL) {
          if (typeof payload.objectiveId === "string") readObjectiveEvent(payload as unknown as ObjectiveEvent);
        } else if (typeof payload.commodoreId === "string") readEvent(payload as unknown as CommodoreEvent);
        else if (typeof payload.taskforceId === "string") readRoomEvent(payload as unknown as TaskforceEvent);
      };
      const lost = (): void => {
        if (socket !== opened) return;
        socket = null;
        opened.onmessage = opened.onclose = opened.onerror = null;
        retry();
      };
      opened.onclose = lost;
      opened.onerror = () => { if (opened.readyState >= 2) lost(); };
    }, retry);
  };
  const retry = (): void => {
    if (closed || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      connect();
    }, Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt));
    attempt = Math.min(attempt + 1, 6);
  };

  return {
    row: (id) => rows.get(id) ?? null,
    room: (id) => rooms.get(id) ?? null,
    asks: (id) => asks.get(id) ?? [],
    book: () => avatarBook,
    outfit: (id) => outfits[`commodore:${id}`],
    work: (id) => commodoreWorkKinds([...objectives.values()].filter(({ commodoreId }) => commodoreId === id)),
    roomObjectives: (taskforceId) => [...objectives.values()].filter(
      (objective) => !objective.removed && objective.requestSource?.kind === "taskforce" && objective.requestSource.taskforceId === taskforceId,
    ),
    refreshAvatars: () => { void refreshAvatars(); },
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) connect();
      else if (listener.commodoreId !== null && rows.has(listener.commodoreId)) {
        void Promise.all([readState(listener.commodoreId), readObjectives(listener.commodoreId), refreshAvatars()]);
      } else if (listener.commodoreId !== null && socket) void refresh();
      else if (listener.roomId !== undefined && socket) void Promise.all([readRooms(), refreshAvatars()]);
      else if (socket) {
        const extra = listener.members?.() ?? [];
        if (extra.length > 0) ensureMemberObjectives(extra);
        void refreshAvatars();
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        closed = true;
        if (timer !== null) clearTimeout(timer);
        if (rereadTimer !== null) clearTimeout(rereadTimer);
        if (roomTimer !== null) clearTimeout(roomTimer);
        const active = socket;
        socket = null;
        if (active) {
          active.onmessage = active.onclose = active.onerror = null;
          try { active.close(1000, "companion_stopped"); } catch { /* ignore */ }
        }
        onIdle();
      };
    },
  };
}

export interface CommodoreFeeds {
  (connectionId: string): CommodoreFeed;
  /** 그 머신이 든 함대의 대표. 더 월드는 함대에 하나라 언제나 여기서 읽는다. */
  readonly leadOf: (connectionId: string) => string;
  /** 대표 말고 그 함대에 든 머신들. 단체방의 구성원은 어느 머신에나 산다. */
  readonly othersOf: (leadId: string) => Promise<readonly string[]>;
  /** 열려 있는 피드의 모습표를 다시 읽는다. 연결을 지정하면 그 연결만 읽는다. */
  readonly refreshAvatars: (connectionId?: string) => void;
}

export function createCommodoreFeeds(transport: CompanionHostTransport, leadOf: (connectionId: string) => string = (id) => id, listed: (leadId: string) => readonly string[] = () => []): CommodoreFeeds {
  const feeds = new Map<string, CommodoreFeed>();
  const refreshAvatars = (connectionId?: string): void => {
    if (connectionId !== undefined) feeds.get(connectionId)?.refreshAvatars();
    else for (const feed of feeds.values()) feed.refreshAvatars();
  };
  const othersOf = async (leadId: string): Promise<readonly string[]> => {
    const known = listed(leadId);
    if (known.length > 0) return known;
    // 짝지은 서버 뒤의 머신은 그 서버만 안다.
    try {
      const response = await transport.request(leadId, MACHINES_PATH, { method: "GET", headers: { Accept: "application/json" } });
      const machines = response.ok ? parseMachines(await response.json()) : null;
      return (machines ?? []).filter(({ state }) => state === "on").map(({ id }) => machineConnectionId(leadId, id));
    } catch {
      return [];
    }
  };
  return Object.assign((connectionId: string) => {
    let feed = feeds.get(connectionId);
    if (!feed) {
      const created = createCommodoreFeed(connectionId, transport, () => { if (feeds.get(connectionId) === created) feeds.delete(connectionId); });
      feeds.set(connectionId, feed = created);
    }
    return feed;
  }, { leadOf, othersOf, refreshAvatars });
}

export function createCompanionCommodoreSource({ feeds, connectionId, commodoreId, locale: initialLocale, onAdmiralChanged, onNoticesChanged, onWorkChanged, onSpeech, onGone }: {
  readonly feeds: CommodoreFeeds;
  readonly connectionId: string;
  readonly commodoreId: string;
  readonly locale: string;
  readonly onAdmiralChanged: (actor: CompanionActorSpec | null) => void;
  readonly onNoticesChanged: (notices: readonly CompanionNotice[]) => void;
  readonly onWorkChanged?: ((kinds: readonly CompanionWorkKind[]) => void) | undefined;
  readonly onSpeech: (speech: AdmiralSpeech) => void;
  readonly onGone?: (() => void) | undefined;
}): CompanionAdmiralSource {
  const feed = feeds(connectionId);
  const leadId = feeds.leadOf(connectionId);
  const world = leadId === connectionId ? feed : feeds(leadId);
  const readSpeech = createCommodoreSpeechReader();
  let locale = initialLocale;
  let actor: CompanionActorSpec | null = null;
  let notices: readonly CompanionNotice[] = [];
  let noticesKey = "[]";
  let workKey = "";

  const emit = (): void => {
    const row = feed.row(commodoreId);
    // 모습을 모르는 채 그리면 다른 몽글이 잠깐 섰다가 바뀐다.
    if (!row || !feed.book()) return;
    const asks = feed.asks(commodoreId);
    const outfit = world.outfit(commodoreId);
    const hat = outfitHat(outfit, row.world?.giftHat ?? null);
    actor = {
      ...projectWorldCommodoreActor({
        commodore: row,
        avatarBook: feed.book(),
        openAsksCount: asks.length,
        locale,
        commodoreGifts: isWorldAdmiralHat(hat) ? { [commodoreId]: hat } : null,
      }),
      actorKind: "commodore",
      connectionId,
      ...(outfit ? { outfit } : {}),
    };
    onAdmiralChanged(actor);
    const kinds = feed.work(commodoreId);
    if (kinds.join() !== workKey) {
      workKey = kinds.join();
      onWorkChanged?.(kinds);
    }
    const next = asks.map((ask): CompanionNotice => ({
      kind: "ask", id: `${commodoreId}:${ask.id}`, connectionId, server: null, at: ask.at,
      title: (ask.questions[0]?.text ?? ask.reason).replace(/\s+/gu, " ").trim(),
    }));
    const key = JSON.stringify(next);
    if (key === noticesKey) return;
    noticesKey = key;
    notices = next;
    onNoticesChanged(next);
  };

  const unsubscribe = feed.subscribe({
    commodoreId,
    changed: emit,
    spoke: (entry) => {
      const speech = readSpeech(entry);
      if (speech) onSpeech(speech);
    },
    gone: () => onGone?.(),
  });
  const leaveWorld = world === feed ? null : world.subscribe({ commodoreId: null, changed: emit });
  emit();

  return {
    getAdmiral: () => actor,
    isSettled: () => actor !== null,
    getNotices: () => notices,
    getAvatarFuzz: () => 0,
    setHomeConnectionId: () => undefined,
    setServerConnectionId: () => undefined,
    setConnections: () => undefined,
    setLocale(next) {
      if (next === locale) return;
      locale = next;
      emit();
    },
    setVisible: () => undefined,
    invalidateAppearance(kind) { if (kind === "avatars") feed.refreshAvatars(); },
    refreshNow: async () => { await Promise.all([feed.refresh(), ...(leaveWorld ? [world.refresh()] : [])]); },
    dispose() {
      unsubscribe();
      leaveWorld?.();
    },
  };
}
