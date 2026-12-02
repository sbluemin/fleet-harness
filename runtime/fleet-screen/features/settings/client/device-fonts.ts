import type { SystemFontRecord } from "@fleet-console/protocol/foundation/font-picker/system-fonts";
import { useSyncExternalStore } from "react";

import type { FontSlot } from "../../../slots/index.js";

export type DeviceFontsState =
  | { readonly status: "idle" | "loading" | "denied" | "failed" }
  | { readonly status: "loaded"; readonly fonts: readonly SystemFontRecord[] };

/* 이 기기의 서체 목록은 핑거프린팅 표면이라 이 모듈 변수에만 산다 — 서버·설정·브라우저 저장소·로그
   어디에도 내보내지 않는다. 모듈에 두는 까닭은 설정 화면을 다시 열 때 한 번 더 누르지 않게 하려는
   것뿐이고, 새로고침하면 사라진다. */
let state: DeviceFontsState = { status: "idle" };
const listeners = new Set<() => void>();

function publish(next: DeviceFontsState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDeviceFonts(): DeviceFontsState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/**
 * `FontSlot`을 통해 기기 설치 서체를 불러온다(계약 6.5).
 * 권한 프롬프트가 뜰 수 있으므로 사용자 클릭에서만 호출한다. 목록은 이 모듈 메모리에만 머문다.
 */
export async function loadDeviceFontsFromSlot(fonts: FontSlot): Promise<DeviceFontsState> {
  if (state.status === "loading") return state;
  publish({ status: "loading" });
  try {
    const listed = await fonts.listDeviceFonts();
    if (listed === null) {
      const next: DeviceFontsState = { status: "denied" };
      publish(next);
      return next;
    }
    const seen = new Map<string, SystemFontRecord>();
    for (const font of listed) {
      const family = font.family.trim();
      if (!family) continue;
      const key = family.toLocaleLowerCase();
      if (!seen.has(key)) {
        seen.set(key, { family, monospace: font.monospace, uiSuitable: !font.monospace });
      }
    }
    const records = [...seen.values()].sort((a, b) => a.family.localeCompare(b.family));
    const next: DeviceFontsState = { status: "loaded", fonts: records };
    publish(next);
    return next;
  } catch {
    const next: DeviceFontsState = { status: "failed" };
    publish(next);
    return next;
  }
}

export function resetDeviceFontsState(): void {
  publish({ status: "idle" });
}
