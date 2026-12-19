import { useEffect, useState } from "react";

import { getT as getBrowserT } from "./i18n.js";
import { useBrowserEngine } from "./browser-engine.js";
import {
  extendBrowserHandoff,
  openBrowserHandoffTab,
  returnBrowserHandoff,
  useBrowserHandoffs,
  useBrowserSurface,
  type BrowserHandoffItem,
} from "./browser-surface.js";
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
  const expiresAt = handoff.expiresAt;
  const hasTimer = expiresAt !== undefined;

  useEffect(() => {
    if (expiresAt === undefined) return;
    let timer: number | null = null;
    const stop = (): void => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const sync = (): void => {
      const current = Date.now();
      setNow(current);
      if (current >= expiresAt || document.visibilityState === "hidden") {
        stop();
        return;
      }
      if (timer === null) {
        timer = window.setInterval(() => {
          const next = Date.now();
          setNow(next);
          if (next >= expiresAt) stop();
        }, 1_000);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [expiresAt]);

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
 * 대화 타임라인의 플릿 브라우저 핸드오프 카드.
 *
 * 사람 조치가 필요한 핸드오프가 열려 있을 때만 고대비 액션 카드로 보여 주고, 그 외에는 아무것도 그리지 않는다.
 */
export function BrowserActivityLines({ objectiveId }: { readonly objectiveId: string }) {
  const t = getBrowserT(useConsoleLocale());
  const engine = useBrowserEngine();
  const surface = useBrowserSurface();
  const handoffs = useBrowserHandoffs();
  const state = useConsoleState();
  const hasNativePages = useOptionalScreenSlots()?.pages != null;
  const viewer = !hasNativePages || engine?.surfaceMode === "viewer";
  const streamedShell = viewer || engine?.surfaceMode === "remote";
  const engineMissing = !streamedShell && engine !== null && !engine.available;
  const canLaunch = hasNativePages && !engineMissing;

  const objectiveCommodoreId =
    state.objectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
    ?? state.nestedObjectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
    ?? null;
  const activeHandoff = objectiveCommodoreId
    ? (handoffs.find((item) => item.commodoreId === objectiveCommodoreId) ?? null)
    : (handoffs.find((item) => item.commodoreId === null) ?? handoffs[0] ?? null);

  if (!activeHandoff) return null;
  return <BrowserHandoffCard handoff={activeHandoff} canOpen={canLaunch} surfaceOpen={surface !== null} t={t} />;
}
