import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import type { KeyValueStore } from "../../../../../core/client/src/runtime/screen-storage.js";
import { createServerBucket } from "../../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../../core/client/src/runtime/server-store.js";

/**
 * 컨텍스트 레일의 사람 몫 상태. 카드별 접힘은 서버별 저장소(`server.storage`)에 기억하고,
 * 펼친 상세(`details`)는 서버별 버킷에 유지한다. 떠 있는 칩 카드(`flyout`)는 일시 오버레이로 서버 전환 시 닫는다.
 */
export const CONTEXT_RAIL_RETAIN_KEY = "workspace:context-rail";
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
  /** 오버레이에서 상세 카드가 떠 있는 세션 id. */
  readonly flyout: string | null;
  /** 펼친 상세(메모리 파일·MCP 도구·서버) 키. */
  readonly details: ReadonlySet<string>;
  /** `/context`가 카드를 펼쳐 달라고 한 마지막 요청. 값이 바뀌었다는 사실이 신호다. */
  readonly reveal: { readonly id: string; readonly nonce: number } | null;
}

interface ContextRailBucket {
  state: ContextRailState;
  disposed: boolean;
}

function createInitialState(server: ServerStore | null): ContextRailState {
  const storage = server?.storage ?? null;
  return {
    memory: readMemory(storage),
    flyout: null,
    details: new Set(),
    reveal: null,
  };
}

function createBucket(server: ServerStore | null): ContextRailBucket {
  return { state: createInitialState(server), disposed: false };
}

function disposeBucket(bucket: ContextRailBucket): void {
  bucket.disposed = true;
  bucket.state = {
    memory: EMPTY_MEMORY,
    flyout: null,
    details: new Set(),
    reveal: null,
  };
}

const contextRailBucket = createServerBucket<ContextRailBucket>({
  key: CONTEXT_RAIL_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});
const listeners = new Set<() => void>();

function resolveBucket(target?: ServerStore | null): { readonly bucket: ContextRailBucket; readonly server: ServerStore | null } {
  return contextRailBucket.resolve(target);
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function publishBucket(bucket: ContextRailBucket, next: ContextRailState): void {
  if (bucket.disposed) return;
  bucket.state = next;
  emit();
}

function closeFlyoutIfOpen(server: ServerStore | null): void {
  const existing = contextRailBucket.peek(server);
  if (existing && !existing.disposed && existing.state.flyout !== null) {
    existing.state = { ...existing.state, flyout: null };
  }
}

// 서버 전환 시 일시 오버레이(flyout)만 닫고, memory·details는 각 서버 버킷에 그대로 보존한다.
contextRailBucket.subscribeActive((nextStore, reason, previousStore) => {
  if (reason === "initial") return;
  if (previousStore !== nextStore) {
    closeFlyoutIfOpen(previousStore);
    closeFlyoutIfOpen(nextStore);
  }
  emit();
});

function remember(server: ServerStore | null, memory: RailMemory): void {
  try { server?.storage.set(CARDS_KEY, JSON.stringify(memory)); } catch { /* 기억하지 못하면 기본대로 선다 */ }
}

function subscribeContextRail(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getContextRailState(server?: ServerStore | null): ContextRailState {
  return resolveBucket(server).bucket.state;
}

export function useContextRailState(): ContextRailState {
  const bucket = contextRailBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.state,
    [bucket],
  );
  return useSyncExternalStore(subscribeContextRail, getSnapshot, getSnapshot);
}

/** 보는 세션이면 접힘을, 아니면 펼침을 뒤집는다. 접힘/펼침은 카드별로 기억한다. */
export function toggleContextCard(id: string, focus: boolean, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  const { memory } = bucket.state;
  const has = (list: readonly string[]) => list.includes(id);
  const flip = (list: readonly string[]) => has(list) ? list.filter((item) => item !== id) : [...list, id];
  const next: RailMemory = focus ? { ...memory, collapsedFocus: flip(memory.collapsedFocus) } : { ...memory, expandedOthers: flip(memory.expandedOthers) };
  remember(server, next);
  publishBucket(bucket, { ...bucket.state, memory: next });
}

export function setContextFlyout(id: string | null, targetServer?: ServerStore | null): void {
  const { bucket } = resolveBucket(targetServer);
  if (bucket.state.flyout === id) return;
  publishBucket(bucket, { ...bucket.state, flyout: id });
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
  const raw = useContextRailState().flyout;
  const flyout = flyoutInZone(raw, zone);
  const control = useMemo(() => {
    const read = (): string | null => flyoutInZone(getContextRailState().flyout, zone);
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

export function toggleContextDetail(key: string, targetServer?: ServerStore | null): void {
  const { bucket } = resolveBucket(targetServer);
  const details = new Set(bucket.state.details);
  if (!details.delete(key)) details.add(key);
  publishBucket(bucket, { ...bucket.state, details });
}

export const CONTEXT_RAIL_EXTRA_PREFIX = "extra:";

export function contextRailExtraFlyoutId(id: string): string {
  return `${CONTEXT_RAIL_EXTRA_PREFIX}${id}`;
}

/** 보조 엣지 칩(목표·루틴 등)의 좌향 플라이아웃을 연다. */
export function revealContextExtra(id: string, targetServer?: ServerStore | null): void {
  const { bucket } = resolveBucket(targetServer);
  const flyoutId = contextRailExtraFlyoutId(id);
  publishBucket(bucket, { ...bucket.state, flyout: flyoutId, reveal: { id: flyoutId, nonce: (bucket.state.reveal?.nonce ?? 0) + 1 } });
}

/**
 * 한 세션의 카드를 펼쳐 보인다(`/context`). 오버레이는 그 세션의 상세 카드를 띄운다.
 */
export function revealContextCard(id: string, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  const memory: RailMemory = {
    collapsedFocus: bucket.state.memory.collapsedFocus.filter((item) => item !== id),
    expandedOthers: bucket.state.memory.expandedOthers.includes(id) ? bucket.state.memory.expandedOthers : [...bucket.state.memory.expandedOthers, id],
  };
  remember(server, memory);
  publishBucket(bucket, { ...bucket.state, memory, reveal: { id, nonce: (bucket.state.reveal?.nonce ?? 0) + 1 } });
}
