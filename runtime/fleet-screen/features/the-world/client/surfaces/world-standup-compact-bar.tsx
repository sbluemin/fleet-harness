import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo } from "react";

import { getWorldT } from "../i18n/index.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import "./decide/standup.css";
import { KitButton } from "./kit/world-kit.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldStandupCompactBarProps {
  readonly open: boolean;
  readonly entries: readonly StandupCommodoreEntry[];
  readonly focusedCommodoreId: string | null;
  readonly locale: ConsoleLocale | undefined;
  readonly onStepCommodore: (delta: -1 | 1) => void;
  readonly onReturnToStandup: () => void;
}

/** 점호 중에 대화를 열면 위쪽 가운데에 작게 남는다. 앞뒤 사람으로 넘기거나 점호로 돌아간다. */
export const WorldStandupCompactBar = memo(function WorldStandupCompactBar({
  open,
  entries,
  focusedCommodoreId,
  locale,
  onStepCommodore,
  onReturnToStandup,
}: WorldStandupCompactBarProps) {
  const t = getWorldT(locale);
  if (!open) return null;
  const index = Math.max(0, entries.findIndex((entry) => entry.commodoreId === focusedCommodoreId));
  return (
    <section
      className="twk twk-pop twk-in twk-stand-mini"
      data-testid="world-standup-compact-bar"
      role="region"
      aria-label={t("theWorld.standup2.stand.title")}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <WorldIcon name="bell" size={16} />
      <b>
        <span className="twk-stand-mini-full">{t("theWorld.standup2.stand.title")} </span>
        {entries.length > 0 ? `${index + 1}/${entries.length}` : null}
      </b>
      {entries.length > 1 ? (
        <span className="twk-stand-steps">
          <KitButton icon="chevronLeft" size="sm" label={t("theWorld.standup2.stand.prev")} data-testid="world-standup-compact-prev" onClick={() => onStepCommodore(-1)} />
          <KitButton icon="chevronRight" size="sm" label={t("theWorld.standup2.stand.next")} data-testid="world-standup-compact-next" onClick={() => onStepCommodore(1)} />
        </span>
      ) : null}
      <KitButton tone="pri" size="sm" title={t("theWorld.standup2.stand.backTitle")} aria-label={t("theWorld.standup2.stand.back")} data-testid="world-standup-compact-return" onClick={onReturnToStandup}>
        <span className="twk-stand-mini-full">{t("theWorld.standup2.stand.back")}</span>
        <span className="twk-stand-mini-short">{t("theWorld.standup2.stand.backShort")}</span>
      </KitButton>
    </section>
  );
});
