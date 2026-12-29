import { useContext, useEffect, useMemo, useState } from "react";
import { getT, useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { useBrowserEngine } from "../../browser/client/browser-engine.js";
import { useCommodoreBrowserTabs, type CommodoreBrowserTab } from "../../browser/client/browser-surface.js";
import { openFleetChromeSettings, readFleetChromeAvailability, type FleetChromeAvailability } from "../../browser/client/fleet-chrome-recovery.js";
import { composerT } from "../../execution/client/composer-primitives/messages.js";
import { ConversationStageComposerContext } from "../../workbench/client/conversation/conversation-composer-focus.js";
import { getT as getBrowserT } from "../../browser/client/i18n.js";
import { computerUseNotice, useComputerUseStatus, type ComputerUseReadStatus } from "../../computer-use/client/use-computer-use-status.js";

export interface ComposerTool {
  readonly disabledReason: string | null;
}

export type ComposerBrowserTab = CommodoreBrowserTab;

/**
 * 플릿 크롬 줄. 끊겼거나 아직 연결하지 않았으면 `disabledReason` 이 사유를 말하고, 줄을 고르면 칩 대신 `openSettings` 가
 * 설정 → 브라우저를 연다. 이 Console 에 플릿 크롬 경로가 없으면(`unavailable`) 줄을 세우지 않는다.
 */
export interface ComposerChromeTool extends ComposerTool {
  readonly connected: boolean;
  readonly availability: FleetChromeAvailability;
  readonly openSettings: () => void;
}

export interface ComposerTools {
  readonly browser: ComposerTool;
  readonly chrome: ComposerChromeTool;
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
  const serverId = server?.id ?? null;
  const conversationId = useContext(ConversationStageComposerContext);
  const [chromeState, setChromeState] = useState<{ readonly serverId: string | null; readonly availability: FleetChromeAvailability }>({ serverId: null, availability: "unavailable" });

  useEffect(() => {
    if (!ready || !server || serverId === null) {
      setChromeState((prev) => (prev.serverId === null && prev.availability === "unavailable" ? prev : { serverId: null, availability: "unavailable" }));
      return;
    }
    let cancelled = false;
    setChromeState((prev) => (prev.serverId === serverId ? prev : { serverId, availability: "unavailable" }));
    void readFleetChromeAvailability(server).then((availability) => {
      if (!cancelled) setChromeState({ serverId, availability });
    });
    return () => { cancelled = true; };
  }, [ready, server, serverId]);

  const chromeAvailability: FleetChromeAvailability = ready && chromeState.serverId === serverId ? chromeState.availability : "unavailable";
  const ct = composerT(locale);
  const chromeReason = chromeAvailability === "disconnected" ? ct("composer.deck.chromeDisconnected")
    : chromeAvailability === "notConnected" ? ct("composer.deck.chromeNotConnected")
      : null;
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
    chrome: {
      connected: chromeAvailability === "connected",
      availability: chromeAvailability,
      disabledReason: chromeReason,
      openSettings: () => openFleetChromeSettings(conversationId),
    },
    computer: { disabledReason: computerReason },
    tabs: tabs ?? [],
  }), [browserReason, chromeAvailability, chromeReason, conversationId, computerReason, tabs]);
}

/** `@` 덱에서 플릿 크롬 설정 바로가기를 고르면 칩을 넣지 않고 `@검색어`를 걷어 덱을 닫은 뒤 설정 → 브라우저를 연다. */
export function withChromeShortcutDismiss(tools: ComposerTools, dismiss: () => void): ComposerTools {
  const openSettings = tools.chrome.openSettings;
  return {
    ...tools,
    chrome: {
      ...tools.chrome,
      openSettings: () => {
        dismiss();
        openSettings();
      },
    },
  };
}
