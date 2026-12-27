import { readAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";

/** 입력창에서 펼친 `@`·`/` 목록과 + 메뉴. 스스로도 Esc를 듣지만 대화창이 먼저 듣는다. */
const COMPOSER_LIST = ".fc-unified-deck, .fc-composer-menu";

/** 목록과 패널이 Esc를 먼저 처리한다. 퀵 입력에서는 질문까지 접힌 뒤에만 창을 닫는다. */
export function handleAdmiralChatEscape(
  event: KeyboardEvent,
  shell: Element | null,
  popupRoot: Element | null,
  close: () => void,
): void {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (popupRoot && popupRoot.childElementCount > 0) return;
  // 플로우와 새 목표를 쓰는 입력창은 안에서 열린 것부터 스스로 물러난다.
  if (shell?.querySelector(".companion-flow:not([inert]), .companion-goal")) return;
  if (shell?.querySelector(`[data-modal-open="true"], .context-rail-fly, .avatar-context-surface:not([inert]), .companion-partner-list[data-open], .companion-admiral-ways[data-open], ${COMPOSER_LIST}`)) return;
  if (readAdmiralSnapshot().railDrawerOpen) return;

  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  const question = shell?.querySelector<HTMLButtonElement>(
    '.companion-admiral-stage[data-form="quick"] [data-testid="admiral-decision-toggle"][aria-expanded="true"]',
  );
  if (question) {
    question.focus({ preventScroll: true });
    question.click();
    return;
  }
  close();
}
