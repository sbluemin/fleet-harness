/** 대화창과 플로우의 머리. 비어 있는 곳을 끌면 창이 움직인다. */
const HANDLE_SELECTOR = ".companion-chat-handle, .companion-chat-empty, .companion-flow .command-board-shell-bar";
/** 머리 안에서 끌기를 받지 않는 것. 펼친 필터 창은 머리 안에 있지만 머리가 아니다. */
const CONTROL_SELECTOR = "button, a, input, label, textarea, select, canvas, [contenteditable], [role='button'], [role='tab'], [role='dialog'], [tabindex]";

/** 누른 곳이 창을 옮기는 자리인지. 머리 바깥의 조상은 보지 않는다. 플로우의 바탕은 초점을 받으려고 `tabindex`를 갖는다. */
export function startsChatMove(event: { readonly target: EventTarget | null; preventDefault(): void }): boolean {
  const { target } = event;
  if (!(target instanceof Element)) return false;
  const handle = target.closest(HANDLE_SELECTOR);
  if (!handle) return false;
  const control = target.closest(CONTROL_SELECTOR);
  if (control && handle.contains(control)) return false;
  // 플로우는 `mousedown`으로 펼친 필터와 메뉴를 닫는다. 여기서 막으면 그 소식이 가지 않는다.
  if (!handle.closest(".companion-flow")) event.preventDefault();
  return true;
}
