import { notifyConsoleLocationChanged } from "../integration/console-location.js";
import type { ServerStore } from "./server-store.js";

/**
 * 함대마다의 주소(`core:route`). 대표의 버킷에 둔다.
 *
 * 다른 함대로 가면 화면을 통째로 새로 그린다. 앞 함대의 목표 id나 설정 섹션이 주소에 남아
 * 넘어가지 않게, 떠나는 함대의 주소를 적어 두고 들어가는 함대의 주소를 되돌린다.
 * 함대 안에서 다른 머신의 대화를 열 때는 부르지 않는다.
 *
 * - 처음 연 함대: 문서가 열린 주소를 그대로 쓴다.
 * - 처음 가는 함대: 홈(`/objectives`)으로 간다.
 * - 다녀온 함대: 마지막 주소로 돌아간다.
 */

export const FLEET_ROUTE_RETAIN_KEY = "core:route";

export interface FleetRouteSnapshot {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export const DEFAULT_FLEET_ROUTE: FleetRouteSnapshot = {
  pathname: "/objectives",
  search: "",
  hash: "",
};

interface FleetRouteBucket {
  route: FleetRouteSnapshot;
  visited: boolean;
}

type RouteNavigator = (
  to: { readonly pathname: string; readonly search: string; readonly hash: string },
  options?: { readonly replace?: boolean },
) => void;

let routeNavigator: RouteNavigator | null = null;
let initialUrlClaimed = false;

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

export function joinRouteBase(route: FleetRouteSnapshot, routeBase: string): string {
  const base = normalizeRouteBase(routeBase);
  const relPath = route.pathname.startsWith("/") ? route.pathname : `/${route.pathname}`;
  const fullPath = base ? `${base}${relPath}` : relPath;
  return `${fullPath}${route.search}${route.hash}`;
}

/** 고정 문서에 그리는 창은 주소를 소유하지 않는다. */
export function readBrowserRoute(routeBase: string | null): FleetRouteSnapshot {
  if (routeBase === null || typeof window === "undefined") return DEFAULT_FLEET_ROUTE;
  return {
    pathname: stripRouteBase(window.location.pathname, routeBase),
    search: window.location.search,
    hash: window.location.hash,
  };
}

function getBucket(store: ServerStore): FleetRouteBucket {
  return store.retain<FleetRouteBucket>(
    FLEET_ROUTE_RETAIN_KEY,
    () => ({ route: DEFAULT_FLEET_ROUTE, visited: false }),
    (bucket) => {
      bucket.route = DEFAULT_FLEET_ROUTE;
      bucket.visited = false;
    },
  );
}

function applyRouteToBrowser(target: FleetRouteSnapshot, routeBase: string | null): void {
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
export function bindFleetRouteNavigator(next: RouteNavigator): () => void {
  routeNavigator = next;
  return () => {
    if (routeNavigator === next) routeNavigator = null;
  };
}

/** 화면을 연 주소를 처음 연 함대의 것으로 적는다. */
export function claimInitialFleetRoute(store: ServerStore, routeBase: string | null): FleetRouteSnapshot {
  const bucket = getBucket(store);
  if (!initialUrlClaimed) {
    initialUrlClaimed = true;
    bucket.route = readBrowserRoute(routeBase);
    bucket.visited = true;
  }
  return bucket.route;
}

/**
 * 다른 함대로 가기 직전에 부른다. 떠나는 대표의 주소를 적고, 들어가는 대표의 주소를
 * 브라우저와 라우터에 바로 적용한다.
 */
export function switchFleetRoute(
  previous: ServerStore | null,
  next: ServerStore | null,
  routeBase: string | null,
): FleetRouteSnapshot {
  if (previous !== null) {
    const prevBucket = getBucket(previous);
    prevBucket.route = readBrowserRoute(routeBase);
    prevBucket.visited = true;
  }

  if (next === null) {
    applyRouteToBrowser(DEFAULT_FLEET_ROUTE, routeBase);
    return DEFAULT_FLEET_ROUTE;
  }

  const nextBucket = getBucket(next);
  if (!nextBucket.visited) {
    if (!initialUrlClaimed && previous === null) {
      initialUrlClaimed = true;
      nextBucket.route = readBrowserRoute(routeBase);
      nextBucket.visited = true;
      return nextBucket.route;
    }
    nextBucket.route = DEFAULT_FLEET_ROUTE;
    nextBucket.visited = true;
  }

  applyRouteToBrowser(nextBucket.route, routeBase);
  return nextBucket.route;
}

export function resetFleetRouteSession(): void {
  routeNavigator = null;
  initialUrlClaimed = false;
}
