import { useEffect, useSyncExternalStore } from "react";
import { getTransitionalSlots } from "../runtime/transitional/index.js";
import { createListenerSet } from "./listener-set.js";

/**
 * 옛 데스크톱 셸 호환 상수·헬퍼(미전환 기능 파일 타입 유지용 — 임무 #22에서 삭제).
 * 새 화면은 `/api/v1/desktop/*` 호출과 `data-desktop-*` DOM 표식을 쓰지 않고 자리(`ScreenSlots`)만 읽는다.
 */
export const PICKER_SURFACE_PARAM = "desktop-surface";
export const PICKER_SURFACE_OPEN = "host-picker";
export const PICKER_SURFACE_DISMISS = "host-picker-dismiss";
export const PICKER_AT_PARAM = "at";
export const PICKER_ANCHOR_PARAM = "anchor";
export const PICKER_PLACE_PARAM = "place";
export const PICKER_PLACE_SIDE = "side";
export const LOCAL_FONTS_SURFACE = "local-fonts";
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

export interface DesktopShellHome {
  /** 새 계약에서 화면은 서버 origin을 받지 않는다(늘 null). */
  readonly origin: string | null;
  readonly pending: boolean;
  /** `slots.shell.appVersion`. 브라우저 탭에서는 null. */
  readonly desktopVersion: string | null;
  readonly capabilities: readonly string[];
}

const listeners = createListenerSet();
let cachedSnapshot: DesktopShellHome = { origin: null, pending: false, desktopVersion: null, capabilities: [] };

function readShellHome(): DesktopShellHome {
  const appVersion = getTransitionalSlots()?.shell.appVersion ?? null;
  if (cachedSnapshot.desktopVersion !== appVersion) {
    cachedSnapshot = { origin: null, pending: false, desktopVersion: appVersion, capabilities: [] };
  }
  return cachedSnapshot;
}

/** `mountScreen`이 자리 묶음을 바꿀 때 호출해 `desktopVersion` 구독자를 깨운다. */
export function notifyDesktopShellSlotsChanged(): void {
  readShellHome();
  listeners.emit();
}

export function desktopShellCapabilities(): readonly string[] {
  return readShellHome().capabilities;
}

export function useDesktopShellHome(): DesktopShellHome {
  return useSyncExternalStore(listeners.subscribe, readShellHome, readShellHome);
}

export function useDesktopHomeOrigin(_reloadToken = 0): DesktopShellHome {
  return useDesktopShellHome();
}

/** 옛 SSE `desktop:shell` 이벤트 수신 호환(새 화면에서는 자리만 읽으므로 무시). */
export function applyDesktopShellSnapshot(_value: unknown): void {
  // no-op: 화면은 slots.shell.appVersion과 connections.home으로 판단한다.
}

/** 창 제어 자리가 있는 데스크톱 앱 실행 여부(`slots.shell.window !== null`). */
export function isDesktopShell(): boolean {
  const slots = getTransitionalSlots();
  if (slots !== null) return slots.shell.window !== null;
  // 마운트 전 미전환 기능 단위 시험(browser-session-host, computer-use-remote-preview-card) 호환.
  return typeof document !== "undefined" && document.documentElement.dataset.desktopShell === "true";
}

let transparentOverlayDesired = false;

/** 재연결 뒤에도 투명 타이틀바 오버레이 희망 상태를 자리에 다시 맞춘다. */
export function reconcileDesktopTitleBarOverlay(): void {
  if (!transparentOverlayDesired) return;
  getTransitionalSlots()?.shell.window?.titleBar?.setBackdropTransparent?.(true);
}

/**
 * 전체 캔버스 표면이 창 오른쪽 위까지 찰 때 `shell.window.titleBar.setBackdropTransparent`를 통해
 * 네이티브 창 버튼 바탕을 투명으로 비운다(계약 6.2).
 */
export function useDesktopTransparentTitleBarOverlay(active: boolean): void {
  useEffect(() => {
    const setTransparent = getTransitionalSlots()?.shell.window?.titleBar?.setBackdropTransparent ?? null;
    if (!setTransparent) return;
    transparentOverlayDesired = active;
    setTransparent(active);
    if (!active) return;
    return () => {
      transparentOverlayDesired = false;
      setTransparent(false);
    };
  }, [active]);
}
