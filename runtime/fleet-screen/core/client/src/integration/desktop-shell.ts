import { useEffect, useSyncExternalStore } from "react";
import { createListenerSet } from "./listener-set.js";

/** Desktop 셸이 가로채는 목록 항해. 셸은 Console 내부를 import하지 않아 같은 리터럴을 갖는다. */
export const PICKER_SURFACE_PARAM = "desktop-surface";
export const PICKER_SURFACE_OPEN = "host-picker";
export const PICKER_SURFACE_DISMISS = "host-picker-dismiss";
export const PICKER_AT_PARAM = "at";
export const PICKER_ANCHOR_PARAM = "anchor";
/** 판을 앵커 옆(서브메뉴)에 세우라는 표시. 없으면 칩 위·아래에 매단다. 셸은 해석하지 않고 그대로 넘긴다. */
export const PICKER_PLACE_PARAM = "place";
export const PICKER_PLACE_SIDE = "side";

/**
 * 원격 Console 화면이 이 기기의 서체 목록을 셸에게 청하는 신호. 셸이 같은 리터럴로 가로채 항해를 막고
 * 확인창을 띄운다 — Electron의 권한 check에는 "묻기" 상태가 없어 브라우저처럼 프롬프트로 넘어갈 수 없다.
 */
export const LOCAL_FONTS_SURFACE = "local-fonts";

/**
 * 집 origin을 모르는 화면이 셸에게 "집으로"를 청하는 신호. 자기 origin의 `/console/`로 걸고, 셸이 같은 리터럴로 가로채
 * 자기가 아는 집으로 창을 보낸다. 셸 게시보다 먼저 세션이 끝난 종료 안내가 이것을 쓴다.
 */
export const RETURN_HOME_SURFACE = "return-home";

export function desktopReturnHomeUrl(origin: string): string {
  const url = new URL("/console/", `${origin}/`);
  url.searchParams.set(PICKER_SURFACE_PARAM, RETURN_HOME_SURFACE);
  return url.toString();
}

export function desktopLocalFontsUrl(origin: string): string {
  const url = new URL("/console/", `${origin}/`);
  url.searchParams.set(PICKER_SURFACE_PARAM, LOCAL_FONTS_SURFACE);
  return url.toString();
}

/** 셸이 이 신호를 안다고 게시했을 때만 묻는다. 옛 셸은 이 항해를 막지 않고 화면을 다시 읽는다. */
export function desktopAsksForLocalFonts(capabilities: readonly string[]): boolean {
  return capabilities.includes(LOCAL_FONTS_SURFACE);
}

export function desktopPickerUrl(homeOrigin: string, surface: string = PICKER_SURFACE_OPEN, at?: string, anchor?: string, side = false): string {
  const url = new URL("/console/", `${homeOrigin}/`);
  url.searchParams.set(PICKER_SURFACE_PARAM, surface);
  if (at !== undefined) url.searchParams.set(PICKER_AT_PARAM, at);
  if (anchor !== undefined) url.searchParams.set(PICKER_ANCHOR_PARAM, anchor);
  if (side) url.searchParams.set(PICKER_PLACE_PARAM, PICKER_PLACE_SIDE);
  return url.toString();
}

/** 앵커 요소의 자리를 `desktopPickerUrl`의 `anchor` 쿼리 형식으로 인코딩한다. */
export function desktopPickerAnchor(trigger: HTMLElement | null): string | undefined {
  if (trigger === null) return undefined;
  const width = Math.round(window.innerWidth);
  const height = Math.round(window.innerHeight);
  if (width <= 0 || height <= 0) return undefined;
  const rect = trigger.getBoundingClientRect();
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value)));
  const left = clamp(rect.left, width);
  const top = clamp(rect.top, height);
  const right = Math.max(left, clamp(rect.right, width));
  const bottom = Math.max(top, clamp(rect.bottom, height));
  return [left, top, right, bottom, width, height].join(",");
}

/**
 * 창을 들고 있는 셸이 알려 준 "돌아갈 곳". 원격 콘솔이 서빙한 화면은 자기가 아닌 origin을
 * 스스로 알 수 없으므로, 이 값이 없으면 호스트 스위처에는 돌아가는 줄이 서지 않는다.
 *
 * 이 값은 게시한 창에만 되돌아온다. 다른 사람의 화면에 흘러가면 거기서는 그 사람의 기계를
 * 가리키기 때문이다 — 서버가 요청자를 보고 가리므로, 여기서는 읽어 오기만 한다.
 *
 * 답은 두 길로 온다. 화면이 뜨면서 한 번 묻고, 그 뒤 도착하는 게시는 Objective 스트림의
 * `desktop:shell` 이벤트로 밀려온다. 콘솔이 재기동하면 게시는 사라지고 셸이 다시 게시하는데,
 * 그 순간이 화면의 물음보다 늦으면 첫 답은 빈손이다 — 그 뒤늦은 답을 받는 길이 두 번째다.
 */
export interface DesktopShellHome {
  /** 셸이 게시한 집. 셸이 없거나 아직 게시하지 않았으면 null. */
  readonly origin: string | null;
  /** 아직 답을 받지 못했는가. */
  readonly pending: boolean;
  /** 창을 든 Desktop 앱의 버전. 셸이 없거나 옛 Desktop이면 null. */
  readonly desktopVersion: string | null;
  /** 셸이 해석한다고 게시한 Console 신호. 셸이 없거나 옛 Desktop이면 비어 있다. */
  readonly capabilities: readonly string[];
}

/**
 * "아직 모른다"와 "집이 없다"는 다르다. 둘을 하나의 null로 합치면, 답이 오기 전 잠깐 동안
 * 손님 콘솔이 자기가 집인 것처럼 보인다 — 그 사이 사용자가 칩을 누르면 남의 목록이 펼쳐진다.
 */
let snapshot: DesktopShellHome = { origin: null, pending: true, desktopVersion: null, capabilities: [] };
const listeners = createListenerSet();

function publish(next: DesktopShellHome): void {
  snapshot = next;
  listeners.emit();
}

const subscribe = listeners.subscribe;

function getSnapshot(): DesktopShellHome {
  return snapshot;
}

/** 렌더 밖(이벤트·효과)에서 셸이 게시한 능력을 읽는다. 아직 모르면 비어 있다. */
export function desktopShellCapabilities(): readonly string[] {
  return snapshot.capabilities;
}

/** 이미 게시된 집만 읽는다. 종료 안내는 세션 없는 서버에 새 요청을 보내지 않는다. */
export function useDesktopShellHome(): DesktopShellHome {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * `reloadToken`이 바뀌면 다시 읽는다. 셸의 게시는 창을 띄우는 마감과 경주하므로 첫 읽기가 버전을
 * 놓칠 수 있다 — 그 값이 필요한 화면(도움말 메뉴)은 열릴 때 한 번 더 묻는다.
 */
export function useDesktopHomeOrigin(reloadToken = 0): DesktopShellHome {
  const home = useDesktopShellHome();

  useEffect(() => {
    const controller = new AbortController();
    void fetchDesktopShell(controller.signal)
      .then((shell) => {
        // 스트림이 먼저 실어 온 집을 뒤늦은 빈 답이 지우지 않는다 — 빈 답은 "아직 게시 전"일 수 있다.
        if (shell.origin === null && snapshot.origin !== null) return;
        // 셸은 집만 적은 몸을 먼저 게시하므로, 그 순간을 읽은 답이 능력을 실은 스트림 이벤트보다 늦게 올 수 있다.
        // 빠진 능력은 "모른다"이지 "없다"가 아니다 — 스트림 경로처럼 이미 아는 값을 지우지 않는다.
        publish({ ...shell, capabilities: shell.capabilities ?? snapshot.capabilities, pending: false });
      })
      // 끊긴 요청은 답이 아니다 — 이 화면은 이미 사라졌거나 곧 다시 묻는다.
      .catch(() => { if (!controller.signal.aborted && snapshot.pending) publish({ origin: null, pending: false, desktopVersion: null, capabilities: [] }); });
    return () => controller.abort();
  }, [reloadToken]);

  return home;
}

/** 스트림으로 도착한 게시. 빈 게시는 "모른다"이지 "집이 없다"가 아니므로 이미 아는 집을 지우지 않는다. */
export function applyDesktopShellSnapshot(value: unknown): void {
  const origin = readHomeOrigin(value);
  if (origin === null) return;
  // 셸은 집만 적은 몸을 먼저, 버전과 능력을 실은 몸을 뒤에 보낸다 — 앞의 것이 뒤의 것을 지우지 않는다.
  publish({ origin, pending: false, desktopVersion: readDesktopVersion(value) ?? snapshot.desktopVersion, capabilities: readCapabilities(value) ?? snapshot.capabilities });
}

async function fetchDesktopShell(signal?: AbortSignal): Promise<Pick<DesktopShellHome, "origin" | "desktopVersion"> & { readonly capabilities: readonly string[] | null }> {
  const response = await fetch("/api/v1/desktop/shell", { signal });
  if (!response.ok) return { origin: null, desktopVersion: null, capabilities: null };
  const body: unknown = await response.json();
  return { origin: readHomeOrigin(body), desktopVersion: readDesktopVersion(body), capabilities: readCapabilities(body) };
}

function readCapabilities(value: unknown): readonly string[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = (value as Record<string, unknown>).capabilities;
  return Array.isArray(entry) ? entry.filter((capability): capability is string => typeof capability === "string") : null;
}

function readDesktopVersion(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = (value as Record<string, unknown>).version;
  return typeof entry === "string" && entry.length > 0 ? entry : null;
}

function readHomeOrigin(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = (value as Record<string, unknown>).homeOrigin;
  if (typeof entry !== "string") return null;
  try {
    return new URL(entry).origin === entry ? entry : null;
  } catch {
    return null;
  }
}

/**
 * 이 창을 Fleet Desktop이 들고 있는가.
 *
 * 원격 콘솔로 건너가는 일은 셸의 인증서 배관을 거쳐야 성립한다. 브라우저 단독으로 그 주소에
 * 항해하면 자체서명 인증서에 막히거나 세션이 없어 401이고, 그 순간 사용자는 멀쩡히 쓰던
 * 로컬 콘솔에서 튕겨 나간다 — 그래서 셸이 없으면 그 동작을 내주지 않는다.
 */
export function isDesktopShell(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.desktopShell === "true";
}

const DESKTOP_THEME_OVERLAY_PATH = "/api/v1/desktop/theme/overlay";
let transparentOverlayDesired = false;
let transparentOverlaySent = false;
let transparentOverlayInFlight = false;
let transparentOverlayReconcilePending = false;

function isWindowsDesktopShell(): boolean {
  return isDesktopShell() && document.documentElement.dataset.desktopPlatform === "win32";
}

function flushDesktopTitleBarOverlay(): void {
  if (transparentOverlayInFlight || transparentOverlayDesired === transparentOverlaySent) return;
  const target = transparentOverlayDesired;
  transparentOverlayInFlight = true;
  transparentOverlayReconcilePending = false;
  void fetch(DESKTOP_THEME_OVERLAY_PATH, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transparent: target }),
    signal: AbortSignal.timeout(3_000),
  })
    .then((response) => {
      if (response.ok) transparentOverlaySent = target;
    })
    .catch(() => undefined)
    .finally(() => {
      transparentOverlayInFlight = false;
      // 요청 중 목표가 바뀌었거나 재연결 보정이 들어온 경우에만 이어 보내고, 같은 목표의 연속 실패는 반복하지 않는다.
      if (transparentOverlayDesired !== transparentOverlaySent && (transparentOverlayDesired !== target || transparentOverlayReconcilePending)) {
        flushDesktopTitleBarOverlay();
      }
    });
}

function setDesktopTitleBarOverlayTransparent(transparent: boolean): void {
  if (!isWindowsDesktopShell()) return;
  transparentOverlayDesired = transparent;
  flushDesktopTitleBarOverlay();
}

/** Console 재기동·SSE 재연결 뒤에도 '더 월드'가 열려 있으면 투명 오버레이 상태를 서버에 다시 맞춘다. */
export function reconcileDesktopTitleBarOverlay(): void {
  if (!isWindowsDesktopShell() || !transparentOverlayDesired) return;
  transparentOverlaySent = false;
  transparentOverlayReconcilePending = true;
  flushDesktopTitleBarOverlay();
}

/**
 * Windows Desktop 창에서 '더 월드'처럼 전체 캔버스가 맨 오른쪽 위까지 차는 동안 캡션 버튼 바탕만
 * 투명으로 비운다. 닫히거나 오른쪽 패널·브라우저 칸이 캡션 아래를 덮거나 화면을 떠나면 원래 테마 색으로 돌린다.
 */
export function useDesktopTransparentTitleBarOverlay(active: boolean): void {
  useEffect(() => {
    if (!isWindowsDesktopShell()) return;
    setDesktopTitleBarOverlayTransparent(active);
    if (!active) return;
    const restoreOnUnload = (): void => {
      if (!transparentOverlayDesired && !transparentOverlaySent) return;
      transparentOverlayDesired = false;
      transparentOverlaySent = false;
      void fetch(DESKTOP_THEME_OVERLAY_PATH, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transparent: false }),
        keepalive: true,
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", restoreOnUnload);
    return () => {
      window.removeEventListener("pagehide", restoreOnUnload);
      setDesktopTitleBarOverlayTransparent(false);
    };
  }, [active]);
}
