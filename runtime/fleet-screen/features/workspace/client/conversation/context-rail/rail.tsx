import * as React from "react";

import { useAnchoredPopover } from "@fleet-console/ui/anchored-popover";
import type { ContextRowOrigin } from "@fleet-console/protocol/features/workspace/shared/context-origin";
import { useT } from "../../../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../../core/client/src/runtime/screen-context.js";
import { getState as getConsoleState } from "../../../../../core/client/src/integration/store.js";
import { findAnyObjective, findFinishedObjective } from "../../../../objectives/client/objectives-state.js";
import { ChevronGlyph, FeatureErrorBoundary } from "../../../../../foundation/ui/react.js";
import { useComposerTopEntries } from "../composer-top-entries-context.js";
import {
  getEngagedStageComposerConversationId,
  restoreStageComposerFocus,
} from "../conversation-composer-focus.js";
import type { ContextRailExtraItem, ContextRailMeasure, ContextRailRow, ContextRailScope, ContextRailSession } from "../../../shared/context-rail.js";
import { useContextRailProviders } from "./registry.js";
import { BrowserDesktopEntryPanel, BrowserRailChip, BrowserRailPreviewDock, useBrowserPreviewRailState, useBrowserRailChip } from "./browser-chip.js";
import { clearTheaterInboxReturnCallback, consumeTheaterInboxReturnCallback } from "../../theater-inbox/store.js";
import {
  contextRailExtraFlyoutId, getContextRailState, setContextFlyout, toggleContextCard, toggleContextDetail, useContextRailState,
  type ContextRailState,
} from "./store.js";
import "@fleet-console/ui/anchored-popover.css";
import "./context-rail.css";

export type Translate = ReturnType<typeof useT>;

const EMPTY_EXTRAS: readonly ContextRailExtraItem[] = [];
/** 다인 대화(지휘관 목표·태스크포스)의 우측 통합 컨텍스트 버튼 좌표. */
const UNIFIED_CONTEXT_KEY = "context-rail:unified";
/** 레일 맨 아래 플릿 브라우저 칩의 말풍선·위치 좌표. 세션 id·보조 칩 키와 겹치지 않는다. */
const BROWSER_CHIP_KEY = "context-rail:browser";
/** 접힌 브라우저 미리보기 상태 표시의 호버 말풍선 좌표. */
const BROWSER_PREVIEW_KEY = "context-rail:browser-preview";

type RailFlyoutValue =
  | { readonly kind: "session"; readonly session: ContextRailSession }
  | { readonly kind: "unified"; readonly sessions: readonly ContextRailSession[]; readonly initialSessionId: string | null }
  | { readonly kind: "extra"; readonly item: ContextRailExtraItem }
  | { readonly kind: "browser-desktop-entry" };

function peakSessionOf(sessions: readonly ContextRailSession[]): {
  readonly session: ContextRailSession | null;
  readonly measure: ContextRailMeasure | null;
  readonly ratio: number;
} {
  let bestSession: ContextRailSession | null = null;
  let bestMeasure: ContextRailMeasure | null = null;
  let bestRatio = -1;
  for (const session of sessions) {
    if (!session.measure) continue;
    const ratio = ratioOf(session.measure);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestSession = session;
      bestMeasure = session.measure;
    }
  }
  return { session: bestSession, measure: bestMeasure, ratio: bestRatio < 0 ? 0 : bestRatio };
}
const CHILD_MENU_SELECTOR = ".commodore-routines-menu, .commodore-routines-scrim, .objectives-menu, .avatar-editor-popover";
const NESTED_OVERLAY_SELECTOR = `${CHILD_MENU_SELECTOR}, [role='menu'], [role='dialog'], [data-popup-mode='modal']`;

/**
 * 대화 본문 오른쪽에 독립 세로 열로 컨텍스트 창과 보조 엣지 칩(목표·루틴 등)을 세운다.
 * 3열 레이아웃(`채팅 본문 | 카드 레일 | 우측 인-패널`)의 가운데 레일 열로, 입력 독 높이와 무관하게
 * 전체 세로 높이를 쓰며 채팅 본문과 겹치지 않는다.
 */
function resolveBrowserEntryTarget(scope: ContextRailScope): {
  readonly commodoreId: string | null;
  readonly objectiveId: string | null;
} {
  if (scope.kind === "surface") {
    const commodoreId = typeof scope.params.commodoreId === "string" && scope.params.commodoreId.length > 0
      ? scope.params.commodoreId
      : null;
    return { commodoreId, objectiveId: null };
  }
  const objectiveId = scope.objectiveId || null;
  const existing = objectiveId ? (findAnyObjective(objectiveId) ?? findFinishedObjective(objectiveId)) : null;
  const matchedRecord = objectiveId
    ? getConsoleState().objectiveRecords.find((item) => item.id === objectiveId)
    : undefined;
  const commodoreId = existing?.commodoreId ?? matchedRecord?.commodoreId ?? null;
  return { commodoreId, objectiveId };
}

export function ContextRailHost({ scope, hidden, headerSessionId, children }: {
  readonly scope: ContextRailScope;
  /** 머리에서 여는 세션도 같은 플라이아웃 상태와 닫기 경로를 쓴다. */
  readonly headerSessionId?: string | undefined;
  /**
   * 참이면 제공자 칩을 그리지 않는다 — 본문을 통째로 쓰는 표면(지도)이 가릴 때 쓴다.
   */
  readonly hidden?: boolean;
  readonly children: React.ReactNode;
}) {
  const providers = useContextRailProviders();
  return (
    <div className="conversation-main">
      {children}
      {providers.map((Provider, index) => (
        <Provider key={index} scope={scope}>
          {(sessions, extras = EMPTY_EXTRAS, options) => (sessions.length > 0 || extras.length > 0 || options?.control != null || options?.settings != null || options?.quota === true)
            ? <ContextRail scope={scope} sessions={sessions} headerSessionId={headerSessionId} extras={extras} control={options?.control} settings={options?.settings} accent={options?.accent} quota={options?.quota === true} hidden={hidden === true} />
            : null}
        </Provider>
      ))}
    </div>
  );
}

function ContextRail({ scope, sessions, headerSessionId, extras, control, settings, accent, quota, hidden }: {
  readonly scope: ContextRailScope;
  readonly sessions: readonly ContextRailSession[];
  readonly headerSessionId?: string | undefined;
  readonly extras: readonly ContextRailExtraItem[];
  readonly control?: React.ReactNode;
  readonly settings?: React.ReactNode;
  readonly accent?: React.CSSProperties;
  readonly quota: boolean;
  readonly hidden: boolean;
}) {
  const t = useT();
  const activeServer = useOptionalActiveServerStore();
  const state = useContextRailState();
  // 보는 세션이 맨 위에 선다. 나머지는 제공자가 준 순서(지휘관, 구성원)를 지킨다.
  const ordered = React.useMemo(() => {
    const chips = sessions.filter((session) => session.id !== headerSessionId);
    return [...chips.filter((session) => session.focus), ...chips.filter((session) => !session.focus)];
  }, [sessions, headerSessionId]);
  const overlayRef = React.useRef<HTMLDivElement | null>(null);
  const stackRef = React.useRef<HTMLDivElement | null>(null);
  const chipRefs = React.useRef(new Map<string, HTMLDivElement>());
  const [flyChip, setFlyChip] = React.useState<{ id: string; anchor: HTMLButtonElement } | null>(null);
  const [flyBounds, setFlyBounds] = React.useState({ top: 0, maxHeight: 0, maxWidth: 0 });
  const [bubbleTop, setBubbleTop] = React.useState(0);
  const [fade, setFade] = React.useState({ top: false, bottom: false });
  // 쿼터 링 열 — 데스크톱에서 제공자가 켜고 호스트가 요약을 주입했을 때만, 모든 카드의 맨 아래(브라우저 칩 바로 아래)에 이어 선다.
  const topEntries = useComposerTopEntries();
  const showQuota = quota && topEntries.length > 0;
  const quotaRef = React.useRef<HTMLDivElement | null>(null);
  const overId = React.useRef<string | null>(null);
  const focusId = React.useRef<string | null>(null);
  const [bubbleId, setBubbleId] = React.useState<string | null>(null);
  const broughtIntoView = React.useRef<string | null>(null);
  const showSessions = ordered.length > 0;
  const isUnified = ordered.length > 1;
  const peak = React.useMemo(() => peakSessionOf(ordered), [ordered]);
  // 플릿 브라우저 칩은 레일이 설 때 늘 맨 아래에 선다.
  const browser = useBrowserRailChip();
  const browserPreviewRail = useBrowserPreviewRailState();
  const showOverlay = !hidden;
  const flyoutId = state.flyout;
  const isUnifiedFlyout = isUnified && (flyoutId === UNIFIED_CONTEXT_KEY || ordered.some((session) => session.id === flyoutId));
  const anchorFlyoutId = isUnifiedFlyout ? UNIFIED_CONTEXT_KEY : flyoutId;
  const flyoutValue = React.useMemo<RailFlyoutValue | null>(() => {
    if (flyoutId === null) return null;
    if (isUnifiedFlyout) {
      return {
        kind: "unified",
        sessions: ordered,
        initialSessionId: flyoutId === UNIFIED_CONTEXT_KEY ? null : flyoutId,
      };
    }
    const single = ordered.find((session) => session.id === flyoutId);
    if (single) return { kind: "session", session: single };
    const extra = extras.find((candidate) => !candidate.onPress && contextRailExtraFlyoutId(candidate.id) === flyoutId);
    if (extra) return { kind: "extra", item: extra };
    if (flyoutId === BROWSER_CHIP_KEY && browser.desktopEntry) {
      return { kind: "browser-desktop-entry" };
    }
    return null;
  }, [flyoutId, isUnifiedFlyout, ordered, extras, browser.desktopEntry]);
  const { present, surfaceRef } = useAnchoredPopover<RailFlyoutValue>({
    active: showOverlay && flyoutValue && anchorFlyoutId !== null && flyChip?.id === anchorFlyoutId
      ? { id: anchorFlyoutId, anchor: flyChip.anchor, value: flyoutValue }
      : null,
    side: "right",
    onSuperseded: () => {
      if (getContextRailState().flyout === flyoutId) setContextFlyout(null);
    },
  });
  const openPanel = present !== null && (present.value.kind === "extra" || present.value.kind === "unified" || present.value.kind === "browser-desktop-entry");
  const bubbleUnified = isUnified && bubbleId === UNIFIED_CONTEXT_KEY && !isUnifiedFlyout;
  const bubbleSession = showSessions && !isUnified ? ordered.find((session) => session.id === bubbleId && session.id !== state.flyout) ?? null : null;
  const bubbleExtra = extras.find((item) => contextRailExtraFlyoutId(item.id) === bubbleId && contextRailExtraFlyoutId(item.id) !== state.flyout) ?? null;
  // 마우스가 칩 위에 있으면 그 칩이 이긴다. 포커스는 키보드(:focus-visible)일 때만 말풍선을 연다.
  const syncBubble = () => setBubbleId(overId.current ?? focusId.current);
  const browserGuideOpen = browser.desktopEntry && state.flyout === BROWSER_CHIP_KEY;
  const bubbleBrowser = bubbleId === BROWSER_CHIP_KEY && !browserGuideOpen;
  const showBrowserPreviewDock = browserPreviewRail !== null
    && browserPreviewRail.collapsed
    && browserPreviewRail.expand !== null;
  const bubbleBrowserPreview = bubbleId === BROWSER_PREVIEW_KEY && showBrowserPreviewDock;

  // 입력창에 쓰던 중 우측 레일 플라이아웃(웹 브라우저 안내·컨텍스트·루틴 등)을 열었으면
  // Esc·닫기·같은 칩 토글로 닫을 때 칩 버튼 대신 원래 입력창으로 커서를 되돌린다.
  const flyoutReturnComposerRef = React.useRef<string | null>(null);
  const prevFlyoutIdRef = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    const prev = prevFlyoutIdRef.current;
    prevFlyoutIdRef.current = flyoutId;
    if (prev === null && flyoutId !== null) {
      flyoutReturnComposerRef.current = getEngagedStageComposerConversationId(activeServer);
    } else if (flyoutId === null) {
      flyoutReturnComposerRef.current = null;
    }
  }, [flyoutId, activeServer]);

  const closeFlyoutReturningFocus = React.useCallback((fallbackTrigger?: HTMLElement | null) => {
    const returnConversationId = flyoutReturnComposerRef.current;
    flyoutReturnComposerRef.current = null;
    setContextFlyout(null);
    if (returnConversationId !== null && restoreStageComposerFocus(returnConversationId, activeServer)) {
      return;
    }
    fallbackTrigger?.focus({ preventScroll: true });
  }, [activeServer]);

  // `/context` 또는 보조 칩 열기 요청이 해당 플라이아웃을 띄운다.
  const handled = React.useRef(state.reveal?.nonce ?? 0);
  React.useEffect(() => {
    const reveal = state.reveal;
    if (!reveal || reveal.nonce === handled.current) return;
    handled.current = reveal.nonce;
    if (sessions.some((session) => session.id === reveal.id) || extras.some((item) => !item.onPress && contextRailExtraFlyoutId(item.id) === reveal.id)) {
      setContextFlyout(reveal.id);
    }
  }, [state.reveal, sessions, extras]);

  // 떠 있는 카드는 밖을 누르거나 Esc로 닫는다. 포털로 body에 띄운 하위 메뉴·대화상자 클릭과 Esc는 먼저 그쪽이 처리한다.
  React.useEffect(() => {
    if (!showOverlay || flyoutId === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest("[data-context-rail-keep]")) return;
      const nested = target?.closest(NESTED_OVERLAY_SELECTOR) ?? null;
      if (nested !== null && !overlayRef.current?.contains(nested)) return;
      clearTheaterInboxReturnCallback();
      flyoutReturnComposerRef.current = null;
      setContextFlyout(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (getContextRailState().flyout !== flyoutId) return;
      for (const node of document.querySelectorAll(NESTED_OVERLAY_SELECTOR)) {
        if (node.closest("[inert]") || node.contains(overlayRef.current)) continue;
        if (node.matches(CHILD_MENU_SELECTOR) || !overlayRef.current?.contains(node)) return;
      }
      event.preventDefault();
      event.stopPropagation();
      const trigger = flyoutId === headerSessionId
        ? overlayRef.current?.closest(".conversation-column")?.querySelector<HTMLElement>("[data-context-header-trigger]")
        : (anchorFlyoutId !== null ? chipRefs.current.get(anchorFlyoutId)?.querySelector("button") : null);
      if (flyoutId === contextRailExtraFlyoutId("routines") && consumeTheaterInboxReturnCallback("routines")) {
        flyoutReturnComposerRef.current = null;
        setContextFlyout(null);
        return;
      }
      closeFlyoutReturningFocus(trigger);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [flyoutId, anchorFlyoutId, headerSessionId, showOverlay, closeFlyoutReturningFocus]);

  React.useEffect(() => {
    if (!showOverlay || flyoutId === null || flyoutValue) return;
    if (!sessions.some((session) => session.id === flyoutId)) setContextFlyout(null);
  }, [sessions, flyoutValue, showOverlay, flyoutId]);

  const placeFloating = React.useCallback((scrollIntoView: boolean) => {
    const stack = stackRef.current;
    if (!stack) return;
    const overflow = stack.scrollHeight - stack.clientHeight > 1;
    const top = overflow && stack.scrollTop > 1;
    const bottom = overflow && stack.scrollTop + stack.clientHeight < stack.scrollHeight - 1;
    setFade((current) => current.top === top && current.bottom === bottom ? current : { top, bottom });
    const node = anchorFlyoutId === null ? null : chipRefs.current.get(anchorFlyoutId);
    if (anchorFlyoutId !== null && node && scrollIntoView && broughtIntoView.current !== anchorFlyoutId) {
      const top = node.offsetTop;
      const bottom = top + node.offsetHeight;
      if (top < stack.scrollTop) stack.scrollTop = top;
      else if (bottom > stack.scrollTop + stack.clientHeight) stack.scrollTop = bottom - stack.clientHeight;
      broughtIntoView.current = anchorFlyoutId;
    }
    if (!node) broughtIntoView.current = null;
    const overlay = overlayRef.current;
    if (node && overlay) {
      // 마지막 칩도 상세를 읽을 수 있도록 위로 당긴다. 폭은 창이 아니라 실제 대화 열로 제한한다.
      const top = Math.max(0, Math.min(node.offsetTop - stack.scrollTop, overlay.clientHeight - 360));
      const maxHeight = overlay.clientHeight - top;
      const maxWidth = Math.max(0, overlay.offsetLeft - 22); // 레일 간격 14px + 왼쪽 여백 8px
      setFlyBounds((prev) => prev.top === top && prev.maxWidth === maxWidth && prev.maxHeight === maxHeight ? prev : { top, maxHeight, maxWidth });
    }
    const bubbleNode = bubbleId === null ? null : chipRefs.current.get(bubbleId) ?? null;
    if (bubbleNode) setBubbleTop(Math.max(0, bubbleNode.offsetTop - stack.scrollTop + 6));
  }, [anchorFlyoutId, bubbleId]);

  React.useLayoutEffect(() => {
    placeFloating(true);
    // 첫 마운트에 이미 열린 요청도 실제 버튼이 붙은 뒤부터 전환한다.
    const anchor = anchorFlyoutId && chipRefs.current.get(anchorFlyoutId)?.querySelector("button");
    if (!anchor || !anchorFlyoutId) setFlyChip(null);
    else if (flyChip?.anchor !== anchor || flyChip.id !== anchorFlyoutId) setFlyChip({ id: anchorFlyoutId, anchor });
  }, [placeFloating, ordered, extras, flyChip, anchorFlyoutId, showOverlay]);
  // 창 높이 변화나 레일 내부 높이 변동에 맞춰 칩 줄의 넘침·페이드와 플라이아웃 위치를 다시 잰다.
  React.useLayoutEffect(() => {
    const stack = stackRef.current;
    if (!stack || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => placeFloating(false));
    observer.observe(stack);
    if (overlayRef.current) observer.observe(overlayRef.current);
    if (overlayRef.current?.parentElement) observer.observe(overlayRef.current.parentElement);
    // 링 열의 높이가 바뀌어도(공급자 추가·압박 필 펼침) 한 스크롤 상자의 넘침·페이드를 다시 잰다.
    if (quotaRef.current) observer.observe(quotaRef.current);
    return () => observer.disconnect();
  }, [placeFloating, showQuota, showOverlay]);

  const hasFloating = present !== null || bubbleUnified || bubbleSession !== null || bubbleBrowser || bubbleBrowserPreview || bubbleExtra !== null;

  return (
    <>
      {showOverlay ? (
        <div
          ref={overlayRef}
          className={`context-rail-overlay${hasFloating ? " has-floating" : ""}`}
          style={accent}
          role="group"
          aria-label={t("conversation.rail.title")}
        >
          {/* 넘침 페이드는 스크롤 상자 내용의 알파만 줄인다(mask) — 바탕색 띠를 덧칠하지 않아 더 월드 유리 위에서도 띠가 드러나지 않는다. */}
          <div
            ref={stackRef}
            className="context-rail-stack"
            onScroll={() => placeFloating(false)}
            onKeyDown={(event) => {
              if (event.key !== "Tab" || event.shiftKey || event.target !== present?.anchor || present.id !== anchorFlyoutId) return;
              const next = surfaceRef.current?.querySelector<HTMLElement>("a[href], button:not(:disabled), [tabindex='0']");
              if (next) { event.preventDefault(); next.focus(); }
            }}
            {...(fade.top ? { "data-fade-top": "" } : {})}
            {...(fade.bottom ? { "data-fade-bottom": "" } : {})}
          >
            {showSessions ? (isUnified ? (
              <div
                key={UNIFIED_CONTEXT_KEY}
                className="context-rail-chip-slot"
                ref={(node) => {
                  if (node) chipRefs.current.set(UNIFIED_CONTEXT_KEY, node);
                  else chipRefs.current.delete(UNIFIED_CONTEXT_KEY);
                }}
              >
                <UnifiedContextChip
                  sessions={ordered}
                  peak={peak}
                  open={isUnifiedFlyout}
                  t={t}
                  onToggle={() => {
                    if (isUnifiedFlyout) closeFlyoutReturningFocus();
                    else setContextFlyout(UNIFIED_CONTEXT_KEY);
                  }}
                  onHover={(hover) => { overId.current = hover ? UNIFIED_CONTEXT_KEY : overId.current === UNIFIED_CONTEXT_KEY ? null : overId.current; syncBubble(); }}
                  onFocusChange={(focused) => { focusId.current = focused ? UNIFIED_CONTEXT_KEY : focusId.current === UNIFIED_CONTEXT_KEY ? null : focusId.current; syncBubble(); }}
                />
              </div>
            ) : ordered.map((session) => (
              <div
                key={session.id}
                className="context-rail-chip-slot"
                ref={(node) => {
                  if (node) chipRefs.current.set(session.id, node);
                  else chipRefs.current.delete(session.id);
                }}
              >
                <ContextChip
                  session={session}
                  open={state.flyout === session.id}
                  t={t}
                  onToggle={() => {
                    if (state.flyout === session.id) closeFlyoutReturningFocus();
                    else setContextFlyout(session.id);
                  }}
                  onHover={(hover) => { overId.current = hover ? session.id : overId.current === session.id ? null : overId.current; syncBubble(); }}
                  onFocusChange={(focused) => { focusId.current = focused ? session.id : focusId.current === session.id ? null : focusId.current; syncBubble(); }}
                />
              </div>
            ))) : null}
            {settings != null ? (
              <>
                {showSessions ? <hr className="context-rail-divider is-group" /> : null}
                <div className="context-rail-chip-slot is-settings">{settings}</div>
              </>
            ) : null}
            {(settings != null && (control != null || extras.length > 0)) || (settings == null && showSessions && extras[0]?.separateFromSessions) ? <hr className={`context-rail-divider${settings != null ? " is-group" : ""}`} /> : null}
            {control != null ? <div className="context-rail-chip-slot">{control}</div> : null}
            {extras.map((item) => {
              const key = contextRailExtraFlyoutId(item.id);
              return (
                <div
                  key={key}
                  className="context-rail-chip-slot"
                  ref={(node) => {
                    if (node) chipRefs.current.set(key, node);
                    else chipRefs.current.delete(key);
                  }}
                >
                  <ContextExtraChip
                    item={item}
                    open={item.onPress ? false : state.flyout === key}
                    onToggle={() => {
                      if (item.onPress) {
                        setContextFlyout(null);
                        item.onPress();
                        return;
                      }
                      if (state.flyout === key) closeFlyoutReturningFocus();
                      else setContextFlyout(key);
                    }}
                    onHover={(hover) => { overId.current = hover ? key : overId.current === key ? null : overId.current; syncBubble(); }}
                    onFocusChange={(focused) => { focusId.current = focused ? key : focusId.current === key ? null : focusId.current; syncBubble(); }}
                  />
                </div>
              );
            })}
            {showSessions || extras.length > 0 || control != null || settings != null ? <hr className="context-rail-divider is-browser" /> : null}
            <div
              className="context-rail-chip-slot"
              ref={(node) => {
                if (node) chipRefs.current.set(BROWSER_CHIP_KEY, node);
                else chipRefs.current.delete(BROWSER_CHIP_KEY);
              }}
            >
              <BrowserRailChip
                model={browser}
                handoff={browserPreviewRail?.collapsed === true && browserPreviewRail.handoff}
                guideOpen={browserGuideOpen}
                onPress={() => setContextFlyout(null)}
                onToggleGuide={() => {
                  if (browserGuideOpen) closeFlyoutReturningFocus();
                  else setContextFlyout(BROWSER_CHIP_KEY);
                }}
                onHover={(hover) => { overId.current = hover ? BROWSER_CHIP_KEY : overId.current === BROWSER_CHIP_KEY ? null : overId.current; syncBubble(); }}
                onFocusChange={(focused) => { focusId.current = focused ? BROWSER_CHIP_KEY : focusId.current === BROWSER_CHIP_KEY ? null : focusId.current; syncBubble(); }}
              />
            </div>
            {showBrowserPreviewDock ? (
              <div
                className="context-rail-chip-slot is-browser-preview"
                ref={(node) => {
                  if (node) chipRefs.current.set(BROWSER_PREVIEW_KEY, node);
                  else chipRefs.current.delete(BROWSER_PREVIEW_KEY);
                }}
              >
                <BrowserRailPreviewDock
                  state={browserPreviewRail}
                  onHover={(hover) => { overId.current = hover ? BROWSER_PREVIEW_KEY : overId.current === BROWSER_PREVIEW_KEY ? null : overId.current; syncBubble(); }}
                  onFocusChange={(focused) => { focusId.current = focused ? BROWSER_PREVIEW_KEY : focusId.current === BROWSER_PREVIEW_KEY ? null : focusId.current; syncBubble(); }}
                />
              </div>
            ) : null}
            {showQuota ? (
              // 쿼터 링 열 — 모든 카드의 맨 아래, 브라우저 칩 바로 아래에 디바이더 하나를 두고 이어 선다. 레일이 넘치면 카드와 한 흐름으로 스크롤된다.
              <>
                <hr className="context-rail-divider is-quota" />
                <div ref={quotaRef} className="context-rail-quota">
                  {topEntries.map((entry) => {
                    const Render = entry.render;
                    return <FeatureErrorBoundary key={entry.id} fallback={null}><Render popoverAnchorRef={quotaRef} placement="rail" /></FeatureErrorBoundary>;
                  })}
                </div>
              </>
            ) : null}
          </div>
          {bubbleUnified ? (
            <div className="context-rail-bubble" style={{ top: bubbleTop }} aria-hidden="true">
              <strong>{`${t("conversation.rail.title")} · ${t(ordered.length === 1 ? "conversation.pill.rosterCount_one" : "conversation.pill.rosterCount_other", { count: ordered.length })}`}</strong>
              {peak.session && peak.measure
                ? <span className="context-rail-bubble-usage">{t("conversation.rail.unifiedBubbleDetail", { name: peak.session.name, percent: String(percentOf(peak.measure)) })}</span>
                : <span className="context-rail-bubble-plain">{t("conversation.rail.unmeasuredShort")}</span>}
            </div>
          ) : bubbleSession ? (
            <div className="context-rail-bubble" style={{ top: bubbleTop }} aria-hidden="true">
              <strong>{bubbleSession.name}</strong>
              {bubbleSession.measure
                ? <span className="context-rail-bubble-usage">{`${summaryOf(bubbleSession.measure)} · ${percentOf(bubbleSession.measure)}%`}</span>
                : <span className="context-rail-bubble-plain">{t("conversation.rail.unmeasuredShort")}</span>}
            </div>
          ) : bubbleBrowser ? (
            <div className="context-rail-bubble" style={{ top: bubbleTop }} aria-hidden="true">
              <strong>{browser.title}</strong>
              <span className="context-rail-bubble-plain">{browser.detail}</span>
            </div>
          ) : bubbleBrowserPreview && browserPreviewRail ? (
            <div className="context-rail-bubble" style={{ top: bubbleTop }} aria-hidden="true">
              <strong>{[browserPreviewRail.actorLabel, browserPreviewRail.title].filter(Boolean).join(" · ") || browserPreviewRail.statusLabel}</strong>
              <span className="context-rail-bubble-plain">
                {browserPreviewRail.handoffReason ? `${browserPreviewRail.statusLabel} — ${browserPreviewRail.handoffReason}` : browserPreviewRail.statusLabel}
              </span>
            </div>
          ) : bubbleExtra ? (
            <div className="context-rail-bubble" style={{ top: bubbleTop }} aria-hidden="true">
              <strong>{bubbleExtra.bubbleTitle}</strong>
              {bubbleExtra.bubbleDetail ? <span className="context-rail-bubble-plain">{bubbleExtra.bubbleDetail}</span> : null}
            </div>
          ) : null}
          {present ? (
            <div
              ref={surfaceRef}
              className={`context-rail-fly anchored-popover${openPanel ? " is-panel" : ""}`}
              style={flyBounds}
              data-context-rail-keep
            >
              <div className="anchored-popover-window">
                <div key={present.id} className="anchored-popover-content">
                  {present.value.kind === "extra"
                    ? <RailPanel item={present.value.item} t={t} onClose={closeFlyoutReturningFocus} />
                    : present.value.kind === "unified"
                      ? <UnifiedContextPanel sessions={present.value.sessions} peak={peak} initialSessionId={present.value.initialSessionId} state={state} t={t} />
                      : present.value.kind === "browser-desktop-entry"
                        ? (() => {
                            const entryTarget = resolveBrowserEntryTarget(scope);
                            return (
                              <BrowserDesktopEntryPanel
                                executionStatus={browser.executionStatus}
                                commodoreId={entryTarget.commodoreId}
                                objectiveId={entryTarget.objectiveId}
                                onClose={() => closeFlyoutReturningFocus()}
                              />
                            );
                          })()
                        : <ContextCard session={present.value.session} open forced state={state} t={t} />}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function RailPanel({ item, t, onClose }: { readonly item: ContextRailExtraItem; readonly t: Translate; readonly onClose: () => void }) {
  const close = () => {
    if (item.id === "routines" && consumeTheaterInboxReturnCallback("routines")) {
      setContextFlyout(null);
      return;
    }
    onClose();
  };
  return (
    <section className="context-rail-panel" aria-label={item.panelTitle}>
      <header className="context-rail-panel-head">
        <div className="context-rail-panel-title-group">
          <strong className="context-rail-panel-title">{item.panelTitle}</strong>
          {item.panelSubtitle ? <span className="context-rail-panel-sub">{item.panelSubtitle}</span> : null}
        </div>
        <div className="context-rail-panel-actions">
          {item.panelActions}
          <button
            type="button"
            className="context-rail-panel-close"
            aria-label={t("conversation.rail.closePanel")}
            title={t("conversation.rail.closePanel")}
            onClick={close}
          >✕</button>
        </div>
      </header>
      <div className={`context-rail-panel-body${item.panelFlush ? " is-flush" : ""}`}>
        {item.render(close)}
      </div>
      {item.panelFooter ? <footer className="context-rail-panel-foot">{item.panelFooter(close)}</footer> : null}
    </section>
  );
}

function ContextExtraChip({ item, open, onToggle, onHover, onFocusChange }: {
  readonly item: ContextRailExtraItem;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onHover: (hover: boolean) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const isToggle = item.onPress !== undefined;
  const pressed = isToggle ? item.pressed === true : undefined;
  const badgeCount = item.badge !== undefined && item.badge > 0 ? item.badge : 0;
  return (
    <button
      type="button"
      className={`context-rail-chip is-extra${pressed ? " is-pressed" : ""}`}
      data-context-rail-keep
      data-edge-chip={item.id}
      aria-expanded={isToggle ? undefined : open}
      aria-pressed={pressed}
      aria-label={item.label}
      onClick={onToggle}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onFocusChange(true); }}
      onBlur={() => onFocusChange(false)}
    >
      {badgeCount > 0 ? (
        <span className="context-rail-extra-badge" aria-hidden="true">{badgeCount > 99 ? "99+" : badgeCount}</span>
      ) : item.dot ? (
        <span className="context-rail-extra-dot" aria-hidden="true" />
      ) : null}
      <span className="context-rail-extra-icon" aria-hidden="true">{item.icon}</span>
      <span className="context-rail-extra-val">{item.value}</span>
    </button>
  );
}

function UnifiedContextChip({ sessions, peak, open, t, onToggle, onHover, onFocusChange }: {
  readonly sessions: readonly ContextRailSession[];
  readonly peak: { readonly session: ContextRailSession | null; readonly measure: ContextRailMeasure | null; readonly ratio: number };
  readonly open: boolean;
  readonly t: Translate;
  readonly onToggle: () => void;
  readonly onHover: (hover: boolean) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const count = sessions.length;
  const measure = peak.measure;
  const label = measure
    ? t("conversation.rail.unifiedAria", { count: String(count), percent: String(percentOf(measure)) })
    : t("conversation.rail.unifiedUnmeasuredAria", { count: String(count) });
  return (
    <button
      type="button"
      className={`context-rail-chip is-unified${measure?.stale ? " is-stale" : ""}${toneOf(measure)}`}
      data-context-rail-keep
      data-context-unified=""
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onFocusChange(true); }}
      onBlur={() => onFocusChange(false)}
    >
      <span className="context-rail-unified-count" aria-hidden="true">{count}</span>
      <span className="context-rail-ring">
        <ContextRing ratio={peak.ratio} unmeasured={measure === null} />
        <span className="context-rail-ring-face">
          <span className={`context-rail-pct context-rail-unified-ring-pct${measure ? "" : " is-none"}`}>
            {measure ? `${percentOf(measure)}%` : "—"}
          </span>
        </span>
      </span>
      <span className="context-rail-extra-val">{t("conversation.rail.shortTitle")}</span>
    </button>
  );
}

function UnifiedContextPanel({ sessions, peak, initialSessionId, state, t }: {
  readonly sessions: readonly ContextRailSession[];
  readonly peak: { readonly session: ContextRailSession | null; readonly measure: ContextRailMeasure | null; readonly ratio: number };
  readonly initialSessionId: string | null;
  readonly state: ContextRailState;
  readonly t: Translate;
}) {
  const [expandedId, setExpandedId] = React.useState<string | null>(initialSessionId);
  React.useEffect(() => {
    if (initialSessionId !== null) setExpandedId(initialSessionId);
  }, [initialSessionId]);
  const close = () => setContextFlyout(null);
  const subtitle = peak.measure
    ? t("conversation.rail.unifiedSubtitle", { count: String(sessions.length), percent: String(percentOf(peak.measure)) })
    : t("conversation.rail.unifiedSubtitleUnmeasured", { count: String(sessions.length) });
  return (
    <section className="context-rail-panel context-rail-unified-panel" aria-label={t("conversation.rail.title")}>
      <header className="context-rail-panel-head">
        <div className="context-rail-panel-title-group">
          <strong className="context-rail-panel-title">{t("conversation.rail.title")}</strong>
          <span className="context-rail-panel-sub">{subtitle}</span>
        </div>
        <div className="context-rail-panel-actions">
          <button
            type="button"
            className="context-rail-panel-close"
            aria-label={t("conversation.rail.closePanel")}
            title={t("conversation.rail.closePanel")}
            onClick={close}
          >✕</button>
        </div>
      </header>
      <div className="context-rail-panel-body is-flush">
        <div className="context-rail-unified-list" role="list">
          {sessions.map((session) => {
            const measure = session.measure;
            const expanded = expandedId === session.id;
            const pct = measure ? percentOf(measure) : null;
            const tone = toneOf(measure);
            const barWidth = `${Math.max(0, Math.min(100, ratioOf(measure) * 100)).toFixed(1)}%`;
            const detailId = `context-rail-unified-detail-${session.id}`;
            return (
              <div
                key={session.id}
                role="listitem"
                className={`context-rail-unified-item${expanded ? " is-expanded" : ""}${session.focus ? " is-focus" : ""}${tone}`}
              >
                <button
                  type="button"
                  className="context-rail-unified-head"
                  aria-expanded={expanded}
                  aria-controls={detailId}
                  onClick={() => setExpandedId((current) => (current === session.id ? null : session.id))}
                >
                  <span className="context-rail-unified-avatar" aria-hidden="true">{session.avatar}</span>
                  <span className="context-rail-unified-meta">
                    <span className="context-rail-unified-name">{session.name}</span>
                    <span className="context-rail-unified-tokens">
                      {measure ? summaryOf(measure) : t("conversation.rail.unmeasuredShort")}
                    </span>
                    <span className="context-rail-unified-bar" aria-hidden="true">
                      <i className={`context-rail-unified-bar-fill${tone}`} style={{ width: barWidth }} />
                    </span>
                  </span>
                  <span className={`context-rail-unified-pct${measure ? "" : " is-none"}${tone}`}>
                    {pct !== null ? `${pct}%` : "—"}
                  </span>
                  <ChevronGlyph direction={expanded ? "down" : "right"} className="context-rail-chev" />
                </button>
                {expanded ? (
                  <div id={detailId} className="context-rail-unified-detail">
                    {session.actions && session.actions.length > 0 ? (
                      <div className="context-rail-unified-actions">
                        {session.actions.map((action) => (
                          <button
                            key={action.id}
                            type="button"
                            className={`context-rail-unified-action${action.active ? " is-active" : ""}`}
                            onClick={() => {
                              close();
                              action.onPress();
                            }}
                          >
                            {action.label}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    <div className="context-rail-unified-card-body">
                      {measure
                        ? <ContextBody sessionId={session.id} measure={measure} footnote={session.footnote} state={state} t={t} />
                        : <p className="context-rail-muted">{t("conversation.rail.unmeasured")}</p>}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function ContextChip({ session, open, t, onToggle, onHover, onFocusChange }: {
  readonly session: ContextRailSession;
  readonly open: boolean;
  readonly t: Translate;
  readonly onToggle: () => void;
  readonly onHover: (hover: boolean) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const measure = session.measure;
  const label = chipLabel(session, t);
  return (
    <button
      type="button"
      className={`context-rail-chip${measure?.stale ? " is-stale" : ""}${toneOf(measure)}`}
      data-context-rail-keep
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onFocusChange(true); }}
      onBlur={() => onFocusChange(false)}
    >
      <span className="context-rail-ring">
        <ContextRing ratio={ratioOf(measure)} unmeasured={measure === null} />
        <span className="context-rail-ring-face">{session.avatar}</span>
      </span>
      <span className={`context-rail-pct${measure ? "" : " is-none"}`}>{measure ? `${percentOf(measure)}%` : "—"}</span>
    </button>
  );
}

/** 지름 40px 링. 측정 전에는 채움 없이 점선만 그린다. */
function ContextRing({ ratio, unmeasured }: { readonly ratio: number; readonly unmeasured: boolean }) {
  const radius = 17;
  const circumference = 2 * Math.PI * radius;
  const filled = Math.max(0, Math.min(1, ratio)) * circumference;
  return (
    <svg className="context-rail-ring-arc" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
      {unmeasured ? (
        <circle className="context-rail-ring-track is-dashed" cx="20" cy="20" r={radius} strokeDasharray="2 3" />
      ) : (
        <>
          <circle className="context-rail-ring-track" cx="20" cy="20" r={radius} />
          <circle className="context-rail-ring-fill" cx="20" cy="20" r={radius} strokeLinecap="round" strokeDasharray={`${filled.toFixed(2)} ${circumference.toFixed(2)}`} />
        </>
      )}
    </svg>
  );
}

export function chipLabel(session: ContextRailSession, t: Translate): string {
  if (!session.measure) return t("conversation.rail.chipUnmeasured", { name: session.name });
  return t("conversation.rail.chipAria", { name: session.name, percent: String(percentOf(session.measure)), summary: summaryOf(session.measure) });
}

export function ratioOf(measure: ContextRailMeasure | null): number {
  return measure && measure.max > 0 ? measure.occupied / measure.max : 0;
}

export function percentOf(measure: ContextRailMeasure): number {
  return Math.round(ratioOf(measure) * 100);
}

function summaryOf(measure: ContextRailMeasure): string {
  return `${formatTokens(measure.occupied)} / ${formatTokens(measure.max)}`;
}

/**
 * 카드가 어느 계단에 서는지. quota 레일이 쓰는 세 단계를 그대로 물려받는다. 자동 압축이 켜져 있으면 임계선이 곧 위험선이고, 꺼져 있으면
 * 창을 다 쓰는 것 자체가 한계이므로 고정 비율로 돌아간다.
 */
export function toneOf(measure: ContextRailMeasure | null): "" | " is-warn" | " is-critical" {
  if (!measure || measure.max <= 0) return "";
  const limit = measure.compactAt !== undefined ? measure.compactAt / measure.max : 1;
  const ratio = measure.occupied / measure.max;
  if (ratio >= limit * 0.97) return " is-critical";
  if (ratio >= limit * 0.75) return " is-warn";
  return "";
}

/** 토큰 수를 사람이 읽는 크기로. 정확한 자릿수가 아니라 규모를 읽히는 표면이라 천 단위에서 접고, 백만은 M으로 적는다. */
function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(Math.round(tokens));
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    const text = millions < 10 ? millions.toFixed(1) : String(Math.round(millions));
    return `${text.endsWith(".0") ? text.slice(0, -2) : text}M`;
  }
  const thousands = tokens / 1_000;
  return thousands < 10 ? `${thousands.toFixed(1)}k` : `${Math.round(thousands)}k`;
}

/** 큰 사용량 줄의 점유 — 만 단위도 소수 한 자리를 남겨 125.9k 가 126k 로 둥글어지지 않게 한다. */
function formatPreciseTokens(tokens: number): string {
  if (tokens >= 1_000_000 || tokens < 1_000) return formatTokens(tokens);
  const text = (tokens / 1_000).toFixed(1);
  return `${text.endsWith(".0") ? text.slice(0, -2) : text}k`;
}

/** 호스트가 보내는 범주 이름. 모르면 회색이다. */
const CATEGORY_CLASS: Readonly<Record<string, string>> = {
  Messages: "is-messages",
  "Conversation and other": "is-messages",
  "MCP tools": "is-mcp",
  "System prompt": "is-prompt",
  Skills: "is-skills",
  "System tools": "is-tools",
  "MCP server instructions": "is-instructions",
};

function categoryClass(name: string): string {
  return CATEGORY_CLASS[name] ?? "is-other";
}

export function ContextCard({ session, open, forced, state, t }: {
  readonly session: ContextRailSession;
  readonly open: boolean;
  /** 떠 있는 카드는 접히지 않는다. */
  readonly forced: boolean;
  readonly state: ContextRailState;
  readonly t: Translate;
}) {
  const measure = session.measure;
  const shown = forced || open;
  const summary = measure ? `${summaryOf(measure)} · ${percentOf(measure)}%` : t("conversation.rail.unmeasuredShort");
  const bodyId = `context-rail-card-${session.id}`;
  return (
    <section
      className={`context-rail-card${session.focus ? " is-focus" : ""}${measure ? toneOf(measure) : ""}${measure?.stale ? " is-stale" : ""}`}
      aria-label={t("conversation.rail.cardAria", { name: session.name })}
    >
      {forced ? (
        <div className="context-rail-card-head is-static">
          <span className="context-rail-card-name">{session.name}</span>
          {/* 측정값이 있으면 큰 사용량 줄이 요약을 대신한다. 측정 전만 머리 줄에 짧은 말을 남긴다. */}
          {measure ? null : <span className="context-rail-card-sum">{summary}</span>}
        </div>
      ) : (
        <button type="button" className="context-rail-card-head" aria-expanded={shown} aria-controls={bodyId} onClick={() => toggleContextCard(session.id, session.focus)}>
          <span className="context-rail-chev" aria-hidden="true">{shown ? "▾" : "▸"}</span>
          <span className="context-rail-card-name">{session.name}</span>
          <span className="context-rail-card-sum">{summary}</span>
        </button>
      )}
      {shown ? (
        <div className="context-rail-card-body" id={bodyId}>
          {measure ? <ContextBody sessionId={session.id} measure={measure} footnote={session.footnote} state={state} t={t} /> : <p className="context-rail-muted">{t("conversation.rail.unmeasured")}</p>}
        </div>
      ) : null}
    </section>
  );
}

function ContextBody({ sessionId, measure, footnote, state, t }: {
  readonly sessionId: string;
  readonly measure: ContextRailMeasure;
  readonly footnote: string | undefined;
  readonly state: ContextRailState;
  readonly t: Translate;
}) {
  const rows = [...measure.slices].sort((left, right) => right.tokens - left.tokens);
  const estimated = measure.breakdownSource === "estimated";
  const labelOf = (name: string) => {
    if (!estimated) return name;
    switch (name) {
      case "Conversation and other": return t("conversation.rail.conversationOther");
      case "System prompt": return t("conversation.rail.systemPrompt");
      case "MCP tools": return t("conversation.rail.mcpTools");
      case "Skills": return t("conversation.rail.skills");
      default: return name;
    }
  };
  const reserved = measure.reserved ?? 0;
  // 내역은 마지막 측정의 것이고 총량은 그보다 새롭다. 그 차이는 아직 분해를 모르는 몫이므로 한 행으로 세운다.
  const measured = rows.reduce((sum, row) => sum + row.tokens, 0);
  const hasBreakdown = rows.length > 0;
  const pending = hasBreakdown ? Math.max(0, measure.occupied - measured) : 0;
  const free = Math.max(0, measure.max - measure.occupied - reserved);
  const share = (tokens: number) => `${((tokens / measure.max) * 100).toFixed(1)}%`;
  const widthOf = (tokens: number) => ({ width: `${(tokens / measure.max) * 100}%` });
  return (
    <>
      <div className="context-rail-big">
        <strong>{t("conversation.rail.usedBig", { percent: String(percentOf(measure)) })}</strong>
        <span>{measure.totalSource === "estimated" ? t("conversation.rail.estimate") + " " : null}{formatPreciseTokens(measure.occupied)} / {formatTokens(measure.max)}</span>
      </div>
      <div className="context-rail-bar" role="img" aria-label={summaryOf(measure)}>
        {hasBreakdown
          ? rows.map((row) => <i key={row.name} className={categoryClass(row.name)} style={widthOf(row.tokens)} />)
          : <i className="is-other" style={widthOf(measure.occupied)} />}
        {pending > 0 ? <i className="is-pending" style={widthOf(pending)} /> : null}
        {reserved > 0 ? <i className="is-reserved" style={widthOf(reserved)} /> : null}
      </div>
      {estimated && hasBreakdown ? <p className="context-rail-muted">{t("conversation.rail.estimatedBreakdown")}</p> : null}
      <ul className="context-rail-rows">
        {hasBreakdown
          ? rows.map((row) => (
            <li key={row.name}>
              <span className={`context-rail-swatch ${categoryClass(row.name)}`} aria-hidden="true" />
              <span className="context-rail-name" title={labelOf(row.name)}>{labelOf(row.name)}</span>
              <span className="context-rail-tokens">{formatTokens(row.tokens)}</span>
              <span className="context-rail-share">{share(row.tokens)}</span>
            </li>
          ))
          : (
            <li>
              <span className="context-rail-swatch is-other" aria-hidden="true" />
              <span className="context-rail-name">{t("conversation.rail.used")}</span>
              <span className="context-rail-tokens">{formatTokens(measure.occupied)}</span>
              <span className="context-rail-share">{share(measure.occupied)}</span>
            </li>
          )}
        {pending > 0 ? (
          <li>
            <span className="context-rail-swatch is-pending" aria-hidden="true" />
            <span className="context-rail-name">{t("conversation.rail.pending")}</span>
            <span className="context-rail-tokens">{formatTokens(pending)}</span>
            <span className="context-rail-share">{share(pending)}</span>
          </li>
        ) : null}
        {reserved > 0 ? (
          <li className="is-gap">
            <span className="context-rail-swatch is-reserved" aria-hidden="true" />
            <span className="context-rail-name">{t("conversation.rail.reserved")}</span>
            <span className="context-rail-tokens">{formatTokens(reserved)}</span>
            <span className="context-rail-share">{share(reserved)}</span>
          </li>
        ) : null}
        <li className={`is-free${reserved > 0 ? "" : " is-gap"}`}>
          <span className="context-rail-swatch is-free" aria-hidden="true" />
          <span className="context-rail-name">{t("conversation.rail.free")}</span>
          <span className="context-rail-tokens">{formatTokens(free)}</span>
          <span className="context-rail-share">{share(free)}</span>
        </li>
      </ul>
      <FileDetail sessionId={sessionId} rows={measure.memoryFiles} state={state} t={t} />
      <McpDetail sessionId={sessionId} rows={measure.mcpTools} state={state} t={t} />
      <SkillDetail sessionId={sessionId} rows={measure.skills} state={state} t={t} />
      <p className="context-rail-foot">{footnote ?? t(hasBreakdown ? "conversation.rail.foot" : "conversation.rail.footTotalOnly")}</p>
    </>
  );
}

/** 아직 문맥에 실리지 않은 항목은 0토큰으로 온다. 그 줄은 창을 나눠 갖는 몫이 아니라 목록일 뿐이라 숨긴다. */
function spentRows(rows: readonly ContextRailRow[]): ContextRailRow[] {
  return rows.filter((row) => row.tokens > 0).sort((left, right) => right.tokens - left.tokens);
}

function FileDetail({ sessionId, rows, state, t }: { readonly sessionId: string; readonly rows: readonly ContextRailRow[]; readonly state: ContextRailState; readonly t: Translate }) {
  const spent = spentRows(rows);
  if (spent.length === 0) return null;
  const key = `${sessionId}:mem`;
  const open = state.details.has(key);
  return (
    <div className="context-rail-detail">
      <DetailHead open={open} label={t("conversation.rail.memoryFiles")} tokens={spent.reduce((sum, row) => sum + row.tokens, 0)} count={spent.length} onToggle={() => toggleContextDetail(key)} />
      {open ? (
        <ul className="context-rail-rows is-sub">
          {spent.map((row) => (
            <li key={row.name}>
              <span className="context-rail-name" title={row.name}>{row.name}</span>
              <span className="context-rail-tokens">{formatTokens(row.tokens)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type OriginSection = ContextRowOrigin | "other";
type OriginIconKind = "fleet" | "plugin" | "home" | "account" | "project" | "managed" | "builtin" | "other";

interface ResolvedGroupMeta {
  readonly section: OriginSection;
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly icon: OriginIconKind;
  readonly hint?: string;
}

const ORIGIN_SECTION_ORDER: readonly OriginSection[] = ["fleet", "fleet_plugin", "home", "project", "managed", "builtin", "other"];

const KNOWN_FLEET_MCP_SERVERS: ReadonlySet<string> = new Set([
  "fleet-commodore",
  "fleet-commander",
  "fleet-member",
  "fleet-browser",
  "fleet-chrome",
  "fleet-computer-use",
  "fleet-models",
]);

function originSectionLabel(section: OriginSection, t: Translate): string {
  switch (section) {
    case "fleet": return t("conversation.rail.origin.fleet");
    case "fleet_plugin": return t("conversation.rail.origin.fleet_plugin");
    case "home": return t("conversation.rail.origin.home");
    case "project": return t("conversation.rail.origin.project");
    case "managed": return t("conversation.rail.origin.managed");
    case "builtin": return t("conversation.rail.origin.builtin");
    default: return t("conversation.rail.origin.other");
  }
}

function originIconOf(section: OriginSection, originKind: ContextRailRow["originKind"]): OriginIconKind {
  if (section === "home") {
    if (originKind === "account") return "account";
    if (originKind === "plugin") return "plugin";
    return "home";
  }
  if (section === "fleet_plugin") return "plugin";
  if (section === "other" && originKind === "plugin") return "plugin";
  return section;
}

function originHintOf(section: OriginSection, originKind: ContextRailRow["originKind"], t: Translate): string | undefined {
  if (section === "home" && originKind === "plugin") return t("conversation.rail.originHint.homePlugin");
  if (section === "home" && originKind === "account") return t("conversation.rail.originHint.account");
  if (section === "project" && originKind === "local") return t("conversation.rail.originHint.local");
  return undefined;
}

/** 구버전 저널·서버 폴백용 MCP 서버 표시명 정리(`claude_ai_*`, `plugin_<X>_<X>`). */
function fallbackMcpServerDisplay(server: string): { readonly section: OriginSection; readonly originKind?: ContextRailRow["originKind"]; readonly label: string } {
  if (KNOWN_FLEET_MCP_SERVERS.has(server)) return { section: "fleet", label: server };
  if (server.startsWith("claude_ai_")) {
    const cleaned = server.slice("claude_ai_".length).replace(/_+/g, " ").trim();
    return { section: "home", originKind: "account", label: cleaned || server };
  }
  if (server.startsWith("claude.ai ")) {
    const cleaned = server.slice("claude.ai ".length).trim();
    return { section: "home", originKind: "account", label: cleaned || server };
  }
  if (server.startsWith("plugin_")) {
    const rest = server.slice("plugin_".length);
    if (rest.length >= 3 && rest.length % 2 === 1) {
      const mid = (rest.length - 1) / 2;
      if (rest[mid] === "_" && rest.slice(0, mid).toLowerCase() === rest.slice(mid + 1).toLowerCase()) {
        return { section: "other", originKind: "plugin", label: rest.slice(0, mid) };
      }
    }
    return { section: "other", originKind: "plugin", label: rest || server };
  }
  return { section: "other", label: server };
}

function McpDetail({ sessionId, rows, state, t }: { readonly sessionId: string; readonly rows: readonly ContextRailRow[]; readonly state: ContextRailState; readonly t: Translate }) {
  return (
    <GroupedDetail
      detailKey={`${sessionId}:mcp`}
      label={t("conversation.rail.mcpTools")}
      rows={rows}
      groupOf={(row): ResolvedGroupMeta => {
        const rawServer = row.server ?? "";
        const fallback = rawServer ? fallbackMcpServerDisplay(rawServer) : { section: "other" as const, label: "—" };
        const section: OriginSection = row.origin ?? fallback.section;
        const originKind = row.originKind ?? fallback.originKind;
        const label = row.groupLabel || fallback.label || "—";
        const hint = originHintOf(section, originKind, t);
        const title = rawServer && rawServer !== label ? `${label} (${rawServer})` : label;
        return {
          section,
          id: `${section}:${rawServer || label}`,
          label,
          title,
          icon: originIconOf(section, originKind),
          ...(hint ? { hint } : {}),
        };
      }}
      rowLabel={(row) => toolLabel(row.name, row.server ?? "")}
      countTitle={(count) => t(count === 1 ? "conversation.rail.toolCount_one" : "conversation.rail.toolCount_other", { count: String(count) })}
      state={state}
      t={t}
    />
  );
}

/**
 * 모델에게 알려 둔 스킬 목록. 출처 섹션(플릿 플러그인·홈·프로젝트 등) 아래에서 묶음마다 접고 편다.
 * Skill 도구로 연 본문은 대화 몫에 들어 여기에 따로 나오지 않는다.
 */
function SkillDetail({ sessionId, rows, state, t }: { readonly sessionId: string; readonly rows: readonly ContextRailRow[]; readonly state: ContextRailState; readonly t: Translate }) {
  return (
    <GroupedDetail
      detailKey={`${sessionId}:skills`}
      label={t("conversation.rail.skills")}
      rows={rows}
      groupOf={(row): ResolvedGroupMeta => {
        const { section, originKind, id, label } = resolveSkillGroup(row, t);
        const hint = originHintOf(section, originKind, t);
        return {
          section,
          id: `${section}:${id}`,
          label: label || "—",
          title: label || "—",
          icon: originIconOf(section, originKind),
          ...(hint ? { hint } : {}),
        };
      }}
      rowLabel={(row) => row.name}
      countTitle={(count) => t(count === 1 ? "conversation.rail.skillCount_one" : "conversation.rail.skillCount_other", { count: String(count) })}
      state={state}
      t={t}
    />
  );
}

/** 서버가 내려준 `origin`을 우선 쓰고, 구버전 저널·서버 응답은 `source`·`plugin`에서 안전하게 폴백한다. */
function resolveSkillGroup(row: ContextRailRow, t: Translate): { readonly section: OriginSection; readonly originKind?: ContextRailRow["originKind"]; readonly id: string; readonly label: string } {
  if (row.origin) {
    if (row.origin === "home") {
      if (row.originKind === "account") {
        return { section: "home", originKind: "account", id: "account", label: row.groupLabel || t("conversation.rail.skillSource.syncedSkills") };
      }
      if (row.originKind === "plugin") {
        const name = row.groupLabel || row.plugin || t("conversation.rail.skillSource.plugin");
        return { section: "home", originKind: "plugin", id: `plugin:${name}`, label: name };
      }
      return { section: "home", originKind: "user", id: "user", label: row.groupLabel || t("conversation.rail.skillSource.userSettings") };
    }
    if (row.origin === "fleet_plugin") {
      const name = row.groupLabel || row.plugin || t("conversation.rail.skillSource.plugin");
      return { section: "fleet_plugin", originKind: "plugin", id: `plugin:${name}`, label: name };
    }
    if (row.origin === "project") {
      const name = row.groupLabel || t("conversation.rail.skillSource.projectSettings");
      return { section: "project", ...(row.originKind ? { originKind: row.originKind } : {}), id: `project:${name}:${row.originKind ?? ""}`, label: name };
    }
    if (row.origin === "managed") {
      return { section: "managed", id: "managed", label: row.groupLabel || t("conversation.rail.skillSource.policySettings") };
    }
    if (row.origin === "builtin") {
      return { section: "builtin", id: "builtin", label: row.groupLabel || t("conversation.rail.skillSource.builtIn") };
    }
    return { section: row.origin, ...(row.originKind ? { originKind: row.originKind } : {}), id: row.groupLabel || row.source || "", label: row.groupLabel || row.source || "—" };
  }

  // 하위 호환 폴백 (옛 저널/구버전 서버)
  if (row.source === "syncedSkills") {
    return { section: "home", originKind: "account", id: "account", label: t("conversation.rail.skillSource.syncedSkills") };
  }
  if (row.plugin && row.plugin.toLowerCase() === "home-skills") {
    return { section: "home", originKind: "user", id: "user", label: t("conversation.rail.skillSource.userSettings") };
  }
  if (row.plugin) {
    return { section: "other", originKind: "plugin", id: `plugin:${row.plugin}`, label: row.plugin };
  }
  switch (row.source) {
    case "userSettings": return { section: "home", originKind: "user", id: "user", label: t("conversation.rail.skillSource.userSettings") };
    case "projectSettings": return { section: "project", id: "project", label: t("conversation.rail.skillSource.projectSettings") };
    case "localSettings": return { section: "project", originKind: "local", id: "local", label: t("conversation.rail.skillSource.projectSettings") };
    case "policySettings": return { section: "managed", id: "managed", label: t("conversation.rail.skillSource.policySettings") };
    case "built-in":
    case "bundled": return { section: "builtin", id: "builtin", label: t("conversation.rail.skillSource.builtIn") };
    case "plugin": return { section: "other", originKind: "plugin", id: "plugin", label: t("conversation.rail.skillSource.plugin") };
    default: return { section: "other", id: `source:${row.source ?? ""}`, label: row.source ?? "" };
  }
}

/**
 * 출처 섹션이 있는 접는 줄 — 머리 줄 아래에 비어 있지 않은 출처 섹션(고정 체계 순, 소계 포함)이 서고,
 * 각 섹션 안에서 묶음(의미 아이콘·이름·토큰·개수)을 접고 편다. 섹션 안의 묶음과 행은 토큰이 큰 순서다.
 */
function GroupedDetail({ detailKey, label, rows, groupOf, rowLabel, countTitle, state, t }: {
  readonly detailKey: string;
  readonly label: string;
  readonly rows: readonly ContextRailRow[];
  readonly groupOf: (row: ContextRailRow) => ResolvedGroupMeta;
  readonly rowLabel: (row: ContextRailRow) => string;
  readonly countTitle: (count: number) => string;
  readonly state: ContextRailState;
  readonly t: Translate;
}) {
  const spent = spentRows(rows);
  if (spent.length === 0) return null;
  const bySection = new Map<OriginSection, Map<string, ResolvedGroupMeta & { rows: ContextRailRow[] }>>();
  for (const row of spent) {
    const meta = groupOf(row);
    let groupsMap = bySection.get(meta.section);
    if (!groupsMap) { groupsMap = new Map(); bySection.set(meta.section, groupsMap); }
    const held = groupsMap.get(meta.id);
    if (held) held.rows.push(row);
    else groupsMap.set(meta.id, { ...meta, rows: [row] });
  }
  const sections = ORIGIN_SECTION_ORDER.flatMap((origin) => {
    const groupsMap = bySection.get(origin);
    if (!groupsMap || groupsMap.size === 0) return [];
    const groups = [...groupsMap.values()]
      .map((group) => ({ ...group, tokens: group.rows.reduce((sum, row) => sum + row.tokens, 0) }))
      .sort((left, right) => right.tokens - left.tokens);
    const tokens = groups.reduce((sum, group) => sum + group.tokens, 0);
    const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
    return [{ origin, groups, tokens, count }];
  });
  const totalTokens = sections.reduce((sum, section) => sum + section.tokens, 0);
  const open = state.details.has(detailKey);
  return (
    <div className="context-rail-detail">
      <DetailHead open={open} label={label} tokens={totalTokens} count={spent.length} onToggle={() => toggleContextDetail(detailKey)} />
      {open ? sections.map((section) => (
        <div className="context-rail-origin-section" key={section.origin}>
          <div className="context-rail-origin-head">
            <span className="context-rail-origin-label">{originSectionLabel(section.origin, t)}</span>
            <span className="context-rail-origin-sub">{formatTokens(section.tokens)} · {section.count}</span>
          </div>
          {section.groups.map((group) => {
            const groupKey = `${detailKey}:${group.id}`;
            const groupOpen = state.details.has(groupKey);
            return (
              <div className="context-rail-server" key={group.id}>
                <button type="button" className="context-rail-detail-head is-server" aria-expanded={groupOpen} onClick={() => toggleContextDetail(groupKey)}>
                  <RailChevron open={groupOpen} />
                  <OriginGlyph kind={group.icon} />
                  <span className="context-rail-name" title={group.title}>{group.label}</span>
                  {group.hint ? <span className="context-rail-origin-hint">{group.hint}</span> : null}
                  <span className="context-rail-tokens">{formatTokens(group.tokens)}</span>
                  <span className="context-rail-count" title={countTitle(group.rows.length)}>{group.rows.length}</span>
                </button>
                {groupOpen ? (
                  <ul className="context-rail-rows is-sub">
                    {group.rows.map((row) => (
                      <li key={row.name}>
                        <span className="context-rail-name" title={row.name}>{rowLabel(row)}</span>
                        <span className="context-rail-tokens">{formatTokens(row.tokens)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>
      )) : null}
    </div>
  );
}

/** 출처별 의미 아이콘(13px 단색 선화). 글자 상자 대신 출처 종류를 한눈에 구분한다. */
function OriginGlyph({ kind }: { readonly kind: OriginIconKind }) {
  return (
    <span className="context-rail-origin-glyph" aria-hidden="true">
      {kind === "fleet" ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2.2 13 5v6l-5 2.8L3 11V5l5-2.8Z" />
          <path d="M8 8v5.8M8 8l5-3M8 8 3 5" />
        </svg>
      ) : kind === "plugin" ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6.2 2.8h3.6v2a1.3 1.3 0 1 0 2.2 1h1.2v3.6h-2a1.3 1.3 0 1 0-1 2.2v1.6H6.6v-2a1.3 1.3 0 1 1-2.2-1H2.8V6.6h2a1.3 1.3 0 1 1 1.4-2.1V2.8Z" />
        </svg>
      ) : kind === "home" ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 7.5 8 2.8l5.5 4.7" />
          <path d="M4.2 6.8v6.2h7.6V6.8" />
        </svg>
      ) : kind === "account" ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.6 12.2h7a2.6 2.6 0 0 0 .4-5.1A3.7 3.7 0 0 0 5 5.8a2.9 2.9 0 0 0-.4 6.4Z" />
        </svg>
      ) : kind === "project" ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.2 4.4A1.2 1.2 0 0 1 3.4 3.2h3l1.3 1.5h4.9a1.2 1.2 0 0 1 1.2 1.2v6a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.4Z" />
        </svg>
      ) : kind === "managed" ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2.3 12.8 4v3.8c0 3-2 5-4.8 5.9-2.8-.9-4.8-2.9-4.8-5.9V4L8 2.3Z" />
        </svg>
      ) : kind === "builtin" ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="m8 2.6 5.2 2.8L8 8.2 2.8 5.4 8 2.6Z" />
          <path d="m2.8 8.2 5.2 2.8 5.2-2.8M2.8 10.8 8 13.6l5.2-2.8" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4">
          <circle cx="8" cy="8" r="3.2" />
        </svg>
      )}
    </span>
  );
}

/** 그룹·출처 행의 접기 표식. 채운 삼각형 대신 선 꺾쇠. 세션 카드 머리는 그대로 둔다. */
function RailChevron({ open }: { readonly open: boolean }) {
  return <ChevronGlyph direction={open ? "down" : "right"} className="context-rail-chev" />;
}

function DetailHead({ open, label, tokens, count, onToggle }: { readonly open: boolean; readonly label: string; readonly tokens: number; readonly count: number; readonly onToggle: () => void }) {
  return (
    <button type="button" className="context-rail-detail-head" aria-expanded={open} onClick={onToggle}>
      <RailChevron open={open} />
      <span className="context-rail-name">{label}</span>
      <span className="context-rail-tokens">{formatTokens(tokens)}</span>
      <span className="context-rail-count">{count}</span>
    </button>
  );
}

/** 도구 이름만 — SDK 는 `mcp__<서버>__<도구>` 로 말하고, 서버는 묶음 머리가 이미 말한다. */
function toolLabel(name: string, server: string): string {
  const prefix = `mcp__${server.replace(/[^a-zA-Z0-9_-]/g, "_")}__`;
  if (server !== "" && name.startsWith(prefix)) return name.slice(prefix.length);
  const match = /^mcp__.+?__(.+)$/.exec(name);
  return match ? match[1]! : name;
}

/** 원호 하나 — 눈금도 라벨도 없이 규모만 세운다. 인라인 칩이 쓴다. */
export function ContextArc({ ratio, size }: { readonly ratio: number; readonly size: number }) {
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const filled = Math.max(0, Math.min(1, ratio)) * circumference;
  return (
    <svg className="context-rail-arc" viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <circle className="context-rail-arc-track" cx="8" cy="8" r={radius} />
      <circle className="context-rail-arc-fill" cx="8" cy="8" r={radius} strokeDasharray={`${filled.toFixed(2)} ${circumference.toFixed(2)}`} />
    </svg>
  );
}
