import { serverOfCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { GLOBAL_PLUGINS_STAGE_ID } from "../../../../features/commodore/client/commodore-plugins.js";
import { startConsoleUse } from "../../../../features/console-use/client/index.js";
import { MODELS_STAGE_ID } from "../../../../features/models/client/models-page-nav.js";
import { getDisplaySettingsStoreState } from "../../../../features/settings/client/global-settings-store.js";
import { isStageViewOpen } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import type { ScreenSlots } from "../../../../slots/index.js";
import type { WindowState } from "../app/window-state.js";
import { getT, resolveDeviceLocale } from "../i18n/index.js";
import { getFleetLead, getFleetMachines, subscribeFleet } from "../runtime/fleet.js";
import { getChosenMachine } from "../runtime/machine-choice.js";
import { machineLabelOf } from "../runtime/machine-label.js";
import { offerConsoleWindow, subscribeServerConsoleChannel, subscribeServerConsoleOpen } from "./objective-records-sse.js";
import { registerServerBootHook } from "../runtime/server-boot.js";
import type { ServerStore } from "../runtime/server-store.js";

/**
 * 제독과 사령관이 이 콘솔 창을 쓸 수 있게 낸다. 집 콘솔에만 내고, 액세스 링크로 다른 함대를 보는 동안에는 거둔다.
 * 데스크톱에서는 한 창이 퀵 입력과 콘솔을 오간다. 콘솔로 서 있을 때만 보이는 창으로 친다.
 */
export function bindConsoleUse(slots: ScreenSlots, windowState: WindowState | null): () => void {
  const label = (server: ServerStore | null) => server && getFleetMachines().length > 1 ? machineLabelOf(server) : null;
  return registerServerBootHook("console-use", (home) => home.kind !== "home" ? () => undefined : startConsoleUse({
    screen: document,
    standing: {
      get: () => getFleetLead() !== home ? "elsewhere" : !windowState || windowState.store.get().form === "chat" ? "console" : "away",
      subscribe(listener) {
        const offs = [subscribeFleet(listener), ...(windowState ? [windowState.store.subscribe(listener)] : [])];
        return () => { for (const off of offs) off(); };
      },
    },
    popups: slots.popups.root,
    home: {
      request: (path, init) => home.request(path, init),
      on: (event, listener) => subscribeServerConsoleChannel(home, event, listener),
      onOpen: (listener) => subscribeServerConsoleOpen(home, listener),
      offer: (report) => offerConsoleWindow(home, report),
    },
    ...(slots.shell.window?.reveal ? { reveal: () => slots.shell.window!.reveal!() } : {}),
    machines: ({ commodoreId }) => ({
      callerMachine: label(commodoreId === null ? getFleetLead() : serverOfCommodore(commodoreId)),
      chosenMachine: isStageViewOpen(MODELS_STAGE_ID) || isStageViewOpen(GLOBAL_PLUGINS_STAGE_ID) ? label(getChosenMachine()) : null,
    }),
    words: ({ commodoreId, name }) => {
      const t = getT(resolveDeviceLocale(getDisplaySettingsStoreState().state?.language));
      const shown = commodoreId === null ? t("mobile.admiral") : name;
      return { name: shown, using: t("chrome.consoleUse.using", { name: shown }), stop: t("chrome.consoleUse.stop") };
    },
  }));
}
