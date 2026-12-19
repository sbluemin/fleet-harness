import { useMemo } from "react";
import { getT, useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { useBrowserEngine } from "../../browser/client/browser-engine.js";
import { useCommodoreBrowserTabs, type CommodoreBrowserTab } from "../../browser/client/browser-surface.js";
import { getT as getBrowserT } from "../../browser/client/i18n.js";
import { computerUseNotice, useComputerUseStatus, type ComputerUseReadStatus } from "../../computer-use/client/use-computer-use-status.js";

export interface ComposerTool {
  readonly disabledReason: string | null;
}

export type ComposerBrowserTab = CommodoreBrowserTab;

export interface ComposerTools {
  readonly browser: ComposerTool;
  readonly computer: ComposerTool;
  readonly tabs: readonly ComposerBrowserTab[];
}

function computerDisabledReason(status: ComputerUseReadStatus, t: ReturnType<typeof getT>): string | null {
  const key = computerUseNotice(status);
  if (key === "remote") return t("settings.computerUse.remoteStatus");
  if (typeof status === "object") {
    if (!status.enabled && status.supported && status.helperAvailable) return t("settings.computerUse.off");
    if (key === "selfCheckFailed" && status.os === "win32") return t("settings.computerUse.selfCheckFailedWindows");
    if (key === "permissionAccessibility" || key === "permissionScreenRecording" || key === "permissionsBoth") {
      return t(`settings.computerUse.${key}`, { app: status.permissionHolder ?? "Fleet Console" });
    }
    if (!key && status.os !== "win32" && status.missingPermissions?.length !== 0) return t("settings.computerUse.permissionsUnknown");
  }
  return key ? t(`settings.computerUse.${key}`) : null;
}

/** 대화가 소유한 공간만 조회한다. 메뉴를 여는 것만으로 창을 열거나 권한을 요청하지 않는다. */
export function useComposerTools(commodoreId: string | null | undefined, active: boolean): ComposerTools {
  const locale = useConsoleLocale();
  const t = getT(locale);
  const browserT = getBrowserT(locale);
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const connection = useOptionalSlotValue(server?.connection.status ?? null, null);
  const engine = useBrowserEngine();
  const ready = active && !!commodoreId && connection === "open";
  const { status } = useComputerUseStatus(ready ? server : null, 5000);
  const unavailable = !commodoreId ? t("composer.tools.noOwner")
    : connection !== "open" ? t("settings.computerUse.connectionFailed") : null;
  const browserReason = unavailable ?? (!engine ? t("settings.computerUse.checking")
    : engine.available ? null
    : browserT(engine.executionHost.status === "manager_disconnected" ? "terminal.browser.managerDisconnected" : "terminal.browser.unmanaged"));
  const computerReason = unavailable ?? computerDisabledReason(status, t);
  const tabs = useCommodoreBrowserTabs(ready && !browserReason ? commodoreId : null, browserT("terminal.browser.preview.untitled"));
  return useMemo(() => ({
    browser: { disabledReason: browserReason },
    computer: { disabledReason: computerReason },
    tabs,
  }), [browserReason, computerReason, tabs]);
}
