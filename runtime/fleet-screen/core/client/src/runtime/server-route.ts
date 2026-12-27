import { notifyConsoleLocationChanged } from "../integration/console-location.js";
import type { ServerStore } from "./server-store.js";

/**
 * 서버별 라우터 위치 버킷(`core:route`).
 *
 * `<App />`이 서버 전환 중에도 언마운트되지 않으므로(M1-다), 이전 서버의 목표 id(`?op=`),
 * 설정 섹션(`/settings?section=`), 플러그인 쿼리가 URL에 남은 채
 * 다음 서버로 넘어가지 않도록 서버별 마지막 라우터 위치를 보존·복원한다.
 *
 * - 최초 진입 서버: 문서가 열린 초기 URL을 자기 위치로 인수한다(단일 서버 딥링크·새로고침 보존).
 * - 처음 방문하는 다른 서버: 홈(`/objectives`, 쿼리·해시 없음)으로 이동한다.
 * - 이전에 방문했던 서버로 복귀: 그 서버의 마지막 `{ pathname, search, hash }`로 복원한다.
 */

export const SERVER_ROUTE_RETAIN_KEY = "core:route";

export interface ServerRouteSnapshot {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export const DEFAULT_SERVER_ROUTE: ServerRouteSnapshot = {
  pathname: "/objectives",
  search: "",
  hash: "",
};

interface ServerRouteBucket {
  route: ServerRouteSnapshot;
  visited: boolean;
}

type RouteNavigator = (
  to: { readonly pathname: string; readonly search: string; readonly hash: string },
  options?: { readonly replace?: boolean },
) => void;

let routeNavigator: RouteNavigator | null = null;
let initialUrlClaimed = false;
const routeSwitchListeners = new Set<() => void>();

export function subscribeServerRouteSwitch(listener: () => void): () => void {
  routeSwitchListeners.add(listener);
  return () => {
    routeSwitchListeners.delete(listener);
  };
}

function normalizeRouteBase(routeBase: string): string {
  if (!routeBase || routeBase === "/") return "";
  const withLeading = routeBase.startsWith("/") ? routeBase : `/${routeBase}`;
  return withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}

export function stripRouteBase(fullPathname: string, routeBase: string): string {
  const base = normalizeRouteBase(routeBase);
  let relative = fullPathname || "/";
  if (base) {
    if (relative === base) {
      relative = "/";
    } else if (relative.startsWith(`${base}/`)) {
      relative = relative.slice(base.length);
    }
  }
  return relative.startsWith("/") ? relative : `/${relative}`;
}

export function joinRouteBase(route: ServerRouteSnapshot, routeBase: string): string {
  const base = normalizeRouteBase(routeBase);
  const relPath = route.pathname.startsWith("/") ? route.pathname : `/${route.pathname}`;
  const fullPath = base ? `${base}${relPath}` : relPath;
  return `${fullPath}${route.search}${route.hash}`;
}

/** 고정 문서에 그리는 창은 주소를 소유하지 않는다. 서버별 대화 상태는 해당 서버의 버킷에 남긴다. */
export function readBrowserRoute(routeBase: string | null): ServerRouteSnapshot {
  if (routeBase === null || typeof window === "undefined") return DEFAULT_SERVER_ROUTE;
  return {
    pathname: stripRouteBase(window.location.pathname, routeBase),
    search: window.location.search,
    hash: window.location.hash,
  };
}

function getBucket(store: ServerStore): ServerRouteBucket {
  return store.retain<ServerRouteBucket>(
    SERVER_ROUTE_RETAIN_KEY,
    () => ({ route: DEFAULT_SERVER_ROUTE, visited: false }),
    (bucket) => {
      bucket.route = DEFAULT_SERVER_ROUTE;
      bucket.visited = false;
    },
  );
}

function applyRouteToBrowser(target: ServerRouteSnapshot, routeBase: string | null): void {
  if (typeof window === "undefined") return;
  if (routeNavigator !== null) {
    routeNavigator(
      { pathname: target.pathname, search: target.search, hash: target.hash },
      { replace: true },
    );
  }
  if (routeBase === null) return;
  const desiredUrl = joinRouteBase(target, routeBase);
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (currentUrl !== desiredUrl) {
    window.history.replaceState(window.history.state, "", desiredUrl);
  }
  notifyConsoleLocationChanged();
}

/** `<BrowserRouter>` 안쪽 브리지 컴포넌트가 마운트 시 라우터의 `navigate`를 묶는다. */
export function bindServerRouteNavigator(next: RouteNavigator): () => void {
  routeNavigator = next;
  return () => {
    if (routeNavigator === next) routeNavigator = null;
  };
}

/** 마운트 직후 첫 활성 서버에 현재 브라우저 URL을 귀속한다. */
export function claimInitialServerRoute(store: ServerStore, routeBase: string | null): ServerRouteSnapshot {
  const bucket = getBucket(store);
  if (!initialUrlClaimed) {
    initialUrlClaimed = true;
    bucket.route = readBrowserRoute(routeBase);
    bucket.visited = true;
  }
  return bucket.route;
}

/**
 * 활성 서버 전환(`previous → next`) 직전에 동기적으로 호출한다.
 * `previous`의 현재 URL을 저장하고 `next`의 저장된 위치(미방문 시 `/objectives` 홈)를
 * 브라우저 주소와 라우터에 즉시 적용한다.
 */
export function switchServerRoute(
  previous: ServerStore | null,
  next: ServerStore | null,
  routeBase: string | null,
): ServerRouteSnapshot {
  if (previous !== null) {
    const prevBucket = getBucket(previous);
    prevBucket.route = readBrowserRoute(routeBase);
    prevBucket.visited = true;
  }

  if (next === null) {
    applyRouteToBrowser(DEFAULT_SERVER_ROUTE, routeBase);
    return DEFAULT_SERVER_ROUTE;
  }

  const nextBucket = getBucket(next);
  if (!nextBucket.visited) {
    if (!initialUrlClaimed && previous === null) {
      initialUrlClaimed = true;
      nextBucket.route = readBrowserRoute(routeBase);
      nextBucket.visited = true;
      return nextBucket.route;
    }
    nextBucket.route = DEFAULT_SERVER_ROUTE;
    nextBucket.visited = true;
  }

  applyRouteToBrowser(nextBucket.route, routeBase);
  for (const listener of [...routeSwitchListeners]) listener();
  return nextBucket.route;
}

export function resetServerRouteSession(): void {
  routeNavigator = null;
  initialUrlClaimed = false;
  routeSwitchListeners.clear();
}
