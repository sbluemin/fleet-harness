import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveEffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type { WorldQuestApprovalSummary } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import {
  formatWorldItemsCount,
  formatWorldPeopleCount,
  getWorldT,
} from "../i18n/index.js";
import type { MusterNoteFrozenBatch } from "../standup/muster-note-delivery.js";
import type { StandupCommodoreEntry, StandupFilterMode } from "../standup/standup-status-adapter.js";
import { useStandupSession } from "../standup/use-standup-session.js";
import { useWorldWeatherMode } from "../world-store.js";
import { useApprovalClock, WorldApprovalItem } from "./world-approval-card.js";
import { WorldIcon } from "./world-icons.js";
import { getMusterNoteT } from "./world-muster-note-i18n.js";
import { WorldMusterNote } from "./world-muster-note.js";

export interface WorldStandupOverlayProps {
  readonly open: boolean;
  readonly sessionOpen: boolean;
  readonly entries: readonly StandupCommodoreEntry[];
  readonly allEntries: readonly StandupCommodoreEntry[];
  readonly filterMode: StandupFilterMode;
  readonly agendaCount: number;
  readonly agendaApprovalsCount?: number | undefined;
  readonly agendaAttentionItemsCount?: number | undefined;
  readonly unassignedApprovals?: readonly WorldQuestApprovalSummary[] | undefined;
  readonly totalCommodoreCount: number;
  readonly focusedCommodoreId: string | null;
  readonly clearedIds: ReadonlySet<string>;
  readonly celebratedCommodoreId: string | null;
  readonly deps: Pick<
    TheWorldClientDeps,
    | "commodore"
    | "renderCommodoreAsks"
    | "openCreateCommodore"
    | "answerApproval"
    | "renderApprovalDiff"
    | "renderApprovalLifeRing"
  > &
    Partial<
      Pick<
        TheWorldClientDeps,
        "readCommodores" | "subscribeCommodores" | "sendMessageToCommodore" | "renderApprovalCard"
      >
    >;
  readonly locale: ConsoleLocale | undefined;
  readonly onChangeFilter: (mode: StandupFilterMode) => void;
  readonly onSelectCommodore: (commodoreId: string) => void;
  readonly onStepCommodore: (delta: -1 | 1) => void;
  readonly onCheckOffCommodore: (commodoreId: string) => void;
  readonly onOpenChat: (actorId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onResetCleared: () => void;
  readonly onClose: () => void;
}

/**
 * P2-1 광장 아침 점호(Morning Standup) 하단 순차 결재·브리핑 도크.
 *
 * - 광장에 모인 사령관들의 머리 위 요약 카드(`WorldLabelsOverlay`)와 쌍을 이루어
 *   열린 질문(`renderCommodoreAsks`)·검토 목표·브리핑을 사령관별로 순차 처리한다.
 * - 안건 있음(질문·검토·오류 등 확인 필요 사령관) 우선 필터와 전체 사령관 토글, 로스터 자동 스크롤 및
 *   좌우 스크롤 힌트로 소규모(3명)부터 대규모(18명+)까지 빠르게 순차 확인한다.
 * - 기존 개별 드로어·채팅 흐름은 `대화창 열기`로 그대로 유지하며, `Esc` 또는 닫기 버튼으로 언제든 종료할 수 있다.
 */
export const WorldStandupOverlay = memo(function WorldStandupOverlay({
  open,
  sessionOpen,
  entries,
  allEntries,
  filterMode,
  agendaCount,
  agendaApprovalsCount,
  agendaAttentionItemsCount,
  unassignedApprovals,
  totalCommodoreCount,
  focusedCommodoreId,
  clearedIds,
  celebratedCommodoreId,
  deps,
  locale,
  onChangeFilter,
  onSelectCommodore,
  onStepCommodore,
  onCheckOffCommodore,
  onOpenChat,
  onOpenObjective,
  onResetCleared,
  onClose,
}: WorldStandupOverlayProps) {
  const t = getWorldT(locale);
  const tNote = getMusterNoteT(locale);
  const weatherMode = useWorldWeatherMode();
  const effectiveUnassignedApprovals = unassignedApprovals ?? [];
  const session = useStandupSession(
    sessionOpen,
    allEntries,
    focusedCommodoreId,
    effectiveUnassignedApprovals,
  );
  const [musterNoteOpen, setMusterNoteOpen] = useState(false);
  const [musterNoteSending, setMusterNoteSending] = useState(false);
  const [savedMusterBatch, setSavedMusterBatch] = useState<MusterNoteFrozenBatch | null>(null);
  const restoreMusterOnOpenRef = useRef(false);
  const rosterRef = useRef<HTMLDivElement | null>(null);
  const pillRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activityPanelRef = useRef<HTMLDivElement | null>(null);
  const approvalsSlotRef = useRef<HTMLDivElement | null>(null);
  const asksSlotRef = useRef<HTMLDivElement | null>(null);
  const reviewsSlotRef = useRef<HTMLUListElement | null>(null);
  const prevAllClearedRef = useRef(false);
  const [activityExpanded, setActivityExpanded] = useState(false);
  const [showingSummary, setShowingSummary] = useState(false);
  const [reopenedKeys, setReopenedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [scrollHints, setScrollHints] = useState<{ readonly left: boolean; readonly right: boolean }>({
    left: false,
    right: false,
  });
  const [stageOverflow, setStageOverflow] = useState<{
    readonly hasMoreBelow: boolean;
    readonly asksBelowFold: boolean;
    readonly reviewsBelowFold: boolean;
  }>({
    hasMoreBelow: false,
    asksBelowFold: false,
    reviewsBelowFold: false,
  });

  const syncScrollHints = useCallback(() => {
    const el = rosterRef.current;
    if (!el) {
      setScrollHints((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const nextLeft = el.scrollLeft > 4;
    const nextRight = maxScroll > 4 && el.scrollLeft < maxScroll - 4;
    setScrollHints((prev) =>
      prev.left === nextLeft && prev.right === nextRight ? prev : { left: nextLeft, right: nextRight },
    );
  }, []);

  const handleNudgeRoster = useCallback((direction: -1 | 1) => {
    const el = rosterRef.current;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.52));
    const prefersReduced =
      typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({
      left: direction * step,
      behavior: prefersReduced ? "auto" : "smooth",
    });
  }, []);

  const clearSavedMusterResult = useCallback(() => {
    restoreMusterOnOpenRef.current = false;
    setSavedMusterBatch(null);
  }, []);

  const handleOpenMusterNoteChat = useCallback(
    (actorId: string, activeBatch: MusterNoteFrozenBatch | null) => {
      if (activeBatch) {
        setSavedMusterBatch(activeBatch);
        restoreMusterOnOpenRef.current = true;
      }
      onOpenChat(actorId);
    },
    [onOpenChat],
  );

  useEffect(() => {
    if (!open) {
      setMusterNoteOpen(false);
      setMusterNoteSending(false);
      if (!restoreMusterOnOpenRef.current) {
        setSavedMusterBatch(null);
      }
      return;
    }
    if (restoreMusterOnOpenRef.current) {
      restoreMusterOnOpenRef.current = false;
      setMusterNoteOpen(true);
    }
  }, [open]);

  useEffect(() => {
    if (!open || musterNoteOpen || entries.length <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement
        && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onStepCommodore(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onStepCommodore(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [entries.length, musterNoteOpen, onStepCommodore, open]);

  useEffect(() => {
    if (!open) return;
    const el = rosterRef.current;
    if (!el) return;
    syncScrollHints();
    const rafId = window.requestAnimationFrame(syncScrollHints);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncScrollHints);
      ro.observe(el);
    }
    el.addEventListener("scroll", syncScrollHints, { passive: true });
    window.addEventListener("resize", syncScrollHints);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      el.removeEventListener("scroll", syncScrollHints);
      window.removeEventListener("resize", syncScrollHints);
    };
  }, [entries.length, filterMode, open, syncScrollHints]);

  const focusedIndexForEffect = Math.max(
    0,
    entries.findIndex((e) => e.commodoreId === focusedCommodoreId),
  );
  const activeCommodoreEntry = entries[focusedIndexForEffect] ?? entries[0] ?? null;
  const activeCommodoreId = activeCommodoreEntry?.commodoreId ?? null;
  const activeApprovals = activeCommodoreEntry?.pendingApprovals ?? [];
  const activeApprovalsCount = activeApprovals.length;
  const activeAsksCount = activeCommodoreEntry?.openAsksCount ?? 0;
  const activeReviewCount = activeCommodoreEntry?.reviewObjectives.length ?? 0;
  const hasExpiringApproval =
    open
    && (
      activeApprovals.some((item) => item.expiresAt !== undefined)
      || effectiveUnassignedApprovals.some((item) => item.expiresAt !== undefined)
    );
  const approvalNow = useApprovalClock(hasExpiringApproval);

  const syncStageOverflow = useCallback(() => {
    const stageEl = stageRef.current;
    if (!stageEl) {
      setStageOverflow((prev) =>
        prev.hasMoreBelow || prev.asksBelowFold || prev.reviewsBelowFold
          ? { hasMoreBelow: false, asksBelowFold: false, reviewsBelowFold: false }
          : prev,
      );
      return;
    }
    const remainingBelow = stageEl.scrollHeight - stageEl.clientHeight - stageEl.scrollTop;
    const nextHasMoreBelow = remainingBelow > 8;
    let nextAsksBelowFold = false;
    let nextReviewsBelowFold = false;
    if (nextHasMoreBelow) {
      const stageRect = stageEl.getBoundingClientRect();
      const asksEl = asksSlotRef.current;
      if (asksEl) {
        const asksRect = asksEl.getBoundingClientRect();
        nextAsksBelowFold = asksRect.top >= stageRect.bottom - 14;
      }
      const reviewsEl = reviewsSlotRef.current;
      if (reviewsEl) {
        const reviewsRect = reviewsEl.getBoundingClientRect();
        nextReviewsBelowFold = reviewsRect.top >= stageRect.bottom - 14;
      }
    }
    setStageOverflow((prev) =>
      prev.hasMoreBelow === nextHasMoreBelow
      && prev.asksBelowFold === nextAsksBelowFold
      && prev.reviewsBelowFold === nextReviewsBelowFold
        ? prev
        : {
          hasMoreBelow: nextHasMoreBelow,
          asksBelowFold: nextAsksBelowFold,
          reviewsBelowFold: nextReviewsBelowFold,
        },
    );
  }, []);

  const scrollToStageTarget = useCallback((target: "approvals" | "asks" | "reviews" | "more") => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const prefersReduced =
      typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = prefersReduced ? "auto" : "smooth";

    if (target === "more") {
      const remainingBelow = stageEl.scrollHeight - stageEl.clientHeight - stageEl.scrollTop;
      if (remainingBelow <= stageEl.clientHeight) {
        if (typeof stageEl.scrollTo === "function") {
          stageEl.scrollTo({ top: stageEl.scrollHeight, behavior });
        } else {
          stageEl.scrollTop = stageEl.scrollHeight;
        }
      } else {
        stageEl.scrollBy({
          top: Math.max(120, Math.round(stageEl.clientHeight * 0.72)),
          behavior,
        });
      }
      return;
    }

    const node = target === "approvals"
      ? approvalsSlotRef.current
      : target === "asks"
        ? asksSlotRef.current
        : reviewsSlotRef.current;
    if (!node) return;
    const stageRect = stageEl.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const nextTop = Math.max(0, stageEl.scrollTop + (nodeRect.top - stageRect.top) - 6);
    if (typeof stageEl.scrollTo === "function") {
      stageEl.scrollTo({ top: nextTop, behavior });
    } else {
      stageEl.scrollTop = nextTop;
    }
  }, []);

  useEffect(() => {
    if (!open || showingSummary || !activeCommodoreId) return;
    const stageEl = stageRef.current;
    if (stageEl) {
      stageEl.scrollTop = 0;
    }
    syncStageOverflow();
    const rafId = window.requestAnimationFrame(syncStageOverflow);
    const timerId = window.setTimeout(syncStageOverflow, 180);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [
    activeApprovalsCount,
    activeAsksCount,
    activeCommodoreId,
    activeReviewCount,
    open,
    showingSummary,
    syncStageOverflow,
  ]);

  useEffect(() => {
    if (!open || showingSummary) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;
    syncStageOverflow();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncStageOverflow);
      ro.observe(stageEl);
    }
    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mo = new MutationObserver(syncStageOverflow);
      mo.observe(stageEl, { childList: true, subtree: true });
    }
    stageEl.addEventListener("scroll", syncStageOverflow, { passive: true });
    window.addEventListener("resize", syncStageOverflow);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      stageEl.removeEventListener("scroll", syncStageOverflow);
      window.removeEventListener("resize", syncStageOverflow);
    };
  }, [activeCommodoreId, open, showingSummary, syncStageOverflow]);

  const scrollFocusedTabIntoView = useCallback(
    (instant = false) => {
      if (!open || !activeCommodoreId) return;
      const rosterEl = rosterRef.current;
      const btn = pillRefs.current.get(activeCommodoreId);
      if (!btn) return;
      const prefersReduced =
        instant
        || (typeof window !== "undefined"
          && typeof window.matchMedia === "function"
          && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      const behavior: ScrollBehavior = prefersReduced ? "auto" : "smooth";
      if (rosterEl && focusedIndexForEffect === 0) {
        if (typeof rosterEl.scrollTo === "function") {
          rosterEl.scrollTo({ left: 0, behavior });
        } else {
          rosterEl.scrollLeft = 0;
        }
      } else if (rosterEl && focusedIndexForEffect === entries.length - 1) {
        if (typeof rosterEl.scrollTo === "function") {
          rosterEl.scrollTo({ left: rosterEl.scrollWidth, behavior });
        } else {
          rosterEl.scrollLeft = rosterEl.scrollWidth;
        }
      } else if (typeof btn.scrollIntoView === "function") {
        btn.scrollIntoView({
          behavior,
          inline: "nearest",
          block: "nearest",
        });
      }
    },
    [activeCommodoreId, entries.length, focusedIndexForEffect, open],
  );

  useEffect(() => {
    if (!open || !activeCommodoreId) return;
    scrollFocusedTabIntoView(false);
    const rafId = window.requestAnimationFrame(syncScrollHints);
    const timerId = window.setTimeout(syncScrollHints, 320);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [activeCommodoreId, entries.length, filterMode, open, scrollFocusedTabIntoView, syncScrollHints]);

  // 좌·우 스크롤 버튼(flex 형제) 마운트/언마운트로 로스터 가용 폭이 변했을 때 끝 탭이 페이드에 걸리지 않도록 즉시 재정렬한다.
  useEffect(() => {
    if (!open || !activeCommodoreId) return;
    const rosterEl = rosterRef.current;
    const btn = pillRefs.current.get(activeCommodoreId);
    if (!rosterEl || !btn) return;
    if (focusedIndexForEffect === entries.length - 1 && scrollHints.right) {
      rosterEl.scrollLeft = rosterEl.scrollWidth;
      syncScrollHints();
      return;
    }
    if (focusedIndexForEffect === 0 && scrollHints.left) {
      rosterEl.scrollLeft = 0;
      syncScrollHints();
      return;
    }
    const rosterRect = rosterEl.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    if (btnRect.left < rosterRect.left + 8 || btnRect.right > rosterRect.right - 8) {
      scrollFocusedTabIntoView(true);
      syncScrollHints();
    }
  }, [
    activeCommodoreId,
    entries.length,
    focusedIndexForEffect,
    open,
    scrollFocusedTabIntoView,
    scrollHints.left,
    scrollHints.right,
    syncScrollHints,
  ]);

  const allClearedForEffect =
    entries.length > 0 && entries.every((e) => clearedIds.has(e.commodoreId));

  useEffect(() => {
    if (!sessionOpen) {
      prevAllClearedRef.current = false;
      setShowingSummary(false);
      setActivityExpanded(false);
      setReopenedKeys((prev) => (prev.size === 0 ? prev : new Set()));
      return;
    }
    if (allClearedForEffect && !prevAllClearedRef.current) {
      setShowingSummary(true);
    }
    prevAllClearedRef.current = allClearedForEffect;
  }, [allClearedForEffect, sessionOpen]);

  useEffect(() => {
    setActivityExpanded(false);
  }, [activeCommodoreId]);

  useEffect(() => {
    if (!open || !activityExpanded) return;
    const stageEl = stageRef.current;
    const panelEl = activityPanelRef.current;
    if (stageEl) {
      if (typeof stageEl.scrollTo === "function") {
        stageEl.scrollTo({ top: 0, behavior: "auto" });
      } else {
        stageEl.scrollTop = 0;
      }
    }
    if (panelEl && typeof panelEl.scrollIntoView === "function") {
      panelEl.scrollIntoView({ block: "nearest", behavior: "auto" });
    }
    syncStageOverflow();
  }, [activityExpanded, open, syncStageOverflow]);

  useEffect(() => {
    if (!open || showingSummary) return;
    syncStageOverflow();
    const rafId = window.requestAnimationFrame(syncStageOverflow);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, reopenedKeys, showingSummary, syncStageOverflow]);

  const handleDeferItem = useCallback((key: string) => {
    session.defer(key);
    setReopenedKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, [session]);

  const handleReopenItem = useCallback((key: string) => {
    setReopenedKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const handleAskAnswered = useCallback((askId: string) => {
    session.handle(`ask:${askId}`);
    setReopenedKeys((prev) => {
      const key = `ask:${askId}`;
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, [session]);

  const approvalDeps = useMemo(() => {
    if (!deps.answerApproval) return deps;
    const originalAnswerApproval = deps.answerApproval;
    return {
      ...deps,
      answerApproval: async (
        id: string,
        decision: Parameters<typeof originalAnswerApproval>[1],
      ) => {
        await originalAnswerApproval(id, decision);
        session.handle(`approval:${id}`);
        setReopenedKeys((prev) => {
          const key = `approval:${id}`;
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      },
    };
  }, [deps, session]);

  if (!open) return null;

  const totalCount = entries.length;
  const clearedCount = entries.filter((e) => clearedIds.has(e.commodoreId)).length;
  const allCleared = totalCount > 0 && clearedCount >= totalCount;
  const inSummaryView = totalCount > 0 && showingSummary;
  const focusedIndex = focusedIndexForEffect;
  const focused = entries[focusedIndex] ?? entries[0] ?? null;
  const focusedCleared = focused ? clearedIds.has(focused.commodoreId) : false;
  const focusedCelebrated = focused !== null && focused.commodoreId === celebratedCommodoreId;
  const remainingAfterCurrent = entries.filter(
    (e) => e.commodoreId !== focused?.commodoreId && !clearedIds.has(e.commodoreId),
  ).length;
  const fallbackCountEntries = allEntries.length > 0 ? allEntries : entries;
  const resolvedApprovalsCount = agendaApprovalsCount !== undefined
    ? Math.max(0, agendaApprovalsCount)
    : fallbackCountEntries.reduce((sum, entry) => sum + entry.pendingApprovalsCount, 0) + effectiveUnassignedApprovals.length;
  const resolvedAttentionItemsCount = agendaAttentionItemsCount !== undefined
    ? Math.max(0, agendaAttentionItemsCount)
    : fallbackCountEntries.reduce((sum, entry) => sum + entry.openAsksCount + entry.reviewObjectives.length, 0);
  const resolvedAgendaItemsCount = resolvedApprovalsCount + resolvedAttentionItemsCount;
  const hasUnresolvedItems =
    session.summary.deferred > 0
    || resolvedApprovalsCount > 0
    || resolvedAttentionItemsCount > 0;
  const isTrulyAllClear = allCleared && !hasUnresolvedItems;
  const showFilterToggle = agendaCount > 0 && agendaCount < totalCommodoreCount;

  const focusedApprovalOnly =
    focused !== null
    && !focusedCleared
    && focused.pendingApprovalsCount > 0
    && focused.openAsksCount === 0
    && focused.reviewObjectives.length === 0;
  const focusedAttentionOnlyCount = focused
    ? focused.openAsksCount + focused.reviewObjectives.length
    : 0;
  const focusedPendingTotal = focused
    ? focused.pendingApprovalsCount + focusedAttentionOnlyCount
    : 0;
  const focusedReport = focused?.report ?? null;
  const hasReportFields = Boolean(
    focusedReport && (focusedReport.goal || focusedReport.progress || focusedReport.blocker),
  );
  const focusedActivity = focusedReport?.activity ?? [];
  const focusedAskIds = focused?.askIds ?? [];
  const focusedAskLookup = focused && focusedAskIds.length > 0
    ? new Map(deps.commodore.read(focused.commodoreId).asks.map((ask) => [ask.id, ask]))
    : null;
  const handleHeaderEndClick = () => {
    if (musterNoteSending) return;
    if (musterNoteOpen) {
      clearSavedMusterResult();
      setMusterNoteOpen(false);
    }
    if (totalCount > 0 && !inSummaryView) {
      setShowingSummary(true);
      return;
    }
    onClose();
  };
  const renderDeferredRow = (opts: {
    readonly itemKey: string;
    readonly deferKey: string;
    readonly label: string;
    readonly onAnswer: () => void;
    readonly tag?: "article" | "div" | "li";
    readonly testId?: string;
  }) => {
    const Tag = opts.tag ?? "div";
    return (
      <Tag
        key={opts.itemKey}
        className="the-world-standup-deferred-row"
        data-testid={opts.testId}
        data-standup-deferred-key={opts.deferKey}
      >
        <div className="the-world-standup-deferred-copy">
          <span className="the-world-standup-deferred-badge">{t("theWorld.standup.deferredBadge")}</span>
          <span className="the-world-standup-deferred-label" title={opts.label}>{opts.label}</span>
        </div>
        <button
          type="button"
          className="the-world-standup-link-btn"
          data-standup-answer-key={opts.deferKey}
          onClick={opts.onAnswer}
        >
          {t("theWorld.standup.answerBtn")}
        </button>
      </Tag>
    );
  };
  const renderApprovalEntry = (approval: WorldQuestApprovalSummary) => {
    const key = `approval:${approval.id}`;
    const deferred = session.isDeferred(key);
    const collapsed = deferred && !reopenedKeys.has(key);
    if (collapsed) {
      const approvalLabel =
        approval.subjectName
        ?? approval.targetName
        ?? approval.proposerName
        ?? approval.type;
      return renderDeferredRow({
        itemKey: approval.id,
        deferKey: key,
        label: approvalLabel,
        onAnswer: () => handleReopenItem(key),
        tag: "article",
        testId: `world-standup-approval-item-${approval.id}`,
      });
    }
    const deferAction = (
      <button
        type="button"
        className="the-world-standup-defer-btn"
        data-standup-defer-key={key}
        onClick={() => handleDeferItem(key)}
      >
        {t("theWorld.standup.deferBtn")}
      </button>
    );
    const sharedCard = deps.renderApprovalCard?.({
      approvalId: approval.id,
      actions: deferAction,
      onOpenBrowserTab: onClose,
      onAnswered: () => {
        session.handle(key);
        setReopenedKeys((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      },
    });
    if (sharedCard !== undefined) {
      return (
        <div
          key={approval.id}
          className="the-world-standup-shared-approval"
          data-testid={`world-standup-approval-item-${approval.id}`}
        >
          {sharedCard}
        </div>
      );
    }
    return (
      <article
        key={approval.id}
        className="the-world-standup-approval-item"
        data-testid={`world-standup-approval-item-${approval.id}`}
      >
        <WorldApprovalItem
          approval={approval}
          deps={approvalDeps}
          now={approvalNow}
          headerExtra={deferAction}
          allowTestId={`world-standup-approval-allow-${approval.id}`}
          denyTestId={`world-standup-approval-deny-${approval.id}`}
        />
      </article>
    );
  };
  const focusedAgendaChips: Array<{
    readonly key: "approvals" | "asks" | "reviews";
    readonly className: string;
    readonly icon: "warning" | "bell" | "scroll";
    readonly iconTone: "warn" | "cerulean" | "amber";
    readonly label: string;
  }> = [];
  if (focused) {
    if (focused.pendingApprovalsCount > 0) {
      focusedAgendaChips.push({
        key: "approvals",
        className: "the-world-standup-agenda-chip is-approval",
        icon: "warning",
        iconTone: "warn",
        label: t("theWorld.standup.agendaApprovalsChip", { count: focused.pendingApprovalsCount }),
      });
    }
    if (focused.openAsksCount > 0) {
      focusedAgendaChips.push({
        key: "asks",
        className: `the-world-standup-agenda-chip is-ask${stageOverflow.asksBelowFold ? " is-below-fold" : ""}`,
        icon: "bell",
        iconTone: "cerulean",
        label: t("theWorld.standup.agendaAsksChip", { count: focused.openAsksCount }),
      });
    }
    if (focused.reviewObjectives.length > 0) {
      focusedAgendaChips.push({
        key: "reviews",
        className: `the-world-standup-agenda-chip is-review${stageOverflow.reviewsBelowFold ? " is-below-fold" : ""}`,
        icon: "scroll",
        iconTone: "amber",
        label: t("theWorld.standup.agendaReviewsChip", { count: focused.reviewObjectives.length }),
      });
    }
  }

  const canOpenMusterNote =
    typeof deps.sendMessageToCommodore === "function"
    && (totalCommodoreCount > 0 || totalCount > 0);

  return (
    <section
      className={`the-world-standup-dock${isTrulyAllClear ? " is-all-clear" : ""}${focusedCelebrated ? " is-celebrated" : ""}`}
      data-standup-approval-items={resolvedApprovalsCount > 0 ? resolvedApprovalsCount : undefined}
      data-standup-attention-items={resolvedAttentionItemsCount > 0 ? resolvedAttentionItemsCount : undefined}
      role="region"
      aria-label={t("theWorld.standup.dockAria")}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="the-world-crest" aria-hidden="true" />
      <header className="the-world-standup-head">
        <div className="the-world-standup-title-group">
          <WorldIcon name="bell" size={14} tone="amber" />
          <h3 className="the-world-standup-title">{t("theWorld.standup.title")}</h3>
          {showFilterToggle && !musterNoteOpen ? (
            <div
              className="the-world-standup-filter-group"
              role="group"
              aria-label={t("theWorld.standup.filterGroupAria")}
            >
              <button
                type="button"
                className={`the-world-standup-filter-btn${filterMode === "agenda" ? " is-active" : ""}`}
                data-standup-filter="agenda"
                data-standup-agenda-people={agendaCount}
                data-standup-agenda-items={resolvedAgendaItemsCount}
                aria-pressed={filterMode === "agenda"}
                onClick={() => onChangeFilter("agenda")}
              >
                {resolvedAgendaItemsCount > 0
                  ? t("theWorld.standup.filterAgendaWithItems", {
                    people: formatWorldPeopleCount(locale, agendaCount),
                    items: formatWorldItemsCount(locale, resolvedAgendaItemsCount),
                  })
                  : t("theWorld.standup.filterAgenda", {
                    people: formatWorldPeopleCount(locale, agendaCount),
                  })}
              </button>
              <button
                type="button"
                className={`the-world-standup-filter-btn${filterMode === "all" ? " is-active" : ""}`}
                data-standup-filter="all"
                aria-pressed={filterMode === "all"}
                onClick={() => onChangeFilter("all")}
              >
                {t("theWorld.standup.filterAll", {
                  people: formatWorldPeopleCount(locale, totalCommodoreCount),
                })}
              </button>
            </div>
          ) : null}
        </div>

        <div className="the-world-standup-head-actions">
          {canOpenMusterNote ? (
            <button
              type="button"
              className={`the-world-standup-note-trigger${musterNoteOpen ? " is-active" : ""}`}
              data-testid="world-muster-note-open"
              aria-pressed={musterNoteOpen}
              aria-label={musterNoteOpen ? tNote("backToStandupAria") : tNote("entryAria")}
              disabled={musterNoteSending}
              onClick={() => {
                if (musterNoteOpen) {
                  clearSavedMusterResult();
                  setMusterNoteOpen(false);
                } else {
                  setMusterNoteOpen(true);
                }
              }}
            >
              <WorldIcon name="note" size={12} tone="amber" />
              <span>{musterNoteOpen ? tNote("backToStandupBtn") : tNote("entryBtn")}</span>
            </button>
          ) : null}
          {totalCount > 1 && !musterNoteOpen ? (
            <div className="the-world-standup-step-group" role="group" aria-label={t("theWorld.standup.stepGroupAria")}>
              <button
                type="button"
                className="the-world-standup-icon-btn"
                aria-label={t("theWorld.standup.prevAria")}
                title={t("theWorld.standup.prevAria")}
                onClick={() => {
                  if (showingSummary) setShowingSummary(false);
                  onStepCommodore(-1);
                }}
              >
                <span aria-hidden="true">←</span>
              </button>
              <button
                type="button"
                className="the-world-standup-icon-btn"
                aria-label={t("theWorld.standup.nextAria")}
                title={t("theWorld.standup.nextAria")}
                onClick={() => {
                  if (showingSummary) setShowingSummary(false);
                  onStepCommodore(1);
                }}
              >
                <span aria-hidden="true">→</span>
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="the-world-standup-close-btn"
            aria-label={t("theWorld.standup.endAria")}
            disabled={musterNoteSending}
            onClick={handleHeaderEndClick}
          >
            <span>{t("theWorld.standup.endLabel")}</span>
            <kbd className="the-world-keycap">Esc</kbd>
          </button>
        </div>
      </header>

      {musterNoteOpen && deps.sendMessageToCommodore ? (
        <WorldMusterNote
          standupEntries={allEntries}
          deps={{
            sendMessageToCommodore: deps.sendMessageToCommodore,
            readCommodores: deps.readCommodores,
            subscribeCommodores: deps.subscribeCommodores,
          }}
          locale={locale}
          initialResultBatch={savedMusterBatch}
          onOpenChat={handleOpenMusterNoteChat}
          onClearSavedResult={clearSavedMusterResult}
          onSendingChange={setMusterNoteSending}
          onClose={() => {
            clearSavedMusterResult();
            setMusterNoteOpen(false);
          }}
        />
      ) : (
        <>

      {totalCount > 0 ? (
        <div
          className={`the-world-standup-roster-wrap${scrollHints.left ? " has-left-overflow" : ""}${scrollHints.right ? " has-right-overflow" : ""}`}
        >
          {scrollHints.left ? (
            <button
              type="button"
              className="the-world-standup-roster-scroll-btn is-left"
              aria-label={t("theWorld.standup.rosterScrollLeftAria")}
              title={t("theWorld.standup.rosterScrollLeftAria")}
              onClick={() => handleNudgeRoster(-1)}
            >
              <span aria-hidden="true">‹</span>
            </button>
          ) : null}
          <div
            ref={rosterRef}
            className="the-world-standup-roster"
            role="tablist"
            aria-label={t("theWorld.standup.rosterAria")}
          >
            {entries.map((entry) => {
              const isSelected = focused?.commodoreId === entry.commodoreId;
              const isCleared = clearedIds.has(entry.commodoreId);
              const isCelebrated = entry.commodoreId === celebratedCommodoreId;
              const hasApproval = entry.pendingApprovalsCount > 0 && !isCleared;
              return (
                <button
                  key={entry.commodoreId}
                  ref={(node) => {
                    if (node) {
                      pillRefs.current.set(entry.commodoreId, node);
                    } else {
                      pillRefs.current.delete(entry.commodoreId);
                    }
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-standup-commodore={entry.commodoreId}
                  data-standup-approvals={entry.pendingApprovalsCount > 0 ? entry.pendingApprovalsCount : undefined}
                  data-tone={entry.tone}
                  className={`the-world-standup-roster-pill${isSelected ? " is-active" : ""}${isCleared ? " is-cleared" : ""}${entry.attentionCount > 0 && !isCleared ? " is-attention" : ""}${hasApproval ? " has-approval" : ""}${isCelebrated ? " is-celebrated" : ""}`}
                  onClick={() => {
                    if (showingSummary) setShowingSummary(false);
                    onSelectCommodore(entry.commodoreId);
                  }}
                >
                  <span className="the-world-standup-roster-portrait" data-tone={entry.tone}>
                    {entry.baseId !== undefined ? (
                      <MongleAvatar
                        base={entry.baseId}
                        tone={entry.tone}
                        role="commodore"
                        state={entry.avatarState ?? "idle"}
                        activity={entry.avatarActivity ?? null}
                        hat={resolveEffectiveCommodoreHat(entry.avatarHat ?? null, weatherMode)}
                        size={15}
                        label={entry.name}
                        hideBadge
                        placement="transcript"
                        decorative
                      />
                    ) : (
                      <span className="the-world-tone-dot" data-tone={entry.tone} />
                    )}
                  </span>
                  <span className="the-world-standup-roster-name">{entry.name}</span>
                  {isCleared ? (
                    <span className="the-world-standup-roster-check" aria-hidden="true">✓</span>
                  ) : entry.attentionCount > 0 ? (
                    <span className="the-world-standup-roster-count">{entry.attentionCount}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {scrollHints.right ? (
            <button
              type="button"
              className="the-world-standup-roster-scroll-btn is-right"
              aria-label={t("theWorld.standup.rosterScrollRightAria")}
              title={t("theWorld.standup.rosterScrollRightAria")}
              onClick={() => handleNudgeRoster(1)}
            >
              <span aria-hidden="true">›</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {totalCount === 0 ? (
        <div className="the-world-standup-empty">
          <p className="the-world-standup-empty-text">{t("theWorld.standup.emptyDesc")}</p>
          <button
            type="button"
            className="the-world-standup-primary-btn"
            onClick={() => {
              onClose();
              deps.openCreateCommodore();
            }}
          >
            <WorldIcon name="recruit" size={13} tone="inherit" />
            <span>{t("theWorld.emptyWorld.cta")}</span>
          </button>
        </div>
      ) : inSummaryView ? (
        <div className="the-world-standup-finale" data-standup-summary="true">
          <div className="the-world-standup-finale-copy">
            <WorldIcon name={isTrulyAllClear ? "confetti" : "bell"} size={18} tone="amber" />
            <div>
              <strong className="the-world-standup-finale-title">
                {isTrulyAllClear ? t("theWorld.standup.allClearTitle") : t("theWorld.standup.endSummaryTitle")}
              </strong>
              <div className="the-world-standup-summary-stats">
                <span className="the-world-standup-summary-stat" data-standup-summary-checked={session.summary.checked}>
                  {t("theWorld.standup.summaryChecked", { count: session.summary.checked })}
                </span>
                <span className="the-world-standup-summary-sep" aria-hidden="true">·</span>
                <span className="the-world-standup-summary-stat is-handled" data-standup-summary-handled={session.summary.handled}>
                  {t("theWorld.standup.summaryHandled", { count: session.summary.handled })}
                </span>
                <span className="the-world-standup-summary-sep" aria-hidden="true">·</span>
                <span className="the-world-standup-summary-stat is-deferred" data-standup-summary-deferred={session.summary.deferred}>
                  {t("theWorld.standup.summaryDeferred", { count: session.summary.deferred })}
                </span>
              </div>
            </div>
          </div>
          <div className="the-world-standup-finale-actions">
            {!isTrulyAllClear ? (
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                onClick={() => setShowingSummary(false)}
              >
                {t("theWorld.standup.continueStandupBtn")}
              </button>
            ) : null}
            {allCleared && filterMode === "agenda" && totalCommodoreCount > totalCount ? (
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                onClick={() => {
                  setShowingSummary(false);
                  onChangeFilter("all");
                }}
              >
                {t("theWorld.standup.viewAllBtn", { count: totalCommodoreCount })}
              </button>
            ) : null}
            {isTrulyAllClear ? (
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                onClick={() => {
                  session.reset();
                  setReopenedKeys(new Set());
                  setShowingSummary(false);
                  onResetCleared();
                }}
              >
                {t("theWorld.standup.reviewAgainBtn")}
              </button>
            ) : null}
            <button
              type="button"
              className="the-world-standup-primary-btn"
              onClick={onClose}
            >
              {t("theWorld.standup.returnPlazaBtn")}
            </button>
          </div>
        </div>
      ) : focused ? (
        <>
          <div className="the-world-standup-stage-head-bar">
            <div className="the-world-standup-stage-head">
              <div className="the-world-standup-actor-meta">
                <span
                  className={`the-world-standup-status-pill is-${focused.status}${focusedApprovalOnly ? " is-approval" : ""}${focusedCleared ? " is-cleared" : ""}`}
                >
                  {focusedCleared ? t("theWorld.standup.clearedBadge") : focused.statusLabel}
                </span>
                {focusedAgendaChips.length > 1 ? (
                  <div
                    className="the-world-standup-agenda-bar"
                    role="group"
                    aria-label={t("theWorld.standup.agendaSummaryAria")}
                  >
                    {focusedAgendaChips.map((chip, index) => (
                      <Fragment key={chip.key}>
                        {index > 0 ? (
                          <span className="the-world-standup-agenda-sep" aria-hidden="true">·</span>
                        ) : null}
                        <button
                          type="button"
                          className={chip.className}
                          data-standup-agenda-chip={chip.key}
                          onClick={() => scrollToStageTarget(chip.key)}
                        >
                          <WorldIcon name={chip.icon} size={11} tone={chip.iconTone} />
                          <span>{chip.label}</span>
                        </button>
                      </Fragment>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="the-world-standup-stage-actions">
                <button
                  type="button"
                  className={`the-world-standup-secondary-btn${activityExpanded ? " is-active" : ""}`}
                  data-standup-activity-toggle="true"
                  aria-expanded={activityExpanded}
                  onClick={() => setActivityExpanded((prev) => !prev)}
                >
                  <span>
                    {focusedActivity.length > 0
                      ? t("theWorld.standup.activityToggleCount", { count: focusedActivity.length })
                      : t("theWorld.standup.activityToggle")}
                  </span>
                  <span aria-hidden="true">{activityExpanded ? "▴" : "▾"}</span>
                </button>
                <button
                  type="button"
                  className="the-world-standup-secondary-btn"
                  onClick={() => onOpenChat(focused.actorId)}
                >
                  <WorldIcon name="chat" size={12} tone="cerulean" />
                  <span>{t("theWorld.standup.openChatBtn")}</span>
                </button>
              </div>
            </div>
          </div>

          <div className={`the-world-standup-stage-wrap${stageOverflow.hasMoreBelow ? " has-overflow-below" : ""}`}>
            <div ref={stageRef} className="the-world-standup-stage">
              {activityExpanded ? (
                <div
                  ref={activityPanelRef}
                  className="the-world-standup-activity-panel"
                  data-standup-activity-list="true"
                >
                  {focusedActivity.length > 0 ? (
                    <ul className="the-world-standup-activity-items">
                      {focusedActivity.map((line, index) => (
                        <li key={index} className="the-world-standup-activity-item">
                          {line}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="the-world-standup-activity-empty">{t("theWorld.standup.activityEmpty")}</p>
                  )}
                </div>
              ) : null}

              {hasReportFields && focusedReport ? (
                <section
                  className="the-world-standup-report"
                  data-standup-report="filled"
                  aria-label={t("theWorld.standup.reportAria")}
                >
                  <dl className="the-world-standup-report-list">
                    {focusedReport.goal ? (
                      <div className="the-world-standup-report-row">
                        <dt>{t("theWorld.standup.reportGoalLabel")}</dt>
                        <dd title={focusedReport.goal}>{focusedReport.goal}</dd>
                      </div>
                    ) : null}
                    {focusedReport.progress ? (
                      <div className="the-world-standup-report-row">
                        <dt>{t("theWorld.standup.reportProgressLabel")}</dt>
                        <dd title={focusedReport.progress}>{focusedReport.progress}</dd>
                      </div>
                    ) : null}
                    {focusedReport.blocker ? (
                      <div className="the-world-standup-report-row is-blocker">
                        <dt>{t("theWorld.standup.reportBlockerLabel")}</dt>
                        <dd title={focusedReport.blocker}>{focusedReport.blocker}</dd>
                      </div>
                    ) : null}
                  </dl>
                </section>
              ) : focusedPendingTotal === 0 && effectiveUnassignedApprovals.length === 0 ? (
                <div className="the-world-standup-report is-empty" data-standup-report="empty">
                  <p className="the-world-standup-report-empty">{t("theWorld.standup.reportEmpty")}</p>
                </div>
              ) : null}

              {focused.pendingApprovals.length > 0 ? (
                <div
                  ref={approvalsSlotRef}
                  className="the-world-standup-approvals-slot"
                  data-testid="world-standup-approvals"
                >
                  {focused.pendingApprovals.map(renderApprovalEntry)}
                </div>
              ) : null}

              {focusedAskIds.length > 0 ? (
                <div ref={asksSlotRef} className="the-world-standup-asks-slot">
                  {focusedAskIds.map((askId) => {
                    const key = `ask:${askId}`;
                    const deferred = session.isDeferred(key);
                    const collapsed = deferred && !reopenedKeys.has(key);
                    const askObj = focusedAskLookup?.get(askId);
                    const askPreview =
                      (askObj?.questions[0]?.text ?? askObj?.reason ?? "").trim()
                      || t("theWorld.standup.askItemFallback");
                    if (collapsed) {
                      return renderDeferredRow({
                        itemKey: askId,
                        deferKey: key,
                        label: askPreview,
                        onAnswer: () => handleReopenItem(key),
                        tag: "div",
                      });
                    }
                    return (
                      <div
                        key={askId}
                        className={`the-world-standup-ask-item${deferred ? " is-reopened" : ""}`}
                        data-standup-ask-id={askId}
                      >
                        <button
                          type="button"
                          className="the-world-standup-defer-btn is-ask-corner"
                          data-standup-defer-key={key}
                          onClick={() => handleDeferItem(key)}
                        >
                          {t("theWorld.standup.deferBtn")}
                        </button>
                        {deps.renderCommodoreAsks(focused.commodoreId, askId, handleAskAnswered)}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {focused.reviewObjectives.length > 0 ? (
                <ul ref={reviewsSlotRef} className="the-world-standup-reviews">
                  {focused.reviewObjectives.map((obj) => {
                    const key = `review:${obj.objectiveId}`;
                    const deferred = session.isDeferred(key);
                    const collapsed = deferred && !reopenedKeys.has(key);
                    if (collapsed) {
                      return renderDeferredRow({
                        itemKey: obj.objectiveId,
                        deferKey: key,
                        label: obj.title,
                        onAnswer: () => {
                          handleReopenItem(key);
                          onOpenObjective(focused.commodoreId, obj.objectiveId);
                        },
                        tag: "li",
                      });
                    }
                    return (
                      <li key={obj.objectiveId} className="the-world-standup-review-row">
                        <div className="the-world-standup-review-copy">
                          <WorldIcon name="scroll" size={12} tone="amber" />
                          <span className="the-world-standup-review-title" title={obj.title}><SwarmGlyph mode={obj.executionMode} />{obj.title}</span>
                          {obj.progressTotal > 0 ? (
                            <span className="the-world-standup-review-progress">
                              {obj.progressDone}/{obj.progressTotal}
                            </span>
                          ) : null}
                        </div>
                        <div className="the-world-standup-review-actions">
                          <button
                            type="button"
                            className="the-world-standup-defer-btn"
                            data-standup-defer-key={key}
                            onClick={() => handleDeferItem(key)}
                          >
                            {t("theWorld.standup.deferBtn")}
                          </button>
                          <button
                            type="button"
                            className="the-world-standup-link-btn"
                            data-standup-answer-key={key}
                            onClick={() => onOpenObjective(focused.commodoreId, obj.objectiveId)}
                          >
                            {t("theWorld.standup.answerBtn")}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : null}

              {effectiveUnassignedApprovals.length > 0 ? (
                <div
                  className="the-world-standup-approvals-slot"
                  data-testid="world-standup-unassigned-approvals"
                >
                  <div className="the-world-standup-unassigned-heading">
                    {t("theWorld.standup.unassignedApprovalsHeading")}
                  </div>
                  {effectiveUnassignedApprovals.map(renderApprovalEntry)}
                </div>
              ) : null}
            </div>

            {stageOverflow.hasMoreBelow ? (
              <div className="the-world-standup-scroll-fade">
                <button
                  type="button"
                  className="the-world-standup-scroll-hint"
                  data-standup-scroll-hint={
                    stageOverflow.asksBelowFold && focused.openAsksCount > 0
                      ? "asks"
                      : stageOverflow.reviewsBelowFold && focused.reviewObjectives.length > 0
                        ? "reviews"
                        : "more"
                  }
                  onClick={() =>
                    scrollToStageTarget(
                      stageOverflow.asksBelowFold && focused.openAsksCount > 0
                        ? "asks"
                        : stageOverflow.reviewsBelowFold && focused.reviewObjectives.length > 0
                          ? "reviews"
                          : "more",
                    )
                  }
                >
                  {stageOverflow.asksBelowFold && focused.openAsksCount > 0
                    ? t("theWorld.standup.scrollHintAsks", { count: focused.openAsksCount })
                    : stageOverflow.reviewsBelowFold && focused.reviewObjectives.length > 0
                      ? t("theWorld.standup.scrollHintReviews", { count: focused.reviewObjectives.length })
                      : t("theWorld.standup.scrollHintMore")}
                </button>
              </div>
            ) : null}
          </div>

          <footer className="the-world-standup-footer">
            <span className="the-world-standup-order-hint">
              {focusedIndex + 1} / {totalCount}
            </span>
            <div className="the-world-standup-footer-actions">
              {!focusedCleared && focusedPendingTotal > 0 ? (
                <span
                  className="the-world-standup-remaining-hint"
                  data-standup-pending-count={focusedPendingTotal}
                >
                  {t("theWorld.standup.pendingRemainHint", {
                    count: focusedPendingTotal,
                  })}
                </span>
              ) : null}
              <button
                type="button"
                className="the-world-standup-primary-btn"
                onClick={() => {
                  if (allCleared) {
                    setShowingSummary(true);
                    return;
                  }
                  onCheckOffCommodore(focused.commodoreId);
                }}
              >
                <WorldIcon name="cheer" size={13} tone="inherit" />
                <span>
                  {allCleared
                    ? t("theWorld.standup.finishBtn")
                    : focusedCleared
                      ? t("theWorld.standup.nextBtn")
                      : remainingAfterCurrent === 0
                        ? t("theWorld.standup.finishBtn")
                        : t("theWorld.standup.checkOffNextBtn")}
                </span>
              </button>
            </div>
          </footer>
        </>
      ) : null}
        </>
      )}
    </section>
  );
});
