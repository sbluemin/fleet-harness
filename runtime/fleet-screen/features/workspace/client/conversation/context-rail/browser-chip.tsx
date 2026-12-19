import { useConsoleLocale } from "../../../../../core/client/src/i18n/index.js";
import { useOptionalScreenSlots } from "../../../../../core/client/src/runtime/screen-context.js";
import { useBrowserEngine } from "../../../../browser/client/browser-engine.js";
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
  readonly toggle: () => void;
}

/**
 * 대화 우측 레일 맨 아래의 플릿 브라우저 칩 상태. 옛 사이드바 둥근 단추와 같은 판정이다 — 누르면 칸을 여닫고(독립 창이면 앞으로 부른다),
 * 웹·원격 조작에서는 보기 전용 셸을 열고, 엔진·셸이 없으면 열지 않는다. 툴팁 대신 말풍선 한 줄이 상태나 까닭을 직접 말한다.
 */
export function useBrowserRailChip(): BrowserRailChipModel {
  const t = getBrowserT(useConsoleLocale());
  const engine = useBrowserEngine();
  const surface = useBrowserSurface();
  const driving = useBrowserDriving();
  // 원격 조작 Desktop 도 네이티브 칸이 아니라 이 창의 셸을 연다.
  const hasPageSlot = (useOptionalScreenSlots()?.pages ?? null) !== null;
  const viewerShell = useBrowserViewerShell();
  const viewer = engine?.surfaceMode === "viewer" || (engine === null && !hasPageSlot);
  const streamedShell = viewer || engine?.surfaceMode === "remote";
  const engineMissing = !streamedShell && engine !== null && !engine.available;
  const remoteOffline = engine?.surfaceMode === "remote" && !engine.available;
  const open = surface !== null;
  const unavailable = engineMissing || (streamedShell && !viewerShell);
  const detail = viewer || remoteOffline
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
    toggle: () => {
      if (unavailable) return;
      if (streamedShell) toggleBrowserViewerShell();
      else toggleBrowserPane();
    },
  };
}

/**
 * 레일 칩 문법(58px, 아이콘 + 짧은 이름)의 플릿 브라우저 단추. 열려 있으면 활성 하이라이트(aria-pressed)로 서고,
 * 에이전트가 쓰는 동안은 오른쪽 위 오로라 점이 말한다 — 위치(열림)와 상태(에이전트) 두 채널을 한 색으로 합치지 않는다.
 * 쓸 수 없을 때도 말풍선이 까닭을 말하도록 `disabled` 대신 `aria-disabled`로 둔다.
 */
export function BrowserRailChip({ model, handoff = false, onPress, onHover, onFocusChange }: {
  readonly model: BrowserRailChipModel;
  /** 접힌 미리보기에 사람 조치 필요(핸드오프) 단서가 있을 때 브라우저 아이콘에 경고 점을 유지한다. */
  readonly handoff?: boolean;
  /** 누를 때 레일이 할 일(떠 있는 카드 닫기). 브라우저 여닫기는 칩이 한다. */
  readonly onPress: () => void;
  readonly onHover: (hover: boolean) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`context-rail-chip is-extra is-browser${model.open ? " is-open" : ""}${model.driving ? " is-driving" : ""}${handoff ? " is-handoff" : ""}`}
      data-edge-chip="browser"
      aria-pressed={model.open}
      aria-disabled={model.unavailable || undefined}
      aria-label={`${model.title}. ${model.detail}`}
      onClick={() => { onPress(); model.toggle(); }}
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
 * V2/C2: 최근 대화와 겹쳐 접힌 브라우저 미리보기 상태·개입 단서·복귀 동작을 기존 브라우저 칩 바로 왼쪽에 붙인다.
 */
export function BrowserRailPreviewDock({ state, top }: {
  readonly state: BrowserPreviewRailState;
  readonly top: number;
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
      style={{ top }}
      data-browser-preview-dock="true"
      data-browser-preview-count={state.count}
      data-browser-preview-handoff={state.handoff ? "true" : undefined}
      role="group"
      aria-label={t("terminal.browser.title")}
    >
      {state.expand ? (
        <button
          type="button"
          className="context-rail-browser-preview-pill"
          data-browser-preview-expand="true"
          title={expandTitle}
          aria-label={`${state.statusLabel} — ${t("terminal.browser.preview.expand")}`}
          onClick={state.expand}
        >
          <span className={`context-rail-browser-preview-dot${toneClass}`} aria-hidden="true" />
          <span className="context-rail-browser-preview-label">{state.statusLabel}</span>
          <svg className="context-rail-browser-preview-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M4.5 9.5 8 6l3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}
      {state.handoff && state.handoffSpaceId ? (
        <button
          type="button"
          className="context-rail-browser-preview-action is-handoff"
          data-browser-preview-open-handoff="true"
          title={t("terminal.browser.handoff.openTab")}
          aria-label={t("terminal.browser.handoff.openTab")}
          onClick={() => { void openBrowserHandoffTab(state.handoffSpaceId!, state.handoffTabId ?? undefined); }}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M6 3h7v7M13 3 6.5 9.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}
      {state.returnAction ? (
        <button
          type="button"
          className="context-rail-browser-return-btn"
          data-browser-return-action={state.returnAction.kind}
          data-browser-return-tab={state.returnAction.tabId}
          title={state.returnAction.title}
          aria-label={state.returnAction.ariaLabel}
          onClick={state.returnAction.execute}
        >
          {state.returnAction.kind === "close" ? (
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M10.5 3.5 6 8l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M6.5 4.5 3 8l3.5 3.5M3.5 8H10a3 3 0 0 1 0 6H8.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
          <span className="context-rail-browser-return-label">{state.returnAction.label}</span>
        </button>
      ) : null}
    </div>
  );
}

export { useBrowserPreviewRailState };
