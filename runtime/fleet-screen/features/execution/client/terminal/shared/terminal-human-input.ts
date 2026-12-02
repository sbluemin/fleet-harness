/**
 * xterm.js의 `onData` / `onBinary` 한 통로에서 "사람의 입력"과 "터미널 자체 응답"을
 * 바이트 추측 없이 DOM/UI 출처(origin)로만 가르는 게이트(계약 8절).
 *
 * - 입력권이 없는(`held === false`) 화면은 사람 입력 출처가 확인된 경우에만 `take_input`을
 *   먼저 보내고 입력 바이트를 이어 보낸다.
 * - PTY 질의에 대한 xterm 자동 응답(DA1/DA2, CPR, OSC 10/11, DECRPM, 포커스 보고 `\x1b[I`/`\x1b[O`,
 *   마우스 호버 이동 보고 `\x1b[<35;...M`)은 DOM 사람 입력 출처가 없으므로 `held === false` 동안 차단된다.
 * - `compositionstart` / `compositionupdate`만으로는 유예 창을 열지 않아 IME 조합 취소(Escape)나
 *   조합 중 배경 응답으로 입력권을 뺏기지 않는다. 조합이 실제로 확정(`compositionend`, `data !== ""`)되면
 *   xterm `CompositionHelper`의 `setTimeout(0)` 전송을 포괄하는 유예 창을 연다.
 */

export const TERMINAL_HUMAN_KEY_GRACE_MS = 60;
/**
 * `compositionend`(확정)와 `paste`는 시간이 아니라 "다음 `onData` 하나"를 사람 입력으로 열되,
 * 메인 스레드가 수백 ms 막혀도 첫 음절이 사라지지 않도록 넉넉한 상한(2초)만 둔다.
 */
export const TERMINAL_HUMAN_NEXT_INPUT_CAP_MS = 2_000;
export const TERMINAL_HUMAN_POINTER_GRACE_MS = 60;
export const TERMINAL_HUMAN_WHEEL_GRACE_MS = 60;

export interface TerminalKeyEventLike {
  readonly type: string;
  readonly key?: string;
  readonly keyCode?: number;
  readonly which?: number;
  readonly isComposing?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
}

export interface TerminalBeforeInputEventLike {
  readonly isComposing?: boolean;
}

export interface TerminalHumanInputGate {
  /** `attachCustomKeyEventHandler`가 xterm으로 통과시킨 키 이벤트를 판정해 게이트를 연다. */
  onKeyEvent(event: TerminalKeyEventLike): boolean;
  /** 소프트 키보드·받아쓰기·이모지 피커 등 비조합 `beforeinput`으로 게이트를 연다. */
  onBeforeInput(event?: TerminalBeforeInputEventLike): void;
  /** IME 조합 시작 — 조합 중 표식만 세우고 유예 창은 열지 않는다(이미 열린 직전 음절 유예 창은 보존). */
  onCompositionStart(): void;
  /** IME 조합 갱신 — 조합 중 상태만 유지한다. */
  onCompositionUpdate(): void;
  /**
   * IME 조합 종료.
   * - `data === ""`(취소): 일회성 표식을 세우지 않고 조합 상태만 내린다.
   * - 그 외(확정): "다음 `onData` 하나"를 사람 입력으로 여는 일회성 표식(상한 `TERMINAL_HUMAN_NEXT_INPUT_CAP_MS`)을 세운다.
   */
  onCompositionEnd(data?: string): void;
  /** `paste` 이벤트 — "다음 `onData` 하나"를 사람 입력으로 여는 일회성 표식을 세운다. */
  onPaste(): void;
  /** `mouseTrackingMode !== "none"`인 TUI 포인터 클릭/누름·뗌. */
  notePointerClick(): void;
  /** `mouseTrackingMode !== "none"` 또는 대체 화면(alternate screen)에서의 휠. */
  noteWheel(): void;
  /** 포커스 이탈 시 남은 조합 표식만 정리한다(직전 `compositionend` 일회성 표식은 끊지 않는다). */
  onFocusOut(): void;
  /** 키 바·확인 줄·IME Shift+Enter 등 프로그래매틱 사람 입력을 동기 재진입으로 감싼다. */
  runAsHumanInput<T>(fn: () => T): T;
  /** 지금 도착한 `onData` / `onBinary`가 사람 입력 출처인지 비소모로 확인한다. */
  isHumanInputActive(): boolean;
  /**
   * 지금 도착한 `onData` / `onBinary`가 사람 입력 출처인지 판정하고,
   * `compositionend`/`paste`가 세운 일회성 표식이 있으면 이번 호출에서 소모(해제)한다.
   */
  consumeHumanInput(): boolean;
  dispose(): void;
}

export interface TerminalHumanInputGateOptions {
  readonly now?: () => number;
}

const STANDALONE_MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "OS",
]);

export function isStandaloneModifierKey(event: Pick<TerminalKeyEventLike, "key">): boolean {
  return typeof event.key === "string" && STANDALONE_MODIFIER_KEYS.has(event.key);
}

export function isImeProcessKeyEvent(
  event: Pick<TerminalKeyEventLike, "key" | "keyCode" | "which" | "isComposing">,
): boolean {
  return event.isComposing === true
    || event.key === "Process"
    || event.keyCode === 229
    || event.which === 229;
}

export function shouldOpenKeyInputGate(event: TerminalKeyEventLike, composing = false): boolean {
  if (event.type !== "keydown") return false;
  if (isStandaloneModifierKey(event)) return false;
  if (isImeProcessKeyEvent(event)) return false;
  if (composing && event.key === "Escape") return false;
  // 브라우저/OS 단독 Meta(⌘) 단축키는 xterm이 PTY로 보내지 않는다(⌘V는 paste 이벤트가 처리).
  if (event.metaKey === true && event.ctrlKey !== true && event.altKey !== true) return false;
  return true;
}

export function createTerminalHumanInputGate(
  options: TerminalHumanInputGateOptions = {},
): TerminalHumanInputGate {
  const now = options.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  let composing = false;
  let graceUntilMs = -Infinity;
  /** `compositionend`(확정)·`paste`가 세우는 "다음 입력 하나" 표식의 만료 시각. 첫 입력 도착 시 즉시 내려간다. */
  let pendingNextInputUntilMs = -Infinity;
  let programmaticDepth = 0;
  let disposed = false;

  const openGrace = (durationMs: number) => {
    if (disposed) return;
    const target = now() + durationMs;
    if (target > graceUntilMs) graceUntilMs = target;
  };

  const armNextInput = () => {
    if (disposed) return;
    const target = now() + TERMINAL_HUMAN_NEXT_INPUT_CAP_MS;
    if (target > pendingNextInputUntilMs) pendingNextInputUntilMs = target;
  };

  return {
    onKeyEvent(event) {
      if (disposed || !shouldOpenKeyInputGate(event, composing)) return false;
      openGrace(TERMINAL_HUMAN_KEY_GRACE_MS);
      return true;
    },
    onBeforeInput(event) {
      if (disposed || event?.isComposing === true) return;
      openGrace(TERMINAL_HUMAN_KEY_GRACE_MS);
    },
    onCompositionStart() {
      if (disposed) return;
      // 연속 한글 입력("한" 확정 직후 곧바로 "글" compositionstart)에서
      // 직전 compositionend가 세운 일회성 표식을 지우지 않는다.
      composing = true;
    },
    onCompositionUpdate() {
      if (disposed) return;
      composing = true;
    },
    onCompositionEnd(data) {
      if (disposed) return;
      composing = false;
      if (data === "") return;
      armNextInput();
    },
    onPaste() {
      armNextInput();
    },
    notePointerClick() {
      openGrace(TERMINAL_HUMAN_POINTER_GRACE_MS);
    },
    noteWheel() {
      openGrace(TERMINAL_HUMAN_WHEEL_GRACE_MS);
    },
    onFocusOut() {
      composing = false;
    },
    runAsHumanInput(fn) {
      if (disposed) return fn();
      programmaticDepth += 1;
      try {
        return fn();
      } finally {
        programmaticDepth -= 1;
      }
    },
    isHumanInputActive() {
      if (disposed) return false;
      if (programmaticDepth > 0) return true;
      const current = now();
      return current <= pendingNextInputUntilMs || current <= graceUntilMs;
    },
    consumeHumanInput() {
      if (disposed) return false;
      if (programmaticDepth > 0) return true;
      const current = now();
      if (current <= pendingNextInputUntilMs) {
        pendingNextInputUntilMs = -Infinity;
        return true;
      }
      return current <= graceUntilMs;
    },
    dispose() {
      disposed = true;
      composing = false;
      graceUntilMs = -Infinity;
      pendingNextInputUntilMs = -Infinity;
      programmaticDepth = 0;
    },
  };
}

export interface BindTerminalHumanInputDomOptions {
  readonly gate: TerminalHumanInputGate;
  /**
   * xterm의 `.xterm`·`.xterm-screen`·`textarea.xterm-helper-textarea`를 감싸는 조상 요소.
   * 모든 DOM 리스너를 capture 단계(`true`)로 걸어, `terminal.open()` 때 xterm이 자식 요소에
   * 먼저 등록한 리스너(`paste`의 `stopPropagation` + 동기 `onData`, `mousedown`/`wheel`의 동기
   * 보고 등)보다 반드시 먼저 실행되게 한다.
   */
  readonly containerTarget: EventTarget;
  readonly getMouseTrackingMode: () => string;
  readonly isAlternateScreen: () => boolean;
}

/**
 * `terminal-surface.tsx`의 DOM 이벤트 경계(조상 컨테이너 capture)를 `TerminalHumanInputGate`에 연결한다.
 * - `paste`·`mousedown`·`mouseup`·`wheel`·`beforeinput`·`composition*`을 모두 조상 컨테이너의
 *   capture 단계로 걸어 xterm의 동기 `triggerDataEvent`보다 먼저 게이트를 연다.
 * - `pointermove` / `mousemove`는 의도적으로 구독하지 않아 호버 이동 보고가 입력권을 뺏지 못한다.
 * - `mouseTrackingMode === "none"`일 때의 일반 클릭(포커스·텍스트 선택)도 게이트를 열지 않아
 *   포커스 시 xterm이 내는 `\x1b[I` 보고가 입력권을 뺏지 못한다.
 */
export function bindTerminalHumanInputDomListeners({
  gate,
  containerTarget,
  getMouseTrackingMode,
  isAlternateScreen,
}: BindTerminalHumanInputDomOptions): { readonly dispose: () => void } {
  const onCompositionStart = () => gate.onCompositionStart();
  const onCompositionUpdate = () => gate.onCompositionUpdate();
  const onCompositionEnd = (event: Event) => {
    const data = "data" in event && typeof (event as { readonly data?: unknown }).data === "string"
      ? (event as { readonly data: string }).data
      : undefined;
    gate.onCompositionEnd(data);
  };
  const onPaste = () => gate.onPaste();
  const onBeforeInput = (event: Event) => {
    const isComposing = "isComposing" in event && (event as { readonly isComposing?: unknown }).isComposing === true;
    gate.onBeforeInput({ isComposing });
  };
  const onFocusOut = () => gate.onFocusOut();
  const onPointerAction = () => {
    if (getMouseTrackingMode() !== "none") gate.notePointerClick();
  };
  const onWheel = () => {
    if (getMouseTrackingMode() !== "none" || isAlternateScreen()) gate.noteWheel();
  };

  containerTarget.addEventListener("compositionstart", onCompositionStart, true);
  containerTarget.addEventListener("compositionupdate", onCompositionUpdate, true);
  containerTarget.addEventListener("compositionend", onCompositionEnd, true);
  containerTarget.addEventListener("paste", onPaste, true);
  containerTarget.addEventListener("beforeinput", onBeforeInput, true);
  containerTarget.addEventListener("focusout", onFocusOut, true);

  containerTarget.addEventListener("pointerdown", onPointerAction, true);
  containerTarget.addEventListener("pointerup", onPointerAction, true);
  containerTarget.addEventListener("mousedown", onPointerAction, true);
  containerTarget.addEventListener("mouseup", onPointerAction, true);
  containerTarget.addEventListener("wheel", onWheel, { capture: true, passive: true });

  return {
    dispose: () => {
      containerTarget.removeEventListener("compositionstart", onCompositionStart, true);
      containerTarget.removeEventListener("compositionupdate", onCompositionUpdate, true);
      containerTarget.removeEventListener("compositionend", onCompositionEnd, true);
      containerTarget.removeEventListener("paste", onPaste, true);
      containerTarget.removeEventListener("beforeinput", onBeforeInput, true);
      containerTarget.removeEventListener("focusout", onFocusOut, true);

      containerTarget.removeEventListener("pointerdown", onPointerAction, true);
      containerTarget.removeEventListener("pointerup", onPointerAction, true);
      containerTarget.removeEventListener("mousedown", onPointerAction, true);
      containerTarget.removeEventListener("mouseup", onPointerAction, true);
      containerTarget.removeEventListener("wheel", onWheel, true);
    },
  };
}
