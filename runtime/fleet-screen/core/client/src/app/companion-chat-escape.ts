import { readAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";

/** 이 Esc가 제독 대화창을 닫을 것인지. 안에서 열린 메뉴, 패널, 입안 무대가 먼저 물러난다. */
export function admiralChatShouldClose(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "isComposing" | "keyCode">,
  shell: Element | null,
  popupRoot: Element | null,
  planning: boolean,
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  if (popupRoot && popupRoot.childElementCount > 0) return false;
  if (shell?.querySelector('[data-modal-open="true"], .context-rail-fly')) return false;
  if (readAdmiralSnapshot().railDrawerOpen) return false;
  // 입안하던 것을 실수로 닫지 않는다. '대화로'로 돌아온 뒤 닫는다.
  return !planning;
}
