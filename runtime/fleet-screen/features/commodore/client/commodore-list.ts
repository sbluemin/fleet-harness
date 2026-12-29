import { useCallback, useSyncExternalStore } from "react";

import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { CommodoreLastMessage, CommodoreTheaterSummary, ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreEvent, CommodoreStateChange } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { commodoreLastMessage, isCountableCommodoreReply } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getFleetMachines } from "../../../core/client/src/runtime/fleet-lead.js";
import { createServerBucket, getActiveServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { isServerLive } from "../../../core/client/src/runtime/server-watch.js";
import { commodoreReads } from "./commodore-reads.js";
import { fetchCommodores } from "./theaters-api.js";
import { wasCommodoreRemoved } from "./commodore-delete-events.js";
import { COMMODORE_SIDEBAR_CHANNEL, EMPTY_SIDEBAR_LAYOUT, type CommodoreSidebarLayout } from "@fleet-console/protocol/features/commodore/shared/contracts/sidebar-layout";

/**
 * 사령관 목록 — `fetchCommodores()` 와 commodore SSE 의 state/run 이 다시 읽게 한다.
 * 섹션 루프의 원천은 Theater 목록이 아니라 이 목록이다.
 * 서버별 상태(`commodore:list`)는 `ServerStore.retain`과 `server.storage`(`c:<id>:fleet.mobile.commodore`)에 분리 보관한다.
 */

export const COMMODORE_LIST_RETAIN_KEY = "commodore:list";
const COMMODORE_CHANNEL = "commodore";
const MOBILE_COMMODORE_KEY = "fleet.mobile.commodore";

interface CommodoreListBucket {
  commodores: readonly ConsoleCommodoreSummary[];
  loaded: boolean;
  lastRefreshSucceeded: boolean;
  /** 마지막 목록 읽기가 실패해 지금 보이는 목록을 믿을 수 없다 — 빈 목록(성공)과 가른다. 다음 성공 또는 전체 목록 교체에서 풀린다. */
  failed: boolean;
  sidebarLayout: CommodoreSidebarLayout;
  sidebarOrder: readonly string[];
  zoneCommodoreId: string | null;
  mobileCommodoreId: string | null;
  refreshFlight: Promise<void> | null;
  refreshAgain: boolean;
  inflightSwitchEpoch: number;
  completedSwitchEpoch: number;
  reconnectedSwitchEpoch: number;
  /** 사령관마다 마지막으로 받은 `run` — 계열(`step`)과 나머지를 따로 둔다. */
  readonly lastRuns: Map<string, { readonly rest: string; readonly step: string | null }>;
  /** 목록을 읽기 전에 명부로만 아는 사령관. */
  rosterIds: readonly string[];
  readonly listeners: Set<() => void>;
  disposed: boolean;
}

function readSavedMobileCommodore(server: ServerStore | null): string | null {
  if (!server) return null;
  try { return server.storage.get(MOBILE_COMMODORE_KEY); } catch { return null; }
}

function saveMobileCommodore(bucket: CommodoreListBucket, server: ServerStore | null, commodoreId: string | null): void {
  bucket.mobileCommodoreId = commodoreId;
  if (!server) return;
  try {
    server.storage.set(MOBILE_COMMODORE_KEY, commodoreId);
  } catch { /* 저장소를 쓸 수 없어도 이번 화면의 선택은 유지한다. */ }
}

function createCommodoreListBucket(server: ServerStore | null): CommodoreListBucket {
  return {
    commodores: [],
    loaded: false,
    lastRefreshSucceeded: false,
    failed: false,
    sidebarLayout: EMPTY_SIDEBAR_LAYOUT,
    sidebarOrder: [],
    zoneCommodoreId: null,
    mobileCommodoreId: readSavedMobileCommodore(server),
    refreshFlight: null,
    refreshAgain: false,
    inflightSwitchEpoch: -1,
    completedSwitchEpoch: -1,
    reconnectedSwitchEpoch: -1,
    lastRuns: new Map(),
    rosterIds: [],
    listeners: new Set(),
    disposed: false,
  };
}

function disposeCommodoreListBucket(bucket: CommodoreListBucket): void {
  bucket.disposed = true;
  bucket.commodores = [];
  bucket.loaded = false;
  bucket.lastRefreshSucceeded = false;
  bucket.failed = false;
  bucket.sidebarLayout = EMPTY_SIDEBAR_LAYOUT;
  bucket.sidebarOrder = [];
  bucket.zoneCommodoreId = null;
  bucket.mobileCommodoreId = null;
  bucket.refreshFlight = null;
  bucket.refreshAgain = false;
  bucket.inflightSwitchEpoch = -1;
  bucket.completedSwitchEpoch = -1;
  bucket.reconnectedSwitchEpoch = -1;
  bucket.lastRuns.clear();
  bucket.rosterIds = [];
  bucket.listeners.clear();
}

const activeListeners = new Set<() => void>();
const buckets = createServerBucket<CommodoreListBucket>({
  key: COMMODORE_LIST_RETAIN_KEY,
  create: createCommodoreListBucket,
  dispose: disposeCommodoreListBucket,
});
let lastNotifiedServer: ServerStore | null | undefined = undefined;
let activeServerWatcherInstalled = false;
let listSwitchEpoch = 0;

function ensureActiveServerWatcher(): void {
  if (activeServerWatcherInstalled) return;
  activeServerWatcherInstalled = true;
  subscribeActiveServer(
    (active) => {
      if (active !== lastNotifiedServer) {
        notifyCommodoreListActiveServerChanged();
      }
    },
    { immediate: false },
  );
}

function resolveBucket(target?: ServerStore | null): { readonly bucket: CommodoreListBucket; readonly server: ServerStore | null } {
  ensureActiveServerWatcher();
  return buckets.resolve(target);
}

function emitBucket(bucket: CommodoreListBucket, server: ServerStore | null): void {
  if (bucket.disposed) return;
  const isActive = server === getActiveServer();
  if (isActive) lastNotifiedServer = server;
  const notified = new Set<() => void>();
  for (const listener of [...bucket.listeners]) {
    notified.add(listener);
    listener();
  }
  if (isActive) {
    for (const listener of [...activeListeners]) {
      if (!notified.has(listener)) listener();
    }
  }
}

/** 활성 서버 전환 시 사령관 목록 구독자를 깨워 새 서버의 보존 목록을 즉시 읽게 한다. */
export function notifyCommodoreListActiveServerChanged(): void {
  lastNotifiedServer = getActiveServer();
  for (const listener of [...activeListeners]) listener();
}

function forgetMissingMobileCommodore(bucket: CommodoreListBucket, server: ServerStore | null): void {
  if (bucket.mobileCommodoreId !== null && !bucket.commodores.some((row) => row.commodoreId === bucket.mobileCommodoreId)) {
    saveMobileCommodore(bucket, server, null);
  }
}

function subscribeServerBucket(contextServer: ServerStore | null, listener: () => void): () => void {
  ensureActiveServerWatcher();
  activeListeners.add(listener);
  const bucket = contextServer ? resolveBucket(contextServer).bucket : null;
  bucket?.listeners.add(listener);
  return () => {
    activeListeners.delete(listener);
    bucket?.listeners.delete(listener);
  };
}

function useCommodoreListSelector<T>(select: (bucket: CommodoreListBucket) => T): T {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => select(resolveBucket(contextServer ?? undefined).bucket), [contextServer, select]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const selectSidebarLayout = (bucket: CommodoreListBucket): CommodoreSidebarLayout => bucket.sidebarLayout;
const selectSidebarOrder = (bucket: CommodoreListBucket): readonly string[] => bucket.sidebarOrder;
const selectCommodores = (bucket: CommodoreListBucket): readonly ConsoleCommodoreSummary[] => bucket.commodores;
const selectLoaded = (bucket: CommodoreListBucket): boolean => bucket.loaded;
const selectFailed = (bucket: CommodoreListBucket): boolean => bucket.loaded && bucket.failed;
const selectZoneCommodore = (bucket: CommodoreListBucket): string | null => bucket.zoneCommodoreId;
const selectMobileCommodoreId = (bucket: CommodoreListBucket): string | null => (
  bucket.commodores.some((row) => row.commodoreId === bucket.mobileCommodoreId) ? bucket.mobileCommodoreId : null
);

export function useCommodoreSidebarLayout(): CommodoreSidebarLayout {
  return useCommodoreListSelector(selectSidebarLayout);
}
export function readSidebarOrder(targetServer?: ServerStore | null): readonly string[] {
  return resolveBucket(targetServer).bucket.sidebarOrder;
}
export function readCommodoreSidebarLayout(targetServer?: ServerStore | null): CommodoreSidebarLayout {
  return resolveBucket(targetServer).bucket.sidebarLayout;
}
export function replaceCommodoreSidebarLayout(next: CommodoreSidebarLayout, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return;
  bucket.sidebarLayout = next;
  emitBucket(bucket, server);
}
export function useSidebarOrder(): readonly string[] {
  return useCommodoreListSelector(selectSidebarOrder);
}
export function replaceSidebarOrder(next: readonly string[], targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return;
  bucket.sidebarOrder = next;
  emitBucket(bucket, server);
}

export function readCommodoreList(targetServer?: ServerStore | null): readonly ConsoleCommodoreSummary[] {
  return resolveBucket(targetServer).bucket.commodores;
}

/** 그 사령관이 사는 머신. 지금 보는 함대에서만 찾고, 없으면 `null`이다. 목록을 읽기 전에 끊긴 머신의 사령관은 적어 둔 명부로 찾는다. */
export function serverOfCommodore(commodoreId: string): ServerStore | null {
  const machines = getFleetMachines();
  return machines.find((server) => readCommodoreList(server).some((row) => row.commodoreId === commodoreId))
    ?? machines.find((server) => { const { bucket } = resolveBucket(server); return !bucket.loaded && bucket.rosterIds.includes(commodoreId); })
    ?? null;
}

/** 목록을 읽지 못한 머신에 사는 사령관. 명부로만 아는 사령관도 제 머신을 찾게 한다. */
export function noteRosterCommodores(server: ServerStore, commodoreIds: readonly string[]): void {
  resolveBucket(server).bucket.rosterIds = commodoreIds;
}

export function commodoreListLoaded(targetServer?: ServerStore | null): boolean {
  return resolveBucket(targetServer).bucket.loaded;
}

/** `targetServer`를 주면 화면의 서버가 무엇이든 그 서버의 목록이 바뀔 때 부른다. */
export function subscribeCommodoreList(listener: () => void, targetServer?: ServerStore): () => void {
  ensureActiveServerWatcher();
  const target = targetServer ? resolveBucket(targetServer).bucket.listeners : activeListeners;
  target.add(listener);
  return () => { target.delete(listener); };
}

export function useCommodoreList(): readonly ConsoleCommodoreSummary[] {
  return useCommodoreListSelector(selectCommodores);
}

/** 사령관 한 명의 선물 모자만 읽는다. 목록의 다른 값이 바뀌어도 아바타를 다시 그리지 않는다. */
export function useCommodoreGiftHat(commodoreId: string | null | undefined): NonNullable<ConsoleCommodoreSummary["world"]>["giftHat"] {
  const select = useCallback(
    (bucket: CommodoreListBucket) => (commodoreId ? bucket.commodores.find((row) => row.commodoreId === commodoreId)?.world?.giftHat : undefined),
    [commodoreId],
  );
  return useCommodoreListSelector(select);
}

/** 작전 구역 Theater 탭이 어느 사령관을 보는지. Inbox 의 theaterId 와 별개다. */
export function setZoneCommodore(commodoreId: string | null): void {
  const { bucket, server } = resolveBucket();
  if (bucket.zoneCommodoreId === commodoreId) return;
  bucket.zoneCommodoreId = commodoreId;
  emitBucket(bucket, server);
}

export function readZoneCommodore(): string | null {
  return resolveBucket().bucket.zoneCommodoreId;
}

export function useZoneCommodore(): string | null {
  return useCommodoreListSelector(selectZoneCommodore);
}

export function selectMobileCommodore(commodoreId: string | null): void {
  const { bucket, server } = resolveBucket();
  if (bucket.mobileCommodoreId === commodoreId) return;
  saveMobileCommodore(bucket, server, commodoreId);
  emitBucket(bucket, server);
}

export function readMobileCommodoreId(): string | null {
  // 목록 확인 전의 저장값을 목적지 주소로 옮기지 않는다. 삭제된 사령관이 주소로 되살아날 수 있다.
  return selectMobileCommodoreId(resolveBucket().bucket);
}

export function useMobileCommodoreSelection(): string | null {
  return useCommodoreListSelector(selectMobileCommodoreId);
}

export function replaceCommodoreList(next: readonly ConsoleCommodoreSummary[], targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return;
  bucket.commodores = next.filter((row) => !wasCommodoreRemoved(row.commodoreId));
  commodoreReads.current(server).list(bucket.commodores);
  forgetMissingMobileCommodore(bucket, server);
  bucket.loaded = true;
  bucket.failed = false;
  emitBucket(bucket, server);
}

function noteLastMessage(bucket: CommodoreListBucket, server: ServerStore | null, commodoreId: string, last: CommodoreLastMessage | null): void {
  if (!last || bucket.disposed) return;
  let changed = false;
  const next = bucket.commodores.map((row) => {
    if (row.commodoreId !== commodoreId || (row.last && row.last.at > last.at)) return row;
    changed = true;
    return { ...row, last, ...(last.from === "commodore" ? { lastResponse: last } : {}) };
  });
  if (!changed) return;
  bucket.commodores = next.filter((row) => !wasCommodoreRemoved(row.commodoreId));
  emitBucket(bucket, server);
}

/**
 * 진행 중인 사령관 목록 갱신이 끝날 때까지 기다려 최신 목록 성공 여부를 돌려준다.
 * 추가 HTTP 요청을 일으키지 않으며, 같은 전환에서 이미 완료된 성공 갱신이 있으면 그대로 `true`를 돌려준다.
 */
export async function waitForInflightCommodoreListRefresh(targetServer?: ServerStore | null): Promise<boolean> {
  const { bucket } = resolveBucket(targetServer);
  if (bucket.disposed) return false;
  if (bucket.refreshFlight) {
    await bucket.refreshFlight;
    return !bucket.disposed && bucket.lastRefreshSucceeded;
  }
  return listSwitchEpoch > 0 && bucket.completedSwitchEpoch === listSwitchEpoch && bucket.lastRefreshSucceeded;
}

export function refreshCommodoreList(targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return Promise.resolve();
  if (bucket.refreshFlight) {
    bucket.refreshAgain = true;
    return bucket.refreshFlight;
  }
  let resolveFlight!: () => void;
  const flight = new Promise<void>((resolve) => { resolveFlight = resolve; });
  bucket.refreshFlight = flight;
  void (async (): Promise<void> => {
    do {
      bucket.refreshAgain = false;
      if (bucket.disposed || !isServerLive(server)) return;
      const attemptSwitchEpoch = listSwitchEpoch;
      bucket.inflightSwitchEpoch = attemptSwitchEpoch;
      let switchedAway = false;
      try {
        const result = await fetchCommodores(undefined, server);
        if (bucket.disposed || !isServerLive(server)) return;
        bucket.commodores = result.commodores.filter((row) => !wasCommodoreRemoved(row.commodoreId));
        commodoreReads.current(server).list(bucket.commodores);
        bucket.sidebarLayout = result.sidebarLayout ?? EMPTY_SIDEBAR_LAYOUT;
        bucket.sidebarOrder = result.order ?? [];
        bucket.lastRefreshSucceeded = true;
        bucket.failed = false;
        bucket.completedSwitchEpoch = attemptSwitchEpoch;
        forgetMissingMobileCommodore(bucket, server);
      } catch (error) {
        if (isConnectionSwitchedError(error) || bucket.disposed) {
          switchedAway = true;
          return;
        }
        bucket.lastRefreshSucceeded = false;
        bucket.failed = true;
        // 목록이 비어도 기록의 commodoreId 로 섹션은 남는다.
      } finally {
        if (!switchedAway && !bucket.disposed) {
          bucket.loaded = true;
          emitBucket(bucket, server);
        }
      }
    } while (bucket.refreshAgain);
  })().finally(() => {
    if (bucket.refreshFlight === flight) {
      bucket.refreshFlight = null;
      bucket.inflightSwitchEpoch = -1;
    }
    resolveFlight();
  });
  return flight;
}

/**
 * 사령관 목록(`CommodoreListResponse` = `commodores[]` 요약·`order`·`sidebarLayout`)에 실제로 영향을 주는 `state` 변경만
 * 목록을 다시 읽는다. `language`·`description`·`coordinates`·`commander`·
 * `routines`·`asks`는 `ConsoleCommodoreSummary`에 실리지 않으므로 목록을 다시 읽지 않는다.
 */
const LIST_AFFECTING_STATE_CHANGES: ReadonlySet<CommodoreStateChange> = new Set([
  "order",
  "created",
  "theaters",
  "alias",
  "run",
  "clear",
  "world",
]);

/**
 * 계열만 바뀐 `run` 사건인지 — 턴 중 도구가 바뀔 때마다 오는 사건이라 목록 전체를 다시 읽지 않는다. 아바타는 상태 상점의
 * `run.step`을 읽으므로 목록이 몰라도 된다. 그 밖의 값이 하나라도 바뀌었거나 처음 받은 사건이면 예전처럼 다시 읽는다.
 */
function isStepOnlyRun(bucket: CommodoreListBucket, event: Extract<CommodoreEvent, { readonly op: "run" }>): boolean {
  const { step = null, ...rest } = event.run;
  const next = { rest: JSON.stringify(rest), step };
  const previous = bucket.lastRuns.get(event.commodoreId);
  bucket.lastRuns.set(event.commodoreId, next);
  return previous !== undefined && previous.rest === next.rest && previous.step !== next.step;
}

export function installCommodoreList(events: ClientConsoleEventsCapability): () => void {
  const initial = resolveBucket();
  if (initial.server === null || initial.server.connection.status.get() === "open") {
    void refreshCommodoreList(initial.server);
  }
  const offSwitch = subscribeActiveServer((_store, reason) => {
    if (reason === "switch") listSwitchEpoch += 1;
  }, { immediate: false });
  const off = events.subscribe(COMMODORE_CHANNEL, (payload, origin) => {
    const { bucket, server } = resolveBucket(origin);
    if (bucket.disposed) return;
    const event = payload as CommodoreEvent | null;
    if (event?.op === "removed") {
      commodoreReads.current(server).clear(event.commodoreId);
      bucket.lastRuns.delete(event.commodoreId);
      bucket.commodores = bucket.commodores.filter((row) => row.commodoreId !== event.commodoreId);
      if (bucket.zoneCommodoreId === event.commodoreId) bucket.zoneCommodoreId = null;
      if (bucket.mobileCommodoreId === event.commodoreId) saveMobileCommodore(bucket, server, null);
      emitBucket(bucket, server);
      void refreshCommodoreList(server);
    }
    // TF 삭제는 호스트가 순서·소속에서 id를 걷는다 — 목록 응답의 order를 다시 읽는다.
    if ((event as { readonly op?: string } | null)?.op === "taskforce-removed") void refreshCommodoreList(server);
    if (event?.op === "state" && event.change === "world") {
      const idx = bucket.commodores.findIndex((row) => row.commodoreId === event.commodoreId);
      if (idx !== -1) {
        const current = bucket.commodores[idx]!;
        const nextWorld = event.state.world;
        if (JSON.stringify(current.world ?? null) !== JSON.stringify(nextWorld ?? null)) {
          const nextRows = bucket.commodores.slice();
          nextRows[idx] = nextWorld ? { ...current, world: nextWorld } : { ...current, world: undefined };
          bucket.commodores = nextRows;
          emitBucket(bucket, server);
        }
      }
    }
    if ((event?.op === "state" && LIST_AFFECTING_STATE_CHANGES.has(event.change)) || (event?.op === "run" && !isStepOnlyRun(bucket, event))) {
      void refreshCommodoreList(server);
    }
    // 대화의 마지막 말은 목록을 다시 읽지 않고 그 행만 갈아 끼운다 — 기록 줄은 턴마다 여럿 온다.
    if (event?.op === "state" && event.change === "clear") commodoreReads.current(server).clear(event.commodoreId);
    if (event?.op === "transcript") {
      if (isCountableCommodoreReply(event.entry)) commodoreReads.current(server).record(event.commodoreId, event.entry.seq);
      noteLastMessage(bucket, server, event.commodoreId, commodoreLastMessage(event.entry));
    }
  }, { watched: true });
  const offReconnect = events.onReconnect?.((origin) => {
    const { bucket, server } = resolveBucket(origin);
    if (bucket.disposed || (server !== null && server.connection.status.get() !== "open")) return;
    if (server !== getActiveServer()) { void refreshCommodoreList(server); return; }
    const alreadyFreshInThisSwitch = listSwitchEpoch > 0
      && bucket.reconnectedSwitchEpoch !== listSwitchEpoch
      && (
        (bucket.refreshFlight !== null && bucket.inflightSwitchEpoch === listSwitchEpoch)
        || bucket.completedSwitchEpoch === listSwitchEpoch
      );
    bucket.reconnectedSwitchEpoch = listSwitchEpoch;
    if (alreadyFreshInThisSwitch) return;
    void refreshCommodoreList(server);
  }, { watched: true });
  const offSidebar = events.subscribe(COMMODORE_SIDEBAR_CHANNEL, (_payload, origin) => {
    const { bucket, server } = resolveBucket(origin);
    if (!bucket.disposed && (server === null || server.connection.status.get() === "open")) {
      void refreshCommodoreList(server);
    }
  }, { watched: true });
  return () => { offSwitch(); off(); offSidebar(); offReconnect?.(); };
}

/** 섹션 머리 이름. 별칭, 없으면 첫 Theater 이름, 없으면 현지화된 fallback. 서버 label 의 영문 Commodore 는 쓰지 않는다. */
export function commodoreSectionLabel(
  commodore: { readonly alias?: string; readonly theaters: readonly { readonly label: string }[] },
  fallbackLabel: string,
): string {
  return commodore.alias || commodore.theaters.find((theater) => theater.label)?.label || fallbackLabel;
}

export interface SidebarCommodore {
  readonly commodoreId: string;
  readonly label: string;
  readonly alias?: string;
  readonly theaters: readonly CommodoreTheaterSummary[];
  readonly lastResponse?: CommodoreLastMessage;
}

/**
 * 목록에 있는 사령관과, 아직 목록에 없는 기록의 commodoreId.
 * 로드 전이나 지연으로 목록이 비어도 기록은 그 id 의 임시 섹션에 남는다.
 */
export function sidebarCommodores(
  listed: readonly ConsoleCommodoreSummary[],
  records: readonly { readonly commodoreId: string }[],
  fallbackLabel: string,
): readonly SidebarCommodore[] {
  const byId = new Map<string, SidebarCommodore>();
  for (const commodore of listed) {
    byId.set(commodore.commodoreId, {
      commodoreId: commodore.commodoreId,
      label: commodoreSectionLabel(commodore, fallbackLabel),
      ...(commodore.alias ? { alias: commodore.alias } : {}),
      theaters: commodore.theaters,
      ...(commodore.lastResponse ? { lastResponse: commodore.lastResponse } : {}),
    });
  }
  const orphans: string[] = [];
  for (const row of records) {
    if (!row.commodoreId || byId.has(row.commodoreId) || orphans.includes(row.commodoreId)) continue;
    orphans.push(row.commodoreId);
  }
  orphans.sort();
  return [
    ...listed.map((commodore) => byId.get(commodore.commodoreId)!),
    ...orphans.map((commodoreId) => ({ commodoreId, label: fallbackLabel, theaters: [] as readonly CommodoreTheaterSummary[] })),
  ];
}

/** 모든 기록이 어느 섹션 id 에 들어가는지. 빠지면 그 기록 id 를 돌려준다. */
export function recordsMissingSection(
  records: readonly { readonly id: string; readonly commodoreId: string }[],
  sections: readonly { readonly commodoreId: string }[],
): readonly string[] {
  const ids = new Set(sections.map((section) => section.commodoreId));
  return records.filter((record) => !ids.has(record.commodoreId)).map((record) => record.id);
}

export function useCommodoreListLoaded(): boolean {
  return useCommodoreListSelector(selectLoaded);
}

/** 지금 콘솔의 사령관 목록을 마지막에 읽지 못했는가 — 사령관이 없는 빈 목록이면 거짓이다. */
export function useCommodoreListFailed(): boolean {
  return useCommodoreListSelector(selectFailed);
}

/** 목록이 처음 닿기 전에는 섹션을 세우지 않는다 — 기록만으로 세운 섹션은 이름·대화가 없는 기본값으로 보인다. */
export function useSidebarCommodores(
  records: readonly { readonly commodoreId: string }[],
  fallbackLabel: string,
): readonly SidebarCommodore[] {
  const listed = useCommodoreList();
  const loaded = useCommodoreListLoaded();
  return loaded ? sidebarCommodores(listed, records, fallbackLabel) : [];
}
