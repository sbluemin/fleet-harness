/**
 * 마지막 입력이 키보드였는지 — 시트·메뉴·팝업이 열릴 때 첫 항목으로 포커스를 옮길지 가른다(S-52 PR-0c).
 * 터치로 연 표면은 포커스를 옮기지 않는다(옮기면 닫을 때까지 흰 고리·면이 남는다). 키보드로 열었을 때만 옮겨 방향키·Esc가 닿게 한다.
 * 입력이 아직 한 번도 없었던 열림(프로그램이 연 경우)은 터치와 같이 다룬다.
 */
let keyboard = false;

if (typeof window !== "undefined") {
  // 화면 키보드(IME)의 keydown은 하드웨어 키가 아니다 — 글을 쓴 뒤 뒤로 가기로 시트가 열릴 때 키보드로 오인하지 않게 거른다.
  window.addEventListener("keydown", (event) => { if (event.key !== "Unidentified" && event.keyCode !== 229 && !event.isComposing) keyboard = true; }, true);
  // 브라우저·제스처 뒤로(history)도 키 입력이 아니다.
  window.addEventListener("popstate", () => { keyboard = false; }, true);
  window.addEventListener("pointerdown", () => { keyboard = false; }, true);
  window.addEventListener("touchstart", () => { keyboard = false; }, { capture: true, passive: true });
}

/** 지금 열리는 표면을 키보드가 연 것인가. 열리는 순간(효과 시작)에 읽는다. */
export function openedByKeyboard(): boolean {
  return keyboard;
}

/** 키 이벤트 없이 JS가 표면을 여는 경로(하드웨어 뒤로가기 등) — 마지막 입력이 키보드였더라도 키보드로 열지 않은 것으로 다룬다. */
export function markOpenedWithoutKeyboard(): void {
  keyboard = false;
}

const PRESS_TARGET_SELECTOR = 'button, [role="button"], [role="radio"], [role="tab"], [role="menuitem"], [data-press], label.mobile-group-row';
const PRESS_MOVE_SLOP_PX = 8;

/**
 * 모바일 WebView 스크롤 컨테이너 안에서는 CSS `:active`가 터치 판정 지연(~80–120ms) 뒤에 켜진다.
 * `pointerdown` 첫 프레임에 대상 요소에만 `data-pressing`을 달고, 이동(스크롤)·떼기·취소 시 즉시 지워
 * 0ms 누름 피드백을 보장한다(레이아웃 읽기 없음).
 */
export function installMobilePressFeedback(): () => void {
  if (typeof document === "undefined") return () => undefined;
  let activeEl: HTMLElement | null = null;
  let pointerId = -1;
  let startX = 0;
  let startY = 0;

  const clear = () => {
    if (activeEl) {
      activeEl.removeAttribute("data-pressing");
      activeEl = null;
    }
    pointerId = -1;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.isPrimary === false || (event.pointerType === "mouse" && event.button !== 0)) return;
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>(PRESS_TARGET_SELECTOR);
    if (!target) return;
    if ((target as HTMLButtonElement).disabled || target.getAttribute("aria-disabled") === "true") return;
    clear();
    activeEl = target;
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    target.setAttribute("data-pressing", "");
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!activeEl || event.pointerId !== pointerId) return;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > PRESS_MOVE_SLOP_PX) clear();
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (event.pointerId === pointerId) clear();
  };

  document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  document.addEventListener("pointerup", onPointerEnd, { capture: true, passive: true });
  document.addEventListener("pointercancel", onPointerEnd, { capture: true, passive: true });
  document.addEventListener("scroll", clear, { capture: true, passive: true });
  return () => {
    clear();
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("pointerup", onPointerEnd, true);
    document.removeEventListener("pointercancel", onPointerEnd, true);
    document.removeEventListener("scroll", clear, true);
  };
}
