import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import {
  createRemoteStreamClient,
  RemoteStreamCanvas,
  type RemoteStreamTargetSession,
  type RemoteStreamTargetSnapshot,
} from "../../../foundation/remote-stream/index.js";
import {
  useCommodoreBrowserPreviews,
  useCommodoreComputerShareActive,
  useManagedDesktopConnection,
} from "../../computer-use/client/computer-screen-share.js";
import { useBrowserEngine } from "./browser-engine.js";
import { openBrowserTab, useDockedBrowserTabId } from "./browser-surface.js";
import { getT as getBrowserT } from "./i18n.js";
import "./browser-tab-preview.css";

const CARD_DEFAULT_WIDTH = 264;
const CARD_DEFAULT_STAGE_RATIO = 16 / 10;
const CARD_HEAD_FALLBACK_HEIGHT = 60;
const CARD_DEFAULT_HEIGHT = Math.round(CARD_HEAD_FALLBACK_HEIGHT + CARD_DEFAULT_WIDTH / CARD_DEFAULT_STAGE_RATIO);
const CARD_MIN_WIDTH = 168;
const CARD_MIN_HEIGHT = 128;
const CARD_GAP = 10;
const CARD_EDGE_MARGIN = 12;
const MIN_FRAME_RATIO = 0.58;
const MAX_FRAME_RATIO = 2.2;
const COMPUTER_SHARE_WIDE_OFFSET = 268;
const COMPUTER_SHARE_NARROW_BREAKPOINT = 560;
const COMPUTER_SHARE_NARROW_OFFSET = 156;

function subscribeActiveServerChanges(listener: () => void): () => void {
  return subscribeActiveServer(() => {
    listener();
  }, { immediate: false });
}

function chromeTopInset(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).getPropertyValue("--m-chrome-top")) || 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 인자 없는 브라우저 도구 이름을 현재 언어 라벨 한 줄로 옮긴다.
 * 지난 동작 기록이나 인자 내용은 표시하지 않는다.
 */
export function formatBrowserPreviewAction(
  action: string | null,
  t: ReturnType<typeof getBrowserT>,
): string {
  switch (action) {
    case "navigate":
      return t("terminal.browser.preview.action.navigate");
    case "act":
    case "computer":
      return t("terminal.browser.preview.action.interact");
    case "form_input":
      return t("terminal.browser.preview.action.input");
    case "wait_for":
      return t("terminal.browser.preview.action.wait");
    case "observe":
    case "read_page":
    case "find":
    case "get_page_text":
      return t("terminal.browser.preview.action.read");
    case "capture":
      return t("terminal.browser.preview.action.capture");
    case "resize_window":
      return t("terminal.browser.preview.action.resize");
    case "tabs_create":
    case "tabs_select":
    case "tabs_close":
    case "tabs_context":
    case "compare_tabs":
      return t("terminal.browser.preview.action.tabs");
    case "read_console_messages":
    case "read_network_requests":
    case "javascript_tool":
      return t("terminal.browser.preview.action.inspect");
    case "browser_batch":
      return t("terminal.browser.preview.action.batch");
    case "handoff":
      return t("terminal.browser.handoff.badge");
    default:
      return t("terminal.browser.preview.action.default");
  }
}

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

function dismissOpenHeaderPopovers(anchor: Element | null): void {
  if (typeof document === "undefined") return;
  const target = anchor ?? document.body;
  if (!target) return;
  target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
}

function formatDisplayUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname === "/" && !parsed.search && !parsed.hash
      ? ""
      : `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return `${parsed.host}${path}`;
  } catch {
    return trimmed;
  }
}

interface BrowserPreviewStreamLease {
  readonly session: RemoteStreamTargetSession;
  readonly release: () => void;
}

interface BrowserPreviewStreamHost {
  readonly serverId: string;
  readonly acquire: (tabId: string) => BrowserPreviewStreamLease | null;
}

type StreamStatusState = {
  readonly key: string;
  readonly hasFrame: boolean;
  readonly error: boolean;
};
const EMPTY_STREAM_STATUS: StreamStatusState = { key: "", hasFrame: false, error: false };

type CardDimensions = { readonly width: number; readonly height: number };
type ParentLayoutMetrics = {
  readonly width: number;
  readonly height: number;
  readonly inset: number;
  readonly baseBottom: number;
  readonly baseRight: number;
};

const EMPTY_PARENT_METRICS: ParentLayoutMetrics = {
  width: 0,
  height: 0,
  inset: 0,
  baseBottom: CARD_EDGE_MARGIN,
  baseRight: CARD_EDGE_MARGIN,
};

/** 여러 브라우저 미리보기 카드가 겹치지 않도록 우·하 기준 초기 오프셋(px)을 계산한다. */
function computePreviewCardOffsets(
  ids: readonly string[],
  metrics: ParentLayoutMetrics,
  cardSizes: Readonly<Record<string, CardDimensions>>,
  hasComputerShare: boolean,
): readonly { readonly x: number; readonly y: number }[] {
  const shareRight = hasComputerShare && (metrics.width === 0 || metrics.width > COMPUTER_SHARE_NARROW_BREAKPOINT)
    ? COMPUTER_SHARE_WIDE_OFFSET
    : 0;
  const shareBottom = hasComputerShare && metrics.width > 0 && metrics.width <= COMPUTER_SHARE_NARROW_BREAKPOINT
    ? COMPUTER_SHARE_NARROW_OFFSET
    : 0;
  if (ids.length <= 1) return ids.map(() => ({ x: shareRight, y: shareBottom }));

  const availableWidth = metrics.width > 0
    ? Math.max(CARD_DEFAULT_WIDTH, metrics.width - metrics.baseRight - shareRight - CARD_EDGE_MARGIN)
    : 0;

  // 오른쪽에서 왼쪽으로 채우고, 넘치면 위 행으로 올린다(computer-screen-share 규격과 동일).
  const placements: Array<{ readonly x: number; readonly y: number }> = [];
  let cursorX = 0;
  let rowY = 0;
  let rowMaxHeight = 0;

  for (let index = 0; index < ids.length; index += 1) {
    const dim = cardSizes[ids[index]!] ?? { width: CARD_DEFAULT_WIDTH, height: CARD_DEFAULT_HEIGHT };
    if (cursorX > 0 && availableWidth > 0 && cursorX + dim.width > availableWidth) {
      cursorX = 0;
      rowY += rowMaxHeight + CARD_GAP;
      rowMaxHeight = 0;
    }
    let y = shareBottom + rowY;
    if (rowY > 0 && metrics.height > 0) {
      const maxY = Math.max(
        shareBottom + 28,
        metrics.height - metrics.baseBottom - metrics.inset - dim.height - CARD_EDGE_MARGIN,
      );
      y = Math.min(y, maxY);
    }
    placements.push({ x: shareRight + cursorX, y });
    cursorX += dim.width + CARD_GAP;
    rowMaxHeight = Math.max(rowMaxHeight, dim.height);
  }
  return placements;
}

export interface ResolvedBrowserPreviewActor {
  readonly label: string;
  readonly chip: ReactNode;
}

export interface BrowserTabPreviewCardProps {
  /** 사령관 id (`spaceId` 는 `commodore:<id>`). 사령관 채팅 전용이다. */
  readonly commodoreId: string;
  /** 활성 카드 목록의 조작자 표시명·칩을 한 번에 푼다. 표시 칩과 버튼 `aria-label` 이 같은 이름을 쓴다. */
  readonly resolveActors: (previews: readonly BrowserChatPreview[]) => readonly ResolvedBrowserPreviewActor[];
  readonly className?: string;
}

interface BrowserTabPreviewItemProps {
  readonly preview: BrowserChatPreview;
  readonly actorLabel: string;
  readonly actorChip: ReactNode;
  readonly streamHost: BrowserPreviewStreamHost | null;
  readonly index: number;
  readonly total: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly onReportMetrics: (metrics: ParentLayoutMetrics) => void;
  readonly onReportSize: (participantId: string, size: CardDimensions) => void;
  readonly t: ReturnType<typeof getBrowserT>;
}

function BrowserTabPreviewItem({
  preview,
  actorLabel,
  actorChip,
  streamHost,
  index,
  total,
  offsetX,
  offsetY,
  onReportMetrics,
  onReportSize,
  t,
}: BrowserTabPreviewItemProps) {
  const cardRef = useRef<HTMLElement | null>(null);
  const headRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [streamSessionState, setStreamSessionState] = useState<{
    readonly key: string;
    readonly session: RemoteStreamTargetSession;
  } | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamStatusState>(EMPTY_STREAM_STATUS);
  const [frameRatioState, setFrameRatioState] = useState<{ readonly key: string; readonly ratio: number } | null>(null);
  const [position, setPosition] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const positionRef = useRef(position);
  positionRef.current = position;
  const lastBaseBottomRef = useRef(CARD_EDGE_MARGIN);
  const lastBaseRightRef = useRef(CARD_EDGE_MARGIN);
  const [size, setSize] = useState<CardDimensions>({ width: CARD_DEFAULT_WIDTH, height: CARD_DEFAULT_HEIGHT });
  const preferredSize = useRef<CardDimensions | null>(null);
  const [dragging, setDragging] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const handoffExpiresAt = preview.action === "handoff" && typeof preview.handoffExpiresAt === "number" && Number.isFinite(preview.handoffExpiresAt)
    ? preview.handoffExpiresAt
    : null;

  useEffect(() => {
    if (handoffExpiresAt === null) return undefined;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [handoffExpiresAt]);
  const drag = useRef<{
    readonly id: number;
    readonly x: number;
    readonly y: number;
    readonly left: number;
    readonly top: number;
    readonly scaleX: number;
    readonly scaleY: number;
    readonly resizing: boolean;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const previewSpaceId = preview.spaceId;
  const previewOwnerId = preview.ownerId;
  const previewTabId = preview.tabId;
  const previewParticipantId = preview.participantId;
  const frameKey = `${streamHost?.serverId ?? ""}\0${previewSpaceId}\0${previewOwnerId}\0${previewParticipantId}\0${previewTabId}`;
  const frameRatio = frameRatioState && frameRatioState.key === frameKey ? frameRatioState.ratio : null;

  useEffect(() => {
    const element = cardRef.current;
    if (!element) {
      setVisible(false);
      return undefined;
    }
    let intersects = typeof IntersectionObserver === "undefined";
    const update = () => {
      const next = intersects
        && document.visibilityState === "visible"
        && (element.checkVisibility?.({ visibilityProperty: true }) ?? true);
      setVisible(next);
    };
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(([entry]) => {
        intersects = entry?.isIntersecting === true;
        update();
      });
      observer.observe(element);
    } else {
      update();
    }
    document.addEventListener("visibilitychange", update);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", update);
      setVisible(false);
    };
  }, []);

  useEffect(() => {
    if (!visible || !streamHost) {
      setStreamSessionState(null);
      setStreamStatus(EMPTY_STREAM_STATUS);
      return undefined;
    }
    const lease = streamHost.acquire(previewTabId);
    if (!lease) {
      setStreamSessionState(null);
      setStreamStatus(EMPTY_STREAM_STATUS);
      return undefined;
    }
    const initial = lease.session.getSnapshot();
    setStreamSessionState({ key: frameKey, session: lease.session });
    setStreamStatus({
      key: frameKey,
      hasFrame: initial.hasFrame,
      error: initial.phase === "ended" && initial.endReason === "unauthorized",
    });
    return () => {
      setStreamSessionState(null);
      setStreamStatus(EMPTY_STREAM_STATUS);
      lease.release();
    };
  }, [visible, streamHost, frameKey, previewTabId]);

  const handleStreamSnapshot = useCallback((snapshot: RemoteStreamTargetSnapshot) => {
    const nextHasFrame = snapshot.hasFrame;
    const nextError = !nextHasFrame && snapshot.phase === "ended" && snapshot.endReason === "unauthorized";
    setStreamStatus((previous) => (
      previous.key === frameKey && previous.hasFrame === nextHasFrame && previous.error === nextError
        ? previous
        : { key: frameKey, hasFrame: nextHasFrame, error: nextError }
    ));
    const last = snapshot.lastFrame;
    if (last) {
      const w = last.cssWidth && last.cssWidth > 0 ? last.cssWidth : last.width;
      const h = last.cssHeight && last.cssHeight > 0 ? last.cssHeight : last.height;
      if (w > 0 && h > 0) {
        const nextRatio = clamp(w / h, MIN_FRAME_RATIO, MAX_FRAME_RATIO);
        setFrameRatioState((previous) => (
          previous && previous.key === frameKey && Math.abs(previous.ratio - nextRatio) < 0.01
            ? previous
            : { key: frameKey, ratio: nextRatio }
        ));
      }
    }
  }, [frameKey]);

  useEffect(() => {
    const element = cardRef.current;
    const parent = element?.parentElement;
    if (!element || !parent) return undefined;

    const resize = () => {
      const ratio = frameRatio ?? CARD_DEFAULT_STAGE_RATIO;
      const headHeight = headRef.current?.offsetHeight || CARD_HEAD_FALLBACK_HEIGHT;
      const preferred = preferredSize.current;
      const inset = chromeTopInset(element);

      if (index === 0 && positionRef.current === null) {
        const computed = getComputedStyle(element);
        const rawBottom = Number.parseFloat(computed.bottom);
        const rawRight = Number.parseFloat(computed.right);
        if (Number.isFinite(rawBottom) && rawBottom - offsetY > 0) lastBaseBottomRef.current = rawBottom - offsetY;
        if (Number.isFinite(rawRight) && rawRight - offsetX > 0) lastBaseRightRef.current = rawRight - offsetX;
      }
      const baseBottom = lastBaseBottomRef.current;
      const baseRight = lastBaseRightRef.current;
      if (index === 0) {
        onReportMetrics({
          width: parent.clientWidth,
          height: parent.clientHeight,
          inset,
          baseBottom,
          baseRight,
        });
      }

      const hasParentWidth = parent.clientWidth > 0;
      const hasParentHeight = parent.clientHeight > 0;
      const availableWidth = hasParentWidth ? Math.max(CARD_MIN_WIDTH, parent.clientWidth - CARD_EDGE_MARGIN * 2) : CARD_DEFAULT_WIDTH;
      const availableHeight = hasParentHeight ? Math.max(CARD_MIN_HEIGHT, parent.clientHeight - CARD_EDGE_MARGIN * 2 - inset) : Number.POSITIVE_INFINITY;

      // 자동 크기: 실제 라이브 프레임 가로세로비에 맞춰 세로 페이지의 좌우 여백을 줄인다.
      let autoWidth = CARD_DEFAULT_WIDTH;
      let autoStageHeight = Math.round(CARD_DEFAULT_WIDTH / ratio);
      if (ratio < 1) {
        const targetStageHeight = clamp(Math.round(CARD_DEFAULT_WIDTH / Math.max(0.75, ratio)), 176, 260);
        autoStageHeight = targetStageHeight;
        autoWidth = clamp(Math.round(targetStageHeight * ratio), 204, CARD_DEFAULT_WIDTH);
      }
      let width = preferred
        ? clamp(preferred.width, CARD_MIN_WIDTH, hasParentWidth ? availableWidth : preferred.width)
        : clamp(autoWidth, CARD_MIN_WIDTH, availableWidth);
      let height = preferred
        ? clamp(preferred.height, CARD_MIN_HEIGHT, availableHeight)
        : clamp(headHeight + autoStageHeight, CARD_MIN_HEIGHT, availableHeight);

      // 좁은 칸에서 여러 카드가 세로로 쌓일 때 서로 가리지 않게 높이를 맞춘다.
      const singleColumn = hasParentWidth && parent.clientWidth - CARD_EDGE_MARGIN * 2 < CARD_DEFAULT_WIDTH * 2 + CARD_GAP;
      if (total > 1 && singleColumn && !preferred && hasParentHeight) {
        const availableStackHeight = parent.clientHeight - baseBottom - inset - CARD_GAP * (total - 1) - CARD_EDGE_MARGIN;
        const maxPerCardHeight = Math.max(CARD_MIN_HEIGHT, Math.floor(availableStackHeight / total));
        if (height > maxPerCardHeight) {
          height = maxPerCardHeight;
          const stageH = Math.max(56, height - headHeight);
          width = clamp(Math.round(stageH * ratio), CARD_MIN_WIDTH, availableWidth);
        }
      }

      const rounded = { width: Math.round(width), height: Math.round(height) };
      setSize((previous) => (previous.width === rounded.width && previous.height === rounded.height ? previous : rounded));
      if (total > 1) {
        onReportSize(previewParticipantId, rounded);
      }
      if (hasParentWidth && hasParentHeight) {
        setPosition((previous) => previous ? {
          x: Math.max(0, Math.min(previous.x, parent.clientWidth - rounded.width)),
          y: Math.max(inset, Math.min(previous.y, parent.clientHeight - rounded.height)),
        } : null);
      }
    };

    resize();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [frameRatio, previewParticipantId, index, total, offsetX, offsetY, onReportMetrics, onReportSize]);

  useEffect(() => {
    if (!maximized) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMaximized(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [maximized]);

  // 대상·탭·서버가 바뀐 첫 렌더에서도 이전 화면이 새 제목 아래 잠시 비치지 않게 키를 맞춘다.
  const activeSession = streamSessionState && streamSessionState.key === frameKey ? streamSessionState.session : null;
  const activeStatus = streamStatus.key === frameKey ? streamStatus : EMPTY_STREAM_STATUS;
  const displayUrl = formatDisplayUrl(preview.url);
  const titleText = preview.title.trim() || displayUrl || t("terminal.browser.preview.untitled");
  const actionText = formatBrowserPreviewAction(preview.action, t);
  const isHandoff = preview.action === "handoff";
  const handoffRemainingSec = handoffExpiresAt !== null ? Math.max(0, Math.ceil((handoffExpiresAt - nowMs) / 1000)) : null;
  const handoffExpired = isHandoff && handoffRemainingSec !== null && handoffRemainingSec <= 0;
  const handoffReason = isHandoff && typeof preview.handoffReason === "string" && preview.handoffReason.trim().length > 0
    ? preview.handoffReason.trim()
    : null;
  const statusLabel = isHandoff
    ? handoffExpired
      ? `${actionText} · ${t("terminal.browser.handoff.expired")}`
      : handoffRemainingSec !== null
        ? `${actionText} · ${formatCountdown(handoffRemainingSec)}`
        : actionText
    : actionText;
  const statusTooltip = isHandoff && handoffReason ? `${statusLabel} — ${handoffReason}` : statusLabel;

  return (
    <aside
      ref={cardRef}
      className={`browser-tab-preview-card${dragging ? " is-dragging" : ""}${maximized ? " is-maximized" : ""}`}
      data-browser-preview-owner={preview.ownerId}
      data-browser-preview-participant={preview.participantId}
      data-browser-preview-space={preview.spaceId}
      data-browser-preview-tab={preview.tabId}
      data-browser-preview-index={index}
      aria-label={t("terminal.browser.preview.cardAria", { actor: actorLabel, title: titleText })}
      style={maximized
        ? {
            inset: "var(--m-chrome-top, 0px) 0 0 0",
            width: "100%",
            height: "calc(100% - var(--m-chrome-top, 0px))",
            maxWidth: "100%",
            maxHeight: "calc(100% - var(--m-chrome-top, 0px))",
          }
        : {
            width: size.width,
            height: size.height,
            ...(position
              ? { left: position.x, top: position.y, right: "auto", bottom: "auto" }
              : {
                  ...(offsetX > 0 ? { right: `calc(var(--browser-preview-right, .75rem) + ${offsetX}px)` } : {}),
                  ...(offsetY > 0 ? { bottom: `calc(var(--browser-preview-bottom, .75rem) + ${offsetY}px)` } : {}),
                }),
          }}
      onPointerDown={(event) => {
        const resizing = event.target instanceof Element && Boolean(event.target.closest(".browser-tab-preview-resize"));
        if (event.button !== 0 || maximized || (!resizing && event.target instanceof Element && event.target.closest("button"))) return;
        const element = event.currentTarget;
        const parent = element.parentElement;
        if (!parent) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = parent.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        const scaleX = parent.offsetWidth > 0 && bounds.width > 0 ? bounds.width / parent.offsetWidth : 1;
        const scaleY = parent.offsetHeight > 0 && bounds.height > 0 ? bounds.height / parent.offsetHeight : 1;
        const left = (rect.left - bounds.left) / scaleX;
        const top = (rect.top - bounds.top) / scaleY;
        const startWidth = element.offsetWidth || size.width;
        const startHeight = element.offsetHeight || size.height;
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          left,
          top,
          scaleX,
          scaleY,
          resizing,
          width: startWidth,
          height: startHeight,
        };
        if (resizing) setPosition({ x: left, y: top });
        element.setPointerCapture?.(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        const element = event.currentTarget;
        const parent = element.parentElement;
        if (!start || start.id !== event.pointerId || !parent) return;
        event.stopPropagation();
        if (start.resizing) {
          const maxWidth = parent.clientWidth > 0
            ? Math.max(CARD_MIN_WIDTH, parent.clientWidth - start.left)
            : Number.POSITIVE_INFINITY;
          const maxHeight = parent.clientHeight > 0
            ? Math.max(CARD_MIN_HEIGHT, parent.clientHeight - start.top)
            : Number.POSITIVE_INFINITY;
          const next = {
            width: Math.round(clamp(start.width + (event.clientX - start.x) / start.scaleX, CARD_MIN_WIDTH, maxWidth)),
            height: Math.round(clamp(start.height + (event.clientY - start.y) / start.scaleY, CARD_MIN_HEIGHT, maxHeight)),
          };
          preferredSize.current = next;
          setSize(next);
          return;
        }
        const elWidth = element.offsetWidth || size.width;
        const elHeight = element.offsetHeight || size.height;
        const maxX = parent.clientWidth > 0 ? Math.max(0, parent.clientWidth - elWidth) : Number.POSITIVE_INFINITY;
        const topInset = chromeTopInset(element);
        const maxY = parent.clientHeight > 0 ? Math.max(topInset, parent.clientHeight - elHeight) : Number.POSITIVE_INFINITY;
        setPosition({
          x: Math.round(clamp(start.left + (event.clientX - start.x) / start.scaleX, 0, maxX)),
          y: Math.round(clamp(start.top + (event.clientY - start.y) / start.scaleY, topInset, maxY)),
        });
      }}
      onPointerUp={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        event.stopPropagation();
        drag.current = null;
        setDragging(false);
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setDragging(false);
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <div ref={headRef} className="browser-tab-preview-head">
        <div className="browser-tab-preview-actor-row">
          <span className="browser-tab-preview-actor-slot">{actorChip}</span>
          <span className="browser-tab-preview-actions">
            <button
              type="button"
              className="browser-tab-preview-btn browser-tab-preview-open"
              aria-label={t("terminal.browser.preview.openInBrowser", { actor: actorLabel, title: titleText })}
              title={t("terminal.browser.preview.openButton")}
              onClick={(event) => {
                event.stopPropagation();
                void openBrowserTab(preview.spaceId, preview.tabId);
              }}
            >
              <svg className="browser-tab-preview-open-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M6 3h7v7M13 3 6.5 9.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button
              type="button"
              className="browser-tab-preview-btn browser-tab-preview-maximize"
              aria-label={t(maximized ? "terminal.browser.preview.restore" : "terminal.browser.preview.maximize")}
              title={t(maximized ? "terminal.browser.preview.restore" : "terminal.browser.preview.maximize")}
              aria-pressed={maximized}
              onClick={(event) => {
                event.stopPropagation();
                const next = !maximized;
                if (next) dismissOpenHeaderPopovers(cardRef.current);
                setMaximized(next);
              }}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                {maximized
                  ? <><path d="M5 5V2h9v9h-3" /><rect x="2" y="5" width="9" height="9" rx="1" /></>
                  : <path d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4" />}
              </svg>
            </button>
          </span>
        </div>
        <span className="browser-tab-preview-title" title={titleText}>{titleText}</span>
        {displayUrl ? (
          <span className="browser-tab-preview-url" title={preview.url}>{displayUrl}</span>
        ) : null}
      </div>

      <div className="browser-tab-preview-stage">
        {activeSession !== null ? (
          <RemoteStreamCanvas
            className={activeStatus.hasFrame ? "browser-tab-preview-canvas" : "browser-tab-preview-canvas is-empty"}
            session={activeSession}
            onSnapshot={handleStreamSnapshot}
          />
        ) : null}
        {!activeStatus.hasFrame ? (
          <span className={`browser-tab-preview-placeholder${activeStatus.error ? " is-error" : ""}`} role="status">
            {t(activeStatus.error ? "terminal.browser.preview.error" : "terminal.browser.preview.waiting")}
          </span>
        ) : null}

        {isHandoff ? (
          <button
            type="button"
            className={`browser-tab-preview-status is-handoff${handoffExpired ? " is-expired" : ""}`}
            title={statusTooltip}
            aria-label={t("terminal.browser.preview.openInBrowser", { actor: actorLabel, title: titleText })}
            onClick={(event) => {
              event.stopPropagation();
              void openBrowserTab(preview.spaceId, preview.tabId);
            }}
          >
            <span className="browser-tab-preview-status-spark" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="currentColor">
                <path d="M8 1.5c.45 3.1 1.4 4.05 4.5 4.5-3.1.45-4.05 1.4-4.5 4.5-.45-3.1-1.4-4.05-4.5-4.5 3.1-.45 4.05-1.4 4.5-4.5Z" />
              </svg>
            </span>
            <span className="browser-tab-preview-action">{statusLabel}</span>
          </button>
        ) : (
          <span
            className="browser-tab-preview-status"
            title={statusTooltip}
          >
            <span className="browser-tab-preview-status-spark" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="currentColor">
                <path d="M8 1.5c.45 3.1 1.4 4.05 4.5 4.5-3.1.45-4.05 1.4-4.5 4.5-.45-3.1-1.4-4.05-4.5-4.5 3.1-.45 4.05-1.4 4.5-4.5Z" />
              </svg>
            </span>
            <span className="browser-tab-preview-action">{statusLabel}</span>
          </span>
        )}
      </div>

      {!maximized ? (
        <button
          type="button"
          className="browser-tab-preview-resize"
          aria-label={t("terminal.browser.preview.resize")}
          title={t("terminal.browser.preview.resize")}
          onKeyDown={(event) => {
            const direction = {
              ArrowRight: [16, 0],
              ArrowLeft: [-16, 0],
              ArrowDown: [0, 16],
              ArrowUp: [0, -16],
            }[event.key];
            const parent = cardRef.current?.parentElement;
            if (!direction || !parent) return;
            event.preventDefault();
            event.stopPropagation();
            const maxWidth = parent.clientWidth > 0
              ? Math.max(CARD_MIN_WIDTH, parent.clientWidth - (positionRef.current?.x ?? CARD_EDGE_MARGIN))
              : Number.POSITIVE_INFINITY;
            const maxHeight = parent.clientHeight > 0
              ? Math.max(CARD_MIN_HEIGHT, parent.clientHeight - (positionRef.current?.y ?? CARD_EDGE_MARGIN))
              : Number.POSITIVE_INFINITY;
            setSize((previous) => {
              const next = {
                width: Math.round(clamp(previous.width + direction[0]!, CARD_MIN_WIDTH, maxWidth)),
                height: Math.round(clamp(previous.height + direction[1]!, CARD_MIN_HEIGHT, maxHeight)),
              };
              preferredSize.current = next;
              return next;
            });
          }}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <path d="m5 13 8-8m-3 8 3-3" />
          </svg>
        </button>
      ) : null}
    </aside>
  );
}

/**
 * 사령관 채팅 전용 실시간 브라우저 탭 미리보기 카드 묶음(로컬 관리 Desktop 한정).
 *
 * - 이 사령관(`commodore:<id>`)과 소속 목표의 모든 활성 세션을 조작자별 카드로 함께 보여 준다.
 * - 도킹 칸이 실제로 표시 중인 `tabId` 카드만 제외하고, 나머지 활성 카드는 유지한다.
 * - 각 카드는 컴퓨터 사용 화면공유 카드 규격과 동일하게 포인터 드래그 위치 이동·우하단 리사이즈(포인터+키보드)·최대화(`⤢`)를 지원하고,
 *   우상단 `↗` 버튼으로 해당 조작자의 `spaceId`·`tabId` 를 플릿 브라우저 칸에 연다.
 * - 각 카드가 실제로 보이는 동안에만 공용 원격 스트림(`RemoteStreamCanvas`, quality `"high"`)으로 라이브 화면을 받아
 *   컴퓨터 유스 공유화면과 동일하게 변질 없이 비율을 유지해 표시하고,
 *   숨김·도킹·탭 전환·종료·unmount·서버 전환 시 즉시 구독을 해제하고 화면을 비운다.
 */
export function BrowserTabPreviewCard({
  commodoreId,
  resolveActors,
  className,
}: BrowserTabPreviewCardProps) {
  const t = getBrowserT(useConsoleLocale());
  const managedDesktop = useManagedDesktopConnection();
  const hasNativePages = useOptionalScreenSlots()?.pages != null;
  const engine = useBrowserEngine();
  const surfaceAllowed = engine === null || engine.surfaceMode === "native";
  const enabled = managedDesktop && hasNativePages && surfaceAllowed;

  const previews = useCommodoreBrowserPreviews(enabled ? commodoreId : null);
  const dockedTabId = useDockedBrowserTabId();
  const visiblePreviews = useMemo(
    () => (dockedTabId === null ? previews : previews.filter((item) => item.tabId !== dockedTabId)),
    [previews, dockedTabId],
  );
  const resolvedActors = useMemo(
    () => (visiblePreviews.length === 0 ? [] : resolveActors(visiblePreviews)),
    [resolveActors, visiblePreviews],
  );

  const hasComputerShare = useCommodoreComputerShareActive(commodoreId);

  const contextServer = useOptionalActiveServerStore();
  const fallbackServer = useSyncExternalStore(subscribeActiveServerChanges, getActiveServer, getActiveServer);
  const activeServer = contextServer ?? fallbackServer;
  const activeServerStatus = useOptionalSlotValue(activeServer?.connection.status ?? null, null);
  const serverCanFetch = activeServer === null || activeServerStatus === "open" || activeServerStatus === "reconnecting";

  const [streamHost, setStreamHost] = useState<BrowserPreviewStreamHost | null>(null);
  const hasVisiblePreviews = enabled && visiblePreviews.length > 0;
  useEffect(() => {
    if (!hasVisiblePreviews || !serverCanFetch || !activeServer) {
      setStreamHost(null);
      return undefined;
    }
    const originServer = activeServer;
    const openStreamClient = () => createRemoteStreamClient({
      defaultQuality: "high",
      openSocket: async () => {
        const opened = await originServer.socket("remote-stream", {});
        return opened.socket;
      },
    });
    const primaryClient = openStreamClient();
    const primaryOwners = new Map<string, symbol>();
    const extraClients = new Set<ReturnType<typeof createRemoteStreamClient>>();
    let disposed = false;
    const host: BrowserPreviewStreamHost = {
      serverId: originServer.id,
      acquire(tabId) {
        if (disposed) return null;
        if (!primaryOwners.has(tabId)) {
          const owner = Symbol(tabId);
          primaryOwners.set(tabId, owner);
          const session = primaryClient.acquireTarget({ channel: "browser", targetId: tabId }, "high");
          let released = false;
          return {
            session,
            release() {
              if (released || disposed) return;
              released = true;
              if (primaryOwners.get(tabId) === owner) {
                primaryOwners.delete(tabId);
                primaryClient.releaseTarget({ channel: "browser", targetId: tabId });
              }
            },
          };
        }
        // RemoteStreamTargetSession binds one canvas at a time; give duplicate cards for the
        // same tab an isolated client session so each card paints and unmounts independently.
        const dedicatedClient = openStreamClient();
        extraClients.add(dedicatedClient);
        const session = dedicatedClient.acquireTarget({ channel: "browser", targetId: tabId }, "high");
        let released = false;
        return {
          session,
          release() {
            if (released || disposed) return;
            released = true;
            extraClients.delete(dedicatedClient);
            dedicatedClient.dispose();
          },
        };
      },
    };
    setStreamHost(host);
    return () => {
      disposed = true;
      primaryOwners.clear();
      primaryClient.dispose();
      for (const dedicatedClient of extraClients) {
        dedicatedClient.dispose();
      }
      extraClients.clear();
      setStreamHost((current) => (current === host ? null : current));
    };
  }, [hasVisiblePreviews, serverCanFetch, activeServer]);

  const [parentMetrics, setParentMetrics] = useState<ParentLayoutMetrics>(EMPTY_PARENT_METRICS);
  const [cardSizes, setCardSizes] = useState<Readonly<Record<string, CardDimensions>>>({});
  const handleReportMetrics = useCallback((next: ParentLayoutMetrics) => {
    setParentMetrics((previous) => (
      previous.width === next.width
      && previous.height === next.height
      && previous.inset === next.inset
      && previous.baseBottom === next.baseBottom
      && previous.baseRight === next.baseRight
        ? previous
        : next
    ));
  }, []);
  const handleReportSize = useCallback((participantId: string, next: CardDimensions) => {
    setCardSizes((previous) => {
      const current = previous[participantId];
      return current && current.width === next.width && current.height === next.height
        ? previous
        : { ...previous, [participantId]: next };
    });
  }, []);

  if (!enabled || visiblePreviews.length === 0) return null;

  const offsets = computePreviewCardOffsets(
    visiblePreviews.map((item) => item.participantId),
    parentMetrics,
    cardSizes,
    hasComputerShare,
  );

  return (
    <div
      className={`browser-tab-preview${className ? ` ${className}` : ""}${hasComputerShare ? " has-computer-share" : ""}${visiblePreviews.length > 1 ? " is-multi" : ""}`}
      data-browser-preview-count={visiblePreviews.length}
      aria-label={t("terminal.browser.preview.aria")}
    >
      {visiblePreviews.map((preview, index) => {
        const actor = resolvedActors[index]!;
        const offset = offsets[index]!;
        return (
          <BrowserTabPreviewItem
            key={preview.participantId}
            preview={preview}
            actorLabel={actor.label}
            actorChip={actor.chip}
            streamHost={streamHost}
            index={index}
            total={visiblePreviews.length}
            offsetX={offset.x}
            offsetY={offset.y}
            onReportMetrics={handleReportMetrics}
            onReportSize={handleReportSize}
            t={t}
          />
        );
      })}
    </div>
  );
}
