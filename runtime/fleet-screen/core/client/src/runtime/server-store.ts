import { clearConversationSession, createConversationSession } from "./conversation-resume.js";
import { keepActor } from "../../../../connection/actor.js";
import { judgeApiContract, type ApiContractCompatibility } from "@fleet-console/protocol/api/contract";
import { EVENTS_TICKET_PATH } from "@fleet-console/protocol/foundation/events/contract";
import { REMOTE_STREAM_VIEWER_TICKET_PATH } from "@fleet-console/protocol/foundation/remote-stream/contract";
import { REQUIRED_API_MINOR } from "../../../../connection/index.js";
import type {
  ConnectionSlot,
  ConnectionStatus,
  OpenedSocket,
  ServerConnection,
  ServerEventStream,
  SlotValue,
  SocketKind,
  SocketLike,
  SocketOpenError,
} from "../../../../slots/index.js";
import { ACTIVE_CONNECTION_STORAGE_KEY, type KeyValueStore, type ScreenStorage } from "./screen-storage.js";
import { createRequestGate, type RequestGate } from "./request-gate.js";

/** 이 화면이 요구하는 최소 API minor 버전 (단일 출처: `@fleet-console/screen/connection`). */
export { REQUIRED_API_MINOR };

export const SERVER_IDENTITY_TONES = [
  "crimson",
  "amber",
  "moss",
  "teal",
  "cerulean",
  "indigo",
  "plum",
  "rose",
] as const;

export type ServerIdentityTone = (typeof SERVER_IDENTITY_TONES)[number];

export interface ResolvedServerMark {
  readonly letters: string;
  readonly tone: ServerIdentityTone;
}

export class ConnectionClosedError extends Error {
  readonly connectionId: string;
  constructor(connectionId: string) {
    super(`Connection ${connectionId} is closed`);
    this.name = "ConnectionClosedError";
    this.connectionId = connectionId;
  }
}

export function isConnectionClosedError(error: unknown): error is ConnectionClosedError {
  return error instanceof ConnectionClosedError;
}

export class ConnectionUnavailableError extends Error {
  readonly connectionId: string;
  readonly status: Exclude<ConnectionStatus, "open" | "closed">;
  constructor(connectionId: string, status: Exclude<ConnectionStatus, "open" | "closed">) {
    super(`Connection ${connectionId} is ${status}`);
    this.name = "ConnectionUnavailableError";
    this.connectionId = connectionId;
    this.status = status;
  }
}

export function isConnectionUnavailableError(error: unknown): error is ConnectionUnavailableError {
  return error instanceof ConnectionUnavailableError;
}

/** `closed`·`unauthorized`·`incompatible` 정지 상태로 서버에 닿지 않고 멈춘 오류인지 판별한다. */
export function isConnectionStoppedError(error: unknown): error is ConnectionClosedError | ConnectionUnavailableError {
  return error instanceof ConnectionClosedError || error instanceof ConnectionUnavailableError;
}

export class NoActiveConnectionError extends Error {
  constructor() {
    super("No server connection is bound");
    this.name = "NoActiveConnectionError";
  }
}

export function isNoActiveConnectionError(error: unknown): error is NoActiveConnectionError {
  return error instanceof NoActiveConnectionError;
}

export class MonitoringReadOnlyError extends Error {
  readonly connectionId: string;
  readonly path: string;
  constructor(connectionId: string, path: string) {
    super(`Connection ${connectionId} is monitoring-only (${path})`);
    this.name = "MonitoringReadOnlyError";
    this.connectionId = connectionId;
    this.path = path;
  }
}

export function isMonitoringReadOnlyError(error: unknown): error is MonitoringReadOnlyError {
  return error instanceof MonitoringReadOnlyError;
}

/** 런타임이 던진 `SocketOpenError`(계약 6절·7.2절, v0.24) 판별기. */
export function isSocketOpenError(error: unknown): error is SocketOpenError {
  if (!(error instanceof Error)) return false;
  const candidate = error as Partial<SocketOpenError>;
  const validKind = candidate.kind === "refused" || candidate.kind === "unreachable" || candidate.kind === "unavailable";
  const validCode = candidate.code === null || typeof candidate.code === "string";
  return validKind && validCode;
}

function createUnavailableSocketError(status: "closed" | "unauthorized" | "incompatible"): SocketOpenError {
  const err = new Error(`Connection is ${status}`) as Error & {
    kind: SocketOpenError["kind"];
    code: string | null;
  };
  err.name = "SocketOpenError";
  err.kind = "unavailable";
  err.code = status;
  return err;
}

function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function deriveMonogramFromLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return "F";
  const words = trimmed.split(/\s+/u).filter((word) => word.length > 0);
  if (words.length >= 2) {
    const first = [...words[0]!][0] ?? "";
    const second = [...words[1]!][0] ?? "";
    const pair = `${first}${second}`.toUpperCase();
    if (pair.length > 0) return pair;
  }
  const chars = [...trimmed];
  return chars.slice(0, 2).join("").toUpperCase();
}

export function deriveToneFromConnectionId(connectionId: string): ServerIdentityTone {
  return SERVER_IDENTITY_TONES[fnv1aHash(connectionId) % SERVER_IDENTITY_TONES.length]!;
}

/**
 * 계약 v0.12: `conn.mark`가 있으면 그대로 쓰고, `null`이면 `label`과 `id`에서 결정론적으로 만든다.
 * 화면은 출처·주소를 알지 못한다.
 */
export function resolveServerMark(connection: Pick<ServerConnection, "id" | "label" | "mark">): ResolvedServerMark {
  const provided = connection.mark.get();
  if (provided !== null) return provided;
  return {
    letters: deriveMonogramFromLabel(connection.label.get()),
    tone: deriveToneFromConnectionId(connection.id),
  };
}

export function judgeConnectionCompatibility(
  connection: Pick<ServerConnection, "contract">,
  requiredMinor: number = REQUIRED_API_MINOR,
): ApiContractCompatibility {
  return judgeApiContract(connection.contract.get(), requiredMinor);
}

const CLOSED_STREAM_STATE: SlotValue<"connecting" | "open" | "closed"> = {
  get: () => "closed",
  subscribe: () => () => undefined,
};

function createClosedEventStream(): ServerEventStream {
  return {
    on: () => () => undefined,
    state: CLOSED_STREAM_STATE,
    close: () => undefined,
  };
}

function isStoppedStatus(status: ConnectionStatus): boolean {
  return status === "closed" || status === "unauthorized" || status === "incompatible";
}

async function isMonitoringReadOnlyResponse(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  try {
    const body: unknown = await response.clone().json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    const record = body as Record<string, unknown>;
    return record.error === "monitoring_read_only"
      || record.code === "monitoring_read_only"
      || record.reason === "monitoring_read_only";
  } catch {
    return false;
  }
}

function combineSignals(
  a: AbortSignal,
  b: AbortSignal | null | undefined,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  if (!b) return { signal: a, cleanup: () => undefined };
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([a, b]), cleanup: () => undefined };
  }
  const controller = new AbortController();
  const forward = (source: AbortSignal) => {
    if (!controller.signal.aborted) controller.abort(source.reason);
  };
  if (a.aborted) {
    forward(a);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  if (b.aborted) {
    forward(b);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  const detach = () => {
    a.removeEventListener("abort", onA);
    b.removeEventListener("abort", onB);
  };
  const onA = () => {
    detach();
    forward(a);
  };
  const onB = () => {
    detach();
    forward(b);
  };
  a.addEventListener("abort", onA, { once: true });
  b.addEventListener("abort", onB, { once: true });
  return {
    signal: controller.signal,
    cleanup: detach,
  };
}

export interface ServerStore {
  readonly id: string;
  readonly connection: ServerConnection;
  readonly kind: "home" | "remote";
  /** 서버 데이터 영속 저장소(`c:<id>:<옛 키>`, 집 서버 1회 이관 포함). */
  readonly storage: KeyValueStore;
  /** 서버 데이터 탭 세션 저장소(`c:<id>:<옛 키>`). */
  readonly sessionStorage: KeyValueStore;
  readonly conversations?: ReturnType<typeof createConversationSession>;
  isOpen(): boolean;
  isReadOnly(): boolean;
  /**
   * 연결 객체에 묶인 HTTP 요청.
   * - `status === "closed"`이면 서버에 닿지 않고 즉시 `ConnectionClosedError`로 거부한다.
   * - `closed`/`unauthorized`/`incompatible` 진입 시 진행 중 요청을 취소한다.
   * - `403 monitoring_read_only`를 한 곳에서 가로채 연결 상태를 건드리지 않고 읽기 전용 알림을 낸다.
   */
  request(path: string, init?: RequestInit): Promise<Response>;
  /**
   * 연결 객체에 묶인 통합 실시간 이벤트 스트림(연결당 단일 `"events"` WebSocket 공유).
   * - 멈춤 상태(`closed`/`unauthorized`/`incompatible`)를 넘어 살아남으며 `open` 복귀 시 연결 구현이 스스로 다시 연다.
   * - `dispose()`(서버 목록 이탈·언마운트)와 호출자 `close()`에서만 닫힌다.
   */
  events(): ServerEventStream;
  /**
   * 연결 객체에 묶인 터미널·채팅 소켓.
   * - `closed`/`unauthorized`/`incompatible`이면 서버에 닿지 않고 `SocketOpenError(kind: "unavailable", code: status)`로 거부한다.
   * - 열린 `{ socket, grant }`를 그대로 넘겨 `onmessage`·`onclose` 꽂기 전 프레임 적재(계약 v0.24)를 보존한다.
   * - `closed`/`unauthorized`/`incompatible` 전이 시 열려 있는 소켓을 닫는다.
   */
  socket(kind: SocketKind, fields: Readonly<Record<string, string>>): Promise<OpenedSocket>;
  mediaUrl(path: string): string;
  /** 오직 사람이 "다시 연결"(`closed`) 또는 "다시 확인"(`incompatible`) 단추를 눌렀을 때만 부른다. */
  reopenByUser(): void;
  /**
   * `unauthorized` → `manage.add` 재페어링 → `open` 및 `closed` → `reopen` 동안 유지되는 서버별 상태 슬롯.
   * 오직 `manage.forget`(목록 이탈) 또는 `unmount()` 시에만 정리된다.
   */
  retain<T>(key: string, create: () => T, dispose?: (value: T) => void): T;
  getRetained<T>(key: string): T | undefined;
  subscribeStatus(listener: (status: ConnectionStatus, previous: ConnectionStatus) => void): () => void;
  dispose(): void;
}

export interface CreateServerStoreOptions {
  readonly connection: ServerConnection;
  readonly screenStorage: ScreenStorage;
  readonly requestGate?: RequestGate;
  readonly onMonitoringReadOnly?: (info: { readonly connectionId: string; readonly path: string }) => void;
}

export function createServerStore(options: CreateServerStoreOptions): ServerStore {
  const { connection, screenStorage, requestGate, onMonitoringReadOnly } = options;
  const storage = screenStorage.forServer(connection.id, connection.kind === "home");
  const sessionStorage = screenStorage.forServerSession(connection.id);

  const conversations = createConversationSession(connection, sessionStorage, screenStorage);
  let disposed = false;
  let lastStatus: ConnectionStatus = connection.status.get();
  let epochAbort = new AbortController();
  const activeStreams = new Set<ServerEventStream>();
  const activeSockets = new Set<SocketLike>();
  const statusListeners = new Set<(status: ConnectionStatus, previous: ConnectionStatus) => void>();
  const retained = new Map<string, { readonly value: unknown; readonly dispose?: ((value: unknown) => void) | undefined }>();

  const haltTransports = (reason: unknown, closeDeferredEvents = false): void => {
    const queueError = reason instanceof Error ? reason : new ConnectionClosedError(connection.id);
    requestGate?.dropServerQueue(connection.id, queueError, { closeDeferredEvents });
    if (!epochAbort.signal.aborted) epochAbort.abort(reason);
    epochAbort = new AbortController();
    // 이벤트 스트림은 멈춤 상태를 넘어 살아남는다(connection-lifetime.md). 소켓과 진행 중 요청만 정리한다.
    for (const sock of [...activeSockets]) {
      activeSockets.delete(sock);
      try { sock.close(); } catch { /* ignore */ }
    }
  };

  const trackSocket = (sock: SocketLike): void => {
    for (const existing of activeSockets) {
      if (existing.readyState >= 2) activeSockets.delete(existing);
    }
    if (sock.readyState >= 2) return;
    activeSockets.add(sock);
    const untrack = (): void => {
      activeSockets.delete(sock);
    };
    const origClose = sock.close;
    if (typeof origClose === "function") {
      try {
        sock.close = (code?: number, reason?: string) => {
          untrack();
          origClose.call(sock, code, reason);
        };
      } catch {
        // Read-only socket; pruned on next open or teardown.
      }
    }
    const desc = Object.getOwnPropertyDescriptor(sock, "onclose");
    if (desc && desc.configurable && desc.get && desc.set) {
      try {
        let userHandler: SocketLike["onclose"] = desc.get.call(sock) as SocketLike["onclose"];
        Object.defineProperty(sock, "onclose", {
          configurable: true,
          enumerable: desc.enumerable ?? true,
          get() {
            return userHandler;
          },
          set(handler: SocketLike["onclose"]) {
            userHandler = handler;
            if (handler === null) {
              desc.set!.call(sock, null);
              if (sock.readyState >= 2) untrack();
              return;
            }
            desc.set!.call(sock, (event: { readonly code: number; readonly reason: string }) => {
              untrack();
              handler(event);
            });
          },
        });
      } catch {
        // Non-configurable property; pruned on next open or teardown.
      }
    }
  };

  const closeAllStreams = (): void => {
    for (const stream of [...activeStreams]) {
      activeStreams.delete(stream);
      try { stream.close(); } catch { /* ignore */ }
    }
  };

  const unsubscribeConnectionStatus = connection.status.subscribe(() => {
    if (disposed) return;
    const next = connection.status.get();
    if (next === lastStatus) return;
    const prev = lastStatus;
    lastStatus = next;
    if (isStoppedStatus(next)) {
      haltTransports(
        next === "closed"
          ? new ConnectionClosedError(connection.id)
          : new ConnectionUnavailableError(connection.id, next as Exclude<ConnectionStatus, "open" | "closed">),
      );
    }
    for (const listener of statusListeners) listener(next, prev);
  });

  return {
    id: connection.id,
    connection,
    kind: connection.kind,
    storage,
    sessionStorage,
    conversations,
    isOpen: () => !disposed && connection.status.get() === "open",
    isReadOnly: () => connection.access.get() === "monitoring",

    async request(path: string, input?: RequestInit): Promise<Response> {
      // 요청은 줄을 서다 나중에 나갈 수 있다. 누가 시작했는지는 지금 정해진다.
      const init = "actor" in (input ?? {}) ? input : keepActor()(input);
      const currentStatus = disposed ? "closed" : connection.status.get();
      if (currentStatus === "closed") throw new ConnectionClosedError(connection.id);
      if (currentStatus === "unauthorized" || currentStatus === "incompatible") {
        throw new ConnectionUnavailableError(connection.id, currentStatus);
      }
      const { signal, cleanup } = combineSignals(epochAbort.signal, init?.signal);
      try {
        const execute = (): Promise<Response> => connection.request(path, { ...init, signal } as RequestInit);
        const response = await (requestGate
          ? requestGate.scheduleRequest(connection.id, init?.method, signal, execute)
          : execute());
        if (response.status === 401) {
          const afterStatus = disposed ? "closed" : connection.status.get();
          if (afterStatus === "closed") throw new ConnectionClosedError(connection.id);
          if (afterStatus !== "open") throw new ConnectionUnavailableError(connection.id, afterStatus);
        }
        if (await isMonitoringReadOnlyResponse(response)) {
          onMonitoringReadOnly?.({ connectionId: connection.id, path });
          throw new MonitoringReadOnlyError(connection.id, path);
        }
        return response;
      } catch (error) {
        if (!isMonitoringReadOnlyError(error)) {
          const afterStatus = disposed ? "closed" : connection.status.get();
          if (afterStatus === "closed") throw new ConnectionClosedError(connection.id);
          if (afterStatus === "unauthorized" || afterStatus === "incompatible") {
            throw new ConnectionUnavailableError(connection.id, afterStatus);
          }
        }
        throw error;
      } finally {
        cleanup();
      }
    },

    events(): ServerEventStream {
      if (disposed) {
        return createClosedEventStream();
      }
      const raw = requestGate
        ? requestGate.scheduleEventOpen(connection.id, () => connection.events())
        : connection.events();
      let unsubscribeState: (() => void) | null = null;
      const release = (): void => {
        activeStreams.delete(tracked);
        if (unsubscribeState) {
          const unsub = unsubscribeState;
          unsubscribeState = null;
          unsub();
        }
      };
      const tracked: ServerEventStream = {
        on: (event, listener) => raw.on(event, listener),
        sendPresence: (frame) => raw.sendPresence?.(frame) ?? false,
        offerConsoleWindow: (report) => raw.offerConsoleWindow?.(report) ?? false,
        state: raw.state,
        close() {
          release();
          raw.close();
        },
      };
      if (raw.state.get() !== "closed") {
        activeStreams.add(tracked);
        unsubscribeState = raw.state.subscribe(() => {
          if (raw.state.get() === "closed") release();
        });
      }
      return tracked;
    },

    async socket(kind: SocketKind, fields: Readonly<Record<string, string>>): Promise<OpenedSocket> {
      const currentStatus = disposed ? "closed" : connection.status.get();
      if (currentStatus === "closed" || currentStatus === "unauthorized" || currentStatus === "incompatible") {
        throw createUnavailableSocketError(currentStatus);
      }
      let opened: OpenedSocket;
      try {
        opened = await connection.socket(kind, fields);
      } catch (error) {
        if (isSocketOpenError(error) && error.kind === "refused" && error.code === "monitoring_read_only") {
          onMonitoringReadOnly?.({
            connectionId: connection.id,
            path: kind === "remote-stream"
              ? REMOTE_STREAM_VIEWER_TICKET_PATH
              : kind === "events"
                ? EVENTS_TICKET_PATH
                : "/api/v1/agent/ticket",
          });
        }
        throw error;
      }
      const afterStatus = disposed ? "closed" : connection.status.get();
      if (afterStatus === "closed" || afterStatus === "unauthorized" || afterStatus === "incompatible") {
        try { opened.socket.close(); } catch { /* ignore */ }
        throw createUnavailableSocketError(afterStatus);
      }
      trackSocket(opened.socket);
      return opened;
    },

    mediaUrl(path: string): string {
      return connection.mediaUrl(path);
    },

    reopenByUser(): void {
      if (disposed) return;
      const current = connection.status.get();
      if (current !== "closed" && current !== "incompatible") return;
      connection.reopen();
    },

    retain<T>(key: string, create: () => T, dispose?: (value: T) => void): T {
      const existing = retained.get(key);
      if (existing) return existing.value as T;
      const value = create();
      retained.set(key, {
        value,
        dispose: dispose ? (entry) => dispose(entry as T) : undefined,
      });
      return value;
    },

    getRetained<T>(key: string): T | undefined {
      return retained.get(key)?.value as T | undefined;
    },

    subscribeStatus(listener: (status: ConnectionStatus, previous: ConnectionStatus) => void): () => void {
      statusListeners.add(listener);
      return () => { statusListeners.delete(listener); };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      conversations.dispose();
      unsubscribeConnectionStatus();
      haltTransports(new ConnectionClosedError(connection.id), true);
      closeAllStreams();
      for (const entry of retained.values()) {
        try { entry.dispose?.(entry.value); } catch { /* ignore */ }
      }
      retained.clear();
      statusListeners.clear();
    },
  };
}

/** 이 연결이 든 함대의 대표 연결 id. 어느 머신이 어느 함대에 드는지는 여기서만 정한다. */
export function fleetIdOf(connection: ServerConnection, home: ServerConnection | null): string {
  if (connection.fleetId !== undefined) return connection.fleetId;
  if (home !== null && (connection.accessPath === "wsl" || connection.accessPath === "ssh")) return home.id;
  return connection.id;
}

export interface ServerStoreRegistry {
  /** 현재 부착된 모든 서버 스토어 목록(`connections.all` 순서를 따른다). */
  readonly all: SlotValue<readonly ServerStore[]>;
  /** 이 화면이 선 함대의 대표 연결 id. 다른 함대에 갈 때만 바뀐다. 연결이 0개면 null. */
  readonly leadId: SlotValue<string | null>;
  /** 모든 서버 요청·스트림의 우선순위를 조율하는 요청 문(`request-order.md`). */
  readonly requestGate: RequestGate;
  get(connectionId: string): ServerStore | null;
  getLead(): ServerStore | null;
  /** 이 연결이 든 함대로 간다. 이미 그 함대면 아무 일도 없다. */
  openFleet(connectionId: string): void;
  disposeAll(): void;
}

export interface CreateServerStoreRegistryOptions {
  readonly connections: ConnectionSlot;
  readonly screenStorage: ScreenStorage;
  readonly requestGate?: RequestGate;
  readonly onMonitoringReadOnly?: (info: { readonly connectionId: string; readonly path: string }) => void;
}

export function createServerStoreRegistry(options: CreateServerStoreRegistryOptions): ServerStoreRegistry {
  const { connections, screenStorage, onMonitoringReadOnly } = options;
  const requestGate = options.requestGate ?? createRequestGate();
  const storesById = new Map<string, ServerStore>();
  const allListeners = new Set<() => void>();
  const leadListeners = new Set<() => void>();

  let orderedStores: readonly ServerStore[] = [];
  let currentLeadId: string | null = null;
  let disposed = false;

  const emitAll = (): void => {
    for (const listener of allListeners) listener();
  };
  const emitLead = (): void => {
    for (const listener of leadListeners) listener();
  };

  const leadIdOf = (list: readonly ServerConnection[], connection: ServerConnection): string => {
    const id = fleetIdOf(connection, connections.home ?? null);
    return list.some((candidate) => candidate.id === id) ? id : connection.id;
  };

  const pickFallbackId = (list: readonly ServerConnection[], allowPreferred: boolean): string | null => {
    const byId = new Map(list.map((c) => [c.id, c]));
    const homeId = connections.home?.id ?? null;
    const isSelectableStartupTarget = (id: string | null): id is string => {
      if (id === null) return false;
      const candidate = byId.get(id);
      if (!candidate || (homeId !== null && connections.offline?.includes(id))) return false;
      if (homeId !== null && candidate.id !== homeId && isStoppedStatus(candidate.status.get())) {
        return false;
      }
      return true;
    };
    if (allowPreferred) {
      const stored = screenStorage.device.get(ACTIVE_CONNECTION_STORAGE_KEY);
      if (isSelectableStartupTarget(stored)) return stored;
      if (isSelectableStartupTarget(connections.preferred)) return connections.preferred;
    }
    if (homeId !== null && byId.has(homeId)) return homeId;
    return list[0]?.id ?? null;
  };

  const syncConnections = (initial: boolean): void => {
    const list = connections.all.get();
    const presentIds = new Set(list.map((c) => c.id));
    let listChanged = list.length !== orderedStores.length;

    // 목록에서 완전히 사라진 연결(`manage.forget`)만 정리한다.
    // 보류 중인 `c:<id>:` 쓰기도 버려 250ms 뒤 삭제된 키가 되살아나지 않게 한다.
    for (const [id, store] of [...storesById.entries()]) {
      if (!presentIds.has(id)) {
        storesById.delete(id);
        store.dispose();
        clearConversationSession(store.sessionStorage);
        screenStorage.dropServer(id);
        listChanged = true;
      }
    }

    const nextOrdered: ServerStore[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const conn = list[i]!;
      let store = storesById.get(conn.id);
      if (!store) {
        store = createServerStore({
          connection: conn,
          screenStorage,
          requestGate,
          ...(onMonitoringReadOnly ? { onMonitoringReadOnly } : {}),
        });
        storesById.set(conn.id, store);
        listChanged = true;
      }
      if (orderedStores[i] !== store) listChanged = true;
      nextOrdered.push(store);
    }

    if (listChanged) orderedStores = nextOrdered;

    const candidate = currentLeadId !== null && presentIds.has(currentLeadId)
      ? currentLeadId
      : pickFallbackId(list, initial);
    const picked = list.find((connection) => connection.id === candidate);
    // 대표가 나중에 목록에 들어오면(중계로 닿는 함대) 그 대표로 맞춘다.
    const nextLead = picked ? leadIdOf(list, picked) : null;
    const leadChanged = nextLead !== currentLeadId;
    if (leadChanged) {
      currentLeadId = nextLead;
      requestGate.setFront(nextLead === null ? [] : [nextLead]);
    }
    if (listChanged) emitAll();
    if (leadChanged) emitLead();
  };

  syncConnections(true);
  const unsubscribeAll = connections.all.subscribe(() => {
    if (!disposed) syncConnections(false);
  });

  return {
    all: {
      get: () => orderedStores,
      subscribe(listener: () => void): () => void {
        allListeners.add(listener);
        return () => { allListeners.delete(listener); };
      },
    },
    leadId: {
      get: () => currentLeadId,
      subscribe(listener: () => void): () => void {
        leadListeners.add(listener);
        return () => { leadListeners.delete(listener); };
      },
    },
    requestGate,
    get(connectionId: string): ServerStore | null {
      return storesById.get(connectionId) ?? null;
    },
    getLead(): ServerStore | null {
      return currentLeadId === null ? null : (storesById.get(currentLeadId) ?? null);
    },
    openFleet(connectionId: string): void {
      const store = disposed ? undefined : storesById.get(connectionId);
      if (!store) return;
      const nextLead = leadIdOf(connections.all.get(), store.connection);
      if (currentLeadId === nextLead) return;
      currentLeadId = nextLead;
      requestGate.setFront([nextLead]);
      screenStorage.device.set(ACTIVE_CONNECTION_STORAGE_KEY, nextLead);
      emitLead();
    },
    disposeAll(): void {
      if (disposed) return;
      disposed = true;
      unsubscribeAll();
      for (const store of storesById.values()) store.dispose();
      storesById.clear();
      orderedStores = [];
      currentLeadId = null;
      requestGate.dispose();
      allListeners.clear();
      leadListeners.clear();
    },
  };
}
