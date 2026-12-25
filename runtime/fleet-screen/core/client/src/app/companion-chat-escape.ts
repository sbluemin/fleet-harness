import { readAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";

/** 입력창에서 펼친 `@`·`/` 목록과 + 메뉴. 스스로도 Esc를 듣지만 대화창이 먼저 듣는다. */
const COMPOSER_LIST = ".fc-unified-deck, .fc-composer-menu";

/** 이 Esc가 퀵 입력이나 제독 대화창을 닫을 것인지. 안에서 열린 목록, 메뉴, 패널, 입안 무대가 먼저 물러난다. */
export function admiralChatShouldClose(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "isComposing" | "keyCode">,
  shell: Element | null,
  popupRoot: Element | null,
  planning: boolean,
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  if (popupRoot && popupRoot.childElementCount > 0) return false;
  if (shell?.querySelector(`[data-modal-open="true"], .context-rail-fly, ${COMPOSER_LIST}`)) return false;
  if (readAdmiralSnapshot().railDrawerOpen) return false;
  // 입안하던 것을 실수로 닫지 않는다. '대화로'로 돌아온 뒤 닫는다.
  return !planning;
}
