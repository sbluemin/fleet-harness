import type { CommodoreTasksListProps } from "../../../commodore/client/deps.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { commanderObjectiveId } from "../objective-clusters.js";
import { CommodoreCommanderList } from "./commander-list.js";
import { openObjectiveDetail } from "../../../objectives/client/unified-detail-nav.js";
import { openCommodoreConversation } from "../../../commodore/client/commodore-conversation.js";
import type { SideBarRowItem } from "../sidebar/side-bar-cluster-row.js";

/**
 * 작업 탭 「목표」 섹션이 쓰는 목록 — 조립(호스트)이 commodore feature에 넘기는 렌더러다.
 * commodore feature가 workspace 목록을 직접 가져오면 순환이 생기므로, 이 모듈 한 곳에서만 잇는다.
 */
export function TasksCommanderList({ commodoreId, selectedId, heading, showBar = true, flat = false, compactObjective = false, onSelect }: CommodoreTasksListProps) {
  const state = useConsoleState();

  const openConversation = (item: SideBarRowItem) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    if (onSelect) {
      onSelect({
        objectiveId,
        open: item.layout.cluster.open,
        hasRecord: objectiveId !== null && state.objectiveRecords.some((record) => record.id === objectiveId),
      });
      return;
    }
    if (objectiveId !== null) openObjectiveDetail({ commodoreId, objectiveId });
    else item.layout.cluster.open?.();
  };

  const handleSelect = (item: SideBarRowItem) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    // 선택된 행을 다시 누르면 사령관 대화로 돌아간다(#2252).
    if (objectiveId !== null && selectedId === objectiveId) { openCommodoreConversation(commodoreId); return; }
    openConversation(item);
  };

  return <CommodoreCommanderList
    commodoreId={commodoreId}
    selectedId={selectedId}
    card
    flat={flat}
    compactObjective={compactObjective}
    showBar={showBar}
    heading={heading}
    onSelect={handleSelect}
  />;
}
