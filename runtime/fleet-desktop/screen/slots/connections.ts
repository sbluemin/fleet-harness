/**
 * Desktop `ConnectionSlot` implementation backed by the shared `@fleet-console/screen/connection`
 * state machine (`createConnection`) and Desktop's `ConnectionTransport` (`connection-transport.ts`).
 *
 * Division of responsibilities (Contract v0.34+ §7.1–§7.2):
 * - Shared `createConnection` owns connection status transitions, single-flight join coalescing,
 *   contract compatibility checks, SSE stream reconnection, ticket-401 retry, `wake`, and `paired`.
 * - Desktop main owns credentials, server origins, pinned fingerprints, relay enforcement, and
 *   persisted `closed` enforcement (refusing non-`"reopen"` joins while closed with `ended(closed)`).
 * - This module manages the connection list (`all`, `home`, `preferred`), `ServerManagement`
 *   (`add` with re-pair -> `paired()`, `forget`, `rename`), wake forwarding, and document teardown.
 */

import {
  createConnection,
  createMachineConnections,
  type MachineConnections,
  type CreateConnectionOptions,
  type ManagedConnection,
} from "@fleet-console/screen/connection";

import {
  sanitizeServerAddResult,
  type BridgeConnectionRecord,
  type BridgeExternalAddResult,
  type DesktopBridgeClient,
  type SanitizedServerAddResult,
} from "../bridge-client.js";
import type { ConnectionSlot, ServerConnection, ServerManagement } from "./contract.js";
import {
  bindDesktopWakeEvents,
  createBridgeSocketByteTransport,
  createDesktopConnectionTransport,
  DesktopSocketOpenError,
  RELAY_REQUEST_ID_HEADER,
  type SocketByteTransport,
  type SocketByteTransportHandle,
  type SocketByteTransportHandlers,
} from "./connection-transport.js";
import { createSlotValue, type MutableSlotValue } from "./slot-value.js";

export {
  createBridgeSocketByteTransport,
  DesktopSocketOpenError,
  RELAY_REQUEST_ID_HEADER,
  type SocketByteTransport,
  type SocketByteTransportHandle,
  type SocketByteTransportHandlers,
};

export interface DesktopServerManagement extends ServerManagement {
  /**
   * Results of OS-initiated access link additions (`fleet://join…`), following the
   * `@fleet-console/screen/slots` `ServerManagement.onExternalAdd` contract:
   * - Called once per result in completion order (identical consecutive failures fire twice).
   * - Successes fire only after `connections.all` holds `id`.
   * - While no listener is attached, only the latest result is retained and delivered once to
   *   the next listener that attaches.
   */
  readonly onExternalAdd: (listener: (result: BridgeExternalAddResult) => void) => () => void;
}

export interface DesktopConnectionSlot extends ConnectionSlot {
  readonly manage: DesktopServerManagement;
}

export interface ConnectionSlotOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly socketByteTransport?: SocketByteTransport;
  readonly requiredMinor?: number;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly timers?: CreateConnectionOptions["timers"];
  readonly targetWindow?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

interface ManagedConnectionEntry {
  readonly connection: ManagedConnection;
  readonly label: MutableSlotValue<string>;
  /** The machines of a paired fleet, each a connection through it. This computer's own are records of their own. */
  readonly machines: MachineConnections | null;
  readonly dispose: () => void;
}

function sanitizeExternalAddResult(raw: BridgeExternalAddResult): SanitizedServerAddResult {
  return sanitizeServerAddResult(raw);
}

export function createConnectionSlot(
  bridge: DesktopBridgeClient,
  options: ConnectionSlotOptions = {},
): { readonly slot: DesktopConnectionSlot; readonly setLocale: (locale: string) => void; readonly dispose: () => void } {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const socketTransport = options.socketByteTransport ?? createBridgeSocketByteTransport(bridge);

  const byId = new Map<string, ManagedConnectionEntry>();
  let homeId: string | null = bridge.bootstrap.connections.homeId;
  const preferredId: string | null = bridge.bootstrap.connections.preferredId;
  let locale = bridge.bootstrap.locale;
  let homeRecord: BridgeConnectionRecord | undefined;
  const displayLabel = (record: BridgeConnectionRecord): string => {
    if (record.kind !== "home" || record.label !== "This computer") return record.label;
    const ko = locale.toLowerCase().startsWith("ko");
    switch (bridge.bootstrap.platform) {
      case "win32": return ko ? "Windows 자체" : "Windows native";
      case "darwin": return ko ? "macOS 로컬" : "macOS local";
      default: return record.label;
    }
  };

  const reconnect =
    options.reconnectBaseMs !== undefined || options.reconnectMaxMs !== undefined
      ? {
          ...(options.reconnectBaseMs !== undefined ? { baseMs: options.reconnectBaseMs } : {}),
          ...(options.reconnectMaxMs !== undefined ? { maxMs: options.reconnectMaxMs } : {}),
        }
      : undefined;

  const createEntry = (record: BridgeConnectionRecord): ManagedConnectionEntry => {
    const label = createSlotValue<string>(displayLabel(record));
    const detail = createSlotValue<string | null>(null);
    const mark = createSlotValue<null>(null);

    const transportHandle = createDesktopConnectionTransport(bridge, record, {
      fetch: fetchImpl,
      socketByteTransport: socketTransport,
      // ConnectionSlot owns a single pagehide handler so ManagedConnection.dispose()
      // always runs before transport cancellation (preventing spurious probes on unload).
      targetWindow: null,
    });

    const connection = createConnection(transportHandle.transport, {
      id: record.id,
      ...(record.machineId !== undefined ? { machineId: record.machineId } : {}),
      kind: record.kind,
      accessPath: record.accessPath ?? (record.kind === "home" ? "loopback" : record.requiresJoin ? "remote" : undefined),
      label,
      detail,
      mark,
      ...(options.requiredMinor !== undefined ? { requiredMinor: options.requiredMinor } : {}),
      ...(reconnect ? { reconnect } : {}),
      ...(options.timers ? { timers: options.timers } : {}),
    });

    const machines = record.requiresJoin
      ? createMachineConnections(connection, transportHandle.transport, {
        ...(options.requiredMinor !== undefined ? { requiredMinor: options.requiredMinor } : {}),
        ...(reconnect ? { reconnect } : {}),
        ...(options.timers ? { timers: options.timers } : {}),
      })
      : null;
    machines?.connections.subscribe(() => publish());

    return {
      connection,
      label,
      machines,
      dispose() {
        machines?.dispose();
        connection.dispose();
        transportHandle.dispose();
      },
    };
  };

  let order: readonly string[] = [];
  const connectionList = (): readonly ServerConnection[] => order.flatMap((id) => {
    const entry = byId.get(id);
    return entry ? [entry.connection, ...(entry.machines?.connections.get() ?? [])] : [];
  });
  const publish = (): void => { all.set(connectionList()); };

  const syncRecords = (
    records: readonly BridgeConnectionRecord[],
    nextHomeId: string | null,
  ): readonly ServerConnection[] => {
    homeId = nextHomeId;
    homeRecord = records.find(record => record.id === nextHomeId);
    const seen = new Set<string>();
    order = records.map((record) => record.id);
    for (const record of records) {
      seen.add(record.id);
      let entry = byId.get(record.id);
      if (!entry) {
        entry = createEntry(record);
        byId.set(record.id, entry);
      } else {
        // Shared `createConnection` owns status, contract, and access; runtime owns only display label.
        entry.label.set(displayLabel(record));
      }
    }
    for (const [id, entry] of [...byId.entries()]) {
      if (!seen.has(id)) {
        entry.dispose();
        byId.delete(id);
      }
    }
    return connectionList();
  };

  const initialList = syncRecords(bridge.bootstrap.connections.all, bridge.bootstrap.connections.homeId);
  const all = createSlotValue<readonly ServerConnection[]>(initialList, (a, b) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  });

  const externalAddListeners = new Set<(result: BridgeExternalAddResult) => void>();
  let latestUnheardExternalAdd: BridgeExternalAddResult | null = null;
  const pendingSuccessesWaitingForList: Array<{ readonly ok: true; readonly id: string }> = [];

  /** A new link is the person asking for this server: it opens again from `unauthorized`, and from `closed` when its owner had ended the session. */
  const repaired = (id: string): void => {
    const connection = byId.get(id)?.connection;
    connection?.paired();
    connection?.reopen();
  };

  const deliverExternalAdd = (result: BridgeExternalAddResult): void => {
    if (result.ok) {
      repaired(result.id);
    }
    if (externalAddListeners.size === 0) {
      latestUnheardExternalAdd = result;
      return;
    }
    for (const listener of [...externalAddListeners]) {
      listener(result);
    }
  };

  const flushPendingExternalSuccesses = (): void => {
    if (pendingSuccessesWaitingForList.length === 0) return;
    let index = 0;
    while (index < pendingSuccessesWaitingForList.length) {
      const item = pendingSuccessesWaitingForList[index]!;
      if (byId.has(item.id)) {
        pendingSuccessesWaitingForList.splice(index, 1);
        deliverExternalAdd(item);
      } else {
        index += 1;
      }
    }
  };

  const unsubConnections = bridge.on.connectionsChanged((payload) => {
    all.set(syncRecords(payload.all, payload.homeId));
    flushPendingExternalSuccesses();
  });

  const unsubExternalAdd = bridge.on.connectionsExternalAdd((raw) => {
    const result = sanitizeExternalAddResult(raw);
    if (result.ok && !byId.has(result.id)) {
      // Guarantee: a success is NEVER reported before `connections.all` holds `id`.
      pendingSuccessesWaitingForList.push(result);
      return;
    }
    deliverExternalAdd(result);
  });

  const manage: DesktopServerManagement = {
    async add(accessLink) {
      const existingIdsBefore = new Set(byId.keys());
      const result = await bridge.connections.add({ accessLink });
      if (!result.ok) {
        return sanitizeServerAddResult(result);
      }
      // If main re-paired an existing connection (same id), notify the shared connection so
      // it transitions back through `connecting` to `open`.
      if (result.repaired === true || existingIdsBefore.has(result.id)) {
        repaired(result.id);
      }
      return { ok: true, id: result.id };
    },
    onExternalAdd(listener) {
      externalAddListeners.add(listener);
      const unsubscribe = (): void => {
        externalAddListeners.delete(listener);
      };
      if (latestUnheardExternalAdd !== null) {
        const pending = latestUnheardExternalAdd;
        latestUnheardExternalAdd = null;
        listener(pending);
      }
      return unsubscribe;
    },
    async forget(id) {
      await bridge.connections.forget({ id });
    },
    async rename(id, label) {
      await bridge.connections.rename({ id, label });
    },
  };

  const win = options.targetWindow !== undefined
    ? options.targetWindow
    : typeof window !== "undefined" ? window : null;

  const unbindWake = bindDesktopWakeEvents(
    bridge,
    () => Array.from(byId.values(), (entry) => entry.connection),
    win,
  );

  const disposeAllEntries = (): void => {
    for (const entry of [...byId.values()]) {
      entry.dispose();
    }
  };

  const onPageHide = (): void => {
    disposeAllEntries();
  };
  win?.addEventListener("pagehide", onPageHide);

  const slot: DesktopConnectionSlot = {
    all,
    get home() {
      return homeId ? (byId.get(homeId)?.connection ?? null) : null;
    },
    manage,
    preferred: preferredId,
    // An SSH server Desktop cannot reach yet may well be running, so only this computer's own distributions are judged.
    offline: bridge.bootstrap.connections.all.filter((record) => record.accessPath === "wsl"
      && bridge.bootstrap.managed.states?.find((state) => state.target === record.id)?.lifecycle !== "running").map((record) => record.id),
  };

  return {
    slot,
    setLocale(next) {
      locale = next;
      if (homeRecord) byId.get(homeRecord.id)?.label.set(displayLabel(homeRecord));
    },
    dispose() {
      unsubConnections();
      unsubExternalAdd();
      externalAddListeners.clear();
      latestUnheardExternalAdd = null;
      pendingSuccessesWaitingForList.length = 0;
      unbindWake();
      win?.removeEventListener("pagehide", onPageHide);
      disposeAllEntries();
      byId.clear();
    },
  };
}
