import { useCallback, type ComponentProps } from "react";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { commanderObjectiveId } from "../objective-clusters.js";
import { dispatchSidebarObjectiveSelection } from "../../../workbench/client/sidebar/sidebar-context-navigator.js";
import { CommodoreCommanderList } from "./commander-list.js";
import { openCommanderConversation } from "./commander-navigation.js";
import { useShowSidebarCommanderAvatar, type SideBarRowItem } from "../../../workbench/client/sidebar/side-bar-cluster-row.js";

export function SidebarCommanderList({ commodoreId, selectedId, roster = null }: {
  readonly commodoreId: string;
  readonly selectedId: string | null;
  readonly roster?: ComponentProps<typeof CommodoreCommanderList>["roster"];
}) {
  const showCommanderAvatar = useShowSidebarCommanderAvatar();
  const { theWorld } = useFeatureRegistry();
  const onSelect = useCallback((item: SideBarRowItem) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    if (!objectiveId) return;
    dispatchSidebarObjectiveSelection(theWorld, commodoreId, objectiveId, openCommanderConversation);
    selectBrowserSpaceForCommodore(commodoreId);
  }, [theWorld, commodoreId]);
  return <CommodoreCommanderList
    activeOnly
    showCommanderAvatar={showCommanderAvatar}
    compactObjective
    showBar={false}
    commodoreId={commodoreId}
    selectedId={selectedId}
    onSelect={onSelect}
    roster={roster}
  />;
}
