import {
  computeStorageBytes,
  MAX_STORAGE_KEY_LENGTH,
  utf8ByteLength,
  type BridgeInsets,
  type BridgeTitleBarCutouts,
  type BridgeWindowState,
  type DesktopBridgeClient,
} from "../bridge-client.js";
import { MAX_OUT_COMMODORES, type CompanionStateSnapshot } from "../../bridge/companion.js";
import { createDesktopStreamSender } from "../stream-sender/index.js";
import type {
  DesktopCompanionBehavior,
  DesktopCompanionControls,
  DesktopCompanionShortcutState,
  DesktopOutCommodore,
  DeviceStorage,
  ManagedConsoleControls,
  ManagedRemoteStreamSender,
  ManagedServerState,
  ServerSetupControls,
  ServerSetupJob,
  ShellBrowserOpenHandoff,
  ShellSlot,
  TitleBar,
  WindowControls,
} from "./contract.js";
import { createSlotValue } from "./slot-value.js";

/** Contract v0.30 `shell.routeBase` value for Desktop (`fleet-desktop://app/`). */
export const DESKTOP_ROUTE_BASE = "";

/** Retired keys cleaned up from device storage once on startup (parity with fleet-web/public/theme-boot.js). */
export const RETIRED_STORAGE_KEYS: readonly string[] = [
  "fleet-console.glass.window-opacity",
  "fleet-console.glass.bar-opacity",
  "fleet-console.glass.side-bar-opacity",
  "fleet-console.glass.rail-opacity",
  "fleet-console.glass.legacy-migrated",
  "fleet-console.glass-hint",
  "fleet-console.objectiveRecords.side-glass-alpha",
  "fleet-console.objectiveRecords.side-glass-blur",
  "fleet-console.rail.overlayAlpha",
  "fleet-console.last-dark-theme",
];

export interface ShellSlotOptions {
  readonly getDisplayMedia?: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
  readonly createStreamSender?: (bridge: DesktopBridgeClient) => {
    readonly port: ManagedRemoteStreamSender;
    readonly dispose: () => void;
  };
  readonly onOpenManagedDetails?: (target: string) => void;
  readonly onSetLocale?: (locale: string) => void;
}

function insetsEqual(a: BridgeInsets, b: BridgeInsets): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
}

function windowStateEqual(a: BridgeWindowState, b: BridgeWindowState): boolean {
  return a.fullscreen === b.fullscreen && a.maximized === b.maximized && a.focused === b.focused;
}

function boxEqual(
  a: { readonly width: number; readonly height: number } | null,
  b: { readonly width: number; readonly height: number } | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.width === b.width && a.height === b.height;
}

function cutoutsEqual(a: BridgeTitleBarCutouts, b: BridgeTitleBarCutouts): boolean {
  return a.bandHeight === b.bandHeight && boxEqual(a.leading, b.leading) && boxEqual(a.trailing, b.trailing);
}

function stringListEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function createShellSlot(
  bridge: DesktopBridgeClient,
  options: ShellSlotOptions = {},
): {
  readonly slot: ShellSlot;
  readonly retireLegacyKeys: () => void;
  readonly dispose: () => void;
} {
  const { bootstrap } = bridge;

  // Synchronous device storage backed by bootstrap snapshot + write-through to main.
  const store = new Map<string, string>(Object.entries(bootstrap.storage.entries));
  const maxBytes = bootstrap.storage.maxBytes;
  let totalBytes = computeStorageBytes(store);

  const storage: DeviceStorage = {
    get(key: string): string | null {
      return store.get(key) ?? null;
    },
    set(key: string, value: string | null): void {
      if (typeof key !== "string" || key.length === 0 || key.length > MAX_STORAGE_KEY_LENGTH) {
        throw new RangeError(`Invalid storage key length: ${String(key).length}`);
      }
      const existing = store.get(key);
      const existingBytes = existing !== undefined ? utf8ByteLength(key) + utf8ByteLength(existing) : 0;

      if (value === null) {
        if (existing === undefined) return;
        store.delete(key);
        totalBytes -= existingBytes;
        void bridge.shell.storageSet({ entries: [{ key, value: null }] });
        return;
      }

      const nextEntryBytes = utf8ByteLength(key) + utf8ByteLength(value);
      const nextTotalBytes = totalBytes - existingBytes + nextEntryBytes;
      if (nextTotalBytes > maxBytes) {
        throw new DOMException(
          `Device storage quota exceeded (${nextTotalBytes} > ${maxBytes} bytes)`,
          "QuotaExceededError",
        );
      }
      if (existing === value) return;
      store.set(key, value);
      totalBytes = nextTotalBytes;
      void bridge.shell.storageSet({ entries: [{ key, value }] });
    },
  };

  const unsubStoragePrefix = bridge.on.storagePrefixRemoved(({ prefix }) => {
    for (const [key, value] of [...store.entries()]) {
      if (key.startsWith(prefix)) {
        store.delete(key);
        totalBytes -= utf8ByteLength(key) + utf8ByteLength(value);
      }
    }
  });

  const insets = createSlotValue<BridgeInsets>(bootstrap.window.insets, insetsEqual);
  const unsubInsets = bridge.on.insetsChanged((next) => insets.set(next));

  const windowState = createSlotValue<BridgeWindowState>(bootstrap.window.state, windowStateEqual);
  const unsubWindowState = bridge.on.windowStateChanged((next) => windowState.set(next));

  const cutouts = createSlotValue<BridgeTitleBarCutouts>(bootstrap.window.titleBar.cutouts, cutoutsEqual);
  const unsubCutouts = bridge.on.titleBarCutoutsChanged((next) => cutouts.set(next));

  const titleBar: TitleBar | null = bootstrap.window.titleBar.supported
    ? {
      setBand(height) {
        void bridge.shell.titleBarSetBand({ height });
      },
      cutouts,
      setBackdropTransparent: bootstrap.window.titleBar.supportsBackdropTransparent
        ? (transparent) => {
          void bridge.shell.titleBarSetBackdropTransparent({ transparent });
        }
        : null,
    }
    : null;

  const windowControls: WindowControls = {
    state: windowState,
    minimize() {
      void bridge.shell.windowMinimize();
    },
    reveal() {
      return bridge.shell.windowReveal().then(() => undefined);
    },
    toggleMaximize() {
      void bridge.shell.windowToggleMaximize();
    },
    close() {
      void bridge.shell.windowClose();
    },
    titleBar,
  };

  const managedTargets = createSlotValue<readonly string[]>(bootstrap.managed.targets, stringListEqual);
  const unsubManagedTargets = bridge.on.managedTargetsChanged(({ targets }) => managedTargets.set(targets));

  const getDisplayMedia = options.getDisplayMedia
    ?? (typeof navigator !== "undefined" && navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function"
      ? (constraints: DisplayMediaStreamOptions) => navigator.mediaDevices.getDisplayMedia(constraints)
      : null);

  const states = createSlotValue<ReadonlyMap<string, ManagedServerState>>(new Map(
    (bootstrap.managed.states ?? []).map(({ target, lifecycle, phase, actions, management, version, unverified, failure, homeUse }) => [
      target,
      { lifecycle, phase: phase ?? null, actions, management, version, unverified, failure, homeUse },
    ]),
  ));
  const lastRevisionByTarget = new Map<string, number>();
  const unsubManagedDetails = bridge.on.managedDetailsChanged(({ target, details }) => {
    if (details) {
      const prevRev = lastRevisionByTarget.get(target);
      if (prevRev !== undefined && details.revision <= prevRev) return;
      lastRevisionByTarget.set(target, details.revision);
    }
    const next = new Map(states.get());
    if (details) {
      const { lifecycle, phase, actions, management, version, unverified, failure, homeUse } = details;
      next.set(target, { lifecycle, phase, actions, management, version, unverified, failure, homeUse });
    }
    else next.delete(target);
    states.set(next);
  });
  let captureQueue: Promise<void> = Promise.resolve();
  const runSerializedCapture = <T>(work: () => Promise<T>): Promise<T> => {
    const next = captureQueue.then(work, work);
    captureQueue = next.then(() => undefined, () => undefined);
    return next;
  };
  const streamSenderHandle = bootstrap.managed.canCaptureWindow
    ? (options.createStreamSender ?? createDesktopStreamSender)(bridge)
    : null;
  const setupJobs = createSlotValue<readonly ServerSetupJob[]>([]);
  const unsubSetupJobs = bridge.on.managedServerJobsChanged?.(({ jobs }) => { setupJobs.set(jobs); });
  const servers: ServerSetupControls | null = bootstrap.managed.canAddServers !== true ? null : {
    jobs: setupJobs,
    async candidates() {
      const { candidates, jobs } = await bridge.shell.managedServerList();
      setupJobs.set(jobs);
      return candidates;
    },
    connect: async ({ via, address }) => (await bridge.shell.managedServerConnect({ via, address })).job,
    trust: async (address, fingerprint) => (await bridge.shell.managedServerTrust({ address, fingerprint })).ok,
    choose: async ({ via, address }, move) => (await bridge.shell.managedServerChoose({ via, address, move })).ok,
    dismiss: ({ via, address }) => { void bridge.shell.managedServerDismiss({ via, address }).catch(() => undefined); },
    setAutostart: async (target, on) => (await bridge.shell.managedSetAutostart({ target, on })).ok,
  };
  // A question can be waiting from before this document listened.
  void servers?.candidates().catch(() => undefined);
  const managed: ManagedConsoleControls = {
    states,
    servers,
    targets: managedTargets,
    run(target, action) {
      return bridge.shell.managedRun({ target, action });
    },
    requestPermission: bootstrap.managed.canRequestPermission
      ? async (target, kind) => {
        await bridge.shell.managedRequestPermission({ target, kind });
      }
      : null,
    setHomeUse: async (target, kind, on) => (await bridge.shell.managedSetHomeUse({ target, kind, on })).ok,
    reconnect: async (target) => { await bridge.shell.managedReconnect({ target }); },
    openDetails: (target) => {
      options.onOpenManagedDetails?.(target);
    },
    captureWindow: bootstrap.managed.canCaptureWindow
      ? (target, windowId) => runSerializedCapture(async () => {
        let prepared:
          | { readonly ok: true; readonly expiresInMs: number }
          | { readonly ok: false; readonly reason: "screen-recording-permission" | "unavailable" };
        try {
          prepared = await bridge.shell.managedPrepareCapture({ target, windowId });
        } catch {
          return { ok: false, reason: "unavailable" };
        }
        if (!prepared.ok) {
          return { ok: false, reason: prepared.reason };
        }
        if (!getDisplayMedia) {
          void bridge.shell.managedClearCapture().catch(() => {});
          return { ok: false, reason: "unavailable" };
        }
        try {
          const stream = await getDisplayMedia({ video: true, audio: false });
          return { ok: true, stream };
        } catch (err) {
          void bridge.shell.managedClearCapture().catch(() => {});
          const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
          return {
            ok: false,
            reason: name === "NotAllowedError" ? "screen-recording-permission" : "unavailable",
          };
        }
      })
      : null,
    remoteStreamSender: streamSenderHandle?.port ?? null,
  };

  let readySignaled = false;
  const signalReady = (): void => {
    if (readySignaled) return;
    readySignaled = true;
    void bridge.shell.signalReady();
  };

  const retireLegacyKeys = (): void => {
    const removals: Array<{ readonly key: string; readonly value: null }> = [];
    for (const key of RETIRED_STORAGE_KEYS) {
      const existing = store.get(key);
      if (existing !== undefined) {
        store.delete(key);
        totalBytes -= utf8ByteLength(key) + utf8ByteLength(existing);
        removals.push({ key, value: null });
      }
    }
    if (removals.length > 0) {
      void bridge.shell.storageSet({ entries: removals });
    }
  };

  const companionEnabled = createSlotValue<boolean>(bootstrap.companion?.enabled === true);
  const defaultShortcut: DesktopCompanionShortcutState = bootstrap.companion?.shortcut ?? {
    enabled: true,
    accelerator: "Alt+Shift+M",
    status: bootstrap.companion?.enabled ? "registered" : "disabled",
  };
  const companionShortcut = createSlotValue<DesktopCompanionShortcutState>(defaultShortcut);
  const companionServerId = createSlotValue<string | null>(bootstrap.companion?.serverConnectionId ?? null);
  const companionFlowOpen = createSlotValue<boolean>(bootstrap.companion?.flowOpen === true);
  const companionFlowConnectionId = createSlotValue<string | null>(
    bootstrap.companion?.flowOpen === true ? (bootstrap.companion.flowConnectionId ?? null) : null,
  );
  const companionBehavior = createSlotValue<DesktopCompanionBehavior | null>(null);
  const initialAdmiralOut = bootstrap.companion?.snoozed !== true;
  const admiralOut = createSlotValue<{ readonly out: boolean; readonly away: boolean }>({
    out: initialAdmiralOut,
    away: initialAdmiralOut,
  });
  const outCommodores = createSlotValue<readonly DesktopOutCommodore[]>([]);
  const applyAdmiralOut = ({ snoozed, admiralAway }: CompanionStateSnapshot): void => {
    const next = { out: snoozed !== true, away: admiralAway ?? snoozed !== true };
    const current = admiralOut.get();
    if (current.out !== next.out || current.away !== next.away) admiralOut.set(next);
  };
  const applyOutCommodores = ({ commodores = [] }: CompanionStateSnapshot): void => {
    const next = commodores.map(({ connectionId, commodoreId, away }) => ({ connectionId, commodoreId, away: away === true }));
    if (JSON.stringify(next) !== JSON.stringify(outCommodores.get())) outCommodores.set(next);
  };
  const applyCompanionBehavior = ({ preferences, batteryStillActive }: CompanionStateSnapshot): void => {
    if (preferences) companionBehavior.set({ preferences, batteryStillActive: batteryStillActive === true });
  };
  void bridge.companion.getState().then((state) => {
    applyCompanionBehavior(state);
    applyAdmiralOut(state);
    applyOutCommodores(state);
  }, () => undefined);
  const companionEnterListeners = new Set<() => void>();
  let lastCompanionActive = false;
  const unsubCompanionState = bridge.on.companionStateChanged((next) => {
    // 서버를 먼저 바꿔야 새로 켜진 값을 옛 서버의 설정과 견주지 않는다.
    companionServerId.set(next.serverConnectionId ?? null);
    companionEnabled.set(next.enabled === true);
    companionFlowOpen.set(next.flowOpen === true);
    companionFlowConnectionId.set(next.flowOpen === true ? (next.chatConnectionId ?? null) : null);
    applyCompanionBehavior(next);
    applyAdmiralOut(next);
    applyOutCommodores(next);
    if (next.shortcut) {
      companionShortcut.set(next.shortcut);
    }
    const nextActive = next.enabled === true && (next.overlayVisible === true || (next.mainWindowVisible === false && next.chatOpen === true));
    if (nextActive && !lastCompanionActive) {
      for (const listener of [...companionEnterListeners]) listener();
    }
    lastCompanionActive = nextActive;
  });
  const companion: DesktopCompanionControls = {
    enabled: companionEnabled,
    ...(bootstrap.companion?.alwaysOn === true ? { alwaysOn: true } : {}),
    serverId: companionServerId,
    shortcut: companionShortcut,
    flowOpen: companionFlowOpen,
    flowConnectionId: companionFlowConnectionId,
    enter() { void bridge.companion.enter().catch(() => undefined); },
    setEnabled(enabled) {
      const normalized = enabled === true;
      const previous = companionEnabled.get();
      companionEnabled.set(normalized);
      void bridge.companion.setEnabled({ enabled: normalized }).then(
        (snapshot) => {
          companionEnabled.set(snapshot.enabled === true);
          if (snapshot.shortcut) companionShortcut.set(snapshot.shortcut);
        },
        () => {
          companionEnabled.set(previous);
        },
      );
    },
    setShortcut(input) {
      const previous = companionShortcut.get();
      companionShortcut.set({
        enabled: input.enabled ?? previous.enabled,
        accelerator: input.accelerator ?? previous.accelerator,
        status: previous.status,
      });
      void bridge.companion.setShortcut(input).then(
        (snapshot) => {
          if (snapshot.shortcut) companionShortcut.set(snapshot.shortcut);
        },
        () => {
          companionShortcut.set(previous);
        },
      );
    },
    summonChat() {
      void bridge.companion.summonChat().catch(() => undefined);
    },
    openChat(input) {
      return bridge.companion.openChat(input).catch(() => ({ ok: false }));
    },
    openFlow(input) {
      return bridge.companion.openFlow(input).catch(() => ({ ok: false }));
    },
    closeFlow() {
      void bridge.companion.closeFlow().catch(() => undefined);
    },
    setWorldVisible(visible, active) {
      void bridge.companion.setWorldVisible(active === undefined ? { visible } : { visible, active }).catch(() => undefined);
    },
    outCommodores,
    outCommodoreLimit: MAX_OUT_COMMODORES,
    admiralOut,
    setAdmiralOut({ out, seat }) {
      const zoom = bridge.getZoomFactor?.() ?? 1;
      void bridge.companion.setSnoozed({
        snoozed: !out,
        ...(seat ? { seat: { x: seat.x * zoom, y: seat.y * zoom, size: seat.size * zoom } } : {}),
      }).then(applyAdmiralOut, () => undefined);
    },
    setCommodoreOut({ seat, ...input }) {
      // 화면은 CSS px로 재고, 창은 DIP로 잰다.
      const zoom = bridge.getZoomFactor?.() ?? 1;
      void bridge.companion.setCommodoreOut({
        ...input,
        ...(seat ? { seat: { x: seat.x * zoom, y: seat.y * zoom, size: seat.size * zoom } } : {}),
      }).catch(() => undefined);
    },
    onCommodoreRecalled(listener) {
      return bridge.on.companionCommodoreRecalled(({ connectionId, commodoreId }) => listener(connectionId, commodoreId));
    },
    reportViewedCommodore(commodore) {
      void bridge.companion.reportViewedCommodore({ commodore }).catch(() => undefined);
    },
    reportUnread(input) {
      void bridge.companion.reportUnread(input).catch(() => undefined);
    },
    onFlowClosed(listener) {
      return bridge.on.companionFlowClosed((payload) => listener(payload?.connectionId ?? null));
    },
    behavior: companionBehavior,
    setPreferences(patch) {
      void bridge.companion.setPreferences(patch).then(applyCompanionBehavior, () => undefined);
    },
    onFocusCommodore(listener) {
      return bridge.on.companionFocusCommodore(({ commodoreId, objectiveId, connectionId, surface, section, taskforceId, askId }) => {
        if (surface === "admiral" || surface === "flow" || surface === "archive") return listener(null, null, connectionId ?? null, { surface });
        if (surface === "taskforce") {
          if (taskforceId) listener(null, null, connectionId ?? null, { surface, taskforceId });
          return;
        }
        const screen = surface ? { surface, ...(section ? { section } : {}) } : null;
        if (askId) return listener(commodoreId ?? null, null, connectionId ?? null, null, askId);
        listener(commodoreId ?? null, objectiveId ?? null, connectionId ?? null, screen);
      });
    },
    onEnter(listener) {
      companionEnterListeners.add(listener);
      return () => {
        companionEnterListeners.delete(listener);
      };
    },
  };

  const browserOpenHandoffListeners = new Set<(payload: ShellBrowserOpenHandoff) => void>();
  let pendingBrowserOpenHandoff: ShellBrowserOpenHandoff | null = null;
  const unsubBrowserOpenHandoff = bridge.on.openBrowserHandoff((payload) => {
    if (browserOpenHandoffListeners.size === 0) {
      pendingBrowserOpenHandoff = payload;
      return;
    }
    for (const listener of [...browserOpenHandoffListeners]) listener(payload);
  });

  const slot: ShellSlot = {
    appVersion: bootstrap.appVersion,
    screenSource: "bundled",
    routeBase: DESKTOP_ROUTE_BASE,
    signalReady,
    setLocale(locale) {
      options.onSetLocale?.(locale);
      void bridge.shell.setLocale({ locale });
    },
    setMotion(motion) {
      void bridge.shell.setMotion({ motion });
    },
    insets,
    setAppearance(appearance) {
      void bridge.shell.setAppearance(appearance);
    },
    storage,
    openLocalPath: (path) => bridge.shell.openLocalPath({ path }),
    openExternal(url) {
      void bridge.shell.openExternal({ url });
    },
    window: windowControls,
    managed,
    companion,
    onBrowserOpenHandoff(listener) {
      browserOpenHandoffListeners.add(listener);
      if (pendingBrowserOpenHandoff !== null) {
        const queued = pendingBrowserOpenHandoff;
        pendingBrowserOpenHandoff = null;
        listener(queued);
      }
      return () => {
        browserOpenHandoffListeners.delete(listener);
      };
    },
  };

  return {
    slot,
    retireLegacyKeys,
    dispose() {
      streamSenderHandle?.dispose();
      unsubStoragePrefix();
      unsubInsets();
      unsubWindowState();
      unsubCutouts();
      unsubManagedTargets();
      unsubManagedDetails();
      unsubSetupJobs?.();
      unsubCompanionState();
      unsubBrowserOpenHandoff();
      companionEnterListeners.clear();
      browserOpenHandoffListeners.clear();
      pendingBrowserOpenHandoff = null;
    },
  };
}
