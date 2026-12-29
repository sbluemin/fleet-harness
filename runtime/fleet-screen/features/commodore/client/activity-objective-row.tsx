import type { ReactNode } from "react";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { getT } from "../../../core/client/src/i18n/index.js";
import { COMPACT_STATUS_CHIP_KEY, type CompactObjectiveTone } from "../../objectives/client/objective-status-chip.js";
import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import {
  ClusterRowProgressRing,
  CompactObjectiveStatusChip,
  SideBarClusterRow,
  type SideBarRowItem,
} from "../../workbench/client/sidebar/side-bar-cluster-row.js";
import { SidebarToolUseTitle } from "../../workbench/client/sidebar/tool-use-title.js";

/** 작전·단체방에서 실시간 행이 없는 완료·보관·과거 목표도 같은 형식으로 표시한다. */
export function ActivityObjectiveRow({
  liveItem, objectiveId, title, executionMode, tone, missionsDone, missionsTotal, language, onOpen, trailing,
}: {
  readonly liveItem: SideBarRowItem | null;
  readonly objectiveId: string;
  readonly title: string;
  readonly executionMode?: ExecutionMode;
  readonly tone: CompactObjectiveTone;
  readonly missionsDone: number;
  readonly missionsTotal: number;
  readonly language: "ko" | "en";
  readonly onOpen: () => void;
  readonly trailing?: ReactNode;
}) {
  if (liveItem) {
    return (
      <SideBarClusterRow
        item={liveItem}
        selected={false}
        showCommanderAvatar={false}
        compactObjective
        trailing={trailing}
        onFocus={onOpen}
      />
    );
  }

  const chipLabel = getT(language)(COMPACT_STATUS_CHIP_KEY[tone]);
  const progress = missionsTotal > 0 ? { done: missionsDone, total: missionsTotal } : null;
  const ariaLabel = [title, chipLabel, progress ? `${progress.done}/${progress.total}` : ""].filter(Boolean).join(", ");
  return (
    <li
      className="side-bar-cluster-row side-bar-cluster-row--conversation side-bar-cluster-row--compact-objective"
      data-cluster-row-id={objectiveId}
      data-compact-tone={tone}
      onClick={(event) => {
        if ((event.target as Element).closest("button, input, a")) return;
        onOpen();
      }}
    >
      <button
        type="button"
        className="side-bar-cluster-row-main"
        aria-label={ariaLabel}
        onClick={onOpen}
      >
        <span className="side-bar-cluster-row-head">
          <CompactObjectiveStatusChip tone={tone} label={chipLabel} />
          <span className="side-bar-cluster-row-title-slot">
            <SidebarToolUseTitle
              text={<><SwarmGlyph mode={executionMode} />{title}</>}
              toolUsing={false}
              titleClassName="side-bar-cluster-row-title"
            />
          </span>
        </span>
      </button>
      <span className="side-bar-cluster-row-aside" aria-hidden="true">
        {progress ? (
          <span className="side-bar-cluster-row-progress-static">
            <ClusterRowProgressRing progress={progress} />
          </span>
        ) : null}
        {trailing}
      </span>
    </li>
  );
}
