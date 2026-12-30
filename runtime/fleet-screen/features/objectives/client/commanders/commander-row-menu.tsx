import { useCallback, useEffect, useRef } from "react";
import { usePopupLayer } from "@fleet-console/ui/popup-layer";

import { MachineScope } from "../../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import type { ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import { openCommanderConversation } from "./commander-navigation.js";
import { commanderObjectiveId } from "../objective-clusters.js";
import { GroupContextMenu } from "../../../workbench/client/sidebar/group-context-menu.js";
import { restoreContextMenuFocus, useContextMenuKeyboard } from "@fleet-console/ui/context-menu-keyboard";
import { requestSideBarObjectiveAction } from "../../../workbench/client/sidebar/interaction.js";
import { closeCommanderRowMenu, useCommanderRowMenuRequest, type CommanderRowMenuRequest } from "../../../workbench/client/sidebar/commander-row-menu-store.js";
import type { SideBarRowItem } from "../../../workbench/client/sidebar/side-bar-cluster-row.js";

/**
 * 지휘관 행 우클릭 — #2098 이전 사이드바 줄 메뉴와 같은 카드다.
 * 세션이 있는 행(뿌리 Objective)은 열기·이름·플러그인 스위치·그룹·보관이고,
 * 세션이 없는 목표는 이름(있을 때)과 그 줄이 선언한 보관만이다.
 * 어느 머신의 줄이든 항목이 같고, 명령은 그 줄의 머신으로 간다.
 */
interface CommanderRowMenuProps {
  readonly onArchiveObjective: (objectiveId: string, server: ServerStore | null) => void;
  /** 지휘관 대화가 이 창에 설 자리가 없을 때 여는 곳. 없으면 가운데 화면에서 연다. */
  readonly onOpenObjective?: (commodoreId: string, objectiveId: string) => void;
}

export function CommanderRowMenuLayer(props: CommanderRowMenuProps) {
  const request = useCommanderRowMenuRequest();
  return <MachineScope machine={request?.server ?? null}><CommanderRowMenu {...props} request={request} /></MachineScope>;
}

function CommanderRowMenu({ request, onArchiveObjective, onOpenObjective }: CommanderRowMenuProps & { readonly request: CommanderRowMenuRequest | null }) {
  const state = useConsoleState();
  const popup = usePopupLayer();
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // 명부로 그린 줄에는 기록이 실려 있지 않다. 목표 id로 그 머신의 기록을 찾는다.
  const anchoredId = request ? request.item.anchor?.objectiveRecord.id ?? commanderObjectiveId(request.item.layout.cluster) : null;
  const objective = anchoredId ? state.objectiveRecords.find((record) => record.id === anchoredId) ?? null : null;
  returnFocusRef.current = request?.returnFocus ?? null;

  const close = useCallback(() => {
    restoreContextMenuFocus(returnFocusRef.current, popup?.getPopupDocument() ?? null, popup?.screenDocument ?? document);
    closeCommanderRowMenu();
  }, [popup]);

  useEffect(() => {
    if (request !== null && objective === null && (Boolean(request.item.anchor) || request.item.row.archive === undefined)) {
      closeCommanderRowMenu();
    }
  }, [objective, request]);

  useContextMenuKeyboard({
    open: request !== null && (objective !== null || request.item.row.archive !== undefined),
    menuSelector: '.group-context-menu-card[role="menu"]',
    returnFocusRef,
    focusFirst: request?.focusFirst,
    onEscape: close,
  });

  if (!request) return null;
  if (objective) {
    return (
      <GroupContextMenu
        kind="chip"
        objectiveRecord={objective}
        anchor={request.anchor}
        actions={{
          onOpen: () => openRow(request.item, objective, request.open ?? onOpenObjective),
          ...(request.item.row.rename ? { onRename: () => requestSideBarObjectiveAction(objective.id, "rename", request.returnFocus) } : {}),
          onCloseObjective: () => onArchiveObjective(objective.id, request.server),
        }}
        onClose={close}
      />
    );
  }
  const archive = request.item.row.archive;
  if (!archive) return null;
  const actionId = request.item.layout.cluster.id;
  return (
    <GroupContextMenu
      kind="row"
      anchor={request.anchor}
      actions={{
        ...(request.item.row.rename ? { onRename: () => requestSideBarObjectiveAction(actionId, "rename", request.returnFocus) } : {}),
        onArchive: archive,
      }}
      onClose={close}
    />
  );
}

function openRow(item: SideBarRowItem, objective: ObjectiveRecord, open: (commodoreId: string, objectiveId: string) => void = openCommanderConversation): void {
  const objectiveId = commanderObjectiveId(item.layout.cluster) ?? objective.id;
  const commodoreId = objective.commodoreId ?? item.layout.cluster.commodoreId;
  if (commodoreId) open(commodoreId, objectiveId);
  else item.layout.cluster.open?.();
}
