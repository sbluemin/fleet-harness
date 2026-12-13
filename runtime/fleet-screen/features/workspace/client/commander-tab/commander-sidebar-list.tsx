import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { commanderObjectiveId } from "../objective-clusters.js";
import { dispatchSidebarObjectiveSelection } from "../sidebar/sidebar-context-navigator.js";
import { CommodoreCommanderList } from "./commander-list.js";
import { openCommanderConversation } from "./commander-navigation.js";
import { openObjectiveDetail } from "../../../objectives/client/unified-detail-nav.js";
import { isActiveSidebarRow, useCommanderRows } from "./commander-rows.js";

export function SidebarCommanderList({ commodoreId, selectedId }: { readonly commodoreId: string; readonly selectedId: string | null }) {
  const { theWorld } = useFeatureRegistry();
  const listed = useCommanderRows(commodoreId, selectedId);
  const activeRows = listed.sorted.filter((item) => isActiveSidebarRow(item.row));
  if (activeRows.length === 0) return null;
  return <CommodoreCommanderList
    activeOnly
    compactObjective
    showBar={false}
    commodoreId={commodoreId}
    selectedId={selectedId}
    onSelect={(item) => {
      const objectiveId = commanderObjectiveId(item.layout.cluster);
      if (!objectiveId) return;
      dispatchSidebarObjectiveSelection(
        theWorld,
        commodoreId,
        objectiveId,
        (cid, oid) => {
          if (theWorld.getContext() === "world") openCommanderConversation(cid, oid);
          else openObjectiveDetail({ commodoreId: cid, objectiveId: oid });
          selectBrowserSpaceForCommodore(cid);
        },
      );
    }}
  />;
}
