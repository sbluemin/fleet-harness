import { REMOTE_STREAM_VIEWER_WS_PATH } from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  createConnection,
  createTransportError,
  openTicketedSocket,
  type ClosedFlag,
  type ConnectionTransport,
  type CreateConnectionOptions,
  type JoinCause,
  type JoinOutcome,
  type ManagedConnection,
  type RawSocket,
  type TransportEventStream,
} from "@fleet-console/screen/connection";
import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import type {
  ConnectionSlot,
  FontSlot,
  OpenedSocket,
  ScreenSlots,
  ServerAddResult,
  ServerConnection,
  ServerManagement,
  ShellSlot,
  SocketKind,
} from "@fleet-console/screen/slots";

import {
  createSlotValue,
  type BrowserWebSocketLike,
  type EventSourceLike,
  type MutableSlotValue,
  type WebConnectionLocation,
} from "../src/web-connection.js";
import {
  createInDocumentPopupLayer,
  createLocalFontsPermissionWatcher,
  openSafeExternalUrl,
  queryWindowLocalFonts,
  type DeviceFontsPermission,
  type LocalFontsPermissionsProvider,
  type WebFontsWindow,
} from "../src/web-slots.js";
import {
  installWebConnectionWake,
  type InstallWebConnectionWakeOptions,
} from "../src/web-wake.js";

const AGENT_WS_PATH = "/api/v1/agent/ws";
const STATUS_PATH = "/api/v1/status";
const CONTROL_PREFIX = "/_multi";
const EXTERNAL_ADD_EVENT = "fleet-dev-multi:external-add";

export type MultiServerTone =
  | "crimson"
  | "amber"
  | "moss"
  | "teal"
  | "cerulean"
  | "indigo"
  | "plum"
  | "rose";

export interface MultiServerMark {
  readonly letters: string;
  readonly tone: MultiServerTone;
}

/** `/_multi/servers`가 내려 주는 서버 설명자. 주소·포트·쿠키·토큰은 포함하지 않는다. */
export interface MultiServerDescriptor {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly labelFixed?: boolean;
  readonly detail?: string | null;
  readonly mark?: MultiServerMark | null;
  readonly closed?: boolean;
}

export interface MultiServerBootstrapResponse {
  readonly preferred: string | null;
  readonly servers: readonly MultiServerDescriptor[];
}

export interface CreateMultiServerTransportOptions {
  readonly serverId: string;
  readonly kind: "home" | "remote";
  readonly initiallyClosed?: boolean;
  readonly location?: WebConnectionLocation;
  readonly fetch?: typeof globalThis.fetch;
  readonly createEventSource?: (url: string) => EventSourceLike;
  readonly createWebSocket?: (url: string) => BrowserWebSocketLike;
  readonly onStatusName?: (name: string) => void;
}

export interface CreateMultiServerSlotsOptions {
  readonly initialServers: readonly MultiServerDescriptor[];
  readonly preferred?: string | null;
  readonly document?: Document | null;
  readonly window?: WebFontsWindow | null;
  readonly permissions?: LocalFontsPermissionsProvider | null;
  readonly popupContainer?: HTMLElement | null;
  readonly location?: WebConnectionLocation;
  readonly fetch?: typeof globalThis.fetch;
  readonly createEventSource?: (url: string) => EventSourceLike;
  readonly createWebSocket?: (url: string) => BrowserWebSocketLike;
  readonly storage?: Pick<Storage, "length" | "key" | "removeItem"> | null;
  readonly wake?: Omit<InstallWebConnectionWakeOptions, "window" | "document">;
  readonly timers?: CreateConnectionOptions["timers"];
}

export interface MultiServerSlotsHandle {
  readonly slots: ScreenSlots;
  readonly connectionsById: ReadonlyMap<string, ManagedConnection>;
  getPopupCounts(): { readonly hold: number; readonly show: number };
  dispose(): void;
}

interface InternalServerRecord {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: MutableSlotValue<string>;
  readonly detail: MutableSlotValue<string | null>;
  readonly mark: MutableSlotValue<MultiServerMark | null>;
  labelFixed: boolean;
  readonly connection: ManagedConnection;
  readonly disposeWake: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultLocation(): WebConnectionLocation {
  if (typeof window !== "undefined" && window.location) {
    return {
      protocol: window.location.protocol,
      host: window.location.host,
      hostname: window.location.hostname,
    };
  }
  return { protocol: "http:", host: "127.0.0.1", hostname: "127.0.0.1" };
}

function assertContractPath(path: string): string {
  if (!path.startsWith("/api/v1/")) {
    throw new Error(`Invalid contract path: ${path}`);
  }
  const pathname = path.split(/[?#]/u, 1)[0] ?? "";
  if (pathname.includes("\\") || pathname.split("/").includes("..")) {
    throw new Error(`Invalid contract path: ${path}`);
  }
  return path;
}

export function relayPrefixForServer(serverId: string): string {
  return `/s/${encodeURIComponent(serverId)}`;
}

async function readClonedJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.clone().json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createNonReconnectingEventStream(source: EventSourceLike): TransportEventStream {
  const listenersByEvent = new Map<string, Set<(data: string) => void>>();
  const attachedTypes = new Set<string>();
  let onopenHandler: (() => void) | null = null;
  let onerrorHandler: (() => void) | null = null;
  let opened = false;
  let openPending = false;
  let errored = false;
  let errorPending = false;
  let closed = false;

  const closeSource = (): void => {
    try {
      source.close();
    } catch {
      // EventSource 종료 오류 무시
    }
  };

  source.onopen = () => {
    if (closed || opened) return;
    opened = true;
    if (onopenHandler !== null) onopenHandler();
    else openPending = true;
  };

  source.onerror = () => {
    if (closed || errored) return;
    errored = true;
    // 브라우저 자동 재연결을 막고 재접속 판단을 공용 createConnection에 위임한다.
    closeSource();
    if (onerrorHandler !== null) onerrorHandler();
    else errorPending = true;
  };

  return {
    get onopen() {
      return onopenHandler;
    },
    set onopen(handler) {
      onopenHandler = handler;
      if (handler !== null && openPending && !closed) {
        openPending = false;
        handler();
      }
    },
    get onerror() {
      return onerrorHandler;
    },
    set onerror(handler) {
      onerrorHandler = handler;
      if (handler !== null && errorPending && !closed) {
        errorPending = false;
        handler();
      }
    },
    on(event: string, listener: (data: string) => void): () => void {
      if (closed) return () => undefined;
      let set = listenersByEvent.get(event);
      if (!set) {
        set = new Set();
        listenersByEvent.set(event, set);
      }
      set.add(listener);
      if (!attachedTypes.has(event)) {
        attachedTypes.add(event);
        source.addEventListener(event, (rawEvent) => {
          if (closed) return;
          const data = typeof rawEvent.data === "string" ? rawEvent.data : "";
          const active = listenersByEvent.get(event);
          if (!active) return;
          for (const cb of [...active]) {
            cb(data);
          }
        });
      }
      return () => {
        set?.delete(listener);
      };
    },
    close(): void {
      if (closed) return;
      closed = true;
      openPending = false;
      errorPending = false;
      onopenHandler = null;
      onerrorHandler = null;
      source.onopen = null;
      source.onerror = null;
      listenersByEvent.clear();
      closeSource();
    },
  };
}

function parseJoinOutcome(body: Record<string, unknown> | null): JoinOutcome {
  if (!body) return { kind: "unreachable", retryAfterMs: null };
  if (body.kind === "joined") {
    const access = body.access === "full" || body.access === "monitoring" ? body.access : null;
    return { kind: "joined", access };
  }
  if (body.kind === "pairing-needed") {
    return { kind: "pairing-needed" };
  }
  if (body.kind === "ended" && typeof body.reason === "string" && body.reason.trim().length > 0) {
    return { kind: "ended", reason: body.reason.trim() };
  }
  const retryAfterMs = typeof body.retryAfterMs === "number" && Number.isFinite(body.retryAfterMs)
    ? body.retryAfterMs
    : null;
  return { kind: "unreachable", retryAfterMs };
}

/**
 * `/s/<connectionId>/api/v1/...` 단일 출처 중계용 `ConnectionTransport`.
 * 실제 Desktop(`/s/<id>/` 메인 중계)·Mobile(네이티브 게이트웨이)과 동일한 경로 규약을 탄다.
 */
export function createMultiServerTransport(
  options: CreateMultiServerTransportOptions,
): ConnectionTransport {
  const { serverId, kind } = options;
  const prefix = relayPrefixForServer(serverId);
  const loc = options.location ?? defaultLocation();
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const createEventSourceImpl = options.createEventSource
    ?? ((url: string) => new globalThis.EventSource(url) as unknown as EventSourceLike);
  const createWebSocketImpl = options.createWebSocket
    ?? ((url: string) => new globalThis.WebSocket(url) as unknown as RawSocket);

  let closedState = Boolean(options.initiallyClosed);
  const closedFlag: ClosedFlag = {
    get: () => closedState,
    set(next: boolean): void {
      closedState = next;
    },
  };

  async function request(path: string, init?: RequestInit): Promise<Response> {
    const normalized = assertContractPath(path);
    let response: Response;
    try {
      response = await fetchImpl(`${prefix}${normalized}`, init);
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      throw createTransportError("unreachable", error instanceof Error ? error.message : "Network error");
    }
    if (
      options.onStatusName
      && response.ok
      && (normalized === STATUS_PATH || normalized.startsWith(`${STATUS_PATH}?`))
    ) {
      const body = await readClonedJson(response);
      if (typeof body?.name === "string" && body.name.trim().length > 0) {
        options.onStatusName(body.name.trim());
      }
    }
    return response;
  }

  const join: ((cause: JoinCause) => Promise<JoinOutcome>) | null = kind === "home"
    ? null
    : async (cause: JoinCause): Promise<JoinOutcome> => {
      let response: Response;
      try {
        response = await fetchImpl(`${CONTROL_PREFIX}/servers/${encodeURIComponent(serverId)}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cause }),
        });
      } catch {
        return { kind: "unreachable", retryAfterMs: null };
      }
      const body = await readClonedJson(response);
      return parseJoinOutcome(body);
    };

  function openEvents(path: string): TransportEventStream {
    const normalized = assertContractPath(path);
    return createNonReconnectingEventStream(createEventSourceImpl(`${prefix}${normalized}`));
  }

  function openSocket(
    socketKind: SocketKind,
    fields: Readonly<Record<string, string>>,
  ): Promise<OpenedSocket> {
    const wsProtocol = loc.protocol === "https:" ? "wss:" : "ws:";
    const wsPath = socketKind === "remote-stream" ? REMOTE_STREAM_VIEWER_WS_PATH : AGENT_WS_PATH;
    return openTicketedSocket(
      {
        requestTicket: (ticketPath, body) =>
          fetchImpl(`${prefix}${assertContractPath(ticketPath)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
        openWithTicket: (ticket) =>
          createWebSocketImpl(
            `${wsProtocol}//${loc.host}${prefix}${wsPath}?ticket=${encodeURIComponent(ticket)}`,
          ),
      },
      socketKind,
      fields,
    );
  }

  function mediaUrl(path: string): string {
    return `${prefix}${assertContractPath(path)}`;
  }

  return {
    request,
    join,
    openEvents,
    openSocket,
    mediaUrl,
    closedFlag,
  };
}

function removeServerScopedStorageKeys(
  storage: Pick<Storage, "length" | "key" | "removeItem"> | null,
  serverId: string,
): void {
  if (!storage) return;
  const prefix = `c:${serverId}:`;
  const matching: string[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key !== null && key.startsWith(prefix)) {
        matching.push(key);
      }
    }
    for (const key of matching) {
      storage.removeItem(key);
    }
  } catch {
    // 저장소 접근 제한 무시
  }
}

function parseServerAddResult(value: unknown): ServerAddResult | null {
  if (!isRecord(value) || typeof value.ok !== "boolean") return null;
  if (value.ok === true && typeof value.id === "string" && value.id.length > 0) {
    return { ok: true, id: value.id };
  }
  if (value.ok === false && typeof value.reason === "string" && value.reason.length > 0) {
    const retryAfterMs = typeof value.retryAfterMs === "number" && Number.isFinite(value.retryAfterMs)
      ? value.retryAfterMs
      : undefined;
    return retryAfterMs !== undefined
      ? { ok: false, reason: value.reason, retryAfterMs }
      : { ok: false, reason: value.reason };
  }
  return null;
}

function parseDescriptor(value: unknown): MultiServerDescriptor | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  if (value.kind !== "home" && value.kind !== "remote") return null;
  if (typeof value.label !== "string" || value.label.length === 0) return null;
  const mark = isRecord(value.mark)
    && typeof value.mark.letters === "string"
    && typeof value.mark.tone === "string"
    ? { letters: value.mark.letters, tone: value.mark.tone as MultiServerTone }
    : null;
  return {
    id: value.id,
    kind: value.kind,
    label: value.label,
    labelFixed: value.labelFixed === true,
    detail: typeof value.detail === "string" ? value.detail : null,
    mark,
    closed: value.closed === true,
  };
}

export async function fetchMultiServerBootstrap(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
): Promise<MultiServerBootstrapResponse> {
  const response = await fetchImpl(`${CONTROL_PREFIX}/servers`, { method: "GET" });
  if (!response.ok) {
    throw new Error(`Failed to load dev-multi servers (${response.status})`);
  }
  const raw: unknown = await response.json();
  if (!isRecord(raw) || !Array.isArray(raw.servers)) {
    throw new Error("Invalid /_multi/servers payload");
  }
  const servers: MultiServerDescriptor[] = [];
  for (const item of raw.servers) {
    const parsed = parseDescriptor(item);
    if (parsed) servers.push(parsed);
  }
  return {
    preferred: typeof raw.preferred === "string" ? raw.preferred : null,
    servers,
  };
}

/**
 * 다중 서버 검증 하네스용 `ScreenSlots` 조립기.
 * `connections.manage`와 `/s/<id>/` 중계 기반 복수 `ServerConnection`을 제공한다.
 */
export function createMultiServerSlots(
  options: CreateMultiServerSlotsOptions,
): MultiServerSlotsHandle {
  const doc = options.document !== undefined
    ? options.document
    : (typeof document !== "undefined" ? document : null);
  const win = options.window !== undefined
    ? options.window
    : (typeof window !== "undefined" ? (window as unknown as WebFontsWindow) : null);
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const storage = options.storage !== undefined
    ? options.storage
    : (typeof window !== "undefined" ? (() => {
      try {
        return window.localStorage;
      } catch {
        return null;
      }
    })() : null);

  let disposed = false;
  const records: InternalServerRecord[] = [];
  const byId = new Map<string, InternalServerRecord>();
  const connectionsById = new Map<string, ManagedConnection>();
  const allConnections = createSlotValue<readonly ServerConnection[]>([]);

  function publishAll(): void {
    allConnections.set(records.map((entry) => entry.connection));
  }

  function registerServer(descriptor: MultiServerDescriptor): InternalServerRecord {
    const existing = byId.get(descriptor.id);
    if (existing) {
      if (descriptor.label && descriptor.label !== existing.label.get()) {
        existing.label.set(descriptor.label);
      }
      if (descriptor.labelFixed !== undefined) {
        existing.labelFixed = descriptor.labelFixed;
      }
      return existing;
    }

    const label = createSlotValue<string>(descriptor.label);
    const detail = createSlotValue<string | null>(descriptor.detail ?? null);
    const mark = createSlotValue<MultiServerMark | null>(descriptor.mark ?? null);
    let labelFixed = descriptor.labelFixed === true;

    const transport = createMultiServerTransport({
      serverId: descriptor.id,
      kind: descriptor.kind,
      initiallyClosed: descriptor.closed === true,
      ...(options.location !== undefined ? { location: options.location } : {}),
      fetch: fetchImpl,
      ...(options.createEventSource !== undefined ? { createEventSource: options.createEventSource } : {}),
      ...(options.createWebSocket !== undefined ? { createWebSocket: options.createWebSocket } : {}),
      onStatusName(name) {
        if (!labelFixed) {
          label.set(name);
        }
      },
    });

    const connection = createConnection(transport, {
      id: descriptor.id,
      kind: descriptor.kind,
      label,
      detail,
      mark,
      ...(options.timers !== undefined ? { timers: options.timers } : {}),
    });

    const disposeWake = installWebConnectionWake(connection, {
      window: win,
      document: doc,
      ...options.wake,
    });

    const record: InternalServerRecord = {
      id: descriptor.id,
      kind: descriptor.kind,
      label,
      detail,
      mark,
      get labelFixed() {
        return labelFixed;
      },
      set labelFixed(next: boolean) {
        labelFixed = next;
      },
      connection,
      disposeWake,
    };

    records.push(record);
    byId.set(record.id, record);
    connectionsById.set(record.id, connection);
    return record;
  }

  for (const descriptor of options.initialServers) {
    registerServer(descriptor);
  }
  publishAll();

  const homeRecord = records.find((entry) => entry.kind === "home") ?? null;

  // --- 외부 추가 결과 구독(계약 §6.1: 최근 1건 보관 후 첫 구독자에 전달) ---
  const externalAddListeners = new Set<(result: ServerAddResult) => void>();
  let pendingExternalAdd: ServerAddResult | null = null;

  const dispatchExternalAdd = (result: ServerAddResult): void => {
    if (disposed) return;
    if (externalAddListeners.size === 0) {
      pendingExternalAdd = result;
      return;
    }
    for (const listener of [...externalAddListeners]) {
      listener(result);
    }
  };

  const onExternalAddEvent = (rawEvent: Event): void => {
    const detail = (rawEvent as CustomEvent<unknown>).detail;
    const parsed = parseServerAddResult(detail);
    if (!parsed) return;
    dispatchExternalAdd(parsed);
  };

  const eventTarget = win as unknown as EventTarget | null;
  eventTarget?.addEventListener?.(EXTERNAL_ADD_EVENT, onExternalAddEvent);

  const manage: ServerManagement = {
    async add(accessLink: string): Promise<ServerAddResult> {
      if (disposed) return { ok: false, reason: "unreachable" };
      let response: Response;
      try {
        response = await fetchImpl(`${CONTROL_PREFIX}/servers`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accessLink }),
        });
      } catch {
        return { ok: false, reason: "unreachable" };
      }
      const body = await readClonedJson(response);
      if (!body || body.ok !== true || typeof body.id !== "string") {
        const parsedFailure = parseServerAddResult(body);
        return parsedFailure && !parsedFailure.ok
          ? parsedFailure
          : { ok: false, reason: "unreachable" };
      }

      const existing = byId.get(body.id);
      if (existing) {
        const updated = parseDescriptor(body.server);
        if (updated) {
          existing.label.set(updated.label);
          if (updated.labelFixed !== undefined) existing.labelFixed = updated.labelFixed;
        }
        existing.connection.paired();
        return { ok: true, id: existing.id };
      }

      const descriptor = parseDescriptor(body.server);
      if (!descriptor) {
        return { ok: false, reason: "unreachable" };
      }
      registerServer(descriptor);
      publishAll();
      return { ok: true, id: descriptor.id };
    },
    onExternalAdd(listener: (result: ServerAddResult) => void): () => void {
      externalAddListeners.add(listener);
      if (pendingExternalAdd !== null) {
        const queued = pendingExternalAdd;
        pendingExternalAdd = null;
        listener(queued);
      }
      return () => {
        externalAddListeners.delete(listener);
      };
    },
    async forget(id: string): Promise<void> {
      const index = records.findIndex((entry) => entry.id === id);
      if (index === -1) return;
      const target = records[index];
      if (!target || target.kind === "home") return;
      try {
        await fetchImpl(`${CONTROL_PREFIX}/servers/${encodeURIComponent(id)}`, { method: "DELETE" });
      } catch {
        // 중계기 종료 중이라도 로컬 정리는 완료한다.
      }
      records.splice(index, 1);
      byId.delete(id);
      connectionsById.delete(id);
      target.disposeWake();
      target.connection.dispose();
      removeServerScopedStorageKeys(storage, id);
      publishAll();
    },
    async rename(id: string, label: string): Promise<void> {
      const trimmed = label.trim();
      if (!trimmed) return;
      const target = byId.get(id);
      if (!target) return;
      const response = await fetchImpl(`${CONTROL_PREFIX}/servers/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: trimmed }),
      });
      if (!response.ok) return;
      target.labelFixed = true;
      target.label.set(trimmed);
    },
    scanAccessLink: null,
  };

  const connections: ConnectionSlot = {
    all: allConnections,
    home: homeRecord ? homeRecord.connection : null,
    manage,
    preferred: options.preferred ?? null,
  };

  const popupLayer = createInDocumentPopupLayer(doc, options.popupContainer);
  const insets = createSlotValue({ top: 0, right: 0, bottom: 0, left: 0 });
  let readySignaled = false;

  const shell: ShellSlot = {
    appVersion: null,
    layout: "auto",
    routeBase: "/console",
    signalReady: () => {
      if (readySignaled) return;
      readySignaled = true;
      doc?.documentElement?.setAttribute("data-fleet-console-ready", "");
    },
    setLocale: () => undefined,
    insets,
    setAppearance: () => undefined,
    systemBars: null,
    preferences: null,
    storage: null,
    openExternal(url: string): void {
      openSafeExternalUrl(win, url, { blockedSameOriginPrefixes: ["/_multi"] });
    },
    window: null,
    back: null,
    managed: null,
  };

  const fontScale = createSlotValue(1);
  const localFontsSupported = typeof win?.queryLocalFonts === "function";
  const permissions: LocalFontsPermissionsProvider | null = options.permissions !== undefined
    ? options.permissions
    : (typeof navigator !== "undefined" ? (navigator.permissions as unknown as LocalFontsPermissionsProvider ?? null) : null);

  const deviceFonts = createSlotValue<DeviceFontsPermission>("unavailable");
  const permissionWatcher = createLocalFontsPermissionWatcher({
    supported: localFontsSupported,
    permissions,
    window: win,
    document: doc,
    onChange(next) {
      if (!localFontsSupported) {
        deviceFonts.set("unavailable");
        return;
      }
      deviceFonts.set(next === "unknown" ? "prompt" : next);
    },
  });

  const fonts: FontSlot = {
    deviceFonts,
    bundled: SCREEN_BUNDLED_FONTS,
    scale: fontScale,
    async listDeviceFonts() {
      try {
        return await queryWindowLocalFonts(win, doc);
      } finally {
        void permissionWatcher.recheck();
      }
    },
  };

  const slots: ScreenSlots = {
    connections,
    shell,
    popups: popupLayer.slot,
    pages: null,
    fonts,
    updates: null,
  };

  return {
    slots,
    connectionsById,
    getPopupCounts: popupLayer.getCounts,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      eventTarget?.removeEventListener?.(EXTERNAL_ADD_EVENT, onExternalAddEvent);
      externalAddListeners.clear();
      permissionWatcher.dispose();
      for (const entry of records) {
        entry.disposeWake();
        entry.connection.dispose();
      }
      records.length = 0;
      byId.clear();
      connectionsById.clear();
      popupLayer.dispose();
    },
  };
}
