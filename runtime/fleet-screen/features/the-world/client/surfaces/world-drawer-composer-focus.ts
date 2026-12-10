import { useEffect, useRef, type RefObject } from "react";

const COMPOSER_INPUT_SELECTOR = ".the-world-real-chat-host .fc-composer-input";
/** 비동기 로드(`loadTaskforce` · 클러스터 액션 하이드레이션) 뒤 입력창을 기다리는 상한(ms). */
const ASYNC_COMPOSER_WAIT_MS = 2_500;

function hasExternalBlockingModal(worldRoot: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.hasAttribute("data-modal-open")) return true;
  const modals = document.querySelectorAll('[aria-modal="true"]:not([hidden])');
  for (const modal of modals) {
    if (!worldRoot || !worldRoot.contains(modal)) return true;
  }
  return false;
}

function isContentEditableElement(el: HTMLElement): boolean {
  const ce = el.getAttribute("contenteditable");
  return el.isContentEditable || ce === "true" || ce === "";
}

function isComposerFocusable(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    if (el.disabled || el.readOnly) return false;
  } else {
    if (el.getAttribute("aria-disabled") === "true") return false;
    if (!isContentEditableElement(el)) return false;
  }
  if (typeof el.checkVisibility === "function") {
    try {
      // 드로어 진입 페이드-인 프레임(opacity: 0 → 1)을 놓치지 않도록 visibility만 검사한다.
      if (!el.checkVisibility({ visibilityProperty: true })) return false;
    } catch {
      // 일부 테스트 DOM 환경 폴백
    }
  }
  return true;
}

function findFocusableComposer(drawer: HTMLElement): HTMLElement | null {
  const candidates = drawer.querySelectorAll<HTMLElement>(COMPOSER_INPUT_SELECTOR);
  for (const el of candidates) {
    if (isComposerFocusable(el)) return el;
  }
  return null;
}

function placeCaretAtEnd(el: HTMLElement): void {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    try {
      const end = el.value.length;
      el.setSelectionRange(end, end);
    } catch {
      // 일부 input 타입은 setSelectionRange 미지원
    }
    return;
  }
  if (!isContentEditableElement(el) || typeof window === "undefined") return;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function focusComposerElement(el: HTMLElement): boolean {
  const wasFocused = document.activeElement === el;
  el.focus({ preventScroll: true });
  if (document.activeElement !== el) return false;
  if (!wasFocused) {
    placeCaretAtEnd(el);
  }
  return true;
}

export interface UseWorldDrawerComposerFocusOptions {
  readonly drawerRef: RefObject<HTMLElement | null>;
  /** false면 입력창 없는 화면(신경망·원장·삭제/오류 등)으로 간주해 포커스를 시도하지 않는다. */
  readonly enabled: boolean;
  /** true면 인라인 팝오버·승인 시트 등이 열려 있으므로 포커스를 가로채지 않는다. */
  readonly blocked?: boolean | undefined;
  /** 서랍 열림·대상 전환·동일 대상 재선택마다 바뀌는 식별 키. */
  readonly focusKey: string;
}

/**
 * 더 월드 대화 서랍(`WorldPanelModal` · `WorldRoundtableDrawer`)의 임베드 컴포저 자동 포커스 훅.
 *
 * - `.the-world-real-chat-host .fc-composer-input`만 대상으로 삼아 검색창·승인 버튼 등 다른 컨트롤을 건드리지 않는다.
 * - `TaskforceBody` 상태 로드나 `GroupComposer` 액션 연결처럼 입력창이 비동기로 준비되는 경우 짧은 `MutationObserver`로 1회만 포커스를 맞추며,
 *   그사이 사용자가 포인터 조작이나 `Escape`/`Tab`을 누르면 즉시 대기 상태를 해제한다.
 */
export function useWorldDrawerComposerFocus({
  drawerRef,
  enabled,
  blocked = false,
  focusKey,
}: UseWorldDrawerComposerFocusOptions): void {
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  useEffect(() => {
    if (!enabled) return undefined;
    const drawer = drawerRef.current;
    if (!drawer) return undefined;

    const worldRoot = drawer.closest<HTMLElement>(".the-world-root");
    let settled = false;
    let rafId: number | null = null;
    let timeoutId: number | null = null;
    let observer: MutationObserver | null = null;

    const cleanup = () => {
      settled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      document.removeEventListener("pointerdown", cancelOnUserAction, true);
      document.removeEventListener("keydown", cancelOnKey, true);
    };

    const cancelOnUserAction = () => {
      cleanup();
    };

    const cancelOnKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") {
        cleanup();
      }
    };

    const tryFocus = (): boolean => {
      if (settled) return true;
      if (blockedRef.current || hasExternalBlockingModal(worldRoot)) return false;
      const composer = findFocusableComposer(drawer);
      if (!composer) return false;
      if (!focusComposerElement(composer)) return false;
      cleanup();
      return true;
    };

    if (tryFocus()) return undefined;

    document.addEventListener("pointerdown", cancelOnUserAction, true);
    document.addEventListener("keydown", cancelOnKey, true);

    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      tryFocus();
    });

    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        tryFocus();
      });
      observer.observe(drawer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["disabled", "readonly", "contenteditable", "aria-disabled", "hidden"],
      });
    }

    timeoutId = window.setTimeout(() => {
      cleanup();
    }, ASYNC_COMPOSER_WAIT_MS);

    return cleanup;
  }, [drawerRef, enabled, focusKey]);
}
