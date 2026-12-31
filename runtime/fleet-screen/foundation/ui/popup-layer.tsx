/**
 * 팝업 층 닫기·계층 규칙:
 * 1. 층 주체: `<PopupPortal>`은 자기 층을 만들고, `usePopupDismiss`는 `layerId`를 넘기면 짝 포털 층에 붙고 생략하면 자기 자식 층을 새로 등록한다.
 * 2. 부모 결정: 모든 층의 부모는 감싸고 있는 `PopupScopeContext`(바깥 `PopupPortal`)이며, 등록·push 순서와 무관하게 조상은 항상 자손 아래에 정렬된다.
 * 3. Escape: 닫기 스택 최상단 층 하나만 받아 `preventDefault`/`stopPropagation`으로 삼키며, 먼저 열린 부모로 내려가지 않는다.
 * 4. 바깥 클릭: 자기 표면·닻·자손 층 밖의 클릭만 바깥으로 보며, `outsidePolicy`가 `"topmost"`면 최상단만, `"cascade"`면 바깥 조상까지 함께 닫는다.
 * 5. 공급자 없음: `PopupLayerProvider` 밖에서는 문서당 과도기 폴백 컨트롤러(`hold`/`show` no-op)로 동일 규칙을 지키고, 경고 스위치로 개발 중 드러낸다.
 */
import * as React from "react";
import { createPortal } from "react-dom";

import type { PopupLayerSlot } from "../../slots/index.js";
import { getConsoleAreaElement, getConsoleAreaRect, subscribeConsoleAreaResize } from "./console-area.js";

/**
 * 팝업이 층의 입력 수명을 어떻게 잡을지 가른다(계약 6.3, v0.21 확정).
 * - `"modal"`: 메뉴·팝오버·대화상자·시트·선택 상자·명령 팔레트 — `hold()`로 층 전체 입력을 받는다.
 * - `"passive"`: 토스트·툴팁·호버 카드·승인 미리보기 — `show()`로 층을 보이되 `pointer-events !== "none"`인 요소만 포인터 입력을 받는다.
 */
export type PopupLayerMode = "modal" | "passive";

/**
 * `PopupLayerSlot.hold()` / `show()` 호출을 이 한 군데에만 둔다.
 * - `mode === "modal"` → `slot.hold()`
 * - `mode === "passive"` → `slot.show()`
 */
function acquirePopupLayer(slot: PopupLayerSlot, mode: PopupLayerMode): () => void {
  return mode === "passive" ? slot.show() : slot.hold();
}

/* ── 다른 문서(realm) 안전 판별 및 소유 문서·창 조회 (계약 6.3 규칙 5) ──────── */

/** 서로 다른 Document(realm) 사이에서도 안전하게 Node 여부를 판별한다(`instanceof Node` 금지). */
export function isDomNode(value: unknown): value is Node {
  return typeof value === "object"
    && value !== null
    && "nodeType" in value
    && typeof (value as { readonly nodeType: unknown }).nodeType === "number";
}

/** 서로 다른 Document(realm) 사이에서도 안전하게 Element 여부를 판별한다. */
export function isDomElement(value: unknown): value is Element {
  return isDomNode(value) && value.nodeType === 1;
}

/** 서로 다른 Document(realm) 사이에서도 안전하게 HTMLElement(포커스 가능) 여부를 판별한다. */
export function isDomHTMLElement(value: unknown): value is HTMLElement {
  return isDomElement(value) && typeof (value as { readonly focus?: unknown }).focus === "function";
}

export function getOwnerDocument(node: Node | null | undefined): Document | null {
  return node?.ownerDocument ?? null;
}

export function getOwnerWindow(node: Node | null | undefined): Window | null {
  return node?.ownerDocument?.defaultView ?? null;
}

function uniqueDocuments(primary: Document | null, secondary: Document | null): readonly Document[] {
  if (primary && secondary && primary !== secondary) return [primary, secondary];
  if (primary) return [primary];
  if (secondary) return [secondary];
  return [];
}

function uniqueWindows(primary: Window | null, secondary: Window | null): readonly Window[] {
  if (primary && secondary && primary !== secondary) return [primary, secondary];
  if (primary) return [primary];
  if (secondary) return [secondary];
  return [];
}

function activeElementOf(doc: Document | null): HTMLElement | null {
  if (!doc) return null;
  const active = doc.activeElement;
  if (!isDomHTMLElement(active)) return null;
  if (active === doc.body || active === doc.documentElement) return null;
  return active;
}

function focusElementCrossDocument(target: HTMLElement | null, currentDoc: Document | null, preventScroll = true): boolean {
  if (!target || !target.isConnected) return false;
  const targetWin = getOwnerWindow(target);
  if (targetWin && targetWin !== currentDoc?.defaultView) {
    targetWin.focus?.();
  }
  target.focus({ preventScroll });
  return true;
}

/* ── 팝업 층 컨트롤러 (계층 트리 · LIFO 스택 · 모달 카운터 · passive 키보드 승격) */

const MODAL_OPEN_ATTRIBUTE = "data-modal-open";
const PASSIVE_BRIDGE_ATTRIBUTE = "data-popup-passive-bridge";

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"])',
  '[href]:not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
  '[contenteditable="true"]:not([tabindex="-1"])',
].join(", ");

function isElementVisibleForFocus(el: HTMLElement, hasLayout: boolean): boolean {
  if (el.hasAttribute("inert") || el.closest("[inert],[hidden]")) return false;
  const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
  if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  if (hasLayout && el.getClientRects().length === 0) return false;
  return true;
}

function focusablesIn(container: HTMLElement): HTMLElement[] {
  const body = container.ownerDocument?.body;
  const hasLayout = body ? body.getClientRects().length > 0 : false;
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((el) => isElementVisibleForFocus(el, hasLayout));
}

interface LayerRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly mode: PopupLayerMode;
  readonly blocking: boolean;
  readonly interactive: boolean;
}

interface PassiveElevationState {
  readonly layerId: string;
  readonly releaseHold: () => void;
  readonly popDismiss: () => void;
  readonly returnFocusTo: HTMLElement | null;
}

export interface EnterPassiveLayerOptions {
  /** 진입할 첫/마지막 포커스 가능 요소 방향. 기본값 `"first"`. */
  readonly edge?: "first" | "last";
  /** 특정 passive 층을 지정할 때 사용. 생략하면 등록된 interactive passive 층 중 첫/마지막을 고른다. */
  readonly layerId?: string;
  /** 빠져나올 때 되돌릴 화면 문서 요소. 생략하면 현재 화면 문서의 `activeElement`. */
  readonly returnFocusTo?: HTMLElement | null;
}

export interface ExitPassiveLayerOptions {
  /** 화면 문서로 포커스를 되돌릴지. 기본값 true. */
  readonly restoreFocus?: boolean;
  /** `Tab`으로 끝을 넘어 나올 때(`"after"`)와 `Shift+Tab`/`Escape`로 돌아갈 때(`"before"`). */
  readonly direction?: "before" | "after";
}

export interface PopupLayerController {
  readonly slot: PopupLayerSlot;
  readonly screenDocument: Document | null;
  registerLayer(record: LayerRecord): () => void;
  setLayerElement(id: string, element: HTMLElement | null): void;
  pushDismissLayer(id: string, onForceDismiss?: () => void): () => void;
  dismissAllLayers(): void;
  isTopmostDismissLayer(id: string): boolean;
  hasDescendantDismissLayer(id: string): boolean;
  hasForeignBlockingModalAbove(id: string): boolean;
  /** `id`의 엄격한 자손 팝업 층(예: 대화상자 위 Select, 메뉴 안 하위 메뉴) 안에 `target`이 있는지 판정한다. */
  isInsideDescendantLayer(id: string, target: Node): boolean;
  isInsideAnyInteractivePassiveLayer(target: Node): boolean;
  getModalCount(): number;
  subscribeModalCount(listener: () => void): () => void;
  hasInteractivePassiveLayer(): boolean;
  subscribeInteractivePassive(listener: () => void): () => void;
  isPassiveElevated(): boolean;
  subscribePassiveElevation(listener: () => void): () => void;
  /**
   * 키보드로 `show()` 팝업에 진입한다: 임시 `hold()`로 승격해 팝업 층이 키보드 포커스를
   * 받을 수 있게 만들고, 내부 첫/마지막 상호작용 요소로 포커스를 옮긴다.
   */
  enterPassiveLayer(options?: EnterPassiveLayerOptions): boolean;
  /** 여러 interactive passive 층(예: 승인 미리보기 + 토스트) 사이를 Tab으로 이어 이동한다. */
  stepAcrossPassiveLayers(currentLayerId: string, direction: "prev" | "next"): boolean;
  /** 이미 키보드 포커스가 들어온 interactive passive 층을 `hold()`로 승격(멱등)한다. */
  elevatePassiveLayer(layerId: string, returnFocusTo?: HTMLElement | null): void;
  /** 임시 `hold()`를 풀어 `show()`로 내리고, 요청 시 화면 문서로 포커스를 되돌린다. */
  exitPassiveLayer(options?: ExitPassiveLayerOptions): void;
  /** 직전에 bridge에서 복귀하는 틱 동안 Tab 감시 요소의 재진입을 막는다. */
  consumeBridgeReturnSuppression(): boolean;
  getPopupDocument(): Document | null;
}

/**
 * `mountScreen(root, slots)`마다 하나씩 만드는 팝업 층 컨트롤러.
 * 모듈 전역 상태를 쓰지 않으므로 테스트·다중 마운트에서도 서로 간섭하지 않는다.
 */
export function createPopupLayerController(
  slot: PopupLayerSlot,
  screenDocument: Document | null,
): PopupLayerController {
  const layers = new Map<string, LayerRecord>();
  // React ref 콜백은 useLayoutEffect(registerLayer)보다 먼저 호출되므로 DOM 요소 맵은 별도로 관리한다.
  const layerElements = new Map<string, HTMLElement>();
  const dismissStack: string[] = [];
  const dismissCallbacks = new Map<string, () => void>();
  const blockingModals = new Set<string>();
  const modalListeners = new Set<() => void>();
  const passiveListeners = new Set<() => void>();
  const elevationListeners = new Set<() => void>();

  let passiveElevation: PassiveElevationState | null = null;
  let suppressBridgeFocus = false;

  const emitAll = (listeners: ReadonlySet<() => void>) => {
    for (const listener of listeners) listener();
  };

  const syncModalAttribute = () => {
    const html = screenDocument?.documentElement;
    if (html) html.toggleAttribute(MODAL_OPEN_ATTRIBUTE, blockingModals.size > 0);
    emitAll(modalListeners);
  };

  const isDescendant = (ancestorId: string, candidateId: string): boolean => {
    let cursor = layers.get(candidateId)?.parentId ?? null;
    let guard = layers.size + 1;
    while (cursor !== null && guard-- > 0) {
      if (cursor === ancestorId) return true;
      cursor = layers.get(cursor)?.parentId ?? null;
    }
    return false;
  };

  const repairDismissAncestry = (): void => {
    // React의 useLayoutEffect는 자식→부모 순으로 돌고, registerLayer와 pushDismissLayer의
    // 순서도 조합마다 달라질 수 있다. 어떤 순서로 등록·push되든 모든 조상-자손 쌍에서
    // 조상이 자손보다 아래(앞쪽 인덱스)에 오도록 보정하며, 무관한 형제 간 push 순서는 유지한다.
    let moved = true;
    let guard = dismissStack.length * dismissStack.length + 1;
    while (moved && guard-- > 0) {
      moved = false;
      for (let i = 0; i < dismissStack.length; i += 1) {
        const id = dismissStack[i];
        if (id === undefined) continue;
        let earliestDescendant = -1;
        for (let j = 0; j < i; j += 1) {
          const earlier = dismissStack[j];
          if (earlier !== undefined && isDescendant(id, earlier)) {
            earliestDescendant = j;
            break;
          }
        }
        if (earliestDescendant >= 0) {
          dismissStack.splice(i, 1);
          dismissStack.splice(earliestDescendant, 0, id);
          moved = true;
          break;
        }
      }
    }
  };

  const pushDismiss = (id: string, onForceDismiss?: () => void): (() => void) => {
    const existing = dismissStack.indexOf(id);
    if (existing >= 0) dismissStack.splice(existing, 1);
    dismissStack.push(id);
    if (onForceDismiss) dismissCallbacks.set(id, onForceDismiss);
    repairDismissAncestry();
    return () => {
      const idx = dismissStack.indexOf(id);
      if (idx >= 0) dismissStack.splice(idx, 1);
      if (onForceDismiss && dismissCallbacks.get(id) === onForceDismiss) {
        dismissCallbacks.delete(id);
      }
    };
  };

  const dismissAllLayers = (): void => {
    releasePassiveElevation({ restoreFocus: false });
    const snapshot = [...dismissStack].reverse();
    for (const id of snapshot) {
      const callback = dismissCallbacks.get(id);
      if (!callback) continue;
      try {
        callback();
      } catch {
        /* ignore individual popup dismiss errors */
      }
    }
  };

  const interactivePassiveLayers = (): LayerRecord[] => {
    const result: LayerRecord[] = [];
    for (const record of layers.values()) {
      if (record.mode === "passive" && record.interactive) result.push(record);
    }
    return result;
  };

  const hasAnyModalLayer = (): boolean => {
    for (const record of layers.values()) {
      if (record.mode === "modal") return true;
    }
    return false;
  };

  const findScreenReturnTarget = (
    preferred: HTMLElement | null,
    direction: "before" | "after",
  ): HTMLElement | null => {
    if (direction === "before" && preferred && preferred.isConnected && !preferred.hasAttribute(PASSIVE_BRIDGE_ATTRIBUTE)) {
      return preferred;
    }
    const body = screenDocument?.body;
    if (!body) return preferred;
    const nodes = focusablesIn(body).filter((el) => !el.hasAttribute(PASSIVE_BRIDGE_ATTRIBUTE));
    if (nodes.length === 0) return preferred;
    return direction === "after" ? (nodes[0] ?? null) : (nodes[nodes.length - 1] ?? null);
  };

  const releasePassiveElevation = (options: ExitPassiveLayerOptions = {}): void => {
    const current = passiveElevation;
    if (!current) return;
    passiveElevation = null;
    current.popDismiss();
    current.releaseHold();
    emitAll(elevationListeners);

    const { restoreFocus = true, direction = "before" } = options;
    if (!restoreFocus) return;
    // passive 단추(예: 승인 미리보기 "열기")가 곧바로 modal 팝업을 열었으면 그 모달의 포커스를 뺏지 않는다.
    if (hasAnyModalLayer()) return;

    const popupDoc = slot.root.get()?.ownerDocument ?? null;
    const target = findScreenReturnTarget(current.returnFocusTo, direction);
    if (target) {
      suppressBridgeFocus = true;
      try {
        focusElementCrossDocument(target, popupDoc, true);
      } finally {
        suppressBridgeFocus = false;
      }
    }
  };

  const elevatePassive = (layerId: string, returnFocusTo: HTMLElement | null): void => {
    if (passiveElevation) {
      if (passiveElevation.layerId === layerId) return;
      // 다른 interactive passive 층으로 옮겨 갈 때도 hold()를 끊지 않고 새 층으로 넘긴다.
      const prev = passiveElevation;
      const releaseHold = acquirePopupLayer(slot, "modal");
      const popDismiss = pushDismiss(layerId);
      passiveElevation = {
        layerId,
        releaseHold,
        popDismiss,
        returnFocusTo: prev.returnFocusTo ?? returnFocusTo,
      };
      prev.popDismiss();
      prev.releaseHold();
      emitAll(elevationListeners);
      return;
    }
    const releaseHold = acquirePopupLayer(slot, "modal");
    const popDismiss = pushDismiss(layerId);
    passiveElevation = { layerId, releaseHold, popDismiss, returnFocusTo };
    emitAll(elevationListeners);
  };

  return {
    slot,
    screenDocument,
    registerLayer(record) {
      layers.set(record.id, record);
      repairDismissAncestry();
      if (record.blocking) {
        blockingModals.add(record.id);
        syncModalAttribute();
      }
      if (record.mode === "passive" && record.interactive) {
        emitAll(passiveListeners);
      }
      return () => {
        const wasElevated = passiveElevation?.layerId === record.id;
        layers.delete(record.id);
        const idx = dismissStack.indexOf(record.id);
        if (idx >= 0) dismissStack.splice(idx, 1);
        dismissCallbacks.delete(record.id);
        if (blockingModals.delete(record.id)) {
          syncModalAttribute();
        }
        if (wasElevated) {
          // 토스트가 자동 만료되거나 "되돌리기" 실행으로 닫히면 hold()를 즉시 반납하고 포커스를 되돌린다.
          releasePassiveElevation({ restoreFocus: true, direction: "before" });
        }
        if (record.mode === "passive" && record.interactive) {
          emitAll(passiveListeners);
        }
      };
    },
    setLayerElement(id, element) {
      if (element) layerElements.set(id, element);
      else layerElements.delete(id);
    },
    pushDismissLayer: pushDismiss,
    dismissAllLayers,
    isTopmostDismissLayer(id) {
      return dismissStack.length > 0 && dismissStack[dismissStack.length - 1] === id;
    },
    hasDescendantDismissLayer(id) {
      const pos = dismissStack.indexOf(id);
      const start = pos >= 0 ? pos + 1 : 0;
      for (let i = start; i < dismissStack.length; i += 1) {
        const candidate = dismissStack[i];
        if (candidate !== undefined && isDescendant(id, candidate)) return true;
      }
      return false;
    },
    hasForeignBlockingModalAbove(id) {
      const pos = dismissStack.indexOf(id);
      for (const modalId of blockingModals) {
        if (modalId === id || isDescendant(id, modalId)) continue;
        const modalPos = dismissStack.indexOf(modalId);
        if (pos < 0 || modalPos > pos) return true;
      }
      return false;
    },
    isInsideDescendantLayer(id, target) {
      for (const record of layers.values()) {
        if (!isDescendant(id, record.id)) continue;
        if (layerElements.get(record.id)?.contains(target)) return true;
      }
      return false;
    },
    isInsideAnyInteractivePassiveLayer(target) {
      for (const record of layers.values()) {
        if (record.mode !== "passive" || !record.interactive) continue;
        if (layerElements.get(record.id)?.contains(target)) return true;
      }
      return false;
    },
    getModalCount() {
      return blockingModals.size;
    },
    subscribeModalCount(listener) {
      modalListeners.add(listener);
      return () => { modalListeners.delete(listener); };
    },
    hasInteractivePassiveLayer() {
      return interactivePassiveLayers().length > 0;
    },
    subscribeInteractivePassive(listener) {
      passiveListeners.add(listener);
      return () => { passiveListeners.delete(listener); };
    },
    isPassiveElevated() {
      return passiveElevation !== null;
    },
    subscribePassiveElevation(listener) {
      elevationListeners.add(listener);
      return () => { elevationListeners.delete(listener); };
    },
    enterPassiveLayer(options = {}) {
      const { edge = "first", layerId, returnFocusTo } = options;
      const candidates = layerId
        ? interactivePassiveLayers().filter((item) => item.id === layerId)
        : interactivePassiveLayers();
      const ordered = edge === "last" ? [...candidates].reverse() : candidates;

      for (const record of ordered) {
        const element = layerElements.get(record.id);
        if (!element) continue;
        const nodes = focusablesIn(element);
        const target = edge === "last" ? nodes[nodes.length - 1] : nodes[0];
        if (!target) continue;
        const opener = returnFocusTo !== undefined ? returnFocusTo : activeElementOf(screenDocument);
        elevatePassive(record.id, opener);
        focusElementCrossDocument(target, screenDocument, true);
        return true;
      }
      return false;
    },
    stepAcrossPassiveLayers(currentLayerId, direction) {
      const list = interactivePassiveLayers();
      const index = list.findIndex((item) => item.id === currentLayerId);
      if (index < 0) return false;
      const step = direction === "next" ? 1 : -1;
      for (let i = index + step; i >= 0 && i < list.length; i += step) {
        const candidate = list[i];
        const element = candidate ? layerElements.get(candidate.id) : undefined;
        if (!candidate || !element) continue;
        const nodes = focusablesIn(element);
        const target = direction === "next" ? nodes[0] : nodes[nodes.length - 1];
        if (!target) continue;
        elevatePassive(candidate.id, passiveElevation?.returnFocusTo ?? null);
        target.focus({ preventScroll: true });
        return true;
      }
      return false;
    },
    elevatePassiveLayer(layerId, returnFocusTo = null) {
      const record = layers.get(layerId);
      if (!record || record.mode !== "passive" || !record.interactive) return;
      elevatePassive(layerId, returnFocusTo);
    },
    exitPassiveLayer: releasePassiveElevation,
    consumeBridgeReturnSuppression() {
      return suppressBridgeFocus;
    },
    getPopupDocument() {
      return slot.root.get()?.ownerDocument ?? null;
    },
  };
}

/**
 * 웹·단위 테스트용 인라인 슬롯 생성기(같은 문서의 요소를 포털 대상으로 삼고 `hold`/`show`는 no-op).
 */
export function createInlinePopupLayerSlot(container: HTMLElement): PopupLayerSlot {
  return {
    root: {
      get: () => container,
      subscribe: () => () => undefined,
    },
    hold: () => () => undefined,
    show: () => () => undefined,
  };
}

/* ── React Context · Provider · Passive Tab Bridge ──────────────────────── */

/**
 * `PopupLayerProvider` 자체가 마운트되지 않은 상태(구 부팅 경로)와
 * Provider가 `slot={null}`을 명시적으로 넘긴 상태를 구분하기 위한 표식.
 * - Provider 있음 + `slot === null` 또는 `root === null` → 계약 6.3 그대로 아무것도 그리지 않고 수명도 잡지 않음.
 * - Provider 없음(`UNPROVIDED`, `mountScreen` 도입 전 과도기) → 문서 안 `document.body`로 안전하게 폴백.
 */
const UNPROVIDED_POPUP_LAYER = Symbol("PopupLayerUnprovided");
type PopupLayerContextValue = PopupLayerController | null | typeof UNPROVIDED_POPUP_LAYER;

const PopupLayerContext = React.createContext<PopupLayerContextValue>(UNPROVIDED_POPUP_LAYER);
const PopupScopeContext = React.createContext<string | null>(null);

/**
 * [과도기 폴백 — 최종 정리 임무에서 제거 예정]
 * 얇은 경로(`mountScreen`)가 `PopupLayerProvider`를 꽂기 전(구 부팅 경로)에도
 * 문서당 하나의 기본 컨트롤러(`hold`/`show` no-op)로 LIFO 닫기·자손 포함 판정·
 * `<html data-modal-open>` 동기화를 동일하게 유지한다.
 * `<PopupLayerProvider slot={null}>`처럼 공급자가 명시적으로 `null` 슬롯을 준 경우에는
 * 계약 6.3에 따라 이 폴백을 쓰지 않는다.
 */
const fallbackControllersByDoc = new WeakMap<Document, PopupLayerController>();
const activeControllersByDoc = new WeakMap<Document, PopupLayerController | null>();
let imperativeLayerSeq = 0;
let fallbackWarningEnabled = false;
let warnedFallbackDocs = new WeakSet<Document>();

const POPUP_LAYER_FALLBACK_WARNING =
  "[popup-layer] PopupLayerProvider 없이 팝업이 열렸다. 얇은 경로(mountScreen) 아래에서는 ScreenPopupLayerProvider 안에서 열어야 한다.";

/**
 * `PopupLayerProvider` 없이 팝업이 열릴 때 개발 중 경고를 낼지 켜거나 끈다.
 * - 얇은 경로(`mountScreen`) 도입 전에는 기본 `false`.
 * - 도입 뒤 개발 빌드에서 `true`로 켜면 문서당 한 번 `console.warn`을 낸다.
 */
export function setPopupLayerFallbackWarning(enabled: boolean): void {
  fallbackWarningEnabled = enabled;
  warnedFallbackDocs = new WeakSet<Document>();
}

function getOrCreateFallbackController(doc: Document | null): PopupLayerController | null {
  if (!doc) return null;
  let controller = fallbackControllersByDoc.get(doc);
  if (!controller) {
    const slot: PopupLayerSlot = {
      root: {
        get: () => doc.body ?? null,
        subscribe: () => () => undefined,
      },
      hold: () => () => undefined,
      show: () => () => undefined,
    };
    controller = createPopupLayerController(slot, doc);
    fallbackControllersByDoc.set(doc, controller);
  }
  return controller;
}

function warnIfUnprovidedFallback(doc: Document | null): void {
  if (!fallbackWarningEnabled || !doc) return;
  if (warnedFallbackDocs.has(doc)) return;
  warnedFallbackDocs.add(doc);
  console.warn(POPUP_LAYER_FALLBACK_WARNING);
}

const useIsoLayoutEffect = typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

export interface PopupLayerProviderProps {
  /** 팝업 층 슬롯. `null`이면 팝업을 그리지 않고 수명도 잡지 않는다(슬롯 준비 전·미제공 환경). */
  readonly slot: PopupLayerSlot | null;
  /** `mountScreen(root, slots)`가 받은 화면 루트. `data-modal-open`을 달 메인 문서의 기준이다. */
  readonly screenRoot?: HTMLElement | null;
  /** 모달 열림 수 변화 시 외부 어댑터(`modal-open-marker.ts`, `global-shortcuts.ts`)와 동기화할 때 사용. */
  readonly onController?: (controller: PopupLayerController | null) => void;
  readonly children: React.ReactNode;
}

const VISUALLY_HIDDEN_BRIDGE_STYLE: React.CSSProperties = {
  position: "fixed",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
  pointerEvents: "none",
};

/**
 * 화면 문서의 Tab 순서 끝에 서는 감시 요소(Desktop 등 팝업 층이 별도 문서일 때만 마운트).
 * - 웹(`popupDoc === screenDoc`)에서는 `popups.root` 자체가 문서 끝 Tab 순서에 있으므로
 *   이 감시 요소를 그리지 않아 여분의 Tab 정지점이 생기지 않는다.
 * - Desktop(`popupDoc !== screenDoc`)에서는 사용자가 Tab으로 화면 끝을 넘어가려 할 때 이 요소가
 *   포커스를 받아 `show()` 팝업을 임시 `hold()`로 승격하고 토스트 "되돌리기"·승인 미리보기 단추로
 *   포커스를 건넨다.
 */
function PassivePopupTabBridge({ controller }: { readonly controller: PopupLayerController }): React.ReactElement | null {
  const root = usePopupRoot();
  const modalOpen = usePopupModalOpen();
  const hasInteractivePassive = React.useSyncExternalStore(
    React.useCallback((listener: () => void) => controller.subscribeInteractivePassive(listener), [controller]),
    React.useCallback(() => controller.hasInteractivePassiveLayer(), [controller]),
    () => false,
  );

  const popupDoc = root?.ownerDocument ?? null;
  const screenDoc = controller.screenDocument;
  const isCrossDocument = popupDoc !== null && screenDoc !== null && popupDoc !== screenDoc;

  if (!isCrossDocument || !hasInteractivePassive || modalOpen) return null;

  return (
    <span
      tabIndex={0}
      aria-hidden="true"
      data-popup-passive-bridge=""
      style={VISUALLY_HIDDEN_BRIDGE_STYLE}
      onFocus={(event) => {
        if (controller.consumeBridgeReturnSuppression()) return;
        const related = isDomHTMLElement(event.relatedTarget) ? event.relatedTarget : null;
        const entered = controller.enterPassiveLayer({ edge: "first", returnFocusTo: related });
        if (!entered && related && related.isConnected) {
          related.focus({ preventScroll: true });
        }
      }}
    />
  );
}

export function PopupLayerProvider({
  slot,
  screenRoot,
  onController,
  children,
}: PopupLayerProviderProps): React.ReactElement {
  const screenDocument = screenRoot?.ownerDocument
    ?? (typeof document !== "undefined" ? document : null);

  const controller = React.useMemo(
    () => (slot ? createPopupLayerController(slot, screenDocument) : null),
    [slot, screenDocument],
  );

  useIsoLayoutEffect(() => {
    if (!screenDocument) return undefined;
    activeControllersByDoc.set(screenDocument, controller);
    return () => {
      if (activeControllersByDoc.get(screenDocument) === controller) {
        activeControllersByDoc.delete(screenDocument);
      }
    };
  }, [controller, screenDocument]);

  React.useEffect(() => {
    onController?.(controller);
    return () => {
      controller?.exitPassiveLayer({ restoreFocus: false });
      onController?.(null);
      screenDocument?.documentElement.removeAttribute(MODAL_OPEN_ATTRIBUTE);
    };
  }, [controller, onController, screenDocument]);

  return (
    <PopupLayerContext.Provider value={controller}>
      {children}
      {controller ? <PassivePopupTabBridge controller={controller} /> : null}
    </PopupLayerContext.Provider>
  );
}

function resolveController(ctx: PopupLayerContextValue): PopupLayerController | null {
  if (ctx === UNPROVIDED_POPUP_LAYER) {
    return getOrCreateFallbackController(typeof document !== "undefined" ? document : null);
  }
  return ctx;
}

export function usePopupLayer(): PopupLayerController | null {
  return resolveController(React.useContext(PopupLayerContext));
}

export function usePopupRoot(): HTMLElement | null {
  const controller = resolveController(React.useContext(PopupLayerContext));
  const subscribe = React.useCallback(
    (listener: () => void) => controller?.slot.root.subscribe(listener) ?? (() => undefined),
    [controller],
  );
  const getSnapshot = React.useCallback(
    () => controller?.slot.root.get() ?? null,
    [controller],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot, () => null);
}

/**
 * 팝업 뿌리 안에서 실제로 그려진 요소들. `<PopupPortal>`의 래퍼는 `display: contents`라 재면 언제나 0이므로 그 안의 것을 돌려준다.
 * 팝업이 차지한 자리를 재는 곳은 뿌리의 `children` 대신 이것을 쓴다.
 */
export function popupSurfaces(root: Element | null): Element[] {
  return [...root?.querySelectorAll(":scope > :not(.fc-popup-slot), :scope > .fc-popup-slot > *") ?? []];
}

/** 현재 차단형 모달(`blocking: true`)이 하나 이상 열려 있는지 구독한다. */
export function usePopupModalOpen(): boolean {
  const controller = resolveController(React.useContext(PopupLayerContext));
  const subscribe = React.useCallback(
    (listener: () => void) => controller?.subscribeModalCount(listener) ?? (() => undefined),
    [controller],
  );
  const getSnapshot = React.useCallback(
    () => (controller?.getModalCount() ?? 0) > 0,
    [controller],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** 같은 컴포넌트 안에서 `<PopupPortal>`과 `usePopupDismiss`/`usePopupFocus`를 함께 쓸 때 식별자를 공유한다. */
export function usePopupLayerId(): string {
  return React.useId();
}

export interface ImperativePopupLayerOptions {
  readonly document?: Document | null;
  readonly mode: PopupLayerMode;
  readonly blocking?: boolean;
  readonly onForceDismiss?: () => void;
}

export interface ImperativePopupLayerHandle {
  readonly id: string;
  readonly root: HTMLElement | null;
  readonly setElement: (element: HTMLElement | null) => void;
  readonly isTopmost: () => boolean;
  readonly release: () => void;
}

/**
 * React 컴포넌트가 아닌 명령형 오버레이(예: 마크다운 다이어그램 라이트박스)를
 * 현재 문서의 `PopupLayerController`에 등록해 Console 영역 포털·LIFO Esc·`dismissAllLayers`를 함께 따른다.
 */
export function mountImperativePopupLayer({
  document: targetDocument,
  mode,
  blocking = false,
  onForceDismiss,
}: ImperativePopupLayerOptions): ImperativePopupLayerHandle {
  const doc = targetDocument ?? (typeof document !== "undefined" ? document : null);
  const id = `imperative-popup-${++imperativeLayerSeq}`;
  const controller = doc
    ? (activeControllersByDoc.has(doc) ? activeControllersByDoc.get(doc) ?? null : getOrCreateFallbackController(doc))
    : null;
  const root = controller?.slot.root.get() ?? null;
  if (!controller || !root) {
    return {
      id,
      root: null,
      setElement: () => undefined,
      isTopmost: () => false,
      release: () => undefined,
    };
  }
  const unregister = controller.registerLayer({
    id,
    parentId: null,
    mode,
    blocking: mode === "modal" && blocking,
    interactive: false,
  });
  const releaseSlot = acquirePopupLayer(controller.slot, mode);
  const popDismiss = controller.pushDismissLayer(id, onForceDismiss);
  let released = false;
  return {
    id,
    root,
    setElement(element) {
      if (!released) controller.setLayerElement(id, element);
    },
    isTopmost() {
      return !released && controller.isTopmostDismissLayer(id);
    },
    release() {
      if (released) return;
      released = true;
      popDismiss();
      controller.setLayerElement(id, null);
      releaseSlot();
      unregister();
    },
  };
}

/* ── PopupPortal ─────────────────────────────────────────────────────────── */

export interface PopupPortalProps {
  /** false이면 포털을 그리지 않고 `hold()`/`show()`도 잡지 않는다. 기본값 true. */
  readonly open?: boolean;
  /** `"modal"` → `hold()`, `"passive"` → `show()`. */
  readonly mode: PopupLayerMode;
  /**
   * `aria-modal="true"` 차단형 대화상자·시트 여부(`mode="modal"` 전용).
   * true이면 모달 열림 카운터를 올려 메인 문서의 `<html data-modal-open>`을 동기화한다.
   */
  readonly blocking?: boolean;
  /**
   * `mode="passive"` 전용: 내부에 단추 등 상호작용·키보드 접근 대상이 있는지.
   * - `false`(기본값, 툴팁·호버 카드·단순 상태 알림): `pointer-events: none`을 내려 포인터 입력을 아래로 통과시키고, 키보드 진입 대상에서 제외한다.
   * - `true`(토스트·승인 미리보기): `pointer-events: auto`를 내려 단추가 클릭을 받게 하고(컨테이너 여백은 각자 `pointer-events: none`),
   *   키보드로 진입할 때 `show()` → `hold()`로 임시 승격했다가 빠져나가면 다시 `show()`로 내린다.
   */
  readonly interactive?: boolean;
  /** `mode="passive"` + `interactive`에서 키보드 진입 중 `Escape`를 눌렀을 때 추가로 실행할 정리 동작. */
  readonly onPassiveEscape?: () => void;
  /** 같은 컴포넌트 안에서 `usePopupDismiss`/`usePopupFocus`와 층 식별자를 공유할 때 지정(`usePopupLayerId()`). */
  readonly layerId?: string;
  readonly children: React.ReactNode;
}

/**
 * 계약 6.3의 단일 포털 관문.
 * 1. `PopupLayerProvider` 안에서 `slot` 또는 `popups.root`가 `null`이면 아무것도 그리지 않고 수명(`hold`/`show`)도 잡지 않는다.
 * 2. `PopupLayerProvider`가 아직 없는 구 부팅 경로에서는 문서 안 `document.body`로 폴백한다.
 * 3. `mode`에 따라 `acquirePopupLayer` 한 곳에서만 `hold()` 또는 `show()`를 열고 닫는다.
 * 4. `root`가 `pointer-events: none`이어도 `mode="modal"` 및 `interactive` passive 자식이
 *    입력을 받을 수 있도록 `display: contents` 래퍼에서 `pointer-events`를 명시적으로 갈라 준다.
 * 5. `mode="passive"` + `interactive` 팝업에 키보드 포커스가 들어오면 `show()` → `hold()`로
 *    임시 승격하고, 포커스가 떠나거나 `Tab`/`Escape`로 빠져나가면 즉시 `show()`로 되돌린다.
 */
export function PopupPortal({
  open = true,
  mode,
  blocking = false,
  interactive = false,
  onPassiveEscape,
  layerId: explicitLayerId,
  children,
}: PopupPortalProps): React.ReactElement | null {
  const ctx = React.useContext(PopupLayerContext);
  const isUnprovided = ctx === UNPROVIDED_POPUP_LAYER;
  const controller = resolveController(ctx);
  const parentId = React.useContext(PopupScopeContext);
  const generatedId = React.useId();
  const layerId = explicitLayerId ?? generatedId;
  const root = usePopupRoot();
  const slotRef = React.useRef<HTMLDivElement | null>(null);
  const onPassiveEscapeRef = React.useRef(onPassiveEscape);
  onPassiveEscapeRef.current = onPassiveEscape;

  const isInteractivePassive = mode === "passive" && interactive;
  const active = open && root !== null && controller !== null;

  useIsoLayoutEffect(() => {
    if (!active || !controller) return undefined;
    if (isUnprovided) warnIfUnprovidedFallback(controller.screenDocument);
    const unregister = controller.registerLayer({
      id: layerId,
      parentId,
      mode,
      blocking: mode === "modal" && blocking,
      interactive: isInteractivePassive,
    });
    const release = acquirePopupLayer(controller.slot, mode);
    return () => {
      release();
      unregister();
    };
  }, [active, blocking, controller, isInteractivePassive, isUnprovided, layerId, mode, parentId]);

  // `mode="passive"` + `interactive`: 키보드 승격 중의 경계 Tab·Escape·포커스 이탈을 공용 층 한 곳에서 다룬다.
  React.useEffect(() => {
    if (!active || !controller || !isInteractivePassive || !root) return undefined;
    const popupDoc = root.ownerDocument;
    const screenDoc = controller.screenDocument;
    const isCrossDocument = screenDoc !== null && popupDoc !== screenDoc;
    const popupWin = popupDoc.defaultView;

    const handleFocusIn = (event: FocusEvent) => {
      const container = slotRef.current;
      if (!container || !isDomNode(event.target) || !container.contains(event.target)) return;
      // 계약 6.3 규칙 4: 포인터 클릭은 `show()` 팝업을 `hold()`로 올리지 않는다.
      // 별도 문서(Desktop)에서는 PassivePopupTabBridge 또는 `enterPassiveLayer()`가 이미 승격한 상태에서만 포커스가 들어온다.
      // 같은 문서(웹)에서는 `:focus-visible`(키보드 Tab 진입)일 때만 승격 상태를 동기화한다(웹 `hold`는 no-op).
      if (isCrossDocument) return;
      if (isDomElement(event.target)) {
        let focusVisible = false;
        try { focusVisible = event.target.matches(":focus-visible"); } catch { focusVisible = false; }
        if (!focusVisible) return;
      }
      const related = isDomHTMLElement(event.relatedTarget) && !container.contains(event.relatedTarget)
        ? event.relatedTarget
        : null;
      controller.elevatePassiveLayer(layerId, related);
    };

    const handleFocusOut = (event: FocusEvent) => {
      if (!controller.isPassiveElevated()) return;
      const container = slotRef.current;
      if (!container || !isDomNode(event.target) || !container.contains(event.target)) return;
      const next = event.relatedTarget;
      if (isDomNode(next) && controller.isInsideAnyInteractivePassiveLayer(next)) return;
      // 클릭으로 모달이 열렸거나 다른 창/화면 문서로 나간 경우 — 모달이 떴으면 포커스를 뺏지 않고 hold만 반납한다.
      controller.exitPassiveLayer({ restoreFocus: false });
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!controller.isPassiveElevated() || !controller.isTopmostDismissLayer(layerId)) return;
      const container = slotRef.current;
      if (!container) return;

      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        onPassiveEscapeRef.current?.();
        controller.exitPassiveLayer({ restoreFocus: true, direction: "before" });
        return;
      }

      if (event.key === "Tab" && !event.defaultPrevented && isCrossDocument) {
        const nodes = focusablesIn(container);
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const current = popupDoc.activeElement;
        if (!first || !last) {
          event.preventDefault();
          if (!controller.stepAcrossPassiveLayers(layerId, event.shiftKey ? "prev" : "next")) {
            controller.exitPassiveLayer({ restoreFocus: true, direction: event.shiftKey ? "before" : "after" });
          }
          return;
        }
        if (event.shiftKey && current === first) {
          event.preventDefault();
          if (!controller.stepAcrossPassiveLayers(layerId, "prev")) {
            controller.exitPassiveLayer({ restoreFocus: true, direction: "before" });
          }
        } else if (!event.shiftKey && current === last) {
          event.preventDefault();
          if (!controller.stepAcrossPassiveLayers(layerId, "next")) {
            controller.exitPassiveLayer({ restoreFocus: true, direction: "after" });
          }
        }
      }
    };

    const handleWindowBlur = () => {
      if (!controller.isPassiveElevated()) return;
      controller.exitPassiveLayer({ restoreFocus: false });
    };

    popupDoc.addEventListener("focusin", handleFocusIn, true);
    popupDoc.addEventListener("focusout", handleFocusOut, true);
    popupDoc.addEventListener("keydown", handleKeyDown, true);
    popupWin?.addEventListener("blur", handleWindowBlur);
    return () => {
      popupDoc.removeEventListener("focusin", handleFocusIn, true);
      popupDoc.removeEventListener("focusout", handleFocusOut, true);
      popupDoc.removeEventListener("keydown", handleKeyDown, true);
      popupWin?.removeEventListener("blur", handleWindowBlur);
    };
  }, [active, controller, isInteractivePassive, layerId, root]);

  const setSlotRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      slotRef.current = node;
      controller?.setLayerElement(layerId, node);
    },
    [controller, layerId],
  );

  if (!active || !root) return null;

  const slotStyle: React.CSSProperties = {
    display: "contents",
    pointerEvents: mode === "modal" || isInteractivePassive ? "auto" : "none",
  };

  // `display: contents`로 고정 위치·스크림 CSS 레이아웃에 영향을 주지 않으면서
  // DOM 트리 포함 판정(`element.contains(target)`), `pointer-events` 상속 경계,
  // 중첩 팝업 여부(`data-popup-nested`)를 함께 제어한다.
  return createPortal(
    <PopupScopeContext.Provider value={layerId}>
      <div
        ref={setSlotRef}
        className="fc-popup-slot"
        data-popup-mode={mode}
        data-popup-interactive={isInteractivePassive ? "true" : undefined}
        data-popup-blocking={mode === "modal" && blocking ? "true" : undefined}
        data-popup-nested={parentId !== null ? "true" : undefined}
        style={slotStyle}
      >
        {children}
      </div>
    </PopupScopeContext.Provider>,
    root,
  );
}

/* ── 바깥 누름 · Esc · 창 이탈 닫기 훅 ────────────────────────────────────── */

export type PopupDismissReason = "outside" | "escape" | "blur" | "resize" | "scroll";

export interface UsePopupDismissOptions {
  readonly open: boolean;
  /** 팝업 표면 요소(반드시 `PopupPortal` 내부 또는 소유 요소). */
  readonly surfaceRef: React.RefObject<HTMLElement | null>;
  /** 트리거 등 바깥 클릭으로 치지 않을 요소들(메인 문서에 있어도 무관). */
  readonly anchorRefs?: readonly React.RefObject<HTMLElement | null>[];
  readonly onDismiss: (reason: PopupDismissReason, event?: Event) => void;
  readonly dismissOnOutsidePointer?: boolean;
  readonly dismissOnEscape?: boolean;
  readonly dismissOnBlur?: boolean;
  readonly dismissOnResize?: boolean;
  /** true이면 스크롤 이벤트 시 닫는다(함수를 넘기면 true를 반환할 때만 닫음). */
  readonly dismissOnScroll?: boolean | ((event: Event) => boolean);
  /**
   * 바깥 클릭이 어느 범위까지 닫을지.
   * - `"topmost"`: 최상단 층만 닫는다(대화상자 위 Select가 열렸을 때 스크림 클릭이 Select만 먼저 닫게 함).
   * - `"cascade"`: 자기·자손·닻 밖이면 함께 닫는다(메뉴+하위 메뉴가 열렸을 때 빈 화면 클릭으로 한 번에 닫힘).
   */
  readonly outsidePolicy?: "topmost" | "cascade";
  /** false이면 Esc·바깥 클릭 모두 무시(예: `ConfirmDialog`의 `busy` 상태). */
  readonly enabled?: boolean;
  /**
   * 같은 컴포넌트 안에서 `<PopupPortal layerId={id}>`와 짝으로 쓸 때만 넘기는 층 식별자.
   * 생략하면 `PopupScopeContext`를 부모로 하는 자기 자식 층을 새로 등록한다(포털 없는 펼침·인라인 선택 목록 등).
   */
  readonly layerId?: string;
}

/**
 * 팝업 문서(`ownerDocument`·`defaultView`)와 메인 문서 모두에서 안전하게 동작하는 닫기 훅.
 * - `layerId`를 넘기면 짝 `<PopupPortal layerId={id}>` 층을 공유하고, 생략하면 `scopeId`를 부모로 하는 자기 자식 층을 새로 등록한다.
 * - `Escape`는 LIFO 스택의 최상단 층에만 전달된다(포털 없는 말풍선 → 팝오버, 하위 메뉴 → 부모 메뉴, Select → 대화상자).
 * - 바깥 클릭 판정은 `surfaceRef`와 `PopupScopeContext` 자손 층 전체를 "안쪽"으로 본다.
 */
export function usePopupDismiss({
  open,
  surfaceRef,
  anchorRefs,
  onDismiss,
  dismissOnOutsidePointer = true,
  dismissOnEscape = true,
  dismissOnBlur = false,
  dismissOnResize = false,
  dismissOnScroll = false,
  outsidePolicy = "cascade",
  enabled = true,
  layerId: explicitLayerId,
}: UsePopupDismissOptions): void {
  const ctx = React.useContext(PopupLayerContext);
  const isUnprovided = ctx === UNPROVIDED_POPUP_LAYER;
  const controller = resolveController(ctx);
  const popupRoot = usePopupRoot();
  const scopeId = React.useContext(PopupScopeContext);
  const ownLayerId = React.useId();
  const layerId = explicitLayerId ?? ownLayerId;

  const live = React.useRef({
    onDismiss,
    anchorRefs,
    dismissOnOutsidePointer,
    dismissOnEscape,
    dismissOnBlur,
    dismissOnResize,
    dismissOnScroll,
    outsidePolicy,
    enabled,
  });
  live.current = {
    onDismiss,
    anchorRefs,
    dismissOnOutsidePointer,
    dismissOnEscape,
    dismissOnBlur,
    dismissOnResize,
    dismissOnScroll,
    outsidePolicy,
    enabled,
  };

  useIsoLayoutEffect(() => {
    if (!open || !controller) return undefined;
    if (isUnprovided) warnIfUnprovidedFallback(controller.screenDocument);
    const forceDismiss = () => {
      live.current.onDismiss("blur");
    };
    if (explicitLayerId !== undefined) {
      return controller.pushDismissLayer(layerId, forceDismiss);
    }
    // 포털 없이 남의 층 안에서 열리는 펼침은 `scopeId`를 부모로 하는 자기 자식 층으로 등록한다.
    const unregister = controller.registerLayer({
      id: layerId,
      parentId: scopeId,
      mode: "passive",
      blocking: false,
      interactive: false,
    });
    controller.setLayerElement(layerId, surfaceRef.current);
    const popDismiss = controller.pushDismissLayer(layerId, forceDismiss);
    return () => {
      popDismiss();
      controller.setLayerElement(layerId, null);
      unregister();
    };
  }, [controller, explicitLayerId, isUnprovided, layerId, open, popupRoot, scopeId, surfaceRef]);

  const hasScrollDismiss = Boolean(dismissOnScroll);

  React.useEffect(() => {
    if (!open || !controller) return undefined;
    const popupDoc = getOwnerDocument(surfaceRef.current)
      ?? popupRoot?.ownerDocument
      ?? controller.getPopupDocument()
      ?? null;
    const screenDoc = controller.screenDocument ?? null;
    const docs = uniqueDocuments(popupDoc, screenDoc);
    const wins = uniqueWindows(popupDoc?.defaultView ?? null, screenDoc?.defaultView ?? null);
    if (docs.length === 0) return undefined;

    const isInside = (target: Node): boolean => {
      if (surfaceRef.current?.contains(target)) return true;
      if (controller.isInsideDescendantLayer(layerId, target)) return true;
      const anchors = live.current.anchorRefs;
      if (anchors) {
        for (const ref of anchors) {
          if (ref.current?.contains(target)) return true;
        }
      }
      return false;
    };

    const handlePointerDown = (event: PointerEvent) => {
      const cfg = live.current;
      if (!cfg.enabled || !cfg.dismissOnOutsidePointer) return;
      if (!isDomNode(event.target)) return;
      if (isInside(event.target)) return;
      if (controller.hasForeignBlockingModalAbove(layerId)) return;
      if (cfg.outsidePolicy === "topmost" && !controller.isTopmostDismissLayer(layerId)) return;
      cfg.onDismiss("outside", event);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const cfg = live.current;
      if (!cfg.enabled || !cfg.dismissOnEscape) return;
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (!controller.isTopmostDismissLayer(layerId)) return;
      event.preventDefault();
      event.stopPropagation();
      cfg.onDismiss("escape", event);
    };

    const handleBlur = (event: FocusEvent) => {
      const cfg = live.current;
      if (!cfg.enabled || !cfg.dismissOnBlur) return;
      // 메인 문서 ↔ 팝업 문서 사이로 포커스가 옮겨갈 때는 창 이탈로 닫지 않는다.
      const nextActive = activeElementOf(popupDoc) ?? activeElementOf(screenDoc);
      if (nextActive && isInside(nextActive)) return;
      cfg.onDismiss("blur", event);
    };

    const handleResize = (event?: Event) => {
      const cfg = live.current;
      if (!cfg.enabled || !cfg.dismissOnResize) return;
      cfg.onDismiss("resize", event);
    };

    const handleScroll = (event: Event) => {
      const cfg = live.current;
      if (!cfg.enabled || !cfg.dismissOnScroll) return;
      if (typeof cfg.dismissOnScroll === "function" && !cfg.dismissOnScroll(event)) return;
      cfg.onDismiss("scroll", event);
    };

    const screenWin = screenDoc?.defaultView ?? (typeof window !== "undefined" ? window : null);
    for (const doc of docs) {
      doc.addEventListener("pointerdown", handlePointerDown, true);
      doc.addEventListener("keydown", handleKeyDown, true);
      if (hasScrollDismiss) doc.addEventListener("scroll", handleScroll, true);
    }
    for (const win of wins) {
      if (dismissOnBlur) win.addEventListener("blur", handleBlur);
      if (dismissOnResize && win !== screenWin) win.addEventListener("resize", handleResize);
    }
    const unsubConsoleAreaResize = dismissOnResize
      ? subscribeConsoleAreaResize(() => handleResize())
      : null;
    return () => {
      unsubConsoleAreaResize?.();
      for (const doc of docs) {
        doc.removeEventListener("pointerdown", handlePointerDown, true);
        doc.removeEventListener("keydown", handleKeyDown, true);
        if (hasScrollDismiss) doc.removeEventListener("scroll", handleScroll, true);
      }
      for (const win of wins) {
        if (dismissOnBlur) win.removeEventListener("blur", handleBlur);
        if (dismissOnResize && win !== screenWin) win.removeEventListener("resize", handleResize);
      }
    };
  }, [controller, dismissOnBlur, dismissOnResize, hasScrollDismiss, layerId, open, popupRoot, surfaceRef]);
}

/* ── 포커스 진입 · 가두기(Tab) · 되돌리기 훅 (`mode="modal"` 전용) ─────────── */

export interface UsePopupFocusOptions {
  readonly open: boolean;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  /** 열릴 때 포커스를 놓을 요소. 생략하면 `containerRef` 내부 첫 포커스 가능 요소 또는 컨테이너 자체. */
  readonly initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** 닫힐 때 포커스를 되돌릴 명시적 요소. 생략하면 열리기 직전 `activeElement`(팝업 문서 우선, 그다음 메인 문서). */
  readonly returnFocusRef?: React.RefObject<HTMLElement | null>;
  /** `initialFocusRef`가 없을 때 자동으로 포커스를 옮길지. 기본값 true. */
  readonly autoFocus?: boolean;
  /** Tab·Shift+Tab을 `containerRef` 안에 가둘지. 모달 대화상자는 true, 비모달 메뉴는 false. */
  readonly trapTab?: boolean;
  /** 닫힐 때 포커스를 되돌릴지(다른 모달로 포커스를 넘길 때 false를 반환하는 함수 허용). 기본값 true. */
  readonly restoreFocus?: boolean | (() => boolean);
  readonly preventScroll?: boolean;
  /** 같은 컴포넌트 안에서 `<PopupPortal layerId={id}>`와 함께 쓸 때 넘기는 층 식별자. */
  readonly layerId?: string;
}

/**
 * 다른 문서 팝업 층에서도 안전하게 동작하는 포커스 가두기·되돌리기 훅.
 * - `mode="modal"`(`hold()`) 팝업 전용이다. `show()` 팝업은 포커스를 가져가지 않으므로 이 훅을 쓰지 않는다.
 * - 열기 직전 포커스는 `popupDoc.activeElement` → `screenDoc.activeElement` 순으로 포착해
 *   대화상자 안의 트리거에서 연 중첩 팝업도 정확한 원래 요소로 되돌아간다.
 * - 닫힐 때 되돌릴 요소가 메인 문서에 있으면 그 요소의 `ownerDocument.defaultView`에도 포커스를 돌려준다.
 */
export function usePopupFocus({
  open,
  containerRef,
  initialFocusRef,
  returnFocusRef,
  autoFocus = true,
  trapTab = false,
  restoreFocus = true,
  preventScroll = true,
  layerId: explicitLayerId,
}: UsePopupFocusOptions): void {
  const ctx = React.useContext(PopupLayerContext);
  const isUnprovided = ctx === UNPROVIDED_POPUP_LAYER;
  const controller = resolveController(ctx);
  const popupRoot = usePopupRoot();
  const scopeId = React.useContext(PopupScopeContext);
  const layerId = explicitLayerId ?? scopeId;
  const live = React.useRef({ returnFocusRef, restoreFocus, preventScroll });
  live.current = { returnFocusRef, restoreFocus, preventScroll };

  useIsoLayoutEffect(() => {
    if (!open || !controller) return undefined;
    if (isUnprovided) warnIfUnprovidedFallback(controller.screenDocument);
    const container = containerRef.current;
    const popupDoc = getOwnerDocument(container)
      ?? popupRoot?.ownerDocument
      ?? controller.getPopupDocument()
      ?? null;
    const screenDoc = controller.screenDocument ?? null;

    // 중첩 팝업(예: 대화상자 위의 Select)은 popupDoc.activeElement가 열기 직전 트리거다.
    const capturedOpener = activeElementOf(popupDoc) ?? activeElementOf(screenDoc);

    if (autoFocus && container) {
      const target = initialFocusRef?.current ?? focusablesIn(container)[0] ?? container;
      if (isDomHTMLElement(target)) {
        focusElementCrossDocument(target, screenDoc, live.current.preventScroll);
      }
    }

    let cleanupTrap: (() => void) | undefined;
    if (trapTab && popupDoc && container) {
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Tab" || event.defaultPrevented) return;
        // 자손 팝업(예: 대화상자 안 Select)이 위에 열려 있으면 부모 트랩은 물러난다.
        if (layerId !== null && !controller.isTopmostDismissLayer(layerId)) return;
        const nodes = focusablesIn(container);
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (!first || !last) {
          event.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const active = popupDoc.activeElement;
        if (event.shiftKey) {
          if (active === first || active === container || !container.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || active === container || !container.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      };
      popupDoc.addEventListener("keydown", handleKeyDown, true);
      cleanupTrap = () => popupDoc.removeEventListener("keydown", handleKeyDown, true);
    }

    return () => {
      cleanupTrap?.();
      const shouldRestore = typeof live.current.restoreFocus === "function"
        ? live.current.restoreFocus()
        : live.current.restoreFocus;
      if (!shouldRestore) return;
      const target = live.current.returnFocusRef?.current ?? capturedOpener;
      focusElementCrossDocument(target, popupDoc, live.current.preventScroll);
    };
  }, [autoFocus, containerRef, controller, initialFocusRef, isUnprovided, layerId, open, popupRoot, trapTab]);
}

/* ── 뷰포트 맞춤 · 앵커 배치 훅 (계약 6.3 규칙 2: 합동 뷰포트) ─────────────── */

const VIEWPORT_MARGIN_PX = 8;

/**
 * 팝업 요소가 Console 영역(별도 오버레이 문서에서는 해당 문서 뷰포트) 밖으로 넘치면
 * CSS `translate`로 안쪽으로 밀어 넣는다(계약 v0.42 6.3 규칙 1).
 */
export function usePopupViewportFit(
  targetRef: React.RefObject<HTMLElement | null>,
  open: boolean,
  margin = VIEWPORT_MARGIN_PX,
): void {
  useIsoLayoutEffect(() => {
    const node = targetRef.current;
    const win = getOwnerWindow(node);
    if (!open || !node || !win) return undefined;

    const areaEl = getConsoleAreaElement();
    const useConsoleArea = !areaEl || areaEl.ownerDocument === node.ownerDocument;

    const fit = () => {
      node.style.translate = "";
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const bounds = useConsoleArea
        ? getConsoleAreaRect(win)
        : { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight };
      const shift = (start: number, end: number, minEdge: number, maxEdge: number) => {
        if (end > maxEdge - margin) return Math.max(minEdge + margin - start, maxEdge - margin - end);
        if (start < minEdge + margin) return minEdge + margin - start;
        return 0;
      };
      const dx = shift(rect.left, rect.right, bounds.left, bounds.right);
      const dy = shift(rect.top, rect.bottom, bounds.top, bounds.bottom);
      if (dx !== 0 || dy !== 0) node.style.translate = `${Math.round(dx)}px ${Math.round(dy)}px`;
    };

    fit();
    const unsubResize = useConsoleArea
      ? subscribeConsoleAreaResize(fit)
      : (() => {
          win.addEventListener("resize", fit);
          return () => win.removeEventListener("resize", fit);
        })();
    return () => {
      unsubResize();
      node.style.translate = "";
    };
  }, [margin, open, targetRef]);
}

export interface AnchoredPlacement {
  readonly left: number;
  readonly top: number;
  readonly side: "top" | "bottom" | "left" | "right";
  readonly maxHeight: number;
}

/**
 * 합동 뷰포트(계약 6.3 규칙 2) 전제 하에 화면 문서에서 잰 `anchorRect`를
 * 변환 없이 팝업 층 뷰포트 좌표로 배치한다.
 */
export function placeAnchoredPopup(
  anchorRect: DOMRectReadOnly,
  popupSize: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  options: {
    readonly axis?: "vertical" | "horizontal";
    readonly align?: "start" | "center" | "end";
    readonly offset?: number;
    readonly margin?: number;
  } = {},
): AnchoredPlacement {
  const axis = options.axis ?? "vertical";
  const align = options.align ?? "start";
  const offset = options.offset ?? 6;
  const margin = options.margin ?? VIEWPORT_MARGIN_PX;

  if (axis === "horizontal") {
    const rightLeft = anchorRect.right + offset;
    const leftLeft = anchorRect.left - popupSize.width - offset;
    const fitsRight = rightLeft + popupSize.width <= viewport.width - margin;
    const fitsLeft = leftLeft >= margin;
    const side: "left" | "right" = fitsRight || !fitsLeft ? "right" : "left";
    const rawLeft = side === "right" ? rightLeft : leftLeft;
    const left = Math.max(margin, Math.min(rawLeft, viewport.width - popupSize.width - margin));
    const maxHeight = Math.max(120, viewport.height - margin * 2);
    const top = Math.max(margin, Math.min(anchorRect.top, viewport.height - Math.min(popupSize.height, maxHeight) - margin));
    return { left: Math.round(left), top: Math.round(top), side, maxHeight: Math.round(maxHeight) };
  }

  const belowTop = anchorRect.bottom + offset;
  const aboveSpace = anchorRect.top - offset - margin;
  const belowSpace = viewport.height - belowTop - margin;
  const side: "top" | "bottom" = belowSpace < popupSize.height && aboveSpace > belowSpace ? "top" : "bottom";
  const maxHeight = Math.max(120, side === "bottom" ? belowSpace : aboveSpace);
  const clampedHeight = Math.min(popupSize.height, maxHeight);
  const rawTop = side === "bottom" ? belowTop : anchorRect.top - clampedHeight - offset;
  const top = Math.max(margin, Math.min(rawTop, viewport.height - clampedHeight - margin));
  const rawLeft = align === "center"
    ? anchorRect.left + anchorRect.width / 2 - popupSize.width / 2
    : align === "end"
      ? anchorRect.right - popupSize.width
      : anchorRect.left;
  const left = Math.max(margin, Math.min(rawLeft, viewport.width - popupSize.width - margin));
  return { left: Math.round(left), top: Math.round(top), side, maxHeight: Math.round(maxHeight) };
}
