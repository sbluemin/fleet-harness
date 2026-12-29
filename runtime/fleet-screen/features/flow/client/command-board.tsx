import { getState as getConsoleState } from "../../../core/client/src/integration/store.js";
import { getT as getObjectiveT } from "../../objectives/client/i18n/index.js";
import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type ComponentProps, type CSSProperties, type DragEvent, type KeyboardEvent, type RefObject } from "react";
import type { PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { PopupPortal, usePopupDismiss, usePopupLayerId, type UsePopupDismissOptions } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";

import { DeliveryNotice } from "../../execution/client/composer-primitives/delivery-notice.js";
import { DeliveryDismissed, useMessageDelivery, type MessageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { AskMatchContext, boardMatch, CardMatchContext, cardSearchText } from "./command-board-search.js";
import { CommandBoardRecipient } from "./command-board-recipient.js";
import { BehindConversationContext, InPlaceNavigationContext, ObjectiveOpensGlyph } from "../../workbench/client/conversation/in-place-navigation.js";
import { FlowNavigationContext, type FlowNavigation } from "./flow-navigation.js";
import { createFlowPresence } from "./flow-presence.js";
import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { getSettingsModalSnapshot } from "../../settings/client/settings-door.js";
import { useObjectiveArchive } from "../../../core/client/src/integration/objective-archive.js";
import { getFleetLead, staysInFleet, useFleetLead } from "../../../core/client/src/runtime/fleet-lead.js";
import { standOn } from "../../../core/client/src/integration/fleet-machines.js";
import { ServerScope } from "../../../core/client/src/runtime/server-scope.js";
import { isServerLive } from "../../../core/client/src/runtime/server-watch.js";
import { useOptionalActiveServerStore, useOptionalScreenStorage } from "../../../core/client/src/runtime/screen-context.js";
import { ColumnSplitDivider, useColumnSplitWidth } from "../../../core/client/src/chrome/pane/column-split-divider.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { ComposerSendButton } from "../../execution/client/composer-primitives/index.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { GoalDraft, GoalDraftPlace } from "./command-board-store.js";
import {
  captureElementScrollSnapshot,
  getServerScrollMemory,
  restoreElementScrollSnapshot,
  type ScrollSnapshot,
} from "../../../core/client/src/runtime/scroll-memory.js";
import { CommodoreReferenceInput, EMPTY_REFERENCE_VALUE, type CommodoreReferenceInputHandle, type CommodoreReferenceValue } from "../../commodore/client/commodore-reference-input.js";
import { isPhoneTouchEnterNewline } from "../../execution/client/composer-primitives/input.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { setExpandedObjective } from "../../commodore/client/commodore-objective-panel-store.js";
import { ObjectiveStatusSection } from "../../commodore/client/objective-status-section.js";
import { BoardCommodoreAvatar, FlowFleetScope, MachineMark, OffMachineNote } from "./command-board-machine.js";
import { PanelFadeSwitch } from "../../commodore/client/panel-fade.js";
import { revealCommodoreTurn } from "../../commodore/client/commodore-conversation.js";
import { messageCommodore, type CommodoreMessageReceipt } from "../../commodore/client/commodore-state.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { useAvatarToneOf } from "../../commodore/client/avatars/avatar-accent.js";
import { DecisionPacket, resumeReviewKey, type DecisionPacketAskEntry, type DecisionPacketObjectiveEntry, type DecisionPacketResume } from "../../objectives/client/decision-packet.js";
import { HandedFollowupCard } from "../../objectives/client/handed-followups.js";
import { HandedInboxDetail } from "../../objectives/client/handed-inbox.js";
import type { OpenObjectiveDetailRequest } from "../../objectives/client/unified-detail-nav.js";
import { CommandBoardCardSheet, useCardSheetPresentation } from "./command-board-card-sheet.js";
import {
  COMMAND_BOARD_COLUMNS,
  availableCommandBoardMoves,
  batchDoneTargets,
  commandBoardPresets,
  createPendingDispatch,
  decisionLabelKey,
  dispatchBatchDonePrompt,
  dispatchObjectivePrompt,
  formatDoneStamp,
  formatRelativeTime,
  formatShortDueDate,
  isCommandBoardPresetComplete,
  latestCompletedMissionTitle,
  resolveCommandBoardMove,
  resolveCommandBoardStepTarget,
  selectTriageItems,
  selectTriageOpenAsks,
  useCommandBoardData,
  type CommandBoardCardItem,
  type CommandBoardColumnId,
  type CommandBoardCommodore,
  type CommandBoardOpenAsk,
  type CommandBoardPendingDispatch,
} from "./command-board-data.js";
import {
  cardDraftKey,
  clearCommandBoardFilters,
  clearCommandBoardReview,
  leaveCommandBoardForReview,
  getQuickDraft,
  readCommandBoardColumn,
  recordCardInstruction,
  readGoalDraft,
  rememberCommandBoardColumn,
  saveGoalDraft,
  showSentGoal,
  takeSentGoal,
  setFirstObjectiveRequest,
  recordCommandBoardMove,
  reconcileCommandBoardMoves,
  setCommandBoardDoneExpanded,
  setCommandBoardOnlyAttention,
  setCommandBoardOnlyDue,
  setCommandBoardOnlyOverdue,
  setCommandBoardSearchOpen,
  setCommandBoardSearchQuery,
  setCommandBoardSelectedCardId,
  setCommandBoardViewMode,
  toggleCommandBoardCommodoreFilter,
  toggleCommandBoardLaneCollapsed,
  useCommandBoardState,
  type ConversationOpenRequest,
} from "./command-board-store.js";
import { CommandBoardGlyph } from "./command-board-glyph.js";
import { isMobileReducedMotion, MOBILE_MOTION_MS } from "../../../core/client/src/chrome/mobile/mobile-motion.js";
import "../../../core/client/src/chrome/mobile/mobile-overlay-motion.css";
import "./command-board.css";

export { CommandBoardGlyph };

type CardTarget = PersonHoldTarget | ConversationOpenRequest | { memberId: string };

const BoardColumnsGlyph = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="2.5" width="3.2" height="11" rx="1" />
    <rect x="6.4" y="2.5" width="3.2" height="7.5" rx="1" />
    <rect x="10.8" y="2.5" width="3.2" height="9.2" rx="1" />
  </svg>
);

const SwimlaneGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
    <rect x="2" y="2.5" width="12" height="4.5" rx="1" />
    <rect x="2" y="9" width="12" height="4.5" rx="1" />
    <path d="M6.5 2.5v4.5M10.5 2.5v4.5M6.5 9v4.5M10.5 9v4.5" />
  </svg>
);

const InboxGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 9.5 4.2 3.5h7.6l1.7 6v3.2a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9.5z" />
    <path d="M2.5 9.5h3.2l1.1 1.6h2.4l1.1-1.6h3.2" />
  </svg>
);

const SearchGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" aria-hidden="true">
    <circle cx="7" cy="7" r="4.2" />
    <path d="M10.4 10.4 13.5 13.5" />
  </svg>
);

const FilterGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
  </svg>
);

const PlusGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" aria-hidden="true">
    <path d="M8 3.2v9.6M3.2 8h9.6" />
  </svg>
);

const DotsGlyph = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <circle cx="3.5" cy="8" r="1.2" />
    <circle cx="8" cy="8" r="1.2" />
    <circle cx="12.5" cy="8" r="1.2" />
  </svg>
);

const CloseGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

const ArchiveGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="3" width="12" height="3" rx="0.8" />
    <path d="M3.2 6v6.2a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V6" />
    <path d="M6.5 9h3" />
  </svg>
);

const CheckMarkGlyph = () => (
  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.2 6.2 4.8 8.8 9.8 3.2" />
  </svg>
);

const NoteGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
    <path d="M3 4.5h10M3 8h10M3 11.5h6" />
  </svg>
);

const GripGlyph = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <circle cx="5.5" cy="4.5" r="1.1" />
    <circle cx="10.5" cy="4.5" r="1.1" />
    <circle cx="5.5" cy="8" r="1.1" />
    <circle cx="10.5" cy="8" r="1.1" />
    <circle cx="5.5" cy="11.5" r="1.1" />
    <circle cx="10.5" cy="11.5" r="1.1" />
  </svg>
);

const ExternalGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6" />
  </svg>
);

const PlaneGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 2 7.2 8.8M14 2 9.6 14l-2.4-5.2L2 6.4 14 2Z" />
  </svg>
);

const SendArrowGlyph = () => (
  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.5 8.5 8.5 3.5M4.5 3.5h4v4" />
  </svg>
);

const PencilGlyph = () => (
  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8.2 1.8 10.2 3.8 4.2 9.8 1.8 10.2 2.2 7.8 8.2 1.8Z" />
    <path d="M7.2 2.8 9.2 4.8" />
  </svg>
);

const MoveGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 8h9.5M9.2 4.5 12.7 8l-3.5 3.5" />
  </svg>
);

interface ToastNotice {
  readonly text: string;
  readonly commodoreId?: string;
  readonly receipt?: CommodoreMessageReceipt | undefined;
  readonly warn?: boolean;
  readonly action?: { readonly label: string; readonly run: () => void };
}

type ActiveModal =
  | { readonly kind: "create"; readonly defaultCommodoreId: string | null }
  | { readonly kind: "batch-done" };

interface PendingMoveIntent {
  readonly cardId: string;
  readonly from: CommandBoardColumnId;
  readonly to: CommandBoardColumnId;
  readonly label: string;
  readonly prompt: string;
}

interface PersonHoldMoveIntent {
  readonly cardId: string;
  readonly from: CommandBoardColumnId;
  readonly to: CommandBoardColumnId;
}

/**
 * 보드 스크롤 컨테이너(`canvas` · 4열 · 스윔레인 · 검토 대기함)의 `scrollTop`을 서버별 `core:scroll-memory`에
 * 보존·복원한다. 언마운트 직전(DOM 분리 전)과 scroll 이벤트마다 기록하며, 복귀 뒤 내용이 준비되면 첫 페인트 전에 복원한다.
 */
function useCommandBoardScrollMemory(
  serverStore: ServerStore | null,
  scrollKey: string | null,
  scrollerRef: RefObject<HTMLElement | null>,
  ready: boolean,
  contentSignature: number,
  filters?: { readonly key: string; readonly count: number },
): void {
  const bindingRef = useRef<{ key: string; count: number } | null>(null);
  const filterCount = filters?.count ?? 0;
  const memoryKey = scrollKey && filterCount ? `${scrollKey}:filtered:${filters?.key}` : scrollKey;
  const pendingRef = useRef<ScrollSnapshot | null>(null);

  useLayoutEffect(() => {
    const element = scrollerRef.current;
    if (!serverStore || !memoryKey) {
      bindingRef.current = null;
      return;
    }
    const binding = `${serverStore.id}\0${memoryKey}`;
    const previous = bindingRef.current;
    if (previous?.key !== binding) {
      bindingRef.current = { key: binding, count: filterCount };
      const memory = getServerScrollMemory(serverStore);
      // 새 조건은 맨 위에서 시작하고, 조건을 걷으면 그 조합에서 마지막으로 본 위치로 돌아간다.
      if (filterCount > 0 && previous && filterCount >= previous.count) memory.delete(memoryKey);
      pendingRef.current = memory.read(memoryKey) ?? { scrollTop: 0, bottomDistance: 0, following: false };
    }
    const pending = pendingRef.current;
    if (!pending || !element || !ready) return;
    restoreElementScrollSnapshot(element, { ...pending, following: false });
    const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
    if (maxScroll >= pending.scrollTop || pending.scrollTop === 0) {
      pendingRef.current = null;
    }
  }, [contentSignature, filterCount, memoryKey, ready, scrollerRef, serverStore]);

  // 필터가 바뀐 커밋에서는 이미 짧아진 목록의 좌표로 이전 위치를 덮어쓰지 않는다.
  const latestKey = useRef(memoryKey);
  useLayoutEffect(() => { latestKey.current = memoryKey; }, [memoryKey]);

  useLayoutEffect(() => {
    if (!serverStore || !scrollKey || !ready) return undefined;
    const element = scrollerRef.current;
    if (!element) return undefined;
    const memory = getServerScrollMemory(serverStore);
    return () => {
      if (pendingRef.current !== null) return;
      if (element.scrollHeight <= element.clientHeight && element.scrollTop === 0) return;
      const captured = captureElementScrollSnapshot(element, 0);
      if (latestKey.current) memory.save(latestKey.current, { ...captured, following: false });
    };
  }, [ready, scrollKey, scrollerRef, serverStore]);

  useLayoutEffect(() => {
    if (!serverStore || !memoryKey || !ready) return undefined;
    const element = scrollerRef.current;
    if (!element) return undefined;
    const memory = getServerScrollMemory(serverStore);
    const cancelPending = () => { pendingRef.current = null; };
    const onScroll = () => {
      if (pendingRef.current !== null) return;
      if (element.scrollHeight <= element.clientHeight && element.scrollTop === 0) return;
      const captured = captureElementScrollSnapshot(element, 0);
      memory.save(memoryKey, { ...captured, following: false });
    };
    element.addEventListener("wheel", cancelPending, { passive: true });
    element.addEventListener("touchmove", cancelPending, { passive: true });
    element.addEventListener("pointerdown", cancelPending, { passive: true });
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("wheel", cancelPending);
      element.removeEventListener("touchmove", cancelPending);
      element.removeEventListener("pointerdown", cancelPending);
      element.removeEventListener("scroll", onScroll);
    };
  }, [ready, memoryKey, scrollerRef, serverStore]);
}

const NO_CARD_ASKS: readonly CommandBoardOpenAsk[] = [];

function groupByColumn(items: readonly CommandBoardCardItem[]) {
  const columns = new Map<CommandBoardColumnId, CommandBoardCardItem[]>(
    COMMAND_BOARD_COLUMNS.map((col) => [col.id, []]),
  );
  for (const item of items) columns.get(item.column)?.push(item);
  return columns;
}

const DONE_PREVIEW_COUNT = 4;
const EXIT_MOTION_FALLBACK_MS = 180;
const PACKET_EXIT_MOTION_MS = 170;
const CARD_FLIP_DURATION_MS = 240;
const CARD_FLIP_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
const CARD_SETTLE_FALLBACK_MS = 280;
const COUNT_BUMP_FALLBACK_MS = 280;

function prefersReducedMotion(): boolean {
  return (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "on")
    || (typeof window !== "undefined" && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

// 맨 아래에서 접어도 수십 장을 훑지 않고 고정된 단추 자리에서 최근 카드만 내려온다.
function restoreDonePreview(list: HTMLElement | null) {
  if (!list?.scrollTop) return;
  const toggle = list.querySelector(".command-board-done-more button");
  const previousTop = toggle?.getBoundingClientRect().top;
  list.scrollTop = 0;
  if (!toggle || previousTop === undefined || prefersReducedMotion()) return;
  const dy = previousTop - toggle.getBoundingClientRect().top;
  for (const child of list.children) {
    child.animate?.([{ translate: `0 ${dy}px` }, { translate: "0 0" }], {
      duration: CARD_FLIP_DURATION_MS,
      easing: CARD_FLIP_EASING,
    });
  }
}

function alignBoardColumn(canvas: HTMLElement | null, column: CommandBoardColumnId) {
  canvas?.querySelector<HTMLElement>(`[data-command-board-col="${column}"]`)?.scrollIntoView?.({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
    inline: "start",
    block: "nearest",
  });
}

function supportsCssExitMotion(): boolean {
  return typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.animate === "function";
}

/**
 * 팝오버·메뉴·보관함·결정 패킷·토스트의 열림/닫힘 생명주기를 통일한다.
 * 닫힘 시 즉시 언마운트하지 않고 `.is-closing` + `data-motion-state="closing"`을 유지한 뒤
 * 닫힘 애니메이션 완료(`onAnimationEnd`) 또는 안전 타이머로 언마운트한다.
 */
function usePresenceMotion(open: boolean, fallbackMs = EXIT_MOTION_FALLBACK_MS): {
  readonly mounted: boolean;
  readonly closing: boolean;
  readonly motionState: "open" | "closing";
  readonly finishClosing: () => void;
} {
  const [mounted, setMounted] = useState(open);
  const canAnimate = supportsCssExitMotion() && !prefersReducedMotion();

  useEffect(() => {
    if (open) {
      setMounted(true);
      return undefined;
    }
    if (!mounted) return undefined;
    if (!canAnimate) {
      setMounted(false);
      return undefined;
    }
    const timer = setTimeout(() => {
      setMounted(false);
    }, fallbackMs);
    return () => clearTimeout(timer);
  }, [canAnimate, fallbackMs, mounted, open]);

  const finishClosing = useCallback(() => {
    if (!open) setMounted(false);
  }, [open]);

  const effectiveMounted = open || (canAnimate && mounted);
  const effectiveClosing = !open && effectiveMounted;
  return {
    mounted: effectiveMounted,
    closing: effectiveClosing,
    motionState: effectiveClosing ? "closing" : "open",
    finishClosing,
  };
}

function AnimatedColumnCount({ value }: { readonly value: number }) {
  const prevRef = useRef(value);
  const [bumpNonce, setBumpNonce] = useState(0);

  useEffect(() => {
    if (prevRef.current !== value) {
      prevRef.current = value;
      setBumpNonce((n) => n + 1);
    }
  }, [value]);

  useEffect(() => {
    if (bumpNonce === 0) return undefined;
    const timer = setTimeout(() => setBumpNonce(0), COUNT_BUMP_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [bumpNonce]);

  return (
    <span
      key={bumpNonce}
      className={`command-board-col-count${bumpNonce > 0 ? " is-bumped" : ""}`}
      onAnimationEnd={() => setBumpNonce(0)}
    >
      {value}
    </span>
  );
}

interface CardRectSnapshot {
  readonly left: number;
  readonly top: number;
}

/**
 * 열 이동·순서 변경·필터 전환 시 `[data-command-board-card]`의 이전/이후 위치 차이를 계산해
 * Web Animations API FLIP 이동을 적용한다. `prefers-reduced-motion: reduce`에서는 건너뛴다.
 */
function useCardFlipMotion(
  stageRef: RefObject<HTMLElement | null>,
  viewMode: string,
  signature: string,
): void {
  const prevViewRef = useRef<string>(viewMode);
  const prevRectsRef = useRef<Map<string, CardRectSnapshot>>(new Map());
  const activeAnimsRef = useRef<Map<string, Animation>>(new Map());

  const captureRects = useCallback((root: HTMLElement): Map<string, CardRectSnapshot> => {
    const rects = new Map<string, CardRectSnapshot>();
    const stageRect = root.getBoundingClientRect();
    for (const el of root.querySelectorAll<HTMLElement>("[data-command-board-card]")) {
      const id = el.dataset.commandBoardCard;
      if (!id) continue;
      const rect = el.getBoundingClientRect();
      rects.set(id, { left: rect.left - stageRect.left, top: rect.top - stageRect.top });
    }
    return rects;
  }, []);

  useEffect(() => {
    const root = stageRef.current;
    if (!root) return undefined;
    let raf = 0;
    const onScroll = () => {
      if (activeAnimsRef.current.size > 0) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (activeAnimsRef.current.size === 0 && stageRef.current) {
          prevRectsRef.current = captureRects(stageRef.current);
        }
      });
    };
    root.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      cancelAnimationFrame(raf);
      root.removeEventListener("scroll", onScroll, true);
    };
  }, [captureRects, stageRef]);

  useLayoutEffect(() => {
    const root = stageRef.current;
    if (!root) return;

    const sameView = prevViewRef.current === viewMode;
    prevViewRef.current = viewMode;

    const prevRects = prevRectsRef.current;
    const elementsById = new Map<string, HTMLElement>();
    for (const el of root.querySelectorAll<HTMLElement>("[data-command-board-card]")) {
      const id = el.dataset.commandBoardCard;
      if (id) elementsById.set(id, el);
    }

    const stageRect = root.getBoundingClientRect();
    const visualRects = new Map<string, CardRectSnapshot>();
    for (const id of activeAnimsRef.current.keys()) {
      const el = elementsById.get(id);
      if (el) {
        const rect = el.getBoundingClientRect();
        visualRects.set(id, { left: rect.left - stageRect.left, top: rect.top - stageRect.top });
      }
    }
    // 취소와 시작 모두 다음 카드의 위치 읽기 전에 레이아웃을 다시 계산시킬 수 있다.
    // 움직이는 위치와 최종 위치를 각각 한 번에 읽고, 모든 읽기가 끝난 뒤 애니메이션을 시작한다.
    // 이동을 이어 붙일 때 transform을 잠시 걷어도 카드의 쌓임 맥락은 유지한다.
    // 매 갱신마다 하위 요소의 스타일을 다시 계산하지 않도록 실측 구간에서만 격리한다.
    const nextRects = new Map<string, CardRectSnapshot>();
    try {
      for (const [id, anim] of activeAnimsRef.current) {
        elementsById.get(id)?.classList.add("is-measuring-flip");
        anim.cancel();
      }
      for (const [id, el] of elementsById) {
        const rect = el.getBoundingClientRect();
        nextRects.set(id, { left: rect.left - stageRect.left, top: rect.top - stageRect.top });
      }
    } finally {
      for (const id of activeAnimsRef.current.keys()) elementsById.get(id)?.classList.remove("is-measuring-flip");
      activeAnimsRef.current.clear();
    }
    prevRectsRef.current = nextRects;

    if (!sameView || prefersReducedMotion()) return;
    for (const [id, el] of elementsById) {
      if (typeof el.animate !== "function") continue;
      const target = nextRects.get(id)!;
      const prev = visualRects.get(id) ?? prevRects.get(id);
      if (!prev) continue;
      const dx = prev.left - target.left;
      const dy = prev.top - target.top;
      if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) continue;
      const anim = el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)` },
          { transform: "translate(0px, 0px)" },
        ],
        {
          duration: CARD_FLIP_DURATION_MS,
          easing: CARD_FLIP_EASING,
        },
      );
      activeAnimsRef.current.set(id, anim);
      anim.onfinish = () => {
        if (activeAnimsRef.current.get(id) === anim) activeAnimsRef.current.delete(id);
      };
      anim.oncancel = () => {
        if (activeAnimsRef.current.get(id) === anim) activeAnimsRef.current.delete(id);
      };
    }
  }, [signature, stageRef, viewMode]);

  useEffect(() => () => {
    for (const anim of activeAnimsRef.current.values()) anim.cancel();
    activeAnimsRef.current.clear();
  }, []);
}

const DISPATCH_NOTICE_MS = 4_500;

/** POST 중에만 같은 카드의 재전송을 막는다. 접수된 이동 요청은 후속 일반 지시와 별도로 추적한다. */
function useCardDispatches(server: ServerStore | null, moves: ReadonlyMap<string, CommandBoardPendingDispatch>) {
  const inFlight = useRef(new Set<string>());
  const [notices, setNotices] = useState<ReadonlyMap<string, CommandBoardPendingDispatch>>(() => new Map());

  const beginDispatch = useCallback((item: CommandBoardCardItem, target: CommandBoardColumnId | null) => {
    const key = cardDraftKey(item.commodoreId, item.id);
    if (inFlight.current.has(key)) return null;
    inFlight.current.add(key);
    const entry = createPendingDispatch(item, target);
    setNotices((prev) => new Map(prev).set(key, entry));
    return (accepted: boolean, receipt?: CommodoreMessageReceipt) => {
      inFlight.current.delete(key);
      const notice = { ...entry, acceptedAt: Date.now(), receipt };
      setNotices((prev) => {
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
      if (accepted && target) recordCommandBoardMove(key, notice, server);
      if (accepted && !target) recordCardInstruction(key, receipt, server);
    };
  }, [server]);

  function dispatchFor(item: CommandBoardCardItem) {
    const key = cardDraftKey(item.commodoreId, item.id);
    const notice = notices.get(key);
    if (notice) return notice;
    const move = moves.get(key);
    return move?.fromColumn === item.column ? move : null;
  }
  return { beginDispatch, dispatchFor };
}

const BOARD_DETAIL_WIDTH = {
  storageKey: "fleet-console.commandBoard.detailWidth",
  // 단일 열 상세. 1280px 창에서 사이드바 280px와 분할 여백 28px를 빼도 보드에 582px가 남는다.
  defaultWidthPx: 390,
  minWidthPx: 320,
  maxWidthPx: 1000,
  leadingMinWidthPx: 420,
  chromeWidthPx: 28,
};

function useBoardDetailWidth(splitRef: RefObject<HTMLDivElement | null>, active: boolean): ReturnType<typeof useColumnSplitWidth> {
  const [width, setWidth] = useState(0);
  // CSS의 board-frame 컨테이너와 같은 폭을 규격 선택과 실제 드래그 한계에 쓴다.
  useLayoutEffect(() => {
    const workspace = splitRef.current?.parentElement;
    if (!active || !workspace) return;
    const measure = () => setWidth(workspace.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [active, splitRef]);

  const spec = useMemo(() => {
    if (width <= 0 || width >= 1000) return BOARD_DETAIL_WIDTH;
    const { minWidthPx, chromeWidthPx, leadingMinWidthPx, defaultWidthPx } = BOARD_DETAIL_WIDTH;
    if (width <= 767) {
      // 겹침 모드에서는 보드를 120px 남기되, 그조차 어려우면 상세 최소 폭을 먼저 확보한다.
      return {
        ...BOARD_DETAIL_WIDTH,
        storageKey: "fleet-console.commandBoard.overlayWidth",
        leadingMinWidthPx: Math.min(120, Math.max(0, width - chromeWidthPx - minWidthPx)),
      };
    }
    // 좁은 도킹도 처음에는 보드를 420px 남긴다. 직접 넓힐 때만 한 열까지 양보한다.
    return {
      ...BOARD_DETAIL_WIDTH,
      leadingMinWidthPx: 300,
      defaultWidthPx: Math.min(defaultWidthPx, Math.max(minWidthPx, width - leadingMinWidthPx - chromeWidthPx)),
    };
  }, [width]);

  const split = useColumnSplitWidth({
    spec,
    widthStorage: useOptionalScreenStorage()?.device,
    containerWidth: width,
    active,
    splitRef,
  });

  // 공용 훅은 0 이하의 폭을 기본값으로 복구한다. 창 끝까지 끌어도 최소 폭에서 멈추도록 한다.
  const dragMaxX = useRef(0);
  return {
    ...split,
    handlers: {
      ...split.handlers,
      onPointerDown(event) {
        if (event.button === 0) dragMaxX.current = event.clientX + split.effectiveWidth - split.minWidth;
        split.handlers.onPointerDown(event);
      },
      onPointerMove(event) {
        split.handlers.onPointerMove(event.clientX > dragMaxX.current ? { ...event, clientX: dragMaxX.current } : event);
      },
    },
  };
}

function useBoardPopupDismiss(
  open: boolean,
  surfaceRef: RefObject<HTMLElement | null>,
  onDismiss: UsePopupDismissOptions["onDismiss"],
) {
  // 지휘관 대화 뒤에 남아 있는 플로우는 Esc를 받지 않는다. 돌아올 상세와 확인 창이 그대로 있어야 한다.
  const behind = useContext(BehindConversationContext);
  usePopupDismiss({
    open: open && !behind,
    surfaceRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    // 함대 안에서 머신만 옮기는 동안 걷히는 것은 사람이 닫은 것이 아니다. 고른 카드와 쓰던 글을 남긴다.
    onDismiss: (reason, event) => { if (!staysInFleet()) onDismiss(reason, event); },
  });
}

/**
 * 데스크톱 목표 보드(Command Board) — 단일 52px 헤더 + 통합 필터 팝오버 + 제목 우선 콤팩트 카드
 * + 열별 독립 스크롤 & 인라인 추가 + 하단 플로팅 보기 독 + 우측 도킹 상세 + 가드레일 드래그 지시.
 */
export function CommandBoardStage(props: ComponentProps<typeof FleetCommandBoardStage>) {
  return <FlowFleetScope><FleetCommandBoardStage {...props} /></FlowFleetScope>;
}

function FleetCommandBoardStage({ navigation, visible = true }: { readonly navigation: FlowNavigation; readonly visible?: boolean }) {
  const t = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  // 플로우는 함대에 하나다. 보던 자리와 조건은 대표에 두고, 말과 조작만 카드가 사는 머신으로 보낸다.
  const boardServer = useFleetLead();
  const board = useCommandBoardData(true);
  const store = useCommandBoardState();
  const archive = useObjectiveArchive();
  const toneOf = useAvatarToneOf();

  const {
    onlyAttention,
    onlyDue,
    onlyOverdue,
    searchQuery,
    searchOpen,
    collapsedLanes,
    selectedCardId,
  } = store;

  const [filterOpen, setFilterOpen] = useState(false);
  const [filterCommodoreQuery, setFilterCommodoreQuery] = useState("");
  const [doneMenuOpen, setDoneMenuOpen] = useState(false);

  const [triageMode, setTriageMode] = useState<"list" | "packet">(store.resumeReview?.mode ?? "list");
  const [packetFocus, setPacketFocus] = useState<{ readonly id: string | null; readonly nonce: number }>({ id: null, nonce: 0 });
  const [cardTarget, setCardTarget] = useState<CardTarget>();
  const conversationRequest = typeof cardTarget === "object" && "decisionsOnly" in cardTarget ? cardTarget : undefined;
  const [sheetSection, setSheetSection] = useState<OpenObjectiveDetailRequest["section"]>();
  const [sheetFocusNonce, setSheetFocusNonce] = useState(0);
  const [sheetMoveMenuOpen, setSheetMoveMenuOpen] = useState(false);
  useEffect(() => { setSheetMoveMenuOpen(false); }, [selectedCardId]);
  const { beginDispatch, dispatchFor } = useCardDispatches(boardServer, store.moves);
  // 응답보다 열 변경이 먼저 도착한 경우에도 영수증을 바로 정리한다.
  useEffect(() => {
    if (store.moves.size) reconcileCommandBoardMoves(board.items, boardServer);
  }, [boardServer, board.items, store.moves]);
  // 대화에 다녀오는 동안 쓰던 새 목표는 쓰던 자리에서 잇는다.
  const [modal, setModal] = useState<ActiveModal | null>(() => {
    const draft = navigation.newObjective ? null : readGoalDraft("create", boardServer);
    return draft && { kind: "create", defaultCommodoreId: draft.commodoreId };
  });

  const [quickAddOpen, setQuickAddOpen] = useState(() => readGoalDraft("add", boardServer) !== null);
  const [quickAddCommodoreId, setQuickAddCommodoreId] = useState<string | null>(null);
  // 카드별 빠른 지시 트레이 — 보드 전체에서 한 번에 한 카드만 열린다. 닫힘 언마운트 횟수는 FLIP 서명에 반영한다.
  const [quickInstructCardId, setQuickInstructCardId] = useState<string | null>(null);
  const [quickTrayExitNonce, setQuickTrayExitNonce] = useState(0);

  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dragCardHeight, setDragCardHeight] = useState<number | null>(null);
  const [dragOverCol, setDragOverCol] = useState<CommandBoardColumnId | null>(null);
  const [dragOverLane, setDragOverLane] = useState<{ readonly commodoreId: string; readonly col: CommandBoardColumnId } | null>(null);
  const [settlingCardIds, setSettlingCardIds] = useState<ReadonlySet<string>>(() => new Set());
  const settleTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const prevCardColumnsRef = useRef<Map<string, CommandBoardColumnId>>(new Map());
  const [pendingMove, setPendingMove] = useState<PendingMoveIntent | null>(null);
  const [closingMove, setClosingMove] = useState<PendingMoveIntent | null>(null);
  const moveMotion = usePresenceMotion(pendingMove !== null);
  const presentedMove = pendingMove ?? (moveMotion.closing ? closingMove : null);
  const [moveBarError, setMoveBarError] = useState<string | null>(null);
  const [personHoldMove, setPersonHoldMove] = useState<PersonHoldMoveIntent | null>(null);
  const moveSubmitting = useRef(false);
  const [sendingMove, setSendingMove] = useState(false);

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [renderedToast, setRenderedToast] = useState<ToastNotice | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const filterMotion = usePresenceMotion(filterOpen);
  const doneMenuMotion = usePresenceMotion(doneMenuOpen);
  const packetMotion = usePresenceMotion(store.viewMode === "triage" && triageMode === "packet", PACKET_EXIT_MOTION_MS);
  const batchMotion = usePresenceMotion(modal?.kind === "batch-done", 260);
  const createMotion = usePresenceMotion(modal?.kind === "create", 260);
  const toastMotion = usePresenceMotion(toast !== null);
  const activeToast = toast ?? renderedToast;

  const stageMainRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filterAnchorRef = useRef<HTMLDivElement | null>(null);
  const filterSearchRef = useRef<HTMLInputElement | null>(null);
  const doneMenuAnchorRef = useRef<HTMLDivElement | null>(null);
  const modalLayerRef = useRef<HTMLDivElement | null>(null);
  const moveBarRef = useRef<HTMLDivElement | null>(null);
  const holdModalRef = useRef<HTMLDivElement | null>(null);
  const detailDockRef = useRef<HTMLDivElement | null>(null);
  const moveHintId = useId();
  const moveInputRef = useRef<HTMLInputElement | null>(null);
  const lastOpenedCardTriggerRef = useRef<HTMLElement | null>(null);
  const lastOpenedCardFallbackRef = useRef<HTMLElement | null>(null);

  const openArchive = useCallback(() => {
    setDoneMenuOpen(false);
    setFilterOpen(false);
    navigation.openArchive();
  }, [navigation]);

  // 보관함은 머신마다 따로다. 한 머신에 맡긴 것만 그 머신의 보관함으로 데려간다.
  const archiveAction = (sent: readonly CommandBoardCardItem[]): Pick<ToastNotice, "action"> => {
    const [server, ...others] = new Set(sent.map((item) => item.server));
    if (others.length > 0) return {};
    return { action: { label: t("commandBoard.batch.archive"), run: () => { standOn(server ?? null); openArchive(); } } };
  };

  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const beforeDetailLeft = useRef<number | null>(null);
  const colListFreshRef = useRef<HTMLDivElement | null>(null);
  const colListActiveRef = useRef<HTMLDivElement | null>(null);
  const colListReviewRef = useRef<HTMLDivElement | null>(null);
  const colListDoneRef = useRef<HTMLDivElement | null>(null);
  const swimScrollRef = useRef<HTMLDivElement | null>(null);
  const triageScrollRef = useRef<HTMLDivElement | null>(null);

  const commodoreMap = useMemo(() => new Map(board.commodores.map((c) => [c.id, c])), [board.commodores]);
  const serverOf = useCallback((commodoreId: string) => commodoreMap.get(commodoreId)?.server ?? null, [commodoreMap]);
  // 이어지지 않은 머신의 사령관에게는 새 목표를 맡길 수 없다.
  const reachable = useMemo(() => board.commodores.filter((comm) => !comm.off), [board.commodores]);
  const itemMap = useMemo(() => new Map(board.items.map((item) => [item.id, item])), [board.items]);
  const selectedCard = selectedCardId ? itemMap.get(selectedCardId) ?? null : null;
  const selectedCommodore = selectedCard ? commodoreMap.get(selectedCard.commodoreId) ?? null : null;
  const closeMove = useCallback(() => {
    if (!pendingMove) return;
    setClosingMove(pendingMove);
    setPendingMove(null);
    setMoveBarError(null);
    const card = stageMainRef.current?.querySelector<HTMLElement>(`[data-command-board-card="${CSS.escape(pendingMove.cardId)}"]`);
    card?.querySelector<HTMLButtonElement>(".command-board-card-title")?.focus();
  }, [pendingMove]);

  const restoreCardTriggerFocus = useCallback(() => {
    const trigger = lastOpenedCardTriggerRef.current;
    if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
      return;
    }
    const fallback = lastOpenedCardFallbackRef.current;
    if (fallback?.isConnected) {
      fallback.focus({ preventScroll: true });
    }
  }, []);
  const desktopSheet = useCardSheetPresentation(selectedCard, selectedCommodore, {
    onExited: restoreCardTriggerFocus,
  });
  const detailWidth = useBoardDetailWidth(detailDockRef, !!desktopSheet.presented);

  // 도크가 열리며 열 너비와 스냅 지점이 바뀐다. 분할이 끝난 좌표에서 열 탐색과 같은 동작을 쓴다.
  const detailOpen = !!desktopSheet.presented;
  const selectedColumn = selectedCard?.column;
  useLayoutEffect(() => {
    const canvas = canvasScrollRef.current;
    if (!detailOpen) {
      // 선택 직후에는 아직 시트가 표시되지 않는다. 닫힘이 끝난 뒤에만 제목 참조를 놓는다.
      if (!selectedCardId) {
        lastOpenedCardTriggerRef.current = null;
        lastOpenedCardFallbackRef.current = null;
      }
      if (canvas && beforeDetailLeft.current !== null) canvas.scrollLeft = beforeDetailLeft.current;
      beforeDetailLeft.current = null;
      return;
    }
    if (!canvas || !selectedColumn || store.viewMode !== "unified") return;
    const dock = detailDockRef.current;
    if (!dock || window.getComputedStyle(dock).position === "absolute") return;
    const align = () => alignBoardColumn(canvas, selectedColumn);
    const entering = dock.getAnimations?.().find((animation) => animation.playState === "running");
    if (!entering) {
      align();
      return;
    }
    let cancelled = false;
    void entering.finished.then(() => { if (!cancelled) align(); }, () => {});
    return () => { cancelled = true; };
  }, [detailOpen, selectedCardId, selectedColumn, store.viewMode]);

  // 서버 전환·멈춤 오버레이의 `dismissAllLayers`와 Esc LIFO 한 겹 규칙을 지휘판 안의 모든 뜬 층에 등록한다.
  useBoardPopupDismiss(filterOpen, filterAnchorRef, () => setFilterOpen(false));
  useBoardPopupDismiss(doneMenuOpen, doneMenuAnchorRef, () => setDoneMenuOpen(false));
  useBoardPopupDismiss(selectedCard !== null && selectedCommodore !== null, detailDockRef, (reason) => {
    if (reason !== "escape") desktopSheet.dismissImmediately();
    setCommandBoardSelectedCardId(null);
    if (reason === "escape") restoreCardTriggerFocus();
  });
  useBoardPopupDismiss(modal !== null, modalLayerRef, () => {
    saveGoalDraft("create", null, boardServer);
    setModal(null);
  });
  useBoardPopupDismiss(pendingMove !== null, moveBarRef, closeMove);
  useBoardPopupDismiss(personHoldMove !== null, holdModalRef, () => setPersonHoldMove(null));

  const triggerCardSettle = useCallback((cardId: string) => {
    const existing = settleTimersRef.current.get(cardId);
    if (existing !== undefined) clearTimeout(existing);
    setSettlingCardIds((prev) => {
      if (prev.has(cardId)) return prev;
      const next = new Set(prev);
      next.add(cardId);
      return next;
    });
    const timer = setTimeout(() => {
      settleTimersRef.current.delete(cardId);
      setSettlingCardIds((prev) => {
        if (!prev.has(cardId)) return prev;
        const next = new Set(prev);
        next.delete(cardId);
        return next;
      });
    }, CARD_SETTLE_FALLBACK_MS);
    settleTimersRef.current.set(cardId, timer);
  }, []);

  const clearCardSettle = useCallback((cardId: string) => {
    const existing = settleTimersRef.current.get(cardId);
    if (existing !== undefined) {
      clearTimeout(existing);
      settleTimersRef.current.delete(cardId);
    }
    setSettlingCardIds((prev) => {
      if (!prev.has(cardId)) return prev;
      const next = new Set(prev);
      next.delete(cardId);
      return next;
    });
  }, []);

  useEffect(() => () => {
    for (const timer of settleTimersRef.current.values()) clearTimeout(timer);
    settleTimersRef.current.clear();
  }, []);

  useEffect(() => {
    const prev = prevCardColumnsRef.current;
    const next = new Map<string, CommandBoardColumnId>();
    for (const item of board.items) {
      next.set(item.id, item.column);
      const oldCol = prev.get(item.id);
      if (oldCol !== undefined && oldCol !== item.column) {
        triggerCardSettle(item.id);
      }
    }
    prevCardColumnsRef.current = next;
  }, [board.items, triggerCardSettle]);

  const showToast = useCallback((next: ToastNotice) => {
    setRenderedToast(next);
    setToast(next);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, DISPATCH_NOTICE_MS);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
  }, []);

  // 바깥 클릭으로 필터 팝오버 · 완료 열 메뉴 닫기
  useEffect(() => {
    if (!filterOpen && !doneMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (filterOpen && filterAnchorRef.current && target && !filterAnchorRef.current.contains(target)) {
        setFilterOpen(false);
      }
      if (doneMenuOpen && doneMenuAnchorRef.current && target && !doneMenuAnchorRef.current.contains(target)) {
        setDoneMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [doneMenuOpen, filterOpen]);

  // 전역 키보드: 팝업 층이 모두 닫힌 뒤의 인라인 빠른 추가·검색 Esc + `/` 검색 열기
  useEffect(() => {
    if (!visible || !store.open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || getConsoleState().objectiveRecordSearchOpen) return;
      if (event.key === "Escape") {
        if (quickAddOpen) {
          event.stopPropagation();
          saveGoalDraft("add", null, boardServer);
          setQuickAddOpen(false);
        } else if (searchOpen || searchQuery) {
          event.stopPropagation();
          setCommandBoardSearchQuery("");
          setCommandBoardSearchOpen(false);
        }
        return;
      }

      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && (active.matches("input, textarea, select") || active.isContentEditable)) return;
        if (modal !== null || pendingMove !== null || personHoldMove !== null || selectedCard !== null || getSettingsModalSnapshot().open) return;
        event.preventDefault();
        setCommandBoardSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [boardServer, modal, pendingMove, personHoldMove, quickAddOpen, searchOpen, searchQuery, selectedCard, store.open, visible]);

  const inTriage = store.viewMode === "triage";
  // Grouped lanes still share the board unless filtered to one owner.
  const presenceOwner = store.selectedCommodores.size === 1 ? [...store.selectedCommodores][0] : undefined;
  const presence = useMemo(
    () => createFlowPresence(boardServer, inTriage
      ? { kind: "review-queue", scopeId: presenceOwner ?? "all" }
      : { kind: "board", boardId: presenceOwner ?? "unified" }),
    [boardServer, inTriage, presenceOwner],
  );
  const listedCount = useMemo(() => board.items.reduce((count, item) => count + Number(!item.objective.archived), 0), [board.items]);
  const firstRequest = store.firstRequest;
  useEffect(() => {
    if (firstRequest && listedCount) setFirstObjectiveRequest(null, boardServer);
  }, [boardServer, firstRequest, listedCount]);
  const trimmedSearch = searchQuery.trim();
  const query = trimmedSearch.toLowerCase();
  const boardOpenAsks = board.openAsks ?? NO_CARD_ASKS;
  // 질문은 카드에 연결만 한다. 대기함에서는 같은 질문을 별도 항목으로 한 번만 센다.
  const asksByCard = useMemo(() => {
    const grouped = new Map<string, CommandBoardOpenAsk[]>();
    for (const row of boardOpenAsks) {
      if (!row.objectiveId || itemMap.get(row.objectiveId)?.commodoreId !== row.commodoreId) continue;
      const group = grouped.get(row.objectiveId);
      if (group) group.push(row);
      else grouped.set(row.objectiveId, [row]);
    }
    return grouped;
  }, [boardOpenAsks, itemMap]);
  // 사령관별 건수와 화면에 그릴 카드가 같은 검색 결과를 쓴다.
  const allFilteredItems = useMemo(() => {
    if (!onlyAttention && !onlyDue && !onlyOverdue && !query) return board.items;
    return board.items.filter((item) => {
      if (onlyAttention && !item.needsAttention && !asksByCard.has(item.id)) return false;
      if (onlyDue && item.due === null) return false;
      if (onlyOverdue && item.due?.overdue !== true) return false;
      if (query) {
        const comm = commodoreMap.get(item.commodoreId);
        const hay = cardSearchText(item.title, item.note, comm?.name ?? "").toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [asksByCard, board.items, commodoreMap, onlyAttention, onlyDue, onlyOverdue, query]);

  const allFiltered = useMemo(() => allFilteredItems.filter((item) => !item.objective.archived), [allFilteredItems]);
  const matchingItems = useMemo(() => store.selectedCommodores.size
    ? allFilteredItems.filter((item) => store.selectedCommodores.has(item.commodoreId))
    : allFilteredItems, [allFilteredItems, store.selectedCommodores]);
  const visibleItems = useMemo(() => matchingItems === allFilteredItems
    ? allFiltered
    : matchingItems.filter((item) => !item.objective.archived), [allFiltered, allFilteredItems, matchingItems]);
  const visibleQuestionCount = onlyAttention && !inTriage
    ? visibleItems.reduce((count, item) => count + (asksByCard.get(item.id)?.length ?? 0), 0)
    : 0;
  const itemsByColumn = useMemo(() => groupByColumn(visibleItems), [visibleItems]);
  const doneVisible = itemsByColumn.get("done")!;
  const triageItems = useMemo(() => selectTriageItems(matchingItems), [matchingItems]);
  const triageAsks = useMemo(
    () => selectTriageOpenAsks(boardOpenAsks, {
      selectedCommodores: store.selectedCommodores,
      searchQuery,
      onlyDue,
      onlyOverdue,
    }),
    [boardOpenAsks, onlyDue, onlyOverdue, searchQuery, store.selectedCommodores],
  );
  const allFilteredTriageItems = useMemo(() => matchingItems === allFilteredItems
    ? triageItems
    : selectTriageItems(allFilteredItems), [allFilteredItems, matchingItems, triageItems]);
  const allFilteredTriageAsks = useMemo(() => store.selectedCommodores.size
    ? selectTriageOpenAsks(boardOpenAsks, { searchQuery, onlyDue, onlyOverdue })
    : triageAsks, [boardOpenAsks, onlyDue, onlyOverdue, searchQuery, store.selectedCommodores, triageAsks]);
  const personItems = useMemo(() => triageItems.filter((item) => board.personObjectiveIds.has(item.id)), [board.personObjectiveIds, triageItems]);
  const commodoreItems = useMemo(() => triageItems.filter((item) => !board.personObjectiveIds.has(item.id)), [board.personObjectiveIds, triageItems]);
  const personTotal = triageAsks.length + personItems.length;
  const packetEntries = useMemo<readonly DecisionPacketObjectiveEntry[]>(
    () => [...personItems, ...commodoreItems].map((item) => ({
      id: item.id,
      commodoreId: item.commodoreId,
      commodoreName: commodoreMap.get(item.commodoreId)?.name ?? t("sidebar.commodore.fallback"),
      title: item.title,
      column: item.column,
      due: item.due,
      reviewNote: item.reviewNote,
      updatedAt: item.updatedAt,
    })),
    [commodoreMap, t, personItems, commodoreItems],
  );
  const packetAsks = useMemo<readonly DecisionPacketAskEntry[]>(
    () => triageAsks.map((item) => ({
      commodoreId: item.commodoreId,
      commodoreName: item.commodoreName,
      ask: item.ask,
    })),
    [triageAsks],
  );
  const packetCommodoreIds = useMemo(
    () => board.commodores
      .filter((comm) => store.selectedCommodores.size === 0 || store.selectedCommodores.has(comm.id))
      .map((comm) => comm.id),
    [board.commodores, store.selectedCommodores],
  );
  const packetFilterKey = useMemo(
    // 머신이 끊겨 빠진 항목은 처리한 것으로 세지 않는다.
    () => `${packetCommodoreIds.join(",")}|${searchQuery.trim()}|${onlyAttention ? 1 : 0}|${onlyDue ? 1 : 0}|${onlyOverdue ? 1 : 0}|${board.offMachines.map(({ id }) => id).join(",")}`,
    [board.offMachines, onlyAttention, onlyDue, onlyOverdue, packetCommodoreIds, searchQuery],
  );
  const packetCommodoreNames = useMemo(
    () => new Map(board.commodores.map((comm) => [comm.id, comm.name])),
    [board.commodores],
  );
  const triageItemIdSet = useMemo(() => new Set(triageItems.map((item) => item.id)), [triageItems]);
  useLayoutEffect(() => {
    if (!inTriage || triageMode !== "list" || !selectedCardId || triageItemIdSet.has(selectedCardId)) return;
    // 끊긴 머신의 카드는 다시 이어지면 돌아온다. 고른 것을 버리지 않는다.
    if (board.offMachines.length > 0 && !itemMap.has(selectedCardId)) return;
    setCommandBoardSelectedCardId(null, boardServer);
  }, [board.offMachines, boardServer, inTriage, itemMap, selectedCardId, triageItemIdSet, triageMode]);
  const resetTriageScrollTop = useCallback(() => {
    if (triageScrollRef.current) triageScrollRef.current.scrollTop = 0;
  }, []);
  const openDecisionPacketFor = useCallback((objectiveId: string | null = null) => {
    setCommandBoardSelectedCardId(null);
    setPendingMove(null);
    setMoveBarError(null);
    setPersonHoldMove(null);
    if (store.viewMode !== "triage") setCommandBoardViewMode("triage");
    setPacketFocus((prev) => ({ id: objectiveId, nonce: prev.nonce + 1 }));
    setTriageMode("packet");
    resetTriageScrollTop();
    requestAnimationFrame(resetTriageScrollTop);
  }, [resetTriageScrollTop, store.viewMode]);
  const filteredTriageTotal = triageItems.length + triageAsks.length;
  const unfilteredTriageTotal = typeof board.counts.attention === "number"
    ? board.counts.attention
    : selectTriageItems(board.items).length + boardOpenAsks.length;
  const headerCount = inTriage ? filteredTriageTotal : visibleItems.length;
  const scopeTotalCount = inTriage ? unfilteredTriageTotal : listedCount;

  const activeFilterCount = store.selectedCommodores.size
    + (onlyAttention ? 1 : 0)
    + (onlyDue ? 1 : 0)
    + (onlyOverdue ? 1 : 0)
    + (trimmedSearch.length > 0 ? 1 : 0);
  const isFiltered = activeFilterCount > 0;
  const sectionId = useId();
  // 보기 전환이나 검색 해제 후에도 선택한 완료 카드가 접힌 목록 뒤로 사라지지 않게 한다.
  const selectedDone = !isFiltered && !inTriage && selectedCard?.column === "done" ? selectedCard : null;
  const selectedDoneKey = store.viewMode === "commodore" ? selectedDone?.commodoreId : "unified";
  const selectedInTail = selectedDone && doneVisible
    .filter((item) => selectedDoneKey === "unified" || item.commodoreId === selectedDoneKey)
    .findIndex((item) => item.id === selectedDone.id) >= DONE_PREVIEW_COUNT ? selectedDone.id : null;
  useLayoutEffect(() => {
    if (selectedInTail && selectedDoneKey) setCommandBoardDoneExpanded(selectedDoneKey, true, boardServer);
  }, [boardServer, selectedDoneKey, selectedInTail]);

  const showFilteredDockBadge = isFiltered && filteredTriageTotal !== unfilteredTriageTotal;
  const dockBadgeText = showFilteredDockBadge
    ? `${filteredTriageTotal}/${unfilteredTriageTotal}`
    : filteredTriageTotal > 0
      ? String(filteredTriageTotal)
      : null;

  const clearAllFilters = useCallback(() => {
    clearCommandBoardFilters();
  }, []);

  const hasCommodores = board.commodores.length > 0;
  // 결과가 없는 동안에도 필터 해제 시 복원할 원래 위치를 유지한다.
  const noMatches = !inTriage && listedCount > 0 && isFiltered && visibleItems.length === 0;
  const scrollReady = hasCommodores && !noMatches && (store.viewMode !== "unified" || listedCount > 0);
  const scrollFilters = {
    key: JSON.stringify([[...store.selectedCommodores].sort(), query, onlyAttention, onlyDue, onlyOverdue]),
    count: activeFilterCount,
  };
  const scrollSignature = visibleItems.length + collapsedLanes.size * 1000;
  const cardFlipSignature = useMemo(() => {
    const quickSignature = `quick:${quickInstructCardId ?? ""}:${quickTrayExitNonce}`;
    if (store.viewMode === "triage") {
      if (packetMotion.mounted) return "triage:packet";
      return `triage:${triageItems.map((item) => item.id).join(",")}:${quickSignature}`;
    }
    return `${store.viewMode}:${visibleItems.map((item) => `${item.id}@${item.column}`).join(",")}:${[...collapsedLanes].sort().join(",")}:${quickSignature}`;
  }, [collapsedLanes, packetMotion.mounted, quickInstructCardId, quickTrayExitNonce, store.viewMode, triageItems, visibleItems]);
  useCardFlipMotion(stageMainRef, store.viewMode, cardFlipSignature);
  useCommandBoardScrollMemory(boardServer, hasCommodores && store.viewMode === "unified" ? "command-board:canvas" : null, canvasScrollRef, scrollReady, scrollSignature, scrollFilters);
  useCommandBoardScrollMemory(boardServer, hasCommodores && store.viewMode === "unified" ? "command-board:col:fresh" : null, colListFreshRef, scrollReady, scrollSignature, scrollFilters);
  useCommandBoardScrollMemory(boardServer, hasCommodores && store.viewMode === "unified" ? "command-board:col:active" : null, colListActiveRef, scrollReady, scrollSignature, scrollFilters);
  useCommandBoardScrollMemory(boardServer, hasCommodores && store.viewMode === "unified" ? "command-board:col:review" : null, colListReviewRef, scrollReady, scrollSignature, scrollFilters);
  useCommandBoardScrollMemory(boardServer, hasCommodores && store.viewMode === "unified" ? "command-board:col:done" : null, colListDoneRef, scrollReady, scrollSignature, scrollFilters);
  useCommandBoardScrollMemory(boardServer, hasCommodores && store.viewMode === "commodore" ? "command-board:swim" : null, swimScrollRef, scrollReady, scrollSignature, scrollFilters);
  useCommandBoardScrollMemory(boardServer, hasCommodores && store.viewMode === "triage" ? "command-board:triage" : null, triageScrollRef, scrollReady, filteredTriageTotal);

  // 네 열이 한꺼번에 서지 못하면 보던 열로 돌아온다. 처음에는 진행 중인 일부터, 없으면 목표가 있는 열부터 보인다.
  const [shownColumn, setShownColumn] = useState<CommandBoardColumnId | null>(null);
  const activatedColumnButtonRef = useRef<HTMLButtonElement | null>(null);
  const boardReady = store.viewMode === "unified" && scrollReady;
  const narrowColsRef = useRef<HTMLElement | null>(null);
  // 검색 중 첫 자동 이동 전의 열을 보관하되, 직접 고른 열은 검색을 지워도 유지한다.
  const searchOrigin = useRef<CommandBoardColumnId | "manual" | null>(null);
  useLayoutEffect(() => { searchOrigin.current = null; }, [boardServer]);
  useLayoutEffect(() => {
    if (trimmedSearch) return;
    const origin = searchOrigin.current;
    searchOrigin.current = null;
    if (!origin || origin === "manual") return;
    if (canvasScrollRef.current && !narrowColsRef.current?.offsetWidth) return;
    // 결과가 없어 캔버스가 사라졌다면 다시 마운트할 때도 원래 열에서 시작한다.
    rememberCommandBoardColumn(origin, boardServer);
    alignBoardColumn(canvasScrollRef.current, origin);
  }, [boardServer, trimmedSearch]);

  const revealSearchColumn = () => {
    if (!trimmedSearch || !shownColumn || !narrowColsRef.current?.offsetWidth || searchOrigin.current === "manual") return;
    const target = visibleItems[0]?.column;
    if (!target || target === shownColumn || visibleItems.some((item) => item.column !== target)) return;
    searchOrigin.current ??= shownColumn;
    alignBoardColumn(canvasScrollRef.current, target);
  };

  useLayoutEffect(() => {
    const canvas = canvasScrollRef.current;
    if (!boardReady || !canvas) return undefined;
    const columns = [...canvas.querySelectorAll<HTMLElement>(".command-board-col[data-command-board-col]")];
    const read = (): void => {
      if (canvas.scrollWidth <= canvas.clientWidth + 1) {
        setShownColumn(null);
        return;
      }
      const atEnd = canvas.scrollLeft >= canvas.scrollWidth - canvas.clientWidth - 2;
      const edge = canvas.getBoundingClientRect().left + canvas.clientWidth / 3;
      const current = atEnd ? columns.at(-1) : columns.filter((column) => column.getBoundingClientRect().left <= edge).at(-1) ?? columns[0];
      const id = current?.dataset.commandBoardCol as CommandBoardColumnId | undefined;
      if (!id) return;
      setShownColumn(id);
      rememberCommandBoardColumn(id, boardServer);
    };
    const seen = readCommandBoardColumn(boardServer);
    const filled = (id: CommandBoardColumnId): boolean => columns.some((column) => column.dataset.commandBoardCol === id && column.querySelector("[data-command-board-card]") !== null);
    const first = seen ?? (["active", "fresh", "review", "done"] as const).find(filled);
    const start = columns.find((column) => column.dataset.commandBoardCol === first);
    if (start) canvas.scrollLeft += start.getBoundingClientRect().left - canvas.getBoundingClientRect().left - Number.parseFloat(getComputedStyle(canvas).paddingLeft || "0");
    read();
    canvas.addEventListener("scroll", read, { passive: true });
    return () => canvas.removeEventListener("scroll", read);
  }, [boardServer, boardReady]);

  // 스크롤 기억을 먼저 복원한 뒤 이미 보이는 항목은 움직이지 않고 키보드 초점만 돌려준다.
  useLayoutEffect(() => {
    const resume = store.resumeReview;
    const root = triageScrollRef.current;
    if (!resume || !root || !scrollReady) return;
    if (resume.mode === "list") {
      const targets = new Map<string, HTMLElement>();
      for (const button of root.querySelectorAll<HTMLElement>("[data-command-board-ask]")) {
        targets.set(`ask:${button.dataset.commandBoardAsk}`, button);
      }
      for (const card of root.querySelectorAll<HTMLElement>("[data-command-board-card]")) {
        const button = card.querySelector<HTMLElement>(".command-board-card-title");
        if (button) targets.set(`objective:${card.dataset.commandBoardCard}`, button);
      }
      const key = resumeReviewKey(resume, new Set(targets.keys()));
      const target = key ? targets.get(key) : targets.values().next().value;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    clearCommandBoardReview(boardServer);
  }, [boardServer, scrollReady, store.resumeReview]);

  const colListRefFor = (colId: CommandBoardColumnId): RefObject<HTMLDivElement | null> => {
    switch (colId) {
      case "fresh": return colListFreshRef;
      case "active": return colListActiveRef;
      case "review": return colListReviewRef;
      case "done": return colListDoneRef;
    }
  };

  const handleOpenCommodoreChat = useCallback((commodoreId: string, ask?: DecisionPacketAskEntry["ask"], packet?: DecisionPacketResume) => {
    standOn(serverOf(commodoreId));
    setExpandedObjective(commodoreId, null);
    if (ask) setCommandBoardSelectedCardId(null);
    if (ask) {
      // 목록과 패킷 모두 질문, 넘겨받은 판단, 사령관 확인 순서다. 복귀 때 실제 대기 항목과 대조한다.
      const review = packet ?? {
        keys: [
          ...triageAsks.map((row) => `ask:${row.commodoreId}:${row.id}`),
          ...[...personItems, ...commodoreItems].map((row) => `objective:${row.id}`),
        ],
        index: triageAsks.findIndex((row) => row.commodoreId === commodoreId && row.id === ask.id),
        resolvedCount: 0,
      };
      leaveCommandBoardForReview({ ...review, mode: packet ? "packet" : "list", triage: inTriage, commodoreId, askId: ask.id });
    }
    navigation.openCommodore(commodoreId);
  }, [commodoreItems, inTriage, navigation, personItems, serverOf, triageAsks]);

  const handleOpenSentMessage = useCallback(({ commodoreId, receipt }: Pick<ToastNotice, "commodoreId" | "receipt">) => {
    if (!commodoreId) return;
    standOn(serverOf(commodoreId));
    setExpandedObjective(commodoreId, null);
    navigation.openCommodore(commodoreId);
    if (receipt) revealCommodoreTurn(commodoreId, receipt.at, receipt.entryId, "message");
  }, [navigation, serverOf]);

  const handleOpenObjectiveChat = navigation.openObjective;
  const here = useContext(InPlaceNavigationContext);

  const defaultCreateCommodoreId = useCallback((preferred: string | null = null): string | null => {
    const ready = (id: string) => commodoreMap.get(id)?.off === false;
    if (preferred && ready(preferred)) return preferred;
    if (store.selectedCommodores.size === 1) {
      const [only] = store.selectedCommodores;
      if (only && ready(only)) return only;
    }
    const current = navigation.currentCommodoreId;
    if (current && ready(current)) return current;
    return reachable[0]?.id ?? null;
  }, [commodoreMap, navigation.currentCommodoreId, reachable, store.selectedCommodores]);

  const openMoveConfirmBar = useCallback((item: CommandBoardCardItem, to: CommandBoardColumnId, label: string, prompt: string) => {
    setToast(null);
    setCommandBoardSelectedCardId(null);
    setPersonHoldMove(null);
    setMoveBarError(null);
    setClosingMove(null);
    setPendingMove({
      cardId: item.id,
      from: item.column,
      to,
      label,
      prompt,
    });
    requestAnimationFrame(() => {
      const input = moveInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }, []);

  // personHold 제자리 판단 모달에서 사람 결정이 끝나면 즉시 사령관 이동 흐름으로 이어 준다.
  useEffect(() => {
    if (!personHoldMove) return;
    const item = itemMap.get(personHoldMove.cardId);
    if (!item) {
      setPersonHoldMove(null);
      return;
    }
    if (item.personHolds.length > 0) return;
    const targetCol = personHoldMove.to;
    const targetColMeta = COMMAND_BOARD_COLUMNS.find((c) => c.id === targetCol);
    setPersonHoldMove(null);
    if (item.column === targetCol) {
      if (targetColMeta) showToast({ text: t("commandBoard.move.personHoldResolved", { col: t(targetColMeta.labelKey) }) });
      return;
    }
    const nextRule = resolveCommandBoardMove(item.column, targetCol);
    if (nextRule?.allowed) {
      openMoveConfirmBar(item, targetCol, t(nextRule.labelKey), t(nextRule.promptKey));
      return;
    }
    if (targetColMeta) {
      showToast({ text: t("commandBoard.move.personHoldResolvedBlocked", { col: t(targetColMeta.labelKey) }), warn: true });
    }
  }, [itemMap, openMoveConfirmBar, personHoldMove, showToast, t]);

  const handleDispatchCard = useCallback(async (
    item: CommandBoardCardItem,
    prompt: string | CommodoreReferenceValue,
    targetColumn: CommandBoardColumnId | null = null,
  ) => {
    const commodore = commodoreMap.get(item.commodoreId) ?? null;
    const commName = commodore?.name ?? t("sidebar.commodore.fallback");
    const finish = beginDispatch(item, targetColumn);
    if (!finish) throw new Error(t("commandBoard.card.dispatching", { name: commName }));
    setToast(null);
    try {
      const receipt = await dispatchObjectivePrompt(item.commodoreId, item.id, prompt, item.server);
      finish(true, receipt);
      if (boardServer !== getFleetLead()) return;
      showToast({ text: t("commandBoard.toast.sent", { name: commName, title: item.title }), commodoreId: item.commodoreId, receipt });
    } catch (caught) {
      finish(false);
      throw caught;
    }
  }, [boardServer, beginDispatch, commodoreMap, showToast, t]);

  const handleObjectiveSent = useCallback((commodoreId: string, receipt: CommodoreMessageReceipt | undefined, text: string) => {
    if (boardServer !== getFleetLead()) return;
    const name = commodoreMap.get(commodoreId)?.name ?? t("sidebar.commodore.fallback");
    if (!listedCount) setFirstObjectiveRequest({ commodoreId, name, text, receipt }, boardServer);
    showToast({ text: t("commandBoard.toast.sentNew", { name }), commodoreId, receipt });
  }, [boardServer, commodoreMap, listedCount, showToast, t]);

  const startObjective = (commodoreId: string | null) => {
    if (navigation.newObjective && commodoreId !== null) navigation.newObjective(commodoreId);
    else setModal({ kind: "create", defaultCommodoreId: commodoreId });
  };

  // 대화의 입력창에서 보내고 돌아왔으면 여기서 보낸 것처럼 알린다.
  useEffect(() => {
    const sent = takeSentGoal(boardServer);
    if (sent) handleObjectiveSent(sent.commodoreId, sent.receipt, sent.text);
  }, [boardServer, handleObjectiveSent]);

  const triggerMoveIntent = useCallback((cardId: string, to: CommandBoardColumnId) => {
    const item = itemMap.get(cardId);
    if (!item || item.column === to) return;
    const rule = resolveCommandBoardMove(item.column, to);
    if (!rule) return;
    if (!rule.allowed) {
      showToast({
        text: t(rule.reasonKey),
        warn: true,
        ...(to === "fresh" && item.column === "active" ? {
          action: { label: t("commandBoard.quick.button"), run: () => setQuickInstructCardId(cardId) },
        } : {}),
      });
      return;
    }
    setQuickInstructCardId(null);
    if (item.personHolds.length > 0) {
      setToast(null);
      setCommandBoardSelectedCardId(null);
      setPendingMove(null);
      setMoveBarError(null);
      setPersonHoldMove({ cardId: item.id, from: item.column, to });
      return;
    }
    openMoveConfirmBar(item, to, t(rule.labelKey), t(rule.promptKey));
  }, [itemMap, openMoveConfirmBar, showToast, t]);

  const submitPendingMove = useCallback(async () => {
    if (!pendingMove || moveSubmitting.current) return;
    const item = itemMap.get(pendingMove.cardId);
    const clean = pendingMove.prompt.trim();
    if (!item || !clean) {
      setMoveBarError(t("commandBoard.error.emptyPrompt"));
      moveInputRef.current?.focus();
      return;
    }
    moveSubmitting.current = true;
    setSendingMove(true);
    setMoveBarError(null);
    try {
      await handleDispatchCard(item, clean, pendingMove.to);
      closeMove();
    } catch (caught) {
      const code = caught instanceof Error && caught.message ? caught.message : "failed";
      setMoveBarError(t("commandBoard.error.sendFailed", { code }));
    } finally {
      moveSubmitting.current = false;
      setSendingMove(false);
    }
  }, [closeMove, handleDispatchCard, itemMap, pendingMove, t]);

  const toggleLane = useCallback((commodoreId: string) => {
    toggleCommandBoardLaneCollapsed(commodoreId);
  }, []);

  const handleOpenCard = useCallback((
    cardId: string,
    trigger: HTMLElement | null,
    target?: CardTarget,
    section?: OpenObjectiveDetailRequest["section"],
    fallbackTrigger?: HTMLElement | null,
  ) => {
    if (canvasScrollRef.current && beforeDetailLeft.current === null) {
      beforeDetailLeft.current = canvasScrollRef.current.scrollLeft;
    }
    setCardTarget(target);
    setSheetSection(section);
    setSheetFocusNonce((n) => n + 1);
    lastOpenedCardTriggerRef.current = trigger;
    lastOpenedCardFallbackRef.current = fallbackTrigger ?? trigger;
    setPendingMove(null);
    setMoveBarError(null);
    setPersonHoldMove(null);
    setQuickInstructCardId(null);
    setFilterOpen(false);
    setDoneMenuOpen(false);
    setCommandBoardSelectedCardId(cardId);
  }, []);

  const handleQuickTrayExited = useCallback(() => {
    setQuickTrayExitNonce((n) => n + 1);
  }, []);

  // 카드마다 다른 인자는 카드 안에서 묶는다. 보드의 다른 팝업이나 선택이 바뀌어도 같은 동작을 쓴다.
  const cardActionsFor = useCallback((item: CommandBoardCardItem, dispatch: CommandBoardPendingDispatch | null): CardActions => ({
    onAnswer: (ask) => handleOpenCommodoreChat(item.commodoreId, ask),
    onCheckMove: () => handleOpenSentMessage({ commodoreId: item.commodoreId, receipt: dispatch?.receipt }),
    onQuickOpenChange: (open) => {
      setQuickInstructCardId((prev) => (open ? item.id : prev === item.id ? null : prev));
    },
    onQuickDispatch: (value) => handleDispatchCard(item, value),
    onQuickTrayExited: handleQuickTrayExited,
    onSelect: (el, target, section, fallback) => handleOpenCard(item.id, el, target, section, fallback),
    onOpenPacket: inTriage ? () => openDecisionPacketFor(item.id) : undefined,
    onMoveTo: dispatch?.acceptedAt === null ? undefined : (to) => triggerMoveIntent(item.id, to),
    onSettleEnd: () => clearCardSettle(item.id),
    onDragStart: (event) => {
      setQuickInstructCardId(null);
      const rect = event.currentTarget.getBoundingClientRect();
      setDragCardId(item.id);
      setDragCardHeight(rect.height > 0 ? Math.round(rect.height) : null);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", item.id);
      if (!prefersReducedMotion() && typeof event.dataTransfer.setDragImage === "function" && rect.width > 0) {
        const ghost = event.currentTarget.cloneNode(true) as HTMLElement;
        ghost.style.position = "fixed";
        ghost.style.top = "-10000px";
        ghost.style.left = "-10000px";
        ghost.style.width = `${rect.width}px`;
        ghost.style.margin = "0";
        ghost.style.pointerEvents = "none";
        ghost.style.transform = "rotate(-1.5deg) scale(1.02)";
        ghost.style.boxShadow = "0 12px 26px rgb(0 0 0 / 38%)";
        ghost.style.opacity = "0.96";
        document.body.appendChild(ghost);
        const offsetX = Math.max(12, Math.min(rect.width - 12, event.clientX - rect.left));
        const offsetY = Math.max(12, Math.min(rect.height - 12, event.clientY - rect.top));
        event.dataTransfer.setDragImage(ghost, offsetX, offsetY);
        requestAnimationFrame(() => ghost.remove());
      }
    },
    onDragEnd: () => {
      setDragCardId(null);
      setDragCardHeight(null);
      setDragOverCol(null);
      setDragOverLane(null);
      triggerCardSettle(item.id);
    },
  }), [clearCardSettle, handleDispatchCard, handleOpenCard, handleOpenCommodoreChat, handleOpenSentMessage, handleQuickTrayExited, inTriage, openDecisionPacketFor, triggerCardSettle, triggerMoveIntent]);

  const renderCard = (
    item: CommandBoardCardItem,
    options?: {
      readonly folded?: boolean;
      readonly hideCommodore?: boolean;
      readonly draggable?: boolean;
      readonly showColumnBadge?: boolean;
    },
  ) => {
    const commodore = commodoreMap.get(item.commodoreId);
    if (!commodore) return null;
    const tone = toneOf(commodoreAvatarKey(commodore.id));
    const instruction = store.instructions.get(cardDraftKey(item.commodoreId, item.id));
    const pendingDispatch = dispatchFor(item) ?? (instruction && { ...instruction, fromColumn: item.column, targetColumn: null }) ?? null;
    const sending = pendingDispatch?.acceptedAt === null;
    const movePending = pendingMove?.cardId === item.id || personHoldMove?.cardId === item.id || sending || !!pendingDispatch?.targetColumn;
    const draggable = options?.draggable === true && !sending;
    return (
      <ServerScope key={item.id} server={item.server}><CommandBoardCard
        query={query}
        cardRef={options?.folded ? undefined : presence?.anchor}
        item={item}
        commodore={commodore}
        tone={tone}
        language={language}
        selected={selectedCardId === item.id}
        dragging={dragCardId === item.id}
        settling={settlingCardIds.has(item.id)}
        movePending={movePending}
        pendingDispatch={pendingDispatch}
        asks={inTriage ? NO_CARD_ASKS : asksByCard.get(item.id) ?? NO_CARD_ASKS}
        hideCommodore={options?.hideCommodore === true}
        showColumnBadge={options?.showColumnBadge === true}
        draggable={draggable}
        quickOpen={quickInstructCardId === item.id}
        actionsFor={cardActionsFor}
      /></ServerScope>
    );
  };

  const renderColumnCards = (items: readonly CommandBoardCardItem[], commodoreId?: string) => {
    const options = { hideCommodore: !!commodoreId, draggable: true };
    const card = (item: CommandBoardCardItem) => renderCard(item, options);
    if (isFiltered || items[0]?.column !== "done" || items.length <= DONE_PREVIEW_COUNT) return items.map(card);

    const key = commodoreId ?? "unified";
    const expanded = store.expandedDone.has(key);
    const remaining = items.slice(DONE_PREVIEW_COUNT);
    return (
      <>
        {items.slice(0, DONE_PREVIEW_COUNT).map(card)}
        <div className="command-board-done-more">
          <ObjectiveStatusSection
            section="completed"
            idBase={`${sectionId}-${key}`}
            label={expanded ? t("commandBoard.done.less") : t("commandBoard.done.more", { n: remaining.length })}
            open={expanded}
            onToggle={() => {
              if (expanded && !commodoreId) restoreDonePreview(colListDoneRef.current);
              setCommandBoardDoneExpanded(key, !expanded, boardServer);
            }}
          >
            {remaining.map((item) => renderCard(item, { ...options, folded: !expanded }))}
          </ObjectiveStatusSection>
        </div>
      </>
    );
  };

  const renderTriageCard = (item: CommandBoardCardItem) => renderCard(item, { showColumnBadge: true });

  const columnDropClass = (colId: CommandBoardColumnId): string => {
    if (!dragCardId || dragOverCol !== colId) return "";
    const dragged = itemMap.get(dragCardId);
    if (!dragged || dragged.column === colId) return "";
    const rule = resolveCommandBoardMove(dragged.column, colId);
    if (!rule) return "";
    return rule.allowed ? " is-drop-valid" : " is-drop-invalid";
  };

  const handleColumnDragOver = (event: DragEvent<HTMLElement>, colId: CommandBoardColumnId) => {
    if (!dragCardId) return;
    event.preventDefault();
    if (dragOverCol !== colId) setDragOverCol(colId);
  };

  const handleColumnDrop = (event: DragEvent<HTMLElement>, colId: CommandBoardColumnId) => {
    event.preventDefault();
    const droppedId = dragCardId ?? event.dataTransfer.getData("text/plain");
    setDragCardId(null);
    setDragCardHeight(null);
    setDragOverCol(null);
    setDragOverLane(null);
    if (droppedId) {
      triggerCardSettle(droppedId);
      triggerMoveIntent(droppedId, colId);
    }
  };

  const laneCellDropClass = (commodoreId: string, colId: CommandBoardColumnId): string => {
    if (!dragCardId || dragOverLane?.commodoreId !== commodoreId || dragOverLane.col !== colId) return "";
    const dragged = itemMap.get(dragCardId);
    if (!dragged) return "";
    if (dragged.commodoreId !== commodoreId) return " is-drop-invalid";
    if (dragged.column === colId) return "";
    const rule = resolveCommandBoardMove(dragged.column, colId);
    if (!rule) return "";
    return rule.allowed ? " is-drop-valid" : " is-drop-invalid";
  };

  const handleLaneDragOver = (event: DragEvent<HTMLElement>, commodoreId: string, colId: CommandBoardColumnId) => {
    if (!dragCardId) return;
    event.preventDefault();
    if (dragOverLane?.commodoreId !== commodoreId || dragOverLane.col !== colId) {
      setDragOverLane({ commodoreId, col: colId });
    }
  };

  const handleLaneDrop = (event: DragEvent<HTMLElement>, commodoreId: string, colId: CommandBoardColumnId) => {
    event.preventDefault();
    const droppedId = dragCardId ?? event.dataTransfer.getData("text/plain");
    setDragCardId(null);
    setDragCardHeight(null);
    setDragOverCol(null);
    setDragOverLane(null);
    if (!droppedId) return;
    triggerCardSettle(droppedId);
    const dropped = itemMap.get(droppedId);
    if (!dropped || dropped.commodoreId !== commodoreId) return;
    triggerMoveIntent(dropped.id, colId);
  };

  const renderQuickFilter = (
    label: string,
    checked: boolean,
    setChecked: (value: boolean) => void,
    tone?: "is-attention" | "is-overdue",
  ) => (
    <button
      type="button"
      className={`command-board-filter-btn${tone ? ` ${tone}` : ""}${checked ? " is-active" : ""}`}
      aria-pressed={checked}
      onClick={() => setChecked(!checked)}
    >
      <span className={`command-board-checkbox${checked ? " is-checked" : ""}`} aria-hidden="true">
        {checked ? <CheckMarkGlyph /> : null}
      </span>
      <span>{label}</span>
    </button>
  );

  const renderQuickAddButton = (onClick: () => void) => (
    <button type="button" className="command-board-quick-add-btn" onClick={onClick}>
      <PlusGlyph />
      <span>{t("commandBoard.quickAdd.button")}</span>
    </button>
  );

  const pendingMoveItem = presentedMove ? itemMap.get(presentedMove.cardId) ?? null : null;
  const pendingMoveCommodore = pendingMoveItem ? commodoreMap.get(pendingMoveItem.commodoreId) ?? null : null;
  const personHoldMoveItem = personHoldMove ? itemMap.get(personHoldMove.cardId) ?? null : null;
  const personHoldMoveCommodore = personHoldMoveItem ? commodoreMap.get(personHoldMoveItem.commodoreId) ?? null : null;

  const holdsEscape = filterOpen || doneMenuOpen || quickAddOpen || searchOpen || searchQuery !== ""
    || selectedCard !== null || modal !== null || pendingMove !== null || personHoldMove !== null || quickInstructCardId !== null;

  const doneMenu = (
    <div className="command-board-popover-anchor" ref={doneMenuAnchorRef}>
      <button
        type="button"
        className="command-board-col-btn is-icon"
        aria-label={t("commandBoard.done.menuAria")}
        aria-expanded={doneMenuOpen}
        aria-haspopup="menu"
        onClick={() => {
          setDoneMenuOpen((v) => !v);
          setFilterOpen(false);
        }}
      >
        <DotsGlyph />
      </button>
      {doneMenuMotion.mounted ? (
        <div
          className={`command-board-menu-popover${doneMenuMotion.closing ? " is-closing" : ""}`}
          data-motion-state={doneMenuMotion.motionState}
          role="menu"
          onAnimationEnd={(event) => {
            if (doneMenuMotion.closing && event.target === event.currentTarget) doneMenuMotion.finishClosing();
          }}
        >
          {doneVisible.length > 0 ? (
            <button
              type="button"
              role="menuitem"
              className="command-board-menu-item"
              onClick={() => {
                setDoneMenuOpen(false);
                setModal({ kind: "batch-done" });
              }}
            >
              {t("commandBoard.done.batchMenu")}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="command-board-menu-item"
            onClick={openArchive}
          >
            {archive.total > 0 ? t("commandBoard.done.openArchive", { n: archive.total }) : t("commandBoard.done.openArchiveEmpty")}
          </button>
        </div>
      ) : null}
    </div>
  );

  return (
    <FlowNavigationContext.Provider value={navigation}>
    {/* 안에서 열린 것이 있는 동안에는 바깥 창이 Esc를 가져가지 않는다. */}
    <div className="command-board-frame" data-holds-escape={holdsEscape || undefined}>
    <div ref={presence?.mount} className="command-board" data-command-board-view={store.viewMode} aria-label={t("commandBoard.aria")}>
      {/* 단일 52px 상단 헤더 — 좌측 제목·카운트, 중앙 Desktop 창 드래그 안전 여백, 우측 검색·필터 팝오버·새 목표 */}
      <header className={`command-board-shell-bar${searchOpen || searchQuery ? " is-search-open" : ""}`}>
        <div className="command-board-header-left">
          <span className="command-board-shell-mark" aria-hidden="true"><CommandBoardGlyph size={15} /></span>
          <h2 className="command-board-title">{t("commandBoard.title")}</h2>
          {board.commodores.length > 0 ? (
            <span className="command-board-count">{headerCount}</span>
          ) : null}
          <OffMachineNote servers={board.offMachines} />
        </div>

        {board.commodores.length > 0 ? (
          <div className="command-board-header-right">
            {searchOpen || searchQuery ? (
              <label className="command-board-search">
                <SearchGlyph />
                <input
                  ref={searchInputRef}
                  type="text"
                  className="command-board-search-input"
                  value={searchQuery}
                  onChange={(event) => setCommandBoardSearchQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                    revealSearchColumn();
                  }}
                  placeholder={t("commandBoard.searchPlaceholder")}
                  aria-label={t("commandBoard.searchAria")}
                />
                <button
                  type="button"
                  className="command-board-search-clear"
                  aria-label={t("commandBoard.searchClearAria")}
                  onClick={() => {
                    setCommandBoardSearchQuery("");
                    setCommandBoardSearchOpen(false);
                  }}
                >
                  <CloseGlyph />
                </button>
              </label>
            ) : (
              <button
                type="button"
                className="command-board-icon-btn"
                aria-label={t("commandBoard.searchOpenAria")}
                title={t("commandBoard.searchOpenAria")}
                onClick={() => {
                  setCommandBoardSearchOpen(true);
                  requestAnimationFrame(() => searchInputRef.current?.focus());
                }}
              >
                <SearchGlyph />
              </button>
            )}

            <div className="command-board-popover-anchor" ref={filterAnchorRef}>
              <button
                type="button"
                className={`command-board-filter-trigger${activeFilterCount > 0 || filterOpen ? " is-active" : ""}`}
                title={t("commandBoard.filter.button")}
                aria-expanded={filterOpen}
                aria-haspopup="dialog"
                onClick={() => {
                  const next = !filterOpen;
                  setFilterOpen(next);
                  setDoneMenuOpen(false);
                  if (next) requestAnimationFrame(() => filterSearchRef.current?.focus());
                }}
              >
                <FilterGlyph />
                <span className="command-board-filter-label">{t("commandBoard.filter.button")}</span>
                {activeFilterCount > 0 ? (
                  <span className="command-board-filter-badge">{activeFilterCount}</span>
                ) : null}
              </button>

              {filterMotion.mounted ? (
                <div
                  className={`command-board-popover${filterMotion.closing ? " is-closing" : ""}`}
                  data-motion-state={filterMotion.motionState}
                  role="dialog"
                  aria-label={t("commandBoard.filter.title")}
                  onAnimationEnd={(event) => {
                    if (filterMotion.closing && event.target === event.currentTarget) filterMotion.finishClosing();
                  }}
                >
                  <div className="command-board-popover-head">
                    <span className="command-board-popover-title">{t("commandBoard.filter.title")}</span>
                    <div className="command-board-popover-head-actions">
                      {activeFilterCount > 0 ? (
                        <button type="button" className="command-board-link-btn" onClick={clearAllFilters}>
                          {t("commandBoard.filter.clearAll")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="command-board-icon-btn is-compact"
                        aria-label={t("common.close")}
                        onClick={() => setFilterOpen(false)}
                      >
                        <CloseGlyph />
                      </button>
                    </div>
                  </div>

                  <div className="command-board-popover-section">
                    <span className="command-board-popover-label">{t("commandBoard.filter.quickSection")}</span>
                    <div className="command-board-popover-chips">
                      {renderQuickFilter(t("commandBoard.filterAttention"), onlyAttention, setCommandBoardOnlyAttention, "is-attention")}
                      {renderQuickFilter(t("commandBoard.filterDue"), onlyDue, setCommandBoardOnlyDue)}
                      {renderQuickFilter(t("commandBoard.filterOverdue"), onlyOverdue, setCommandBoardOnlyOverdue, "is-overdue")}
                    </div>
                  </div>

                  <div className="command-board-popover-section is-bordered">
                    <div className="command-board-popover-row-head">
                      <span className="command-board-popover-label">
                        {t("commandBoard.filter.commodoreSection", { n: board.commodores.length })}
                      </span>
                      {store.selectedCommodores.size > 0 ? (
                        <span className="command-board-popover-meta">
                          {t("commandBoard.filter.selectedCount", { n: store.selectedCommodores.size })}
                        </span>
                      ) : null}
                    </div>

                    <input
                      ref={filterSearchRef}
                      type="text"
                      className="command-board-popover-input"
                      value={filterCommodoreQuery}
                      onChange={(event) => setFilterCommodoreQuery(event.target.value)}
                      placeholder={t("commandBoard.filter.commodoreSearch")}
                      aria-label={t("commandBoard.filter.commodoreSearch")}
                    />

                    <div className="command-board-popover-list">
                      {(() => {
                        const fq = filterCommodoreQuery.trim().toLowerCase();
                        let matchedAny = false;
                        const nodes = board.sectionBuckets.map((bucket, bucketIndex) => {
                          const matched = bucket.commodores.filter((comm) => !fq || comm.name.toLowerCase().includes(fq));
                          if (matched.length === 0) return null;
                          matchedAny = true;
                          return (
                            <div key={bucket.id ?? `sec-${bucketIndex}`} className="command-board-popover-group">
                              {bucket.name !== null ? (
                                <div className="command-board-popover-sec-title">{bucket.name}</div>
                              ) : null}
                              {matched.map((comm) => {
                                const checked = store.selectedCommodores.has(comm.id);
                                const count = inTriage
                                  ? allFilteredTriageItems.filter((item) => item.commodoreId === comm.id).length
                                    + allFilteredTriageAsks.filter((ask) => ask.commodoreId === comm.id).length
                                  : allFiltered.filter((item) => item.commodoreId === comm.id).length;
                                return (
                                  <button
                                    key={comm.id}
                                    type="button"
                                    className={`command-board-popover-item${checked ? " is-active" : ""}${comm.off ? " is-off" : ""}`}
                                    aria-pressed={checked}
                                    onClick={() => toggleCommandBoardCommodoreFilter(comm.id)}
                                  >
                                    <span className={`command-board-checkbox${checked ? " is-checked" : ""}`} aria-hidden="true">
                                      {checked ? <CheckMarkGlyph /> : null}
                                    </span>
                                    <BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "idle"} size={18} />
                                    <span className="command-board-popover-item-name">{comm.name}</span>
                                    <MachineMark commodore={comm} />
                                    <span className="command-board-popover-item-count">{count}</span>
                                  </button>
                                );
                              })}
                            </div>
                          );
                        });
                        return matchedAny ? nodes : (
                          <div className="command-board-popover-empty">{t("commandBoard.filter.noMatch")}</div>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              className="command-board-filter-trigger command-board-archive-btn"
              aria-haspopup="dialog"
              onClick={openArchive}
            >
              <ArchiveGlyph />
              <span>{archive.total > 0 ? t("commandBoard.done.openArchive", { n: archive.total }) : t("commandBoard.done.openArchiveEmpty")}</span>
            </button>

            <button
              type="button"
              className="command-board-primary-btn"
              onClick={() => startObjective(defaultCreateCommodoreId())}
            >
              <PlusGlyph />
              <span>{t("commandBoard.newObjectiveShort")}</span>
            </button>
          </div>
        ) : null}
      </header>

      {board.commodores.length === 0 ? (
        <div className="command-board-empty-stage">{t("commandBoard.empty.noCommodores")}</div>
      ) : (
        <>
          {/* 외부 적용 필터 범위·해제 줄 — 글자와 여백 위계로 정돈(검색어 포함), 필터가 0개일 때는 0px 유지 */}
          {activeFilterCount > 0 ? (
            <div className="command-board-active-filters" role="region" aria-label={t("commandBoard.filter.activeLabel")}>
              <div className="command-board-active-list">
                <span className="command-board-active-label">
                  {t("commandBoard.filter.scopeSummary", { shown: headerCount, total: scopeTotalCount })}
                </span>
                {visibleQuestionCount > 0 ? (
                  <span className="command-board-active-label">
                    {t("commandBoard.filter.turns", { reviews: visibleItems.filter((item) => board.personObjectiveIds.has(item.id)).length, asks: visibleQuestionCount })}
                  </span>
                ) : null}
                {[...store.selectedCommodores].map((cid) => {
                  const comm = commodoreMap.get(cid);
                  if (!comm) return null;
                  return (
                    <span key={cid} className="command-board-active-entry">
                      <span className="command-board-active-sep" aria-hidden="true">·</span>
                      <button
                        type="button"
                        className="command-board-active-chip"
                        aria-label={t("commandBoard.filter.removeChipAria", { label: comm.name })}
                        onClick={() => toggleCommandBoardCommodoreFilter(cid)}
                      >
                        <BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "idle"} size={14} />
                        <span>{comm.name}</span>
                        <MachineMark commodore={comm} />
                        <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                      </button>
                    </span>
                  );
                })}
                {onlyAttention ? (
                  <span className="command-board-active-entry">
                    <span className="command-board-active-sep" aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="command-board-active-chip is-attention"
                      aria-label={t("commandBoard.filter.removeChipAria", { label: t("commandBoard.filterAttention") })}
                      onClick={() => setCommandBoardOnlyAttention(false)}
                    >
                      <span>{t("commandBoard.filterAttention")}</span>
                      <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                    </button>
                  </span>
                ) : null}
                {onlyDue ? (
                  <span className="command-board-active-entry">
                    <span className="command-board-active-sep" aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="command-board-active-chip"
                      aria-label={t("commandBoard.filter.removeChipAria", { label: t("commandBoard.filterDue") })}
                      onClick={() => setCommandBoardOnlyDue(false)}
                    >
                      <span>{t("commandBoard.filterDue")}</span>
                      <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                    </button>
                  </span>
                ) : null}
                {onlyOverdue ? (
                  <span className="command-board-active-entry">
                    <span className="command-board-active-sep" aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="command-board-active-chip is-overdue"
                      aria-label={t("commandBoard.filter.removeChipAria", { label: t("commandBoard.filterOverdue") })}
                      onClick={() => setCommandBoardOnlyOverdue(false)}
                    >
                      <span>{t("commandBoard.filterOverdue")}</span>
                      <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                    </button>
                  </span>
                ) : null}
                {trimmedSearch ? (
                  <span className="command-board-active-entry">
                    <span className="command-board-active-sep" aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="command-board-active-chip"
                      aria-label={t("commandBoard.filter.removeSearchAria")}
                      onClick={() => {
                        setCommandBoardSearchQuery("");
                        setCommandBoardSearchOpen(false);
                      }}
                    >
                      <span>{t("commandBoard.filter.searchScope", { query: trimmedSearch })}</span>
                      <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                    </button>
                  </span>
                ) : null}
              </div>
              <button type="button" className="command-board-link-btn" onClick={clearAllFilters}>
                {t("commandBoard.filter.clearAll")}
              </button>
            </div>
          ) : null}

          <div className="command-board-body">
            <div ref={stageMainRef} className="command-board-stage-main">
              {noMatches ? (
                <div className="command-board-empty-stage is-no-matches">
                  <div className="command-board-empty-card">
                    <h3 className="command-board-empty-title">
                      {trimmedSearch
                        ? t("commandBoard.empty.noMatchesQueryTitle", { query: trimmedSearch })
                        : t("commandBoard.empty.noMatchesTitle")}
                    </h3>
                    <p className="command-board-empty-desc">
                      {t("commandBoard.empty.noMatchesDesc", { total: listedCount })}
                    </p>
                    <button type="button" className="command-board-col-btn" onClick={clearAllFilters}>
                      {t("commandBoard.empty.resetFilters")}
                    </button>
                  </div>
                </div>
              ) : store.viewMode === "unified" ? (
                listedCount === 0 ? (
                  <div className="command-board-empty-stage is-board-empty">
                    {firstRequest ? (
                      <div className="command-board-empty-card is-requested" role="status">
                        <h3 className="command-board-empty-title">{t("commandBoard.empty.requested", { name: firstRequest.name })}</h3>
                        <p className="command-board-empty-desc" title={firstRequest.text}>{firstRequest.text}</p>
                        <p className="command-board-empty-desc">{t("commandBoard.empty.waiting")}</p>
                        <button type="button" className="command-board-dispatch-link" onClick={() => handleOpenSentMessage(firstRequest)}>
                          {t("commandBoard.move.checkChat")}
                        </button>
                      </div>
                    ) : <div className="command-board-empty-card">
                      <h3 className="command-board-empty-title">{t("commandBoard.empty.noObjectivesTitle")}</h3>
                      <p className="command-board-empty-desc">{t("commandBoard.empty.noObjectivesDesc")}</p>
                      <button
                        type="button"
                        className="command-board-primary-btn"
                        onClick={() => startObjective(defaultCreateCommodoreId())}
                      >
                        <PlusGlyph />
                        <span>{t("commandBoard.empty.firstObjective")}</span>
                      </button>
                    </div>}
                  </div>
                ) : (
                  <>
                    <nav ref={narrowColsRef} className="command-board-narrow-cols" aria-label={t("commandBoard.narrowColNavAria")}>
                      {COMMAND_BOARD_COLUMNS.map((col) => {
                        const cnt = itemsByColumn.get(col.id)!.length;
                        return (
                          <button
                            key={col.id}
                            type="button"
                            className="command-board-narrow-col-btn"
                            aria-current={shownColumn === col.id || undefined}
                            onClick={(event) => {
                              if (trimmedSearch) searchOrigin.current = "manual";
                              activatedColumnButtonRef.current = event.currentTarget;
                              alignBoardColumn(canvasScrollRef.current, col.id);
                            }}
                            onBlur={() => { activatedColumnButtonRef.current = null; }}
                            onKeyDown={(event) => {
                              if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
                              // 열을 선택하면 스크롤 도중에도 그 열로 들어간다. 단순히 Tab으로 지나갈 때는 다음 열 버튼을 건너뛰지 않는다.
                              const activated = activatedColumnButtonRef.current === event.currentTarget;
                              if (!activated && event.currentTarget.nextElementSibling) return;
                              const column = activated ? col.id : shownColumn;
                              if (!column) return;
                              const first = colListRefFor(column).current?.querySelector<HTMLButtonElement>(".command-board-card-title");
                              if (!first) return;
                              first.focus();
                              if (first.ownerDocument.activeElement === first) event.preventDefault();
                            }}
                          >
                            <span className={`command-board-col-dot is-${col.id}`} aria-hidden="true" />
                            <span>{t(col.labelKey)}</span>
                            <span className="command-board-narrow-col-count">{cnt}</span>
                          </button>
                        );
                      })}
                    </nav>
                    <div
                      ref={canvasScrollRef}
                      className="command-board-canvas"
                      onWheel={(event) => {
                        if (!trimmedSearch || !narrowColsRef.current?.offsetWidth || event.ctrlKey) return;
                        // 트랙패드 가로 이동과 Shift+휠도 탭을 눌러 열을 고르는 것과 같다.
                        const dx = event.deltaX || (event.shiftKey ? event.deltaY : 0);
                        if (!dx || (!event.shiftKey && Math.abs(dx) <= Math.abs(event.deltaY))) return;
                        const canvas = event.currentTarget;
                        if (dx < 0 ? canvas.scrollLeft > 0 : canvas.scrollLeft + canvas.clientWidth < canvas.scrollWidth) {
                          searchOrigin.current = "manual";
                        }
                      }}
                    >
                      <div className="command-board-grid">
                        {COMMAND_BOARD_COLUMNS.map((col) => {
                          const colItems = itemsByColumn.get(col.id)!;
                          const dropClass = columnDropClass(col.id);
                          const showDropPlaceholder = dropClass === " is-drop-valid";
                          return (
                            <section
                              key={col.id}
                              className={`command-board-col${dropClass}`}
                              data-command-board-col={col.id}
                              aria-label={t(col.labelKey)}
                              onDragOver={(event) => handleColumnDragOver(event, col.id)}
                              onDragLeave={(event) => {
                                if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dragOverCol === col.id) {
                                  setDragOverCol(null);
                                }
                              }}
                              onDrop={(event) => handleColumnDrop(event, col.id)}
                            >
                              <div className="command-board-col-head">
                                <div className="command-board-col-head-left">
                                  <span className={`command-board-col-dot is-${col.id}`} aria-hidden="true" />
                                  <span className="command-board-col-title">{t(col.labelKey)}</span>
                                  <AnimatedColumnCount value={colItems.length} />
                                </div>

                                <div className="command-board-col-head-right">
                                  {col.id === "done" ? doneMenu : null}
                                </div>
                              </div>

                              <div ref={colListRefFor(col.id)} className="command-board-col-list">
                                {showDropPlaceholder ? (
                                  <div
                                    className="command-board-drop-placeholder"
                                    style={dragCardHeight ? { minHeight: dragCardHeight } : undefined}
                                    aria-hidden="true"
                                  />
                                ) : null}
                                {colItems.length > 0
                                  ? renderColumnCards(colItems)
                                  : !showDropPlaceholder
                                    ? <div className="command-board-col-empty">{t("commandBoard.col.empty")}</div>
                                    : null}
                              </div>

                              {col.id === "fresh" ? (
                                <div className="command-board-col-quick-add">
                                  {quickAddOpen ? (
                                    <InlineQuickAddComposer
                                      commodores={reachable}
                                      initialCommodoreId={quickAddCommodoreId ?? defaultCreateCommodoreId() ?? board.commodores[0]!.id}
                                      place="add"
                                      server={boardServer}
                                      onClose={() => setQuickAddOpen(false)}
                                      onSent={handleObjectiveSent}
                                    />
                                  ) : renderQuickAddButton(() => {
                                    setQuickAddCommodoreId(defaultCreateCommodoreId());
                                    setQuickAddOpen(true);
                                  })}
                                </div>
                              ) : null}
                            </section>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )
              ) : store.viewMode === "commodore" ? (
                <div ref={swimScrollRef} className="command-board-swim-scroll">
                  <div className="command-board-swim-wrap">
                    <div className="command-board-swim-sticky">
                      {COMMAND_BOARD_COLUMNS.map((col) => {
                        const count = itemsByColumn.get(col.id)!.length;
                        return (
                          <div key={col.id} className="command-board-swim-col-head">
                            <span className={`command-board-col-dot is-${col.id}`} aria-hidden="true" />
                            <span className="command-board-col-title">{t(col.labelKey)}</span>
                            <AnimatedColumnCount value={count} />
                            {col.id === "done" ? doneMenu : null}
                          </div>
                        );
                      })}
                    </div>

                    <div className="command-board-lanes">
                      {(() => {
                        const activeComms = board.commodores.filter(
                          (comm) => store.selectedCommodores.size === 0 || store.selectedCommodores.has(comm.id),
                        );
                        const populated = activeComms.filter((comm) => visibleItems.some((item) => item.commodoreId === comm.id));
                        const empty = activeComms.filter((comm) => !comm.off && !visibleItems.some((item) => item.commodoreId === comm.id));
                        return (
                          <>
                            {populated.map((comm) => {
                              const laneItems = visibleItems.filter((item) => item.commodoreId === comm.id);
                              const collapsed = collapsedLanes.has(comm.id);
                              const tone = toneOf(commodoreAvatarKey(comm.id));
                              const toneStyle = { "--cb-tone-ink": `var(--id-${tone})` } as CSSProperties;
                              return (
                                <section key={comm.id} className={`command-board-lane${collapsed ? " is-collapsed" : ""}`} style={toneStyle}>
                                  <div className="command-board-lane-head">
                                    <button
                                      type="button"
                                      className="command-board-lane-toggle"
                                      aria-label={comm.name}
                                      aria-expanded={!collapsed}
                                      onClick={() => toggleLane(comm.id)}
                                    >
                                      <ChevronGlyph direction={collapsed ? "right" : "down"} />
                                    </button>
                                    <button
                                      type="button"
                                      className="command-board-lane-chat"
                                      aria-label={`${comm.name} · ${t("commandBoard.lane.openChat")}`}
                                      title={t("commandBoard.lane.openChat")}
                                      onClick={() => handleOpenCommodoreChat(comm.id)}
                                    >
                                      <BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "idle"} size={20} />
                                      <span className="command-board-lane-name">{comm.name}</span>
                                      <MachineMark commodore={comm} />
                                    </button>
                                    {comm.sectionName ? <span className="command-board-col-desc">{comm.sectionName}</span> : null}
                                    {comm.autonomous ? <span className="command-board-lane-badge">{t("commandBoard.lane.autonomous")}</span> : null}
                                    <div className="command-board-lane-actions">
                                      <AnimatedColumnCount value={laneItems.length} />
                                    </div>
                                  </div>
                                  {!collapsed ? (
                                    <div className="command-board-lane-grid">
                                      {COMMAND_BOARD_COLUMNS.map((col) => {
                                        const cellItems = laneItems.filter((item) => item.column === col.id);
                                        const cellDropClass = laneCellDropClass(comm.id, col.id);
                                        const showCellPlaceholder = cellDropClass === " is-drop-valid";
                                        return (
                                          <div
                                            key={col.id}
                                            className={`command-board-lane-cell${cellDropClass}`}
                                            data-command-board-lane={comm.id}
                                            data-command-board-col={col.id}
                                            data-column-name={t(col.labelKey)}
                                            onDragOver={(event) => handleLaneDragOver(event, comm.id, col.id)}
                                            onDragLeave={(event) => {
                                              if (
                                                !event.currentTarget.contains(event.relatedTarget as Node | null)
                                                && dragOverLane?.commodoreId === comm.id
                                                && dragOverLane.col === col.id
                                              ) {
                                                setDragOverLane(null);
                                              }
                                            }}
                                            onDrop={(event) => handleLaneDrop(event, comm.id, col.id)}
                                          >
                                            {showCellPlaceholder ? (
                                              <div
                                                className="command-board-drop-placeholder"
                                                style={dragCardHeight ? { minHeight: dragCardHeight } : undefined}
                                                aria-hidden="true"
                                              />
                                            ) : null}
                                            {cellItems.length > 0
                                              ? renderColumnCards(cellItems, comm.id)
                                              : null}
                                            {col.id === "fresh" ? renderQuickAddButton(() => {
                                              startObjective(comm.id);
                                            }) : null}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  ) : null}
                                </section>
                              );
                            })}

                            {empty.length > 0 ? (
                              <div className="command-board-empty-strip">
                                <div className="command-board-empty-strip-list">
                                  <span>{t("commandBoard.lane.emptyCommodores", { n: empty.length })}</span>
                                  {empty.map((comm) => (
                                    <span key={comm.id} className="command-board-empty-chip">
                                      <BoardCommodoreAvatar commodore={comm} state="idle" size={16} />
                                      <span>{comm.name}</span>
                                      <MachineMark commodore={comm} />
                                    </span>
                                  ))}
                                </div>
                                <button type="button" className="command-board-col-btn" onClick={() => startObjective(empty[0]!.id)}>
                                  {t("commandBoard.lane.firstObjective")}
                                </button>
                              </div>
                            ) : null}
                          </>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              ) : (
                <div ref={triageScrollRef} className="command-board-triage-scroll">
                  <div className={`command-board-triage${packetMotion.mounted ? " is-packet" : ""}`} data-command-board-triage-mode={triageMode}>
                    <div className="command-board-triage-head">
                      <div>
                        <h3 className="command-board-triage-title">{t("commandBoard.triage.title")}</h3>
                        <p className="command-board-triage-desc">{t("commandBoard.triage.desc")}</p>
                      </div>
                      <div className="command-board-triage-head-right">
                        <div className="command-board-triage-switch" role="group" aria-label={t("commandBoard.triage.modeGroupAria")}>
                          <button
                            type="button"
                            className={`command-board-triage-switch-btn${triageMode === "list" ? " is-active" : ""}`}
                            aria-pressed={triageMode === "list"}
                            onClick={() => setTriageMode("list")}
                          >
                            {t("commandBoard.triage.modeList")}
                          </button>
                          <button
                            type="button"
                            className={`command-board-triage-switch-btn${triageMode === "packet" ? " is-active" : ""}`}
                            aria-pressed={triageMode === "packet"}
                            onClick={() => openDecisionPacketFor()}
                          >
                            {t("commandBoard.triage.modePacket")}
                          </button>
                        </div>
                        <span className="command-board-triage-badge">{filteredTriageTotal}</span>
                      </div>
                    </div>

                    {packetMotion.mounted ? (
                      <div
                        className={`command-board-packet-stage${packetMotion.closing ? " is-closing" : ""}`}
                        data-motion-state={packetMotion.motionState}
                        onAnimationEnd={(event) => {
                          if (
                            packetMotion.closing
                            && (event.target === event.currentTarget
                              || (event.target instanceof Element && event.target.classList.contains("objectives-packet")))
                          ) {
                            packetMotion.finishClosing();
                          }
                        }}
                      >
                        <DecisionPacket
                          entries={packetEntries}
                          asks={packetAsks}
                          filterKey={packetFilterKey}
                          commodoreIds={packetCommodoreIds}
                          commodoreNames={packetCommodoreNames}
                          language={language}
                          focusObjectiveId={packetFocus.id}
                          focusNonce={packetFocus.nonce}
                          renderCommodoreMark={(cid) => {
                            const comm = commodoreMap.get(cid);
                            return comm ? (
                              <><BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "idle"} size={16} /><MachineMark commodore={comm} /></>
                            ) : null;
                          }}
                          serverOf={serverOf}
                          onOpenCardSheet={(objectiveId) => handleOpenCard(objectiveId, null)}
                          onOpenObjectiveChat={handleOpenObjectiveChat}
                          onOpenCommodoreChat={handleOpenCommodoreChat}
                          {...(store.resumeReview?.mode === "packet" ? { resume: store.resumeReview } : {})}
                          onBackToList={() => setTriageMode("list")}
                          onBackToBoard={() => {
                            setTriageMode("list");
                            setCommandBoardViewMode("unified");
                          }}
                          onStepChange={(key) => {
                            resetTriageScrollTop();
                            // 수동 이동과 검토 처리 뒤 자동 이동 모두 현재 패킷에 열린 상세만 따라간다.
                            if (!selectedCardId || triageMode !== "packet") return;
                            if (key?.startsWith("objective:")) handleOpenCard(key.slice("objective:".length), null);
                            else setCommandBoardSelectedCardId(null, boardServer);
                          }}
                        />
                      </div>
                    ) : (
                      <>
                        {personTotal > 0 ? (
                          <h4 className="command-board-triage-group">
                            {t("commandBoard.triage.yourTurn", { n: personTotal })}
                          </h4>
                        ) : null}
                        {triageAsks.length > 0 ? (
                          <section className="command-board-triage-asks" aria-label={t("commandBoard.triage.asksTitle")}>
                            <ul className="command-board-triage-asks-list">
                              {triageAsks.map((ask) => {
                                const comm = commodoreMap.get(ask.commodoreId);
                                return (
                                  <li key={`${ask.commodoreId}:${ask.id}`} className="command-board-triage-ask-row">
                                    <div className="command-board-triage-ask-main">
                                      <span className="command-board-triage-ask-who">
                                        {comm ? <BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "awaiting"} size={18} /> : null}
                                        <span className="command-board-triage-ask-name">{boardMatch(ask.commodoreName, query)}</span>
                                        <MachineMark commodore={comm} />
                                        {ask.objectiveTitle ? (
                                          <span className="command-board-triage-ask-obj" title={ask.objectiveTitle}>
                                            <SwarmGlyph mode={ask.executionMode} />{boardMatch(ask.objectiveTitle, query)}
                                          </span>
                                        ) : null}
                                      </span>
                                      <p className="command-board-triage-ask-text" title={ask.text}>
                                        {boardMatch(ask.text, query)}
                                      </p>
                                      {query ? <AskMatchContext ask={ask} query={query} /> : null}
                                    </div>
                                    <button
                                      type="button"
                                      className="command-board-triage-ask-reply"
                                      aria-label={t("commandBoard.triage.replyInCommodoreAria", { commodore: ask.commodoreName })}
                                      data-command-board-ask={`${ask.commodoreId}:${ask.id}`}
                                      onClick={() => handleOpenCommodoreChat(ask.commodoreId, ask.ask)}
                                    >
                                      {t("commandBoard.triage.replyInCommodore")}
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </section>
                        ) : null}

                        {personItems.length > 0 ? (
                          <div className="command-board-triage-list">{personItems.map(renderTriageCard)}</div>
                        ) : null}
                        {commodoreItems.length > 0 ? (
                          <>
                            <h4 className="command-board-triage-group">
                              {t("commandBoard.triage.commodoreTurn", { n: commodoreItems.length })}
                            </h4>
                            <div className="command-board-triage-list">{commodoreItems.map(renderTriageCard)}</div>
                          </>
                        ) : null}
                        {filteredTriageTotal === 0 ? (
                          <div className="command-board-empty-card is-triage-empty">
                            {isFiltered ? (
                              <div className="command-board-col-empty">
                                {trimmedSearch
                                  ? t("commandBoard.empty.noMatchesQueryTitle", { query: trimmedSearch })
                                  : t("commandBoard.empty.noMatchesTitle")}
                              </div>
                            ) : (
                              <>
                                <p className="command-board-empty-title">{t("commandBoard.triage.empty")}</p>
                                <p className="command-board-empty-desc command-board-hint">{t("commandBoard.triage.hint")}</p>
                              </>
                            )}
                            {isFiltered ? (
                              <button type="button" className="command-board-col-btn" onClick={clearAllFilters}>
                                {t("commandBoard.empty.resetFilters")}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* 하단 플로팅 보기 독 (트렐로 스타일) — 가드레일 이동 확인 바가 열렸을 때는 겹치지 않게 숨김 */}
              {pendingMove === null ? (
                <nav className="command-board-dock" role="group" aria-label={t("commandBoard.viewGroupAria")}>
                  <button
                    type="button"
                    className={`command-board-dock-btn${store.viewMode === "unified" ? " is-active" : ""}`}
                    aria-pressed={store.viewMode === "unified"}
                    onClick={() => setCommandBoardViewMode("unified")}
                  >
                    <BoardColumnsGlyph />
                    <span>{t("commandBoard.view.unified")}</span>
                  </button>
                  <button
                    type="button"
                    className={`command-board-dock-btn${store.viewMode === "commodore" ? " is-active" : ""}`}
                    aria-pressed={store.viewMode === "commodore"}
                    onClick={() => setCommandBoardViewMode("commodore")}
                  >
                    <SwimlaneGlyph />
                    <span>{t("commandBoard.view.commodore")}</span>
                  </button>
                  <button
                    type="button"
                    className={`command-board-dock-btn${store.viewMode === "triage" ? " is-active" : ""}`}
                    aria-pressed={store.viewMode === "triage"}
                    aria-label={
                      showFilteredDockBadge
                        ? t("commandBoard.triage.dockFilteredAria", { shown: filteredTriageTotal, total: unfilteredTriageTotal })
                        : undefined
                    }
                    onClick={() => {
                      if (!inTriage) setCommandBoardSelectedCardId(null, boardServer);
                      setCommandBoardViewMode("triage");
                    }}
                  >
                    <InboxGlyph />
                    <span>{t("commandBoard.view.triage")}</span>
                    {dockBadgeText !== null ? (
                      <span className="command-board-dock-badge" aria-hidden={showFilteredDockBadge || undefined}>
                        {dockBadgeText}
                      </span>
                    ) : null}
                  </button>
                </nav>
              ) : null}

              {/* 안 C 가드레일 드래그-투-지시 확인 바 */}
              {presentedMove && pendingMoveItem && pendingMoveCommodore ? (
                <div
                  ref={moveBarRef}
                  className="command-board-move-bar"
                  inert={moveMotion.closing}
                  data-motion-state={moveMotion.motionState}
                  onAnimationEnd={(event) => {
                    if (moveMotion.closing && event.target === event.currentTarget) moveMotion.finishClosing();
                  }}
                  role="region"
                  aria-label={presentedMove.label}
                  style={{ "--cb-tone-ink": `var(--id-${toneOf(commodoreAvatarKey(pendingMoveCommodore.id))})` } as CSSProperties}
                >
                  <div className="command-board-move-bar-head">
                    <div className="command-board-move-bar-who">
                      <BoardCommodoreAvatar commodore={pendingMoveCommodore} state={pendingMoveCommodore.running ? "running" : "idle"} size={18} />
                      <span className="command-board-move-bar-title">
                        {pendingMoveCommodore.name} · {presentedMove.label}
                      </span>
                      <MachineMark commodore={pendingMoveCommodore} />
                      <span className="command-board-move-bar-route">
                        {t(COMMAND_BOARD_COLUMNS.find((c) => c.id === presentedMove.from)!.labelKey)} → {t(COMMAND_BOARD_COLUMNS.find((c) => c.id === presentedMove.to)!.labelKey)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="command-board-icon-btn is-compact"
                      aria-label={t("common.cancel")}
                      onClick={closeMove}
                    >
                      <CloseGlyph />
                    </button>
                  </div>
                  <div className="command-board-move-bar-target-row">
                    <span
                      className="command-board-ref-chip command-board-move-bar-target"
                      aria-label={t("commandBoard.move.targetAria", { title: pendingMoveItem.title })}
                      title={pendingMoveItem.title}
                    >
                      <SwarmGlyph mode={pendingMoveItem.objective.executionMode} />@{pendingMoveItem.title}
                    </span>
                  </div>
                  <p id={moveHintId} className="command-board-move-bar-desc">
                    {presentedMove.from === "fresh" ? (
                      <strong className="command-board-start-warning">{t("commandBoard.move.startWarning")}</strong>
                    ) : null}
                    {t("commandBoard.move.guardDesc")}
                  </p>
                  <div className="command-board-move-bar-row">
                    <input
                      ref={moveInputRef}
                      aria-describedby={moveHintId}
                      type="text"
                      className="command-board-move-input"
                      value={presentedMove.prompt}
                      disabled={sendingMove}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (moveBarError) setMoveBarError(null);
                        setPendingMove((cur) => (cur ? { ...cur, prompt: value } : null));
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          void submitPendingMove();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="command-board-modal-btn"
                      disabled={sendingMove}
                      onClick={closeMove}
                    >
                      {t("common.cancel")}
                    </button>
                    <button
                      type="button"
                      className="command-board-modal-btn is-primary"
                      disabled={sendingMove}
                      onClick={() => { void submitPendingMove(); }}
                    >
                      {t("commandBoard.move.submit")}
                    </button>
                  </div>
                  {moveBarError ? (
                    <p className="command-board-error command-board-move-bar-error" role="alert">
                      {moveBarError}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* personHold A안 제자리 사람 차례 판단 모달 — 결정 완료 후 사령관 이동 흐름으로 자동 연결 */}
          {personHoldMove && personHoldMoveItem && personHoldMoveCommodore ? (
            <div
              ref={holdModalRef}
              className="command-board-scrim"
              role="dialog"
              // 지휘관 대화 뒤에 남아 있는 동안은 화면을 막지 않는다.
              aria-modal={store.open}
              aria-label={t("commandBoard.move.personHoldTitle")}
              onClick={(event) => {
                if (event.target === event.currentTarget) setPersonHoldMove(null);
              }}
            >
              <ServerScope server={personHoldMoveItem.server}><PersonHoldMoveModal
                item={personHoldMoveItem}
                commodore={personHoldMoveCommodore}
                tone={toneOf(commodoreAvatarKey(personHoldMoveCommodore.id))}
                from={personHoldMove.from}
                to={personHoldMove.to}
                language={language}
                onOpenObjective={() => {
                  // 이 창 안에서 다녀오면 정하던 자리로 돌아온다.
                  if (!here) setPersonHoldMove(null);
                  handleOpenObjectiveChat(personHoldMoveItem.commodoreId, personHoldMoveItem.id);
                }}
                onClose={() => setPersonHoldMove(null)}
              /></ServerScope>
            </div>
          ) : null}
        </>
      )}

      {createMotion.mounted && modal?.kind !== "batch-done" ? (
        <CreateObjectivePromptModal
          layerRef={modalLayerRef}
          motion={createMotion}
          commodores={reachable}
          initialCommodoreId={modal?.defaultCommodoreId ?? reachable[0]?.id ?? ""}
          place="create"
          server={boardServer}
          onClose={() => setModal(null)}
          onSent={handleObjectiveSent}
        />
      ) : null}

      {batchMotion.mounted && modal?.kind !== "create" ? (
        <BatchDonePromptModal
          motion={batchMotion}
          layerRef={modalLayerRef}
          items={doneVisible}
          commodoreMap={commodoreMap}
          onClose={() => setModal(null)}
          onSent={(commodoreCount, itemCount) => {
            setModal(null);
            showToast({
              text: t("commandBoard.toast.sentBatch", { n: itemCount, count: commodoreCount }),
              ...archiveAction(doneVisible),
            });
          }}
        />
      ) : null}

      {toastMotion.mounted && activeToast ? (
        <div
          className={`command-board-toast${activeToast.warn ? " is-warn" : ""}${pendingMove ? " is-above-bar" : ""}${toastMotion.closing ? " is-closing" : ""}`}
          data-motion-state={toastMotion.motionState}
          role="status"
          aria-live="polite"
          onAnimationEnd={(event) => {
            if (toastMotion.closing && event.target === event.currentTarget) toastMotion.finishClosing();
          }}
        >
          <span>{activeToast.text}</span>
          {activeToast.action ? (
            <button type="button" className="command-board-toast-btn" onClick={() => {
              setToast(null);
              activeToast.action?.run();
            }}>
              {activeToast.action.label}
            </button>
          ) : null}
          {activeToast.commodoreId ? (
            <button type="button" className="command-board-toast-btn" onClick={() => handleOpenSentMessage(activeToast)}>
              {t("commandBoard.toast.openChat")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
    {desktopSheet.presented ? (
      <div ref={detailDockRef} className={`command-board-detail-dock${desktopSheet.closing ? " is-closing" : ""}`}
        role="complementary" aria-label={desktopSheet.presented.card.title} inert={desktopSheet.closing}
        data-detail-dock={desktopSheet.closing ? "closing" : "open"}
        style={{ "--board-desired-width": `${detailWidth.effectiveWidth}px` } as CSSProperties}>
        <div ref={desktopSheet.panelRef} onAnimationEnd={desktopSheet.handlePanelAnimationEnd} className="command-board-dock-track">
          <ColumnSplitDivider label={t("commandBoard.sheet.resize")} split={detailWidth} className="command-board-dock-divider" />
          <div className="command-board-dock-panel">
            <PanelFadeSwitch>
              <ServerScope key={desktopSheet.presented.card.id} server={desktopSheet.presented.card.server}><CommandBoardCardSheet
                closing={desktopSheet.closing}
                item={desktopSheet.presented.card}
                decisionTarget={typeof cardTarget === "string" ? cardTarget : undefined}
                conversationRequest={conversationRequest}
                focusMemberId={typeof cardTarget === "object" && "memberId" in cardTarget ? cardTarget.memberId : undefined}
                section={sheetSection}
                focusNonce={sheetFocusNonce}
                objectiveId={desktopSheet.presented.card.id}
                language={language}
                autoFocusClose={!conversationRequest}
                onClose={() => {
                  setCommandBoardSelectedCardId(null);
                }}
                onOpenObjective={() => handleOpenObjectiveChat(desktopSheet.presented!.card.commodoreId, desktopSheet.presented!.card.id)}
                onOpenCommodore={() => handleOpenCommodoreChat(desktopSheet.presented!.card.commodoreId)}
                onSelectObjective={(nextId) => {
                  if (!itemMap.has(nextId)) return false;
                  if (inTriage) setCommandBoardViewMode("unified");
                  setCardTarget(undefined);
                  setSheetSection(undefined);
                  setCommandBoardSelectedCardId(nextId);
                  return true;
                }}
                onDispatch={(value) => handleDispatchCard(desktopSheet.presented!.card, value)}
                headerAction={(
                  <>
                    {triageItemIdSet.has(desktopSheet.presented.card.id) ? (
                      <button
                        type="button"
                        className="command-board-col-btn"
                        onClick={() => openDecisionPacketFor(desktopSheet.presented!.card.id)}
                      >
                        {t("commandBoard.sheet.openPacket")}
                      </button>
                    ) : null}
                    {dispatchFor(desktopSheet.presented.card)?.acceptedAt === null ? null : (
                      <MoveStatusMenu
                        from={desktopSheet.presented.card.column}
                        open={sheetMoveMenuOpen}
                        onOpenChange={setSheetMoveMenuOpen}
                        onSelect={(to) => {
                          setSheetMoveMenuOpen(false);
                          setCommandBoardSelectedCardId(null);
                          triggerMoveIntent(desktopSheet.presented!.card.id, to);
                        }}
                        variant="inspector"
                      />
                    )}
                  </>
                )}
              /></ServerScope>
            </PanelFadeSwitch>
          </div>
        </div>
      </div>
    ) : null}
    </div>
    </FlowNavigationContext.Provider>
  );
}

/** 모바일 지휘판(아바타 사령관 필터 + 움직이는 밑줄 상태 탭 + 좌우 슬라이드 심리스 목록 + 모바일 상세 시트). */
export function MobileCommandBoard(props: ComponentProps<typeof FleetMobileCommandBoard>) {
  return <FlowFleetScope><FleetMobileCommandBoard {...props} /></FlowFleetScope>;
}

function FleetMobileCommandBoard({
  initialCommodoreId = null,
  onOpenObjective,
}: {
  readonly initialCommodoreId?: string | null;
  readonly onOpenObjective?: (item: CommandBoardCardItem) => void;
}) {
  const t = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const boardServer = useFleetLead();
  const store = useCommandBoardState();
  const board = useCommandBoardData(true);
  const toneOf = useAvatarToneOf();
  const [tab, setTab] = useState<{ id: CommandBoardColumnId; manual: boolean } | null>(null);
  const [selectedCommodore, setSelectedCommodore] = useState<string | null>(initialCommodoreId);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [decisionTarget, setDecisionTarget] = useState<PersonHoldTarget>();
  const mobileInspectorRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef(new Map<CommandBoardColumnId, HTMLButtonElement>());
  const tabInnerRefs = useRef(new Map<CommandBoardColumnId, HTMLSpanElement>());
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const indicatorReadyRef = useRef(false);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const trackMountedRef = useRef(false);
  const panelRefs = useRef(new Map<CommandBoardColumnId, HTMLDivElement>());
  const rosterItemRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFilterTopsRef = useRef(new Map<string, number>());
  const pendingFilterChangeRef = useRef(false);
  const filterAnimsRef = useRef(new Set<Animation>());
  const tabFadeAnimRef = useRef<Animation | null>(null);
  const { beginDispatch, dispatchFor } = useCardDispatches(boardServer, store.moves);
  const [toast, setToast] = useState<string | null>(null);
  const [renderedToast, setRenderedToast] = useState<string | null>(null);
  const mobileToastMotion = usePresenceMotion(toast !== null);
  const activeMobileToast = toast ?? renderedToast;
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), DISPATCH_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const commodoreMap = useMemo(() => new Map(board.commodores.map((c) => [c.id, c])), [board.commodores]);
  const visible = useMemo(
    () => (selectedCommodore ? board.items.filter((item) => item.commodoreId === selectedCommodore) : board.items),
    [board.items, selectedCommodore],
  );
  const itemsByColumn = useMemo(() => groupByColumn(visible), [visible]);
  // 필터마다 처음 목표가 들어온 칸을 한 번만 고른다. 이후 실시간 갱신으로 탭을 옮기지 않는다.
  const firstAvailable = COMMAND_BOARD_COLUMNS.find((col) => itemsByColumn.get(col.id)?.length)?.id;
  const activeTab = tab?.id ?? firstAvailable ?? "fresh";
  useLayoutEffect(() => {
    if (!tab && firstAvailable) setTab({ id: firstAvailable, manual: false });
  }, [tab, firstAvailable]);
  const activeTabIndex = Math.max(0, COMMAND_BOARD_COLUMNS.findIndex((col) => col.id === activeTab));
  const prevTabRef = useRef({ id: activeTab, index: activeTabIndex });
  const tabDirectionRef = useRef<"idle" | "forward" | "backward">("idle");
  if (prevTabRef.current.id !== activeTab) {
    tabDirectionRef.current = activeTabIndex >= prevTabRef.current.index ? "forward" : "backward";
    prevTabRef.current = { id: activeTab, index: activeTabIndex };
  }
  const tabDirection = tabDirectionRef.current;
  const tabCountsKey = COMMAND_BOARD_COLUMNS.map((col) => itemsByColumn.get(col.id)?.length ?? 0).join(",");
  const activeCard = selectedCardId ? board.items.find((item) => item.id === selectedCardId) ?? null : null;
  const activeCardCommodore = activeCard ? commodoreMap.get(activeCard.commodoreId) ?? null : null;
  const mobileSheet = useCardSheetPresentation(activeCard, activeCardCommodore);
  const cardActionsFor = useCallback((item: CommandBoardCardItem): CardActions => ({
    onAnswer: () => undefined,
    onSelect: (_, target) => {
      setDecisionTarget(target === "criteria" || target === "review" || target === "followup" ? target : undefined);
      setSelectedCardId(item.id);
    },
  }), []);

  const syncIndicator = useCallback((animate: boolean) => {
    const tabsEl = tabsRef.current;
    const indicatorEl = indicatorRef.current;
    if (!tabsEl || !indicatorEl) return;
    const innerEl = tabInnerRefs.current.get(activeTab) ?? tabButtonRefs.current.get(activeTab);
    if (!innerEl) return;
    const tabsRect = tabsEl.getBoundingClientRect();
    const innerRect = innerEl.getBoundingClientRect();
    const instant = !animate || isMobileReducedMotion();
    if (instant) {
      indicatorEl.style.transition = "none";
    } else {
      indicatorEl.style.transition = "";
    }
    if (tabsRect.width <= 0 || innerRect.width <= 0) {
      indicatorEl.style.width = `${100 / COMMAND_BOARD_COLUMNS.length}%`;
      indicatorEl.style.transform = `translate3d(${activeTabIndex * 100}%, 0, 0)`;
    } else {
      const left = innerRect.left - tabsRect.left + tabsEl.scrollLeft;
      indicatorEl.style.width = `${Math.round(innerRect.width * 100) / 100}px`;
      indicatorEl.style.transform = `translate3d(${Math.round(left * 100) / 100}px, 0, 0)`;
    }
    indicatorEl.dataset.ready = "true";
    if (instant) {
      void indicatorEl.offsetWidth;
      indicatorEl.style.transition = "";
    }
  }, [activeTab, activeTabIndex]);

  useLayoutEffect(() => {
    const animate = indicatorReadyRef.current;
    syncIndicator(animate);
    indicatorReadyRef.current = true;
    const activeTabBtn = tabButtonRefs.current.get(activeTab);
    if (activeTabBtn && typeof activeTabBtn.scrollIntoView === "function") {
      activeTabBtn.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: !animate || isMobileReducedMotion() ? "auto" : "smooth",
      });
    }
  }, [activeTab, tabCountsKey, language, syncIndicator]);

  const syncIndicatorRef = useRef(syncIndicator);
  syncIndicatorRef.current = syncIndicator;

  useEffect(() => {
    const tabsEl = tabsRef.current;
    if (!tabsEl || typeof ResizeObserver !== "function") return;
    let lastWidth = tabsEl.getBoundingClientRect().width;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width ?? tabsEl.getBoundingClientRect().width;
      if (Math.abs(nextWidth - lastWidth) < 0.5) return;
      lastWidth = nextWidth;
      syncIndicatorRef.current(false);
    });
    observer.observe(tabsEl);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const trackEl = trackRef.current;
    if (!trackEl) return;
    const reduced = isMobileReducedMotion();
    const firstPaint = !trackMountedRef.current;
    trackMountedRef.current = true;
    const targetTransform = `translate3d(-${activeTabIndex * (100 / COMMAND_BOARD_COLUMNS.length)}%, 0, 0)`;
    if (firstPaint || reduced) {
      trackEl.style.transition = "none";
      trackEl.style.transform = targetTransform;
      void trackEl.offsetWidth;
      trackEl.style.transition = "";
      if (!firstPaint && reduced) {
        tabFadeAnimRef.current?.cancel();
        const activePanel = panelRefs.current.get(activeTab);
        if (activePanel && typeof activePanel.animate === "function") {
          const anim = activePanel.animate(
            [{ opacity: 0.45 }, { opacity: 1 }],
            { duration: MOBILE_MOTION_MS.reducedFade, easing: "linear" },
          );
          tabFadeAnimRef.current = anim;
          anim.onfinish = () => { if (tabFadeAnimRef.current === anim) tabFadeAnimRef.current = null; };
          anim.oncancel = () => { if (tabFadeAnimRef.current === anim) tabFadeAnimRef.current = null; };
        }
      }
      return;
    }
    trackEl.style.transition = "";
    trackEl.style.transform = targetTransform;
  }, [activeTab, activeTabIndex]);

  const cancelFilterAnimations = useCallback(() => {
    for (const anim of filterAnimsRef.current) anim.cancel();
    filterAnimsRef.current.clear();
  }, []);

  const selectCommodoreFilter = useCallback((nextId: string | null) => {
    if (nextId === selectedCommodore) return;
    const tops = new Map<string, number>();
    const activePanel = panelRefs.current.get(activeTab);
    if (activePanel) {
      for (const node of activePanel.querySelectorAll<HTMLElement>("[data-command-board-card]")) {
        const id = node.dataset.commandBoardCard;
        if (id) tops.set(id, node.getBoundingClientRect().top);
      }
    }
    pendingFilterTopsRef.current = tops;
    pendingFilterChangeRef.current = true;
    setTab((current) => current?.manual ? current : null);
    setSelectedCommodore(nextId);
  }, [activeTab, selectedCommodore]);

  useLayoutEffect(() => {
    const rosterKey = selectedCommodore ?? "__all__";
    const rosterBtn = rosterItemRefs.current.get(rosterKey);
    if (rosterBtn && typeof rosterBtn.scrollIntoView === "function") {
      rosterBtn.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: isMobileReducedMotion() ? "auto" : "smooth",
      });
    }
    if (!pendingFilterChangeRef.current) return;
    pendingFilterChangeRef.current = false;
    cancelFilterAnimations();
    const activePanel = panelRefs.current.get(activeTab);
    if (!activePanel) return;
    const reduced = isMobileReducedMotion();
    const prevTops = pendingFilterTopsRef.current;
    pendingFilterTopsRef.current = new Map();

    const trackAnim = (anim: Animation) => {
      filterAnimsRef.current.add(anim);
      const cleanup = () => { filterAnimsRef.current.delete(anim); };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    };

    if (reduced) {
      if (typeof activePanel.animate === "function") {
        trackAnim(
          activePanel.animate(
            [{ opacity: 0.5 }, { opacity: 1 }],
            { duration: MOBILE_MOTION_MS.reducedFade, easing: "linear" },
          ),
        );
      }
      return;
    }

    const cards = Array.from(activePanel.querySelectorAll<HTMLElement>("[data-command-board-card]"));
    if (cards.length === 0) {
      const emptyEl = activePanel.querySelector<HTMLElement>(".command-board-col-empty");
      if (emptyEl && typeof emptyEl.animate === "function") {
        trackAnim(
          emptyEl.animate(
            [
              { opacity: 0, transform: "translate3d(0, 6px, 0)" },
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
            ],
            { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          ),
        );
      }
      return;
    }

    let enteredCount = 0;
    for (const cardEl of cards) {
      if (typeof cardEl.animate !== "function") continue;
      const id = cardEl.dataset.commandBoardCard;
      const prevTop = id ? prevTops.get(id) : undefined;
      if (prevTop !== undefined) {
        const deltaY = prevTop - cardEl.getBoundingClientRect().top;
        if (Math.abs(deltaY) > 1) {
          trackAnim(
            cardEl.animate(
              [
                { transform: `translate3d(0, ${deltaY}px, 0)` },
                { transform: "translate3d(0, 0, 0)" },
              ],
              { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
            ),
          );
        }
      } else {
        const delay = Math.min(enteredCount, 4) * 16;
        enteredCount += 1;
        trackAnim(
          cardEl.animate(
            [
              { opacity: 0, transform: "translate3d(0, 8px, 0)" },
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
            ],
            { duration: 210, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" },
          ),
        );
      }
    }
  }, [activeTab, selectedCommodore, cancelFilterAnimations]);

  useEffect(() => () => {
    cancelFilterAnimations();
    tabFadeAnimRef.current?.cancel();
  }, [cancelFilterAnimations]);

  usePopupDismiss({
    open: selectedCardId !== null,
    surfaceRef: mobileInspectorRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      if (reason !== "escape") mobileSheet.dismissImmediately();
      setSelectedCardId(null);
    },
  });

  const handleTabKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex = (index + delta + COMMAND_BOARD_COLUMNS.length) % COMMAND_BOARD_COLUMNS.length;
    const nextCol = COMMAND_BOARD_COLUMNS[nextIndex];
    if (!nextCol) return;
    setTab({ id: nextCol.id, manual: true });
    tabButtonRefs.current.get(nextCol.id)?.focus();
  }, []);

  return (
    <div
      className="command-board-mobile"
      data-active-tab={activeTab}
      data-tab-index={activeTabIndex}
      data-tab-direction={tabDirection}
      data-filtered={selectedCommodore !== null ? "true" : "false"}
    >
      <div className="command-board-roster" role="group" aria-label={t("commandBoard.filterAll")}>
        <button
          ref={(el) => {
            if (el) rosterItemRefs.current.set("__all__", el);
            else rosterItemRefs.current.delete("__all__");
          }}
          type="button"
          aria-pressed={selectedCommodore === null}
          className={`command-board-pill is-all${selectedCommodore === null ? " is-active" : ""}`}
          onClick={() => selectCommodoreFilter(null)}
        >
          <span className="command-board-mobile-avatar-ring is-all" aria-hidden="true">
            <span className="command-board-pill-count">{board.items.length}</span>
          </span>
          <span className="command-board-mobile-pill-label">{t("commandBoard.filterAll")}</span>
        </button>
        {board.commodores.map((comm) => {
          const isActive = selectedCommodore === comm.id;
          return (
            <button
              key={comm.id}
              ref={(el) => {
                if (el) rosterItemRefs.current.set(comm.id, el);
                else rosterItemRefs.current.delete(comm.id);
              }}
              type="button"
              aria-pressed={isActive}
              className={`command-board-pill${isActive ? " is-active" : ""}`}
              onClick={() => selectCommodoreFilter(isActive ? null : comm.id)}
            >
              <span className="command-board-mobile-avatar-ring">
                <BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "idle"} size={34} />
              </span>
              <span className="command-board-mobile-pill-label">{comm.name}<MachineMark commodore={comm} /></span>
            </button>
          );
        })}
      </div>

      <div ref={tabsRef} className="command-board-mobile-tabs" role="tablist">
        {COMMAND_BOARD_COLUMNS.map((col, idx) => {
          const count = itemsByColumn.get(col.id)?.length ?? 0;
          const active = activeTab === col.id;
          return (
            <button
              key={col.id}
              ref={(el) => {
                if (el) tabButtonRefs.current.set(col.id, el);
                else tabButtonRefs.current.delete(col.id);
              }}
              type="button"
              role="tab"
              id={`command-board-mobile-tab-${col.id}`}
              aria-selected={active}
              aria-controls={`command-board-mobile-panel-${col.id}`}
              tabIndex={active ? 0 : -1}
              className={`command-board-mobile-tab${active ? " is-active" : ""}`}
              onClick={() => setTab({ id: col.id, manual: true })}
              onKeyDown={(event) => handleTabKeyDown(event, idx)}
            >
              <span
                ref={(el) => {
                  if (el) tabInnerRefs.current.set(col.id, el);
                  else tabInnerRefs.current.delete(col.id);
                }}
                className="command-board-mobile-tab-inner"
              >
                <span className="command-board-mobile-tab-label">{t(col.labelKey)}</span>
                <span className="command-board-mobile-tab-count">{count}</span>
              </span>
            </button>
          );
        })}
        <span ref={indicatorRef} className="command-board-mobile-tab-indicator" aria-hidden="true" />
      </div>

      <div className="command-board-mobile-viewport">
        <div
          ref={trackRef}
          className="command-board-mobile-track"
          style={{ transform: `translate3d(-${activeTabIndex * (100 / COMMAND_BOARD_COLUMNS.length)}%, 0, 0)` }}
        >
          {COMMAND_BOARD_COLUMNS.map((col) => {
            const colItems = itemsByColumn.get(col.id) ?? [];
            const isCurrent = col.id === activeTab;
            return (
              <div
                key={col.id}
                ref={(el) => {
                  if (el) panelRefs.current.set(col.id, el);
                  else panelRefs.current.delete(col.id);
                }}
                id={`command-board-mobile-panel-${col.id}`}
                role="tabpanel"
                aria-labelledby={`command-board-mobile-tab-${col.id}`}
                aria-hidden={!isCurrent}
                inert={!isCurrent}
                data-column={col.id}
                className={`command-board-mobile-cards${isCurrent ? " is-active" : ""}`}
              >
                {colItems.length > 0 ? colItems.map((item) => {
                  const comm = commodoreMap.get(item.commodoreId);
                  if (!comm) return null;
                  const pendingDispatch = dispatchFor(item);
                  return (
                    <ServerScope key={item.id} server={item.server}><CommandBoardCard
                      query=""
                      asks={NO_CARD_ASKS}
                      item={item}
                      commodore={comm}
                      tone={toneOf(commodoreAvatarKey(comm.id))}
                      language={language}
                      selected={selectedCardId === item.id}
                      dragging={false}
                      movePending={pendingDispatch !== null}
                      pendingDispatch={pendingDispatch}
                      hideCommodore={selectedCommodore !== null}
                      draggable={false}
                      actionsFor={cardActionsFor}
                    /></ServerScope>
                  );
                }) : <div className="command-board-col-empty">{t("commandBoard.col.empty")}</div>}
              </div>
            );
          })}
        </div>
      </div>

      {mobileSheet.presented ? (
        <div
          ref={mobileInspectorRef}
          className={`command-board-mobile-sheet${mobileSheet.closing ? " is-closing" : ""}`}
          data-sheet-state={mobileSheet.closing ? "closing" : "open"}
          role="dialog"
          aria-modal="true"
          aria-label={mobileSheet.presented.card.title}
          onClick={(event) => { if (event.target === event.currentTarget) setSelectedCardId(null); }}
        >
          <div
            ref={mobileSheet.panelRef}
            className="command-board-sheet-panel"
            onAnimationEnd={mobileSheet.handlePanelAnimationEnd}
          >
            <ServerScope key={mobileSheet.presented.card.id} server={mobileSheet.presented.card.server}><CommandBoardCardSheet
              item={mobileSheet.presented.card}
              decisionTarget={decisionTarget}
              objectiveId={mobileSheet.presented.card.id}
              language={language}
              phone
              onClose={() => setSelectedCardId(null)}
              onOpenObjective={onOpenObjective ? () => { setSelectedCardId(null); onOpenObjective(mobileSheet.presented!.card); } : undefined}
              onSelectObjective={(nextId) => {
                if (!board.items.some((entry) => entry.id === nextId)) return false;
                setDecisionTarget(undefined);
                setSelectedCardId(nextId);
                return true;
              }}
              onDispatch={async (value) => {
                const targetCard = mobileSheet.presented!.card;
                const targetCommodore = mobileSheet.presented!.commodore;
                const finish = beginDispatch(targetCard, null);
                if (!finish) throw new Error(t("commandBoard.card.dispatching", { name: targetCommodore.name }));
                setToast(null);
                try {
                  const receipt = await dispatchObjectivePrompt(targetCard.commodoreId, targetCard.id, value, targetCard.server);
                  finish(true, receipt);
                  const sentText = t("commandBoard.toast.sent", { name: targetCommodore.name, title: targetCard.title });
                  setRenderedToast(sentText);
                  setToast(sentText);
                } catch (caught) {
                  finish(false);
                  throw caught;
                }
              }}
            /></ServerScope>
          </div>
        </div>
      ) : null}

      {mobileToastMotion.mounted && activeMobileToast ? (
        <div
          className={`command-board-toast${mobileToastMotion.closing ? " is-closing" : ""}`}
          data-motion-state={mobileToastMotion.motionState}
          role="status"
          onAnimationEnd={(event) => {
            if (mobileToastMotion.closing && event.target === event.currentTarget) mobileToastMotion.finishClosing();
          }}
        >
          {activeMobileToast}
        </div>
      ) : null}
    </div>
  );
}

/** 카드 퀵 액션·상세 모달에서 공용으로 쓰는 '상태 이동 →' 드롭다운 메뉴. */
function MoveStatusMenu({
  from,
  open,
  onOpenChange,
  onSelect,
  variant,
  returnFocusTo,
}: {
  readonly from: CommandBoardColumnId;
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
  readonly onSelect: (to: CommandBoardColumnId) => void;
  readonly variant: "card" | "inspector";
  readonly returnFocusTo?: () => HTMLElement | null;
}) {
  const t = useT();
  const isPortaled = variant === "card";
  const layerId = usePopupLayerId();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const options = useMemo(() => availableCommandBoardMoves(from), [from]);
  const menuMotion = usePresenceMotion(open);
  const [portalLayout, setPortalLayout] = useState<{
    readonly left: number;
    readonly top: number;
    readonly maxWidth: number;
    readonly openUp: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    if (!isPortaled) return;
    if (!menuMotion.mounted) {
      setPortalLayout(null);
      return;
    }
    if (!open || !anchorRef.current || !menuRef.current) return;

    const edgeMargin = 8;
    const gap = 6;
    const dockClearance = 68;
    const anchorEl = anchorRef.current;
    const menuEl = menuRef.current;
    const area = getConsoleAreaRect();
    const origin = getFixedOrigin(menuEl);
    const triggerRect = anchorEl.getBoundingClientRect();
    const cardEl = anchorEl.closest<HTMLElement>(".command-board-card");
    const boardEl = anchorEl.closest<HTMLElement>(".command-board");
    const dockEl = boardEl?.querySelector<HTMLElement>(".command-board-view-dock") ?? null;
    const cardRect = cardEl?.getBoundingClientRect() ?? null;
    const boardRect = boardEl?.getBoundingClientRect() ?? null;
    const dockRect = dockEl?.getBoundingClientRect() ?? null;

    const minLeft = Math.max(area.left, boardRect ? boardRect.left : area.left) + edgeMargin;
    const maxRight = Math.min(area.right, boardRect ? boardRect.right : area.right) - edgeMargin;
    const availableWidth = Math.max(160, Math.floor(maxRight - minLeft));
    const measuredWidth = Math.max(menuEl.offsetWidth, menuEl.getBoundingClientRect().width, 196);
    const menuWidth = Math.min(availableWidth, measuredWidth);
    const preferredRight = cardRect ? cardRect.right : triggerRect.right;
    const rawLeft = preferredRight - menuWidth;
    const clampedLeft = Math.max(minLeft, Math.min(rawLeft, Math.max(minLeft, maxRight - menuWidth)));

    const minTop = Math.max(area.top, boardRect ? boardRect.top : area.top) + edgeMargin;
    const boardBottom = Math.min(area.bottom, boardRect ? boardRect.bottom : area.bottom);
    const defaultMaxBottom = boardBottom - dockClearance;
    const maxBottom = dockRect && dockRect.height > 0
      ? Math.min(defaultMaxBottom, dockRect.top - edgeMargin)
      : defaultMaxBottom;
    const menuHeight = Math.max(menuEl.offsetHeight, menuEl.getBoundingClientRect().height, 84);
    const belowTop = triggerRect.bottom + gap;
    const aboveTop = triggerRect.top - menuHeight - gap;
    const fitsBelow = belowTop + menuHeight <= maxBottom;
    const fitsAbove = aboveTop >= minTop;
    const openUp = !fitsBelow && (fitsAbove || (triggerRect.top - minTop) > (maxBottom - triggerRect.bottom));
    const rawTop = openUp ? aboveTop : belowTop;
    const clampedTop = Math.max(minTop, Math.min(rawTop, Math.max(minTop, maxBottom - menuHeight)));

    setPortalLayout({
      left: Math.round(clampedLeft - origin.x),
      top: Math.round(clampedTop - origin.y),
      maxWidth: availableWidth,
      openUp,
    });
  }, [isPortaled, menuMotion.mounted, open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchorRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [onOpenChange, open]);

  usePopupDismiss({
    open,
    layerId: isPortaled ? layerId : undefined,
    surfaceRef: isPortaled ? menuRef : anchorRef,
    anchorRefs: isPortaled ? [anchorRef] : undefined,
    dismissOnOutsidePointer: isPortaled,
    dismissOnEscape: true,
    dismissOnResize: isPortaled,
    dismissOnScroll: isPortaled
      ? (event) => !menuRef.current?.contains(event.target as Node)
      : false,
    onDismiss: (reason) => {
      onOpenChange(false);
      if (reason === "escape") returnFocusTo?.()?.focus();
    },
  });

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]");
      first?.focus({ preventScroll: true });
    });
  }, [open]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = menuRef.current ? [...menuRef.current.querySelectorAll<HTMLButtonElement>("[role=menuitem]")] : [];
    if (items.length === 0) return;
    event.preventDefault();
    const activeEl = menuRef.current?.ownerDocument.activeElement ?? document.activeElement;
    const cur = items.indexOf(activeEl as HTMLButtonElement);
    const next = event.key === "ArrowDown"
      ? (cur + 1 + items.length) % items.length
      : (cur - 1 + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };

  const portalStyle: CSSProperties | undefined = isPortaled
    ? portalLayout
      ? { left: portalLayout.left, top: portalLayout.top, maxWidth: portalLayout.maxWidth }
      : { left: 0, top: 0, visibility: "hidden" }
    : undefined;

  const menuSurface = menuMotion.mounted ? (
    <div
      ref={menuRef}
      className={[
        "command-board-menu-popover",
        "command-board-move-menu",
        isPortaled ? "is-portaled" : "",
        isPortaled && portalLayout?.openUp ? "is-up" : "",
        menuMotion.closing ? "is-closing" : "",
      ].filter(Boolean).join(" ")}
      style={portalStyle}
      data-motion-state={menuMotion.motionState}
      role="menu"
      aria-label={t("commandBoard.move.menuLabel")}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={handleMenuKeyDown}
      onAnimationEnd={(event) => {
        if (menuMotion.closing && event.target === event.currentTarget) menuMotion.finishClosing();
      }}
    >
      <div className="command-board-move-menu-head">{t("commandBoard.move.menuLabel")}</div>
      {options.length > 0 ? options.map((opt) => {
        const colMeta = COMMAND_BOARD_COLUMNS.find((c) => c.id === opt.to)!;
        return (
          <button
            key={opt.to}
            type="button"
            role="menuitem"
            className="command-board-menu-item command-board-move-menu-item"
            data-command-board-move-to={opt.to}
            onClick={() => {
              onOpenChange(false);
              onSelect(opt.to);
            }}
          >
            <span className={`command-board-col-dot is-${opt.to}`} aria-hidden="true" />
            <span className="command-board-move-menu-col">{t(colMeta.labelKey)}</span>
            <span className="command-board-move-menu-sub">{t(opt.labelKey)}</span>
          </button>
        );
      }) : (
        <div className="command-board-popover-empty">{t("commandBoard.move.menuEmpty")}</div>
      )}
    </div>
  ) : null;

  return (
    <div className={variant === "card" ? "command-board-move-anchor-card" : "command-board-popover-anchor"} ref={anchorRef}>
      <button
        type="button"
        className={variant === "card" ? "command-board-card-move-btn" : "command-board-col-btn"}
        data-command-board-move-menu-trigger="1"
        aria-label={t("commandBoard.move.menuLabel")}
        title={t("commandBoard.move.menuLabel")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          onOpenChange(!open);
        }}
      >
        <MoveGlyph />
        {variant === "inspector" ? <span>{t("commandBoard.move.menuLabel")}</span> : null}
      </button>
      {isPortaled ? (
        <PopupPortal open={menuMotion.mounted} layerId={layerId} mode="modal">
          {menuSurface}
        </PopupPortal>
      ) : menuSurface}
    </div>
  );
}

interface CardActions {
  readonly onAnswer: (ask: CommandBoardOpenAsk["ask"]) => void;
  readonly onCheckMove?: () => void;
  readonly onQuickOpenChange?: (open: boolean) => void;
  readonly onQuickDispatch?: (value: CommodoreReferenceValue) => Promise<void>;
  /** 트레이 닫힘 모션이 끝나 언마운트될 때 — 형제 카드 FLIP 복귀 신호. */
  readonly onQuickTrayExited?: () => void;
  readonly onSelect: (
    trigger: HTMLElement | null,
    target?: CardTarget,
    section?: OpenObjectiveDetailRequest["section"],
    fallback?: HTMLElement | null,
  ) => void;
  readonly onOpenPacket?: () => void;
  readonly onMoveTo?: (to: CommandBoardColumnId) => void;
  readonly onSettleEnd?: () => void;
  readonly onDragStart?: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd?: () => void;
}

interface CardProps {
  readonly query: string;
  readonly cardRef?: React.RefCallback<HTMLElement>;
  readonly item: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
  readonly tone: string;
  readonly language: "en" | "ko";
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly settling?: boolean;
  readonly movePending: boolean;
  readonly pendingDispatch: CommandBoardPendingDispatch | null;
  readonly asks: readonly CommandBoardOpenAsk[];
  readonly hideCommodore: boolean;
  readonly showColumnBadge?: boolean;
  readonly draggable: boolean;
  /** 이 카드의 빠른 지시 트레이가 열려 있는지(보드 전체 단일 열림). */
  readonly quickOpen?: boolean;
  readonly actionsFor: (item: CommandBoardCardItem, dispatch: CommandBoardPendingDispatch | null) => CardActions;
}

// 전송 기록·초안과 상대 시각은 카드 데이터가 그대로여도 바뀐다. 매번 읽되 표시가 달라진 카드만 다시 그린다.
function CommandBoardCard(props: CardProps) {
  const { item, language, pendingDispatch, quickOpen } = props;
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const room = cardDraftKey(item.commodoreId, item.id);
  const tracked = pendingDispatch?.acceptedAt === null || quickOpen || !!server?.conversations?.readDelivery(room);
  const delivery = useMessageDelivery(tracked ? room : null);
  // 닫힌 카드에서도 복구한 접수 기록을 대화에 연결하고 다음 초안은 건드리지 않는다.
  const closedDraft = delivery && !quickOpen ? getQuickDraft(room, server) : null;
  const view = delivery?.read();
  const hasDraft = view?.phase !== "accepted" && !!closedDraft?.read().text;
  const timeLabel = item.column === "done" && item.doneAt ? formatDoneStamp(item.doneAt, language)
    : item.column === "fresh" && !item.due && !item.progress && !item.note ? formatRelativeTime(item.updatedAt, language)
    : null;
  return <CardFace {...props} delivery={delivery} deliveryView={view} hasDraft={hasDraft} timeLabel={timeLabel} />;
}

/** 제목 우선 트렐로 스타일 목표 카드 — 5행 계층(제목·사람 차례·메타 배지·푸터 사령관/퀵액션·진행 막대). */
const CardFace = memo(function CardFace({
  query,
  cardRef,
  item,
  commodore,
  tone,
  language,
  selected,
  dragging,
  settling = false,
  movePending,
  pendingDispatch: dispatch,
  asks,
  hideCommodore,
  showColumnBadge = false,
  draggable,
  quickOpen = false,
  actionsFor,
  delivery,
  deliveryView,
  hasDraft,
  timeLabel,
}: CardProps & {
  readonly delivery: MessageDelivery | undefined;
  readonly deliveryView: ReturnType<MessageDelivery["read"]> | undefined;
  readonly hasDraft: boolean;
  readonly timeLabel: string | null;
}) {
  const {
    onAnswer, onCheckMove, onQuickOpenChange,
    onQuickDispatch, onQuickTrayExited, onSelect, onOpenPacket,
    onMoveTo, onSettleEnd, onDragStart, onDragEnd,
  } = actionsFor(item, dispatch);
  const t = useT();
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const openButtonRef = useRef<HTMLButtonElement | null>(null);
  const dispatching = dispatch?.acceptedAt === null;
  const quickEnabled = onQuickOpenChange !== undefined && onQuickDispatch !== undefined;
  const quickActive = quickEnabled && quickOpen;
  const quickMotion = usePresenceMotion(quickActive, EXIT_MOTION_FALLBACK_MS);
  const openChat = () => onSelect(openButtonRef.current, { decisionsOnly: false });
  // 미확정 원문은 한 곳에서만 다룬다. 접수 뒤에는 원문으로 가는 기존 기록 줄이 맡는다.
  const phase = deliveryView?.phase;
  const pendingDispatch = phase && phase !== "sending" && phase !== "accepted" ? null : dispatch;
  const quickMountedRef = useRef(quickMotion.mounted);
  // 닫힘 언마운트를 같은 커밋(페인트 전)에 알려 형제 카드가 한 프레임 튐 없이 FLIP으로 복귀하게 한다.
  useLayoutEffect(() => {
    const wasMounted = quickMountedRef.current;
    quickMountedRef.current = quickMotion.mounted;
    if (wasMounted && !quickMotion.mounted) onQuickTrayExited?.();
  });
  const quickHeading = t("commandBoard.quick.heading", { name: commodore.name });
  const pendingTargetCol = pendingDispatch?.targetColumn
    ? COMMAND_BOARD_COLUMNS.find((c) => c.id === pendingDispatch.targetColumn) ?? null
    : null;
  const pct = item.progress && item.progress.total > 0 ? Math.round((item.progress.done / item.progress.total) * 100) : 0;
  const toneStyle = {
    "--cb-tone-ink": `var(--id-${tone})`,
    "--cb-tone-body": `var(--mongle-${tone})`,
  } as CSSProperties;

  const recentCompletion = item.column === "active" && !showColumnBadge && !dispatching
    ? latestCompletedMissionTitle(item.objective.missions)
    : null;
  const summary = item.conversationSummary;
  const conversationLine = summary ? [
    summary.consultations && t("commandBoard.card.consultations", { n: summary.consultations }),
    summary.steers && t("commandBoard.card.steers", { n: summary.steers }),
    summary.decisions && (summary.latestTitle || t("commandBoard.chat.decision")),
  ].filter(Boolean).join(" · ") : null;
  const ot = getObjectiveT(language);
  const stopped = item.column === "active" && item.objective.stoppedAt != null;
  const hasIssues = stopped || !!item.memberIssues?.length;
  const issueMotion = usePresenceMotion(hasIssues);
  const lastIssues = useRef(item.memberIssues);
  useLayoutEffect(() => {
    if (hasIssues || !issueMotion.mounted) lastIssues.current = item.memberIssues;
  }, [hasIssues, item.memberIssues, issueMotion.mounted]);
  const issues = (issueMotion.closing ? lastIssues.current : item.memberIssues) ?? [];
  const showRunningTag = !stopped && item.column === "active" && item.mongleState === "running";
  const showAwaitingTag = !stopped && item.column === "active" && item.mongleState === "awaiting";
  const showNoteBadge = Boolean(item.note) && item.column !== "done";
  const showDoneStamp = item.column === "done";
  const showFreshUpdated = item.column === "fresh" && timeLabel !== null;
  const hasMetaBadges = Boolean(item.due) || showRunningTag || showAwaitingTag || Boolean(item.progress) || showNoteBadge || showDoneStamp || showFreshUpdated;
  const showFooterLane = !hideCommodore;
  const allMissionsDone = item.progress !== null && item.progress.done === item.progress.total;
  const triageColumnBadge = showColumnBadge
    ? item.column === "review"
      ? { tone: "is-review" as const, label: t("commandBoard.triage.colReview") }
      : item.column === "active"
        ? { tone: "is-overdue" as const, label: t("commandBoard.triage.colActiveOverdue") }
        : item.column === "fresh"
          ? { tone: "is-overdue" as const, label: t("commandBoard.triage.colFreshOverdue") }
          : null
    : null;
  const showReviewPill = item.column === "review"
    && Boolean(item.reviewNote)
    && (!showColumnBadge || item.reviewNote !== t("commanderTab.status.review"));

  return (
    <article
      className={[
        "command-board-card",
        selected ? "is-selected" : "",
        dragging ? "is-dragging" : "",
        settling ? "is-settling" : "",
        movePending ? "is-move-pending" : "",
        moveMenuOpen ? "is-menu-open" : "",
        quickActive ? "is-quick-open" : "",
        item.column === "done" ? "is-done" : "",
      ].filter(Boolean).join(" ")}
      style={toneStyle}
      ref={cardRef}
      data-command-board-card={item.id}
      draggable={draggable && !quickActive}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === "command-board-card-settle") {
          onSettleEnd?.();
        }
      }}
      onClick={(event) => {
        if ((event.target as Element).closest("button, [data-stop-card]")) return;
        onSelect(openButtonRef.current ?? event.currentTarget);
      }}
    >
      {triageColumnBadge ? (
        <span className={`command-board-card-col-badge ${triageColumnBadge.tone}`}>
          <span className="command-board-card-col-dot" aria-hidden="true" />
          <span>{triageColumnBadge.label}</span>
        </span>
      ) : null}

      {/* Row 1: 목표 제목을 최상단 히어로 버튼으로 (중첩 버튼 없는 접근성 구조 + 키보드 이동 단축키 유지) */}
      <button
        ref={openButtonRef}
        type="button"
        aria-pressed={selected}
        className={`command-board-card-title${query && item.title.toLowerCase().includes(query) ? " command-board-match-title" : ""}`}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
          if (!event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            const title = event.currentTarget;
            const list = title.closest("[data-command-board-col], .command-board-triage-scroll");
            const titles = Array.from(list?.querySelectorAll<HTMLButtonElement>(".command-board-card-title") ?? [])
              .filter((button) => !button.closest('[inert], [aria-hidden="true"]'));
            titles[titles.indexOf(title) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
            return;
          }
          if (!onMoveTo || dispatching) return;
          if (event.key === "]" || (event.key === "ArrowRight" && event.shiftKey)) {
            const nextCol = resolveCommandBoardStepTarget(item.column, "next");
            if (nextCol) {
              event.preventDefault();
              onMoveTo(nextCol);
            }
          } else if (event.key === "[" || (event.key === "ArrowLeft" && event.shiftKey)) {
            const prevCol = resolveCommandBoardStepTarget(item.column, "prev");
            if (prevCol) {
              event.preventDefault();
              onMoveTo(prevCol);
            }
          } else if (event.key === "m" || event.key === "M") {
            event.preventDefault();
            setMoveMenuOpen(true);
          }
        }}
      >
        <SwarmGlyph mode={item.objective.executionMode} />{boardMatch(item.title, query)}
      </button>
      {query ? (
        <CardMatchContext title={item.title} note={item.note} owner={commodore.name} hideOwner={hideCommodore} query={query} />
      ) : null}

      {asks.length > 0 ? (
        <div className="command-board-holds-stack">
          {asks.map(({ id, ask, text }) => (
            <button key={id} type="button" className="command-board-review-pill is-decision" title={text} onClick={() => onAnswer(ask)}>
              <span className="command-board-review-head">
                <strong>{t("commandBoard.decision.answer")}</strong>
                <span className="command-board-review-arrow" aria-hidden="true">→</span>
              </span>
              <span className="command-board-review-text">{text}</span>
            </button>
          ))}
        </div>
      ) : null}

      {recentCompletion ? (
        <div className="command-board-card-recent" title={recentCompletion}>
          <span className="command-board-card-recent-k">{t("commandBoard.col.doneDesc")} · </span>
          {recentCompletion}
        </div>
      ) : null}

      {issueMotion.mounted || ((showColumnBadge || item.column === "review") && item.personHolds.length > 0) ? (
        <div className="command-board-holds-stack" data-motion={item.personHolds.length ? undefined : issueMotion.motionState}>
          {(stopped || (issueMotion.closing && !issues.length)) && <button type="button" inert={issueMotion.closing} className="command-board-review-pill is-decision is-stopped"
            onClick={(event) => onSelect(event.currentTarget, undefined, "members", openButtonRef.current)}>
            {ot("objectives.members.stopped")}
          </button>}
          {issues.map(({ member, status }) => (
            <button type="button" inert={issueMotion.closing} key={member.id} className="command-board-review-pill is-decision"
              onClick={(event) => onSelect(event.currentTarget, { memberId: member.id }, "members", openButtonRef.current)}>
              <span className="command-board-review-head">
                <strong>{status === "failed" ? ot("objectives.members.checkFailure", { role: member.role }) : `${member.role} · ${ot("objectives.members.requested")}`}</strong>
                <span className="command-board-review-arrow" aria-hidden="true">→</span>
              </span>
              {status === "failed" && member.failure && <span className="command-board-review-text">{ot("objectives.members.seeReason")}</span>}
            </button>
          ))}
          {item.personHolds.map(({ target, reason }) => (
            <button
              type="button"
              key={target}
              className="command-board-review-pill is-decision"
              title={reason}
              onClick={(event) => onSelect(event.currentTarget, target, undefined, openButtonRef.current)}
            >
              <span className="command-board-review-head">
                <strong>{t("commandBoard.decision.turn", { label: t(decisionLabelKey(target)) })}</strong>
                <span className="command-board-review-arrow" aria-hidden="true">→</span>
              </span>
              {reason ? <span className="command-board-review-text">{reason}</span> : null}
            </button>
          ))}
        </div>
      ) : showReviewPill ? (
        <div className="command-board-review-pill is-passive">
          <span className="command-board-review-dot" aria-hidden="true" />
          <span className="command-board-review-text">{item.reviewNote}</span>
        </div>
      ) : null}

      {summary && conversationLine ? (
        <button
          type="button"
          className="command-board-card-conversation"
          title={conversationLine}
          aria-label={[conversationLine, t("commandBoard.chat.open"), summary.decisions && t("commandBoard.chat.only")].filter(Boolean).join(" · ")}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(event.currentTarget, { decisionsOnly: summary.decisions > 0 });
          }}
        >
          <span className="command-board-card-conversation-text">{conversationLine}</span>
          <span className="command-board-review-arrow" aria-hidden="true">→</span>
        </button>
      ) : null}

      {/* Row 3: 칩 없는 글자·도트·여백 메타 줄 */}
      {hasMetaBadges ? (
        <div className="command-board-card-badges">
          {item.due ? (
            <span className={`command-board-due${item.due.overdue ? " is-overdue" : ""}`}>
              <span>
                {item.due.overdue
                  ? t("commandBoard.card.overdue", { date: formatShortDueDate(item.due.date) })
                  : formatShortDueDate(item.due.date)}
              </span>
            </span>
          ) : null}

          {showRunningTag ? (
            <span className="command-board-live-tag">
              <span className="command-board-live-dot" aria-hidden="true" />
              <span>{t("commandBoard.inspector.statusRunning")}</span>
            </span>
          ) : null}

          {showAwaitingTag ? (
            <span className="command-board-awaiting-tag">
              <span className="command-board-review-dot" aria-hidden="true" />
              <span>{item.activityLine ?? t("commanderTab.status.awaiting")}</span>
            </span>
          ) : null}

          {item.progress ? (
            <span
              className={`command-board-meta-item${allMissionsDone ? " is-done" : ""}`}
              title={t("commandBoard.card.missionsCount", { done: item.progress.done, total: item.progress.total })}
            >
              <span>{item.progress.done}/{item.progress.total}</span>
            </span>
          ) : null}

          {showNoteBadge ? (
            <span className="command-board-meta-item is-icon-only" title={item.note}>
              <NoteGlyph />
            </span>
          ) : null}

          {showDoneStamp ? (
            <span className="command-board-done-stamp">
              ✓ {timeLabel ?? t("commandBoard.col.done")}
            </span>
          ) : null}

          {showFreshUpdated ? (
            <span className="command-board-card-updated">{timeLabel}</span>
          ) : null}
        </div>
      ) : null}

      {!quickActive && delivery && phase !== "accepted" && <DeliveryNotice delivery={delivery} hasDraft={hasDraft} language={language} openChat={openChat} />}
      {/* 지시 접수 상태 레일 (실제 이동 전까지 원래 열에 잔류하며 조용한 1줄 레일로 구별) */}
      {pendingDispatch ? (
        <div className="command-board-dispatch-bar" data-sent={!dispatching && !pendingTargetCol} role="status">
          {dispatching || pendingTargetCol ? <span className="command-board-live-dot" aria-hidden="true" /> : null}
          <span className="command-board-dispatch-text">
            {dispatching
              ? t("commandBoard.card.dispatching", { name: commodore.name })
              : pendingTargetCol
                ? t("commandBoard.move.pendingStatus", { col: t(pendingTargetCol.labelKey) })
                : t("commandBoard.card.sent")}
          </span>
          {!dispatching && onCheckMove ? (
            <button type="button" className="command-board-dispatch-link" onClick={onCheckMove}>
              {t("commandBoard.move.checkChat")}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Row 4: 카드 푸터 (담당 아바타·이름 + 호버·키보드 포커스 시 인라인 액션 드러남) */}
      {showFooterLane || (!quickActive && !dispatching) ? (
        <div className={`command-board-card-foot${!showFooterLane ? " is-actions-only" : ""}`}>
          {showFooterLane ? (
            <span className="command-board-card-owner">
              <span className="command-board-card-avatar" title={commodore.name} data-tooltip={commodore.name}>
                <BoardCommodoreAvatar commodore={commodore} state={commodore.running ? "running" : "idle"} size={18} />
              </span>
              <span className="command-board-card-owner-name">{boardMatch(commodore.name, query)}</span>
              <MachineMark commodore={commodore} />
            </span>
          ) : null}

          {quickActive || dispatching ? null : (
            <div className={`command-board-card-actions${quickEnabled ? " has-quick" : ""}`} data-stop-card="1">
              {quickEnabled ? (
                <button
                  type="button"
                  className="command-board-card-quick-btn"
                  data-tooltip={quickHeading}
                  title={quickHeading}
                  aria-label={`${t("commandBoard.quick.button")} · ${quickHeading}`}
                  aria-expanded={quickActive}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMoveMenuOpen(false);
                    onQuickOpenChange?.(true);
                  }}
                >
                  <PlaneGlyph />
                  <span>{t("commandBoard.quick.button")}</span>
                </button>
              ) : null}
              {draggable ? (
                <span className="command-board-card-grip" aria-hidden="true">
                  <GripGlyph />
                </span>
              ) : null}
              {onMoveTo ? (
                <MoveStatusMenu
                  from={item.column}
                  open={moveMenuOpen}
                  onOpenChange={setMoveMenuOpen}
                  onSelect={onMoveTo}
                  variant="card"
                  returnFocusTo={() => openButtonRef.current}
                />
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {/* 진행 중 카드의 임무 진행률: 하단 3px 슬림 트랙 */}
      {item.column === "active" && item.progress ? (
        <div className="command-board-progress">
          <span className={`command-board-progress-fill${allMissionsDone ? " is-done" : ""}`} style={{ width: `${pct}%` }} />
        </div>
      ) : null}

      {/* 카드 안 하단 인라인 빠른 지시 트레이 — 팝오버 없이 프리셋·한 줄 지시를 공용 지시 경로로 보낸다.
          전송 성공으로 닫히는 중(접수 안내가 있는 카드)에는 투명한 높이가 남지 않도록 닫힘 모션 없이 바로 뺀다. */}
      {onQuickDispatch && quickMotion.mounted && !(pendingDispatch && quickMotion.closing) ? (
        <CommandBoardQuickTray
          item={item}
          commodore={commodore}
          open={quickActive}
          closing={quickMotion.closing}
          motionState={quickMotion.motionState}
          heading={quickHeading}
          returnFocusRef={openButtonRef}
          onExited={quickMotion.finishClosing}
          onClose={() => onQuickOpenChange?.(false)}
          onChat={openChat}
          onDecision={(target) => onSelect(openButtonRef.current, target)}
          onDispatch={onQuickDispatch}
        />
      ) : null}

      {/* 검토 대기함 목록 전용: 카드에서 바로 결정 패킷 연속 검토로 진입 */}
      {onOpenPacket ? (
        <div className="command-board-triage-card-foot" data-stop-card="1">
          <button
            type="button"
            className="command-board-triage-packet-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpenPacket();
            }}
          >
            {t("commandBoard.triage.openPacket")} →
          </button>
        </div>
      ) : null}
    </article>
  );
});

/**
 * 카드별 빠른 지시 트레이 — 사령관 미니 헤더 + 열별 공용 프리셋 칩 + 컴팩트 입력창.
 * 완결형 프리셋은 누르는 즉시 전송하고, 추가 입력형(`": "`로 끝남)은 입력창에 채운 뒤 커서를 끝으로 옮긴다.
 * Esc·바깥 클릭은 공용 팝업 층 계약으로 닫으며, Esc로 닫으면 카드 제목 버튼으로 포커스를 돌려준다.
 */
function CommandBoardQuickTray({
  item,
  commodore,
  open,
  closing,
  motionState,
  heading,
  returnFocusRef,
  onExited,
  onClose,
  onDecision,
  onChat,
  onDispatch,
}: {
  readonly item: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
  readonly open: boolean;
  readonly closing: boolean;
  readonly motionState: "open" | "closing";
  readonly heading: string;
  readonly returnFocusRef: RefObject<HTMLButtonElement | null>;
  readonly onExited: () => void;
  readonly onClose: () => void;
  readonly onDecision: (target: PersonHoldTarget) => void;
  readonly onChat: () => void;
  readonly onDispatch: (value: CommodoreReferenceValue) => Promise<void>;
}) {
  const t = useT();
  const trayRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<CommodoreReferenceInputHandle>(null);
  const language = useConsoleLocale();
  const ct = getCommodoreT(language);
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const room = cardDraftKey(item.commodoreId, item.id);
  const draft = getQuickDraft(room, server);
  const delivery = useMessageDelivery(room);
  const value = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const { text } = value;
  const sending = value.sending || delivery?.busy;
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const presets = commandBoardPresets(item);

  const restoreCardFocus = useCallback(() => {
    const target = returnFocusRef.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [returnFocusRef]);

  usePopupDismiss({
    open,
    surfaceRef: trayRef,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      onClose();
      if (reason === "escape") restoreCardFocus();
    },
  });

  // 열리면 입력창에 자동 포커스하고, 열 스크롤 영역 아래로 잘리지 않게 카드를 보이는 범위로 끌어온다.
  useEffect(() => {
    if (!open) return undefined;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      const card = trayRef.current?.closest<HTMLElement>("[data-command-board-card]");
      card?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const send = async (preset?: string) => {
    if (!preset) inputRef.current?.flush();
    if (!(preset ?? draft.read().text).trim()) {
      setError(t("commandBoard.error.emptyPrompt"));
      inputRef.current?.focus();
      return;
    }
    // React가 버튼을 비활성화하기 전 같은 이벤트 루프의 연타도 실패로 표시하지 않는다.
    if (submitting.current || sending || delivery?.busy) return;
    if (!preset) inputRef.current?.finishComposition(EMPTY_REFERENCE_VALUE);
    submitting.current = true;
    const tray = trayRef.current;
    const focusWasInside = tray?.contains(document.activeElement) === true;
    const stillOpen = () => tray?.isConnected && tray.dataset.motionState === "open" && isServerLive(server);
    setError(null);
    try {
      const unchanged = await draft.send(onDispatch, preset);
      if (!unchanged || !stillOpen()) return;
      onClose();
      if (focusWasInside) restoreCardFocus();
    } catch (caught) {
      if (!stillOpen() || caught instanceof DeliveryDismissed) return;
      const code = caught instanceof Error && caught.message ? caught.message : "failed";
      setError(t("commandBoard.error.sendFailed", { code }));
      inputRef.current?.focus();
    } finally {
      submitting.current = false;
    }
  };

  const fillComposer = (prompt: string) => {
    draft.edit(prompt);
    setError(null);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.placeCaretAtEnd();
    });
  };

  return (
    <div
      ref={trayRef}
      className={`command-board-quick-tray${closing ? " is-closing" : ""}`}
      data-stop-card="1"
      data-motion-state={motionState}
      role="group"
      aria-label={heading}
      aria-busy={sending || undefined}
      onAnimationEnd={(event) => {
        if (closing && event.target === event.currentTarget) onExited();
      }}
    >
      <div className="command-board-quick-head">
        <CommandBoardRecipient commodoreId={commodore.id} running={commodore.running} label={heading} />
        <button
          type="button"
          className="command-board-quick-close"
          aria-label={t("commandBoard.quick.close")}
          title={t("commandBoard.quick.close")}
          onClick={() => {
            onClose();
            restoreCardFocus();
          }}
        >
          <CloseGlyph />
        </button>
      </div>

      <div className="command-board-presets command-board-quick-presets" role="group" aria-label={t("commandBoard.card.presetsAria")}>
        {presets.map((preset) => {
          if ("target" in preset) {
            return (
              <button
                key={preset.id}
                type="button"
                className="command-board-preset-chip command-board-quick-preset"
                data-quick-preset={preset.id}
                data-quick-preset-kind="decision"
                disabled={sending}
                onClick={() => onDecision(preset.target)}
              >
                {t("commandBoard.decision.open", { label: t(preset.labelKey) })}
              </button>
            );
          }
          const prompt = t(preset.promptKey);
          const instant = isCommandBoardPresetComplete(prompt);
          const hint = instant ? t("commandBoard.quick.presetSendHint") : t("commandBoard.quick.presetFillHint");
          return (
            <button
              key={preset.id}
              type="button"
              className={`command-board-preset-chip command-board-quick-preset ${instant ? "is-instant" : "is-compose"}`}
              data-quick-preset={preset.id}
              data-quick-preset-kind={instant ? "instant" : "compose"}
              title={hint}
              aria-label={`${t(preset.labelKey)} · ${hint}`}
              disabled={sending}
              onClick={() => {
                if (instant) void send(prompt);
                else fillComposer(prompt);
              }}
            >
              <span>{t(preset.labelKey)}</span>
              {instant ? <SendArrowGlyph /> : <PencilGlyph />}
            </button>
          );
        })}
      </div>

      {delivery?.read()?.phase !== "accepted" && <DeliveryNotice delivery={delivery} editor={draft.editor} hasDraft={!!text.trim()} language={language} openChat={onChat} />}
      <div className="command-board-quick-composer">
        <CommodoreReferenceInput
          ref={inputRef}
          t={ct}
          theaterId={item.commodoreId}
          threadObjectiveId={item.id}
          surface="quick"
          className="command-board-textarea command-board-quick-input"
          value={value}
          placeholder={t("commandBoard.quick.placeholder")}
          ariaLabel={t("commandBoard.card.promptAria", { name: commodore.name })}
          onChange={(next) => {
            draft.edit(next);
            if (error) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            if (event.nativeEvent.isComposing || event.keyCode === 229 || isPhoneTouchEnterNewline()) return;
            event.preventDefault();
            void send();
          }}
        />
        <button
          type="button"
          className="command-board-send-btn command-board-quick-send"
          aria-label={t("commandBoard.card.sendAria", { name: commodore.name })}
          title={t("commandBoard.card.sendAria", { name: commodore.name })}
          disabled={sending || text.trim().length === 0}
          onClick={() => void send()}
        >
          <PlaneGlyph />
        </button>
      </div>

      {error ? <p className="command-board-error" role="alert">{error}</p> : null}
    </div>
  );
}

interface ObjectivePromptProps {
  readonly commodores: readonly CommandBoardCommodore[];
  readonly initialCommodoreId: string;
  readonly place: GoalDraftPlace;
  readonly server: ServerStore | null;
  readonly onClose: () => void;
  readonly onSent: (commodoreId: string, receipt: CommodoreMessageReceipt | undefined, text: string, intent: GoalDraft["intent"]) => void;
}

/** 세 입구에서 본문과 진행 의도를 따로 편집한다. 받는 사람이 사라지면 다른 사령관에게 대신 보내지 않는다. */
function useObjectivePrompt({ commodores, initialCommodoreId, place, server, onClose, onSent }: ObjectivePromptProps) {
  const t = useT();
  const [draft] = useState(() => readGoalDraft(place, server));
  const [commodoreId, setCommodoreId] = useState(draft?.commodoreId ?? initialCommodoreId);
  const selected = commodores.find((comm) => comm.id === commodoreId);
  const [intent, setIntent] = useState<"register" | "run" | null>(draft?.intent ?? null);
  const [text, setText] = useState(draft?.text ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // 플로우가 대화로 물러나도 쓰던 글이 남는다. 사람이 스스로 닫거나 보내면 지운다.
  useEffect(() => { saveGoalDraft(place, { commodoreId, intent, text }, server); }, [commodoreId, intent, place, server, text]);
  const close = () => {
    saveGoalDraft(place, null, server);
    onClose();
  };

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const canSend = !!selected && !!text.trim() && !sending;
  const submit = async () => {
    if (!selected || !canSend) return;
    const prefix = intent === "register" ? t("commandBoard.create.presetRegisterPrompt")
      : intent === "run" ? t("commandBoard.create.presetRunPrompt") : "";
    setSending(true);
    setError(null);
    try {
      const receipt = await messageCommodore(selected.id, prefix + text.trim(), undefined, undefined, selected.server ? { server: selected.server } : undefined);
      if (inputRef.current?.isConnected) close();
      else saveGoalDraft(place, null, server);
      onSent(selected.id, receipt, text.trim(), intent);
    } catch (caught) {
      const code = caught instanceof Error && caught.message ? caught.message : "failed";
      setError(t("commandBoard.error.sendFailed", { code }));
    } finally {
      setSending(false);
    }
  };

  const presets = (
    <div className="command-board-presets">
      {(["register", "run"] as const).map((choice) => (
        <button
          key={choice}
          type="button"
          className={`command-board-preset-chip${intent === choice ? " is-picked" : ""}`}
          aria-pressed={intent === choice}
          disabled={sending}
          onClick={() => {
            setIntent(intent === choice ? null : choice);
            inputRef.current?.focus();
          }}
        >
          {t(choice === "register" ? "commandBoard.create.presetRegister" : "commandBoard.create.presetRun")}
        </button>
      ))}
    </div>
  );
  const input = {
    ref: inputRef,
    value: text,
    // 보내지 못했을 때 바로 고칠 수 있게 초점은 남긴다.
    readOnly: sending,
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
      setText(event.target.value);
      if (error) setError(null);
    },
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229 && !isPhoneTouchEnterNewline()) {
        event.preventDefault();
        void submit();
      }
    },
  };
  return { selected, setCommodoreId, presets, intent, input, submit, canSend, sending, error, close };
}

/** 맡을 사령관을 고른다. '목표 추가'와 대화의 새 목표 입력창이 함께 쓴다. */
function GoalCommodorePicker({ commodores, selected, disabled, open, setOpen, onPick }: {
  readonly commodores: readonly CommandBoardCommodore[];
  readonly selected: CommandBoardCommodore | undefined;
  readonly disabled: boolean;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly onPick: (commodoreId: string) => void;
}) {
  const t = useT();
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useBoardPopupDismiss(open, pickerRef, () => setOpen(false));

  return (
    <div className="command-board-popover-anchor" ref={pickerRef}>
      <button
        type="button"
        className="command-board-quick-add-comm"
        disabled={disabled}
        aria-label={t("commandBoard.quickAdd.pickCommodoreAria")}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen(!open)}
      >
        {selected ? (
          <>
            <BoardCommodoreAvatar commodore={selected} state={selected.running ? "running" : "idle"} size={16} />
            <span className="command-board-quick-add-comm-name">{selected.name}</span>
            <MachineMark commodore={selected} />
          </>
        ) : t("commandBoard.create.commodoreLabel")}
        <ChevronGlyph direction="down" />
      </button>
      {open ? (
        <div className="command-board-menu-popover is-up" role="menu">
          {commodores.map((comm) => (
            <button
              key={comm.id}
              type="button"
              role="menuitemradio"
              aria-checked={comm.id === selected?.id}
              className={`command-board-menu-item${comm.id === selected?.id ? " is-active" : ""}`}
              onClick={() => {
                setOpen(false);
                onPick(comm.id);
              }}
            >
              <BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "idle"} size={16} />
              <span className="command-board-popover-item-name">{comm.name}</span>
              <MachineMark commodore={comm} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function InlineQuickAddComposer(props: ObjectivePromptProps) {
  const t = useT();
  const { commodores } = props;
  const { selected, setCommodoreId, presets, input, submit, canSend, sending, error, close: onClose } = useObjectivePrompt(props);
  const [pickerOpen, setPickerOpen] = useState(false);
  return (
    <div className="command-board-quick-add-box">
      {presets}
      <textarea
        {...input}
        rows={2}
        className="command-board-textarea"
        placeholder={t("commandBoard.quickAdd.placeholder")}
        aria-label={t("commandBoard.quickAdd.placeholder")}
        onKeyDown={(event) => {
          input.onKeyDown(event);
          if (event.key === "Escape") {
            event.stopPropagation();
            if (pickerOpen) setPickerOpen(false);
            else onClose();
          }
        }}
      />
      {error ? <p className="command-board-error" role="alert">{error}</p> : null}
      <div className="command-board-quick-add-foot">
        <GoalCommodorePicker
          commodores={commodores}
          selected={selected}
          disabled={sending}
          open={pickerOpen}
          setOpen={setPickerOpen}
          onPick={(id) => {
            setCommodoreId(id);
            input.ref.current?.focus();
          }}
        />
        <div className="command-board-quick-add-actions">
          <button type="button" className="command-board-link-btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="command-board-quick-add-submit"
            disabled={!canSend}
            onClick={() => { void submit(); }}
          >
            {t("commandBoard.quickAdd.submit")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 대화의 입력창 자리에서 쓰는 새 목표. 대화에 쓰던 글은 아래 입력창에 그대로 있고 섞이지 않는다.
 * 그만두어도 쓰던 글은 남아 다시 열면 이어진다.
 */
export function GoalComposer({ commodoreId, server, onClose }: {
  /** 먼저 고를 사령관. */
  readonly commodoreId: string;
  readonly server: ServerStore | null;
  readonly onClose: () => void;
}) {
  const t = useT();
  const board = useCommandBoardData(true);
  const commodores = useMemo(() => board.commodores.filter((comm) => !comm.off), [board.commodores]);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  return commodores.length === 0 ? null : (
    <FlowFleetScope><GoalComposerForm
      place="create"
      commodores={commodores}
      initialCommodoreId={commodores.find((comm) => comm.id === commodoreId)?.id ?? commodores[0]!.id}
      server={server}
      onClose={onClose}
      // 보내는 사이 그만두거나 창을 닫았으면 플로우를 띄우지 않는다.
      onSent={(id, receipt, text, intent) => { if (here.current) showSentGoal({ commodoreId: id, receipt, text, intent }, server); }}
      label={t("commandBoard.newObjectiveShort")}
    /></FlowFleetScope>
  );
}

function GoalComposerForm({ label, onClose, ...props }: ObjectivePromptProps & { readonly label: string }) {
  const t = useT();
  const { selected, setCommodoreId, presets, input, submit, canSend, sending, error } = useObjectivePrompt({ ...props, onClose });
  const [pickerOpen, setPickerOpen] = useState(false);
  const cancel = t("commandBoard.create.leave");
  return (
    <div
      className="fc-composer-capsule companion-goal"
      role="group"
      aria-label={t("commandBoard.create.title")}
      data-holds-escape=""
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (pickerOpen) setPickerOpen(false);
        else onClose();
      }}
    >
      <div className="companion-goal-head">
        <span className="companion-goal-mark"><PlusGlyph />{label}</span>
        <button type="button" className="command-board-icon-btn is-compact" aria-label={cancel} title={cancel} onClick={onClose}><CloseGlyph /></button>
        <GoalCommodorePicker
          commodores={props.commodores}
          selected={selected}
          disabled={sending}
          open={pickerOpen}
          setOpen={setPickerOpen}
          onPick={(id) => {
            setCommodoreId(id);
            input.ref.current?.focus();
          }}
        />
        {presets}
      </div>
      {error ? <p className="command-board-error" role="alert">{error}</p> : null}
      <div className="companion-goal-row">
        <textarea {...input} rows={1} placeholder={t("commandBoard.create.promptPlaceholder")} aria-label={t("commandBoard.create.promptLabel")} />
        <ComposerSendButton aria-label={t("commandBoard.create.submit")} title={t("commandBoard.create.submit")} disabled={!canSend} onClick={() => void submit()} />
      </div>
    </div>
  );
}

/** personHold 카드 이동 시 제자리에서 사람 차례 판단(기준 승인·검토·후속 선택)을 끝내고 사령관 이동으로 이어 주는 모달. */
function PersonHoldMoveModal({
  item,
  commodore,
  tone,
  from,
  to,
  language,
  onOpenObjective,
  onClose,
}: {
  readonly item: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
  readonly tone: string;
  readonly from: CommandBoardColumnId;
  readonly to: CommandBoardColumnId;
  readonly language: "en" | "ko";
  readonly onOpenObjective: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    requestAnimationFrame(() => closeRef.current?.focus());
  }, []);

  const fromCol = COMMAND_BOARD_COLUMNS.find((c) => c.id === from);
  const toCol = COMMAND_BOARD_COLUMNS.find((c) => c.id === to);
  const toneStyle = { "--cb-tone-ink": `var(--id-${tone})` } as CSSProperties;

  const holdKindLabel = (target: "criteria" | "review" | "followup") =>
    target === "criteria"
      ? t("commandBoard.move.personHoldKindCriteria")
      : target === "review"
        ? t("commandBoard.move.personHoldKindReview")
        : t("commandBoard.move.personHoldKindFollowup");

  return (
    <div className="command-board-hold-modal" style={toneStyle}>
      <div className="command-board-hold-head">
        <div className="command-board-hold-head-main">
          <div className="command-board-move-bar-who">
            <BoardCommodoreAvatar commodore={commodore} state={commodore.running ? "running" : "idle"} size={18} />
            <span className="command-board-move-bar-title">{t("commandBoard.move.personHoldTitle")}</span>
            {fromCol && toCol ? (
              <span className="command-board-move-bar-route">
                {t(fromCol.labelKey)} → {t(toCol.labelKey)}
              </span>
            ) : null}
          </div>
          <div className="command-board-hold-target-row">
            <span className="command-board-ref-chip" title={item.title}><SwarmGlyph mode={item.objective.executionMode} />@{item.title}</span>
            <button
              type="button"
              className="command-board-link-btn"
              onClick={onOpenObjective}
            >
              <span>{t("commandBoard.move.personHoldOpenDetail")}</span>
              <ObjectiveOpensGlyph />
            </button>
          </div>
          {toCol ? (
            <p className="command-board-hold-desc">
              {t("commandBoard.move.personHoldDesc", { col: t(toCol.labelKey) })}
            </p>
          ) : null}
        </div>
        <button
          ref={closeRef}
          type="button"
          className="command-board-icon-btn is-compact"
          aria-label={t("common.close")}
          onClick={onClose}
        >
          <CloseGlyph />
        </button>
      </div>

      <div className="command-board-hold-body">
        {item.personHolds.map((hold) => (
          <section key={hold.target} className="command-board-hold-section" aria-label={holdKindLabel(hold.target)}>
            <div className="command-board-hold-section-head">
              <span className="command-board-review-dot" aria-hidden="true" />
              <span className="command-board-hold-section-kind">{holdKindLabel(hold.target)}</span>
              {hold.reason ? <span className="command-board-hold-section-reason">{hold.reason}</span> : null}
            </div>
            {hold.target === "followup" ? (
              <HandedFollowupCard
                objectiveId={item.id}
                language={language}
                open={onOpenObjective}
              />
            ) : (
              <HandedInboxDetail
                objectiveId={item.id}
                kind={hold.target}
                language={language}
              />
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function CreateObjectivePromptModal(props: ObjectivePromptProps & {
  readonly layerRef: RefObject<HTMLDivElement | null>;
  readonly motion: ReturnType<typeof usePresenceMotion>;
}) {
  const t = useT();
  const toneOf = useAvatarToneOf();
  const { layerRef, commodores, motion } = props;
  const { selected, setCommodoreId, presets, intent, input, submit, canSend, sending, error, close: onClose } = useObjectivePrompt(props);
  const hintId = useId();
  const [hint, submitLabel] = intent === "register"
    ? [t("commandBoard.create.registerHint"), t("commandBoard.create.submitRegister")]
    : intent === "run"
      ? [t("commandBoard.create.runHint"), t("commandBoard.create.submitRun")]
      : [t("commandBoard.create.plainHint"), t("commandBoard.create.submit")];

  return (
    <div
      ref={layerRef}
      className="command-board-scrim command-board-create"
      data-motion-state={motion.motionState}
      role="dialog"
      aria-modal="true"
      aria-label={t("commandBoard.create.title")}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="command-board-modal" inert={motion.closing} onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) motion.finishClosing();
      }}>
        <div>
          <div className="command-board-modal-eyebrow">{t("commandBoard.create.eyebrow")}</div>
          <h3 className="command-board-modal-title">{t("commandBoard.create.title")}</h3>
        </div>

        <div className="command-board-modal-field">
          <span>{t("commandBoard.create.commodoreLabel")}</span>
          <div className="command-board-comm-choices" role="group" aria-label={t("commandBoard.create.commodoreLabel")}>
            {commodores.map((comm) => {
              const tone = toneOf(commodoreAvatarKey(comm.id));
              return (
                <button
                  key={comm.id}
                  type="button"
                  className="command-board-comm-choice"
                  aria-pressed={selected?.id === comm.id}
                  disabled={sending}
                  style={{ "--cb-tone-ink": `var(--id-${tone})` } as CSSProperties}
                  onClick={() => setCommodoreId(comm.id)}
                >
                  <BoardCommodoreAvatar commodore={comm} state={comm.running ? "running" : "idle"} size={16} />
                  <span>{comm.name}</span>
                  <MachineMark commodore={comm} />
                </button>
              );
            })}
          </div>
        </div>

        <div className="command-board-modal-field">
          {presets}
          <p id={hintId} className="command-board-modal-desc" aria-live="polite">
            <span key={intent} className="command-board-hint">{hint}</span>
          </p>
        </div>

        <label className="command-board-modal-field">
          <span>{t("commandBoard.create.promptLabel")}</span>
          <textarea
            {...input}
            rows={3}
            aria-describedby={hintId}
            className="command-board-modal-textarea"
            placeholder={t("commandBoard.create.promptPlaceholder")}
          />
        </label>

        {error ? <p className="command-board-error" role="alert">{error}</p> : null}

        <div className="command-board-modal-foot">
          <button type="button" className="command-board-modal-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" className="command-board-modal-btn is-primary" disabled={!canSend} onClick={() => { void submit(); }}>
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function BatchDonePromptModal({
  motion,
  layerRef,
  items,
  commodoreMap,
  onClose,
  onSent,
}: {
  readonly motion: ReturnType<typeof usePresenceMotion>;
  readonly layerRef?: RefObject<HTMLDivElement | null>;
  readonly items: readonly CommandBoardCardItem[];
  readonly commodoreMap: ReadonlyMap<string, CommandBoardCommodore>;
  readonly onClose: () => void;
  readonly onSent: (commodoreCount: number, itemCount: number) => void;
}) {
  const t = useT();
  const [prompt, setPrompt] = useState(() => t("commandBoard.batch.defaultPrompt"));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = useMemo(() => batchDoneTargets(items, t), [items, t]);

  const submit = async () => {
    if (sending || items.length === 0) return;
    setSending(true);
    setError(null);
    try {
      const count = await dispatchBatchDonePrompt(targets, prompt);
      onSent(count, items.length);
    } catch (caught) {
      const code = caught instanceof Error && caught.message ? caught.message : "failed";
      setError(t("commandBoard.error.sendFailed", { code }));
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      ref={layerRef}
      className="command-board-scrim command-board-create"
      inert={motion.closing}
      data-motion-state={motion.motionState}
      role="dialog"
      aria-modal="true"
      aria-label={t("commandBoard.batch.title", { n: items.length })}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="command-board-modal" onAnimationEnd={(event) => {
        if (motion.closing && event.target === event.currentTarget) motion.finishClosing();
      }}>
        <div>
          <div className="command-board-modal-eyebrow">{t("commandBoard.batch.eyebrow")}</div>
          <h3 className="command-board-modal-title">{t("commandBoard.batch.title", { n: items.length })}</h3>
        </div>
        <div className="command-board-modal-desc command-board-batch-targets">
          {t("commandBoard.batch.body")}
          {targets.map(({ commodoreId, summary }) => (
            <div key={commodoreId}><strong>{commodoreMap.get(commodoreId)?.name}</strong> · {summary}</div>
          ))}
        </div>
        <textarea
          rows={2}
          className="command-board-modal-textarea"
          value={prompt}
          disabled={sending}
          onChange={(event) => setPrompt(event.target.value)}
        />
        {error ? <p className="command-board-error" role="alert">{error}</p> : null}
        <div className="command-board-modal-foot">
          <button type="button" className="command-board-modal-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" className="command-board-modal-btn is-primary" disabled={sending || !prompt.trim()} onClick={() => { void submit(); }}>
            {t("commandBoard.batch.submit")}
          </button>
        </div>
      </div>
    </div>
  );
}
