import {
  PRESENCE_EVENTS,
  PRESENCE_MAX_DEVICES_PER_LIST,
  PRESENCE_PROTOCOL_VERSION,
  PRESENCE_RATE_LIMITS,
  PRESENCE_TIMINGS,
  createCursorHiddenClientPayload,
  isAllowedPresenceTargetAnchor,
  parsePresenceActivityClientPayload,
  parsePresenceClickClientPayload,
  parsePresenceCursorClientPayload,
  parsePresenceTarget,
  sanitizePresenceDeviceName,
  supportsDetailedPresence,
  type PresenceActivityClientPayload,
  type PresenceActivityMode,
  type PresenceActivityServerPayload,
  type PresenceClickServerPayload,
  type PresenceCursorServerPayload,
  type PresenceDeviceKind,
  type PresenceDeviceRow,
  type PresenceDevicesPayload,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import {
  OBJECTIVE_PHONE_HANDOFF_EVENT,
  OBJECTIVE_PHONE_HANDOFF_VERSION,
  isPhoneHandoffDeviceKind,
  type ObjectivePhoneHandoffPayload,
  type ObjectivePhoneHandoffTarget,
  type PhoneHandoffDeviceKind,
} from "@fleet-console/protocol/features/objectives/shared/phone-handoff";
import {
  createPresenceRateLimiter,
  createPresenceSeqTracker,
  type PresenceRateLimiter,
  type PresenceSeqTracker,
} from "@fleet-console/protocol/foundation/presence/state";

export interface PresenceConnectionContext {
  readonly audience: "local" | "remote";
  readonly sessionHandle: string | null;
  readonly pairingId: string | null;
  readonly access: "full" | "monitoring" | null;
  readonly kind: PresenceDeviceKind;
  readonly profileKey?: string;
  readonly deviceName?: string | null;
  readonly objectiveHandoffVersion?: number | null;
  readonly send: (event: string, payload: unknown) => boolean | void;
  readonly isLive: () => boolean;
  readonly isCongested?: () => boolean;
}

export type PhoneHandoffSendResult =
  | { readonly ok: true; readonly deviceId: string; readonly deviceName: string; readonly kind: PhoneHandoffDeviceKind }
  | { readonly ok: false; readonly code: "target_not_found" | "target_offline" | "target_unauthorized" | "target_unsupported" | "delivery_failed" };

export type PresenceDropReason =
  | "unknown_socket"
  | "not_live"
  | "forbidden_kind"
  | "invalid_json"
  | "invalid_payload"
  | "unsupported_version"
  | "stale_seq"
  | "unauthorized_target"
  | "unauthorized_anchor"
  | "rate_limited"
  | "no_audience"
  | "congested";

export interface PresenceHubDiagnostics {
  readonly deviceCount: number;
  readonly socketCount: number;
  readonly dropped: Readonly<Record<PresenceDropReason, number>>;
}

export interface PresenceHubDeps {
  /**
   * Verify whether a connection may view `target` on target transition (activity changes).
   * Must be cheap/in-memory on hot paths; never called per cursor/click once cached on the socket.
   */
  readonly canViewTarget: (context: PresenceConnectionContext, target: string) => boolean;
  /**
   * Optional check that an anchor actually belongs to `target` (e.g. `card:<id>` belongs to `board:<boardId>`).
   * Called only after `isAllowedPresenceTargetAnchor(target, anchor)` passes.
   */
  readonly canUseAnchor?: (context: PresenceConnectionContext, target: string, anchor: string) => boolean;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
  readonly disconnectGraceMs?: number;
}

export interface PresenceHub {
  register(context: PresenceConnectionContext): number;
  handleMessage(socketId: number, raw: unknown): void;
  disconnect(socketId: number): void;
  revokeSession(sessionHandle: string): void;
  revokePairing(pairingId: string): void;
  invalidateTarget(target: string): void;
  listPhoneHandoffTargets(): readonly ObjectivePhoneHandoffTarget[];
  sendPhoneHandoff(deviceId: string, payload: ObjectivePhoneHandoffPayload): PhoneHandoffSendResult;
  flushPendingCursors(): void;
  diagnostics(): PresenceHubDiagnostics;
  dispose(): void;
}

interface ActivityState {
  surface: PresenceSurface;
  target: string | null;
  mode: PresenceActivityMode;
  /** Cached result of `canViewTarget` for the current `target`, cleared on target change/invalidation. */
  authorizedTarget: string | null;
}

interface PendingActivityEntry {
  readonly socketId: number;
  readonly socketGeneration: number;
  readonly data: PresenceActivityClientPayload;
}

interface PendingCursorEntry {
  readonly sample: PresenceCursorServerPayload;
  readonly queuedAtMs: number;
  readonly senderId: string;
  readonly senderSocketId: number;
  readonly senderGeneration: number;
}

interface SocketEntry {
  readonly id: number;
  readonly generation: number;
  readonly context: PresenceConnectionContext;
  readonly deviceKey: string;
  readonly detailed: boolean;
  readonly inboundSeq: PresenceSeqTracker;
  readonly pendingCursorsByDevice: Map<string, PendingCursorEntry>;
  /** Target -> last emitted `enabled` boolean for this representative socket. */
  readonly audienceSent: Map<string, boolean>;
  outboundRev: number;
  activity: ActivityState | null;
  closed: boolean;
}

interface DeviceEntry {
  readonly key: string;
  readonly id: string;
  readonly name: string;
  readonly kind: PresenceDeviceKind;
  readonly sessionHandles: Set<string>;
  readonly pairingIds: Set<string>;
  readonly sockets: Map<number, SocketEntry>;
  readonly outboundSeq: PresenceSeqTracker;
  readonly rateLimiter: PresenceRateLimiter;
  state: "online" | "away";
  awayGeneration: number;
  awayTimer: unknown | null;
  pendingActivity: PendingActivityEntry | null;
  pendingActivityTimer: unknown | null;
  representativeSocketId: number | null;
  latestActivity: PresenceActivityServerPayload | null;
}

const MAX_INBOUND_EVENTS = new Set<string>([
  PRESENCE_EVENTS.activity,
  PRESENCE_EVENTS.cursor,
  PRESENCE_EVENTS.click,
]);

function createEmptyDropCounts(): Record<PresenceDropReason, number> {
  return {
    unknown_socket: 0,
    not_live: 0,
    forbidden_kind: 0,
    invalid_json: 0,
    invalid_payload: 0,
    unsupported_version: 0,
    stale_seq: 0,
    unauthorized_target: 0,
    unauthorized_anchor: 0,
    rate_limited: 0,
    no_audience: 0,
    congested: 0,
  };
}

function deriveDeviceKey(context: PresenceConnectionContext, socketId: number): string {
  if (context.audience === "remote") {
    // Remote listeners always group by pairing identity and ignore client-supplied profileKey.
    if (context.pairingId) return `remote:pairing:${context.pairingId}`;
    if (context.sessionHandle) return `remote:session:${context.sessionHandle}`;
    return `remote:socket:${socketId}`;
  }
  if (context.kind === "desktop") {
    return "local:desktop";
  }
  if (context.kind === "browser" && context.profileKey) {
    return `local:browser:${context.profileKey}`;
  }
  return `local:${context.kind}:${socketId}`;
}

function decodeRawMessage(raw: unknown): string | null {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  if (Array.isArray(raw) && raw.every((chunk) => Buffer.isBuffer(chunk))) {
    return Buffer.concat(raw).toString("utf8");
  }
  return null;
}

function isTargetPointerCapable(target: string): boolean {
  const parsed = parsePresenceTarget(target);
  if (!parsed) return false;
  return parsed.kind !== "review-queue" && parsed.kind !== "world-mailbox";
}

/**
 * Pure in-memory real-time presence hub attached to the unified console events WebSocket.
 * - Never performs disk I/O or extends authentication session idle TTL.
 * - Separates device list (`presence:devices`, allowed for mobile & monitoring) from
 *   detailed events (`activity`, `audience`, `cursor`, `click`, full desktop/browser only).
 * - Uses per-socket monotonic `rev` and `seq`, per-device rate limits, and latest-wins
 *   coalescing under receiver congestion.
 */
export function createPresenceHub(deps: PresenceHubDeps): PresenceHub {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((cb: () => void, ms: number) => {
    const timer = setTimeout(cb, ms);
    if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
      timer.unref();
    }
    return timer;
  });
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const disconnectGraceMs = deps.disconnectGraceMs ?? PRESENCE_TIMINGS.disconnectGraceMs;

  const devicesByKey = new Map<string, DeviceEntry>();
  const devicesById = new Map<string, DeviceEntry>();
  const socketsById = new Map<number, SocketEntry>();
  const dropped = createEmptyDropCounts();
  let nextSocketId = 1;
  let nextSocketGen = 1;
  let nextDeviceNum = 1;
  const fallbackIndexByKind: Record<PresenceDeviceKind, number> = {
    desktop: 0,
    browser: 0,
    ios: 0,
    android: 0,
  };
  const CURSOR_FLUSH_RETRY_MS = Math.ceil(PRESENCE_RATE_LIMITS.cursor.minIntervalMs);
  let cursorFlushTimer: unknown | null = null;
  let disposed = false;

  function clearCursorFlushTimer(): void {
    if (cursorFlushTimer !== null) {
      clearTimer(cursorFlushTimer);
      cursorFlushTimer = null;
    }
  }

  function scheduleCursorFlush(): void {
    if (disposed || cursorFlushTimer !== null) return;
    cursorFlushTimer = setTimer(() => {
      cursorFlushTimer = null;
      flushPendingCursors();
    }, CURSOR_FLUSH_RETRY_MS);
  }

  function clearPendingActivity(device: DeviceEntry): void {
    if (device.pendingActivityTimer !== null) {
      clearTimer(device.pendingActivityTimer);
      device.pendingActivityTimer = null;
    }
    device.pendingActivity = null;
  }

  function drop(reason: PresenceDropReason): void {
    dropped[reason] += 1;
  }

  function safeSend(socket: SocketEntry, event: string, payload: unknown): boolean {
    if (socket.closed) return false;
    if (!socket.context.isLive()) {
      drop("not_live");
      return false;
    }
    try {
      const written = socket.context.send(event, payload);
      return written !== false;
    } catch {
      return false;
    }
  }

  function buildDevicesRows(): PresenceDeviceRow[] {
    const rows: PresenceDeviceRow[] = [];
    for (const device of devicesByKey.values()) {
      rows.push({
        id: device.id,
        name: device.name,
        kind: device.kind,
        state: device.state,
      });
    }
    return rows;
  }

  function sendDevicesToSocket(socket: SocketEntry, rows: readonly PresenceDeviceRow[]): void {
    if (socket.closed) return;
    if (!socket.context.isLive()) {
      drop("not_live");
      return;
    }
    socket.outboundRev += 1;
    const payload: PresenceDevicesPayload = {
      v: PRESENCE_PROTOCOL_VERSION,
      rev: socket.outboundRev,
      selfId: socket.deviceKey ? (devicesByKey.get(socket.deviceKey)?.id ?? "") : "",
      devices: rows,
    };
    if (!payload.selfId) return;
    safeSend(socket, PRESENCE_EVENTS.devices, payload);
  }

  function broadcastDevices(excludeSocketId?: number): void {
    if (disposed || devicesByKey.size === 0) return;
    const rows = buildDevicesRows();
    for (const socket of socketsById.values()) {
      if (socket.closed || socket.id === excludeSocketId) continue;
      sendDevicesToSocket(socket, rows);
    }
  }

  function getRepresentativeSocket(device: DeviceEntry): SocketEntry | null {
    if (device.representativeSocketId === null) return null;
    const sock = device.sockets.get(device.representativeSocketId) ?? null;
    if (!sock || sock.closed || !sock.detailed) return null;
    return sock;
  }

  function emitHiddenForTarget(device: DeviceEntry, surface: PresenceSurface, target: string): void {
    const payload: PresenceCursorServerPayload = {
      ...createCursorHiddenClientPayload(device.outboundSeq.next(), surface, target),
      deviceId: device.id,
    };
    for (const other of devicesByKey.values()) {
      if (other.id === device.id || other.state !== "online") continue;
      const receiver = getRepresentativeSocket(other);
      if (!receiver || !receiver.activity || receiver.activity.authorizedTarget !== target) continue;
      // Clear any pending visible cursor move queued behind congestion.
      receiver.pendingCursorsByDevice.delete(device.id);
      safeSend(receiver, PRESENCE_EVENTS.cursor, payload);
    }
  }

  function broadcastIdle(device: DeviceEntry): void {
    if (device.latestActivity !== null) {
      const idlePayload: PresenceActivityServerPayload = {
        v: PRESENCE_PROTOCOL_VERSION,
        deviceId: device.id,
        seq: device.outboundSeq.next(),
        surface: device.latestActivity.surface,
        target: null,
        mode: "idle",
      };
      device.latestActivity = null;
      broadcastActivity(device, idlePayload);
    }
  }

  function clearDeviceActivityAndCursor(device: DeviceEntry, previous: ActivityState | null): void {
    if (previous?.target) {
      emitHiddenForTarget(device, previous.surface, previous.target);
    }
    // Revoke pointer authority immediately, but coalesce the activity line
    // with a queued handoff. If the new window backs out, finish the release.
    if (!device.pendingActivity || device.representativeSocketId !== null) broadcastIdle(device);
    // Remove queued cursor samples referencing this sender across all receivers.
    for (const sock of socketsById.values()) {
      sock.pendingCursorsByDevice.delete(device.id);
    }
  }

  function cancelHandoff(device: DeviceEntry): void {
    clearPendingActivity(device);
    if (device.representativeSocketId === null) broadcastIdle(device);
  }

  function broadcastActivity(sender: DeviceEntry, payload: PresenceActivityServerPayload): void {
    for (const other of devicesByKey.values()) {
      if (other.id === sender.id || other.state !== "online") continue;
      for (const receiver of other.sockets.values()) {
        if (receiver.closed || !receiver.detailed) continue;
        if (payload.target !== null && !deps.canViewTarget(receiver.context, payload.target)) continue;
        safeSend(receiver, PRESENCE_EVENTS.activity, payload);
      }
    }
  }

  function sendAudienceToSocket(socket: SocketEntry, surface: PresenceSurface, target: string, enabled: boolean): void {
    const prev = socket.audienceSent.get(target);
    if (prev === enabled) return;
    if (enabled) socket.audienceSent.set(target, true);
    else socket.audienceSent.delete(target);
    safeSend(socket, PRESENCE_EVENTS.audience, {
      v: PRESENCE_PROTOCOL_VERSION,
      surface,
      target,
      enabled,
    });
  }

  function recomputeAudienceForTarget(target: string | null): void {
    if (!target) return;
    const pointerCapable = isTargetPointerCapable(target);
    const eligible: SocketEntry[] = [];
    if (pointerCapable) {
      for (const device of devicesByKey.values()) {
        if (device.state !== "online") continue;
        const rep = getRepresentativeSocket(device);
        if (!rep || !rep.activity || rep.activity.authorizedTarget !== target) continue;
        eligible.push(rep);
      }
    }
    const eligibleSet = new Set(eligible);
    const hasPeer = eligible.length >= 2;
    for (const rep of eligible) {
      sendAudienceToSocket(rep, rep.activity!.surface, target, hasPeer);
    }
    // Notify any previously-enabled representative sockets that lost eligibility or peers.
    for (const sock of socketsById.values()) {
      if (sock.closed || !sock.detailed) continue;
      if (eligibleSet.has(sock)) continue;
      if (sock.audienceSent.get(target) === true) {
        const surface = sock.activity?.surface ?? "flow";
        sendAudienceToSocket(sock, surface, target, false);
      }
    }
  }

  function clearAwayTimer(device: DeviceEntry): void {
    if (device.awayTimer !== null) {
      clearTimer(device.awayTimer);
      device.awayTimer = null;
    }
  }

  function removeDeviceImmediately(device: DeviceEntry, previous?: ActivityState | null): void {
    clearAwayTimer(device);
    clearPendingActivity(device);
    device.awayGeneration += 1;
    const prevActivity = previous ?? getRepresentativeSocket(device)?.activity ?? null;
    const prevTarget = prevActivity?.authorizedTarget ?? null;
    device.representativeSocketId = null;
    device.state = "away";
    devicesByKey.delete(device.key);
    devicesById.delete(device.id);
    clearDeviceActivityAndCursor(device, prevActivity);
    if (prevTarget) recomputeAudienceForTarget(prevTarget);
    broadcastDevices();
  }

  function detachSocket(socket: SocketEntry, options: { readonly immediate: boolean }): void {
    if (socket.closed) return;
    socket.closed = true;
    socketsById.delete(socket.id);
    socket.pendingCursorsByDevice.clear();
    socket.audienceSent.clear();

    const device = devicesByKey.get(socket.deviceKey);
    if (!device) return;
    const existing = device.sockets.get(socket.id);
    if (!existing || existing.generation !== socket.generation) return;
    device.sockets.delete(socket.id);

    const wasRep = device.representativeSocketId === socket.id;
    const prevActivity = wasRep ? socket.activity : null;
    const prevTarget = prevActivity?.authorizedTarget ?? null;

    if (device.pendingActivity && device.pendingActivity.socketId === socket.id) {
      cancelHandoff(device);
    }

    if (device.sockets.size > 0) {
      if (wasRep) {
        device.representativeSocketId = null;
        clearDeviceActivityAndCursor(device, prevActivity);
        // Never silently promote a background tab's stale target; wait for user interaction.
        if (prevTarget) recomputeAudienceForTarget(prevTarget);
      }
      return;
    }

    // Last socket closed for this device.
    clearPendingActivity(device);
    device.representativeSocketId = null;
    device.state = "away";
    if (options.immediate) {
      removeDeviceImmediately(device, prevActivity);
      return;
    }

    clearDeviceActivityAndCursor(device, prevActivity);
    if (prevTarget) recomputeAudienceForTarget(prevTarget);
    broadcastDevices();

    clearAwayTimer(device);
    device.awayGeneration += 1;
    const expectedGen = device.awayGeneration;
    device.awayTimer = setTimer(() => {
      device.awayTimer = null;
      if (disposed) return;
      const current = devicesByKey.get(device.key);
      if (current !== device || current.awayGeneration !== expectedGen || current.sockets.size > 0) return;
      removeDeviceImmediately(current);
    }, disconnectGraceMs);
  }

  function register(context: PresenceConnectionContext): number {
    if (disposed) return -1;
    const socketId = nextSocketId++;
    const generation = nextSocketGen++;
    const deviceKey = deriveDeviceKey(context, socketId);
    const detailed = supportsDetailedPresence(context.kind, context.access);

    let device = devicesByKey.get(deviceKey);
    let deviceStateChanged = false;
    if (!device) {
      if (devicesByKey.size >= PRESENCE_MAX_DEVICES_PER_LIST) return -1;
      fallbackIndexByKind[context.kind] += 1;
      const id = `d${nextDeviceNum++}`;
      const name = sanitizePresenceDeviceName(context.deviceName, context.kind, fallbackIndexByKind[context.kind]);
      device = {
        key: deviceKey,
        id,
        name,
        kind: context.kind,
        sessionHandles: new Set(),
        pairingIds: new Set(),
        sockets: new Map(),
        outboundSeq: createPresenceSeqTracker(),
        rateLimiter: createPresenceRateLimiter(),
        state: "online",
        awayGeneration: 0,
        awayTimer: null,
        pendingActivity: null,
        pendingActivityTimer: null,
        representativeSocketId: null,
        latestActivity: null,
      };
      devicesByKey.set(deviceKey, device);
      devicesById.set(id, device);
      deviceStateChanged = true;
    } else if (device.state === "away") {
      clearAwayTimer(device);
      device.awayGeneration += 1;
      device.state = "online";
      deviceStateChanged = true;
    }

    if (context.sessionHandle) device.sessionHandles.add(context.sessionHandle);
    if (context.pairingId) device.pairingIds.add(context.pairingId);

    const socket: SocketEntry = {
      id: socketId,
      generation,
      context,
      deviceKey,
      detailed,
      inboundSeq: createPresenceSeqTracker(),
      pendingCursorsByDevice: new Map(),
      audienceSent: new Map(),
      outboundRev: 0,
      activity: null,
      closed: false,
    };

    device.sockets.set(socketId, socket);
    socketsById.set(socketId, socket);

    // First send `presence:devices` snapshot to the newly connected socket.
    const rows = buildDevicesRows();
    sendDevicesToSocket(socket, rows);

    // Broadcast updated device list to peers only if a new device joined or returned from away.
    if (deviceStateChanged) {
      broadcastDevices(socketId);
    }

    // For detailed-capable sockets, send current latest activity of other online devices (never replay cursor/click).
    if (detailed) {
      for (const other of devicesByKey.values()) {
        if (other.id === device.id || other.state !== "online" || !other.latestActivity || other.representativeSocketId === null) continue;
        if (other.latestActivity.target !== null && !deps.canViewTarget(socket.context, other.latestActivity.target)) continue;
        safeSend(socket, PRESENCE_EVENTS.activity, other.latestActivity);
      }
    }

    return socketId;
  }

  function promoteRepresentative(device: DeviceEntry, socket: SocketEntry): ActivityState | null {
    const prevRep = getRepresentativeSocket(device);
    if (prevRep && prevRep.id !== socket.id) {
      const prevActivity = prevRep.activity;
      const prevTarget = prevActivity?.authorizedTarget ?? null;
      // Clear pending cursor moves from previous representative tab.
      for (const sock of socketsById.values()) {
        sock.pendingCursorsByDevice.delete(device.id);
      }
      if (prevTarget) {
        if (prevActivity) emitHiddenForTarget(device, prevActivity.surface, prevTarget);
        if (prevRep.audienceSent.get(prevTarget) === true) {
          sendAudienceToSocket(prevRep, prevActivity?.surface ?? "flow", prevTarget, false);
        }
      }
      prevRep.pendingCursorsByDevice.clear();
      prevRep.activity = null;
      device.representativeSocketId = socket.id;
      return prevActivity;
    }
    device.representativeSocketId = socket.id;
    return socket.activity;
  }

  function clearRepresentativeActivity(device: DeviceEntry, socket: SocketEntry): void {
    const prevActivity = socket.activity;
    const prevTarget = prevActivity?.authorizedTarget ?? null;
    socket.activity = null;
    if (device.representativeSocketId === socket.id) {
      device.representativeSocketId = null;
    }
    clearDeviceActivityAndCursor(device, prevActivity);
    if (prevTarget) {
      recomputeAudienceForTarget(prevTarget);
    }
  }

  function applyActivityTransition(socket: SocketEntry, device: DeviceEntry, data: PresenceActivityClientPayload): void {
    // A late `idle` from a non-representative tab must never steal focus or clear the active tab.
    if (data.mode === "idle" && device.representativeSocketId !== null && device.representativeSocketId !== socket.id) {
      return;
    }

    let authorizedTarget: string | null = null;
    if (data.target !== null) {
      if (!deps.canViewTarget(socket.context, data.target)) {
        drop("unauthorized_target");
        // If the active representative moved to an unauthorized target, clear its old activity/cursor/authority.
        if (device.representativeSocketId === socket.id) {
          clearRepresentativeActivity(device, socket);
        } else if (device.representativeSocketId === null) {
          broadcastIdle(device);
        }
        return;
      }
      authorizedTarget = data.target;
    }

    const prevActivity = promoteRepresentative(device, socket);
    const prevTarget = prevActivity?.authorizedTarget ?? null;
    if (prevTarget && prevTarget !== authorizedTarget) {
      socket.pendingCursorsByDevice.clear();
      emitHiddenForTarget(device, prevActivity?.surface ?? data.surface, prevTarget);
    }

    socket.activity = {
      surface: data.surface,
      target: data.target,
      mode: data.mode,
      authorizedTarget,
    };

    const outbound: PresenceActivityServerPayload = {
      v: PRESENCE_PROTOCOL_VERSION,
      deviceId: device.id,
      seq: device.outboundSeq.next(),
      surface: data.surface,
      target: data.target,
      mode: data.mode,
    };
    device.latestActivity = data.mode === "idle" ? null : outbound;
    broadcastActivity(device, outbound);

    if (prevTarget && prevTarget !== authorizedTarget) {
      recomputeAudienceForTarget(prevTarget);
    }
    if (authorizedTarget) {
      recomputeAudienceForTarget(authorizedTarget);
    }
  }

  function schedulePendingActivityFlush(device: DeviceEntry): void {
    if (disposed || device.pendingActivityTimer !== null || !device.pendingActivity) return;
    device.pendingActivityTimer = setTimer(() => {
      device.pendingActivityTimer = null;
      if (disposed) return;
      const pending = device.pendingActivity;
      if (!pending) return;
      const socket = device.sockets.get(pending.socketId);
      if (!socket || socket.closed || socket.generation !== pending.socketGeneration || !socket.context.isLive()) {
        cancelHandoff(device);
        return;
      }
      if (!device.rateLimiter.tryConsume("activity", now())) {
        schedulePendingActivityFlush(device);
        return;
      }
      device.pendingActivity = null;
      applyActivityTransition(socket, device, pending.data);
    }, PRESENCE_RATE_LIMITS.activity.minIntervalMs);
  }

  function handleActivity(socket: SocketEntry, device: DeviceEntry, rawData: unknown): void {
    const parsed = parsePresenceActivityClientPayload(rawData, socket.inboundSeq.lastAccepted);
    if (parsed.status === "ignore") {
      drop(parsed.reason === "unsupported-version" ? "unsupported_version" : "stale_seq");
      return;
    }
    if (parsed.status === "reject") {
      drop("invalid_payload");
      return;
    }
    const { data } = parsed;
    socket.inboundSeq.accept(data.seq);

    if (data.mode === "idle") {
      // A release belongs to its window. A pending handoff can be cancelled
      // by its claimant, but never by the outgoing representative.
      if (device.representativeSocketId !== socket.id) {
        if (device.pendingActivity?.socketId === socket.id) cancelHandoff(device);
        return;
      }
      if (device.pendingActivity && device.pendingActivity.socketId !== socket.id) {
        clearRepresentativeActivity(device, socket);
        return;
      }
    }

    if (!device.rateLimiter.tryConsume("activity", now())) {
      drop("rate_limited");
      device.pendingActivity = {
        socketId: socket.id,
        socketGeneration: socket.generation,
        data,
      };
      schedulePendingActivityFlush(device);
      return;
    }

    clearPendingActivity(device);
    applyActivityTransition(socket, device, data);
  }

  function handleCursor(socket: SocketEntry, device: DeviceEntry, rawData: unknown): void {
    const parsed = parsePresenceCursorClientPayload(rawData, socket.inboundSeq.lastAccepted);
    if (parsed.status === "ignore") {
      drop(parsed.reason === "unsupported-version" ? "unsupported_version" : "stale_seq");
      return;
    }
    if (parsed.status === "reject") {
      drop("invalid_payload");
      return;
    }
    const { data } = parsed;
    socket.inboundSeq.accept(data.seq);

    // Must match the sender's currently authorized active target (no disk reads on cursor frames).
    if (!socket.activity || socket.activity.authorizedTarget !== data.target) {
      drop("unauthorized_target");
      return;
    }
    if (device.representativeSocketId !== socket.id) {
      drop("no_audience");
      return;
    }

    if (data.visible) {
      if (!isAllowedPresenceTargetAnchor(data.target, data.anchor)) {
        drop("unauthorized_anchor");
        return;
      }
      if (deps.canUseAnchor && !deps.canUseAnchor(socket.context, data.target, data.anchor)) {
        drop("unauthorized_anchor");
        return;
      }
    }
    if (!device.rateLimiter.tryConsume("cursor", now())) {
      drop("rate_limited");
      return;
    }

    const outbound: PresenceCursorServerPayload = {
      ...data,
      seq: device.outboundSeq.next(),
      deviceId: device.id,
    };

    let delivered = 0;
    for (const other of devicesByKey.values()) {
      if (other.id === device.id || other.state !== "online") continue;
      const receiver = getRepresentativeSocket(other);
      if (!receiver || !receiver.activity || receiver.activity.authorizedTarget !== data.target) continue;
      if (!data.visible) {
        receiver.pendingCursorsByDevice.delete(device.id);
        safeSend(receiver, PRESENCE_EVENTS.cursor, outbound);
        delivered += 1;
        continue;
      }
      if (receiver.context.isCongested?.()) {
        receiver.pendingCursorsByDevice.set(device.id, {
          sample: outbound,
          queuedAtMs: now(),
          senderId: device.id,
          senderSocketId: socket.id,
          senderGeneration: socket.generation,
        });
        drop("congested");
        scheduleCursorFlush();
        continue;
      }
      // If a pending sample exists, replace it by sending this newer sample now.
      receiver.pendingCursorsByDevice.delete(device.id);
      safeSend(receiver, PRESENCE_EVENTS.cursor, outbound);
      delivered += 1;
    }
    if (delivered === 0 && data.visible) {
      drop("no_audience");
    }
  }

  function handleClick(socket: SocketEntry, device: DeviceEntry, rawData: unknown): void {
    const parsed = parsePresenceClickClientPayload(rawData, socket.inboundSeq.lastAccepted);
    if (parsed.status === "ignore") {
      drop(parsed.reason === "unsupported-version" ? "unsupported_version" : "stale_seq");
      return;
    }
    if (parsed.status === "reject") {
      drop("invalid_payload");
      return;
    }
    const { data } = parsed;
    socket.inboundSeq.accept(data.seq);

    if (!socket.activity || socket.activity.authorizedTarget !== data.target) {
      drop("unauthorized_target");
      return;
    }
    if (device.representativeSocketId !== socket.id) {
      drop("no_audience");
      return;
    }
    if (!isAllowedPresenceTargetAnchor(data.target, data.anchor)) {
      drop("unauthorized_anchor");
      return;
    }
    if (deps.canUseAnchor && !deps.canUseAnchor(socket.context, data.target, data.anchor)) {
      drop("unauthorized_anchor");
      return;
    }
    if (!device.rateLimiter.tryConsume("click", now())) {
      drop("rate_limited");
      return;
    }

    const outbound: PresenceClickServerPayload = {
      ...data,
      seq: device.outboundSeq.next(),
      deviceId: device.id,
    };

    let delivered = 0;
    for (const other of devicesByKey.values()) {
      if (other.id === device.id || other.state !== "online") continue;
      const receiver = getRepresentativeSocket(other);
      if (!receiver || !receiver.activity || receiver.activity.authorizedTarget !== data.target) continue;
      if (receiver.context.isCongested?.()) {
        // Never replay stale clicks under congestion.
        drop("congested");
        continue;
      }
      safeSend(receiver, PRESENCE_EVENTS.click, outbound);
      delivered += 1;
    }
    if (delivered === 0) {
      drop("no_audience");
    }
  }

  function handleMessage(socketId: number, raw: unknown): void {
    if (disposed) return;
    const socket = socketsById.get(socketId);
    if (!socket || socket.closed) {
      drop("unknown_socket");
      return;
    }
    if (!socket.context.isLive()) {
      drop("not_live");
      detachSocket(socket, { immediate: true });
      return;
    }
    if (!socket.detailed) {
      drop("forbidden_kind");
      return;
    }
    const text = decodeRawMessage(raw);
    if (text === null) {
      drop("invalid_json");
      return;
    }
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      drop("invalid_json");
      return;
    }
    if (typeof frame !== "object" || frame === null || Array.isArray(frame)) {
      drop("invalid_payload");
      return;
    }
    const record = frame as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !("event" in record) || !("data" in record)) {
      drop("invalid_payload");
      return;
    }
    if (typeof record.event !== "string" || !MAX_INBOUND_EVENTS.has(record.event)) {
      drop("invalid_payload");
      return;
    }
    const device = devicesByKey.get(socket.deviceKey);
    if (!device) {
      drop("unknown_socket");
      return;
    }

    switch (record.event) {
      case PRESENCE_EVENTS.activity:
        handleActivity(socket, device, record.data);
        break;
      case PRESENCE_EVENTS.cursor:
        handleCursor(socket, device, record.data);
        break;
      case PRESENCE_EVENTS.click:
        handleClick(socket, device, record.data);
        break;
    }
  }

  function disconnect(socketId: number): void {
    const socket = socketsById.get(socketId);
    if (!socket) return;
    detachSocket(socket, { immediate: false });
  }

  function revokeSession(sessionHandle: string): void {
    const targets: SocketEntry[] = [];
    for (const socket of socketsById.values()) {
      if (socket.context.sessionHandle === sessionHandle) targets.push(socket);
    }
    for (const socket of targets) {
      detachSocket(socket, { immediate: true });
    }
    // Also clean up any away device whose session was revoked during its 30s grace window.
    for (const device of [...devicesByKey.values()]) {
      if (!device.sessionHandles.delete(sessionHandle)) continue;
      if (device.sockets.size === 0) {
        removeDeviceImmediately(device);
      }
    }
  }

  function revokePairing(pairingId: string): void {
    const targets: SocketEntry[] = [];
    for (const socket of socketsById.values()) {
      if (socket.context.pairingId === pairingId) targets.push(socket);
    }
    for (const socket of targets) {
      detachSocket(socket, { immediate: true });
    }
    for (const device of [...devicesByKey.values()]) {
      if (device.sockets.size === 0 && device.pairingIds.has(pairingId)) {
        removeDeviceImmediately(device);
      }
    }
  }

  function invalidateTarget(target: string): void {
    let changed = false;
    for (const device of devicesByKey.values()) {
      const rep = getRepresentativeSocket(device);
      if (rep?.activity?.authorizedTarget === target) {
        const prev = rep.activity;
        rep.activity = null;
        clearDeviceActivityAndCursor(device, prev);
        changed = true;
      }
    }
    if (changed) {
      recomputeAudienceForTarget(target);
    }
  }

  function flushPendingCursors(): void {
    const currentNow = now();
    let stillPending = false;
    for (const receiver of socketsById.values()) {
      if (receiver.closed || !receiver.detailed || receiver.pendingCursorsByDevice.size === 0) continue;
      if (!receiver.context.isLive()) {
        receiver.pendingCursorsByDevice.clear();
        continue;
      }
      const congested = receiver.context.isCongested?.();
      for (const [deviceId, entry] of receiver.pendingCursorsByDevice) {
        if (currentNow - entry.queuedAtMs >= PRESENCE_TIMINGS.cursorStaleHideMs) {
          receiver.pendingCursorsByDevice.delete(deviceId);
          continue;
        }
        if (congested) {
          stillPending = true;
          continue;
        }
        const sender = devicesById.get(entry.senderId);
        const senderSock = sender?.sockets.get(entry.senderSocketId);
        if (
          !sender
          || sender.state !== "online"
          || sender.representativeSocketId !== entry.senderSocketId
          || !senderSock
          || senderSock.closed
          || !senderSock.context.isLive()
          || senderSock.generation !== entry.senderGeneration
          || senderSock.activity?.authorizedTarget !== entry.sample.target
        ) {
          receiver.pendingCursorsByDevice.delete(deviceId);
          continue;
        }
        if (receiver.activity?.authorizedTarget === entry.sample.target) {
          safeSend(receiver, PRESENCE_EVENTS.cursor, entry.sample);
        }
        receiver.pendingCursorsByDevice.delete(deviceId);
      }
    }
    if (stillPending) scheduleCursorFlush();
    else clearCursorFlushTimer();
  }

  function listPhoneHandoffTargets(): readonly ObjectivePhoneHandoffTarget[] {
    if (disposed) return [];
    const targets: ObjectivePhoneHandoffTarget[] = [];
    for (const device of devicesByKey.values()) {
      if (!isPhoneHandoffDeviceKind(device.kind) || device.state !== "online") continue;
      let eligible = false;
      for (const sock of device.sockets.values()) {
        if (
          !sock.closed
          && sock.context.audience === "remote"
          && sock.context.access === "full"
          && sock.context.objectiveHandoffVersion === OBJECTIVE_PHONE_HANDOFF_VERSION
          && sock.context.isLive()
        ) {
          eligible = true;
          break;
        }
      }
      if (eligible) {
        targets.push({ deviceId: device.id, name: device.name, kind: device.kind });
      }
    }
    return targets;
  }

  function sendPhoneHandoff(deviceId: string, payload: ObjectivePhoneHandoffPayload): PhoneHandoffSendResult {
    if (disposed) return { ok: false, code: "target_offline" };
    const device = devicesById.get(deviceId);
    if (!device || !isPhoneHandoffDeviceKind(device.kind)) {
      return { ok: false, code: "target_not_found" };
    }
    const liveSockets: SocketEntry[] = [];
    for (const sock of device.sockets.values()) {
      if (!sock.closed && sock.context.isLive()) liveSockets.push(sock);
    }
    if (device.state !== "online" || liveSockets.length === 0) {
      return { ok: false, code: "target_offline" };
    }
    const fullSockets = liveSockets.filter((sock) => sock.context.audience === "remote" && sock.context.access === "full");
    if (fullSockets.length === 0) {
      return { ok: false, code: "target_unauthorized" };
    }
    const eligibleSockets = fullSockets.filter((sock) => sock.context.objectiveHandoffVersion === OBJECTIVE_PHONE_HANDOFF_VERSION);
    if (eligibleSockets.length === 0) {
      return { ok: false, code: "target_unsupported" };
    }
    let delivered = 0;
    for (const sock of eligibleSockets) {
      if (safeSend(sock, OBJECTIVE_PHONE_HANDOFF_EVENT, payload)) delivered += 1;
    }
    if (delivered === 0) {
      return { ok: false, code: "delivery_failed" };
    }
    return { ok: true, deviceId: device.id, deviceName: device.name, kind: device.kind };
  }

  function diagnostics(): PresenceHubDiagnostics {
    return {
      deviceCount: devicesByKey.size,
      socketCount: socketsById.size,
      dropped: { ...dropped },
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearCursorFlushTimer();
    for (const device of devicesByKey.values()) {
      clearAwayTimer(device);
      clearPendingActivity(device);
    }
    devicesByKey.clear();
    devicesById.clear();
    socketsById.clear();
  }

  return {
    register,
    handleMessage,
    disconnect,
    revokeSession,
    revokePairing,
    invalidateTarget,
    listPhoneHandoffTargets,
    sendPhoneHandoff,
    flushPendingCursors,
    diagnostics,
    dispose,
  };
}
