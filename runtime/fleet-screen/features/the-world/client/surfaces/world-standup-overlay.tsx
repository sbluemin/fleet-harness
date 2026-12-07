import type { ConsoleLocale } from "@fleet-console/i18n";
import { Fragment, memo, useCallback, useEffect, useRef, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type { WorldQuestApprovalSummary } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { getWorldT } from "../i18n/index.js";
import type { StandupCommodoreEntry, StandupFilterMode } from "../standup/standup-status-adapter.js";
import { useApprovalClock, WorldApprovalItem } from "./world-approval-card.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldStandupOverlayProps {
  readonly open: boolean;
  readonly entries: readonly StandupCommodoreEntry[];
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
  entries,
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
  const rosterRef = useRef<HTMLDivElement | null>(null);
  const pillRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const approvalsSlotRef = useRef<HTMLDivElement | null>(null);
  const asksSlotRef = useRef<HTMLDivElement | null>(null);
  const reviewsSlotRef = useRef<HTMLUListElement | null>(null);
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

  useEffect(() => {
    if (!open || entries.length <= 1) return;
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
  }, [entries.length, onStepCommodore, open]);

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
  const effectiveUnassignedApprovals = unassignedApprovals ?? [];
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
      stageEl.scrollBy({
        top: Math.max(120, Math.round(stageEl.clientHeight * 0.72)),
        behavior,
      });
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
    if (!open || !activeCommodoreId) return;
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
  }, [activeApprovalsCount, activeAsksCount, activeCommodoreId, activeReviewCount, open, syncStageOverflow]);

  useEffect(() => {
    if (!open) return;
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
  }, [activeCommodoreId, open, syncStageOverflow]);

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

  if (!open) return null;

  const totalCount = entries.length;
  const clearedCount = entries.filter((e) => clearedIds.has(e.commodoreId)).length;
  const allCleared = totalCount > 0 && clearedCount >= totalCount;
  const focusedIndex = focusedIndexForEffect;
  const focused = entries[focusedIndex] ?? entries[0] ?? null;
  const focusedCleared = focused ? clearedIds.has(focused.commodoreId) : false;
  const focusedCelebrated = focused !== null && focused.commodoreId === celebratedCommodoreId;
  const remainingAfterCurrent = entries.filter(
    (e) => e.commodoreId !== focused?.commodoreId && !clearedIds.has(e.commodoreId),
  ).length;
  const progressPct = totalCount > 0 ? Math.round((clearedCount / totalCount) * 100) : 0;
  const resolvedApprovalsCount = agendaApprovalsCount !== undefined
    ? Math.max(0, agendaApprovalsCount)
    : entries.reduce((sum, entry) => sum + entry.pendingApprovalsCount, 0) + effectiveUnassignedApprovals.length;
  const resolvedAttentionItemsCount = agendaAttentionItemsCount !== undefined
    ? Math.max(0, agendaAttentionItemsCount)
    : entries.reduce((sum, entry) => sum + entry.openAsksCount + entry.reviewObjectives.length, 0);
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

  return (
    <section
      className={`the-world-standup-dock${allCleared ? " is-all-clear" : ""}${focusedCelebrated ? " is-celebrated" : ""}`}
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
          {totalCount > 0 ? (
            <span className="the-world-standup-progress-pill" data-standup-progress={`${clearedCount}/${totalCount}`}>
              {t("theWorld.standup.progressCount", { done: clearedCount, total: totalCount })}
            </span>
          ) : null}
          {resolvedApprovalsCount > 0 ? (
            <span
              className="the-world-standup-progress-pill is-approval"
              data-standup-approval-items={resolvedApprovalsCount}
            >
              {t("theWorld.standup.approvalItemsPill", { count: resolvedApprovalsCount })}
            </span>
          ) : null}
          {resolvedAttentionItemsCount > 0 ? (
            <span
              className="the-world-standup-progress-pill is-attention"
              data-standup-attention-items={resolvedAttentionItemsCount}
            >
              {t("theWorld.standup.attentionItemsPill", { count: resolvedAttentionItemsCount })}
            </span>
          ) : null}
          {showFilterToggle ? (
            <div
              className="the-world-standup-filter-group"
              role="group"
              aria-label={t("theWorld.standup.filterGroupAria")}
            >
              <button
                type="button"
                className={`the-world-standup-filter-btn${filterMode === "agenda" ? " is-active" : ""}`}
                data-standup-filter="agenda"
                aria-pressed={filterMode === "agenda"}
                onClick={() => onChangeFilter("agenda")}
              >
                {t("theWorld.standup.filterAgenda", { count: agendaCount })}
              </button>
              <button
                type="button"
                className={`the-world-standup-filter-btn${filterMode === "all" ? " is-active" : ""}`}
                data-standup-filter="all"
                aria-pressed={filterMode === "all"}
                onClick={() => onChangeFilter("all")}
              >
                {t("theWorld.standup.filterAll", { count: totalCommodoreCount })}
              </button>
            </div>
          ) : null}
        </div>

        <div className="the-world-standup-head-actions">
          {totalCount > 1 ? (
            <div className="the-world-standup-step-group" role="group" aria-label={t("theWorld.standup.stepGroupAria")}>
              <button
                type="button"
                className="the-world-standup-icon-btn"
                aria-label={t("theWorld.standup.prevAria")}
                title={t("theWorld.standup.prevAria")}
                onClick={() => onStepCommodore(-1)}
              >
                <span aria-hidden="true">←</span>
              </button>
              <button
                type="button"
                className="the-world-standup-icon-btn"
                aria-label={t("theWorld.standup.nextAria")}
                title={t("theWorld.standup.nextAria")}
                onClick={() => onStepCommodore(1)}
              >
                <span aria-hidden="true">→</span>
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="the-world-standup-close-btn"
            aria-label={t("theWorld.standup.endAria")}
            onClick={onClose}
          >
            <span>{t("theWorld.standup.endLabel")}</span>
            <kbd className="the-world-keycap">Esc</kbd>
          </button>
        </div>
      </header>

      {totalCount > 0 ? (
        <div className="the-world-standup-progress-track" aria-hidden="true">
          <div className="the-world-standup-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
      ) : null}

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
                  className={`the-world-standup-roster-pill${isSelected ? " is-active" : ""}${isCleared ? " is-cleared" : ""}${entry.attentionCount > 0 && !isCleared ? " is-attention" : ""}${hasApproval ? " has-approval" : ""}${isCelebrated ? " is-celebrated" : ""}`}
                  onClick={() => onSelectCommodore(entry.commodoreId)}
                >
                  {entry.baseId !== undefined ? (
                    <MongleAvatar
                      base={entry.baseId}
                      tone={entry.tone}
                      role="commodore"
                      state={entry.avatarState ?? "idle"}
                      activity={entry.avatarActivity ?? null}
                      size={15}
                      label={entry.name}
                      hideBadge
                      placement="transcript"
                      decorative
                    />
                  ) : (
                    <span className="the-world-tone-dot" data-tone={entry.tone} />
                  )}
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
      ) : allCleared ? (
        <div className="the-world-standup-finale">
          <div className="the-world-standup-finale-copy">
            <WorldIcon name="confetti" size={18} tone="amber" />
            <div>
              <strong className="the-world-standup-finale-title">{t("theWorld.standup.allClearTitle")}</strong>
              <p className="the-world-standup-finale-desc">
                {t("theWorld.standup.allClearDesc", { count: totalCount })}
              </p>
            </div>
          </div>
          <div className="the-world-standup-finale-actions">
            {filterMode === "agenda" && totalCommodoreCount > totalCount ? (
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                onClick={() => onChangeFilter("all")}
              >
                {t("theWorld.standup.viewAllBtn", { count: totalCommodoreCount })}
              </button>
            ) : null}
            <button
              type="button"
              className="the-world-standup-secondary-btn"
              onClick={onResetCleared}
            >
              {t("theWorld.standup.reviewAgainBtn")}
            </button>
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
                {focused.baseId !== undefined ? (
                  <MongleAvatar
                    base={focused.baseId}
                    tone={focused.tone}
                    role="commodore"
                    state={focused.avatarState ?? "idle"}
                    activity={focused.avatarActivity ?? null}
                    size={18}
                    label={focused.name}
                    placement="live"
                    decorative
                  />
                ) : (
                  <span className="the-world-tone-dot" data-tone={focused.tone} />
                )}
                <strong className="the-world-standup-actor-name">{focused.name}</strong>
                <span
                  className={`the-world-standup-status-pill is-${focused.status}${focusedApprovalOnly ? " is-approval" : ""}${focusedCleared ? " is-cleared" : ""}`}
                >
                  {focusedCleared ? t("theWorld.standup.clearedBadge") : focused.statusLabel}
                </span>
                {focused.modelDisplayLabel ? (
                  <span
                    className="the-world-standup-inline-metrics"
                    title={focused.modelRawTitle ?? undefined}
                  >
                    {focused.modelDisplayLabel}
                  </span>
                ) : null}
                <span className="the-world-standup-inline-metrics">
                  {focused.pendingApprovalsCount > 0
                    ? t("theWorld.standup.inlineMetricsWithApprovals", {
                      done: focused.doneCount,
                      inProgress: focused.inProgressCount,
                      approvals: focused.pendingApprovalsCount,
                      attention: focusedAttentionOnlyCount,
                    })
                    : t("theWorld.standup.inlineMetrics", {
                      done: focused.doneCount,
                      inProgress: focused.inProgressCount,
                      attention: focused.attentionCount,
                    })}
                </span>
              </div>
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                onClick={() => onOpenChat(focused.actorId)}
              >
                <WorldIcon name="chat" size={12} tone="cerulean" />
                <span>{t("theWorld.standup.openChatBtn")}</span>
              </button>
            </div>

            {focusedAgendaChips.length > 0 ? (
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

          <div className={`the-world-standup-stage-wrap${stageOverflow.hasMoreBelow ? " has-overflow-below" : ""}`}>
            <div ref={stageRef} className="the-world-standup-stage">
              {focused.pendingApprovals.length > 0 ? (
                <div
                  ref={approvalsSlotRef}
                  className="the-world-standup-approvals-slot"
                  data-testid="world-standup-approvals"
                >
                  {focused.pendingApprovals.map((approval) => (
                    <article
                      key={approval.id}
                      className="the-world-standup-approval-item"
                      data-testid={`world-standup-approval-item-${approval.id}`}
                    >
                      <WorldApprovalItem
                        approval={approval}
                        deps={deps}
                        now={approvalNow}
                        allowTestId={`world-standup-approval-allow-${approval.id}`}
                        denyTestId={`world-standup-approval-deny-${approval.id}`}
                      />
                    </article>
                  ))}
                </div>
              ) : null}

              {focused.openAsksCount > 0 ? (
                <div ref={asksSlotRef} className="the-world-standup-asks-slot">
                  {deps.renderCommodoreAsks(focused.commodoreId)}
                </div>
              ) : null}

              {focused.reviewObjectives.length > 0 ? (
                <ul ref={reviewsSlotRef} className="the-world-standup-reviews">
                  {focused.reviewObjectives.map((obj) => (
                    <li key={obj.objectiveId} className="the-world-standup-review-row">
                      <div className="the-world-standup-review-copy">
                        <WorldIcon name="scroll" size={12} tone="amber" />
                        <span className="the-world-standup-review-title">{obj.title}</span>
                        {obj.progressTotal > 0 ? (
                          <span className="the-world-standup-review-progress">
                            {obj.progressDone}/{obj.progressTotal}
                          </span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="the-world-standup-link-btn"
                        onClick={() => onOpenObjective(focused.commodoreId, obj.objectiveId)}
                      >
                        {t("theWorld.standup.reviewObjectiveBtn")}
                      </button>
                    </li>
                  ))}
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
                  {effectiveUnassignedApprovals.map((approval) => (
                    <article
                      key={approval.id}
                      className="the-world-standup-approval-item"
                      data-testid={`world-standup-approval-item-${approval.id}`}
                    >
                      <WorldApprovalItem
                        approval={approval}
                        deps={deps}
                        now={approvalNow}
                        allowTestId={`world-standup-approval-allow-${approval.id}`}
                        denyTestId={`world-standup-approval-deny-${approval.id}`}
                      />
                    </article>
                  ))}
                </div>
              ) : null}

              {focusedPendingTotal === 0 && effectiveUnassignedApprovals.length === 0 ? (
                <p className="the-world-standup-summary">{focused.summaryLine}</p>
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
                onClick={() => onCheckOffCommodore(focused.commodoreId)}
              >
                <WorldIcon name="cheer" size={13} tone="inherit" />
                <span>
                  {focusedCleared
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
    </section>
  );
});
