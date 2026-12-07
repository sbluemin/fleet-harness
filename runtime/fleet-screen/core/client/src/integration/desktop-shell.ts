import { useEffect, useSyncExternalStore } from "react";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { createListenerSet } from "./listener-set.js";

/**
 * 호스트 자리(`ScreenSlots`)의 셸 버전·창 타이틀바 어댑터.
 * 자리(`ScreenSlots`)만 읽어 셸 버전과 창 타이틀바 상태를 반영한다.
 */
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
  const appVersion = getScreenSlots()?.shell.appVersion ?? null;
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

let transparentOverlayDesired = false;

/** 재연결 뒤에도 투명 타이틀바 오버레이 희망 상태를 자리에 다시 맞춘다. */
export function reconcileDesktopTitleBarOverlay(): void {
  if (!transparentOverlayDesired) return;
  getScreenSlots()?.shell.window?.titleBar?.setBackdropTransparent?.(true);
}

/**
 * 전체 캔버스 표면이 창 오른쪽 위까지 찰 때 `shell.window.titleBar.setBackdropTransparent`를 통해
 * 네이티브 창 버튼 바탕을 투명으로 비운다(계약 6.2).
 */
export function useDesktopTransparentTitleBarOverlay(active: boolean): void {
  useEffect(() => {
    const setTransparent = getScreenSlots()?.shell.window?.titleBar?.setBackdropTransparent ?? null;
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
