import * as React from "react";
import {
  buildFleetBrowserDeepLink,
  DESKTOP_BROWSER_OPEN_PATH,
  parseFleetBrowserDeepLink,
} from "@fleet-console/protocol/desktop/browser-surface";
import { useConsoleLocale, useT } from "../../../../../core/client/src/i18n/index.js";
import { getActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots } from "../../../../../core/client/src/runtime/screen-context.js";
import { useBrowserEngine, type BrowserExecutionHost } from "../../../../browser/client/browser-engine.js";
import {
  openBrowserHandoffTab,
  toggleBrowserPane,
  useBrowserDriving,
  useBrowserPreviewRailState,
  useBrowserSurface,
  type BrowserPreviewRailState,
} from "../../../../browser/client/browser-surface.js";
import { toggleBrowserViewerShell, useBrowserViewerShell } from "../../../../browser/client/browser-viewer-shell.js";
import { getT as getBrowserT } from "../../../../browser/client/i18n.js";
import { CaptionBrowserUseGlyph } from "../../components/caption-actions.js";

/** 도움말·원격 설정과 같은 공식 최신 Desktop 아티팩트 진입점. */
export const FLEET_DESKTOP_RELEASES_URL = "https://github.com/sbluemin/fleet-harness/releases/latest";

/** 레일 칩·말풍선이 함께 읽는 플릿 브라우저 상태. */
export interface BrowserRailChipModel {
  /** 말풍선 제목(플릿 브라우저). */
  readonly title: string;
  /** 칩 아래 짧은 이름. */
  readonly label: string;
  /** 말풍선 한 줄 — 지금 상태, 또는 쓸 수 없는 까닭. */
  readonly detail: string;
  /** 칸이나 독립 창으로 열려 있다(활성 하이라이트). */
  readonly open: boolean;
  /** 에이전트가 브라우저를 쓰는 중이다(오로라 점). */
  readonly driving: boolean;
  /** 이 화면에서 열 수 없다. 까닭은 `detail`이 말한다. */
  readonly unavailable: boolean;
  /** 비네이티브 화면(웹 등 `pages === null`)에서 클릭 시 Fleet Desktop 진입 경로 안내 패널을 연다. */
  readonly desktopEntry: boolean;
  /** 현재 Console이 관리 Desktop과 연결되어 있는지(웹 진입 안내 문구 정밀화). */
  readonly executionStatus: BrowserExecutionHost["status"] | null;
  readonly toggle: () => void;
}

/**
 * 대화 우측 레일 맨 아래의 플릿 브라우저 칩 상태. 옛 사이드바 둥근 단추와 같은 판정이다 — 누르면 칸을 여닫고(독립 창이면 앞으로 부른다),
 * 원격 Desktop에서는 보기·원격 셸을 열며, 네이티브 페이지 슬롯이 없는 웹에서는 비활성으로 잠그지 않고 Fleet Desktop 진입 경로 안내를 연다.
 */
export function useBrowserRailChip(): BrowserRailChipModel {
  const t = getBrowserT(useConsoleLocale());
  const engine = useBrowserEngine();
  const surface = useBrowserSurface();
  const driving = useBrowserDriving();
  // 원격 조작 Desktop 도 네이티브 칸이 아니라 이 창의 셸을 연다.
  const hasPageSlot = (useOptionalScreenSlots()?.pages ?? null) !== null;
  const desktopEntry = !hasPageSlot;
  const viewerShell = useBrowserViewerShell();
  const viewer = engine?.surfaceMode === "viewer" || (engine === null && !hasPageSlot);
  const streamedShell = viewer || engine?.surfaceMode === "remote";
  const engineMissing = !streamedShell && engine !== null && !engine.available;
  const remoteOffline = engine?.surfaceMode === "remote" && !engine.available;
  const open = surface !== null;
  const unavailable = desktopEntry ? false : (engineMissing || (streamedShell && !viewerShell));
  const detail = desktopEntry
    ? t("terminal.browser.desktopEntry.bubble")
    : viewer || remoteOffline
    ? t(!viewerShell ? "terminal.browser.desktopOnly" : engine?.executionHost.status === "unmanaged" ? "terminal.browser.unmanaged" : engine?.executionHost.status === "manager_disconnected" ? "terminal.browser.managerDisconnected" : open ? "terminal.browser.state.open" : "terminal.browser.state.viewer")
    : engineMissing
    ? t(hasPageSlot ? "terminal.browser.desktopMissing" : "terminal.browser.desktopOnly")
    : t(surface?.mode === "window" ? "terminal.browser.state.window" : open ? "terminal.browser.state.open" : driving ? "terminal.browser.agentUsing" : "terminal.browser.state.closed");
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
      if (streamedShell) toggleBrowserViewerShell();
      else toggleBrowserPane();
    },
  };
}

/**
 * 레일 칩 문법(58px, 아이콘 + 짧은 이름)의 플릿 브라우저 단추. 열려 있으면 활성 하이라이트(aria-pressed)로 서고,
 * 에이전트가 쓰는 동안은 오른쪽 위 오로라 점이 말한다 — 위치(열림)와 상태(에이전트) 두 채널을 한 색으로 합치지 않는다.
 * 웹(`desktopEntry`)에서는 눌러서 Fleet Desktop 진입 경로 패널을 여닫는 버튼(`aria-expanded`)으로 동작한다.
 */
export function BrowserRailChip({ model, handoff = false, guideOpen = false, onPress, onToggleGuide, onHover, onFocusChange }: {
  readonly model: BrowserRailChipModel;
  /** 접힌 미리보기에 사람 조치 필요(핸드오프) 단서가 있을 때 브라우저 아이콘에 경고 점을 유지한다. */
  readonly handoff?: boolean;
  /** 웹 진입 안내 플라이아웃이 열려 있는지. */
  readonly guideOpen?: boolean;
  /** 누를 때 레일이 할 일(떠 있는 카드 닫기). 브라우저 여닫기는 칩이 한다. */
  readonly onPress: () => void;
  /** 웹(`desktopEntry`)에서 눌렀을 때 진입 안내 플라이아웃 토글. */
  readonly onToggleGuide?: () => void;
  readonly onHover: (hover: boolean) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const isGuide = model.desktopEntry;
  return (
    <button
      type="button"
      className={`context-rail-chip is-extra is-browser${model.open ? " is-open" : ""}${model.driving ? " is-driving" : ""}${handoff ? " is-handoff" : ""}`}
      data-context-rail-keep={isGuide ? "" : undefined}
      data-edge-chip="browser"
      aria-expanded={isGuide ? guideOpen : undefined}
      aria-pressed={isGuide ? undefined : model.open}
      aria-disabled={model.unavailable || undefined}
      aria-label={`${model.title}. ${model.detail}`}
      onClick={() => {
        if (isGuide) {
          onToggleGuide?.();
          return;
        }
        onPress();
        model.toggle();
      }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onFocusChange(true); }}
      onBlur={() => onFocusChange(false)}
    >
      {model.driving || handoff ? (
        <span className={`context-rail-browser-live${handoff ? " is-handoff" : ""}`} aria-hidden="true" />
      ) : null}
      <span className="context-rail-extra-icon" aria-hidden="true"><CaptionBrowserUseGlyph /></span>
      <span className="context-rail-extra-val">{model.label}</span>
    </button>
  );
}

/**
 * 웹 콘솔에서 우측 레일 브라우저 칩을 눌렀을 때 열리는 Fleet Desktop 진입 경로 안내 패널.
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
  const contextServer = useOptionalActiveServerStore();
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
    const server = contextServer ?? getActiveServer();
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
  }, [contextServer, deepLinkUrl, isConnected, onTriggerDeepLink, t, triggerDeepLink]);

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
      className="context-rail-panel context-rail-browser-entry"
      data-browser-desktop-entry="true"
      aria-label={t("terminal.browser.title")}
    >
      <header className="context-rail-panel-head">
        <div className="context-rail-panel-title-group">
          <strong className="context-rail-panel-title">{t("terminal.browser.title")}</strong>
          <span className="context-rail-panel-sub">{t("terminal.browser.desktopEntry.subtitle")}</span>
        </div>
        <div className="context-rail-panel-actions">
          <button
            type="button"
            className="context-rail-panel-close"
            aria-label={coreT("conversation.rail.closePanel")}
            title={coreT("conversation.rail.closePanel")}
            onClick={onClose}
          >✕</button>
        </div>
      </header>
      <div className="context-rail-panel-body context-rail-browser-entry-body">
        {isConnected || isDisconnected ? (
          <p className={`context-rail-browser-entry-status${isConnected ? " is-connected" : " is-disconnected"}`}>
            <span className="context-rail-browser-entry-dot" aria-hidden="true" />
            <span>{t(isConnected ? "terminal.browser.desktopEntry.statusConnected" : "terminal.browser.desktopEntry.statusDisconnected")}</span>
          </p>
        ) : (
          <p className="context-rail-browser-entry-lead">{t("terminal.browser.desktopEntry.lead")}</p>
        )}

        <div className="context-rail-browser-entry-group">
          <span className="context-rail-browser-entry-eyebrow">{t("terminal.browser.desktopEntry.installedLabel")}</span>
          <a
            className="context-rail-browser-entry-action"
            data-browser-desktop-open="true"
            href={deepLinkUrl}
            aria-busy={feedback?.kind === "opening" || undefined}
            onClick={handleOpenClick}
          >
            <span className="context-rail-browser-entry-icon is-action" aria-hidden="true">
              <DesktopAppGlyph />
            </span>
            <span className="context-rail-browser-entry-copy">
              <strong>{stepTitle}</strong>
              <span>{stepDesc}</span>
            </span>
            <span className="context-rail-browser-entry-ext" aria-hidden="true">
              <ExternalArrowGlyph />
            </span>
          </a>
          {feedback ? (
            <p
              className={`context-rail-browser-entry-feedback${feedback.kind === "opened" ? " is-opened" : ""}`}
              data-browser-desktop-feedback={feedback.kind}
              role="status"
              aria-live="polite"
            >
              {feedback.message}
            </p>
          ) : null}
        </div>

        <div className="context-rail-browser-entry-group is-divided">
          <span className="context-rail-browser-entry-eyebrow">{t("terminal.browser.desktopEntry.installLabel")}</span>
          <a
            className="context-rail-browser-entry-link"
            data-browser-desktop-download="true"
            href={FLEET_DESKTOP_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="context-rail-browser-entry-icon is-action" aria-hidden="true">
              <DownloadGlyph />
            </span>
            <span className="context-rail-browser-entry-copy">
              <strong>{t("terminal.browser.desktopEntry.downloadTitle")}</strong>
              <span>{t("terminal.browser.desktopEntry.downloadDesc")}</span>
            </span>
            <span className="context-rail-browser-entry-ext" aria-hidden="true">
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

/**
 * V2: 최근 대화와 겹쳐 접힌 브라우저 미리보기 상태·개입 단서를 우측 58px 레일 트랙 내부(브라우저 칩 바로 아래)에
 * 본문 침범 없이 세운다.
 */
export function BrowserRailPreviewDock({ state, onHover, onFocusChange }: {
  readonly state: BrowserPreviewRailState;
  readonly onHover: (hover: boolean) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const t = getBrowserT(useConsoleLocale());
  const toneClass = state.handoff
    ? (state.handoffExpired ? " is-handoff is-expired" : " is-handoff")
    : "";
  const expandTitle = state.handoffReason
    ? `${state.statusLabel} — ${state.handoffReason}`
    : [state.actorLabel, state.title].filter(Boolean).join(" · ") || state.statusLabel;

  return (
    <div
      className={`context-rail-browser-preview-dock${toneClass}`}
      data-browser-preview-dock="true"
      data-browser-preview-count={state.count}
      data-browser-preview-handoff={state.handoff ? "true" : undefined}
      role="group"
      aria-label={t("terminal.browser.title")}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
    >
      {state.expand ? (
        <button
          type="button"
          className={`context-rail-browser-preview-pill${toneClass}`}
          data-browser-preview-expand="true"
          title={expandTitle}
          aria-label={`${state.statusLabel} — ${t("terminal.browser.preview.expand")}`}
          onClick={state.expand}
          onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onFocusChange(true); }}
          onBlur={() => onFocusChange(false)}
        >
          <span className={`context-rail-browser-preview-dot${toneClass}`} aria-hidden="true" />
          <span className="context-rail-browser-preview-label">{state.railLabel}</span>
        </button>
      ) : null}
      {state.handoff && state.handoffSpaceId ? (
        <button
          type="button"
          className={`context-rail-browser-preview-action${toneClass}`}
          data-browser-preview-open-handoff="true"
          title={t("terminal.browser.handoff.openTab")}
          aria-label={t("terminal.browser.handoff.openTab")}
          onClick={() => { void openBrowserHandoffTab(state.handoffSpaceId!, state.handoffTabId ?? undefined); }}
          onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onFocusChange(true); }}
          onBlur={() => onFocusChange(false)}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M6 3h7v7M13 3 6.5 9.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="context-rail-browser-preview-action-label">{t("terminal.browser.handoff.railOpen")}</span>
        </button>
      ) : null}
    </div>
  );
}

export { useBrowserPreviewRailState };
