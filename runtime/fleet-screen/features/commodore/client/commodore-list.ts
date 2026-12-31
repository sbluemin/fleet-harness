import { useCallback, useSyncExternalStore } from "react";

import type { ClientConsoleEventsCapability } from "../../workbench/shared/navigation-ports.js";
import type { CommodoreLastMessage, CommodoreTheaterSummary, ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreEvent, CommodoreStateChange } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { commodoreLastMessage, isCountableCommodoreReply } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { getFleetLead, getFleetMachines, subscribeFleet } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { commodoreReads } from "./commodore-reads.js";
import { fetchCommodores } from "./theaters-api.js";
import { adoptSidebar } from "../../workbench/client/sidebar/sidebar-state.js";
import { wasCommodoreRemoved } from "./commodore-delete-events.js";
import { SIDEBAR_CHANNEL, EMPTY_SIDEBAR_LAYOUT } from "@fleet-console/protocol/features/workbench/shared/sidebar";

/**
 * 사령관 목록 — `fetchCommodores()` 와 commodore SSE 의 state/run 이 다시 읽게 한다.
 * 섹션 루프의 원천은 Theater 목록이 아니라 이 목록이다.
 * 머신마다 따로 두고(`ServerStore.retain`), 읽는 쪽이 머신을 댄다. 사령관 id는 함대에서 하나뿐이라 id만으로 머신을 찾을 수 있다.
 */

export const COMMODORE_LIST_RETAIN_KEY = "commodore:list";
const COMMODORE_CHANNEL = "commodore";
const MOBILE_COMMODORE_KEY = "fleet.mobile.commodore";

interface CommodoreListBucket {
  commodores: readonly ConsoleCommodoreSummary[];
  /** 빈 목록도 한 번 받았으면 이후 갱신이 실패해도 유지한다. */
  hasList: boolean;
  lastRefreshSucceeded: boolean;
  /** 마지막 목록 읽기가 실패해 지금 보이는 목록을 믿을 수 없다 — 빈 목록(성공)과 가른다. 다음 성공 또는 전체 목록 교체에서 풀린다. */
  failed: boolean;
  refreshFlight: Promise<void> | null;
  refreshAgain: boolean;
  /** 사령관마다 마지막으로 받은 `run` — 계열(`step`)과 나머지를 따로 둔다. */
  readonly lastRuns: Map<string, { readonly rest: string; readonly step: string | null }>;
  /** 목록을 읽기 전에 명부로만 아는 사령관. */
  rosterIds: readonly string[];
  readonly listeners: Set<() => void>;
  disposed: boolean;
}

const buckets = createServerBucket<CommodoreListBucket>({
  key: COMMODORE_LIST_RETAIN_KEY,
  create: () => ({
    commodores: [],
    hasList: false,
    lastRefreshSucceeded: false,
    failed: false,
    refreshFlight: null,
    refreshAgain: false,
    lastRuns: new Map(),
    rosterIds: [],
    listeners: new Set(),
    disposed: false,
  }),
  dispose: (bucket) => {
    bucket.disposed = true;
    bucket.commodores = [];
    bucket.hasList = false;
    bucket.lastRefreshSucceeded = false;
    bucket.failed = false;
    bucket.refreshFlight = null;
    bucket.refreshAgain = false;
    bucket.lastRuns.clear();
    bucket.rosterIds = [];
    bucket.listeners.clear();
  },
});

/** 머신을 가리지 않고 듣는 구독자. */
const listeners = new Set<() => void>();

function emitBucket(bucket: CommodoreListBucket): void {
  if (bucket.disposed) return;
  for (const listener of new Set([...bucket.listeners, ...listeners])) listener();
}

/** 화면에 하나뿐인 선택. 어느 머신의 사령관이든 고를 수 있어 함대 대표에 둔다. */
interface CommodoreSelection {
  zoneCommodoreId: string | null;
  mobileCommodoreId: string | null;
}
const selections = createServerBucket<CommodoreSelection>({
  key: "commodore:selection",
  create: (lead) => {
    let saved: string | null = null;
    try { saved = lead?.storage.get(MOBILE_COMMODORE_KEY) ?? null; } catch { /* 저장소를 쓸 수 없으면 고른 것 없이 시작한다. */ }
    return { zoneCommodoreId: null, mobileCommodoreId: saved };
  },
});
const selection = (): CommodoreSelection => selections.of(getFleetLead());

function emitSelection(): void {
  for (const listener of [...listeners]) listener();
}

function saveMobileCommodore(commodoreId: string | null): void {
  selection().mobileCommodoreId = commodoreId;
  try {
    getFleetLead()?.storage.set(MOBILE_COMMODORE_KEY, commodoreId);
  } catch { /* 저장소를 쓸 수 없어도 이번 화면의 선택은 유지한다. */ }
}

/** 함대의 목록을 모두 읽었는데도 없는 사령관이면 폰의 선택을 거둔다. 아직 못 읽은 머신의 사령관은 남긴다. */
function forgetMissingMobileCommodore(): void {
  if (selection().mobileCommodoreId === null || readMobileCommodoreId() !== null) return;
  if (listedServers().every((server) => { const bucket = buckets.of(server); return bucket.hasList && !bucket.failed; })) saveMobileCommodore(null);
}

const listedServers = (): readonly (ServerStore | null)[] => getFleetLead() ? getFleetMachines() : [null];

function useCommodoreListSelector<T>(select: (bucket: CommodoreListBucket) => T): T {
  const bucket = buckets.of(useMachine());
  const subscribe = useCallback((listener: () => void) => {
    bucket.listeners.add(listener);
    return () => { bucket.listeners.delete(listener); };
  }, [bucket]);
  const getSnapshot = () => select(bucket);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const selectCommodores = (bucket: CommodoreListBucket): readonly ConsoleCommodoreSummary[] => bucket.commodores;
const selectLoaded = (bucket: CommodoreListBucket): boolean => bucket.hasList || bucket.failed;
const selectFailed = (bucket: CommodoreListBucket): boolean => bucket.failed;

export function readCommodoreList(server: ServerStore | null): readonly ConsoleCommodoreSummary[] {
  return buckets.of(server).commodores;
}

/** 목록을 한 번도 받지 못한 경우에만 null이다. */
export function readLastCommodoreList(server: ServerStore): readonly ConsoleCommodoreSummary[] | null {
  const bucket = buckets.of(server);
  return bucket.hasList ? bucket.commodores : null;
}

/** 함대의 모든 머신에서 읽어 둔 사령관. */
export const readFleetCommodores = (): readonly ConsoleCommodoreSummary[] => listedServers().flatMap((server) => readCommodoreList(server));

/** 그 사령관이 사는 머신. 지금 보는 함대에서만 찾고, 없으면 `null`이다. 목록을 읽기 전에 끊긴 머신의 사령관은 적어 둔 명부로 찾는다. */
export function serverOfCommodore(commodoreId: string): ServerStore | null {
  const machines = getFleetMachines();
  return machines.find((server) => readCommodoreList(server).some((row) => row.commodoreId === commodoreId))
    ?? machines.find((server) => { const bucket = buckets.of(server); return (!bucket.hasList || bucket.failed) && bucket.rosterIds.includes(commodoreId); })
    ?? null;
}

/** 목록을 읽지 못한 머신에 사는 사령관. 명부로만 아는 사령관도 제 머신을 찾게 한다. */
export function noteRosterCommodores(server: ServerStore, commodoreIds: readonly string[]): void {
  buckets.of(server).rosterIds = commodoreIds;
}

/** 마지막 읽기가 실패했다. */
export function commodoreListFailed(server: ServerStore | null): boolean {
  return selectFailed(buckets.of(server));
}

export function commodoreListLoaded(server: ServerStore | null): boolean {
  return selectLoaded(buckets.of(server));
}

/** `server`를 주면 그 머신의 목록이 바뀔 때만 부른다. 생략하면 어느 머신의 목록이든, 고른 사령관이 바뀌어도 부른다. */
export function subscribeCommodoreList(listener: () => void, server?: ServerStore | null): () => void {
  const target = server === undefined ? listeners : buckets.of(server).listeners;
  target.add(listener);
  return () => { target.delete(listener); };
}

export function useCommodoreList(): readonly ConsoleCommodoreSummary[] {
  return useCommodoreListSelector(selectCommodores);
}

/** 사령관 한 명의 선물 모자만 읽는다. 목록의 다른 값이 바뀌어도 아바타를 다시 그리지 않는다. */
export function useCommodoreGiftHat(commodoreId: string | null | undefined): NonNullable<ConsoleCommodoreSummary["world"]>["giftHat"] {
  return useCommodoreListSelector((bucket) => (commodoreId ? bucket.commodores.find((row) => row.commodoreId === commodoreId)?.world?.giftHat : undefined));
}

function subscribeSelection(listener: () => void): () => void {
  const offs = [subscribeCommodoreList(listener), subscribeFleet(listener)];
  return () => { for (const off of offs) off(); };
}

/** 작전 구역 Theater 탭이 어느 사령관을 보는지. Inbox 의 theaterId 와 별개다. */
export function setZoneCommodore(commodoreId: string | null): void {
  if (selection().zoneCommodoreId === commodoreId) return;
  selection().zoneCommodoreId = commodoreId;
  emitSelection();
}

export function readZoneCommodore(): string | null {
  return selection().zoneCommodoreId;
}

export function useZoneCommodore(): string | null {
  return useSyncExternalStore(subscribeSelection, readZoneCommodore, readZoneCommodore);
}

export function selectMobileCommodore(commodoreId: string | null): void {
  if (selection().mobileCommodoreId === commodoreId) return;
  saveMobileCommodore(commodoreId);
  emitSelection();
}

export function readMobileCommodoreId(): string | null {
  // 목록 확인 전의 저장값을 목적지 주소로 옮기지 않는다. 삭제된 사령관이 주소로 되살아날 수 있다.
  const { mobileCommodoreId } = selection();
  return mobileCommodoreId !== null && readFleetCommodores().some((row) => row.commodoreId === mobileCommodoreId) ? mobileCommodoreId : null;
}

export function useMobileCommodoreSelection(): string | null {
  return useSyncExternalStore(subscribeSelection, readMobileCommodoreId, readMobileCommodoreId);
}

function adoptCommodores(bucket: CommodoreListBucket, server: ServerStore | null, next: readonly ConsoleCommodoreSummary[]): void {
  bucket.commodores = next.filter((row) => !wasCommodoreRemoved(row.commodoreId));
  commodoreReads.of(server).list(bucket.commodores);
  bucket.hasList = true;
  bucket.failed = false;
  forgetMissingMobileCommodore();
}

export function replaceCommodoreList(next: readonly ConsoleCommodoreSummary[], server: ServerStore | null): void {
  const bucket = buckets.of(server);
  if (bucket.disposed) return;
  adoptCommodores(bucket, server, next);
  emitBucket(bucket);
}

function noteLastMessage(bucket: CommodoreListBucket, commodoreId: string, last: CommodoreLastMessage | null): void {
  if (!last || bucket.disposed) return;
  let changed = false;
  const next = bucket.commodores.map((row) => {
    if (row.commodoreId !== commodoreId || (row.last && row.last.at > last.at)) return row;
    changed = true;
    return { ...row, last, ...(last.from === "commodore" ? { lastResponse: last } : {}) };
  });
  if (!changed) return;
  bucket.commodores = next.filter((row) => !wasCommodoreRemoved(row.commodoreId));
  emitBucket(bucket);
}

/** 진행 중인 목록 갱신이 끝날 때까지 기다려, 방금 읽은 목록을 믿을 수 있는지 돌려준다. 추가 HTTP 요청은 일으키지 않는다. */
export async function waitForInflightCommodoreListRefresh(server: ServerStore | null): Promise<boolean> {
  const bucket = buckets.of(server);
  if (bucket.disposed || !bucket.refreshFlight) return false;
  await bucket.refreshFlight;
  return !bucket.disposed && bucket.lastRefreshSucceeded;
}

export function refreshCommodoreList(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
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
      try {
        const result = await fetchCommodores(undefined, server);
        if (bucket.disposed) return;
        adoptCommodores(bucket, server, result.commodores);
        adoptSidebar({ layout: result.sidebarLayout ?? EMPTY_SIDEBAR_LAYOUT, order: result.order ?? [] }, server);
        bucket.lastRefreshSucceeded = true;
      } catch {
        if (bucket.disposed) return;
        // 목록이 비어도 기록의 commodoreId 로 섹션은 남는다.
        bucket.lastRefreshSucceeded = false;
        bucket.failed = true;
      }
      emitBucket(bucket);
    } while (bucket.refreshAgain);
  })().finally(() => {
    if (bucket.refreshFlight === flight) bucket.refreshFlight = null;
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
  const off = events.subscribe(COMMODORE_CHANNEL, (payload, server) => {
    const bucket = buckets.of(server);
    if (bucket.disposed) return;
    const event = payload as CommodoreEvent | null;
    if (event?.op === "removed") {
      commodoreReads.of(server).clear(event.commodoreId);
      bucket.lastRuns.delete(event.commodoreId);
      bucket.commodores = bucket.commodores.filter((row) => row.commodoreId !== event.commodoreId);
      if (selection().zoneCommodoreId === event.commodoreId) selection().zoneCommodoreId = null;
      if (selection().mobileCommodoreId === event.commodoreId) saveMobileCommodore(null);
      emitBucket(bucket);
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
          emitBucket(bucket);
        }
      }
    }
    if ((event?.op === "state" && LIST_AFFECTING_STATE_CHANGES.has(event.change)) || (event?.op === "run" && !isStepOnlyRun(bucket, event))) {
      void refreshCommodoreList(server);
    }
    // 대화의 마지막 말은 목록을 다시 읽지 않고 그 행만 갈아 끼운다 — 기록 줄은 턴마다 여럿 온다.
    if (event?.op === "state" && event.change === "clear") commodoreReads.of(server).clear(event.commodoreId);
    if (event?.op === "transcript") {
      if (isCountableCommodoreReply(event.entry)) commodoreReads.of(server).record(event.commodoreId, event.entry.seq);
      noteLastMessage(bucket, event.commodoreId, commodoreLastMessage(event.entry));
    }
  });
  const reread = (server: ServerStore): void => {
    if (server.connection.status.get() === "open") void refreshCommodoreList(server);
  };
  const offReconnect = events.onReconnect?.(reread);
  const offSidebar = events.subscribe(SIDEBAR_CHANNEL, (_payload, server) => { reread(server); });
  return () => { off(); offSidebar(); offReconnect?.(); };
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

/** 이 머신의 사령관 목록을 마지막에 읽지 못했는가 — 사령관이 없는 빈 목록이면 거짓이다. */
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
