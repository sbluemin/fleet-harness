import {
  createConnection,
  createMachineConnections,
  type MachineConnections,
  type ManagedConnection,
  type RawSocket,
} from "@fleet-console/screen/connection";
import type {
  ConnectionSlot,
  OpenedSocket,
  ServerAddResult,
  ServerConnection,
  ServerManagement,
  SlotValue,
  SocketKind,
} from "@fleet-console/screen/slots";
import {
  type LifecycleWakeReason,
  type MobileBridgeWindow,
  type NativeLinkResult,
  type NativeServerEntry,
  type NativeServerState,
  type ServerIdentityTone,
  normalizeServersSnapshot,
  readEventDetail,
  subscribeLinkResult,
} from "./bridge.js";
import type { MobileDeviceStorage } from "./device-storage.js";
import {
  type MobileServerTransport,
  type MobileSocketPrimitives,
  createMobileServerManagement,
  createMobileServerTransport,
  extractAddRetryAfterMs,
} from "./mobile-transport.js";
import { type MutableSlotValue, createSlotValue, readonlySlotValue } from "./slot-value.js";

export const ONLINE_WAKE_DEDUPE_MS = 1_000;
export const MAX_DEFERRED_EXTERNAL_ADDS = 8;

export type ServerMark = { readonly letters: string; readonly tone: ServerIdentityTone };

export interface MobileServerRecord {
  readonly id: string;
  readonly kind: "remote";
  readonly label: SlotValue<string>;
  readonly detail: SlotValue<null>;
  readonly mark: SlotValue<ServerMark | null>;
  readonly nativeState: SlotValue<NativeServerState>;
  readonly transport: MobileServerTransport;
  readonly connection: ManagedConnection;
}

interface InternalServerRecord {
  readonly id: string;
  readonly labelSlot: MutableSlotValue<string>;
  readonly detailSlot: SlotValue<null>;
  readonly markSlot: MutableSlotValue<ServerMark | null>;
  readonly nativeStateSlot: MutableSlotValue<NativeServerState>;
  readonly transport: MobileServerTransport;
  readonly connection: ManagedConnection;
  /** The machines of that server's fleet, each a connection through it. */
  readonly machines: MachineConnections;
  readonly publicRecord: MobileServerRecord;
}

export interface CreateMobileServerRuntimeOptions {
  readonly win?: MobileBridgeWindow;
  readonly fetch?: typeof globalThis.fetch;
  readonly locationHost?: () => string;
  readonly createWebSocket?: (url: string) => RawSocket;
  readonly storage?: MobileDeviceStorage;
  /** Optional clock override for deterministic tests (`online` wake deduplication). */
  readonly now?: () => number;
  /** Optional `openSocket` implementation backed by shared `openTicketedSocket`. */
  readonly openSocket?: (
    primitives: MobileSocketPrimitives,
    kind: SocketKind,
    fields: Readonly<Record<string, string>>,
  ) => Promise<OpenedSocket>;
  /** Diagnostic/test hook invoked whenever a server transitions to paired (`add` existing id, `unpaired -> ready`, or `fleet-mobile-link-result`). */
  readonly onPaired?: (id: string) => void;
  /** Diagnostic/test hook invoked whenever a lifecycle wake (`resume` | `online`) fires. */
  readonly onWake?: (reason: LifecycleWakeReason) => void;
}

export interface MobileServerRuntime {
  /** Read once at creation from `__fleetMobileServers.preferred` (spec §4.2). */
  readonly preferred: string | null;
  /** Stable per-server records in native storage order. */
  readonly records: SlotValue<readonly MobileServerRecord[]>;
  /** Control-path `ServerManagement` client (`add`, `forget`, `rename`, `scanAccessLink`). */
  readonly manage: ServerManagement;
  /** Ready-to-wire `ConnectionSlot` backed by `@fleet-console/screen/connection`. */
  readonly connectionSlot: ConnectionSlot;
  /** Subscribe to OS deep-link outcomes (`fleet-mobile-link-result`, spec §4.2). */
  onLinkResult(listener: (result: NativeLinkResult) => void): () => void;
  dispose(): void;
}

function sameMark(a: ServerMark | null, b: ServerMark | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.letters === b.letters && a.tone === b.tone;
}

/**
 * Coordinates the native server list (`__fleetMobileServers` + `fleet-mobile-servers`),
 * lifecycle wakes (`fleet-mobile-lifecycle` + `window` `"online"`),
 * per-server `ConnectionTransport` instances, and `ServerManagement`.
 */
export function createMobileServerRuntime(
  options: CreateMobileServerRuntimeOptions = {},
): MobileServerRuntime {
  const win = options.win ?? (typeof window !== "undefined" ? (window as unknown as MobileBridgeWindow) : undefined);
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  const nowFn = options.now ?? (() => Date.now());
  const locationHost =
    options.locationHost ??
    (() => win?.location?.host ?? (typeof location !== "undefined" ? location.host : ""));

  const byId = new Map<string, InternalServerRecord>();
  const recordsSlot = createSlotValue<readonly MobileServerRecord[]>(Object.freeze([]));
  const connectionsSlot = createSlotValue<readonly ServerConnection[]>(Object.freeze([]));
  const detailNull = readonlySlotValue(createSlotValue<null>(null));

  let disposed = false;

  const externalAddListeners = new Set<(result: ServerAddResult) => void>();
  let pendingExternalAdd: ServerAddResult | null = null;
  const deferredExternalSuccesses: Array<{ readonly id: string }> = [];

  const toServerAddResult = (native: NativeLinkResult): ServerAddResult => {
    if (native.ok) {
      return { ok: true, id: native.id };
    }
    const retryAfterMs = extractAddRetryAfterMs(native.reason, native.retryAfterSeconds);
    return retryAfterMs !== undefined
      ? { ok: false, reason: native.reason, retryAfterMs }
      : { ok: false, reason: native.reason };
  };

  const emitExternalAdd = (result: ServerAddResult): void => {
    if (disposed) return;
    if (externalAddListeners.size === 0) {
      // Contract v0.45: keep only the latest ready result when no listener is attached.
      pendingExternalAdd = result;
      return;
    }
    for (const listener of [...externalAddListeners]) {
      if (disposed) break;
      listener(result);
    }
  };

  const onExternalAdd = (listener: (result: ServerAddResult) => void): (() => void) => {
    if (disposed) return () => undefined;
    externalAddListeners.add(listener);
    if (pendingExternalAdd !== null) {
      const buffered = pendingExternalAdd;
      pendingExternalAdd = null;
      listener(buffered);
    }
    return () => {
      externalAddListeners.delete(listener);
    };
  };

  const notifyPaired = (id: string): void => {
    const rec = byId.get(id);
    if (!rec) return;
    rec.connection.paired();
    // A new link also reopens a server whose owner had ended the session.
    rec.connection.reopen();
    options.onPaired?.(id);
  };

  const makeRecord = (entry: NativeServerEntry): InternalServerRecord => {
    const labelSlot = createSlotValue(entry.label);
    const markSlot = createSlotValue<ServerMark | null>({ letters: entry.letters, tone: entry.tone });
    const nativeStateSlot = createSlotValue<NativeServerState>(entry.state);
    const transport = createMobileServerTransport({
      serverId: entry.id,
      initiallyClosed: entry.state === "closed",
      fetch: fetchFn,
      locationHost,
      ...(options.createWebSocket ? { createWebSocket: options.createWebSocket } : {}),
      ...(options.openSocket ? { openSocket: options.openSocket } : {}),
    });

    const label = readonlySlotValue(labelSlot);
    const mark = readonlySlotValue(markSlot);
    const nativeState = readonlySlotValue(nativeStateSlot);

    const connection = createConnection(transport, {
      id: entry.id,
      kind: "remote",
      accessPath: "remote",
      label,
      // Commodore decision 2026-12-02: origin/host/port/fingerprint never appear in detail.
      detail: detailNull,
      mark,
    });

    const machines = createMachineConnections(connection, transport);
    machines.connections.subscribe(() => publishConnections());

    const publicRecord: MobileServerRecord = {
      id: entry.id,
      kind: "remote",
      label,
      detail: detailNull,
      mark,
      nativeState,
      transport,
      connection,
    };

    return {
      id: entry.id,
      labelSlot,
      detailSlot: detailNull,
      markSlot,
      nativeStateSlot,
      transport,
      connection,
      machines,
      publicRecord,
    };
  };

  const publishConnections = (): void => {
    if (disposed) return;
    connectionsSlot.set(Object.freeze(recordsSlot.get().flatMap(({ id }) => {
      const rec = byId.get(id);
      return rec ? [rec.connection, ...rec.machines.connections.get()] : [];
    })));
  };

  const applySnapshot = (raw: unknown): string | null => {
    const snapshot = normalizeServersSnapshot(raw);
    const nextRecords: MobileServerRecord[] = [];
    const newlyPairedIds: string[] = [];

    for (const entry of snapshot.servers) {
      let existing = byId.get(entry.id);
      if (!existing) {
        existing = makeRecord(entry);
        byId.set(entry.id, existing);
      } else {
        const prevState = existing.nativeStateSlot.get();
        existing.labelSlot.set(entry.label);
        if (!sameMark(existing.markSlot.get(), entry)) {
          existing.markSlot.set({ letters: entry.letters, tone: entry.tone });
        }
        existing.nativeStateSlot.set(entry.state);
        existing.transport.syncClosedFromNative(entry.state === "closed");

        // Spec §5.1 / 2026-12-03 decision: notify `paired()` when native re-pairing (e.g. deep link)
        // moves an existing server from `unpaired` to `ready`.
        if (prevState === "unpaired" && entry.state === "ready") {
          newlyPairedIds.push(entry.id);
        }
      }
      nextRecords.push(existing.publicRecord);
    }

    // Server fields have their own slots, and machine list changes publish independently.
    const current = recordsSlot.get();
    if (nextRecords.length !== current.length || nextRecords.some((record, i) => record !== current[i])) {
      const nextIds = new Set(nextRecords.map(({ id }) => id));
      for (const [id, rec] of [...byId.entries()]) {
        if (!nextIds.has(id)) {
          byId.delete(id);
          rec.machines.dispose();
          rec.connection.dispose();
        }
      }
      recordsSlot.set(Object.freeze(nextRecords));
      publishConnections();
    }

    for (const id of newlyPairedIds) {
      notifyPaired(id);
    }

    if (deferredExternalSuccesses.length > 0) {
      // Native publishes `fleet-mobile-servers` before `fleet-mobile-link-result`. Any deferred
      // success whose `id` is still absent in the first snapshot after deferral (e.g. forgotten
      // immediately) is dropped so it cannot accumulate or fire spuriously later.
      const batch = deferredExternalSuccesses.splice(0, deferredExternalSuccesses.length);
      for (const item of batch) {
        if (disposed) break;
        if (byId.has(item.id)) {
          emitExternalAdd({ ok: true, id: item.id });
        }
      }
    }

    return snapshot.preferred;
  };

  // Read initial server snapshot once (captures `preferred` once at mount per contract §6.1).
  const preferred = applySnapshot(win?.__fleetMobileServers);

  const management = createMobileServerManagement({
    win,
    fetch: fetchFn,
    onExternalAdd,
    onServerAdded(id) {
      // Spec §5.1: when `manage.add` succeeds and returns an already-existing id, call `paired()`.
      if (byId.has(id)) {
        notifyPaired(id);
      }
    },
    onServerForgotten(id) {
      // Native already purged `c:<id>:` on disk; keep the in-memory storage mirror consistent.
      options.storage?.removeByPrefixLocal(`c:${id}:`);
    },
  });

  const onServersEvent = (event: Event): void => {
    if (disposed) return;
    const raw = readEventDetail(event) ?? win?.__fleetMobileServers;
    applySnapshot(raw);
  };

  let lastOnlineWakeAt = Number.NEGATIVE_INFINITY;

  const wakeAll = (reason: LifecycleWakeReason): void => {
    if (disposed) return;
    // Spec §5.1 / 2026-12-03 decision: wake EVERY connection regardless of its current status
    // (including `incompatible`, `reconnecting`, `open`, etc. — the shared connection decides).
    for (const rec of [...byId.values()]) {
      rec.connection.wake(reason);
    }
    options.onWake?.(reason);
  };

  const triggerOnlineWake = (): void => {
    if (disposed) return;
    const now = nowFn();
    if (now - lastOnlineWakeAt < ONLINE_WAKE_DEDUPE_MS) return;
    lastOnlineWakeAt = now;
    wakeAll("online");
  };

  const onLifecycleEvent = (event: Event): void => {
    const detail = readEventDetail(event);
    if (!detail || typeof detail !== "object") return;
    const type = (detail as Record<string, unknown>).type;
    if (type === "resume") {
      wakeAll("resume");
    } else if (type === "online") {
      triggerOnlineWake();
    }
  };

  const onWindowOnline = (): void => {
    triggerOnlineWake();
  };

  const linkResultListeners = new Set<(result: NativeLinkResult) => void>();
  const unsubscribeLinkResult = subscribeLinkResult(win, (result) => {
    if (disposed) return;
    // 2026-12-03 01:35 #1: a pin_mismatch-unauthorized target keeps native state "ready", so
    // re-pairing via OS deep link must also trigger `paired()` directly from `fleet-mobile-link-result`.
    if (result.ok) {
      notifyPaired(result.id);
    }
    for (const listener of [...linkResultListeners]) {
      if (disposed) break;
      listener(result);
    }
    if (disposed) return;
    if (result.ok && !byId.has(result.id)) {
      // Contract v0.45: defer external-add success until `connections.all` holds `id` (bounded).
      while (deferredExternalSuccesses.length >= MAX_DEFERRED_EXTERNAL_ADDS) {
        deferredExternalSuccesses.shift();
      }
      deferredExternalSuccesses.push({ id: result.id });
      return;
    }
    emitExternalAdd(toServerAddResult(result));
  });

  win?.addEventListener("fleet-mobile-servers", onServersEvent);
  win?.addEventListener("fleet-mobile-lifecycle", onLifecycleEvent);
  win?.addEventListener("online", onWindowOnline);

  const connectionSlot: ConnectionSlot = {
    all: readonlySlotValue(connectionsSlot),
    home: null,
    manage: management.manage,
    preferred,
  };

  return {
    preferred,
    records: readonlySlotValue(recordsSlot),
    manage: management.manage,
    connectionSlot,
    onLinkResult(listener: (result: NativeLinkResult) => void): () => void {
      if (disposed) return () => undefined;
      linkResultListeners.add(listener);
      return () => {
        linkResultListeners.delete(listener);
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      win?.removeEventListener("fleet-mobile-servers", onServersEvent);
      win?.removeEventListener("fleet-mobile-lifecycle", onLifecycleEvent);
      win?.removeEventListener("online", onWindowOnline);
      unsubscribeLinkResult();
      linkResultListeners.clear();
      externalAddListeners.clear();
      pendingExternalAdd = null;
      deferredExternalSuccesses.length = 0;
      management.dispose();
      for (const rec of byId.values()) {
        rec.machines.dispose();
        rec.connection.dispose();
      }
      byId.clear();
      recordsSlot.set(Object.freeze([]));
      connectionsSlot.set(Object.freeze([]));
    },
  };
}
