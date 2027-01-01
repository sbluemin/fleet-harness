import type { DesktopBrowserSurfaceRelay } from "@fleet-console/protocol/desktop";
import type { ChromeViewportPanInput } from "../bridge/chrome.js";

import type {
  BrowserStreamJpegFallbackOptions,
  BrowserSurfaceHost,
  BrowserViewStreamInfo,
  DesktopBrowserViews,
} from "./browser-views.js";
import type { ManagedBrowserConnection } from "./browser-connection.js";

/**
 * 창이 보고 있는 콘솔과 상관없이, 이 Desktop 이 관리하는 콘솔마다 브라우저 엔진을 유지한다.
 * 각 엔진은 자기 출처의 창만 사용한다. 창이 없어도 세션은 증명된 연결이 끝날 때까지 살아 있다.
 */
export interface ManagedBrowserHostDeps {
  readonly displayFor: (origin: string) => BrowserSurfaceHost | null;
  readonly createSession: (connection: ManagedBrowserConnection, surface: BrowserSurfaceHost) => DesktopBrowserViews;
  readonly log?: (message: string) => void;
}

export interface ManagedBrowserHost {
  sync(connections: readonly ManagedBrowserConnection[], alive?: () => boolean): Promise<void>;
  /** 함대에서 뺀 콘솔의 뷰를 다음 맞춤을 기다리지 않고 닫는다. */
  drop(key: string): Promise<void>;
  places(): void;
  relaySurface(origin: string, surface: DesktopBrowserSurfaceRelay): void;
  /** 관리 출처(`origin`)의 라이브 뷰 조회(통합 원격 스트림 송신기 전용). */
  getViewForStream(origin: string, viewId: string): BrowserViewStreamInfo | null;
  /** 관리 출처(`origin`)의 뷰에 통합 송신기 JPEG 폴백을 켜거나 끈다. */
  setStreamJpegFallback(origin: string, viewId: string, options: BrowserStreamJpegFallbackOptions | null): void;
  /** 1:1 확대 팬 중 투명 오버레이가 받은 포인터·휠 입력을 관리 출처의 표시 뷰로 전달한다. */
  dispatchPanInput(origin: string, input: Omit<ChromeViewportPanInput, "surface">): void;
  /** 관리 출처의 표시 중인 네이티브 페이지 배율을 조정한다. */
  zoomVisiblePage(origin: string, direction: "in" | "out" | "reset"): boolean;
  /** 관리 출처의 표시 중인 네이티브 페이지를 새로고침한다. */
  reloadVisiblePage(origin: string, ignoreCache?: boolean): boolean;
  /** 관리 출처의 표시 중인 네이티브 페이지에서 페이지 내 찾기를 실행한다. */
  findInVisiblePage(
    origin: string,
    text: string,
    options?: { readonly forward?: boolean; readonly findNext?: boolean },
  ): Promise<{ readonly activeMatchOrdinal: number; readonly matches: number } | null>;
  /** 관리 출처의 표시 중인 네이티브 페이지 찾기 강조 표시를 지운다. */
  stopFindInVisiblePage(origin: string): void;
  /** 관리 출처의 표시 중인 네이티브 페이지에 에이전트가 방금 키를 주입 중인지 확인한다. */
  isVisiblePageAgentKeyActive(origin: string): boolean;
  stopAll(): void;
}

interface Slot {
  connection: ManagedBrowserConnection;
  readonly views: DesktopBrowserViews;
}

function sameConnection(left: ManagedBrowserConnection, right: ManagedBrowserConnection): boolean {
  return left.origin === right.origin && left.token === right.token && left.ownerId === right.ownerId && left.accessPath === right.accessPath;
}

// 기동 중에는 연결 명부가 아직 비어 있을 수 있고, 재연결 시 같은 출처의 창이 바뀔 수도 있다.
function bindDisplay(origin: string, resolve: ManagedBrowserHostDeps["displayFor"]): BrowserSurfaceHost {
  return {
    apply: (surface, chrome) => resolve(origin)?.apply(surface, chrome, origin),
    target: () => resolve(origin)?.target() ?? null,
    lastPage: () => resolve(origin)?.lastPage() ?? null,
    inputLocked: () => resolve(origin)?.inputLocked() ?? false,
    focusPageDialog: () => resolve(origin)?.focusPageDialog?.(),
    navigationFailed: (info) => resolve(origin)?.navigationFailed?.(info),
    navigationSucceeded: () => resolve(origin)?.navigationSucceeded?.(),
    refresh: () => resolve(origin)?.refresh(),
    dispose: () => resolve(origin)?.dispose(),
  };
}

export function createManagedBrowserHost(deps: ManagedBrowserHostDeps): ManagedBrowserHost {
  const log = deps.log ?? (() => {});
  const slots = new Map<string, Slot>();
  let chain: Promise<void> = Promise.resolve();
  let epoch = 0;
  const forOrigin = (origin: string) => [...slots.values()].find((slot) => slot.connection.origin === origin)?.views;

  const syncNow = async (ticket: number, connections: readonly ManagedBrowserConnection[], alive: () => boolean): Promise<void> => {
    if (ticket !== epoch || !alive()) return;
    const wanted = new Map(connections.map((connection) => [connection.key, connection]));
    for (const [key, slot] of [...slots]) {
      const next = wanted.get(key);
      if (next && sameConnection(slot.connection, next)) continue;
      slot.views.stop();
      slots.delete(key);
    }
    await Promise.all([...wanted.values()].map(async (connection) => {
      if (ticket !== epoch || !alive() || slots.has(connection.key)) return;
      const views = deps.createSession(connection, bindDisplay(connection.origin, deps.displayFor));
      const slot = { connection, views };
      try {
        await views.start(connection.origin);
      } catch (error) {
        slot.views.stop();
        log(`managed browser session failed key=${connection.key}: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      // 기동 중에 호스트가 멈추거나 더 새로운 맞춤이 시작됐으면 이 세션은 넣지 않는다.
      if (ticket !== epoch || !alive()) { slot.views.stop(); return; }
      slots.set(connection.key, slot);
    }));
  };

  return {
    sync(connections, alive = () => true) {
      const ticket = epoch;
      const run = chain.then(() => syncNow(ticket, connections, alive));
      chain = run.then(() => undefined, () => undefined);
      return run;
    },
    drop(key) {
      const run = chain.then(() => { slots.get(key)?.views.stop(); slots.delete(key); });
      chain = run.catch(() => undefined);
      return run;
    },
    places() { for (const slot of slots.values()) slot.views.places(); },
    relaySurface(origin, surface) { forOrigin(origin)?.relaySurface(surface); },
    getViewForStream(origin, viewId) {
      return forOrigin(origin)?.getViewForStream?.(viewId) ?? null;
    },
    setStreamJpegFallback(origin, viewId, options) {
      forOrigin(origin)?.setStreamJpegFallback?.(viewId, options);
    },
    dispatchPanInput(origin, input) {
      forOrigin(origin)?.dispatchPanInput?.(input);
    },
    zoomVisiblePage(origin, direction) {
      return forOrigin(origin)?.zoomVisiblePage?.(direction) ?? false;
    },
    reloadVisiblePage(origin, ignoreCache) {
      return forOrigin(origin)?.reloadVisiblePage?.(ignoreCache) ?? false;
    },
    async findInVisiblePage(origin, text, options) {
      return (await forOrigin(origin)?.findInVisiblePage?.(text, options)) ?? null;
    },
    stopFindInVisiblePage(origin) {
      forOrigin(origin)?.stopFindInVisiblePage?.();
    },
    isVisiblePageAgentKeyActive(origin) {
      return forOrigin(origin)?.isVisiblePageAgentKeyActive?.() ?? false;
    },
    stopAll() {
      epoch += 1;
      for (const slot of [...slots.values()]) slot.views.stop();
      slots.clear();
    },
  };
}
