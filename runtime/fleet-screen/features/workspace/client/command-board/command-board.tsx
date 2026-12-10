import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type RefObject } from "react";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { BriefMarkdown } from "@fleet-console/markdown/brief";
import "@fleet-console/markdown/styles.css";

import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { openConsoleArchive } from "../../../settings/client/settings-door.js";
import { useObjectiveArchive } from "../../../../core/client/src/integration/objective-archive.js";
import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";
import { openCommodoreConversation } from "../../../commodore/client/commodore-conversation.js";
import { messageCommodore } from "../../../commodore/client/commodore-state.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useAvatarToneOf } from "../avatar-accent.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import { openCommanderRowGlyphTab } from "../commander-tab/commander-popups.js";
import { CommanderRowGlyphs } from "../commander-tab/commander-row-glyphs.js";
import { HandedFollowupCard } from "../../../objectives/client/handed-followups.js";
import { HandedInboxDetail } from "../../../objectives/client/handed-inbox.js";
import {
  COMMAND_BOARD_COLUMNS,
  COMMAND_BOARD_PRESETS,
  availableCommandBoardMoves,
  createPendingDispatch,
  dispatchBatchDonePrompt,
  dispatchObjectivePrompt,
  formatDoneStamp,
  formatRelativeTime,
  formatShortDueDate,
  reconcilePendingDispatch,
  resolveCommandBoardMove,
  resolveCommandBoardStepTarget,
  useCommandBoardData,
  type CommandBoardCardItem,
  type CommandBoardColumnId,
  type CommandBoardCommodore,
  type CommandBoardPendingDispatch,
} from "./command-board-data.js";
import {
  clearCommandBoardCommodoreFilter,
  setCommandBoardViewMode,
  toggleCommandBoardCommodoreFilter,
  useCommandBoardState,
} from "./command-board-store.js";
import "./command-board.css";

export const CommandBoardGlyph = ({ size = 15 }: { readonly size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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

const CheckBoxGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="2.5" width="11" height="11" rx="2.2" />
    <path d="M5.5 8.1l1.7 1.7 3.3-3.5" />
  </svg>
);

const CheckMarkGlyph = () => (
  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.2 6.2 4.8 8.8 9.8 3.2" />
  </svg>
);

const ClockGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3.2l2.1 1.3" />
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

const SendGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" />
  </svg>
);

const ExternalGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6" />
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
  readonly warn?: boolean;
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
 * 데스크톱 목표 보드(Command Board) — 단일 52px 헤더 + 통합 필터 팝오버 + 제목 우선 콤팩트 카드
 * + 열별 독립 스크롤 & 인라인 추가 + 하단 플로팅 보기 독 + 카드 상세·지시 팝업 + 가드레일 드래그 지시.
 */
export function CommandBoardStage() {
  const t = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const board = useCommandBoardData(true);
  const store = useCommandBoardState();
  const archive = useObjectiveArchive();
  const toneOf = useAvatarToneOf();

  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterCommodoreQuery, setFilterCommodoreQuery] = useState("");
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [onlyDue, setOnlyDue] = useState(false);
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [doneMenuOpen, setDoneMenuOpen] = useState(false);

  const [collapsedLanes, setCollapsedLanes] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [pendingDispatches, setPendingDispatches] = useState<ReadonlyMap<string, CommandBoardPendingDispatch>>(() => new Map());
  const [modal, setModal] = useState<ActiveModal | null>(null);

  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddCommodoreId, setQuickAddCommodoreId] = useState<string | null>(null);

  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<CommandBoardColumnId | null>(null);
  const [dragOverLane, setDragOverLane] = useState<{ readonly commodoreId: string; readonly col: CommandBoardColumnId } | null>(null);
  const [pendingMove, setPendingMove] = useState<PendingMoveIntent | null>(null);
  const [moveBarError, setMoveBarError] = useState<string | null>(null);
  const [personHoldMove, setPersonHoldMove] = useState<PersonHoldMoveIntent | null>(null);
  const [sendingMove, setSendingMove] = useState(false);

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filterAnchorRef = useRef<HTMLDivElement | null>(null);
  const filterSearchRef = useRef<HTMLInputElement | null>(null);
  const doneMenuAnchorRef = useRef<HTMLDivElement | null>(null);
  const modalLayerRef = useRef<HTMLDivElement | null>(null);
  const moveBarRef = useRef<HTMLDivElement | null>(null);
  const holdModalRef = useRef<HTMLDivElement | null>(null);
  const inspectorModalRef = useRef<HTMLDivElement | null>(null);
  const moveInputRef = useRef<HTMLInputElement | null>(null);
  const lastOpenedCardTriggerRef = useRef<HTMLElement | null>(null);

  // 서버 전환·멈춤 오버레이의 `dismissAllLayers`와 Esc LIFO 한 겹 규칙을 지휘판 안의 모든 뜬 층에 등록한다.
  usePopupDismiss({
    open: filterOpen,
    surfaceRef: filterAnchorRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => setFilterOpen(false),
  });
  usePopupDismiss({
    open: doneMenuOpen,
    surfaceRef: doneMenuAnchorRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => setDoneMenuOpen(false),
  });
  usePopupDismiss({
    open: selectedCardId !== null,
    surfaceRef: inspectorModalRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      setSelectedCardId(null);
      if (reason === "escape" && lastOpenedCardTriggerRef.current?.isConnected) {
        lastOpenedCardTriggerRef.current.focus();
      }
    },
  });
  usePopupDismiss({
    open: modal !== null,
    surfaceRef: modalLayerRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => setModal(null),
  });
  usePopupDismiss({
    open: pendingMove !== null,
    surfaceRef: moveBarRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => {
      setPendingMove(null);
      setMoveBarError(null);
    },
  });
  usePopupDismiss({
    open: personHoldMove !== null,
    surfaceRef: holdModalRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => setPersonHoldMove(null),
  });

  const showToast = useCallback((next: ToastNotice) => {
    setToast(next);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 4_500);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
  }, []);

  const commodoreMap = useMemo(() => new Map(board.commodores.map((c) => [c.id, c])), [board.commodores]);
  const itemMap = useMemo(() => new Map(board.items.map((item) => [item.id, item])), [board.items]);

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
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (quickAddOpen) {
          event.stopPropagation();
          setQuickAddOpen(false);
        } else if (searchOpen || searchQuery) {
          event.stopPropagation();
          setSearchQuery("");
          setSearchOpen(false);
        }
        return;
      }

      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && (active.matches("input, textarea, select") || active.isContentEditable)) return;
        if (modal !== null || pendingMove !== null || personHoldMove !== null || selectedCardId !== null) return;
        event.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modal, pendingMove, personHoldMove, quickAddOpen, searchOpen, searchQuery, selectedCardId]);

  const filterItems = useCallback((ignoreCommodoreFilter: boolean): readonly CommandBoardCardItem[] => {
    const q = searchQuery.trim().toLowerCase();
    return board.items.filter((item) => {
      if (!ignoreCommodoreFilter && store.selectedCommodores.size > 0 && !store.selectedCommodores.has(item.commodoreId)) return false;
      if (onlyAttention && !item.needsAttention) return false;
      if (onlyDue && item.due === null) return false;
      if (onlyOverdue && item.due?.overdue !== true) return false;
      if (q) {
        const comm = commodoreMap.get(item.commodoreId);
        const hay = `${item.title} ${item.note} ${comm?.name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [board.items, commodoreMap, onlyAttention, onlyDue, onlyOverdue, searchQuery, store.selectedCommodores]);

  const allFiltered = useMemo(() => filterItems(true), [filterItems]);
  const visibleItems = useMemo(() => filterItems(false), [filterItems]);
  const doneVisible = useMemo(() => visibleItems.filter((item) => item.column === "done"), [visibleItems]);
  const triageItems = useMemo(
    () => visibleItems.filter((item) => item.needsAttention || item.column === "review"),
    [visibleItems],
  );
  const attentionBadgeCount = useMemo(
    () => board.items.filter((item) => item.column === "review" || item.due?.overdue === true).length,
    [board.items],
  );

  const activeFilterCount = store.selectedCommodores.size
    + (onlyAttention ? 1 : 0)
    + (onlyDue ? 1 : 0)
    + (onlyOverdue ? 1 : 0);

  const clearAllFilters = useCallback(() => {
    clearCommandBoardCommodoreFilter();
    setOnlyAttention(false);
    setOnlyDue(false);
    setOnlyOverdue(false);
  }, []);

  const defaultCreateCommodoreId = useCallback((preferred: string | null = null): string | null => {
    if (preferred && commodoreMap.has(preferred)) return preferred;
    if (store.selectedCommodores.size === 1) {
      const [only] = store.selectedCommodores;
      if (only && commodoreMap.has(only)) return only;
    }
    return board.commodores[0]?.id ?? null;
  }, [board.commodores, commodoreMap, store.selectedCommodores]);

  // 사령관 run.phase 또는 목표 리비전이 바뀔 때까지 이동/지시 대기 상태를 유지하고, 변화가 감지되면 정리한다.
  useEffect(() => {
    if (pendingDispatches.size === 0) return;
    setPendingDispatches((prev) => {
      let changed = false;
      const next = new Map<string, CommandBoardPendingDispatch>();
      for (const [id, entry] of prev) {
        const reconciled = reconcilePendingDispatch(entry, itemMap.get(id), commodoreMap.get(entry.commodoreId));
        if (reconciled === null) {
          changed = true;
        } else {
          if (reconciled !== entry) changed = true;
          next.set(id, reconciled);
        }
      }
      return changed ? next : prev;
    });
  }, [commodoreMap, itemMap, pendingDispatches.size]);

  const openMoveConfirmBar = useCallback((item: CommandBoardCardItem, to: CommandBoardColumnId, label: string, prompt: string) => {
    setToast(null);
    setSelectedCardId(null);
    setPersonHoldMove(null);
    setMoveBarError(null);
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
    text: string,
    targetColumn: CommandBoardColumnId | null = null,
  ) => {
    const commodore = commodoreMap.get(item.commodoreId) ?? null;
    const pendingEntry = createPendingDispatch(item, commodore, targetColumn);
    setPendingDispatches((prev) => {
      const next = new Map(prev);
      next.set(item.id, pendingEntry);
      return next;
    });
    try {
      await dispatchObjectivePrompt(item.commodoreId, item.id, text);
      setSelectedCardId(null);
      const commName = commodore?.name ?? t("sidebar.commodore.fallback");
      showToast({ text: t("commandBoard.toast.sent", { name: commName, title: item.title }), commodoreId: item.commodoreId });
    } catch (caught) {
      setPendingDispatches((prev) => {
        if (!prev.has(item.id)) return prev;
        const next = new Map(prev);
        next.delete(item.id);
        return next;
      });
      throw caught;
    }
  }, [commodoreMap, showToast, t]);

  const handleQuickAddSubmit = useCallback(async (commodoreId: string, text: string) => {
    await messageCommodore(commodoreId, text);
    setQuickAddOpen(false);
    const commName = commodoreMap.get(commodoreId)?.name ?? t("sidebar.commodore.fallback");
    showToast({ text: t("commandBoard.toast.sentNew", { name: commName }), commodoreId });
  }, [commodoreMap, showToast, t]);

  const triggerMoveIntent = useCallback((cardId: string, to: CommandBoardColumnId) => {
    const item = itemMap.get(cardId);
    if (!item || item.column === to) return;
    const rule = resolveCommandBoardMove(item.column, to);
    if (!rule) return;
    if (!rule.allowed) {
      showToast({ text: t(rule.reasonKey), warn: true });
      return;
    }
    if (item.personHolds.length > 0) {
      setToast(null);
      setSelectedCardId(null);
      setPendingMove(null);
      setMoveBarError(null);
      setPersonHoldMove({ cardId: item.id, from: item.column, to });
      return;
    }
    openMoveConfirmBar(item, to, t(rule.labelKey), t(rule.promptKey));
  }, [itemMap, openMoveConfirmBar, showToast, t]);

  const submitPendingMove = useCallback(async () => {
    if (!pendingMove || sendingMove) return;
    const item = itemMap.get(pendingMove.cardId);
    const clean = pendingMove.prompt.trim();
    if (!item || !clean) {
      setMoveBarError(t("commandBoard.error.emptyPrompt"));
      moveInputRef.current?.focus();
      return;
    }
    setSendingMove(true);
    setMoveBarError(null);
    try {
      await handleDispatchCard(item, clean, pendingMove.to);
      setPendingMove(null);
    } catch (caught) {
      const code = caught instanceof Error && caught.message ? caught.message : "failed";
      setMoveBarError(t("commandBoard.error.sendFailed", { code }));
    } finally {
      setSendingMove(false);
    }
  }, [handleDispatchCard, itemMap, pendingMove, sendingMove, t]);

  const toggleLane = useCallback((commodoreId: string) => {
    setCollapsedLanes((prev) => {
      const next = new Set(prev);
      if (next.has(commodoreId)) next.delete(commodoreId);
      else next.add(commodoreId);
      return next;
    });
  }, []);

  const handleOpenCard = useCallback((cardId: string, trigger: HTMLElement | null) => {
    lastOpenedCardTriggerRef.current = trigger;
    setPendingMove(null);
    setMoveBarError(null);
    setPersonHoldMove(null);
    setSelectedCardId(cardId);
  }, []);

  const selectedCard = selectedCardId ? itemMap.get(selectedCardId) ?? null : null;
  const selectedCommodore = selectedCard ? commodoreMap.get(selectedCard.commodoreId) ?? null : null;

  const renderCard = (
    item: CommandBoardCardItem,
    options?: { readonly hideCommodore?: boolean; readonly draggable?: boolean },
  ) => {
    const commodore = commodoreMap.get(item.commodoreId);
    if (!commodore) return null;
    const tone = toneOf(commodoreAvatarKey(commodore.id));
    const pendingDispatch = pendingDispatches.get(item.id) ?? null;
    const movePending = pendingMove?.cardId === item.id || personHoldMove?.cardId === item.id || pendingDispatch !== null;
    const draggable = options?.draggable === true && pendingDispatch === null;
    return (
      <CommandBoardCard
        key={item.id}
        item={item}
        commodore={commodore}
        tone={tone}
        language={language}
        selected={selectedCardId === item.id}
        dragging={dragCardId === item.id}
        movePending={movePending}
        pendingDispatch={pendingDispatch}
        hideCommodore={options?.hideCommodore === true}
        draggable={draggable}
        onSelect={(el) => handleOpenCard(item.id, el)}
        onMoveTo={pendingDispatch === null ? (to) => triggerMoveIntent(item.id, to) : undefined}
        onDragStart={(event) => {
          setDragCardId(item.id);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", item.id);
        }}
        onDragEnd={() => {
          setDragCardId(null);
          setDragOverCol(null);
          setDragOverLane(null);
        }}
      />
    );
  };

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
    setDragOverCol(null);
    setDragOverLane(null);
    if (droppedId) triggerMoveIntent(droppedId, colId);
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
    setDragOverCol(null);
    setDragOverLane(null);
    if (!droppedId) return;
    const dropped = itemMap.get(droppedId);
    if (!dropped || dropped.commodoreId !== commodoreId) return;
    triggerMoveIntent(dropped.id, colId);
  };

  const openInlineQuickAdd = (preferredCommodoreId: string | null = null) => {
    if (store.viewMode !== "unified") setCommandBoardViewMode("unified");
    setQuickAddCommodoreId(defaultCreateCommodoreId(preferredCommodoreId));
    setQuickAddOpen(true);
  };

  const pendingMoveItem = pendingMove ? itemMap.get(pendingMove.cardId) ?? null : null;
  const pendingMoveCommodore = pendingMoveItem ? commodoreMap.get(pendingMoveItem.commodoreId) ?? null : null;
  const personHoldMoveItem = personHoldMove ? itemMap.get(personHoldMove.cardId) ?? null : null;
  const personHoldMoveCommodore = personHoldMoveItem ? commodoreMap.get(personHoldMoveItem.commodoreId) ?? null : null;

  return (
    <div className="command-board" data-command-board-view={store.viewMode} aria-label={t("commandBoard.aria")}>
      {/* 단일 52px 상단 헤더 — 좌측 제목·카운트, 중앙 Desktop 창 드래그 안전 여백, 우측 검색·필터 팝오버·새 목표 */}
      <header className="command-board-shell-bar">
        <div className="command-board-header-left">
          <span className="command-board-shell-mark" aria-hidden="true"><CommandBoardGlyph size={15} /></span>
          <h2 className="command-board-title">{t("commandBoard.title")}</h2>
          {board.commodores.length > 0 ? (
            <span className="command-board-count">{visibleItems.length}</span>
          ) : null}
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
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={t("commandBoard.searchPlaceholder")}
                  aria-label={t("commandBoard.searchAria")}
                />
                <button
                  type="button"
                  className="command-board-search-clear"
                  aria-label={t("commandBoard.searchClearAria")}
                  onClick={() => {
                    setSearchQuery("");
                    setSearchOpen(false);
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
                  setSearchOpen(true);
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
                <span>{t("commandBoard.filter.button")}</span>
                {activeFilterCount > 0 ? (
                  <span className="command-board-filter-badge">{activeFilterCount}</span>
                ) : null}
              </button>

              {filterOpen ? (
                <div className="command-board-popover" role="dialog" aria-label={t("commandBoard.filter.title")}>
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
                      <button
                        type="button"
                        className="command-board-filter-btn is-attention"
                        aria-pressed={onlyAttention}
                        onClick={() => setOnlyAttention((v) => !v)}
                      >
                        {t("commandBoard.filterAttention")}
                      </button>
                      <button
                        type="button"
                        className="command-board-filter-btn"
                        aria-pressed={onlyDue}
                        onClick={() => setOnlyDue((v) => !v)}
                      >
                        {t("commandBoard.filterDue")}
                      </button>
                      <button
                        type="button"
                        className="command-board-filter-btn is-overdue"
                        aria-pressed={onlyOverdue}
                        onClick={() => setOnlyOverdue((v) => !v)}
                      >
                        {t("commandBoard.filterOverdue")}
                      </button>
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
                                const count = allFiltered.filter((item) => item.commodoreId === comm.id).length;
                                return (
                                  <button
                                    key={comm.id}
                                    type="button"
                                    className={`command-board-popover-item${checked ? " is-active" : ""}`}
                                    aria-pressed={checked}
                                    onClick={() => toggleCommandBoardCommodoreFilter(comm.id)}
                                  >
                                    <span className={`command-board-checkbox${checked ? " is-checked" : ""}`} aria-hidden="true">
                                      {checked ? <CheckMarkGlyph /> : null}
                                    </span>
                                    <CommodoreAvatar commodoreId={comm.id} state={comm.running ? "running" : "idle"} size={18} label="" decorative />
                                    <span className="command-board-popover-item-name">{comm.name}</span>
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
              className="command-board-primary-btn"
              onClick={() => setModal({ kind: "create", defaultCommodoreId: defaultCreateCommodoreId() })}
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
          {/* 활성 필터 칩 띠 — 필터가 0개일 때는 DOM 자체를 그리지 않아 0px 유지 */}
          {activeFilterCount > 0 ? (
            <div className="command-board-active-filters" role="region" aria-label={t("commandBoard.filter.activeLabel")}>
              <span className="command-board-active-label">{t("commandBoard.filter.activeLabel")}</span>
              {[...store.selectedCommodores].map((cid) => {
                const comm = commodoreMap.get(cid);
                if (!comm) return null;
                return (
                  <button
                    key={cid}
                    type="button"
                    className="command-board-active-chip"
                    aria-label={t("commandBoard.filter.removeChipAria", { label: comm.name })}
                    onClick={() => toggleCommandBoardCommodoreFilter(cid)}
                  >
                    <CommodoreAvatar commodoreId={comm.id} state={comm.running ? "running" : "idle"} size={14} label="" decorative />
                    <span>{comm.name}</span>
                    <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                  </button>
                );
              })}
              {onlyAttention ? (
                <button
                  type="button"
                  className="command-board-active-chip is-attention"
                  aria-label={t("commandBoard.filter.removeChipAria", { label: t("commandBoard.filterAttention") })}
                  onClick={() => setOnlyAttention(false)}
                >
                  <span>{t("commandBoard.filterAttention")}</span>
                  <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                </button>
              ) : null}
              {onlyDue ? (
                <button
                  type="button"
                  className="command-board-active-chip"
                  aria-label={t("commandBoard.filter.removeChipAria", { label: t("commandBoard.filterDue") })}
                  onClick={() => setOnlyDue(false)}
                >
                  <span>{t("commandBoard.filterDue")}</span>
                  <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                </button>
              ) : null}
              {onlyOverdue ? (
                <button
                  type="button"
                  className="command-board-active-chip is-overdue"
                  aria-label={t("commandBoard.filter.removeChipAria", { label: t("commandBoard.filterOverdue") })}
                  onClick={() => setOnlyOverdue(false)}
                >
                  <span>{t("commandBoard.filterOverdue")}</span>
                  <span className="command-board-active-chip-x" aria-hidden="true">×</span>
                </button>
              ) : null}
              <button type="button" className="command-board-link-btn" onClick={clearAllFilters}>
                {t("commandBoard.filter.clearAll")}
              </button>
            </div>
          ) : null}

          <div className="command-board-body">
            <div className="command-board-stage-main">
              {store.viewMode === "unified" ? (
                <div className="command-board-canvas">
                  <div className="command-board-grid">
                    {COMMAND_BOARD_COLUMNS.map((col) => {
                      const colItems = visibleItems.filter((item) => item.column === col.id);
                      return (
                        <section
                          key={col.id}
                          className={`command-board-col${columnDropClass(col.id)}`}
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
                              <span className="command-board-col-count">{colItems.length}</span>
                            </div>

                            {col.id === "done" ? (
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
                                {doneMenuOpen ? (
                                  <div className="command-board-menu-popover" role="menu">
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
                                      onClick={() => {
                                        setDoneMenuOpen(false);
                                        openConsoleArchive();
                                      }}
                                    >
                                      {archive.total > 0 ? t("commandBoard.done.openArchive", { n: archive.total }) : t("commandBoard.done.openArchiveEmpty")}
                                    </button>
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>

                          <div className="command-board-col-list">
                            {colItems.length > 0
                              ? colItems.map((item) => renderCard(item, { draggable: true }))
                              : <div className="command-board-col-empty">{t("commandBoard.col.empty")}</div>}
                          </div>

                          {col.id === "fresh" ? (
                            <div className="command-board-col-quick-add">
                              {quickAddOpen ? (
                                <InlineQuickAddComposer
                                  commodores={board.commodores}
                                  initialCommodoreId={quickAddCommodoreId ?? defaultCreateCommodoreId() ?? board.commodores[0]!.id}
                                  onCancel={() => setQuickAddOpen(false)}
                                  onSubmit={handleQuickAddSubmit}
                                />
                              ) : (
                                <button
                                  type="button"
                                  className="command-board-quick-add-btn"
                                  onClick={() => openInlineQuickAdd()}
                                >
                                  <PlusGlyph />
                                  <span>{t("commandBoard.quickAdd.button")}</span>
                                </button>
                              )}
                            </div>
                          ) : null}
                        </section>
                      );
                    })}
                  </div>
                </div>
              ) : store.viewMode === "commodore" ? (
                <div className="command-board-swim-scroll">
                  <div className="command-board-swim-wrap">
                    <div className="command-board-swim-sticky">
                      {COMMAND_BOARD_COLUMNS.map((col) => {
                        const count = visibleItems.filter((item) => item.column === col.id).length;
                        return (
                          <div key={col.id} className="command-board-swim-col-head">
                            <span className={`command-board-col-dot is-${col.id}`} aria-hidden="true" />
                            <span className="command-board-col-title">{t(col.labelKey)}</span>
                            <span className="command-board-col-count">{count}</span>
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
                        const empty = activeComms.filter((comm) => !visibleItems.some((item) => item.commodoreId === comm.id));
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
                                    <button type="button" className="command-board-lane-toggle" aria-expanded={!collapsed} onClick={() => toggleLane(comm.id)}>
                                      <ChevronGlyph direction={collapsed ? "right" : "down"} />
                                      <CommodoreAvatar commodoreId={comm.id} state={comm.running ? "running" : "idle"} size={20} label="" decorative />
                                      <span className="command-board-lane-name">{comm.name}</span>
                                      {comm.sectionName ? <span className="command-board-col-desc">{comm.sectionName}</span> : null}
                                      {comm.autonomous ? <span className="command-board-lane-badge">{t("commandBoard.lane.autonomous")}</span> : null}
                                    </button>
                                    <div className="command-board-lane-actions">
                                      <span className="command-board-col-count">{laneItems.length}</span>
                                      <button type="button" className="command-board-col-btn" onClick={() => openCommodoreConversation(comm.id)}>
                                        {t("commandBoard.lane.openChat")}
                                      </button>
                                      <button type="button" className="command-board-col-btn" onClick={() => setModal({ kind: "create", defaultCommodoreId: comm.id })}>
                                        <PlusGlyph />
                                        <span>{t("commandBoard.newObjectiveShort")}</span>
                                      </button>
                                    </div>
                                  </div>
                                  {!collapsed ? (
                                    <div className="command-board-lane-grid">
                                      {COMMAND_BOARD_COLUMNS.map((col) => {
                                        const cellItems = laneItems.filter((item) => item.column === col.id);
                                        return (
                                          <div
                                            key={col.id}
                                            className={`command-board-lane-cell${laneCellDropClass(comm.id, col.id)}`}
                                            data-command-board-lane={comm.id}
                                            data-command-board-col={col.id}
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
                                            {cellItems.length > 0
                                              ? cellItems.map((item) => renderCard(item, { hideCommodore: true, draggable: true }))
                                              : <div className="command-board-lane-dot" aria-hidden="true">·</div>}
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
                                      <CommodoreAvatar commodoreId={comm.id} state="idle" size={16} label="" decorative />
                                      <span>{comm.name}</span>
                                    </span>
                                  ))}
                                </div>
                                <button type="button" className="command-board-col-btn" onClick={() => setModal({ kind: "create", defaultCommodoreId: empty[0]!.id })}>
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
                <div className="command-board-triage-scroll">
                  <div className="command-board-triage">
                    <div className="command-board-triage-head">
                      <div>
                        <h3 className="command-board-triage-title">{t("commandBoard.triage.title")}</h3>
                        <p className="command-board-triage-desc">{t("commandBoard.triage.desc")}</p>
                      </div>
                      <span className="command-board-triage-badge">{triageItems.length}</span>
                    </div>
                    {triageItems.length > 0 ? (
                      <div className="command-board-triage-list">
                        {triageItems.map((item) => renderCard(item))}
                      </div>
                    ) : (
                      <div className="command-board-col-empty">{t("commandBoard.triage.empty")}</div>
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
                    <CommandBoardGlyph size={13} />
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
                    onClick={() => setCommandBoardViewMode("triage")}
                  >
                    <InboxGlyph />
                    <span>{t("commandBoard.view.triage")}</span>
                    {attentionBadgeCount > 0 ? (
                      <span className="command-board-dock-badge">{attentionBadgeCount}</span>
                    ) : null}
                  </button>
                </nav>
              ) : null}

              {/* 안 C 가드레일 드래그-투-지시 확인 바 */}
              {pendingMove && pendingMoveItem && pendingMoveCommodore ? (
                <div
                  ref={moveBarRef}
                  className="command-board-move-bar"
                  role="region"
                  aria-label={pendingMove.label}
                  style={{ "--cb-tone-ink": `var(--id-${toneOf(commodoreAvatarKey(pendingMoveCommodore.id))})` } as CSSProperties}
                >
                  <div className="command-board-move-bar-head">
                    <div className="command-board-move-bar-who">
                      <CommodoreAvatar
                        commodoreId={pendingMoveCommodore.id}
                        state={pendingMoveCommodore.running ? "running" : "idle"}
                        size={18}
                        label=""
                        decorative
                      />
                      <span className="command-board-move-bar-title">
                        {pendingMoveCommodore.name} · {pendingMove.label}
                      </span>
                      <span className="command-board-move-bar-route">
                        {t(COMMAND_BOARD_COLUMNS.find((c) => c.id === pendingMove.from)!.labelKey)} → {t(COMMAND_BOARD_COLUMNS.find((c) => c.id === pendingMove.to)!.labelKey)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="command-board-icon-btn is-compact"
                      aria-label={t("common.cancel")}
                      onClick={() => {
                        setPendingMove(null);
                        setMoveBarError(null);
                      }}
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
                      @{pendingMoveItem.title}
                    </span>
                  </div>
                  <p className="command-board-move-bar-desc">{t("commandBoard.move.guardDesc")}</p>
                  <div className="command-board-move-bar-row">
                    <input
                      ref={moveInputRef}
                      type="text"
                      className="command-board-move-input"
                      value={pendingMove.prompt}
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
                      onClick={() => {
                        setPendingMove(null);
                        setMoveBarError(null);
                      }}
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
              aria-modal="true"
              aria-label={t("commandBoard.move.personHoldTitle")}
              onClick={(event) => {
                if (event.target === event.currentTarget) setPersonHoldMove(null);
              }}
            >
              <PersonHoldMoveModal
                item={personHoldMoveItem}
                commodore={personHoldMoveCommodore}
                tone={toneOf(commodoreAvatarKey(personHoldMoveCommodore.id))}
                from={personHoldMove.from}
                to={personHoldMove.to}
                language={language}
                onClose={() => setPersonHoldMove(null)}
              />
            </div>
          ) : null}

          {/* 카드 상세 · 사령관 지시 중앙 모달 팝업 */}
          {selectedCard && selectedCommodore ? (
            <div
              ref={inspectorModalRef}
              className="command-board-scrim"
              role="dialog"
              aria-modal="true"
              aria-label={selectedCard.title}
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setSelectedCardId(null);
                  if (lastOpenedCardTriggerRef.current?.isConnected) lastOpenedCardTriggerRef.current.focus();
                }
              }}
            >
              <div className="command-board-inspector-modal">
                <CommandBoardInspector
                  key={selectedCard.id}
                  item={selectedCard}
                  commodore={selectedCommodore}
                  tone={toneOf(commodoreAvatarKey(selectedCommodore.id))}
                  language={language}
                  autoFocusClose
                  onClose={() => {
                    setSelectedCardId(null);
                    if (lastOpenedCardTriggerRef.current?.isConnected) lastOpenedCardTriggerRef.current.focus();
                  }}
                  onDispatch={(text) => handleDispatchCard(selectedCard, text)}
                  onMoveTo={pendingDispatches.has(selectedCard.id) ? undefined : (to) => triggerMoveIntent(selectedCard.id, to)}
                />
              </div>
            </div>
          ) : null}
        </>
      )}

      {modal?.kind === "create" ? (
        <CreateObjectivePromptModal
          layerRef={modalLayerRef}
          commodores={board.commodores}
          initialCommodoreId={modal.defaultCommodoreId ?? board.commodores[0]?.id ?? ""}
          onClose={() => setModal(null)}
          onSent={(commodoreId) => {
            setModal(null);
            const name = commodoreMap.get(commodoreId)?.name ?? t("sidebar.commodore.fallback");
            showToast({ text: t("commandBoard.toast.sentNew", { name }), commodoreId });
          }}
        />
      ) : null}

      {modal?.kind === "batch-done" ? (
        <BatchDonePromptModal
          layerRef={modalLayerRef}
          items={doneVisible}
          commodoreMap={commodoreMap}
          onClose={() => setModal(null)}
          onSent={(commodoreCount, itemCount) => {
            setModal(null);
            showToast({ text: t("commandBoard.toast.sentBatch", { n: itemCount, count: commodoreCount }) });
          }}
        />
      ) : null}

      {toast ? (
        <div className={`command-board-toast${toast.warn ? " is-warn" : ""}${pendingMove ? " is-above-bar" : ""}`} role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.commodoreId ? (
            <button type="button" className="command-board-toast-btn" onClick={() => openCommodoreConversation(toast.commodoreId!)}>
              {t("commandBoard.toast.openChat")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 모바일 지휘판(4열 탭 + 사령관 필터 + 카드 탭 시 모달 상세·지시). */
export function MobileCommandBoard({
  initialCommodoreId = null,
  onOpenObjective,
}: {
  readonly initialCommodoreId?: string | null;
  readonly onOpenObjective?: (item: CommandBoardCardItem) => void;
}) {
  const t = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const board = useCommandBoardData(true);
  const toneOf = useAvatarToneOf();
  const [activeTab, setActiveTab] = useState<CommandBoardColumnId>("fresh");
  const [selectedCommodore, setSelectedCommodore] = useState<string | null>(initialCommodoreId);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const mobileInspectorRef = useRef<HTMLDivElement | null>(null);
  const [dispatchingIds, setDispatchingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [toast, setToast] = useState<string | null>(null);

  usePopupDismiss({
    open: selectedCardId !== null,
    surfaceRef: mobileInspectorRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => setSelectedCardId(null),
  });

  const commodoreMap = useMemo(() => new Map(board.commodores.map((c) => [c.id, c])), [board.commodores]);
  const visible = useMemo(
    () => (selectedCommodore ? board.items.filter((item) => item.commodoreId === selectedCommodore) : board.items),
    [board.items, selectedCommodore],
  );
  const tabItems = useMemo(() => visible.filter((item) => item.column === activeTab), [activeTab, visible]);
  const activeCard = selectedCardId ? board.items.find((item) => item.id === selectedCardId) ?? null : null;
  const activeCardCommodore = activeCard ? commodoreMap.get(activeCard.commodoreId) ?? null : null;

  return (
    <div className="command-board-mobile">
      <div className="command-board-roster">
        <button
          type="button"
          className={`command-board-pill${selectedCommodore === null ? " is-active" : ""}`}
          onClick={() => setSelectedCommodore(null)}
        >
          <span>{t("commandBoard.filterAll")}</span>
          <span className="command-board-pill-count">{board.items.length}</span>
        </button>
        {board.commodores.map((comm) => (
          <button
            key={comm.id}
            type="button"
            className={`command-board-pill${selectedCommodore === comm.id ? " is-active" : ""}`}
            onClick={() => setSelectedCommodore((current) => (current === comm.id ? null : comm.id))}
          >
            <CommodoreAvatar commodoreId={comm.id} state={comm.running ? "running" : "idle"} size={16} label="" decorative />
            <span>{comm.name}</span>
          </button>
        ))}
      </div>

      <div className="command-board-mobile-tabs" role="tablist">
        {COMMAND_BOARD_COLUMNS.map((col) => {
          const count = visible.filter((item) => item.column === col.id).length;
          const active = activeTab === col.id;
          return (
            <button
              key={col.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`command-board-mobile-tab${active ? " is-active" : ""}`}
              onClick={() => setActiveTab(col.id)}
            >
              <span>{t(col.labelKey)}</span>
              <span>{count}</span>
            </button>
          );
        })}
      </div>

      <div className="command-board-mobile-cards">
        {tabItems.length > 0 ? tabItems.map((item) => {
          const comm = commodoreMap.get(item.commodoreId);
          if (!comm) return null;
          return (
            <CommandBoardCard
              key={item.id}
              item={item}
              commodore={comm}
              tone={toneOf(commodoreAvatarKey(comm.id))}
              language={language}
              selected={selectedCardId === item.id}
              dragging={false}
              movePending={dispatchingIds.has(item.id)}
              pendingDispatch={dispatchingIds.has(item.id) ? createPendingDispatch(item, comm, null) : null}
              hideCommodore={selectedCommodore !== null}
              draggable={false}
              onSelect={() => setSelectedCardId(item.id)}
            />
          );
        }) : <div className="command-board-col-empty">{t("commandBoard.col.empty")}</div>}
      </div>

      {activeCard && activeCardCommodore ? (
        <div
          ref={mobileInspectorRef}
          className="command-board-scrim"
          role="dialog"
          aria-modal="true"
          aria-label={activeCard.title}
          onClick={(event) => { if (event.target === event.currentTarget) setSelectedCardId(null); }}
        >
          <div className="command-board-inspector-modal">
            <CommandBoardInspector
              key={activeCard.id}
              item={activeCard}
              commodore={activeCardCommodore}
              tone={toneOf(commodoreAvatarKey(activeCardCommodore.id))}
              language={language}
              onClose={() => setSelectedCardId(null)}
              onOpenObjective={onOpenObjective ? () => { setSelectedCardId(null); onOpenObjective(activeCard); } : undefined}
              onDispatch={async (text) => {
                setDispatchingIds((prev) => new Set([...prev, activeCard.id]));
                try {
                  await dispatchObjectivePrompt(activeCard.commodoreId, activeCard.id, text);
                  setSelectedCardId(null);
                  setToast(t("commandBoard.toast.sent", { name: activeCardCommodore.name, title: activeCard.title }));
                  setTimeout(() => setToast(null), 4_000);
                } finally {
                  setDispatchingIds((prev) => {
                    const next = new Set(prev);
                    next.delete(activeCard.id);
                    return next;
                  });
                }
              }}
            />
          </div>
        </div>
      ) : null}

      {toast ? <div className="command-board-toast" role="status">{toast}</div> : null}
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
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const options = useMemo(() => availableCommandBoardMoves(from), [from]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) {
        onOpenChange(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [onOpenChange, open]);

  usePopupDismiss({
    open,
    surfaceRef: anchorRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      onOpenChange(false);
      if (reason === "escape") returnFocusTo?.()?.focus();
    },
  });

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]");
      first?.focus();
    });
  }, [open]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = menuRef.current ? [...menuRef.current.querySelectorAll<HTMLButtonElement>("[role=menuitem]")] : [];
    if (items.length === 0) return;
    event.preventDefault();
    const cur = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown"
      ? (cur + 1 + items.length) % items.length
      : (cur - 1 + items.length) % items.length;
    items[next]?.focus();
  };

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
      {open ? (
        <div
          ref={menuRef}
          className={`command-board-menu-popover command-board-move-menu${variant === "inspector" ? " is-left" : ""}`}
          role="menu"
          aria-label={t("commandBoard.move.menuLabel")}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={handleMenuKeyDown}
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
      ) : null}
    </div>
  );
}

/** 제목 우선 트렐로 스타일 목표 카드 — 휴지 시 0개 아이콘, hover/focus 시 퀵 글리프 노출, 키보드 포커스 지원. */
function CommandBoardCard({
  item,
  commodore,
  tone,
  language,
  selected,
  dragging,
  movePending,
  pendingDispatch,
  hideCommodore,
  draggable,
  onSelect,
  onMoveTo,
  onDragStart,
  onDragEnd,
}: {
  readonly item: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
  readonly tone: string;
  readonly language: "en" | "ko";
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly movePending: boolean;
  readonly pendingDispatch: CommandBoardPendingDispatch | null;
  readonly hideCommodore: boolean;
  readonly draggable: boolean;
  readonly onSelect: (trigger: HTMLElement | null) => void;
  readonly onMoveTo?: (to: CommandBoardColumnId) => void;
  readonly onDragStart?: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd?: () => void;
}) {
  const t = useT();
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const openButtonRef = useRef<HTMLButtonElement | null>(null);
  const dispatching = pendingDispatch !== null;
  const pendingTargetCol = pendingDispatch?.targetColumn
    ? COMMAND_BOARD_COLUMNS.find((c) => c.id === pendingDispatch.targetColumn) ?? null
    : null;
  const pct = item.progress && item.progress.total > 0 ? Math.round((item.progress.done / item.progress.total) * 100) : 0;
  const toneStyle = {
    "--cb-tone-ink": `var(--id-${tone})`,
    "--cb-tone-body": `var(--mongle-${tone})`,
  } as CSSProperties;

  const hasLiveTag = item.column === "active" && (item.mongleState === "running" || item.mongleState === "awaiting");
  const showOwnerName = !hideCommodore && !(hasLiveTag && item.due !== null);
  const allMissionsDone = item.progress !== null && item.progress.done === item.progress.total;

  return (
    <article
      className={[
        "command-board-card",
        selected ? "is-selected" : "",
        dragging ? "is-dragging" : "",
        movePending ? "is-move-pending" : "",
        moveMenuOpen ? "is-menu-open" : "",
        item.column === "done" ? "is-done" : "",
      ].filter(Boolean).join(" ")}
      style={toneStyle}
      data-command-board-card={item.id}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={(event) => {
        if ((event.target as Element).closest("button, [data-stop-card]")) return;
        onSelect(openButtonRef.current ?? event.currentTarget);
      }}
    >
      {/* Row 1: 목표 제목을 최상단 히어로 버튼으로 (중첩 버튼 없는 접근성 구조 + 키보드 이동 단축키 유지) */}
      <button
        ref={openButtonRef}
        type="button"
        aria-pressed={selected}
        className="command-board-card-title"
        onClick={(event) => {
          event.stopPropagation();
          onSelect(event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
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
        {item.title}
      </button>

      {/* 검토 대기 항목만 시그널 배지로 사유 노출 */}
      {item.column === "review" && item.reviewNote ? (
        <div className="command-board-review-pill">
          <span className="command-board-review-dot" aria-hidden="true" />
          <span className="command-board-review-text">{item.reviewNote}</span>
        </div>
      ) : null}

      {dispatching ? (
        <div className="command-board-dispatch-bar" role="status">
          <span className="command-board-live-dot" aria-hidden="true" />
          <span>
            {pendingTargetCol
              ? t("commandBoard.move.pendingStatus", { col: t(pendingTargetCol.labelKey) })
              : t("commandBoard.card.dispatching", { name: commodore.name })}
          </span>
        </div>
      ) : (
        /* Row 2: 1줄 정돈 메타 + 우측 하단 단일 사령관 아바타 (호버·포커스 시 빠른 실행으로 교체) */
        <div className="command-board-card-meta">
          <div className="command-board-card-meta-left">
            {item.due ? (
              <span className={`command-board-due${item.due.overdue ? " is-overdue" : ""}`}>
                <ClockGlyph />
                <span>{formatShortDueDate(item.due.date)}</span>
              </span>
            ) : null}

            {item.column === "active" && item.mongleState === "running" ? (
              <span className="command-board-live-tag">
                <span className="command-board-live-dot" aria-hidden="true" />
                <span>{t("commandBoard.inspector.statusRunning")}</span>
              </span>
            ) : null}

            {item.column === "active" && item.mongleState === "awaiting" ? (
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
                <CheckBoxGlyph />
                <span>{item.progress.done}/{item.progress.total}</span>
              </span>
            ) : null}

            {item.note && item.column !== "done" ? (
              <span className="command-board-meta-item" title={item.note}>
                <NoteGlyph />
              </span>
            ) : null}

            {item.column === "done" ? (
              <span className="command-board-done-stamp">
                ✓ {item.doneAt ? formatDoneStamp(item.doneAt, language) : t("commandBoard.col.done")}
              </span>
            ) : null}

            {!item.due && !item.progress && !item.note && item.column === "fresh" ? (
              <span className="command-board-card-updated">{formatRelativeTime(item.updatedAt, language)}</span>
            ) : null}
          </div>

          {!hideCommodore ? (
            <span className="command-board-card-owner">
              {showOwnerName ? <span className="command-board-card-owner-name" aria-hidden="true">{commodore.name}</span> : null}
              <span className="command-board-card-avatar" title={commodore.name} data-tooltip={commodore.name}>
                <CommodoreAvatar commodoreId={commodore.id} state={commodore.running ? "running" : "idle"} size={18} label={commodore.name} />
              </span>
            </span>
          ) : null}

          {/* 호버 · 키보드 포커스 시 제목을 가리지 않고 메타 우측에 드러나는 퀵 액션 */}
          <div className="command-board-card-actions" data-stop-card="1">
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
            <CommanderRowGlyphs
              commodoreId={item.commodoreId}
              objectiveId={item.id}
              title={item.title}
              onGlyphTab={(objectiveId, tab, opener) => openCommanderRowGlyphTab(objectiveId, tab, opener)}
            />
          </div>
        </div>
      )}

      {/* 진행 중 카드의 임무 진행률: 하단 3px 슬림 트랙 */}
      {!dispatching && item.column === "active" && item.progress ? (
        <div className="command-board-progress">
          <span className={`command-board-progress-fill${allMissionsDone ? " is-done" : ""}`} style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </article>
  );
}

/** 시작 전 열 하단 인라인 '+ 목표 추가' 입력기 (커스텀 사령관 팝오버 선택 — raw <select> 미사용). */
function InlineQuickAddComposer({
  commodores,
  initialCommodoreId,
  onCancel,
  onSubmit,
}: {
  readonly commodores: readonly CommandBoardCommodore[];
  readonly initialCommodoreId: string;
  readonly onCancel: () => void;
  readonly onSubmit: (commodoreId: string, text: string) => Promise<void>;
}) {
  const t = useT();
  const [commodoreId, setCommodoreId] = useState(initialCommodoreId || commodores[0]?.id || "");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setPickerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [pickerOpen]);

  usePopupDismiss({
    open: pickerOpen,
    surfaceRef: pickerRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => setPickerOpen(false),
  });

  const selected = commodores.find((c) => c.id === commodoreId) ?? commodores[0];

  const submit = async () => {
    const clean = text.trim();
    if (!selected || !clean) {
      setError(t("commandBoard.error.emptyPrompt"));
      inputRef.current?.focus();
      return;
    }
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      await onSubmit(selected.id, clean);
    } catch (caught) {
      const code = caught instanceof Error && caught.message ? caught.message : "failed";
      setError(t("commandBoard.error.sendFailed", { code }));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="command-board-quick-add-box">
      <textarea
        ref={inputRef}
        rows={2}
        className="command-board-textarea"
        value={text}
        disabled={sending}
        placeholder={t("commandBoard.quickAdd.placeholder")}
        aria-label={t("commandBoard.quickAdd.placeholder")}
        onChange={(event) => {
          setText(event.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          } else if (event.key === "Escape") {
            event.stopPropagation();
            if (pickerOpen) setPickerOpen(false);
            else onCancel();
          }
        }}
      />
      {error ? <p className="command-board-error" role="alert">{error}</p> : null}
      <div className="command-board-quick-add-foot">
        <div className="command-board-popover-anchor" ref={pickerRef}>
          <button
            type="button"
            className="command-board-quick-add-comm"
            aria-label={t("commandBoard.quickAdd.pickCommodoreAria")}
            aria-expanded={pickerOpen}
            aria-haspopup="menu"
            onClick={() => setPickerOpen((v) => !v)}
          >
            {selected ? (
              <>
                <CommodoreAvatar commodoreId={selected.id} state={selected.running ? "running" : "idle"} size={16} label="" decorative />
                <span className="command-board-quick-add-comm-name">{selected.name}</span>
              </>
            ) : null}
            <ChevronGlyph direction="down" />
          </button>
          {pickerOpen ? (
            <div className="command-board-menu-popover is-up" role="menu">
              {commodores.map((comm) => (
                <button
                  key={comm.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={comm.id === selected?.id}
                  className={`command-board-menu-item${comm.id === selected?.id ? " is-active" : ""}`}
                  onClick={() => {
                    setCommodoreId(comm.id);
                    setPickerOpen(false);
                    inputRef.current?.focus();
                  }}
                >
                  <CommodoreAvatar commodoreId={comm.id} state={comm.running ? "running" : "idle"} size={16} label="" decorative />
                  <span className="command-board-popover-item-name">{comm.name}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="command-board-quick-add-actions">
          <button type="button" className="command-board-link-btn" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="command-board-quick-add-submit"
            disabled={sending || !text.trim()}
            onClick={() => { void submit(); }}
          >
            {t("commandBoard.quickAdd.submit")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 카드 상세 & 사령관 지시 팝업 본문(데스크톱·모바일 모달 공용). */
function CommandBoardInspector({
  item,
  commodore,
  tone,
  language,
  autoFocusClose = false,
  onClose,
  onOpenObjective,
  onDispatch,
  onMoveTo,
}: {
  readonly item: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
  readonly tone: string;
  readonly language: "en" | "ko";
  readonly autoFocusClose?: boolean;
  readonly onClose: () => void;
  readonly onOpenObjective?: () => void;
  readonly onDispatch: (text: string) => Promise<void>;
  readonly onMoveTo?: (to: CommandBoardColumnId) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState("");
  const [pickedPresetId, setPickedPresetId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (autoFocusClose) requestAnimationFrame(() => closeRef.current?.focus());
  }, [autoFocusClose]);

  const toneStyle = {
    "--cb-tone-ink": `var(--id-${tone})`,
    "--cb-tone-body": `var(--mongle-${tone})`,
  } as CSSProperties;

  const colMeta = COMMAND_BOARD_COLUMNS.find((c) => c.id === item.column);
  const presets = COMMAND_BOARD_PRESETS[item.column];
  const missions = item.objective.missions;
  const doneCount = missions.filter((m) => m.done).length;

  const submit = async () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setError(t("commandBoard.error.emptyPrompt"));
      inputRef.current?.focus();
      return;
    }
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      await onDispatch(trimmed);
      setDraft("");
      setPickedPresetId(null);
    } catch (caught) {
      const code = caught instanceof Error && caught.message ? caught.message : "failed";
      setError(t("commandBoard.error.sendFailed", { code }));
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <div className="command-board-inspector" style={toneStyle}>
      <div className="command-board-inspector-head">
        <div className="command-board-inspector-head-main">
          <div className="command-board-inspector-badges">
            {colMeta ? (
              <span className="command-board-inspector-col-badge">
                <span className={`command-board-col-dot is-${colMeta.id}`} aria-hidden="true" />
                <span>{t(colMeta.labelKey)}</span>
              </span>
            ) : null}
            <span className="command-board-inspector-comm">
              <CommodoreAvatar commodoreId={commodore.id} state={commodore.running ? "running" : "idle"} size={16} label="" decorative />
              <span>{commodore.name}</span>
            </span>
            {item.due ? (
              <span className={`command-board-due${item.due.overdue ? " is-overdue" : ""}`}>
                {item.due.overdue
                  ? t("commandBoard.card.overdue", { date: formatShortDueDate(item.due.date) })
                  : formatShortDueDate(item.due.date)}
              </span>
            ) : null}
          </div>
          <h3 className="command-board-inspector-title">{item.title}</h3>
        </div>
        <button
          ref={closeRef}
          type="button"
          className="command-board-icon-btn is-compact"
          aria-label={t("commandBoard.inspector.closeAria")}
          onClick={onClose}
        >
          <CloseGlyph />
        </button>
      </div>

      <div className="command-board-inspector-scroll">
        {/* 퀵 점프: 목표·구성원·증거 + 상태 이동 + 지휘관 대화 */}
        <div className="command-board-inspector-jumps">
          <div className="command-board-inspector-jumps-left">
            <CommanderRowGlyphs
              commodoreId={item.commodoreId}
              objectiveId={item.id}
              title={item.title}
              onGlyphTab={(objectiveId, tab, opener) => openCommanderRowGlyphTab(objectiveId, tab, opener)}
            />
            {onMoveTo ? (
              <MoveStatusMenu
                from={item.column}
                open={moveMenuOpen}
                onOpenChange={setMoveMenuOpen}
                onSelect={onMoveTo}
                variant="inspector"
              />
            ) : null}
          </div>
          <button
            type="button"
            className="command-board-link-btn"
            onClick={() => {
              if (onOpenObjective) onOpenObjective();
              else openCommanderConversation(item.commodoreId, item.id);
            }}
          >
            <span>{item.column === "fresh" ? t("commandBoard.card.openStart") : t("commandBoard.card.openChat")}</span>
            <ExternalGlyph />
          </button>
        </div>

        {item.column === "review" && item.reviewNote ? (
          <div className="command-board-review-pill">
            <span className="command-board-review-dot" aria-hidden="true" />
            <span className="command-board-review-text">{item.reviewNote}</span>
          </div>
        ) : null}

        {/* 브리핑 */}
        <div className="command-board-inspector-sec">
          <div className="command-board-inspector-sec-title">{t("commandBoard.inspector.brief")}</div>
          {item.note ? (
            <BriefMarkdown text={item.note} className="command-board-inspector-brief" />
          ) : (
            <p className="command-board-inspector-brief is-empty">
              {t("commandBoard.inspector.noBrief")}
            </p>
          )}
        </div>

        {/* 임무 체크리스트 */}
        {missions.length > 0 ? (
          <div className="command-board-inspector-sec">
            <div className="command-board-inspector-sec-title">
              {t("commandBoard.inspector.missions", { done: doneCount, total: missions.length })}
            </div>
            <ul className="command-board-inspector-missions">
              {missions.map((mission) => (
                <li key={mission.id} className={`command-board-inspector-mission${mission.done ? " is-done" : ""}`}>
                  <span className="command-board-inspector-mission-dot" aria-hidden="true">
                    {mission.done ? <CheckMarkGlyph /> : null}
                  </span>
                  <span>{mission.text}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* 사령관 지시 컴포저 */}
        <div className="command-board-inspector-composer-sec">
          <div className="command-board-tray-who">
            <CommodoreAvatar commodoreId={commodore.id} state={commodore.running ? "running" : "idle"} size={16} label="" decorative />
            <span>{t("commandBoard.card.instructHeading", { name: commodore.name })}</span>
            <span className="command-board-card-updated">{formatRelativeTime(item.updatedAt, language)}</span>
          </div>

          <div className="command-board-presets" role="group" aria-label={t("commandBoard.card.presetsAria")}>
            {presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`command-board-preset-chip${pickedPresetId === preset.id ? " is-picked" : ""}`}
                onClick={() => {
                  const text = t(preset.promptKey);
                  setPickedPresetId(preset.id);
                  setDraft(text);
                  setError(null);
                  requestAnimationFrame(() => {
                    const el = inputRef.current;
                    if (!el) return;
                    el.focus();
                    el.setSelectionRange(text.length, text.length);
                  });
                }}
              >
                {t(preset.labelKey)}
              </button>
            ))}
          </div>

          <div className="command-board-composer">
            <span className="command-board-ref-chip">@{item.title}</span>
            <div className="command-board-composer-row">
              <textarea
                ref={inputRef}
                rows={3}
                className="command-board-textarea"
                value={draft}
                disabled={sending}
                placeholder={t("commandBoard.card.promptPlaceholder")}
                aria-label={t("commandBoard.card.promptAria", { name: commodore.name })}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={handleKeyDown}
              />
              <button
                type="button"
                className="command-board-send-btn"
                disabled={sending || !draft.trim()}
                aria-label={t("commandBoard.card.sendAria", { name: commodore.name })}
                title={t("commandBoard.card.sendAria", { name: commodore.name })}
                onClick={() => { void submit(); }}
              >
                <SendGlyph />
              </button>
            </div>
          </div>

          {error ? <p className="command-board-error" role="alert">{error}</p> : null}
        </div>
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
  onClose,
}: {
  readonly item: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
  readonly tone: string;
  readonly from: CommandBoardColumnId;
  readonly to: CommandBoardColumnId;
  readonly language: "en" | "ko";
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
            <CommodoreAvatar
              commodoreId={commodore.id}
              state={commodore.running ? "running" : "idle"}
              size={18}
              label=""
              decorative
            />
            <span className="command-board-move-bar-title">{t("commandBoard.move.personHoldTitle")}</span>
            {fromCol && toCol ? (
              <span className="command-board-move-bar-route">
                {t(fromCol.labelKey)} → {t(toCol.labelKey)}
              </span>
            ) : null}
          </div>
          <div className="command-board-hold-target-row">
            <span className="command-board-ref-chip" title={item.title}>@{item.title}</span>
            <button
              type="button"
              className="command-board-link-btn"
              onClick={() => {
                onClose();
                openCommanderConversation(item.commodoreId, item.id);
              }}
            >
              <span>{t("commandBoard.move.personHoldOpenDetail")}</span>
              <ExternalGlyph />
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
                phone={false}
                open={() => {
                  onClose();
                  openCommanderConversation(item.commodoreId, item.id);
                }}
              />
            ) : (
              <HandedInboxDetail
                objectiveId={item.id}
                kind={hold.target}
                language={language}
                phone={false}
              />
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function CreateObjectivePromptModal({
  layerRef,
  commodores,
  initialCommodoreId,
  onClose,
  onSent,
}: {
  readonly layerRef?: RefObject<HTMLDivElement | null>;
  readonly commodores: readonly CommandBoardCommodore[];
  readonly initialCommodoreId: string;
  readonly onClose: () => void;
  readonly onSent: (commodoreId: string) => void;
}) {
  const t = useT();
  const toneOf = useAvatarToneOf();
  const [commodoreId, setCommodoreId] = useState(initialCommodoreId || commodores[0]?.id || "");
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, []);

  const submit = async () => {
    const clean = prompt.trim();
    if (!commodoreId || !clean) {
      setError(t("commandBoard.error.emptyPrompt"));
      return;
    }
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      await messageCommodore(commodoreId, clean);
      onSent(commodoreId);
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
      className="command-board-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={t("commandBoard.create.title")}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="command-board-modal">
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
                  aria-pressed={commodoreId === comm.id}
                  style={{ "--cb-tone-ink": `var(--id-${tone})` } as CSSProperties}
                  onClick={() => setCommodoreId(comm.id)}
                >
                  <CommodoreAvatar commodoreId={comm.id} state={comm.running ? "running" : "idle"} size={16} label="" decorative />
                  <span>{comm.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="command-board-presets">
          <button
            type="button"
            className="command-board-preset-chip"
            onClick={() => {
              const text = t("commandBoard.create.presetRegisterPrompt");
              setPrompt(text);
              requestAnimationFrame(() => {
                textareaRef.current?.focus();
                textareaRef.current?.setSelectionRange(text.length, text.length);
              });
            }}
          >
            {t("commandBoard.create.presetRegister")}
          </button>
          <button
            type="button"
            className="command-board-preset-chip"
            onClick={() => {
              const text = t("commandBoard.create.presetRunPrompt");
              setPrompt(text);
              requestAnimationFrame(() => {
                textareaRef.current?.focus();
                textareaRef.current?.setSelectionRange(text.length, text.length);
              });
            }}
          >
            {t("commandBoard.create.presetRun")}
          </button>
        </div>

        <label className="command-board-modal-field">
          <span>{t("commandBoard.create.promptLabel")}</span>
          <textarea
            ref={textareaRef}
            rows={3}
            className="command-board-modal-textarea"
            value={prompt}
            disabled={sending}
            placeholder={t("commandBoard.create.promptPlaceholder")}
            onChange={(event) => {
              setPrompt(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
          />
        </label>

        {error ? <p className="command-board-error" role="alert">{error}</p> : null}

        <div className="command-board-modal-foot">
          <button type="button" className="command-board-modal-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" className="command-board-modal-btn is-primary" disabled={sending || !prompt.trim()} onClick={() => { void submit(); }}>
            {t("commandBoard.create.submit")}
          </button>
        </div>
      </div>
    </div>
  );
}

function BatchDonePromptModal({
  layerRef,
  items,
  commodoreMap,
  onClose,
  onSent,
}: {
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

  const names = useMemo(() => {
    const unique = [...new Set(items.map((item) => commodoreMap.get(item.commodoreId)?.name).filter((name): name is string => Boolean(name)))];
    return unique.join(", ");
  }, [commodoreMap, items]);

  const submit = async () => {
    if (sending || items.length === 0) return;
    setSending(true);
    setError(null);
    try {
      const count = await dispatchBatchDonePrompt(items, prompt);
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
      className="command-board-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={t("commandBoard.batch.title", { n: items.length })}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="command-board-modal">
        <div>
          <div className="command-board-modal-eyebrow">{t("commandBoard.batch.eyebrow")}</div>
          <h3 className="command-board-modal-title">{t("commandBoard.batch.title", { n: items.length })}</h3>
        </div>
        <p className="command-board-modal-desc">{t("commandBoard.batch.body", { names })}</p>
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
