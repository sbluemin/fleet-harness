import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useMemo, useRef, useState } from "react";

import type { WorldTaskforceLiveSnapshot } from "../../shared/world-types.js";
import type { TheWorldClientDeps, WorldConversationPartner } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { openActorPanel, openAdmiralCommandRoom, openRoundtableMeeting, useWorldStore } from "../world-store.js";
import { DrawerTool, useDrawerOrigin, WorldConversationDrawer } from "./world-conversation-drawer.js";
import { useWorldDrawerComposerFocus } from "./world-drawer-composer-focus.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";

export interface WorldRoundtableDrawerProps {
  readonly taskforceId: string;
  readonly live: WorldTaskforceLiveSnapshot | null;
  readonly deps: TheWorldClientDeps;
  readonly onSelectCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onOpenInConsole?: (() => void) | undefined;
  readonly onClose: () => void;
}

/** 원탁에서 여는 태스크포스 대화. 제독·사령관 대화와 같은 서랍에 콘솔의 태스크포스 대화가 선다. */
export const WorldRoundtableDrawer = memo(function WorldRoundtableDrawer({
  taskforceId,
  live,
  deps,
  onSelectCommodore,
  onOpenObjective,
  onOpenInConsole,
  onClose,
}: WorldRoundtableDrawerProps) {
  const t = getWorldT(deps.commodore.language());
  const store = useWorldStore();
  const drawerRef = useRef<HTMLElement | null>(null);
  const resize = useWorldDrawerResize(drawerRef);
  const partner = useMemo<WorldConversationPartner>(() => ({ kind: "taskforce", id: taskforceId }), [taskforceId]);
  const [openPanel, setOpenPanel] = useState<string | null>(null);
  const panelOpen = openPanel === taskforceId;
  const origin = useDrawerOrigin(deps, () => true);

  usePopupDismiss({
    open: true,
    surfaceRef: drawerRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "escape") {
        const target = event?.target instanceof HTMLElement ? event.target : null;
        if (
          target
          && drawerRef.current?.contains(target)
          && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
        ) {
          target.blur();
          return;
        }
        if (panelOpen) {
          setOpenPanel(null);
          return;
        }
      }
      onClose();
    },
  });

  const isRemoved = live?.removed === true;
  const isUnavailable = isRemoved || (live?.error === true && !live.loaded);
  useWorldDrawerComposerFocus({
    drawerRef,
    enabled: !isUnavailable,
    blocked: panelOpen,
    focusKey: `${taskforceId}:${store.drawerFocusSeq}`,
  });

  const from = store.drawerReturnStack.at(-1);
  const name = live?.name.trim() || t("theWorld.roundtable.label");
  return (
    <WorldConversationDrawer
      deps={deps}
      drawerRef={drawerRef}
      resize={resize}
      label={t("theWorld.roundtable.drawer.aria", { name })}
      partner={partner}
      origin={origin}
      panelOpen={panelOpen}
      onPanelOpen={(open) => setOpenPanel(open ? taskforceId : null)}
      onPickAdmiral={() => {
        playDistrictHover();
        openAdmiralCommandRoom(from?.kind === "admiral" ? { openActivity: from.activityOpen } : undefined);
      }}
      onPickCommodore={(id) => {
        playDistrictHover();
        openActorPanel(`commodore:${id}`, "chat", null);
      }}
      onPickTaskforce={(id) => {
        if (id !== taskforceId) openRoundtableMeeting(id);
      }}
      onOpenCommodore={(id, options) => options?.objectiveId ? onOpenObjective(id, options.objectiveId) : onSelectCommodore(id)}
      onOpenTaskforce={(id) => {
        if (id !== taskforceId) openRoundtableMeeting(id);
      }}
      onOpenObjective={(id, owner) => {
        const commodoreId = owner ?? deps.resolveObjectiveCommodoreId?.(id) ?? null;
        if (commodoreId) onOpenObjective(commodoreId, id);
      }}
      onClose={onClose}
      attributes={{ "data-testid": "world-drawer-taskforce" }}
      tools={onOpenInConsole && !isRemoved ? (
        <DrawerTool
          icon="portalExit"
          label={t("theWorld.drawer.openInConsole")}
          name={t("theWorld.roundtable.drawer.openInConsoleAria", { name })}
          testId="world-drawer-open-in-console"
          onClick={() => {
            playDistrictSelect();
            onOpenInConsole();
          }}
        />
      ) : null}
    >
      {isUnavailable ? (
        <div className="the-world-talk-notice" role={isRemoved ? "status" : "alert"}>
          {isRemoved ? t("theWorld.roundtable.drawer.removedTitle") : t("theWorld.roundtable.drawer.errorTitle")}
        </div>
      ) : deps.renderTaskforceConversation?.({ taskforceId, onOpenObjective }) ?? null}
    </WorldConversationDrawer>
  );
});
