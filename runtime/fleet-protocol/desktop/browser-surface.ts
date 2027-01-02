/**
 * 화면 번들(렌더러)이 쓰는 데스크톱 브라우저 표면의 타입과 상수. Node 내장 모듈을 쓰지 않는다.
 * `desktop/index.ts`가 `export *`로 다시 내보낸다. 이 파일은 `index.ts`를 가져오지 않는다.
 */

export type DesktopBrowserAccessPath = "loopback" | "wsl";
export type DesktopBrowserPlatform = "darwin" | "win32" | "linux";
export type BrowserExecutionStatus = "connected" | "manager_disconnected" | "unmanaged";
export type BrowserSurfaceModeKind = "native" | "remote" | "viewer";

/**
 * 콘솔의 플릿 브라우저가 실제로 어디서 실행되는지와 가용 상태. 원시 경로·토큰·소유자 UUID 없이 화면에 알린다.
 * - `connected`: 관리 Desktop의 브라우저 엔진이 연결되어 실행 가능함
 * - `manager_disconnected`: 관리 Desktop 소유 콘솔이지만 현재 관리 Desktop 엔진 연결이 끊김
 * - `unmanaged`: 관리 Desktop 없이 실행된 콘솔(예: CLI 단독) — 원격 Desktop으로 대체하지 않음
 */
export interface BrowserExecutionHost {
  readonly managed: boolean;
  readonly connected: boolean;
  readonly status: BrowserExecutionStatus;
  readonly hostLabel: string | null;
  readonly platform: DesktopBrowserPlatform | null;
  readonly accessPath: DesktopBrowserAccessPath | null;
  /** This Console runs on an SSH or WSL machine that may not use the home computer's browser. The person turns it on in Manage machines. */
  readonly machineOff?: true;
}

/**
 * 셸이 브라우저 표면(칸·독립 창)과 그 크롬을 자기가 그리고, 어느 스페이스를 보여 줄지도 자기가 정한다는 능력. 이 능력이 없는 셸에서는
 * 플릿 브라우저가 열리지 않는다 — Console 이 크롬을 그리던 길은 남아 있지 않다. 이 능력을 모르는 Console 은 표면을 만들지 않으므로
 * 셸의 브라우저도 열리지 않는다. 크롬 투영의 모양이 바뀌면 이름을 바꾼다: 셸과 Console 은 따로 갱신되므로, 짝이 맞지 않는 동안에는
 * 서로 다른 모양을 주고받는 대신 브라우저가 닫혀 있어야 한다(옛 이름 `browser-surface` 는 탭 그룹 시절의 투영이다).
 */
export const DESKTOP_BROWSER_SURFACE_CAPABILITY = "browser-surface-spaces";
export interface DesktopBrowserSurface {
  readonly id: string;
  readonly browserId: string;
  /** 칸은 메인 창 오른쪽, 창은 따로 뜬 독립 창이다. */
  readonly mode: "pane" | "window";
  /** 사람이 기존 분리 창을 다시 부를 때만 증가한다. */
  readonly focusRequest?: number;
}
export interface DesktopBrowserSurfaceRelay {
  readonly id: string;
  readonly status: "opened" | "closed";
}

/**
 * 보기 전용 셸 — 이 Console 을 관리하지 않는 Desktop(원격으로 건너온 창, 비관리 창)이 플릿 브라우저 셸을 자기가 그리되 보기만 한다는 능력.
 * 화면은 그 Desktop 의 것이고 Console 은 아래 투영과 최신 프레임만 중계한다. 이 능력이 없는 셸·웹·모바일에는 보기 화면이 없다.
 */
export const DESKTOP_BROWSER_VIEWER_CAPABILITY = "browser-viewer-shell";

/** 웹에서 실행 중인 관리 Desktop의 플릿 브라우저를 여는 루프백 전용 핸드오프 경로. */
export const DESKTOP_BROWSER_OPEN_PATH = "/api/v1/browser/open-desktop";
/** 관리 Desktop 브라우저 SSE 스트림으로 웹→앱 브라우저 열기 요청을 전달하는 이벤트 이름. */
export const DESKTOP_BROWSER_OPEN_EVENT = "desktop:browser:open-handoff";

export const FLEET_BROWSER_DEEP_LINK_SCHEME = "fleet:";
export const FLEET_BROWSER_DEEP_LINK_HOST = "browser";
export const FLEET_BROWSER_DEEP_LINK_BASE = "fleet://browser";

const FLEET_BROWSER_OPEN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_FLEET_BROWSER_DEEP_LINK_LENGTH = 512;

/**
 * 웹→앱 플릿 브라우저 열기 핸드오프 대상.
 * 서버 origin·호스트·포트·토큰·인증서 지문은 절대 싣지 않고 대화 식별자(UUID)만 담는다.
 */
export interface FleetBrowserOpenTarget {
  readonly commodoreId?: string;
  readonly objectiveId?: string;
}

function isFleetBrowserUuid(value: unknown): value is string {
  return typeof value === "string" && FLEET_BROWSER_OPEN_UUID.test(value);
}

export function isFleetBrowserOpenTarget(value: unknown): value is FleetBrowserOpenTarget {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "commodoreId" && key !== "objectiveId") return false;
  }
  if (record.commodoreId !== undefined && !isFleetBrowserUuid(record.commodoreId)) return false;
  if (record.objectiveId !== undefined && !isFleetBrowserUuid(record.objectiveId)) return false;
  return true;
}

export function buildFleetBrowserDeepLink(target?: {
  readonly commodoreId?: string | null;
  readonly objectiveId?: string | null;
} | null): string {
  const params = new URLSearchParams();
  if (target?.commodoreId && isFleetBrowserUuid(target.commodoreId)) {
    params.set("commodoreId", target.commodoreId);
  }
  if (target?.objectiveId && isFleetBrowserUuid(target.objectiveId)) {
    params.set("objectiveId", target.objectiveId);
  }
  const query = params.toString();
  return query ? `${FLEET_BROWSER_DEEP_LINK_BASE}?${query}` : FLEET_BROWSER_DEEP_LINK_BASE;
}

export function parseFleetBrowserDeepLink(raw: string): FleetBrowserOpenTarget | null {
  if (typeof raw !== "string") return null;
  if (/[\u0000-\u001f\u007f]/u.test(raw)) return null;
  const candidate = raw.trim();
  if (candidate.length === 0 || candidate.length > MAX_FLEET_BROWSER_DEEP_LINK_LENGTH) return null;
  if (/\s/u.test(candidate)) return null;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== FLEET_BROWSER_DEEP_LINK_SCHEME) return null;
  if (url.hostname.toLowerCase() !== FLEET_BROWSER_DEEP_LINK_HOST) return null;
  if (url.port !== "" || url.username !== "" || url.password !== "" || url.hash !== "" || url.pathname !== "") {
    return null;
  }
  let commodoreId: string | undefined;
  let objectiveId: string | undefined;
  for (const [key, value] of url.searchParams.entries()) {
    if (key === "commodoreId") {
      if (commodoreId !== undefined || !isFleetBrowserUuid(value)) return null;
      commodoreId = value;
    } else if (key === "objectiveId") {
      if (objectiveId !== undefined || !isFleetBrowserUuid(value)) return null;
      objectiveId = value;
    } else {
      return null;
    }
  }
  return {
    ...(commodoreId !== undefined ? { commodoreId } : {}),
    ...(objectiveId !== undefined ? { objectiveId } : {}),
  };
}
