import type { DeviceStorage } from "../../../../slots/index.js";

/** 사령관 목표 패널 폭 기기 키 (CSS px 정수 문자열). */
export const OBJECTIVE_PANEL_WIDTH_KEY = "fleet-console.commodore.objectivePanelWidth";
/** 사령관 목표 패널 도킹 열림 여부 기기 키 (`"1" | "0"`). */
export const OBJECTIVE_PANEL_OPEN_KEY = "fleet-console.commodore.objectivePanelOpen";
/** 지휘관 목표 상세 패널 도킹 열림 여부 기기 키 (`"1" | "0"`). 미설정 시 기본 펼침(`true`). */
export const COMMANDER_OBJECTIVE_PANEL_OPEN_KEY = "fleet-console.commander.objectivePanelOpen";
/** 태스크포스 우측 활동 패널 도킹 열림 여부 기기 키 (`"1" | "0"`). 미설정 시 기본 펼침(`true`). */
export const TASKFORCE_ACTIVITY_PANEL_OPEN_KEY = "fleet-console.taskforce.activityPanelOpen";
/** 사령관 목표 패널 섹션 접힘 상태 기기 키 (JSON `{ "not-started"?: boolean, "completed"?: boolean }`). */
export const OBJECTIVE_PANEL_SECTIONS_KEY = "fleet-console.commodore.objectivePanelSections";
/** 제독 활동 패널 섹션 접힘 상태 기기 키 (JSON `{ attention?: boolean, active?: boolean, recent?: boolean }`). */
export const ADMIRAL_ACTIVITY_SECTIONS_KEY = "fleet-console.admiral.activityPanelSections";
/** 제독·통합 대화 우측 패널 도킹 열림 여부 기기 키 (`"1" | "0"`). 미설정 시 기본 펼침(`true`). */
export const ADMIRAL_ACTIVITY_PANEL_OPEN_KEY = "fleet-console.admiral.activityPanelOpen";
/** 제독 활동 패널 폭 기기 키 (CSS px 정수 문자열). 사령관 목표 패널 폭과 따로 기억한다. */
export const ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY = "fleet-console.admiral.activityPanelWidth";
/** 바탕화면 옆 패널의 오른쪽 칸과 왼쪽 칸의 폭 (CSS px 정수 문자열). 콘솔 패널의 폭과 따로 기억한다. */
export const DESKTOP_PANEL_WIDTH_KEY = "fleet-console.desktop.panelWidth";
export const DESKTOP_CHAT_WIDTH_KEY = "fleet-console.desktop.chatWidth";
/** 바탕화면 플로우의 폭 (CSS px 정수 문자열). 높이는 비율로 정해진다. */
export const DESKTOP_FLOW_WIDTH_KEY = "fleet-console.desktop.flowWidth";
/** 사령관 목표 패널 필터 상태 기기 키 (JSON `{ filter: "all" | "active" | "waiting", filterOpen: boolean }`). */
export const OBJECTIVE_PANEL_FILTER_KEY = "fleet-console.commodore.objectivePanelFilter";
/** 사령관 목표 패널 기본 폭 (CSS px). */
export const DEFAULT_OBJECTIVE_PANEL_WIDTH_PX = 380;
/** 마지막으로 보고 있던 서버 연결 id 기기 키. */
export const ACTIVE_CONNECTION_STORAGE_KEY = "fleet-console.active-connection";
/** 화면 표시 언어 기기 키. */
export const LOCALE_STORAGE_KEY = "fleet-console.locale";
/** 옛 접두 없는 서버별 키를 `c:<connectionId>:`로 1회 옮겼음을 남기는 서버별 표식 키. */
export const LEGACY_SERVER_STORAGE_MIGRATED_KEY = "fleet-console.storage.legacy-migrated";

/**
 * 접두 없이 옛 출처(`localStorage`)에 저장되던 서버별 영속 키 단일 목록.
 * 기기 설정 키(`fleet-console.locale`, `fleet-console.theme-hint` 등)는 제외한다.
 */
export const LEGACY_SERVER_STORAGE_KEYS = [
  "fleet-console.rail.activePanelId",
  "fleet-console.rail.pinnedPanels",
  "fleet-console.rail.chromeExpanded",
  "fleet-console.update.seen",
  "fleet-console.update-notice-dismissed",
  "fleet-console.commissioningSeen",
  "fleet.palette.recentCommands",
  "fleet-console.sidebar.commanderExpanded",
  "fleet-console.sidebar.commanderSections.collapsed",
  "fleet-console.contextRail.cards",
  "fleet.theWorld.lastRecapBaseline.v1",
  "fleet.theWorld.villageBiomes.v1",
  "fleet.theWorld.villageLandmarks.v1",
  "fleet.theWorld.villageEmblems.v1",
  "fleet.theWorld.districtStyles.v1",
  "fleet.theWorld.commodoreGifts.v1",
  "fleet.theWorld.districtNotes.v1",
  "fleet.theWorld.unlockedStamps.v1",
  "fleet.theWorld.caughtFishCounts.v1",
  "fleet.theWorld.releasedFishIds.v1",
  "fleet.theWorld.mailboxReadKeys.v1",
  "fleet.theWorld.focusDailySessions.v1",
  "fleet.theWorld.pinnedDestinations.v1",
  "fleet.theWorld.operationFlag.v1",
] as const;

/** Theater id가 뒤에 붙는 옛 서버별 영속 키 접두 목록. */
export const LEGACY_SERVER_STORAGE_PREFIXES = [
  "fleet-console.canvas.",
] as const;

const LEGACY_SERVER_STORAGE_KEY_SET: ReadonlySet<string> = new Set(LEGACY_SERVER_STORAGE_KEYS);

/** 같은 키의 백엔드 쓰기 최소 간격(ms). 포인터 해제·문서 숨김 시에는 즉시 내보낸다. */
export const STORAGE_COALESCE_MS = 250;

export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
  /** 같은 탭 쓰기와 다른 탭 `storage` 이벤트(`localStorage` 폴백 한정)를 구독한다. */
  subscribe?(key: string, listener: () => void): () => void;
}

export interface SubscribableKeyValueStore extends KeyValueStore {
  subscribe(key: string, listener: () => void): () => void;
}

export interface ScreenStorage {
  /** 기기 키 — 옛 이름 그대로 읽고 쓴다. */
  readonly device: SubscribableKeyValueStore;
  /**
   * 서버 데이터 키 — `c:<connectionId>:<옛 키>`.
   * 집 서버(`isHome === true`)에서 접두 붙은 키가 없고 접두 없는 옛 키가 있으면 한 번 복사해 온다(옛 키는 지우지 않는다).
   */
  forServer(connectionId: string, isHome: boolean): SubscribableKeyValueStore;
  /** 탭 수명 세션 저장소 — 서버 데이터 키는 `c:<connectionId>:<옛 키>`. */
  forServerSession(connectionId: string): SubscribableKeyValueStore;
  /** 개수가 늘어나는 키(표면별·패널별 등)를 단일 JSON 맵으로 상한(maxEntries) 안에 유지한다. */
  boundedMap(scope: KeyValueStore, mapKey: string, maxEntries: number): BoundedKeyMap;
  /**
   * 서버가 목록에서 사라질 때(`manage.forget`) 호출한다.
   * `c:<connectionId>:` 접두의 보류 쓰기·타이머·캐시·이관 기록을 백엔드에 쓰지 않고 즉시 버린다.
   */
  dropServer(connectionId: string): void;
  /** 묶어 둔 쓰기를 백엔드에 즉시 내보낸다. */
  flush(): void;
  /** 보류 중인 쓰기를 내보내고 전역 플러시·동기화 리스너를 걷는다. */
  dispose(): void;
}

export interface BoundedKeyMap {
  get(entryKey: string): string | null;
  set(entryKey: string, value: string | null): void;
  delete(entryKey: string): void;
  entries(): ReadonlyArray<readonly [string, string]>;
}

export interface CreateScreenStorageOptions {
  /** `slots.shell.storage` — null이면 `window.localStorage`를 쓴다. */
  readonly backend: DeviceStorage | null;
  /** 테스트 주입용 `sessionStorage` 대역. 생략하면 `window.sessionStorage`. */
  readonly sessionBackend?: DeviceStorage | null;
  /** 테스트 주입용 타이머 간격(기본 250ms). */
  readonly coalesceMs?: number;
  /** 테스트 주입용 이벤트 대상. 생략하면 `window`·`document`. */
  readonly windowTarget?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
  readonly documentTarget?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState"> | null;
  /** 테스트 주입용 `localStorage` 대조 대상(`backend === null`일 때 `storage` 이벤트 `storageArea` 확인). */
  readonly localStorageArea?: Storage | null;
}

export function serverStorageKey(connectionId: string, key: string): string {
  return `c:${connectionId}:${key}`;
}

/**
 * 접두 없는 옛 키가 서버별 영속 키인지 판별한다(단일 출처: `LEGACY_SERVER_STORAGE_KEYS`·`LEGACY_SERVER_STORAGE_PREFIXES`).
 * 이미 `c:` 접두가 붙은 키나 기기 설정 키는 false.
 */
export function isLegacyServerStorageKey(key: string): boolean {
  if (!key || key.startsWith("c:")) return false;
  if (LEGACY_SERVER_STORAGE_KEY_SET.has(key)) return true;
  return LEGACY_SERVER_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length);
}

/**
 * `forServer(connectionId, isHome)`와 `migrateLegacyServerStorage()`가 공유하는 단일 키 복사 규칙.
 * 이미 `c:<connectionId>:<key>` 값이 있으면 덮지 않고, 옛 키도 지우지 않는다.
 */
function copyLegacyServerKeyIfAbsent(
  read: (key: string) => string | null,
  write: (key: string, value: string | null) => void,
  connectionId: string,
  key: string,
): string | null {
  const scoped = serverStorageKey(connectionId, key);
  const current = read(scoped);
  if (current !== null) return null;
  const legacy = read(key);
  if (legacy === null) return null;
  write(scoped, legacy);
  return legacy;
}

export interface MigrateLegacyServerStorageOptions {
  /** 대상 저장소. 생략하면 브라우저 `window.localStorage`를 쓴다. */
  readonly storage?: Storage | DeviceStorage | null;
  /** `DeviceStorage`처럼 키 열거가 없을 때 추가로 검사할 동적 서버 키 목록(선택). */
  readonly extraKeys?: readonly string[];
}

export interface MigrateLegacyServerStorageResult {
  /** 이미 1회 이관 표식이 있거나 저장소를 쓸 수 없어 건너뛰었는지. */
  readonly skipped: boolean;
  /** 실제로 `c:<connectionId>:<key>`로 복사된 옛 키 목록. */
  readonly migratedKeys: readonly string[];
}

function isWebStorage(candidate: Storage | DeviceStorage): candidate is Storage {
  return typeof (candidate as Partial<Storage>).getItem === "function"
    && typeof (candidate as Partial<Storage>).setItem === "function";
}

/**
 * 옛 접두 없는 서버별 `localStorage` 키를 `c:<connectionId>:<key>`로 **한 번만** 복사한다.
 *
 * - 대상: 원격 Console 출처의 `/console/`을 열지만
 *   연결이 `kind: "remote"`·`home: null`이라 `forServer(..., isHome)`의 자동 이관을 타지 않는 경로.
 * - 이미 `c:<connectionId>:<key>` 값이 있으면 덮지 않는다.
 * - 옛 접두 없는 키는 지우지 않는다(옛 앱 복귀 호환).
 * - 완료 표식(`c:<connectionId>:fleet-console.storage.legacy-migrated = "1"`)을 남겨 한 번만 돈다.
 */
export function migrateLegacyServerStorage(
  connectionId: string,
  options: MigrateLegacyServerStorageOptions = {},
): MigrateLegacyServerStorageResult {
  if (!connectionId) return { skipped: true, migratedKeys: [] };

  let target: Storage | DeviceStorage | null = null;
  if (options.storage !== undefined) {
    target = options.storage;
  } else {
    try {
      target = typeof window !== "undefined" ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target) return { skipped: true, migratedKeys: [] };

  const webStorage = isWebStorage(target) ? target : null;
  const read = (key: string): string | null => {
    try {
      return webStorage ? webStorage.getItem(key) : (target as DeviceStorage).get(key);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string | null): void => {
    try {
      if (webStorage) {
        if (value === null) webStorage.removeItem(key);
        else webStorage.setItem(key, value);
      } else {
        (target as DeviceStorage).set(key, value);
      }
    } catch {
      // QuotaExceededError·사생활 모드는 삼킨다.
    }
  };

  const markerKey = serverStorageKey(connectionId, LEGACY_SERVER_STORAGE_MIGRATED_KEY);
  if (read(markerKey) === "1") {
    return { skipped: true, migratedKeys: [] };
  }

  const candidates = new Set<string>(LEGACY_SERVER_STORAGE_KEYS);
  if (webStorage) {
    try {
      for (let i = 0; i < webStorage.length; i += 1) {
        const key = webStorage.key(i);
        if (key !== null && isLegacyServerStorageKey(key)) {
          candidates.add(key);
        }
      }
    } catch {
      // 키 열거 실패 시 정적 목록만으로 이어 간다.
    }
  }
  if (options.extraKeys) {
    for (const key of options.extraKeys) {
      if (isLegacyServerStorageKey(key)) candidates.add(key);
    }
  }

  const migratedKeys: string[] = [];
  for (const key of candidates) {
    if (copyLegacyServerKeyIfAbsent(read, write, connectionId, key) !== null) {
      migratedKeys.push(key);
    }
  }
  write(markerKey, "1");
  return { skipped: false, migratedKeys };
}

function browserStorageAdapter(kind: "local" | "session"): DeviceStorage {
  const resolve = (): Storage | null => {
    try {
      if (typeof window === "undefined") return null;
      return kind === "local" ? window.localStorage : window.sessionStorage;
    } catch {
      return null;
    }
  };
  return {
    get(key: string): string | null {
      const storage = resolve();
      if (!storage) return null;
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string | null): void {
      const storage = resolve();
      if (!storage) return;
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    },
  };
}

function safeBackendGet(backend: DeviceStorage, key: string): string | null {
  try {
    return backend.get(key);
  } catch {
    return null;
  }
}

function safeBackendSet(backend: DeviceStorage, key: string, value: string | null): void {
  try {
    backend.set(key, value);
  } catch {
    // 저장소 상한 초과(QuotaExceededError) 또는 사생활 모드는 삼키고 메모리 값을 유지한다.
  }
}

export function createScreenStorage(options: CreateScreenStorageOptions): ScreenStorage {
  const usesBrowserLocalStorage = options.backend === null;
  const backend = options.backend ?? browserStorageAdapter("local");
  const sessionBackend = options.sessionBackend ?? browserStorageAdapter("session");
  const coalesceMs = options.coalesceMs ?? STORAGE_COALESCE_MS;

  const memoryCache = new Map<string, string | null>();
  const pendingWrites = new Map<string, string | null>();
  const keyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const sessionCache = new Map<string, string | null>();
  const migratedHomeKeys = new Set<string>();
  const keyListeners = new Map<string, Set<() => void>>();
  const sessionKeyListeners = new Map<string, Set<() => void>>();
  let disposed = false;

  const notifyKey = (map: Map<string, Set<() => void>>, key: string): void => {
    const set = map.get(key);
    if (!set) return;
    for (const listener of [...set]) listener();
  };

  const subscribeKey = (map: Map<string, Set<() => void>>, key: string, listener: () => void): () => void => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set?.size === 0) map.delete(key);
    };
  };

  const flushKey = (key: string): void => {
    const timer = keyTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      keyTimers.delete(key);
    }
    if (!pendingWrites.has(key)) return;
    const value = pendingWrites.get(key) ?? null;
    pendingWrites.delete(key);
    safeBackendSet(backend, key, value);
  };

  const flushAll = (): void => {
    for (const key of [...pendingWrites.keys()]) flushKey(key);
  };

  const readRaw = (key: string): string | null => {
    if (memoryCache.has(key)) return memoryCache.get(key) ?? null;
    const value = safeBackendGet(backend, key);
    memoryCache.set(key, value);
    return value;
  };

  const writeRaw = (key: string, value: string | null): void => {
    const current = readRaw(key);
    if (current === value && !pendingWrites.has(key)) return;
    memoryCache.set(key, value);
    if (disposed) {
      safeBackendSet(backend, key, value);
      notifyKey(keyListeners, key);
      return;
    }
    pendingWrites.set(key, value);
    if (coalesceMs <= 0) {
      flushKey(key);
      notifyKey(keyListeners, key);
      return;
    }
    // 고정 창 묶기: 같은 키에 타이머가 이미 걸려 있으면 유지하고 마지막 값만 갱신한다.
    if (!keyTimers.has(key)) {
      keyTimers.set(key, setTimeout(() => flushKey(key), coalesceMs));
    }
    notifyKey(keyListeners, key);
  };

  const win = options.windowTarget !== undefined ? options.windowTarget : (typeof window !== "undefined" ? window : null);
  const doc = options.documentTarget !== undefined ? options.documentTarget : (typeof document !== "undefined" ? document : null);

  const resolveLocalStorageArea = (): Storage | null => {
    if (options.localStorageArea !== undefined) return options.localStorageArea;
    try {
      return typeof window !== "undefined" ? window.localStorage : null;
    } catch {
      return null;
    }
  };

  const onPointerUp = (): void => { flushAll(); };
  const onPageHide = (): void => { flushAll(); };
  const onVisibilityChange = (): void => {
    if (doc?.visibilityState === "hidden") flushAll();
  };
  const onStorage = (rawEvent: Event): void => {
    if (!usesBrowserLocalStorage || disposed) return;
    const event = rawEvent as StorageEvent;
    const expectedArea = resolveLocalStorageArea();
    if (expectedArea !== null && event.storageArea !== expectedArea) return;
    if (event.key === null) {
      const affected: string[] = [];
      for (const key of [...memoryCache.keys()]) {
        if (pendingWrites.has(key)) continue;
        memoryCache.delete(key);
        affected.push(key);
      }
      for (const key of new Set([...affected, ...keyListeners.keys()])) {
        if (!pendingWrites.has(key)) notifyKey(keyListeners, key);
      }
      return;
    }
    if (pendingWrites.has(event.key)) return;
    memoryCache.set(event.key, event.newValue ?? null);
    notifyKey(keyListeners, event.key);
  };

  const canListenWin = typeof win?.addEventListener === "function" && typeof win?.removeEventListener === "function";
  const canListenDoc = typeof doc?.addEventListener === "function" && typeof doc?.removeEventListener === "function";

  if (canListenWin) {
    win.addEventListener("pointerup", onPointerUp, true);
    win.addEventListener("pagehide", onPageHide);
    if (usesBrowserLocalStorage) win.addEventListener("storage", onStorage);
  }
  if (canListenDoc) {
    doc.addEventListener("visibilitychange", onVisibilityChange);
  }

  const device: SubscribableKeyValueStore = {
    get: (key) => readRaw(key),
    set: (key, value) => writeRaw(key, value),
    subscribe: (key, listener) => subscribeKey(keyListeners, key, listener),
  };

  const forServer = (connectionId: string, isHome: boolean): SubscribableKeyValueStore => ({
    get(key: string): string | null {
      const scoped = serverStorageKey(connectionId, key);
      const current = readRaw(scoped);
      if (current !== null || !isHome) return current;
      if (migratedHomeKeys.has(scoped)) return null;
      migratedHomeKeys.add(scoped);
      // 집 서버 연결에서 접두 없는 옛 값을 한 번 가져와 접두 키에 쓴다(옛 키는 지우지 않는다).
      return copyLegacyServerKeyIfAbsent(readRaw, writeRaw, connectionId, key);
    },
    set(key: string, value: string | null): void {
      const scoped = serverStorageKey(connectionId, key);
      migratedHomeKeys.add(scoped);
      writeRaw(scoped, value);
    },
    subscribe(key: string, listener: () => void): () => void {
      return subscribeKey(keyListeners, serverStorageKey(connectionId, key), listener);
    },
  });

  const forServerSession = (connectionId: string): SubscribableKeyValueStore => ({
    get(key: string): string | null {
      const scoped = serverStorageKey(connectionId, key);
      if (sessionCache.has(scoped)) return sessionCache.get(scoped) ?? null;
      const value = safeBackendGet(sessionBackend, scoped);
      sessionCache.set(scoped, value);
      return value;
    },
    set(key: string, value: string | null): void {
      const scoped = serverStorageKey(connectionId, key);
      sessionCache.set(scoped, value);
      safeBackendSet(sessionBackend, scoped, value);
      notifyKey(sessionKeyListeners, scoped);
    },
    subscribe(key: string, listener: () => void): () => void {
      return subscribeKey(sessionKeyListeners, serverStorageKey(connectionId, key), listener);
    },
  });

  const dropServer = (connectionId: string): void => {
    const prefix = `c:${connectionId}:`;
    for (const [key, timer] of [...keyTimers.entries()]) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        keyTimers.delete(key);
      }
    }
    for (const key of [...pendingWrites.keys()]) {
      if (key.startsWith(prefix)) pendingWrites.delete(key);
    }
    for (const key of [...memoryCache.keys()]) {
      if (key.startsWith(prefix)) memoryCache.delete(key);
    }
    for (const key of [...sessionCache.keys()]) {
      if (key.startsWith(prefix)) sessionCache.delete(key);
    }
    for (const key of [...migratedHomeKeys]) {
      if (key.startsWith(prefix)) migratedHomeKeys.delete(key);
    }
    for (const key of [...keyListeners.keys()]) {
      if (key.startsWith(prefix)) keyListeners.delete(key);
    }
    for (const key of [...sessionKeyListeners.keys()]) {
      if (key.startsWith(prefix)) sessionKeyListeners.delete(key);
    }
  };

  const boundedMap = (scope: KeyValueStore, mapKey: string, maxEntries: number): BoundedKeyMap => {
    const cap = Math.max(1, Math.floor(maxEntries));
    const readOrder = (): Array<readonly [string, string]> => {
      const raw = scope.get(mapKey);
      if (!raw) return [];
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const list: Array<readonly [string, string]> = [];
        for (const item of parsed) {
          if (Array.isArray(item) && typeof item[0] === "string" && typeof item[1] === "string") {
            list.push([item[0], item[1]]);
          }
        }
        return list;
      } catch {
        return [];
      }
    };
    const writeOrder = (items: ReadonlyArray<readonly [string, string]>): void => {
      if (items.length === 0) {
        scope.set(mapKey, null);
        return;
      }
      const trimmed = items.length > cap ? items.slice(items.length - cap) : items;
      scope.set(mapKey, JSON.stringify(trimmed));
    };
    return {
      get(entryKey: string): string | null {
        const found = readOrder().find(([k]) => k === entryKey);
        return found ? found[1] : null;
      },
      set(entryKey: string, value: string | null): void {
        const rest = readOrder().filter(([k]) => k !== entryKey);
        if (value === null) writeOrder(rest);
        else writeOrder([...rest, [entryKey, value]]);
      },
      delete(entryKey: string): void {
        writeOrder(readOrder().filter(([k]) => k !== entryKey));
      },
      entries(): ReadonlyArray<readonly [string, string]> {
        return readOrder();
      },
    };
  };

  return {
    device,
    forServer,
    forServerSession,
    boundedMap,
    dropServer,
    flush: flushAll,
    dispose(): void {
      if (disposed) return;
      flushAll();
      disposed = true;
      if (canListenWin) {
        win.removeEventListener("pointerup", onPointerUp, true);
        win.removeEventListener("pagehide", onPageHide);
        if (usesBrowserLocalStorage) win.removeEventListener("storage", onStorage);
      }
      if (canListenDoc) {
        doc.removeEventListener("visibilitychange", onVisibilityChange);
      }
      keyListeners.clear();
      sessionKeyListeners.clear();
    },
  };
}
