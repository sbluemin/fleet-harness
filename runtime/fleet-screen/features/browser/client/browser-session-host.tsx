import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import * as React from "react";

import { Toast } from "../../../core/client/src/chrome/components/toast.js";
import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { subscribeConsoleChannel } from "../../../core/client/src/integration/objective-records-sse.js";
import { getState, subscribe } from "../../../core/client/src/integration/store.js";
import { publishBrowserEngine, readBrowserEngineBody, useBrowserPluginAttach, watchBrowserEngine, type BrowserExecutionHost } from "./browser-engine.js";
import { usePageAttachmentReceiver } from "./browser-page-slot.js";
import { useBrowserShortcutsSync } from "./browser-shortcuts-sync.js";
import { resolveActiveBrowserPageSurface } from "./browser-surface.js";
import { getT } from "./i18n.js";

export interface BrowserClientServices {
  readonly pushComposerInbox: (objectiveId: string, entry: { readonly files: readonly File[] }) => void;
}

/** 지금 보는 대화(활성 Objective) — 첨부가 향하는 곳. 모든 Objective 은 채팅이다. */
function useActiveAttachTarget(): { readonly objectiveId: string } | null {
  const key = React.useSyncExternalStore(subscribe, () => {
    const state = getState();
    return state.activeObjectiveId ?? "";
  }, () => "");
  return React.useMemo(() => key === "" ? null : { objectiveId: key }, [key]);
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
  const surface = resolveActiveBrowserPageSurface();
  useBrowserShortcutsSync(pages !== null);
  useBrowserAvailabilityWatch();
  const t = getT(language);
  const attach = useActiveAttachTarget();
  const pluginAttach = useBrowserPluginAttach();
  const { pushComposerInbox } = services;
  const [notice, setNotice] = React.useState<string | null>(null);

  usePageAttachmentReceiver(pages, surface, (file) => {
    // 컴포저에 칩이 서는 것이 곧 결과다 — 안내 문구를 따로 띄우지 않는다.
    if (attach) {
      pushComposerInbox(attach.objectiveId, { files: [file] });
      return true;
    }
    if (pluginAttach) {
      pluginAttach([file]);
      return true;
    }
    setNotice(t("terminal.browser.requestFailed"));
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

function publishAvailability(payload: unknown): void {
  if (!payload || typeof payload !== "object") return;
  const next = readBrowserEngineBody(payload as { available?: unknown; surfaceMode?: unknown; executionHost?: Partial<BrowserExecutionHost> | null });
  if (next) publishBrowserEngine(next);
}

function useBrowserAvailabilityWatch(): void {
  React.useEffect(() => {
    const stopPoll = watchBrowserEngine();
    const unsubscribeState = subscribeConsoleChannel("browser:state", publishAvailability);
    const unsubscribeAvailability = subscribeConsoleChannel("browser:availability", publishAvailability);
    return () => { stopPoll(); unsubscribeState(); unsubscribeAvailability(); };
  }, []);
}
