import * as React from "react";
import { useLayoutEffect } from "react";
import { useAnchoredPopover } from "@fleet-console/ui/anchored-popover";
import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal, getOwnerWindow, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import {
  buildFleetBrowserDeepLink,
  DESKTOP_BROWSER_OPEN_PATH,
  parseFleetBrowserDeepLink,
} from "@fleet-console/protocol/desktop/browser-surface";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { ConversationScope } from "../../../../core/client/src/runtime/conversation-machine.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { useOptionalScreenSlots } from "../../../../core/client/src/runtime/screen-context.js";
import { browserHostReason, useBrowserEngine, type BrowserExecutionHost } from "../../../browser/client/browser-engine.js";
import {
  openBrowserWindow,
  useBrowserDriving,
  useBrowserSurface,
} from "../../../browser/client/browser-surface.js";
import { getT as getBrowserT } from "../../../browser/client/i18n.js";
import { CaptionBrowserUseGlyph } from "@fleet-console/ui/caption-actions";
import { drainResponse } from "../../../../connection/response-body.js";
import { getEngagedStageComposerConversationId, restoreStageComposerFocus } from "../conversation/conversation-composer-focus.js";
import "@fleet-console/ui/anchored-popover.css";
import "./browser-entry.css";

/** 도움말·원격 설정과 같은 공식 최신 Desktop 아티팩트 진입점. */
export const FLEET_DESKTOP_RELEASES_URL = "https://github.com/sbluemin/fleet-harness/releases/latest";

/** 사이드바의 플릿 브라우저 단추가 읽는 상태. */
interface BrowserEntryModel {
  /** 전체 이름(플릿 브라우저). */
  readonly title: string;
  /** 단추에 적는 짧은 이름. */
  readonly label: string;
  /** 한 줄 설명. 지금 상태, 또는 쓸 수 없는 까닭. */
  readonly detail: string;
  /** 독립 창으로 열려 있다(활성 하이라이트). */
  readonly open: boolean;
  /** 에이전트가 브라우저를 쓰는 중이다(오로라 점). */
  readonly driving: boolean;
  /** 이 화면에서 열 수 없다. 까닭은 `detail`이 말한다. */
  readonly unavailable: boolean;
  /** 비네이티브 화면(웹 등 `pages === null`)에서 누르면 Fleet Desktop 진입 경로 안내를 연다. */
  readonly desktopEntry: boolean;
  /** 현재 Console이 관리 Desktop과 연결되어 있는지(웹 진입 안내 문구 정밀화). */
  readonly executionStatus: BrowserExecutionHost["status"] | null;
  readonly toggle: () => void;
}

/**
 * 누르면 독립 창을 열거나 앞으로 부르고, 원격 Desktop에서는 보기·원격 셸을 연다.
 * 네이티브 페이지 슬롯이 없는 웹에서는 비활성으로 잠그지 않고 Fleet Desktop 진입 경로 안내를 연다.
 */
function useBrowserEntry(): BrowserEntryModel {
  const t = getBrowserT(useConsoleLocale());
  const server = useMachine();
  const engine = useBrowserEngine();
  const surface = useBrowserSurface();
  const driving = useBrowserDriving();
  const hasPageSlot = useOptionalScreenSlots()?.pages != null;
  const desktopEntry = !hasPageSlot;
  const viewer = engine?.surfaceMode === "viewer" || (engine === null && !hasPageSlot);
  const streamedShell = viewer || engine?.surfaceMode === "remote";
  const engineMissing = !streamedShell && engine !== null && !engine.available;
  const remoteOffline = engine?.surfaceMode === "remote" && !engine.available;
  const open = surface !== null;
  const unavailable = !desktopEntry && engineMissing;
  const hostReason = engine ? browserHostReason(engine.executionHost) : null;
  const detail = desktopEntry
    ? t("terminal.browser.desktopEntry.bubble")
    : viewer || remoteOffline
    ? t(!hasPageSlot ? "terminal.browser.desktopOnly" : hostReason !== null ? hostReason : open ? "terminal.browser.state.open" : "terminal.browser.state.viewer")
    : engineMissing
    ? t(engine.executionHost.machineOff ? "terminal.browser.machineOff" : hasPageSlot ? "terminal.browser.desktopMissing" : "terminal.browser.desktopOnly")
    : t(open ? "terminal.browser.state.window" : driving ? "terminal.browser.agentUsing" : "terminal.browser.state.closed");
  return {
    title: t("terminal.browser.title"),
    label: t("terminal.browser.chip"),
    detail,
    open,
    driving,
    unavailable,
    desktopEntry,
    executionStatus: engine?.executionHost.status ?? null,
    toggle: () => {
      if (desktopEntry || unavailable) return;
      openBrowserWindow(server);
    },
  };
}

const GUIDE_WIDTH_PX = 352;
const GUIDE_GAP_PX = 10;
const GUIDE_EDGE_PX = 8;

/**
 * 왼쪽 목록에서 「결정」 바로 아래에 서는 플릿 브라우저 단추. 열려 있으면 활성 하이라이트(aria-pressed)로 서고,
 * 에이전트가 쓰는 동안은 오로라 점이 말한다. 위치(열림)와 상태(에이전트) 두 채널을 한 색으로 합치지 않는다.
 * 웹(`desktopEntry`)에서는 눌러서 Fleet Desktop 진입 안내를 여닫는다(`aria-expanded`).
 * 목록에 서 있어도 지금 대화의 브라우저다. 다른 머신의 사령관과 이야기하는 동안은 그 머신의 것을 읽고 연다.
 */
export function BrowserSidebarEntry(props: BrowserSidebarEntryProps) {
  return <ConversationScope><BrowserEntryButton {...props} /></ConversationScope>;
}

interface BrowserSidebarEntryProps {
  readonly compact: boolean;
  /** 지금 보는 대화. 안내에서 앱을 열면 그 대화 곁에서 브라우저가 열린다. */
  readonly commodoreId: string | null;
  readonly objectiveId: string | null;
}

function BrowserEntryButton({ compact, commodoreId, objectiveId }: BrowserSidebarEntryProps) {
  const model = useBrowserEntry();
  const [open, setOpen] = React.useState(false);
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  /** 쓰던 입력창. 안내를 닫으면 커서를 거기로 되돌린다. */
  const composer = React.useRef<string | null>(null);
  const guide = open && model.desktopEntry;
  const { present, surfaceRef } = useAnchoredPopover({
    side: "right",
    active: guide && buttonRef.current ? { id: "browser", anchor: buttonRef.current, value: true } : null,
    onSuperseded: () => setOpen(false),
  });
  const shown = present !== null;
  const layerId = usePopupLayerId();
  const close = (): void => {
    const conversationId = composer.current;
    composer.current = null;
    setOpen(false);
    if (conversationId === null || !restoreStageComposerFocus(conversationId)) buttonRef.current?.focus({ preventScroll: true });
  };
  usePopupDismiss({
    open: guide, layerId, surfaceRef, anchorRefs: [buttonRef],
    onDismiss: (reason) => {
      if (reason === "escape") { close(); return; }
      composer.current = null;
      setOpen(false);
    },
  });
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const button = buttonRef.current;
    if (!shown || !surface || !button) return undefined;
    const place = (): void => {
      const area = getConsoleAreaRect(getOwnerWindow(button));
      const origin = getFixedOrigin(surface);
      const at = button.getBoundingClientRect();
      const edge = button.closest(".objective-records-side-bar")?.getBoundingClientRect().right ?? at.right;
      const width = Math.min(GUIDE_WIDTH_PX, area.width - GUIDE_EDGE_PX * 2);
      const top = Math.max(area.top + GUIDE_EDGE_PX, Math.min(at.top, area.bottom - GUIDE_EDGE_PX - surface.scrollHeight));
      surface.style.width = `${width}px`;
      surface.style.left = `${Math.min(edge + GUIDE_GAP_PX, area.right - GUIDE_EDGE_PX - width) - origin.x}px`;
      surface.style.top = `${top - origin.y}px`;
      surface.style.maxHeight = `${area.bottom - GUIDE_EDGE_PX - top}px`;
    };
    place();
    return subscribeConsoleAreaResize(place);
  }, [compact, shown, surfaceRef]);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`side-bar-flow-entry side-bar-browser-entry${compact ? " is-compact" : ""}`}
        data-testid="side-bar-browser-entry"
        aria-expanded={model.desktopEntry ? guide : undefined}
        aria-pressed={model.desktopEntry ? undefined : model.open}
        aria-disabled={model.unavailable || undefined}
        aria-label={`${model.title}. ${model.detail}`}
        title={`${model.title}. ${model.detail}`}
        onPointerDown={() => { if (!guide) composer.current = getEngagedStageComposerConversationId(); }}
        onClick={() => {
          if (!model.desktopEntry) model.toggle();
          else if (guide) close();
          else setOpen(true);
        }}
      >
        <CaptionBrowserUseGlyph />
        {compact ? null : <span>{model.label}</span>}
        {model.driving ? <span className="side-bar-browser-live" aria-hidden="true" /> : null}
      </button>
      <PopupPortal open={shown} layerId={layerId} mode="passive">
        {shown ? (
          <div ref={surfaceRef} className="browser-entry-guide-surface anchored-popover" inert={!guide}>
            <div className="anchored-popover-window">
              <div className="anchored-popover-content">
                <BrowserDesktopEntryPanel executionStatus={model.executionStatus} commodoreId={commodoreId} objectiveId={objectiveId} onClose={close} />
              </div>
            </div>
          </div>
        ) : null}
      </PopupPortal>
    </>
  );
}

/**
 * 웹 콘솔에서 사이드바의 브라우저를 눌렀을 때 열리는 Fleet Desktop 진입 경로 안내 패널.
 * 이미 설치된 앱으로 전환·실행해 같은 대화 곁에서 브라우저를 여는 동선을 먼저 안내하고,
 * 설치가 필요한 경우 기존 공식 GitHub 최신 릴리스 다운로드 경로를 바로 제공한다.
 */
export function BrowserDesktopEntryPanel({
  executionStatus,
  commodoreId = null,
  objectiveId = null,
  onClose,
  onTriggerDeepLink,
}: {
  readonly executionStatus: BrowserExecutionHost["status"] | null;
  readonly commodoreId?: string | null;
  readonly objectiveId?: string | null;
  readonly onClose: () => void;
  /** 테스트에서 OS 딥링크 폴백 호출을 가로채기 위한 선택적 훅(기본값: window.location.assign). */
  readonly onTriggerDeepLink?: (url: string) => void;
}) {
  const t = getBrowserT(useConsoleLocale());
  const coreT = useT();
  const server = useMachine();
  const isConnected = executionStatus === "connected";
  const isDisconnected = executionStatus === "manager_disconnected";
  const deepLinkUrl = React.useMemo(
    () => buildFleetBrowserDeepLink({ commodoreId, objectiveId }),
    [commodoreId, objectiveId],
  );
  const [feedback, setFeedback] = React.useState<{
    readonly kind: "opening" | "opened" | "fallback" | "launched";
    readonly message: string;
  } | null>(null);
  const openingRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const triggerDeepLink = React.useCallback((url: string) => {
    if (onTriggerDeepLink) {
      onTriggerDeepLink(url);
      return;
    }
    window.location.assign(url);
  }, [onTriggerDeepLink]);

  const handleOpenClick = React.useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isConnected) {
      setFeedback({ kind: "launched", message: t("terminal.browser.desktopEntry.launchHint") });
      if (onTriggerDeepLink) {
        event.preventDefault();
        onTriggerDeepLink(deepLinkUrl);
      }
      return;
    }
    event.preventDefault();
    if (openingRef.current) return;
    openingRef.current = true;
    setFeedback({ kind: "opening", message: t("terminal.browser.desktopEntry.opening") });
    const payload = parseFleetBrowserDeepLink(deepLinkUrl) ?? {};
    const fallback = () => {
      if (!mountedRef.current) return;
      triggerDeepLink(deepLinkUrl);
      setFeedback({ kind: "fallback", message: t("terminal.browser.desktopEntry.fallbackHint") });
    };
    if (!server) {
      openingRef.current = false;
      fallback();
      return;
    }
    void server.request(DESKTOP_BROWSER_OPEN_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then((response) => {
      drainResponse(response);
      openingRef.current = false;
      if (!mountedRef.current) return;
      if (response.ok) {
        setFeedback({ kind: "opened", message: t("terminal.browser.desktopEntry.opened") });
        return;
      }
      fallback();
    }, () => {
      openingRef.current = false;
      fallback();
    });
  }, [deepLinkUrl, isConnected, onTriggerDeepLink, server, t, triggerDeepLink]);

  const stepTitle = isConnected
    ? t("terminal.browser.desktopEntry.switchTitle")
    : isDisconnected
      ? t("terminal.browser.desktopEntry.reopenTitle")
      : t("terminal.browser.desktopEntry.openTitle");
  const stepDesc = isConnected
    ? t("terminal.browser.desktopEntry.switchDesc")
    : isDisconnected
      ? t("terminal.browser.desktopEntry.reopenDesc")
      : t("terminal.browser.desktopEntry.openDesc");

  return (
    <section
      className="browser-entry-guide"
      data-browser-desktop-entry="true"
      aria-label={t("terminal.browser.title")}
    >
      <header className="browser-entry-guide-head">
        <div className="browser-entry-guide-heading">
          <strong className="browser-entry-guide-title">{t("terminal.browser.title")}</strong>
          <span className="browser-entry-guide-sub">{t("terminal.browser.desktopEntry.subtitle")}</span>
        </div>
        <button
          type="button"
          className="browser-entry-guide-close"
          aria-label={coreT("conversation.rail.closePanel")}
          title={coreT("conversation.rail.closePanel")}
          onClick={onClose}
        >✕</button>
      </header>
      <div className="browser-entry-guide-body">
        {isConnected || isDisconnected ? (
          <p className={`browser-entry-guide-status${isConnected ? " is-connected" : " is-disconnected"}`}>
            <span className="browser-entry-guide-dot" aria-hidden="true" />
            <span>{t(isConnected ? "terminal.browser.desktopEntry.statusConnected" : "terminal.browser.desktopEntry.statusDisconnected")}</span>
          </p>
        ) : (
          <p className="browser-entry-guide-lead">{t("terminal.browser.desktopEntry.lead")}</p>
        )}

        <div className="browser-entry-guide-group">
          <span className="browser-entry-guide-eyebrow">{t("terminal.browser.desktopEntry.installedLabel")}</span>
          <a
            className="browser-entry-guide-action"
            data-browser-desktop-open="true"
            href={deepLinkUrl}
            aria-busy={feedback?.kind === "opening" || undefined}
            onClick={handleOpenClick}
          >
            <span className="browser-entry-guide-icon is-action" aria-hidden="true">
              <DesktopAppGlyph />
            </span>
            <span className="browser-entry-guide-copy">
              <strong>{stepTitle}</strong>
              <span>{stepDesc}</span>
            </span>
            <span className="browser-entry-guide-ext" aria-hidden="true">
              <ExternalArrowGlyph />
            </span>
          </a>
          {feedback ? (
            <p
              className={`browser-entry-guide-feedback${feedback.kind === "opened" ? " is-opened" : ""}`}
              data-browser-desktop-feedback={feedback.kind}
              role="status"
              aria-live="polite"
            >
              {feedback.message}
            </p>
          ) : null}
        </div>

        <div className="browser-entry-guide-group is-divided">
          <span className="browser-entry-guide-eyebrow">{t("terminal.browser.desktopEntry.installLabel")}</span>
          <a
            className="browser-entry-guide-link"
            data-browser-desktop-download="true"
            href={FLEET_DESKTOP_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="browser-entry-guide-icon is-action" aria-hidden="true">
              <DownloadGlyph />
            </span>
            <span className="browser-entry-guide-copy">
              <strong>{t("terminal.browser.desktopEntry.downloadTitle")}</strong>
              <span>{t("terminal.browser.desktopEntry.downloadDesc")}</span>
            </span>
            <span className="browser-entry-guide-ext" aria-hidden="true">
              <ExternalArrowGlyph />
            </span>
          </a>
        </div>
      </div>
    </section>
  );
}

function DesktopAppGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="2" y="2.75" width="12" height="8.5" rx="1.75" />
      <path d="M5.5 13.25h5M8 11.25v2" strokeLinecap="round" />
    </svg>
  );
}

function DownloadGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M8 2.5v7.25M5.25 7.25 8 10l2.75-2.75M3 12.75h10" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ExternalArrowGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M6 3.5h6.5V10M12.5 3.5 5.5 10.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

