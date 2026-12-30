import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import type { KeyValueStore } from "../../../../../core/client/src/runtime/screen-storage.js";
import { subscribeFleetLead } from "../../../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../../core/client/src/runtime/server-store.js";

/**
 * 컨텍스트 레일의 사람 몫 상태. 카드별 접힘은 그 대화의 머신 저장소(`server.storage`)에 기억하고,
 * 펼친 상세(`details`)도 그 머신에 둔다. 떠 있는 칩 카드(`flyout`)는 화면에 하나라 어느 머신의 것도 아니다.
 */
export const CONTEXT_RAIL_RETAIN_KEY = "workbench:context-rail";
const CARDS_KEY = "fleet-console.contextRail.cards";

interface RailMemory {
  /** 보는 세션 카드를 사람이 접었다. */
  readonly collapsedFocus: readonly string[];
  /** 보는 세션이 아닌 카드를 사람이 펼쳤다. */
  readonly expandedOthers: readonly string[];
}

const EMPTY_MEMORY: RailMemory = { collapsedFocus: [], expandedOthers: [] };

function readMemory(storage: KeyValueStore | null): RailMemory {
  try {
    const raw = storage?.get(CARDS_KEY) ?? null;
    if (raw === null) return EMPTY_MEMORY;
    const value = JSON.parse(raw) as Partial<RailMemory>;
    const list = (input: unknown): string[] => Array.isArray(input) ? input.filter((id): id is string => typeof id === "string").slice(0, 200) : [];
    return { collapsedFocus: list(value.collapsedFocus), expandedOthers: list(value.expandedOthers) };
  } catch {
    return EMPTY_MEMORY;
  }
}

export interface ContextRailState {
  readonly memory: RailMemory;
  /** 펼친 상세(메모리 파일·MCP 도구·서버) 키. */
  readonly details: ReadonlySet<string>;
  /** 오버레이에서 상세 카드가 떠 있는 세션 id. */
  readonly flyout: string | null;
  /** `/context`가 카드를 펼쳐 달라고 한 마지막 요청. 값이 바뀌었다는 사실이 신호다. */
  readonly reveal: { readonly id: string; readonly nonce: number } | null;
}

type RailBookState = Pick<ContextRailState, "memory" | "details">;
type RailOverlay = Pick<ContextRailState, "flyout" | "reveal">;

interface ContextRailBucket {
  state: RailBookState;
  disposed: boolean;
}

const contextRailBucket = createServerBucket<ContextRailBucket>({
  key: CONTEXT_RAIL_RETAIN_KEY,
  create: (server) => ({ state: { memory: readMemory(server?.storage ?? null), details: new Set() }, disposed: false }),
  dispose: (bucket) => {
    bucket.disposed = true;
    bucket.state = { memory: EMPTY_MEMORY, details: new Set() };
  },
});
const NO_OVERLAY: RailOverlay = { flyout: null, reveal: null };
let overlay: RailOverlay = NO_OVERLAY;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function publishBucket(bucket: ContextRailBucket, next: RailBookState): void {
  if (bucket.disposed) return;
  bucket.state = next;
  emit();
}

function publishOverlay(next: RailOverlay): void {
  overlay = next;
  emit();
}

subscribeFleetLead(() => publishOverlay(NO_OVERLAY));

function remember(server: ServerStore | null, memory: RailMemory): void {
  try { server?.storage.set(CARDS_KEY, JSON.stringify(memory)); } catch { /* 기억하지 못하면 기본대로 선다 */ }
}

function subscribeContextRail(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getContextRailState(server: ServerStore | null): ContextRailState {
  return { ...contextRailBucket.of(server).state, ...overlay };
}

export function useContextRailState(): ContextRailState {
  const bucket = contextRailBucket.use();
  const book = useSyncExternalStore(subscribeContextRail, () => bucket.state, () => bucket.state);
  const shown = useSyncExternalStore(subscribeContextRail, () => overlay, () => overlay);
  return useMemo(() => ({ ...book, ...shown }), [book, shown]);
}

/** 보는 세션이면 접힘을, 아니면 펼침을 뒤집는다. 접힘/펼침은 카드별로 기억한다. */
export function toggleContextCard(id: string, focus: boolean, server: ServerStore | null): void {
  const bucket = contextRailBucket.of(server);
  const { memory } = bucket.state;
  const has = (list: readonly string[]) => list.includes(id);
  const flip = (list: readonly string[]) => has(list) ? list.filter((item) => item !== id) : [...list, id];
  const next: RailMemory = focus ? { ...memory, collapsedFocus: flip(memory.collapsedFocus) } : { ...memory, expandedOthers: flip(memory.expandedOthers) };
  remember(server, next);
  publishBucket(bucket, { ...bucket.state, memory: next });
}

export const getContextFlyout = (): string | null => overlay.flyout;

export function setContextFlyout(id: string | null): void {
  if (overlay.flyout === id) return;
  publishOverlay({ ...overlay, flyout: id });
}

/**
 * 레일이 선 자리. 가운데 대화는 빈 문자열이고, 그 위에 함께 뜨는 제독 대화창은 자기 이름을 쓴다.
 * 두 레일의 칩 id가 겹쳐도(루틴, 브라우저) 한쪽을 여닫는 일이 다른 쪽을 건드리지 않는다.
 */
export const ContextRailZone = createContext("");
const ZONE_SEPARATOR = "\u001f";

export interface ContextFlyoutControl {
  /** 이 자리에서 떠 있는 카드. 다른 자리에서 연 것은 null이다. */
  readonly flyout: string | null;
  read(): string | null;
  /** null은 이 자리의 카드만 닫는다. */
  set(id: string | null): void;
}

export function useContextFlyout(): ContextFlyoutControl {
  const zone = useContext(ContextRailZone);
  const raw = useSyncExternalStore(subscribeContextRail, getContextFlyout, getContextFlyout);
  const flyout = flyoutInZone(raw, zone);
  const control = useMemo(() => {
    const read = (): string | null => flyoutInZone(overlay.flyout, zone);
    return {
      read,
      set(id: string | null): void {
        if (id !== null) setContextFlyout(zone ? `${zone}${ZONE_SEPARATOR}${id}` : id);
        else if (read() !== null) setContextFlyout(null);
      },
    };
  }, [zone]);
  return { flyout, ...control };
}

function flyoutInZone(raw: string | null, zone: string): string | null {
  if (raw === null) return null;
  const at = raw.indexOf(ZONE_SEPARATOR);
  if (at < 0) return zone === "" ? raw : null;
  return raw.slice(0, at) === zone ? raw.slice(at + 1) : null;
}

export function toggleContextDetail(key: string, server: ServerStore | null): void {
  const bucket = contextRailBucket.of(server);
  const details = new Set(bucket.state.details);
  if (!details.delete(key)) details.add(key);
  publishBucket(bucket, { ...bucket.state, details });
}

export const CONTEXT_RAIL_EXTRA_PREFIX = "extra:";

export function contextRailExtraFlyoutId(id: string): string {
  return `${CONTEXT_RAIL_EXTRA_PREFIX}${id}`;
}

/** 보조 엣지 칩(목표·루틴 등)의 좌향 플라이아웃을 연다. */
export function revealContextExtra(id: string): void {
  const flyout = contextRailExtraFlyoutId(id);
  publishOverlay({ flyout, reveal: { id: flyout, nonce: (overlay.reveal?.nonce ?? 0) + 1 } });
}

/**
 * 한 세션의 카드를 펼쳐 보인다(`/context`). 오버레이는 그 세션의 상세 카드를 띄운다.
 */
export function revealContextCard(id: string, server: ServerStore | null): void {
  const bucket = contextRailBucket.of(server);
  const memory: RailMemory = {
    collapsedFocus: bucket.state.memory.collapsedFocus.filter((item) => item !== id),
    expandedOthers: bucket.state.memory.expandedOthers.includes(id) ? bucket.state.memory.expandedOthers : [...bucket.state.memory.expandedOthers, id],
  };
  remember(server, memory);
  publishBucket(bucket, { ...bucket.state, memory });
  publishOverlay({ ...overlay, reveal: { id, nonce: (overlay.reveal?.nonce ?? 0) + 1 } });
}
