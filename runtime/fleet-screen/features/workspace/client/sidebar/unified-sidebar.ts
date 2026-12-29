import { useSyncExternalStore } from "react";
import {
  UNIFIED_SIDEBAR_HOME,
  UNIFIED_SIDEBAR_PATH,
  applyUnifiedSidebarCommand,
  isUnifiedSidebarLayout,
  projectUnifiedSidebar,
  readConsoleRosterBoard,
  readConsoleRosterTaskforces,
  reconcileUnifiedSidebar,
  seedUnifiedFromSnapshots,
  withoutUnifiedConsole,
  type ConsoleCommodoreCreateResult,
  type ConsoleRosterCommodore,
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
import { commodoreReads } from "../../../commodore/client/commodore-reads.js";
import { rosterActivityVisual, trackRosterActivityTransitions } from "./objective-records-side-bar-store.js";
import { groupFleets, useFleets } from "../../../../core/client/src/runtime/fleets.js";
import { drainResponse } from "../../../../connection/response-body.js";

/**
 * Desktop 심리스 사이드바가 통합 배치를 읽고 쓰는 자리.
 *
 * - 슬롯 기반 단일 경로: `isScreenUnifiedSidebar(slots, serverCount)`가 참일 때 `homeStore`에 유지되는
 *   화면 컨트롤러가 모든 연결 서버의 `core:attention` 명부로 스냅숏을 만들고, 집 연결 `UNIFIED_SIDEBAR_PATH`로
 *   배치를 읽고 직렬 저장한다.
 * - 한 벌에는 한 함대의 머신만 담는다. `homeStore`는 그 함대를 대표하는 콘솔이다. 머신이 하나뿐인 다른 함대는
 *   그 콘솔의 섹션을 그대로 쓴다.
 * - 브라우저(`manage: null`, 1대)·홈 없음(`home: null`): `active`가 거짓이고 각 호스트 기존 경로를 유지한다.
 */

const SCREEN_UNIFIED_RETAIN_KEY = "workspace:unified-sidebar";
const EMPTY_EPHEMERAL_LAYOUT: UnifiedSidebarLayout = {
  v: 1,
  seeded: true,
  sections: [],
  membership: [],
  order: [],
  unsectionedCollapsed: false,
};

/**
 * 자리 값만으로 화면 관리 통합 사이드바 활성 여부를 판정한다(플랫폼·UA 판별 없음).
 * - Desktop(1·2대+): `wide` + `home!=null` + (`manage!=null` || `serverCount > 1`) → true
 * - 브라우저(`auto`, `manage:null`, 1대) → false
 * - 홈 없음(`home:null`) → false
 */
export function isScreenUnifiedSidebar(slots: ScreenSlots | null, serverCount: number): boolean {
  if (slots === null) return false;
  if (slots.connections.home === null) return false;
  return slots.connections.manage !== null || serverCount > 1;
}

/** 집 `unifiedSidebar` 배치 키(`consoleId`): 집은 `"home"`, 그 외는 런타임이 넘긴 `machineId`(없으면 `store.id`). */
export function resolveStoreMachineId(store: ServerStore, homeStoreId: string): string {
  if (store.id === homeStoreId) return UNIFIED_SIDEBAR_HOME;
  return store.connection.machineId ?? store.id;
}

export interface UnifiedSidebarController {
  /** 화면 다중 서버 길이 통합 배치를 활성화했는가. 거짓이면 로컬 섹션 경로를 유지한다. */
  readonly active: boolean;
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
): UnifiedSidebarMachine["status"] {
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

/** 보고 있지 않은 머신의 새 답 수와, 그 사이 끝난 턴의 「새 답」을 남긴다. */
function noteRosterActivity(store: ServerStore): void {
  const { roster } = getServerAttentionSnapshot(store);
  if (!roster || roster === notedRosters.get(store)) return;
  notedRosters.set(store, roster);
  commodoreReads.forServer(store).list(roster.commodores.flatMap(({ id }) => {
    const replies = readConsoleRosterBoard(roster, id)?.replies;
    return replies ? [{ commodoreId: id, replies }] : [];
  }));
  trackRosterActivityTransitions(roster.commodores.flatMap(({ id }) => (readConsoleRosterBoard(roster, id)?.rows ?? [])
    .map((row) => ({ id: row.id, activity: rosterActivityVisual(row.activity) }))), store);
}
const notedRosters = new WeakMap<ServerStore, object>();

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

  const fleetMachines = (): readonly ServerStore[] =>
    groupFleets(runtime.servers.all.get(), runtime.slots.connections.home).find((fleet) => fleet.lead === homeStore)?.machines ?? [];

  const emit = (): void => {
    if (!disposed) listeners.emit();
  };

  const buildSnapshots = (): UnifiedMachineSnapshot[] => {
    const stores = fleetMachines();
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

      // 꺼진 머신은 마지막 명부로 행을 흐리게 남긴다. 한 번도 읽지 못했으면 하단 머신 알림 줄이 상태와 복구 동작을 준다.
      let roster: UnifiedMachineSnapshot["roster"] = null;
      const running = connStatus === "open" && (!isManaged || !lifecycle || lifecycle === "running");
      const commodores: readonly ConsoleRosterCommodore[] = attention.roster ? [
        ...attention.roster.commodores,
        // 태스크포스도 한 줄이다. 화면의 서버가 세우는 줄과 같은 `taskforce:` id 를 쓴다.
        ...readConsoleRosterTaskforces(attention.roster).map((row) => ({
          id: `taskforce:${row.id}`, name: row.name, look: null, run: row.judging.length > 0 && !row.chainPaused ? "working" as const : "quiet" as const, ...(row.section ? { section: row.section } : {}),
        })),
      ] : [];
      if (attention.roster !== null && connStatus !== "unauthorized" && connStatus !== "incompatible") {
        roster = {
          status: running && attention.rosterStatus === "ok" ? "ok" : "unavailable",
          more: attention.roster.more,
          sections: attention.roster.sections ?? [],
          commodores: running ? commodores : commodores.map(({ run: _run, commanders: _commanders, moreCommanders: _more, ...rest }) => rest),
          ...(attention.roster.unsectionedCollapsed ? { unsectionedCollapsed: true as const } : {}),
        };
      } else if (connStatus === "reconnecting") {
        roster = { status: "unavailable", more: 0, sections: [], commodores: [] };
      } else if (running && (attention.rosterStatus === "unsupported" || attention.rosterStatus === "unavailable")) {
        roster = { status: attention.rosterStatus, more: 0, sections: [], commodores: [] };
      }

      snapshots.push({
        consoleId,
        label,
        address: detail ?? label,
        home: isHome,
        kind: store.connection.accessPath === "loopback" || store.connection.accessPath === "wsl" ? "local" : "remote",
        status,
        entryId: store.id,
        // Homes older than SSH Consoles refuse a layout that names a path they do not know.
        path: store.connection.accessPath === "ssh" ? "remote" : store.connection.accessPath,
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
            drainResponse(response);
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
    const byId = new Map(fleetMachines().map((s) => [s.id, s]));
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
    const stores = fleetMachines();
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
      const syncHome = () => {
        if (store.id === homeStore.id) {
          if (homeReadState === "idle") syncFromHome();
          else if (dirtyLayout !== null) flushPendingWrite();
        }
      };
      const onChange = () => {
        syncHome();
        projectAndEmit(true);
      };
      let seen = getServerAttentionSnapshot(store);
      const offAtt = subscribeServerAttention(store, () => {
        syncHome();
        const { roster, rosterStatus } = getServerAttentionSnapshot(store);
        // 승인·안 읽음·도구 계열만 바뀐 알림은 배치와 무관하다.
        if (roster === seen.roster && rosterStatus === seen.rosterStatus) return;
        seen = getServerAttentionSnapshot(store);
        if (runtime.servers.activeId.get() !== store.id) noteRosterActivity(store);
        projectAndEmit(true);
      });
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
  // 떠난 머신은 보는 동안 바뀐 얼굴·보드를 명부로 한 번 맞춘 뒤 사건을 따라간다.
  let activeId = runtime.servers.activeId.get();
  cleanups.push(runtime.servers.activeId.subscribe(() => {
    const left = activeId;
    activeId = runtime.servers.activeId.get();
    const store = left !== null && left !== activeId ? fleetMachines().find((item) => item.id === left) : undefined;
    if (store) refreshServerAttentionRoster(store);
    projectAndEmit(false);
  }));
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
      const target = fleetMachines().find(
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
          }).then(drainResponse, () => undefined);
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
const NOOP_RUN = (): void => undefined;
const UNSUPPORTED_CREATE = (input: { readonly consoleId: string; readonly alias: string; readonly look?: UnifiedCommodoreLook }) =>
  Promise.resolve(unsupported(input.consoleId));

function useScreenUnifiedController(): ScreenUnifiedController | null {
  const runtime = useOptionalScreenRuntime();
  const serverStores = useOptionalServerStores();
  const { current, isHome } = useFleets();
  const screenManaged = runtime !== null && isScreenUnifiedSidebar(runtime.slots, serverStores.length)
    && (isHome || (current?.machines.length ?? 0) > 1);
  const homeStore = screenManaged ? current?.lead ?? null : null;
  return screenManaged && homeStore
    ? getOrCreateScreenUnifiedController(runtime, homeStore)
    : null;
}

export interface UnifiedSidebarOrder {
  readonly layout: UnifiedSidebarLayout;
  readonly commodoreIds: readonly string[];
}

const orders = new WeakMap<ScreenUnifiedController, UnifiedSidebarOrder>();

/** 사이드바의 차례와 섹션만 읽는다. 줄의 상태가 바뀔 때마다 다시 그리지 않는다. */
export function useUnifiedSidebarOrder(enabled: boolean): UnifiedSidebarOrder | null {
  const own = useScreenUnifiedController();
  const controller = enabled ? own : null;
  const read = (): UnifiedSidebarOrder | null => {
    const state = controller?.getSnapshot();
    if (!controller || !state?.layout) return null;
    const last = orders.get(controller);
    if (last && last.layout === state.layout && last.commodoreIds.length === state.rows.length
      && state.rows.every((row, index) => row.commodoreId === last.commodoreIds[index])) return last;
    const next = { layout: state.layout, commodoreIds: state.rows.map((row) => row.commodoreId) };
    orders.set(controller, next);
    return next;
  };
  return useSyncExternalStore(controller ? controller.subscribe : NOOP_SUBSCRIBE, read, NULL_SNAPSHOT);
}

export function useUnifiedSidebar(): UnifiedSidebarController {
  const controller = useScreenUnifiedController();

  const screenState = useSyncExternalStore(
    controller ? controller.subscribe : NOOP_SUBSCRIBE,
    controller ? controller.getSnapshot : NULL_SNAPSHOT,
    NULL_SNAPSHOT,
  );

  if (controller !== null) {
    return {
      active: true,
      layout: screenState?.layout ?? null,
      machines: screenState?.machines ?? [],
      rows: screenState?.rows ?? [],
      run: controller.run,
      createCommodore: controller.createCommodore,
    };
  }

  return {
    active: false,
    layout: null,
    machines: [],
    rows: [],
    run: NOOP_RUN,
    createCommodore: UNSUPPORTED_CREATE,
  };
}
