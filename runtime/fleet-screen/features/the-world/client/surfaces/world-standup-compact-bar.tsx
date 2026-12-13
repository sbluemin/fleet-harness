import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useCallback, useEffect, useRef, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { getWorldT } from "../i18n/index.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldStandupCompactBarProps {
  readonly open: boolean;
  readonly entries: readonly StandupCommodoreEntry[];
  readonly focusedCommodoreId: string | null;
  readonly clearedIds: ReadonlySet<string>;
  readonly celebratedCommodoreId: string | null;
  readonly locale: ConsoleLocale | undefined;
  readonly onSelectCommodore: (commodoreId: string) => void;
  readonly onStepCommodore: (delta: -1 | 1) => void;
  readonly onReturnToStandup: () => void;
}

/**
 * 점호 중 기존 사령관 대화창이 열려 있을 때 좌측 드로어 오른쪽 하단에 뜨는 간소한 점호 축소바.
 *
 * - 광장 소집·구도를 유지한 채 점호 명단과 대화 대상을 양방향 동기화한다.
 * - 대화창과 겹치지 않도록 `--world-drawer-edge` 오른쪽 가시 영역에만 배치한다.
 */
export const WorldStandupCompactBar = memo(function WorldStandupCompactBar({
  open,
  entries,
  focusedCommodoreId,
  clearedIds,
  celebratedCommodoreId,
  locale,
  onSelectCommodore,
  onStepCommodore,
  onReturnToStandup,
}: WorldStandupCompactBarProps) {
  const t = getWorldT(locale);
  const rosterRef = useRef<HTMLDivElement | null>(null);
  const pillRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [scrollHints, setScrollHints] = useState<{ readonly left: boolean; readonly right: boolean }>({
    left: false,
    right: false,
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
    const step = Math.max(140, Math.round(el.clientWidth * 0.56));
    const prefersReduced =
      typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({
      left: direction * step,
      behavior: prefersReduced ? "auto" : "smooth",
    });
  }, []);

  const focusedIndex = Math.max(
    0,
    entries.findIndex((entry) => entry.commodoreId === focusedCommodoreId),
  );
  const activeEntry = entries[focusedIndex] ?? entries[0] ?? null;
  const activeCommodoreId = activeEntry?.commodoreId ?? null;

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
  }, [entries.length, open, syncScrollHints]);

  useEffect(() => {
    if (!open || !activeCommodoreId) return;
    const btn = pillRefs.current.get(activeCommodoreId);
    if (!btn) return;
    const prefersReduced =
      typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof btn.scrollIntoView === "function") {
      btn.scrollIntoView({
        behavior: prefersReduced ? "auto" : "smooth",
        inline: "nearest",
        block: "nearest",
      });
    }
    const rafId = window.requestAnimationFrame(syncScrollHints);
    return () => window.cancelAnimationFrame(rafId);
  }, [activeCommodoreId, entries.length, open, syncScrollHints]);

  if (!open) return null;

  const totalCount = entries.length;
  const focusedCelebrated = activeEntry !== null && activeEntry.commodoreId === celebratedCommodoreId;

  return (
    <section
      className={`the-world-standup-compact-bar${focusedCelebrated ? " is-celebrated" : ""}`}
      data-testid="world-standup-compact-bar"
      role="region"
      aria-label={t("theWorld.standup.compactBarAria")}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="the-world-standup-compact-lead">
        <WorldIcon name="bell" size={13} tone="amber" />
        <span className="the-world-standup-compact-title">{t("theWorld.standup.compactLabel")}</span>
        {totalCount > 0 ? (
          <span className="the-world-standup-compact-count">
            {focusedIndex + 1}/{totalCount}
          </span>
        ) : null}
      </div>

      {totalCount > 0 ? (
        <div
          className={`the-world-standup-compact-roster-wrap${scrollHints.left ? " has-left-overflow" : ""}${scrollHints.right ? " has-right-overflow" : ""}`}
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
              const isSelected = activeCommodoreId === entry.commodoreId;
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
                  data-standup-compact-commodore={entry.commodoreId}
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

      <div className="the-world-standup-compact-actions">
        {totalCount > 1 ? (
          <div className="the-world-standup-step-group" role="group" aria-label={t("theWorld.standup.stepGroupAria")}>
            <button
              type="button"
              className="the-world-standup-icon-btn"
              data-testid="world-standup-compact-prev"
              aria-label={t("theWorld.standup.prevAria")}
              title={t("theWorld.standup.prevAria")}
              onClick={() => onStepCommodore(-1)}
            >
              <span aria-hidden="true">←</span>
            </button>
            <button
              type="button"
              className="the-world-standup-icon-btn"
              data-testid="world-standup-compact-next"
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
          data-testid="world-standup-compact-return"
          aria-label={t("theWorld.standup.returnStandupAria")}
          title={t("theWorld.standup.returnStandupAria")}
          onClick={onReturnToStandup}
        >
          <span>{t("theWorld.standup.returnStandupBtn")}</span>
          <kbd className="the-world-keycap">Esc</kbd>
        </button>
      </div>
    </section>
  );
});
