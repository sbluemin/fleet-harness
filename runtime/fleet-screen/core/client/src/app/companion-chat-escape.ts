import { readAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";

/** 입력창에서 펼친 `@`·`/` 목록과 + 메뉴. 스스로도 Esc를 듣지만 대화창이 먼저 듣는다. */
const COMPOSER_LIST = ".fc-unified-deck, .fc-composer-menu";

/** 이 Esc가 퀵 입력이나 제독 대화창을 닫을 것인지. 안에서 열린 목록, 메뉴, 패널이 먼저 물러난다. */
export function admiralChatShouldClose(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "isComposing" | "keyCode">,
  shell: Element | null,
  popupRoot: Element | null,
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  if (popupRoot && popupRoot.childElementCount > 0) return false;
  // 플로우와 새 목표를 쓰는 입력창은 안에서 열린 것부터 스스로 물러난다.
  if (shell?.querySelector(".companion-flow, .companion-goal")) return false;
  if (shell?.querySelector(`[data-modal-open="true"], .context-rail-fly, .avatar-context-surface:not([inert]), .companion-partner-list[data-open], .companion-admiral-ways[data-open], ${COMPOSER_LIST}`)) return false;
  return !readAdmiralSnapshot().railDrawerOpen;
}
