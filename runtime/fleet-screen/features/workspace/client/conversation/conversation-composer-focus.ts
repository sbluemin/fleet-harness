import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * 가운데 대화 스테이지의 입력창 포커스 복귀 조정기.
 *
 * - 사용자가 사령관·태스크포스·목표 대화 입력창에 입력하던 중 플로우·더 월드·스테이지 뷰·
 *   우측 컨텍스트 레일 플라이아웃(웹 브라우저 안내 포함)·설정 모달 등 다른 기능을 열었다가
 *   **같은 대화**로 돌아올 때만, 쓰던 자리에 커서와 포커스를 되돌려 바로 이어 쓰게 한다.
 * - 입력창이 포커스된 상태에서 버튼 클릭 시 브라우저는 `pointerdown → blur → click` 순으로
 *   발화하므로, 캡처 단계의 `pointerdown`(및 단축키 `keydown`) 시점의 포커스 여부를 짧게
 *   기억해 클릭·단축키가 연 기능 전환을 정확히 식별한다.
 * - 입력 중이 아니었거나(채팅 본문 클릭 뒤 이동, 키보드 Tab 탐색 등) 다른 대화로 전환한
 *   경우에는 포커스를 가로채지 않는다.
 */

export const CONVERSATION_COMPOSER_FOCUS_RETAIN_KEY = "workspace:composer-focus";

/** `ConversationStage`가 현재 표시 중인 대화의 정규 키를 하위 입력창에만 내린다(월드·컴패니언·보드 서랍은 null). */
export const ConversationStageComposerContext = createContext<string | null>(null);

export interface StageComposerRegistration {
  readonly hasDraftText?: () => boolean;
  readonly focus: () => boolean;
  readonly isFocused: () => boolean;
  readonly contains: (node: Node | null) => boolean;
}

interface StageComposerEntry extends StageComposerRegistration {
  readonly conversationId: string;
}

interface ComposerFocusBucket {
  registered: StageComposerEntry | null;
  stageCovered: boolean;
  /** 입력창에 포커스된 채 바깥 요소를 누른 현재 포인터 제스처의 대화 키. */
  gestureConversationId: string | null;
  gestureClearTimer: ReturnType<typeof setTimeout> | null;
  /** 입력창에 포커스된 채 수정자 단축키를 누른 직후의 대화 키. */
  shortcutConversationId: string | null;
  shortcutClearTimer: ReturnType<typeof setTimeout> | null;
  /** 팔레트(⌘K)가 입력창에서 열려 다른 기능을 실행한 직후의 대화 키. */
  paletteConversationId: string | null;
  paletteClearTimer: ReturnType<typeof setTimeout> | null;
  /** 스테이지 오버레이(플로우·더 월드·스테이지 뷰) 복귀 시 포커스를 돌려받을 대화 키. */
  pendingReturnConversationId: string | null;
  /** 복귀 직후 입력창이 아직 마운트·inert 해제 전일 때 대기 중인 대화 키. */
  pendingFocusConversationId: string | null;
  pendingFocusFrame: number | null;
  pendingFocusRetries: number;
}

function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
  if (timer !== null) clearTimeout(timer);
  return null;
}

function cancelPendingFrame(bucket: ComposerFocusBucket): void {
  if (bucket.pendingFocusFrame !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(bucket.pendingFocusFrame);
  }
  bucket.pendingFocusFrame = null;
  bucket.pendingFocusRetries = 0;
}

function createBucket(): ComposerFocusBucket {
  return {
    registered: null,
    stageCovered: false,
    gestureConversationId: null,
    gestureClearTimer: null,
    shortcutConversationId: null,
    shortcutClearTimer: null,
    paletteConversationId: null,
    paletteClearTimer: null,
    pendingReturnConversationId: null,
    pendingFocusConversationId: null,
    pendingFocusFrame: null,
    pendingFocusRetries: 0,
  };
}

function disposeBucket(bucket: ComposerFocusBucket): void {
  bucket.gestureClearTimer = clearTimer(bucket.gestureClearTimer);
  bucket.shortcutClearTimer = clearTimer(bucket.shortcutClearTimer);
  bucket.paletteClearTimer = clearTimer(bucket.paletteClearTimer);
  cancelPendingFrame(bucket);
  bucket.registered = null;
  bucket.stageCovered = false;
  bucket.gestureConversationId = null;
  bucket.shortcutConversationId = null;
  bucket.paletteConversationId = null;
  bucket.pendingReturnConversationId = null;
  bucket.pendingFocusConversationId = null;
}

const composerFocusBucket = createServerBucket<ComposerFocusBucket>({
  key: CONVERSATION_COMPOSER_FOCUS_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function resolveBucket(targetServer?: ServerStore | null): ComposerFocusBucket {
  return composerFocusBucket.current(targetServer);
}

function clearTransientEngagement(bucket: ComposerFocusBucket): void {
  bucket.gestureClearTimer = clearTimer(bucket.gestureClearTimer);
  bucket.shortcutClearTimer = clearTimer(bucket.shortcutClearTimer);
  bucket.paletteClearTimer = clearTimer(bucket.paletteClearTimer);
  bucket.gestureConversationId = null;
  bucket.shortcutConversationId = null;
  bucket.paletteConversationId = null;
}

function scheduleGestureClear(bucket: ComposerFocusBucket): void {
  bucket.gestureClearTimer = clearTimer(bucket.gestureClearTimer);
  bucket.gestureClearTimer = setTimeout(() => {
    bucket.gestureClearTimer = null;
    bucket.gestureConversationId = null;
  }, 0);
}

function scheduleShortcutClear(bucket: ComposerFocusBucket): void {
  bucket.shortcutClearTimer = clearTimer(bucket.shortcutClearTimer);
  bucket.shortcutClearTimer = setTimeout(() => {
    bucket.shortcutClearTimer = null;
    bucket.shortcutConversationId = null;
  }, 0);
}

function schedulePaletteClear(bucket: ComposerFocusBucket): void {
  bucket.paletteClearTimer = clearTimer(bucket.paletteClearTimer);
  bucket.paletteClearTimer = setTimeout(() => {
    bucket.paletteClearTimer = null;
    bucket.paletteConversationId = null;
  }, 0);
}

function tryFocusEntry(entry: StageComposerEntry): boolean {
  if (!entry.focus()) return false;
  return entry.isFocused();
}

function schedulePendingFocusRetry(bucket: ComposerFocusBucket, conversationId: string): void {
  if (typeof requestAnimationFrame !== "function") return;
  cancelPendingFrame(bucket);
  bucket.pendingFocusRetries = 2;
  const step = () => {
    bucket.pendingFocusFrame = null;
    if (bucket.stageCovered || bucket.pendingFocusConversationId !== conversationId) {
      bucket.pendingFocusRetries = 0;
      return;
    }
    const entry = bucket.registered;
    if (entry && entry.conversationId !== conversationId) {
      bucket.pendingFocusConversationId = null;
      bucket.pendingFocusRetries = 0;
      return;
    }
    if (entry && entry.conversationId === conversationId && tryFocusEntry(entry)) {
      bucket.pendingFocusConversationId = null;
      bucket.pendingFocusRetries = 0;
      return;
    }
    if (bucket.pendingFocusRetries > 1) {
      bucket.pendingFocusRetries -= 1;
      bucket.pendingFocusFrame = requestAnimationFrame(step);
    } else {
      bucket.pendingFocusConversationId = null;
      bucket.pendingFocusRetries = 0;
    }
  };
  bucket.pendingFocusFrame = requestAnimationFrame(step);
}

/**
 * 지금 입력창에 입력 중이었는지 판정해 대화 키를 돌려준다.
 * 현재 포커스·포인터 클릭 제스처 시작 시점 포커스·단축키 시작 시점 포커스·팔레트 경유 포커스 순으로 확인한다.
 */
export function getEngagedStageComposerConversationId(targetServer?: ServerStore | null): string | null {
  const bucket = resolveBucket(targetServer);
  if (bucket.registered?.isFocused()) return bucket.registered.conversationId;
  if (bucket.gestureConversationId !== null) return bucket.gestureConversationId;
  if (bucket.shortcutConversationId !== null) return bucket.shortcutConversationId;
  if (bucket.paletteConversationId !== null) return bucket.paletteConversationId;
  return null;
}

/** 팔레트(⌘K)가 입력창에서 열려 다른 기능을 실행할 때, 복귀 대상 대화 키를 한 틱 동안 기록한다. */
export function noteStageComposerReturnFromElement(element: Node | null, targetServer?: ServerStore | null): void {
  if (!element) return;
  const bucket = resolveBucket(targetServer);
  const entry = bucket.registered;
  if (!entry || !entry.contains(element)) return;
  bucket.paletteConversationId = entry.conversationId;
  schedulePaletteClear(bucket);
}

/** 현재 스테이지가 플로우·더 월드·스테이지 뷰로 덮여 있는지 기록한다. */
export function setStageComposerCovered(covered: boolean, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  bucket.stageCovered = covered;
  if (covered) {
    bucket.pendingFocusConversationId = null;
    cancelPendingFrame(bucket);
  }
}

/** 스테이지 오버레이로 떠날 때 돌아올 대화 키를 무장한다. */
export function armStageComposerReturn(conversationId: string, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  clearTransientEngagement(bucket);
  bucket.pendingReturnConversationId = conversationId;
}

/** 스테이지 오버레이에서 돌아올 때 같은 대화면 포커스를 복원하고, 아니면 무장을 비운다. */
export function consumeStageComposerReturn(activeConversationId: string | null, targetServer?: ServerStore | null): boolean {
  const bucket = resolveBucket(targetServer);
  const target = bucket.pendingReturnConversationId;
  bucket.pendingReturnConversationId = null;
  if (target === null || activeConversationId === null || target !== activeConversationId) {
    bucket.pendingFocusConversationId = null;
    cancelPendingFrame(bucket);
    return false;
  }
  return restoreStageComposerFocus(activeConversationId, targetServer);
}

/** 대화가 바뀌거나 복귀 의미가 사라졌을 때 대기 중인 포커스 복원을 비운다. */
export function clearStageComposerReturn(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  bucket.pendingReturnConversationId = null;
  bucket.pendingFocusConversationId = null;
  cancelPendingFrame(bucket);
}

/**
 * 같은 대화가 스테이지에 가려지지 않고 열려 있으면 입력창으로 포커스를 되돌린다.
 * 입력창이 아직 리마운트 중이거나 `inert` 해제가 한 프레임 늦으면 다음 프레임까지 한 번 더 시도한다.
 */
export function restoreStageComposerFocus(conversationId: string, targetServer?: ServerStore | null): boolean {
  const bucket = resolveBucket(targetServer);
  clearTransientEngagement(bucket);
  if (bucket.stageCovered) return false;
  const entry = bucket.registered;
  if (entry && entry.conversationId !== conversationId) return false;
  if (entry && entry.conversationId === conversationId && tryFocusEntry(entry)) {
    bucket.pendingFocusConversationId = null;
    cancelPendingFrame(bucket);
    return true;
  }
  bucket.pendingFocusConversationId = conversationId;
  schedulePendingFocusRetry(bucket, conversationId);
  return true;
}

/** 목록 클릭으로 돌아온 대화만 대상으로 한다. 늦게 나타난 입력창에 초점을 넘기지 않는다. */
export function focusStageDraft(conversationId: string): void {
  const { registered, stageCovered } = resolveBucket();
  if (!stageCovered && registered?.conversationId === conversationId && registered.hasDraftText?.()) {
    registered.focus();
  }
}

/** DOM 요소에 스크롤 이동 없이 안전하게 포커스를 준다(`inert`·비연결·비활성 요소는 거부). */
export function focusComposerDomElement(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected) return false;
  if (element.closest("[inert], [hidden]")) return false;
  if (element instanceof HTMLTextAreaElement && element.disabled) return false;
  if (element.getAttribute("aria-disabled") === "true") return false;
  element.ownerDocument.defaultView?.focus?.();
  element.focus({ preventScroll: true });
  return element.ownerDocument.activeElement === element;
}

/**
 * 가운데 대화 스테이지 안의 입력창을 등록한다.
 * `ConversationStageComposerContext` 밖(더 월드 서랍·컴패니언·플로우 카드 서랍)에서는 아무 일도 하지 않는다.
 */
export function useRegisterStageComposer(registration: StageComposerRegistration | null): void {
  const conversationId = useContext(ConversationStageComposerContext);
  const activeServer = useOptionalActiveServerStore();
  const registrationRef = useRef(registration);
  registrationRef.current = registration;

  useLayoutEffect(() => {
    if (conversationId === null || registrationRef.current === null) return undefined;
    const bucket = resolveBucket(activeServer);
    const entry: StageComposerEntry = {
      conversationId,
      hasDraftText: () => registrationRef.current?.hasDraftText?.() ?? false,
      focus: () => registrationRef.current?.focus() ?? false,
      isFocused: () => registrationRef.current?.isFocused() ?? false,
      contains: (node) => registrationRef.current?.contains(node) ?? false,
    };
    bucket.registered = entry;

    const onPointerDown = (event: PointerEvent) => {
      if (bucket.registered !== entry) return;
      bucket.pendingFocusConversationId = null;
      cancelPendingFrame(bucket);
      const target = event.target instanceof Node ? event.target : null;
      if (target && entry.contains(target)) {
        bucket.gestureClearTimer = clearTimer(bucket.gestureClearTimer);
        bucket.gestureConversationId = null;
        return;
      }
      if (entry.isFocused()) {
        bucket.gestureClearTimer = clearTimer(bucket.gestureClearTimer);
        bucket.gestureConversationId = conversationId;
      } else {
        bucket.gestureClearTimer = clearTimer(bucket.gestureClearTimer);
        bucket.gestureConversationId = null;
      }
    };
    const onPointerEnd = () => {
      if (bucket.gestureConversationId === conversationId) {
        scheduleGestureClear(bucket);
      }
    };
    let hadFocus = entry.isFocused();
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      hadFocus = target !== null && entry.contains(target);
    };
    const onFocusOut = (event: FocusEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || !entry.contains(target)) return;
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (!next || !entry.contains(next)) hadFocus = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (bucket.registered !== entry) return;
      if (event.key === "Tab") {
        bucket.gestureClearTimer = clearTimer(bucket.gestureClearTimer);
        bucket.shortcutClearTimer = clearTimer(bucket.shortcutClearTimer);
        bucket.gestureConversationId = null;
        bucket.shortcutConversationId = null;
        return;
      }
      if ((event.metaKey || event.ctrlKey || event.altKey) && entry.isFocused()) {
        bucket.shortcutConversationId = conversationId;
        scheduleShortcutClear(bucket);
      }
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerEnd);
    document.addEventListener("pointercancel", onPointerEnd);
    document.addEventListener("click", onPointerEnd);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("keydown", onKeyDown, true);

    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerEnd);
      document.removeEventListener("pointercancel", onPointerEnd);
      document.removeEventListener("click", onPointerEnd);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("keydown", onKeyDown, true);
      if (bucket.registered === entry) {
        if (entry.isFocused() || hadFocus) {
          bucket.shortcutConversationId = conversationId;
          scheduleShortcutClear(bucket);
        }
        bucket.registered = null;
      }
    };
  }, [conversationId, activeServer]);

  // 리마운트 직후 대기 중인 포커스 복원이 이 대화 대상이면 passive 단계(inert 해제 뒤)에 소비한다.
  useEffect(() => {
    if (conversationId === null) return;
    const bucket = resolveBucket(activeServer);
    if (bucket.stageCovered || bucket.pendingFocusConversationId !== conversationId) return;
    const entry = bucket.registered;
    if (entry && entry.conversationId === conversationId && tryFocusEntry(entry)) {
      bucket.pendingFocusConversationId = null;
      cancelPendingFrame(bucket);
    }
  }, [conversationId, activeServer]);
}

/** 테스트 격리용 초기화. */
export function __resetConversationComposerFocusForTests(targetServer?: ServerStore | null): void {
  disposeBucket(resolveBucket(targetServer));
}
