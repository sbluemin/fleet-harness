import { useCallback, useSyncExternalStore } from "react";
import {
  CONSOLE_COMMODORE_CREATE_EVENT,
  CONSOLE_UNIFIED_SIDEBAR_CAPABILITY,
  CONSOLE_UNIFIED_SIDEBAR_EVENT,
  UNIFIED_SIDEBAR_HOME,
  UNIFIED_SIDEBAR_PATH,
  applyUnifiedSidebarCommand,
  consoleSectionCommandUrl,
  isConsoleCommodoreCreateResult,
  isUnifiedSidebarLayout,
  isUnifiedSidebarState,
  projectUnifiedSidebar,
  reconcileUnifiedSidebar,
  seedUnifiedFromSnapshots,
  withoutUnifiedConsole,
  type ConsoleCommodoreCreateResult,
  type ConsoleSectionEntry,
  type UnifiedCommodoreLook,
  type UnifiedCreateReason,
  type UnifiedMachineSnapshot,
  type UnifiedSidebarCommand,
  type UnifiedSidebarLayout,
  type UnifiedSidebarMachine,
  type UnifiedSidebarRow,
  type UnifiedSidebarState,
} from "@fleet-console/protocol/desktop/console-section";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { ScreenSlots } from "../../../../slots/index.js";
import { useDesktopHomeOrigin } from "../../../../core/client/src/integration/desktop-shell.js";
import { createListenerSet } from "../../../../core/client/src/integration/listener-set.js";
import { useOptionalScreenRuntime, useOptionalServerStores, type ScreenRuntimeValue } from "../../../../core/client/src/runtime/screen-context.js";
import {
  getServerAttentionSnapshot,
  refreshServerAttentionRoster,
  startServerAttention,
  subscribeServerAttention,
} from "../../../../core/client/src/runtime/server-attention.js";
import { isServerBootAuthorized } from "../../../../core/client/src/runtime/server-boot.js";
import { isMonitoringReadOnlyError, type ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * Desktop 심리스 사이드바가 통합 배치를 읽고 쓰는 자리.
 *
 * - 새 Desktop(자리 기반): `isScreenUnifiedSidebar(slots, serverCount)`가 참일 때 `homeStore`에 유지되는
 *   화면 컨트롤러가 모든 연결 서버의 `core:attention` 명부로 스냅숏을 만들고, 집 연결 `UNIFIED_SIDEBAR_PATH`로
 *   배치를 읽고 직렬 저장한다(`location.assign` 없음).
 * - 옛 Desktop 셸(`manage: null`, 1대): 기존 `CONSOLE_UNIFIED_SIDEBAR_EVENT`·능력 경로를 그대로 유지한다.
 * - 브라우저(`manage: null`, 1대)·모바일(`home: null`, `layout` 무관): `active`가 거짓이고 각 호스트 기존 경로를 유지한다.
 */

const CREATE_TIMEOUT_MS = 15_000;
const SCREEN_UNIFIED_RETAIN_KEY = "workspace:unified-sidebar";
const EMPTY_EPHEMERAL_LAYOUT: UnifiedSidebarLayout = {
  v: 1,
  seeded: true,
  sections: [],
  membership: [],
  order: [],
  unsectionedCollapsed: false,
};

let legacyUnifiedState: UnifiedSidebarState | null = null;
const legacyStateListeners = new Set<() => void>();
const legacyCreateListeners = new Set<(result: ConsoleCommodoreCreateResult) => void>();
const emitLegacyState = (): void => { for (const listener of legacyStateListeners) listener(); };
if (typeof window !== "undefined") {
  window.addEventListener(CONSOLE_UNIFIED_SIDEBAR_EVENT, (event) => {
    const value: unknown = (event as CustomEvent).detail;
    if (isUnifiedSidebarState(value)) { legacyUnifiedState = value; emitLegacyState(); }
  });
  window.addEventListener(CONSOLE_COMMODORE_CREATE_EVENT, (event) => {
    const value: unknown = (event as CustomEvent).detail;
    if (!isConsoleCommodoreCreateResult(value)) return;
    for (const listener of legacyCreateListeners) listener(value);
  });
}

/**
 * 자리 값만으로 화면 관리 통합 사이드바 활성 여부를 판정한다(플랫폼·UA 판별 없음).
 * - 새 Desktop(1·2대+): `wide` + `home!=null` + `manage!=null` → true
 * - 브라우저(`auto`, `manage:null`, 1대) / 옛 Desktop(`wide`, `manage:null`, 1대) → false
 * - 모바일(`home:null`, `layout` 무관) → false
 */
export function isScreenUnifiedSidebar(slots: ScreenSlots | null, serverCount: number): boolean {
  if (slots === null) return false;
  if (slots.shell.layout === "compact") return false;
  if (slots.connections.home === null) return false;
  return slots.connections.manage !== null || serverCount > 1;
}

/** 집 `unifiedSidebar` 배치 키(`consoleId`): 집은 `"home"`, 그 외는 런타임이 넘긴 `machineId`(없으면 `store.id`). */
export function resolveStoreMachineId(store: ServerStore, homeStoreId: string): string {
  if (store.id === homeStoreId) return UNIFIED_SIDEBAR_HOME;
  return store.connection.machineId ?? store.id;
}

export interface UnifiedSidebarController {
  /** 화면 다중 서버 길 또는 옛 셸이 통합 배치를 활성화했는가. 거짓이면 기존 섹션 경로를 유지한다. */
  readonly active: boolean;
  /** `"screen"`이면 새 다중 서버 자리 컨트롤러, `"legacy"`이면 옛 셸 이벤트 경로다. */
  readonly mode?: "screen" | "legacy";
  readonly layout: UnifiedSidebarLayout | null;
  readonly machines: readonly UnifiedSidebarMachine[];
  readonly rows: readonly UnifiedSidebarRow[];
  readonly run: (command: UnifiedSidebarCommand) => void;
  /** `look` 는 선택이다. 없으면 그 머신의 기본 얼굴이 남고, 옛 콘솔은 생성을 유지한 채 얼굴을 무시한다. */
  readonly createCommodore: (input: { readonly consoleId: string; readonly alias: string; readonly look?: UnifiedCommodoreLook }) => Promise<ConsoleCommodoreCreateResult>;
}

interface ScreenUnifiedController {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => UnifiedSidebarState | null;
  readonly run: (command: UnifiedSidebarCommand) => void;
  readonly createCommodore: (input: { readonly consoleId: string; readonly alias: string; readonly look?: UnifiedCommodoreLook }) => Promise<ConsoleCommodoreCreateResult>;
  readonly dispose: () => void;
}

function unsupported(consoleId: string): ConsoleCommodoreCreateResult {
  return { v: 1, request: "unsupported", consoleId, ok: false, reason: "unsupported" };
}

function mapMachineStatus(
  store: ServerStore,
  isManaged: boolean,
  lifecycle: "running" | "stopped" | "starting" | "stopping" | "failed" | null,
): ConsoleSectionEntry["status"] {
  if (isManaged && lifecycle && lifecycle !== "running") {
    if (lifecycle === "stopping") return "stopping";
    if (lifecycle === "starting") return null;
    return "unreachable";
  }
  switch (store.connection.status.get()) {
    case "open": return "ready";
    case "unauthorized": return "untrusted";
    case "closed":
    case "incompatible":
    case "reconnecting":
      return "unreachable";
    case "connecting":
      return null;
  }
}

function createScreenUnifiedController(
  runtime: ScreenRuntimeValue,
  homeStore: ServerStore,
): ScreenUnifiedController {
  const listeners = createListenerSet();
  const cleanups: Array<() => void> = [];
  const storeSubscriptions = new Map<string, () => void>();
  const knownMachineIds = new Map<string, string>();
  let disposed = false;
  let homeReadState: "idle" | "loading" | "loaded" | "unsupported" = "idle";
  let readRetryBlockedThisTick = false;
  let storedLayout: UnifiedSidebarLayout | null = null;
  let projected: UnifiedSidebarState | null = null;
  let dirtyLayout: UnifiedSidebarLayout | null = null;
  let writeInFlight = false;

  const emit = (): void => {
    if (!disposed) listeners.emit();
  };

  const buildSnapshots = (): UnifiedMachineSnapshot[] => {
    const stores = runtime.servers.all.get();
    const managedTargets = runtime.slots.shell.managed?.targets.get() ?? [];
    const managedStates = runtime.slots.shell.managed?.states.get() ?? null;
    const snapshots: UnifiedMachineSnapshot[] = [];

    for (const store of stores) {
      const isHome = store.id === homeStore.id;
      const consoleId = resolveStoreMachineId(store, homeStore.id);
      knownMachineIds.set(store.id, consoleId);
      const isManaged = managedTargets.includes(store.id);
      const managedState = isManaged ? (managedStates?.get(store.id) ?? null) : null;
      const lifecycle = managedState?.lifecycle ?? null;
      const label = store.connection.label.get() || store.id;
      const detail = store.connection.detail.get();
      const status = mapMachineStatus(store, isManaged, lifecycle);
      const connStatus = store.connection.status.get();
      const attention = getServerAttentionSnapshot(store);

      // 원격·관리 서버가 연결 해제·멈춤 상태이면 명부를 비워 행은 내리고(배치 멤버십은 유지)
      // 아래 UnifiedMachineNotices로 안내를 띄운다(canary 042ee2884 stopped-meta.json 동작 일치).
      let roster: UnifiedMachineSnapshot["roster"] = null;
      if (connStatus === "open") {
        if (attention.rosterStatus === "ok" && attention.roster !== null) {
          roster = {
            status: "ok",
            more: attention.roster.more,
            sections: attention.roster.sections ?? [],
            commodores: attention.roster.commodores,
            ...(attention.roster.unsectionedCollapsed ? { unsectionedCollapsed: true as const } : {}),
          };
        } else if (attention.rosterStatus === "unsupported" || attention.rosterStatus === "unavailable") {
          roster = { status: attention.rosterStatus, more: 0, sections: [], commodores: [] };
        }
      } else if (connStatus === "reconnecting") {
        roster = { status: "unavailable", more: 0, sections: [], commodores: [] };
      }

      snapshots.push({
        consoleId,
        label,
        address: detail ?? label,
        home: isHome,
        kind: isHome || isManaged ? "local" : "remote",
        status,
        entryId: store.id,
        path: isHome ? "loopback" : isManaged ? "wsl" : "remote",
        roster,
      });
    }
    return snapshots;
  };

  const flushPendingWrite = (): void => {
    if (disposed || writeInFlight || dirtyLayout === null || homeReadState !== "loaded") return;
    if (homeStore.connection.status.get() !== "open" || !isServerBootAuthorized(homeStore)) return;
    writeInFlight = true;
    void (async () => {
      try {
        while (
          !disposed
          && dirtyLayout !== null
          && homeReadState === "loaded"
          && homeStore.connection.status.get() === "open"
          && isServerBootAuthorized(homeStore)
        ) {
          const candidate: UnifiedSidebarLayout = dirtyLayout;
          const body = JSON.stringify({ layout: candidate });
          try {
            const response = await homeStore.request(UNIFIED_SIDEBAR_PATH, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body,
            });
            if (!response.ok) break;
            if (dirtyLayout === candidate) dirtyLayout = null;
          } catch {
            break;
          }
        }
      } finally {
        writeInFlight = false;
      }
    })();
  };

  const enqueueWrite = (layout: UnifiedSidebarLayout): void => {
    if (homeReadState !== "loaded" || disposed) return;
    dirtyLayout = layout;
    flushPendingWrite();
  };

  const applyCreateOverrides = (state: UnifiedSidebarState): UnifiedSidebarState => {
    const byId = new Map(runtime.servers.all.get().map((s) => [s.id, s]));
    const managedTargets = runtime.slots.shell.managed?.targets.get() ?? [];
    const managedStates = runtime.slots.shell.managed?.states.get() ?? null;
    const machines = state.machines.map((machine) => {
      const store = machine.entryId ? byId.get(machine.entryId) : undefined;
      if (!store || machine.home) return machine;
      const isManaged = managedTargets.includes(store.id);
      const lifecycle = isManaged ? (managedStates?.get(store.id)?.lifecycle ?? null) : null;
      if (isManaged && lifecycle && lifecycle !== "running") {
        return { ...machine, creatable: false, createBlock: "unreachable" as const };
      }
      if (store.connection.access.get() === "monitoring") {
        return { ...machine, creatable: false, createBlock: "access" as const };
      }
      return machine;
    });
    return { ...state, machines };
  };

  const projectAndEmit = (allowWrite: boolean): void => {
    if (disposed) return;
    const snapshots = buildSnapshots();
    if (homeReadState === "loaded") {
      if (storedLayout === null) {
        const seeded = seedUnifiedFromSnapshots(snapshots, () => crypto.randomUUID());
        if (seeded) {
          storedLayout = seeded;
          if (allowWrite) enqueueWrite(seeded);
        } else {
          const homeRosterStatus = getServerAttentionSnapshot(homeStore).rosterStatus;
          if (homeRosterStatus === "unsupported" || homeRosterStatus === "unavailable") {
            const ephemeral = reconcileUnifiedSidebar(EMPTY_EPHEMERAL_LAYOUT, snapshots, () => crypto.randomUUID());
            projected = applyCreateOverrides(projectUnifiedSidebar(ephemeral, snapshots));
            emit();
            return;
          }
        }
      } else {
        const reconciled = reconcileUnifiedSidebar(storedLayout, snapshots, () => crypto.randomUUID());
        if (JSON.stringify(reconciled) !== JSON.stringify(storedLayout)) {
          storedLayout = reconciled;
          if (allowWrite) enqueueWrite(reconciled);
        }
      }
    } else if (homeReadState === "unsupported") {
      const base = storedLayout ?? EMPTY_EPHEMERAL_LAYOUT;
      storedLayout = reconcileUnifiedSidebar(base, snapshots, () => crypto.randomUUID());
    }
    projected = storedLayout ? applyCreateOverrides(projectUnifiedSidebar(storedLayout, snapshots)) : null;
    emit();
  };

  const syncFromHome = (): void => {
    if (disposed || homeReadState !== "idle" || readRetryBlockedThisTick) return;
    if (homeStore.connection.status.get() !== "open" || !isServerBootAuthorized(homeStore)) return;
    homeReadState = "loading";
    void homeStore.request(UNIFIED_SIDEBAR_PATH, { method: "GET" })
      .then(async (response) => {
        if (disposed) return;
        if (response.status === 404) {
          homeReadState = "unsupported";
          projectAndEmit(false);
          return;
        }
        if (!response.ok) {
          homeReadState = "idle";
          readRetryBlockedThisTick = true;
          queueMicrotask(() => { readRetryBlockedThisTick = false; });
          return;
        }
        const body: unknown = await response.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body) || (body as { v?: unknown }).v !== 1 || !("layout" in body)) {
          homeReadState = "unsupported";
          projectAndEmit(false);
          return;
        }
        const rawLayout = (body as { layout: unknown }).layout;
        if (rawLayout === null) {
          homeReadState = "loaded";
          storedLayout = null;
          projectAndEmit(true);
          return;
        }
        if (isUnifiedSidebarLayout(rawLayout)) {
          homeReadState = "loaded";
          storedLayout = rawLayout;
          projectAndEmit(true);
          return;
        }
        homeReadState = "unsupported";
        projectAndEmit(false);
      })
      .catch(() => {
        if (disposed) return;
        // 일시적 오류면 다시 시도할 수 있게 idle로 되돌린다.
        homeReadState = "idle";
        readRetryBlockedThisTick = true;
        queueMicrotask(() => { readRetryBlockedThisTick = false; });
      });
  };

  const dropConsole = (consoleId: string): void => {
    if (disposed || !storedLayout || consoleId === UNIFIED_SIDEBAR_HOME) return;
    const next = withoutUnifiedConsole(storedLayout, consoleId);
    if (JSON.stringify(next) === JSON.stringify(storedLayout)) return;
    storedLayout = next;
    enqueueWrite(next);
    projectAndEmit(false);
  };

  const syncServerSubscriptions = (): void => {
    const stores = runtime.servers.all.get();
    const currentIds = new Set(stores.map((s) => s.id));

    for (const [id, cleanup] of [...storeSubscriptions]) {
      if (currentIds.has(id)) continue;
      cleanup();
      storeSubscriptions.delete(id);
      const removedMachineId = knownMachineIds.get(id);
      knownMachineIds.delete(id);
      if (removedMachineId && removedMachineId !== UNIFIED_SIDEBAR_HOME) {
        dropConsole(removedMachineId);
      }
    }

    for (const store of stores) {
      knownMachineIds.set(store.id, resolveStoreMachineId(store, homeStore.id));
      if (storeSubscriptions.has(store.id)) continue;
      const stopAttention = startServerAttention(store, {
        isActive: () => runtime.servers.activeId.get() === store.id,
      });
      const onChange = () => {
        if (store.id === homeStore.id) {
          if (homeReadState === "idle") syncFromHome();
          else if (dirtyLayout !== null) flushPendingWrite();
        }
        projectAndEmit(true);
      };
      const offAtt = subscribeServerAttention(store, onChange);
      const offLabel = store.connection.label.subscribe(onChange);
      const offDetail = store.connection.detail.subscribe(onChange);
      const offStatus = store.connection.status.subscribe(onChange);
      const offContract = store.connection.contract.subscribe(onChange);
      const offAccess = store.connection.access.subscribe(onChange);
      storeSubscriptions.set(store.id, () => {
        stopAttention();
        offAtt();
        offLabel();
        offDetail();
        offStatus();
        offContract();
        offAccess();
      });
    }

    if (homeReadState === "idle") syncFromHome();
    projectAndEmit(true);
  };

  cleanups.push(runtime.servers.all.subscribe(syncServerSubscriptions));
  cleanups.push(runtime.servers.activeId.subscribe(() => projectAndEmit(false)));
  if (runtime.slots.shell.managed) {
    cleanups.push(runtime.slots.shell.managed.targets.subscribe(() => projectAndEmit(false)));
    cleanups.push(runtime.slots.shell.managed.states.subscribe(() => projectAndEmit(false)));
  }

  syncServerSubscriptions();

  return {
    subscribe: listeners.subscribe,
    getSnapshot: () => projected,
    run(command: UnifiedSidebarCommand): void {
      if (disposed) return;
      if (command.op === "state") {
        if (homeReadState === "idle") syncFromHome();
        else projectAndEmit(false);
        return;
      }
      if (!storedLayout) {
        if (homeReadState === "idle") syncFromHome();
        return;
      }
      const next = applyUnifiedSidebarCommand(storedLayout, command, () => crypto.randomUUID());
      if (!next) return;
      storedLayout = next;
      projectAndEmit(false);
      enqueueWrite(next);
    },
    async createCommodore(input): Promise<ConsoleCommodoreCreateResult> {
      const request = crypto.randomUUID();
      const fail = (reason: UnifiedCreateReason): ConsoleCommodoreCreateResult => ({
        v: 1,
        request,
        consoleId: input.consoleId,
        ok: false,
        reason,
      });
      const target = runtime.servers.all.get().find(
        (store) => resolveStoreMachineId(store, homeStore.id) === input.consoleId,
      );
      if (!target) return fail("unavailable");
      const status = target.connection.status.get();
      if (status === "unauthorized") return fail("untrusted");
      if (status !== "open") return fail("unreachable");
      if (target.connection.access.get() === "monitoring") return fail("access");

      try {
        const response = await target.request("/api/v1/commodore/create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ alias: input.alias }),
        });
        if (response.status === 401 || response.status === 403) return fail("access");
        if (response.status === 404) return fail("unsupported");
        if (response.status === 400) return fail("invalid");
        if (!response.ok) return fail("unavailable");
        const body: unknown = await response.json().catch(() => null);
        const commodoreId = body && typeof body === "object" && !Array.isArray(body)
          ? (body as { commodoreId?: unknown }).commodoreId
          : undefined;
        if (typeof commodoreId !== "string" || commodoreId.length === 0) return fail("unavailable");

        if (input.look) {
          await target.request("/api/v1/avatars", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "set",
              key: commodoreAvatarKey(commodoreId),
              base: input.look.base,
              tone: input.look.tone,
            }),
          }).catch(() => undefined);
        }

        // 집 배치에 새 사령관을 즉시 반영·저장하고 대상 서버 명부를 다시 읽는다.
        if (storedLayout && !storedLayout.order.some((row) => row.consoleId === input.consoleId && row.commodoreId === commodoreId)) {
          const nextLayout: UnifiedSidebarLayout = {
            ...storedLayout,
            order: [...storedLayout.order, { consoleId: input.consoleId, commodoreId }],
          };
          if (isUnifiedSidebarLayout(nextLayout)) {
            storedLayout = nextLayout;
            enqueueWrite(nextLayout);
          }
        }
        refreshServerAttentionRoster(target);
        projectAndEmit(false);
        return { v: 1, request, consoleId: input.consoleId, ok: true, commodoreId };
      } catch (error: unknown) {
        if (isMonitoringReadOnlyError(error)) return fail("access");
        return fail("unreachable");
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      dirtyLayout = null;
      for (const cleanup of cleanups) {
        try { cleanup(); } catch { /* ignore */ }
      }
      cleanups.length = 0;
      for (const cleanup of storeSubscriptions.values()) {
        try { cleanup(); } catch { /* ignore */ }
      }
      storeSubscriptions.clear();
      knownMachineIds.clear();
      listeners.clear();
    },
  };
}

function getOrCreateScreenUnifiedController(
  runtime: ScreenRuntimeValue,
  homeStore: ServerStore,
): ScreenUnifiedController {
  return homeStore.retain<ScreenUnifiedController>(
    SCREEN_UNIFIED_RETAIN_KEY,
    () => createScreenUnifiedController(runtime, homeStore),
    (controller) => controller.dispose(),
  );
}

const NOOP_SUBSCRIBE = () => () => undefined;
const NULL_SNAPSHOT = () => null;

export function useUnifiedSidebar(): UnifiedSidebarController {
  const runtime = useOptionalScreenRuntime();
  const serverStores = useOptionalServerStores();
  const screenManaged = runtime !== null && isScreenUnifiedSidebar(runtime.slots, serverStores.length);
  const homeStore = screenManaged && runtime.slots.connections.home
    ? runtime.servers.get(runtime.slots.connections.home.id)
    : null;
  const controller = screenManaged && homeStore
    ? getOrCreateScreenUnifiedController(runtime, homeStore)
    : null;

  const screenState = useSyncExternalStore(
    controller ? controller.subscribe : NOOP_SUBSCRIBE,
    controller ? controller.getSnapshot : NULL_SNAPSHOT,
    NULL_SNAPSHOT,
  );

  const shell = useDesktopHomeOrigin();
  const legacyState = useSyncExternalStore(
    (listener) => { legacyStateListeners.add(listener); return () => { legacyStateListeners.delete(listener); }; },
    () => legacyUnifiedState,
    () => null,
  );

  const legacyActive = legacyState !== null || shell.capabilities.includes(CONSOLE_UNIFIED_SIDEBAR_CAPABILITY);
  const legacyRun = useCallback((command: UnifiedSidebarCommand) => {
    if (!legacyActive) return;
    location.assign(consoleSectionCommandUrl(location.origin, { unified: command }));
  }, [legacyActive]);
  const legacyCreateCommodore = useCallback((input: { readonly consoleId: string; readonly alias: string; readonly look?: UnifiedCommodoreLook }) => {
    if (!legacyActive) return Promise.resolve(unsupported(input.consoleId));
    const request = crypto.randomUUID();
    return new Promise<ConsoleCommodoreCreateResult>((resolve) => {
      const finish = (result: ConsoleCommodoreCreateResult) => {
        if (result.request !== request) return;
        legacyCreateListeners.delete(finish);
        window.clearTimeout(timer);
        resolve(result);
      };
      const timer = window.setTimeout(() => {
        legacyCreateListeners.delete(finish);
        resolve({ v: 1, request, consoleId: input.consoleId, ok: false, reason: "unavailable" });
      }, CREATE_TIMEOUT_MS);
      legacyCreateListeners.add(finish);
      location.assign(consoleSectionCommandUrl(location.origin, { createCommodore: { consoleId: input.consoleId, alias: input.alias, request, ...(input.look ? { look: { base: input.look.base, tone: input.look.tone } } : {}) } }));
    });
  }, [legacyActive]);

  if (controller !== null) {
    return {
      active: true,
      mode: "screen",
      layout: screenState?.layout ?? null,
      machines: screenState?.machines ?? [],
      rows: screenState?.rows ?? [],
      run: controller.run,
      createCommodore: controller.createCommodore,
    };
  }

  return {
    active: legacyActive,
    mode: "legacy",
    layout: legacyState?.layout ?? null,
    machines: legacyState?.machines ?? [],
    rows: legacyState?.rows ?? [],
    run: legacyRun,
    createCommodore: legacyCreateCommodore,
  };
}
