import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveEffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { memo, useEffect, useRef } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { getWorldT } from "../i18n/index.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import { useWorldWeatherMode } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";

export function renderStandupRosterLabel(
  entry: StandupCommodoreEntry,
  isCleared: boolean,
  weatherMode: ReturnType<typeof useWorldWeatherMode>,
) {
  return (
    <>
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
    </>
  );
}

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
  const weatherMode = useWorldWeatherMode();
  const pillRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const matchedIndex = entries.findIndex((entry) => entry.commodoreId === focusedCommodoreId);
  const focusedIndex = matchedIndex >= 0 ? matchedIndex : 0;
  const activeEntry = matchedIndex >= 0 ? entries[matchedIndex]! : (entries[0] ?? null);
  const activeCommodoreId = activeEntry?.commodoreId ?? null;

  useEffect(() => {
    if (!open || !activeCommodoreId) return;
    const btn = pillRefs.current.get(activeCommodoreId);
    if (!btn || typeof btn.scrollIntoView !== "function") return;
    const prefersReduced =
      typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    btn.scrollIntoView({
      behavior: prefersReduced ? "auto" : "smooth",
      inline: "nearest",
      block: "nearest",
    });
  }, [activeCommodoreId, entries.length, open]);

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
        {totalCount > 0 ? (
          <span className="the-world-standup-compact-count">
            {focusedIndex + 1}/{totalCount}
          </span>
        ) : null}
      </div>

      {totalCount > 0 ? (
        <div
          className="the-world-standup-roster the-world-standup-compact-roster"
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
                  if (node) pillRefs.current.set(entry.commodoreId, node);
                  else pillRefs.current.delete(entry.commodoreId);
                }}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-standup-compact-commodore={entry.commodoreId}
                data-tone={entry.tone}
                className={`the-world-standup-roster-pill${isSelected ? " is-active" : ""}${isCleared ? " is-cleared" : ""}${entry.attentionCount > 0 && !isCleared ? " is-attention" : ""}${hasApproval ? " has-approval" : ""}${isCelebrated ? " is-celebrated" : ""}`}
                onClick={() => onSelectCommodore(entry.commodoreId)}
              >
                {renderStandupRosterLabel(entry, isCleared, weatherMode)}
              </button>
            );
          })}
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
          className="the-world-standup-close-btn the-world-standup-compact-return-btn"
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
