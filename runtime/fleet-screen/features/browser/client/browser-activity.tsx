import { useEffect, useState } from "react";

import { getT as getBrowserT } from "./i18n.js";
import { useBrowserEngine } from "./browser-engine.js";
import {
  extendBrowserHandoff,
  openBrowserHandoffTab,
  openBrowserPane,
  returnBrowserHandoff,
  useBrowserClosedTabs,
  useBrowserDriving,
  useBrowserHandoffs,
  useBrowserSurface,
  useBrowserTabCount,
  type BrowserHandoffItem,
} from "./browser-surface.js";
import { useBrowserChatPreview, useManagedDesktopConnection, useObjectiveUse } from "../../computer-use/client/computer-screen-share.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";

function formatHandoffCountdown(expiresAt: number, now: number): { readonly text: string; readonly low: boolean } {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1_000));
  const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return { text, low: seconds <= 30 };
}

function BrowserHandoffCard({
  handoff,
  canOpen,
  surfaceOpen,
  t,
}: {
  readonly handoff: BrowserHandoffItem;
  readonly canOpen: boolean;
  readonly surfaceOpen: boolean;
  readonly t: ReturnType<typeof getBrowserT>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const hasTimer = handoff.expiresAt !== undefined;

  useEffect(() => {
    if (!hasTimer) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasTimer]);

  const countdown = handoff.expiresAt !== undefined ? formatHandoffCountdown(handoff.expiresAt, now) : null;
  const tabLabel = handoff.tabTitle
    ? (handoff.tabDisambiguator !== undefined
        ? `${handoff.tabTitle} · ${t("terminal.browser.handoff.tabDisambiguator", { n: handoff.tabDisambiguator })}`
        : handoff.tabTitle)
    : null;
  const showDifferentTabAction = canOpen && Boolean(handoff.tabId) && (!surfaceOpen || handoff.isDifferentTab);
  const scopeText = handoff.sameSiteOtherTabCount <= 0 || handoff.sameSiteCountSource === null
    ? null
    : handoff.sameSiteCountSource === "site"
      ? (handoff.sameSiteOtherTabCount === 1
          ? t("terminal.browser.handoff.sameSiteScopeOne")
          : t("terminal.browser.handoff.sameSiteScope", { count: handoff.sameSiteOtherTabCount }))
      : (handoff.sameSiteOtherTabCount === 1
          ? t("terminal.browser.handoff.sameOriginScopeOne")
          : t("terminal.browser.handoff.sameOriginScope", { count: handoff.sameSiteOtherTabCount }));
  const metaParts = [
    handoff.actor || handoff.spaceLabel,
    tabLabel,
    surfaceOpen && handoff.isDifferentTab ? t("terminal.browser.handoff.differentTab") : null,
  ].filter(Boolean);

  return (
    <div className={`agent-chat-browser-handoff${countdown?.low ? " is-low" : ""}`} role="status">
      <div className="agent-chat-browser-handoff-head">
        <span className="agent-chat-browser-handoff-badge">{t("terminal.browser.handoff.badge")}</span>
        {metaParts.length > 0 ? (
          <span className="agent-chat-browser-handoff-meta">{metaParts.join(" · ")}</span>
        ) : null}
        {countdown ? (
          <span className={`agent-chat-browser-handoff-time num${countdown.low ? " is-low" : ""}`}>
            {t("terminal.browser.handoff.remaining", { time: countdown.text })}
          </span>
        ) : null}
      </div>
      <p className="agent-chat-browser-handoff-reason">{handoff.reason}</p>
      {scopeText ? (
        <p className="agent-chat-browser-handoff-scope" role="note">{scopeText}</p>
      ) : null}
      <div className="agent-chat-browser-handoff-actions">
        {showDifferentTabAction ? (
          <button
            type="button"
            className="agent-chat-browser-handoff-btn is-open"
            onClick={() => { void openBrowserHandoffTab(handoff.spaceId, handoff.tabId); }}
          >
            {t("terminal.browser.handoff.viewRequestedTab")}
          </button>
        ) : null}
        {hasTimer ? (
          <button
            type="button"
            className="agent-chat-browser-handoff-btn"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void extendBrowserHandoff(handoff.spaceId).finally(() => setBusy(false));
            }}
          >
            {t("terminal.browser.handoff.extend")}
          </button>
        ) : null}
        <button
          type="button"
          className="agent-chat-browser-handoff-btn is-primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void returnBrowserHandoff(handoff.spaceId, "completed").finally(() => setBusy(false));
          }}
        >
          {t("terminal.browser.handoff.returnCompleted")}
        </button>
        <button
          type="button"
          className="agent-chat-browser-handoff-btn"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void returnBrowserHandoff(handoff.spaceId, "incomplete").finally(() => setBusy(false));
          }}
        >
          {t("terminal.browser.handoff.returnIncomplete")}
        </button>
      </div>
    </div>
  );
}

/**
 * 대화 타임라인의 플릿 브라우저 사건 줄.
 *
 * 칸이 열려 있으면 무엇을 하는지 한 줄로 말하고(에이전트가 쓰는 동안은 그 사실이 먼저다), 칸이 닫히면 마지막 탭 수와
 * 「다시 열기」를 남긴다. 사건마다 줄을 쌓지 않는다 — 지금 상태 하나가 한 줄이고, 다시 열면 닫힘 줄은 사라진다.
 * 그래서 연속으로 여닫아도 타임라인이 도배되지 않는다.
 * C1: 사람 조치가 필요한 핸드오프가 열려 있으면 즉시 고대비 액션 카드로 승격해 보여 준다.
 */
export function BrowserActivityLines({ objectiveId }: { readonly objectiveId: string }) {
  const t = getBrowserT(useConsoleLocale());
  const engine = useBrowserEngine();
  const surface = useBrowserSurface();
  const driving = useBrowserDriving();
  const tabs = useBrowserTabCount();
  const closedTabs = useBrowserClosedTabs();
  const handoffs = useBrowserHandoffs();
  const state = useConsoleState();
  const agentUsing = useObjectiveUse(objectiveId).browser;
  const hasNativePages = useOptionalScreenSlots()?.pages != null;
  const viewer = !hasNativePages || engine?.surfaceMode === "viewer";
  const streamedShell = viewer || engine?.surfaceMode === "remote";
  const engineMissing = !streamedShell && engine !== null && !engine.available;
  const canLaunch = hasNativePages && !engineMissing;
  const managed = useManagedDesktopConnection();
  const preview = useBrowserChatPreview(managed && !streamedShell && hasNativePages ? objectiveId : null);

  const objectiveCommodoreId =
    state.objectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
    ?? state.nestedObjectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
    ?? null;
  const activeHandoff = objectiveCommodoreId
    ? (handoffs.find((item) => item.commodoreId === objectiveCommodoreId) ?? null)
    : (handoffs.find((item) => item.commodoreId === null) ?? handoffs[0] ?? null);

  if (activeHandoff) {
    return <BrowserHandoffCard handoff={activeHandoff} canOpen={canLaunch} surfaceOpen={surface !== null} t={t} />;
  }

  // 대상은 이미 카드 또는 도킹한 실제 탭으로 보인다. 사람 조치가 필요한 핸드오프만 위에서 남긴다.
  if (preview) return null;

  const openAction = () => {
    openBrowserPane();
  };
  // 에이전트가 이 대화의 세션으로 쓰는 중이거나, 전역 브라우저가 구동 중이면 그 사실이 먼저다.
  // 칸이 닫혀 있어도 에이전트가 쓰는 동안은 이 줄이 남는다 — 보기로 다시 열 수 있다.
  const live = driving || agentUsing;
  if (surface !== null || live) {
    const label = live
      ? t("terminal.browser.activity.agentUsing", { count: tabs })
      : t("terminal.browser.activity.open", { count: tabs });
    const canOpen = canLaunch && (streamedShell || surface === null || surface.mode === "window");
    return (
      <div className="agent-chat-browser-line is-live">
        <span className="agent-chat-browser-dot" aria-hidden="true" />
        <span className="agent-chat-browser-text">{label}</span>
        {canOpen ? (
          <button
            type="button"
            className="agent-chat-browser-action"
            onClick={openAction}
          >
            {t(surface?.mode === "window" ? "terminal.browser.activity.focus" : "terminal.browser.activity.view")}
          </button>
        ) : null}
      </div>
    );
  }
  // 닫힘 줄은 이 화면에서 브라우저를 한 번 연 뒤에만 선다 — 한 번도 연 적 없는 화면에 "닫힘"을 말하지 않는다.
  if (closedTabs !== null && closedTabs > 0) {
    return (
      <div className="agent-chat-browser-line">
        <span className="agent-chat-browser-text">{t("terminal.browser.activity.closed", { count: closedTabs })}</span>
        {canLaunch ? (
          <button type="button" className="agent-chat-browser-action" onClick={openAction}>
            {t("terminal.browser.activity.reopen")}
          </button>
        ) : null}
      </div>
    );
  }
  return null;
}
