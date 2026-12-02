import type { DeviceStorage } from "../../../../slots/index.js";

/** Fleet Browser 칸 폭 기기 키 (데스크톱 레인 약속, CSS px 정수 문자열). */
export const BROWSER_COLUMN_WIDTH_KEY = "fleet-console.browser.columnWidth";
/** Fleet Browser 칸 기본 폭 (CSS px, 옛 셸 메모리 기본값과 동일). */
export const DEFAULT_BROWSER_COLUMN_WIDTH_PX = 560;
/** 마지막으로 보고 있던 서버 연결 id 기기 키. */
export const ACTIVE_CONNECTION_STORAGE_KEY = "fleet-console.active-connection";
/** 화면 표시 언어 기기 키. */
export const LOCALE_STORAGE_KEY = "fleet-console.locale";

/** 같은 키의 백엔드 쓰기 최소 간격(ms). 포인터 해제·문서 숨김 시에는 즉시 내보낸다. */
export const STORAGE_COALESCE_MS = 250;

export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export interface ScreenStorage {
  /** 기기 키 — 옛 이름 그대로 읽고 쓴다. */
  readonly device: KeyValueStore;
  /**
   * 서버 데이터 키 — `c:<connectionId>:<옛 키>`.
   * 집 서버(`isHome === true`)에서 접두 붙은 키가 없고 접두 없는 옛 키가 있으면 한 번 복사해 온다(옛 키는 지우지 않는다).
   */
  forServer(connectionId: string, isHome: boolean): KeyValueStore;
  /** 탭 수명 세션 저장소 — 서버 데이터 키는 `c:<connectionId>:<옛 키>`. */
  forServerSession(connectionId: string): KeyValueStore;
  /** 개수가 늘어나는 키(표면별·패널별 등)를 단일 JSON 맵으로 상한(maxEntries) 안에 유지한다. */
  boundedMap(scope: KeyValueStore, mapKey: string, maxEntries: number): BoundedKeyMap;
  /** 묶어 둔 쓰기를 백엔드에 즉시 내보낸다. */
  flush(): void;
  /** 보류 중인 쓰기를 내보내고 전역 플러시 리스너를 걷는다. */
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
}

export function serverStorageKey(connectionId: string, key: string): string {
  return `c:${connectionId}:${key}`;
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
    // 저장소 상한 초과(QuotaExceededError·모바일 상한) 또는 사생활 모드는 삼키고 메모리 값을 유지한다.
  }
}

export function createScreenStorage(options: CreateScreenStorageOptions): ScreenStorage {
  const backend = options.backend ?? browserStorageAdapter("local");
  const sessionBackend = options.sessionBackend ?? browserStorageAdapter("session");
  const coalesceMs = options.coalesceMs ?? STORAGE_COALESCE_MS;

  const memoryCache = new Map<string, string | null>();
  const pendingWrites = new Map<string, string | null>();
  const keyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const sessionCache = new Map<string, string | null>();
  const migratedHomeKeys = new Set<string>();
  let disposed = false;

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
      return;
    }
    pendingWrites.set(key, value);
    if (coalesceMs <= 0) {
      flushKey(key);
      return;
    }
    // 고정 창 묶기: 같은 키에 타이머가 이미 걸려 있으면 유지하고 마지막 값만 갱신한다.
    if (!keyTimers.has(key)) {
      keyTimers.set(key, setTimeout(() => flushKey(key), coalesceMs));
    }
  };

  const win = options.windowTarget !== undefined ? options.windowTarget : (typeof window !== "undefined" ? window : null);
  const doc = options.documentTarget !== undefined ? options.documentTarget : (typeof document !== "undefined" ? document : null);

  const onPointerUp = (): void => { flushAll(); };
  const onPageHide = (): void => { flushAll(); };
  const onVisibilityChange = (): void => {
    if (doc?.visibilityState === "hidden") flushAll();
  };

  win?.addEventListener("pointerup", onPointerUp, true);
  win?.addEventListener("pagehide", onPageHide);
  doc?.addEventListener("visibilitychange", onVisibilityChange);

  const device: KeyValueStore = {
    get: (key) => readRaw(key),
    set: (key, value) => writeRaw(key, value),
  };

  const forServer = (connectionId: string, isHome: boolean): KeyValueStore => ({
    get(key: string): string | null {
      const scoped = serverStorageKey(connectionId, key);
      const current = readRaw(scoped);
      if (current !== null || !isHome) return current;
      if (migratedHomeKeys.has(scoped)) return null;
      migratedHomeKeys.add(scoped);
      const legacy = readRaw(key);
      if (legacy === null) return null;
      // 집 서버 연결에서 접두 없는 옛 값을 한 번 가져와 접두 키에 쓴다(옛 키는 지우지 않는다).
      writeRaw(scoped, legacy);
      return legacy;
    },
    set(key: string, value: string | null): void {
      const scoped = serverStorageKey(connectionId, key);
      migratedHomeKeys.add(scoped);
      writeRaw(scoped, value);
    },
  });

  const forServerSession = (connectionId: string): KeyValueStore => ({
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
    },
  });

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
    flush: flushAll,
    dispose(): void {
      if (disposed) return;
      flushAll();
      disposed = true;
      win?.removeEventListener("pointerup", onPointerUp, true);
      win?.removeEventListener("pagehide", onPageHide);
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
    },
  };
}
