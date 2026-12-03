import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR, type ApiContractInfo } from "@fleet-console/protocol/api/contract";
import type {
  AppUpdateState,
  BackNavigation,
  ConnectionSlot,
  ConnectionStatus,
  DevicePreferences,
  DeviceStorage,
  FontSlot,
  ManagedConsoleControls,
  ManagedServerState,
  OpenedSocket,
  PageSlot,
  PageSurface,
  PopupLayerSlot,
  ScreenSlots,
  ServerAddResult,
  ServerConnection,
  ServerEventStream,
  ServerManagement,
  ShellSlot,
  SlotValue,
  SocketLike,
  SocketOpenError,
  SystemBars,
  TitleBar,
  UpdateSlot,
  WindowControls,
} from "../../../../slots/index.js";
import type { ServerIdentityTone } from "./server-store.js";
import { assertValidAppearanceColors } from "./appearance-color.js";
import { bindScreenSlotsForTest, bindScreenStorageForTest } from "./screen-runtime.js";
import { createScreenStorage, type ScreenStorage } from "./screen-storage.js";
import { bindActiveServerForTest, notifyActiveServerSwitchForTest } from "./server-bucket.js";

export {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  notifyActiveServerSwitchForTest,
};

export interface FakeSlotValue<T> extends SlotValue<T> {
  set(next: T): void;
}

export function createFakeSlotValue<T>(initial: T): FakeSlotValue<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next: T): void {
      if (Object.is(value, next)) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

export function createSocketOpenError(
  kind: SocketOpenError["kind"],
  code: string | null,
  message?: string,
): SocketOpenError {
  const err = new Error(message ?? `Socket open failed (${kind}${code ? `: ${code}` : ""})`) as Error & {
    kind: SocketOpenError["kind"];
    code: string | null;
  };
  err.name = "SocketOpenError";
  err.kind = kind;
  err.code = code;
  return err;
}

export interface FakeSocketLike extends SocketLike {
  readonly sent: Array<string | ArrayBufferLike | ArrayBufferView>;
  readonly closeInfo: { readonly code?: number; readonly reason?: string } | null;
  /** `onmessage`가 꽂히기 전에 부르면 순서대로 쌓았다가 꽂히는 순간 전달한다(계약 v0.24). */
  receive(data: string | ArrayBuffer): void;
  /** `onclose`가 꽂히기 전에 부르면 보관했다가 꽂히는 순간 전달한다(계약 v0.24). */
  triggerClose(code?: number, reason?: string): void;
  triggerError(): void;
}

export function createFakeSocket(): FakeSocketLike {
  const sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  let readyState: 0 | 1 | 2 | 3 = 1;
  let closeInfo: { readonly code?: number; readonly reason?: string } | null = null;
  let onmessageHandler: SocketLike["onmessage"] = null;
  let oncloseHandler: SocketLike["onclose"] = null;
  let onerrorHandler: SocketLike["onerror"] = null;
  const pendingMessages: Array<{ readonly data: string | ArrayBuffer }> = [];
  let pendingClose: { readonly code: number; readonly reason: string } | null = null;

  const socket: FakeSocketLike = {
    sent,
    get closeInfo() { return closeInfo; },
    get onmessage() { return onmessageHandler; },
    set onmessage(handler) {
      onmessageHandler = handler;
      if (handler && pendingMessages.length > 0) {
        const queued = pendingMessages.splice(0, pendingMessages.length);
        for (const event of queued) {
          if (onmessageHandler !== handler) break;
          handler(event);
        }
      }
    },
    get onclose() { return oncloseHandler; },
    set onclose(handler) {
      oncloseHandler = handler;
      if (handler && pendingClose) {
        const event = pendingClose;
        pendingClose = null;
        handler(event);
      }
    },
    get onerror() { return onerrorHandler; },
    set onerror(handler) { onerrorHandler = handler; },
    get readyState() { return readyState; },
    send(data) {
      if (readyState !== 1) throw new Error("Socket is not open");
      sent.push(data);
    },
    close(code?: number, reason?: string) {
      if (readyState === 3) return;
      readyState = 3;
      const event = { code: code ?? 1000, reason: reason ?? "" };
      closeInfo = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
      if (oncloseHandler) oncloseHandler(event);
      else pendingClose = event;
    },
    receive(data) {
      if (readyState !== 1) return;
      if (onmessageHandler) onmessageHandler({ data });
      else pendingMessages.push({ data });
    },
    triggerClose(code = 1000, reason = "") {
      if (readyState === 3) return;
      readyState = 3;
      const event = { code, reason };
      closeInfo = event;
      if (oncloseHandler) oncloseHandler(event);
      else pendingClose = event;
    },
    triggerError() {
      onerrorHandler?.();
    },
  };
  return socket;
}

export interface FakeServerEventStream extends ServerEventStream {
  readonly path: string;
  readonly state: FakeSlotValue<"connecting" | "open" | "closed">;
  readonly closed: boolean;
  emit(event: string, data: string): void;
}

export function createFakeServerEventStream(path: string, initialState: "connecting" | "open" | "closed" = "open"): FakeServerEventStream {
  const state = createFakeSlotValue<"connecting" | "open" | "closed">(initialState);
  const listeners = new Map<string, Set<(data: string) => void>>();
  let closed = initialState === "closed";

  return {
    path,
    state,
    get closed() { return closed; },
    on(event: string, listener: (data: string) => void): () => void {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => { set?.delete(listener); };
    },
    close(): void {
      if (closed) return;
      closed = true;
      state.set("closed");
      listeners.clear();
    },
    emit(event: string, data: string): void {
      if (closed) return;
      const set = listeners.get(event);
      if (!set) return;
      for (const listener of set) listener(data);
    },
  };
}

export interface FakeOpenedSocket extends OpenedSocket {
  readonly socket: FakeSocketLike;
}

export interface FakeServerConnectionOptions {
  readonly id?: string;
  readonly machineId?: string;
  readonly kind?: "home" | "remote";
  readonly label?: string;
  readonly detail?: string | null;
  readonly mark?: { readonly letters: string; readonly tone: ServerIdentityTone } | null;
  readonly status?: ConnectionStatus;
  readonly access?: "full" | "monitoring" | null;
  readonly contract?: ApiContractInfo | null;
  readonly onRequest?: (path: string, init?: RequestInit) => Response | Promise<Response>;
  /** `SocketOpenError`를 던지면 `refused`·`unreachable` 실패를 흉내 낼 수 있다. */
  readonly onSocket?: (kind: "terminal" | "chat", fields: Readonly<Record<string, string>>) => FakeOpenedSocket | Promise<FakeOpenedSocket>;
  /** true(기본)이면 reopen() 호출 시 closed·incompatible → connecting → open(마이크로태스크)으로 자동 전이한다. */
  readonly autoOpenOnReopen?: boolean;
  /** `reopen()`이 불렸을 때 커스텀 동작(예: `incompatible` 유지 시뮬레이션). */
  readonly onReopen?: (status: "closed" | "incompatible") => void;
}

export interface FakeServerConnection extends ServerConnection {
  readonly label: FakeSlotValue<string>;
  readonly detail: FakeSlotValue<string | null>;
  readonly mark: FakeSlotValue<{ readonly letters: string; readonly tone: ServerIdentityTone } | null>;
  readonly status: FakeSlotValue<ConnectionStatus>;
  readonly contract: FakeSlotValue<ApiContractInfo | null>;
  readonly access: FakeSlotValue<"full" | "monitoring" | null>;
  readonly requests: ReadonlyArray<{ readonly path: string; readonly init?: RequestInit }>;
  readonly sockets: ReadonlyArray<{
    readonly kind: "terminal" | "chat";
    readonly fields: Readonly<Record<string, string>>;
    readonly socket: FakeSocketLike;
    readonly grant: OpenedSocket["grant"];
  }>;
  readonly openStreams: ReadonlyMap<string, FakeServerEventStream>;
  readonly reopenCalls: number;
  emitEvent(path: string, event: string, data: string): void;
  closeAllStreams(): void;
}

export const DEFAULT_FAKE_CONTRACT: ApiContractInfo = {
  contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
  server: { id: "fake-server-1", version: "0.0.0-test" },
  capabilities: [],
};

export function createFakeServerConnection(options: FakeServerConnectionOptions = {}): FakeServerConnection {
  const id = options.id ?? "srv-home";
  const kind = options.kind ?? "home";
  const label = createFakeSlotValue(options.label ?? "Local Console");
  const detail = createFakeSlotValue<string | null>(options.detail ?? null);
  const mark = createFakeSlotValue<{ readonly letters: string; readonly tone: ServerIdentityTone } | null>(options.mark ?? null);
  const status = createFakeSlotValue<ConnectionStatus>(options.status ?? "open");
  const contract = createFakeSlotValue<ApiContractInfo | null>(
    options.contract !== undefined ? options.contract : DEFAULT_FAKE_CONTRACT,
  );
  const access = createFakeSlotValue<"full" | "monitoring" | null>(
    options.access !== undefined ? options.access : (kind === "home" ? "full" : "full"),
  );
  const requests: Array<{ readonly path: string; readonly init?: RequestInit }> = [];
  const sockets: Array<{
    readonly kind: "terminal" | "chat";
    readonly fields: Readonly<Record<string, string>>;
    readonly socket: FakeSocketLike;
    readonly grant: OpenedSocket["grant"];
  }> = [];
  const openStreams = new Map<string, FakeServerEventStream>();
  let reopenCalls = 0;

  // 결정(connection-lifetime.md): 이벤트 스트림은 멈춤 상태를 넘어 살아남고(connecting), open 복귀 시 스스로 다시 연다.
  status.subscribe(() => {
    const current = status.get();
    if (current === "closed" || current === "unauthorized" || current === "incompatible") {
      for (const stream of openStreams.values()) {
        if (stream.state.get() !== "closed") stream.state.set("connecting");
      }
    } else if (current === "open") {
      for (const stream of openStreams.values()) {
        if (stream.state.get() !== "closed") stream.state.set("open");
      }
    }
  });

  return {
    id,
    ...(options.machineId !== undefined ? { machineId: options.machineId } : {}),
    kind,
    label,
    detail,
    mark,
    status,
    contract,
    access,
    requests,
    sockets,
    openStreams,
    get reopenCalls() { return reopenCalls; },

    async request(path: string, init?: RequestInit): Promise<Response> {
      if (status.get() === "closed") {
        throw new Error(`FakeServerConnection(${id}) is closed`);
      }
      requests.push(init !== undefined ? { path, init } : { path });
      if (options.onRequest) return await options.onRequest(path, init);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },

    events(path: string): ServerEventStream {
      const initialState = status.get() === "open" ? "open" : "connecting";
      const stream = createFakeServerEventStream(path, initialState);
      openStreams.set(path, stream);
      const originalClose = stream.close.bind(stream);
      return {
        on: (event, listener) => stream.on(event, listener),
        state: stream.state,
        close() {
          if (openStreams.get(path) === stream) openStreams.delete(path);
          originalClose();
        },
      };
    },

    async socket(socketKind: "terminal" | "chat", fields: Readonly<Record<string, string>>): Promise<OpenedSocket> {
      const currentStatus = status.get();
      if (currentStatus === "closed" || currentStatus === "unauthorized" || currentStatus === "incompatible") {
        throw createSocketOpenError("unavailable", currentStatus, `FakeServerConnection(${id}) is ${currentStatus}`);
      }
      const opened: FakeOpenedSocket = options.onSocket
        ? await options.onSocket(socketKind, fields)
        : {
            socket: createFakeSocket(),
            grant: socketKind === "terminal"
              ? {
                  role: fields.role === "viewer" ? "viewer" : "control",
                  cli: fields.cli ?? "claude",
                  commodoreId: fields.commodoreId ?? "c-fake",
                  theaterId: fields.theaterId ?? "t-fake",
                }
              : { role: "control" },
          };
      sockets.push({ kind: socketKind, fields, socket: opened.socket, grant: opened.grant });
      return opened;
    },

    mediaUrl(path: string): string {
      return `fake-media://${id}${path.startsWith("/") ? path : `/${path}`}`;
    },

    reopen(): void {
      const current = status.get();
      if (current !== "closed" && current !== "incompatible") return;
      reopenCalls += 1;
      if (options.onReopen) {
        options.onReopen(current);
        return;
      }
      status.set("connecting");
      if (options.autoOpenOnReopen !== false) {
        queueMicrotask(() => {
          if (status.get() === "connecting") status.set("open");
        });
      }
    },

    emitEvent(path: string, event: string, data: string): void {
      openStreams.get(path)?.emit(event, data);
    },

    closeAllStreams(): void {
      for (const stream of openStreams.values()) stream.close();
      openStreams.clear();
    },
  };
}

export interface FakeDeviceStorage extends DeviceStorage {
  readonly map: Map<string, string>;
  readonly reads: string[];
  readonly writes: Array<{ readonly key: string; readonly value: string | null }>;
}

export function createFakeDeviceStorage(
  initial: Readonly<Record<string, string>> = {},
  caps?: { readonly maxKeyLength?: number; readonly maxValueBytes?: number; readonly maxTotalBytes?: number },
): FakeDeviceStorage {
  const map = new Map<string, string>(Object.entries(initial));
  const reads: string[] = [];
  const writes: Array<{ readonly key: string; readonly value: string | null }> = [];
  const byteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

  return {
    map,
    reads,
    writes,
    get(key: string): string | null {
      reads.push(key);
      return map.get(key) ?? null;
    },
    set(key: string, value: string | null): void {
      if (caps?.maxKeyLength !== undefined && key.length > caps.maxKeyLength) {
        throw new Error("DeviceStorage key cap exceeded");
      }
      if (value !== null && caps?.maxValueBytes !== undefined && byteLength(value) > caps.maxValueBytes) {
        throw new Error("DeviceStorage value cap exceeded");
      }
      if (value !== null && caps?.maxTotalBytes !== undefined) {
        let total = byteLength(key) + byteLength(value);
        for (const [k, v] of map.entries()) {
          if (k === key) continue;
          total += byteLength(k) + byteLength(v);
        }
        if (total > caps.maxTotalBytes) throw new Error("DeviceStorage total cap exceeded");
      }
      writes.push({ key, value });
      if (value === null) map.delete(key);
      else map.set(key, value);
    },
  };
}

export interface FakePageSlot extends PageSlot {
  readonly viewport: FakeSlotValue<{ readonly width: number; readonly height: number } | null>;
  readonly attached: Map<string, { readonly surface: PageSurface; readonly host: HTMLElement }>;
  readonly selectedSpaces: Array<{ readonly surface: PageSurface; readonly spaceId: string }>;
  readonly focusedWindows: PageSurface[];
  readonly closedWindows: PageSurface[];
  readonly forwardedShortcuts: readonly (readonly string[])[];
  setPresentation(surface: PageSurface, next: "attached" | "detached" | "none"): void;
  emitHostRequest(request: { readonly surface: PageSurface; readonly action: "show" | "hide" }): void;
  emitAttachment(attachment: { readonly surface: PageSurface; readonly kind: "screenshot" | "annotation"; readonly image: Blob }): boolean;
}

function surfaceKey(surface: PageSurface): string {
  return `${surface.connectionId}:${surface.surfaceId}`;
}

export function createFakePageSlot(): FakePageSlot {
  const viewport = createFakeSlotValue<{ readonly width: number; readonly height: number } | null>(null);
  const attached = new Map<string, { readonly surface: PageSurface; readonly host: HTMLElement }>();
  const presentations = new Map<string, FakeSlotValue<"attached" | "detached" | "none">>();
  const selectedSpaces: Array<{ readonly surface: PageSurface; readonly spaceId: string }> = [];
  const focusedWindows: PageSurface[] = [];
  const closedWindows: PageSurface[] = [];
  const forwardedShortcuts: Array<readonly string[]> = [];
  const hostRequestListeners = new Set<(req: { readonly surface: PageSurface; readonly action: "show" | "hide" }) => void>();
  const attachmentListeners = new Set<(att: { readonly surface: PageSurface; readonly kind: "screenshot" | "annotation"; readonly image: Blob }) => boolean>();

  const ensurePresentation = (surface: PageSurface): FakeSlotValue<"attached" | "detached" | "none"> => {
    const key = surfaceKey(surface);
    let slot = presentations.get(key);
    if (!slot) {
      slot = createFakeSlotValue<"attached" | "detached" | "none">("none");
      presentations.set(key, slot);
    }
    return slot;
  };

  return {
    viewport,
    attached,
    selectedSpaces,
    focusedWindows,
    closedWindows,
    forwardedShortcuts,
    attach(surface: PageSurface, host: HTMLElement): () => void {
      const key = surfaceKey(surface);
      attached.set(key, { surface, host });
      ensurePresentation(surface).set("attached");
      return () => {
        if (attached.get(key)?.host === host) {
          attached.delete(key);
          if (ensurePresentation(surface).get() === "attached") ensurePresentation(surface).set("none");
        }
      };
    },
    selectSpace(surface: PageSurface, spaceId: string): void {
      selectedSpaces.push({ surface, spaceId });
    },
    presentation(surface: PageSurface): SlotValue<"attached" | "detached" | "none"> {
      return ensurePresentation(surface);
    },
    focusWindow(surface: PageSurface): void {
      focusedWindows.push(surface);
    },
    closeWindow(surface: PageSurface): void {
      if (ensurePresentation(surface).get() !== "detached") return;
      closedWindows.push(surface);
      ensurePresentation(surface).set("none");
    },
    onHostRequest(listener): () => void {
      hostRequestListeners.add(listener);
      return () => { hostRequestListeners.delete(listener); };
    },
    onAttachment(listener): () => void {
      attachmentListeners.add(listener);
      return () => { attachmentListeners.delete(listener); };
    },
    setForwardedShortcuts(chords: readonly string[]): void {
      forwardedShortcuts.push([...chords]);
    },
    setPresentation(surface: PageSurface, next: "attached" | "detached" | "none"): void {
      ensurePresentation(surface).set(next);
    },
    emitHostRequest(request): void {
      for (const listener of hostRequestListeners) listener(request);
    },
    emitAttachment(attachment): boolean {
      for (const listener of attachmentListeners) {
        if (listener(attachment)) return true;
      }
      return false;
    },
  };
}

export interface FakeManagedConsoleControls extends ManagedConsoleControls {
  readonly states: FakeSlotValue<ReadonlyMap<string, ManagedServerState>>;
  readonly targets: FakeSlotValue<readonly string[]>;
  readonly states: FakeSlotValue<ReadonlyMap<string, ManagedServerState>>;
  readonly runCalls: Array<{ readonly target: string; readonly action: "start" | "restart" | "stop" }>;
  readonly permissionCalls: Array<{ readonly target: string; readonly kind: "screen-recording" | "accessibility" }>;
  readonly openAddManagedCalls: number;
  readonly openDetailsCalls: string[];
  readonly captureWindowCalls: Array<{ readonly target: string; readonly windowId: string }>;
}

export function createFakeManagedConsoleControls(
  initialTargets: readonly string[] = ["srv-home"],
): FakeManagedConsoleControls {
  const targets = createFakeSlotValue<readonly string[]>(initialTargets);
  const runCalls: Array<{ readonly target: string; readonly action: "start" | "restart" | "stop" }> = [];
  const permissionCalls: Array<{ readonly target: string; readonly kind: "screen-recording" | "accessibility" }> = [];
  const openDetailsCalls: string[] = [];
  const captureWindowCalls: Array<{ readonly target: string; readonly windowId: string }> = [];
  let openAddManagedCalls = 0;

  return {
    targets,
    states: createFakeSlotValue<ReadonlyMap<string, ManagedServerState>>(new Map()),
    runCalls,
    permissionCalls,
    get openAddManagedCalls() { return openAddManagedCalls; },
    openDetailsCalls,
    captureWindowCalls,
    async run(target, action) {
      runCalls.push({ target, action });
      return { ok: true };
    },
    requestPermission: async (target, kind) => {
      permissionCalls.push({ target, kind });
    },
    openAddManaged: () => {
      openAddManagedCalls += 1;
    },
    openDetails: (target) => {
      openDetailsCalls.push(target);
    },
    captureWindow: async (target, windowId) => {
      captureWindowCalls.push({ target, windowId });
      return { ok: false, reason: "unavailable" };
    },
  };
}

export interface FakeServerManagementOptions {
  readonly onAdd?: (accessLink: string) => ServerAddResult | Promise<ServerAddResult>;
  readonly onForget?: (id: string) => void | Promise<void>;
  readonly onRename?: (id: string, label: string) => void | Promise<void>;
  readonly scanAccessLink?: (() => Promise<string | null>) | null;
  /** false이면 `onExternalAdd`를 `null`로 둔다(기본값 true). */
  readonly supportExternalAdd?: boolean;
}

export interface FakeServerManagement extends ServerManagement {
  readonly addCalls: string[];
  readonly forgetCalls: string[];
  readonly renameCalls: Array<{ readonly id: string; readonly label: string }>;
  readonly listenerCount: number;
  /**
   * 런타임이 OS 링크 등으로 스스로 시작한 서버 추가 결과를 발행한다(계약 v0.45 `ServerManagement.onExternalAdd`).
   * - 리스너가 있으면 즉시 전달한다(같은 실패를 두 번 발행하면 두 번 전달).
   * - 리스너가 없으면 마지막 결과 하나만 보관했다가 다음 리스너가 붙는 순간 전달하고 비운다.
   */
  emitExternalAdd(result: ServerAddResult): void;
}

export function createFakeServerManagement(options: FakeServerManagementOptions = {}): FakeServerManagement {
  const addCalls: string[] = [];
  const forgetCalls: string[] = [];
  const renameCalls: Array<{ readonly id: string; readonly label: string }> = [];
  const listeners = new Set<(result: ServerAddResult) => void>();
  let pendingExternalAdd: ServerAddResult | null = null;
  const supportExternalAdd = options.supportExternalAdd !== false;

  return {
    addCalls,
    forgetCalls,
    renameCalls,
    get listenerCount() { return listeners.size; },
    async add(accessLink: string): Promise<ServerAddResult> {
      addCalls.push(accessLink);
      if (options.onAdd) return await options.onAdd(accessLink);
      return { ok: true, id: `srv-added-${addCalls.length}` };
    },
    onExternalAdd: supportExternalAdd
      ? (listener: (result: ServerAddResult) => void): (() => void) => {
          listeners.add(listener);
          if (pendingExternalAdd !== null) {
            const buffered = pendingExternalAdd;
            pendingExternalAdd = null;
            listener(buffered);
          }
          return () => { listeners.delete(listener); };
        }
      : null,
    async forget(id: string): Promise<void> {
      forgetCalls.push(id);
      await options.onForget?.(id);
    },
    async rename(id: string, label: string): Promise<void> {
      renameCalls.push({ id, label });
      await options.onRename?.(id, label);
    },
    scanAccessLink: options.scanAccessLink !== undefined ? options.scanAccessLink : null,
    emitExternalAdd(result: ServerAddResult): void {
      if (!supportExternalAdd) return;
      if (listeners.size === 0) {
        pendingExternalAdd = result;
        return;
      }
      for (const listener of [...listeners]) {
        listener(result);
      }
    },
  };
}

export interface FakeScreenSlotsBundle {
  readonly slots: ScreenSlots;
  readonly connections: {
    readonly all: FakeSlotValue<readonly ServerConnection[]>;
    readonly primary: FakeServerConnection | null;
  };
  readonly manage: FakeServerManagement | null;
  readonly storage: FakeDeviceStorage;
  readonly popups: {
    readonly root: FakeSlotValue<HTMLElement | null>;
    readonly getHoldCount: () => number;
    readonly getShowCount: () => number;
  };
  readonly shell: {
    readonly insets: FakeSlotValue<{ readonly top: number; readonly right: number; readonly bottom: number; readonly left: number }>;
    readonly locales: string[];
    readonly appearances: Array<Parameters<ShellSlot["setAppearance"]>[0]>;
    readonly openedExternal: string[];
    readonly getSignalReadyCalls: () => number;
    readonly titleBarBands: number[];
    readonly titleBarCutouts: FakeSlotValue<{ readonly bandHeight: number; readonly leading: { readonly width: number; readonly height: number } | null; readonly trailing: { readonly width: number; readonly height: number } | null }>;
    readonly titleBarTransparentCalls: boolean[];
  };
  readonly pages: FakePageSlot | null;
  readonly managed: FakeManagedConsoleControls | null;
  readonly fonts: { readonly deviceFonts: FakeSlotValue<"granted" | "prompt" | "denied" | "unavailable"> };
}

export interface CreateFakeScreenSlotsOptions {
  readonly connections?: readonly FakeServerConnection[];
  readonly home?: FakeServerConnection | null;
  readonly preferred?: string | null;
  readonly manage?: ServerManagement | null;
  /** true이면 `createFakeServerManagement()`를 생성해 `slots.connections.manage`와 `bundle.manage`에 꽂는다. */
  readonly withManage?: boolean | FakeServerManagementOptions;
  readonly layout?: ShellSlot["layout"];
  readonly appVersion?: string | null;
  /** 기본값 `""`(앱 출처 뿌리). 웹·모바일을 흉내 낼 때는 `"/console"`. */
  readonly routeBase?: string;
  readonly withWindow?: boolean;
  readonly withSystemBars?: boolean;
  readonly withPreferences?: boolean;
  readonly withStorage?: boolean;
  readonly storageInitial?: Readonly<Record<string, string>>;
  readonly withBack?: boolean;
  readonly withManaged?: boolean;
  readonly withPages?: boolean;
  readonly withUpdates?: boolean;
  readonly popupRoot?: HTMLElement | null;
}

export function createFakeScreenSlots(options: CreateFakeScreenSlotsOptions = {}): FakeScreenSlotsBundle {
  const initialConnections = options.connections ?? [createFakeServerConnection()];
  const allConnections = createFakeSlotValue<readonly ServerConnection[]>(initialConnections);
  const home = options.home !== undefined ? options.home : (initialConnections.find((c) => c.kind === "home") ?? null);
  const storage = createFakeDeviceStorage(options.storageInitial);
  const insets = createFakeSlotValue({ top: 0, right: 0, bottom: 0, left: 0 });
  const appearances: Array<Parameters<ShellSlot["setAppearance"]>[0]> = [];
  const locales: string[] = [];
  const openedExternal: string[] = [];
  let signalReadyCalls = 0;
  let holdCount = 0;
  let showCount = 0;

  const titleBarBands: number[] = [];
  const titleBarCutouts = createFakeSlotValue<{
    readonly bandHeight: number;
    readonly leading: { readonly width: number; readonly height: number } | null;
    readonly trailing: { readonly width: number; readonly height: number } | null;
  }>({ bandHeight: 52, leading: null, trailing: null });
  const titleBarTransparentCalls: boolean[] = [];

  const titleBar: TitleBar = {
    setBand(height) {
      titleBarBands.push(height);
      const current = titleBarCutouts.get();
      titleBarCutouts.set({ ...current, bandHeight: height });
    },
    cutouts: titleBarCutouts,
    setBackdropTransparent: (transparent) => { titleBarTransparentCalls.push(transparent); },
  };

  const windowControls: WindowControls | null = options.withWindow
    ? {
        state: createFakeSlotValue({ fullscreen: false, maximized: false, focused: true }),
        minimize: () => undefined,
        toggleMaximize: () => undefined,
        close: () => undefined,
        titleBar,
      }
    : null;

  const systemBars: SystemBars | null = options.withSystemBars
    ? { setSurfaces: () => undefined, setEdgeToEdge: () => undefined }
    : null;

  const preferences: DevicePreferences | null = options.withPreferences
    ? (() => {
        const colorMode = createFakeSlotValue<"system" | "dark" | "light">("system");
        const textSize = createFakeSlotValue<"small" | "default" | "large">("default");
        const systemScheme = createFakeSlotValue<"dark" | "light">("dark");
        return {
          colorMode,
          setColorMode: (mode) => colorMode.set(mode),
          textSize,
          setTextSize: (size) => textSize.set(size),
          systemScheme,
        };
      })()
    : null;

  const backHandlers: Array<() => boolean> = [];
  const back: BackNavigation | null = options.withBack
    ? {
        register(handler) {
          backHandlers.push(handler);
          return () => {
            const idx = backHandlers.lastIndexOf(handler);
            if (idx >= 0) backHandlers.splice(idx, 1);
          };
        },
      }
    : null;

  const managed = options.withManaged ? createFakeManagedConsoleControls(home ? [home.id] : []) : null;
  const pages = options.withPages ? createFakePageSlot() : null;
  const popupRoot = createFakeSlotValue<HTMLElement | null>(options.popupRoot ?? null);

  const popups: PopupLayerSlot = {
    root: popupRoot,
    hold() {
      holdCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holdCount = Math.max(0, holdCount - 1);
      };
    },
    show() {
      showCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        showCount = Math.max(0, showCount - 1);
      };
    },
  };

  const deviceFonts = createFakeSlotValue<"granted" | "prompt" | "denied" | "unavailable">("unavailable");
  const fonts: FontSlot = {
    deviceFonts,
    listDeviceFonts: async () => [],
    bundled: ["Manrope", "JetBrains Mono"],
    scale: createFakeSlotValue(1),
  };

  const updates: UpdateSlot | null = options.withUpdates
    ? {
        state: createFakeSlotValue<AppUpdateState>({ phase: "idle" }),
        check: async () => undefined,
        download: async () => undefined,
        install: async () => undefined,
      }
    : null;

  const fakeManage = options.manage === undefined && options.withManage
    ? createFakeServerManagement(typeof options.withManage === "object" ? options.withManage : undefined)
    : null;

  const connectionSlot: ConnectionSlot = {
    all: allConnections,
    home,
    manage: options.manage !== undefined ? options.manage : fakeManage,
    preferred: options.preferred ?? null,
  };

  const shell: ShellSlot = {
    appVersion: options.appVersion ?? null,
    routeBase: options.routeBase ?? "",
    layout: options.layout ?? "auto",
    signalReady: () => { signalReadyCalls += 1; },
    setLocale: (locale) => { locales.push(locale); },
    insets,
    setAppearance: (appearance) => {
      assertValidAppearanceColors(appearance);
      appearances.push(appearance);
    },
    systemBars,
    preferences,
    storage: options.withStorage === false ? null : storage,
    openExternal: (url) => { openedExternal.push(url); },
    window: windowControls,
    back,
    managed,
  };

  return {
    slots: { connections: connectionSlot, shell, popups, pages, fonts, updates },
    connections: { all: allConnections, primary: initialConnections[0] ?? null },
    manage: fakeManage,
    storage,
    popups: { root: popupRoot, getHoldCount: () => holdCount, getShowCount: () => showCount },
    shell: {
      insets,
      locales,
      appearances,
      openedExternal,
      getSignalReadyCalls: () => signalReadyCalls,
      titleBarBands,
      titleBarCutouts,
      titleBarTransparentCalls,
    },
    pages,
    managed,
    fonts: { deviceFonts },
  };
}

export interface BoundTestStorage {
  readonly storage: ScreenStorage;
  readonly device: FakeDeviceStorage;
  unbind(): void;
}

/**
 * `mountScreen` 없이 화면 모듈을 부르는 단위 시험에서 저장소 창구를 명시적으로 묶는 도우미.
 * `afterEach`에서 `unbind()`를 불러 정돈한다.
 */
export function bindTestStorage(options?: {
  readonly initial?: Readonly<Record<string, string>>;
  readonly backend?: DeviceStorage | null;
  readonly coalesceMs?: number;
}): BoundTestStorage {
  const device = createFakeDeviceStorage(options?.initial);
  const backend = options?.backend !== undefined ? options.backend : device;
  const storage = createScreenStorage({
    backend,
    ...(options?.coalesceMs !== undefined ? { coalesceMs: options.coalesceMs } : {}),
  });
  const releaseFormal = bindScreenStorageForTest(storage);
  let unbound = false;
  return {
    storage,
    device,
    unbind(): void {
      if (unbound) return;
      unbound = true;
      releaseFormal();
      storage.dispose();
    },
  };
}

export * from "../../../../connection/testing.js";
