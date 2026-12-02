import { getTransitionalSlots } from "../../../core/client/src/runtime/transitional/index.js";
import { toggleBrowserPane } from "./browser-surface.js";

/**
 * 플릿 브라우저 셸의 화면 쪽 호환 진입점(계약 6.4).
 *
 * `slots.pages` 유무로 네이티브 브라우저 표면 가용성을 답하고, 여닫기·포커스 동작은
 * `browser-surface.ts`의 `toggleBrowserPane()`(`PageSlot` 단일 경계)으로 위임한다.
 */
export function useBrowserViewerShell(): boolean {
  return getTransitionalSlots()?.pages != null;
}

/** 활성 서버의 Fleet Browser 표면을 열거나 닫는다(독립 창이면 앞으로 부른다). */
export function toggleBrowserViewerShell(): void {
  toggleBrowserPane();
}
