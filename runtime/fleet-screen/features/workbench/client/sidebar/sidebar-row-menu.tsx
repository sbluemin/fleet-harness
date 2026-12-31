import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { taskforceRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

import { isMachineOff } from "../../../../core/client/src/integration/fleet-machines.js";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { useOptionalScreenRuntime } from "../../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { requestCommodoreDelete } from "../../../commodore/client/commodore-delete-modal.js";
import { taskforceT } from "../../../commodore/client/taskforce/i18n.js";
import { requestTaskforceCreate, requestTaskforceDelete } from "../../../commodore/client/taskforce/taskforce.js";
import { TheaterContributionMenuItems } from "../../../commodore/client/theaters/theater-contributions.js";
import { CommodoreDesktopItem } from "./commodore-desktop.js";
import { MenuItem, SectionMenu } from "./commodore-sidebar-sections.js";
import { FolderIcon, PencilIcon, TaskforceIcon, TrashIcon } from "./sidebar-menu-icons.js";

/** 메뉴를 연 줄. */
export interface SidebarRowTarget {
  readonly kind: "commodore" | "taskforce";
  readonly id: string;
  readonly name: string;
  /** 그 줄이 사는 머신. 메뉴의 명령은 여기로 간다. */
  readonly server: ServerStore | null;
}

/** 메뉴가 닫힌 뒤 사이드바가 이어서 여는 것. */
export interface SidebarRowActions {
  readonly onEditSettings: (target: SidebarRowTarget) => void;
  readonly onAddTheater: (target: SidebarRowTarget) => void;
}

/** 줄이 사는 머신에 지금 명령을 보낼 수 없는가. 머신을 모르는 줄은 명령을 보내지 않는다. */
function useMachineAway(server: ServerStore | null): boolean {
  const inScreen = useOptionalScreenRuntime() !== null;
  const subscribe = useCallback((listener: () => void) => server ? server.subscribeStatus(listener) : () => undefined, [server]);
  const read = useCallback(() => server ? isMachineOff(server) : inScreen, [server, inScreen]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * 사령관·단체방 줄의 우클릭 메뉴. 어느 머신의 줄이든, 무엇을 열어 두었든 항목은 같다.
 * 그 머신에 물어야 하는 항목은 머신이 꺼졌거나 끊긴 동안 자리를 지킨 채 눌리지 않고, 까닭을 툴팁으로 말한다.
 */
export function SidebarRowMenu({ target, actions, placement, anchor, focusFirst = false, opener, onClose }: {
  readonly target: SidebarRowTarget;
  readonly actions: SidebarRowActions;
  /** 섹션 이동. 함대의 배치와 콘솔 하나의 배치가 저장하는 곳이 다르다. */
  readonly placement: ReactNode;
  readonly anchor: DOMRect;
  readonly focusFirst?: boolean | undefined;
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
}) {
  const t = useT();
  const tf = taskforceT(useConsoleLocale());
  const { kind, id, name, server } = target;
  const onMachine = useMachineAway(server) ? { disabled: true, title: t("sidebar.commodore.machineAway") } : {};
  const pick = (action: () => void) => () => { onClose(); action(); };
  return <SectionMenu anchor={anchor} focusFirst={focusFirst} opener={opener} label={t("sidebar.commodoreSection.actions", { name })} onClose={onClose}>
    <CommodoreDesktopItem connectionId={server?.id ?? null} commodoreId={kind === "taskforce" ? taskforceRowId(id) : id} onClose={onClose} />
    {placement}
    <div className="theater-menu-divider" role="separator" />
    {kind === "taskforce"
      ? <MenuItem icon={<TrashIcon />} danger {...onMachine} onClick={pick(() => requestTaskforceDelete(id, { name, server }))}>{tf("taskforce.delete")}</MenuItem>
      : <>
        <MenuItem icon={<PencilIcon />} {...onMachine} onClick={pick(() => actions.onEditSettings(target))}>{t("sidebar.commodore.settings")}</MenuItem>
        <div className="theater-menu-divider" role="separator" />
        <MenuItem icon={<TaskforceIcon />} onClick={pick(() => requestTaskforceCreate({ preselected: id, server }))}>{tf("taskforce.fromCommodore")}</MenuItem>
        <MenuItem icon={<FolderIcon />} {...onMachine} onClick={pick(() => actions.onAddTheater(target))}>{t("sidebar.commodore.addTheater")}</MenuItem>
        <TheaterContributionMenuItems theater={{ id, label: name }} onClose={onClose} />
        <div className="theater-menu-divider" role="separator" />
        <MenuItem icon={<TrashIcon />} danger {...onMachine} onClick={pick(() => requestCommodoreDelete(id, opener, server))}>{t("sidebar.commodore.delete")}</MenuItem>
      </>}
  </SectionMenu>;
}
