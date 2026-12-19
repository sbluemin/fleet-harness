import { useCallback } from "react";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { clearObjectiveDetailReturn, closeObjectivePanelDrawer, isCurrentObjectivePanelDrawerLayout } from "../../../commodore/client/commodore-objective-panel-store.js";
import { commanderObjectiveId } from "../objective-clusters.js";
import { dispatchSidebarObjectiveSelection } from "../sidebar/sidebar-context-navigator.js";
import { CommodoreCommanderList } from "./commander-list.js";
import { openCommanderConversation } from "./commander-navigation.js";
import { openObjectiveDetail } from "../../../objectives/client/unified-detail-nav.js";
import { useShowSidebarCommanderAvatar, type SideBarRowItem } from "../sidebar/side-bar-cluster-row.js";

export function SidebarCommanderList({ commodoreId, selectedId }: { readonly commodoreId: string; readonly selectedId: string | null }) {
  const showCommanderAvatar = useShowSidebarCommanderAvatar();
  const { theWorld } = useFeatureRegistry();
  const onSelect = useCallback((item: SideBarRowItem) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    if (!objectiveId) return;
    dispatchSidebarObjectiveSelection(
      theWorld,
      commodoreId,
      objectiveId,
      (cid, oid) => {
        if (theWorld.getContext() === "world") {
          openCommanderConversation(cid, oid);
        } else if (selectedId === oid) {
          // 이미 선택된 지휘관 행을 다시 누르면 지휘관 채팅 화면으로 전환한다.
          clearObjectiveDetailReturn();
          if (isCurrentObjectivePanelDrawerLayout()) closeObjectivePanelDrawer(cid);
          openCommanderConversation(cid, oid);
        } else {
          openObjectiveDetail({ commodoreId: cid, objectiveId: oid });
        }
        selectBrowserSpaceForCommodore(cid);
      },
    );
  }, [theWorld, commodoreId, selectedId]);
  return <CommodoreCommanderList
    activeOnly
    showCommanderAvatar={showCommanderAvatar}
    compactObjective
    showBar={false}
    commodoreId={commodoreId}
    selectedId={selectedId}
    onSelect={onSelect}
  />;
}
