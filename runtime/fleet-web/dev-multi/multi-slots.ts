import { formatPresenceNegotiationHeader } from "@fleet-console/protocol/foundation/presence/contract";
import {
  createConnection,
  type ClosedFlag,
  type ConnectionTransport,
  type CreateConnectionOptions,
  type JoinCause,
  type JoinOutcome,
  type ManagedConnection,
} from "@fleet-console/screen/connection";
import type {
  ConnectionSlot,
  ScreenSlots,
  ServerAddResult,
  ServerConnection,
  ServerManagement,
} from "@fleet-console/screen/slots";

import {
  createSlotValue,
  createWebChannels,
  defaultLocation,
  isRecord,
  readClonedJson,
  type BrowserWebSocketLike,
  type MutableSlotValue,
  type WebConnectionLocation,
} from "../src/web-connection.js";
import {
  createBrowserSlots,
  openSafeExternalUrl,
  type LocalFontsPermissionsProvider,
  type WebFontsWindow,
} from "../src/web-slots.js";
import {
  installWebConnectionWake,
  type InstallWebConnectionWakeOptions,
} from "../src/web-wake.js";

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
  /** `ssh` stands for a machine the app manages, so it joins the home fleet. Otherwise a non-home server is another fleet. */
  readonly accessPath?: "ssh" | "remote";
  /** The server this machine is reached through, as on a phone. It joins that server's fleet. */
  readonly fleetId?: string;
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

export function relayPrefixForServer(serverId: string): string {
  return `/s/${encodeURIComponent(serverId)}`;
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
 * 실제 Desktop(`/s/<id>/` 메인 중계)과 동일한 경로 규약을 탄다.
 */
export function createMultiServerTransport(
  options: CreateMultiServerTransportOptions,
): ConnectionTransport {
  const { serverId, kind } = options;
  const prefix = relayPrefixForServer(serverId);
  const { fetchImpl, request, openSocket, mediaUrl } = createWebChannels(
    options,
    options.location ?? defaultLocation(),
    prefix,
    () => formatPresenceNegotiationHeader("browser"),
  );

  let closedState = Boolean(options.initiallyClosed);
  const closedFlag: ClosedFlag = {
    get: () => closedState,
    set(next: boolean): void {
      closedState = next;
    },
  };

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

  return {
    request,
    join,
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
    ...(value.accessPath === "ssh" ? { accessPath: "ssh" as const } : {}),
    ...(typeof value.fleetId === "string" ? { fleetId: value.fleetId } : {}),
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
      accessPath: descriptor.accessPath ?? (descriptor.kind === "home" ? "loopback" : "remote"),
      ...(descriptor.fleetId !== undefined ? { fleetId: descriptor.fleetId } : {}),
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
  };

  const connections: ConnectionSlot = {
    all: allConnections,
    home: homeRecord ? homeRecord.connection : null,
    manage,
    preferred: options.preferred ?? null,
  };

  const { slots, permissionWatcher, popupLayer } = createBrowserSlots(connections, doc, win, options, (common) => ({
    appVersion: null,
    ...common,
    openExternal(url: string): void {
      openSafeExternalUrl(win, url, { blockedSameOriginPrefixes: ["/_multi"] });
    },
    window: null,
    managed: null,
    // `?layout=compact` shows the phone arrangement, which this harness otherwise never uses.
    ...(new URLSearchParams(win?.location?.search ?? "").get("layout") === "compact" ? { layout: "compact" as const, mobile: true } : {}),
  }));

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
