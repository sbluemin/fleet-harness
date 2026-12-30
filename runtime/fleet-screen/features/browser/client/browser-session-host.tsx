import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import * as React from "react";

import { Toast } from "../../../core/client/src/chrome/components/toast.js";
import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { subscribeLiveConsoleChannel } from "../../../core/client/src/integration/objective-records-sse.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import { getFleetMachines, onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { publishBrowserEngine, readBrowserEngineBody, useBrowserPluginAttach, watchBrowserEngine, type BrowserExecutionHost } from "./browser-engine.js";
import { usePageAttachmentReceiver } from "./browser-page-slot.js";
import { useBrowserShortcutsSync } from "./browser-shortcuts-sync.js";
import { getT } from "./i18n.js";

export interface BrowserClientServices {
  readonly pushComposerInbox: (objectiveId: string, entry: { readonly files: readonly File[] }, server: ServerStore) => void;
}

const subscribeOpenObjective = (listener: () => void): (() => void) =>
  onEveryMachine((server) => subscribeServerConsoleState(server, listener));
const openObjectiveMachine = (): ServerStore | null =>
  getFleetMachines().find((server) => getServerConsoleState(server).activeObjectiveId !== null) ?? null;

/** 지금 열린 목표 대화 — 첨부가 향하는 곳. 열린 목표는 함대에 하나다. */
function useOpenObjective(): { readonly objectiveId: string; readonly server: ServerStore } | null {
  const server = React.useSyncExternalStore(subscribeOpenObjective, openObjectiveMachine, () => null);
  const objectiveId = React.useSyncExternalStore(
    subscribeOpenObjective,
    () => { const machine = openObjectiveMachine(); return machine && getServerConsoleState(machine).activeObjectiveId; },
    () => null,
  );
  return React.useMemo(() => server && objectiveId ? { objectiveId, server } : null, [objectiveId, server]);
}

/**
 * Session 브라우저가 쓰는 Console 전역 호스트(계약 6.4).
 * - 네이티브 뷰가 포커스를 가져도 단축키가 따라가게 `pages.setForwardedShortcuts`에 동기화한다.
 * - 엔진 가용성을 지구본에 알린다.
 * - 런타임 크롬이 `pages.onAttachment`로 넘긴 스크린샷·주석 이미지를 지금 보는 대화의 입력창으로 올린다.
 */
export function BrowserSessionHost({ language, services }: {
  readonly language: ConsoleLocale | undefined;
  readonly services: BrowserClientServices;
}) {
  const pages = useOptionalScreenSlots()?.pages ?? null;
  useBrowserShortcutsSync(pages !== null);
  useBrowserAvailabilityWatch();
  const t = getT(language);
  const attach = useOpenObjective();
  const pluginAttach = useBrowserPluginAttach();
  const { pushComposerInbox } = services;
  const [notice, setNotice] = React.useState<string | null>(null);

  usePageAttachmentReceiver(pages, (file) => {
    // 컴포저에 칩이 서는 것이 곧 결과다 — 안내 문구를 따로 띄우지 않는다.
    if (pluginAttach) {
      pluginAttach([file]);
      return true;
    }
    if (attach) {
      pushComposerInbox(attach.objectiveId, { files: [file] }, attach.server);
      return true;
    }
    setNotice(t("terminal.browser.attachFailed"));
    return false;
  });

  React.useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  return (
    <PopupPortal
      open={notice !== null}
      mode="passive"
      interactive
      onPassiveEscape={() => setNotice(null)}
    >
      <div className="app-toast-host">
        <Toast open={notice !== null} tone="info" title={notice ?? ""} onDismiss={() => setNotice(null)} />
      </div>
    </PopupPortal>
  );
}

function publishAvailability(payload: unknown, server: ServerStore): void {
  if (!payload || typeof payload !== "object") return;
  const next = readBrowserEngineBody(payload as { available?: unknown; surfaceMode?: unknown; executionHost?: Partial<BrowserExecutionHost> | null }, server);
  if (next) publishBrowserEngine(next, server);
}

function useBrowserAvailabilityWatch(): void {
  React.useEffect(() => {
    const offs = [
      watchBrowserEngine(),
      subscribeLiveConsoleChannel("browser:state", publishAvailability),
      subscribeLiveConsoleChannel("browser:availability", publishAvailability),
    ];
    return () => { for (const off of offs) off(); };
  }, []);
}
