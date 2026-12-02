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

/** 창이 자기를 든 셸에게 시키는 창 조작의 스냅샷 경로(옛 Console 판별용). 이벤트 경로는 index.ts에 있다. */
export const DESKTOP_WINDOW_COMMAND_PATH = "/api/v1/desktop/window/command";
