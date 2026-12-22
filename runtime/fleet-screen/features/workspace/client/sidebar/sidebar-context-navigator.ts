import type { WorldForegroundContext } from "../../../the-world/shared/world-types.js";

export type SidebarScreenContext = WorldForegroundContext;

export interface SidebarWorldPort {
  readonly getContext: () => SidebarScreenContext;
  readonly suspend: () => void;
  readonly focusCommodore: (commodoreId: string) => void;
  readonly focusObjective: (commodoreId: string, objectiveId: string) => void;
  readonly openTaskforce: (taskforceId: string) => void;
  readonly openAdmiral?: () => void;
}

export interface SidebarContextNavigatorDeps {
  readonly theWorld: SidebarWorldPort;
  readonly openCommodoreInConsole: (
    commodoreId: string,
    returnFocus: HTMLElement | null,
    wasOverlayOpen: boolean,
  ) => void;
  readonly reselectCommodoreInConsole: (commodoreId: string) => void;
  readonly syncCommodoreInWorld: (commodoreId: string) => void;
  readonly openObjectiveInConsole: (commodoreId: string, objectiveId: string) => void;
  readonly openTaskforceInConsole: (taskforceId: string) => void;
  readonly syncTaskforceInWorld?: (taskforceId: string) => void;
  readonly openAdmiralInConsole?: () => void;
  readonly syncAdmiralInWorld?: () => void;
  readonly closeStageView: () => void;
}

export interface SidebarContextActions {
  readonly openCommodore: (
    commodoreId: string,
    returnFocus: HTMLElement | null,
    wasOverlayOpen: boolean,
  ) => void;
  readonly reselectCommodore: (commodoreId: string) => void;
  readonly openObjective: (commodoreId: string, objectiveId: string, worldObjectiveId?: string) => void;
  readonly openTaskforce: (taskforceId: string) => void;
  readonly openAdmiral: () => void;
  readonly openConsoleSurface: (openSurface: () => void, toggleInConsole?: () => void) => void;
}

/**
 * 좌측 사이드바 단일 컨텍스트 디스패처.
 *
 * 현재 화면 포그라운드 컨텍스트(`"console"` | `"world"`)에 따라 핸들러 테이블을 선택해
 * 컴포넌트 곳곳의 산발적 `if (theWorld.isActive())` 분기를 제거한다.
 */
export function createSidebarContextNavigator(deps: SidebarContextNavigatorDeps): SidebarContextActions {
  const byContext: Readonly<Record<SidebarScreenContext, SidebarContextActions>> = {
    console: {
      openCommodore: (commodoreId, returnFocus, wasOverlayOpen) => {
        deps.openCommodoreInConsole(commodoreId, returnFocus, wasOverlayOpen);
      },
      reselectCommodore: (commodoreId) => {
        deps.reselectCommodoreInConsole(commodoreId);
      },
      openObjective: (commodoreId, objectiveId) => {
        deps.openObjectiveInConsole(commodoreId, objectiveId);
      },
      openTaskforce: (taskforceId) => {
        deps.closeStageView();
        deps.openTaskforceInConsole(taskforceId);
      },
      openAdmiral: () => {
        deps.closeStageView();
        deps.openAdmiralInConsole?.();
      },
      openConsoleSurface: (openSurface, toggleInConsole) => {
        (toggleInConsole ?? openSurface)();
      },
    },
    world: {
      openCommodore: (commodoreId) => {
        deps.syncCommodoreInWorld(commodoreId);
        deps.theWorld.focusCommodore(commodoreId);
      },
      reselectCommodore: (commodoreId) => {
        deps.theWorld.focusCommodore(commodoreId);
      },
      openObjective: (commodoreId, objectiveId, worldObjectiveId) => {
        deps.openObjectiveInConsole(commodoreId, objectiveId);
        deps.theWorld.focusObjective(commodoreId, worldObjectiveId ?? objectiveId);
      },
      openTaskforce: (taskforceId) => {
        deps.closeStageView();
        (deps.syncTaskforceInWorld ?? deps.openTaskforceInConsole)(taskforceId);
        deps.theWorld.openTaskforce(taskforceId);
      },
      openAdmiral: () => {
        deps.closeStageView();
        if (deps.theWorld.openAdmiral) {
          (deps.syncAdmiralInWorld ?? deps.openAdmiralInConsole)?.();
          deps.theWorld.openAdmiral();
          return;
        }
        deps.theWorld.suspend();
        deps.openAdmiralInConsole?.();
      },
      openConsoleSurface: (openSurface) => {
        deps.theWorld.suspend();
        openSurface();
      },
    },
  };

  const resolve = (): SidebarContextActions => byContext[deps.theWorld.getContext()];

  return {
    openCommodore: (commodoreId, returnFocus, wasOverlayOpen) =>
      resolve().openCommodore(commodoreId, returnFocus, wasOverlayOpen),
    reselectCommodore: (commodoreId) => resolve().reselectCommodore(commodoreId),
    openObjective: (commodoreId, objectiveId, worldObjectiveId) =>
      resolve().openObjective(commodoreId, objectiveId, worldObjectiveId),
    openTaskforce: (taskforceId) => resolve().openTaskforce(taskforceId),
    openAdmiral: () => resolve().openAdmiral(),
    openConsoleSurface: (openSurface, toggleInConsole) =>
      resolve().openConsoleSurface(openSurface, toggleInConsole),
  };
}

/** 사이드바 지휘관 행 클릭을 현재 화면 컨텍스트(`"console"` | `"world"`) 맵으로 디스패치한다. */
export function dispatchSidebarObjectiveSelection(
  theWorld: Pick<SidebarWorldPort, "getContext" | "focusObjective">,
  commodoreId: string,
  objectiveId: string,
  openInConsole: (commodoreId: string, objectiveId: string) => void,
): void {
  const byContext: Readonly<Record<SidebarScreenContext, () => void>> = {
    console: () => {
      openInConsole(commodoreId, objectiveId);
    },
    world: () => {
      openInConsole(commodoreId, objectiveId);
      theWorld.focusObjective(commodoreId, objectiveId);
    },
  };
  byContext[theWorld.getContext()]();
}
