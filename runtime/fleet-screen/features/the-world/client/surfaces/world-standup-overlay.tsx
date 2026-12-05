import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useEffect } from "react";

import type { TheWorldClientDeps } from "../deps.js";
import { getWorldT } from "../i18n/index.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldStandupOverlayProps {
  readonly open: boolean;
  readonly entries: readonly StandupCommodoreEntry[];
  readonly focusedCommodoreId: string | null;
  readonly clearedIds: ReadonlySet<string>;
  readonly celebratedCommodoreId: string | null;
  readonly deps: Pick<TheWorldClientDeps, "renderCommodoreAsks" | "openCreateCommodore">;
  readonly locale: ConsoleLocale | undefined;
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
 * - 기존 개별 드로어·채팅 흐름은 `대화창 열기`로 그대로 유지하며, `Esc` 또는 닫기 버튼으로 언제든 종료할 수 있다.
 */
export const WorldStandupOverlay = memo(function WorldStandupOverlay({
  open,
  entries,
  focusedCommodoreId,
  clearedIds,
  celebratedCommodoreId,
  deps,
  locale,
  onSelectCommodore,
  onStepCommodore,
  onCheckOffCommodore,
  onOpenChat,
  onOpenObjective,
  onResetCleared,
  onClose,
}: WorldStandupOverlayProps) {
  const t = getWorldT(locale);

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

  if (!open) return null;

  const totalCount = entries.length;
  const clearedCount = entries.filter((e) => clearedIds.has(e.commodoreId)).length;
  const allCleared = totalCount > 0 && clearedCount >= totalCount;
  const focusedIndex = Math.max(
    0,
    entries.findIndex((e) => e.commodoreId === focusedCommodoreId),
  );
  const focused = entries[focusedIndex] ?? entries[0] ?? null;
  const focusedCleared = focused ? clearedIds.has(focused.commodoreId) : false;
  const focusedCelebrated = focused !== null && focused.commodoreId === celebratedCommodoreId;
  const remainingAfterCurrent = entries.filter(
    (e) => e.commodoreId !== focused?.commodoreId && !clearedIds.has(e.commodoreId),
  ).length;
  const progressPct = totalCount > 0 ? Math.round((clearedCount / totalCount) * 100) : 0;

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
            <span className="the-world-standup-progress-pill">
              {t("theWorld.standup.progressCount", { done: clearedCount, total: totalCount })}
            </span>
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
        <div className="the-world-standup-roster" role="tablist" aria-label={t("theWorld.standup.rosterAria")}>
          {entries.map((entry) => {
            const isSelected = focused?.commodoreId === entry.commodoreId;
            const isCleared = clearedIds.has(entry.commodoreId);
            const isCelebrated = entry.commodoreId === celebratedCommodoreId;
            return (
              <button
                key={entry.commodoreId}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`the-world-standup-roster-pill${isSelected ? " is-active" : ""}${isCleared ? " is-cleared" : ""}${entry.attentionCount > 0 && !isCleared ? " is-attention" : ""}${isCelebrated ? " is-celebrated" : ""}`}
                onClick={() => onSelectCommodore(entry.commodoreId)}
              >
                <span className="the-world-tone-dot" data-tone={entry.tone} />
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
          <div className="the-world-standup-stage">
          <div className="the-world-standup-stage-head">
            <div className="the-world-standup-actor-meta">
              <span className="the-world-tone-dot" data-tone={focused.tone} />
              <strong className="the-world-standup-actor-name">{focused.name}</strong>
              <span className={`the-world-standup-status-pill is-${focused.status}${focusedCleared ? " is-cleared" : ""}`}>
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
                {t("theWorld.standup.inlineMetrics", {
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

          {focused.openAsksCount > 0 ? (
            <div className="the-world-standup-asks-slot">
              {deps.renderCommodoreAsks(focused.commodoreId)}
            </div>
          ) : null}

          {focused.reviewObjectives.length > 0 ? (
            <ul className="the-world-standup-reviews">
              {focused.reviewObjectives.slice(0, 2).map((obj) => (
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

          {focused.openAsksCount === 0 && focused.reviewObjectives.length === 0 ? (
            <p className="the-world-standup-summary">{focused.summaryLine}</p>
          ) : null}
          </div>

          <footer className="the-world-standup-footer">
            <span className="the-world-standup-order-hint">
              {focusedIndex + 1} / {totalCount}
            </span>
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
          </footer>
        </>
      ) : null}
    </section>
  );
});
