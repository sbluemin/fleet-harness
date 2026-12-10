import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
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
  computeFloatingShareCardOffsets,
  EMPTY_SHARE_CARD_PARENT_METRICS,
  FloatingShareCard,
  type ShareCardAction,
  type ShareCardDimensions,
  type ShareCardParentMetrics,
  type ShareCardStatus,
} from "../../../foundation/share-card/index.js";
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
  readonly onReportMetrics: (metrics: ShareCardParentMetrics) => void;
  readonly onReportSize: (participantId: string, size: ShareCardDimensions) => void;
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
  const [cardElement, setCardElement] = useState<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [streamSessionState, setStreamSessionState] = useState<{
    readonly key: string;
    readonly session: RemoteStreamTargetSession;
  } | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamStatusState>(EMPTY_STREAM_STATUS);
  const [frameRatioState, setFrameRatioState] = useState<{ readonly key: string; readonly ratio: number } | null>(null);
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

  const previewSpaceId = preview.spaceId;
  const previewOwnerId = preview.ownerId;
  const previewTabId = preview.tabId;
  const previewParticipantId = preview.participantId;
  const frameKey = `${streamHost?.serverId ?? ""}\0${previewSpaceId}\0${previewOwnerId}\0${previewParticipantId}\0${previewTabId}`;
  const frameRatio = frameRatioState && frameRatioState.key === frameKey ? frameRatioState.ratio : null;

  useEffect(() => {
    if (!cardElement) {
      setVisible(false);
      return undefined;
    }
    let intersects = typeof IntersectionObserver === "undefined";
    const update = () => {
      const next = intersects
        && document.visibilityState === "visible"
        && (cardElement.checkVisibility?.({ visibilityProperty: true }) ?? true);
      setVisible(next);
    };
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(([entry]) => {
        intersects = entry?.isIntersecting === true;
        update();
      });
      observer.observe(cardElement);
    } else {
      update();
    }
    document.addEventListener("visibilitychange", update);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", update);
      setVisible(false);
    };
  }, [cardElement]);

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

  const handleReportCardSize = useCallback((nextSize: ShareCardDimensions) => {
    onReportSize(previewParticipantId, nextSize);
  }, [onReportSize, previewParticipantId]);

  const handleMaximizeChange = useCallback((nextMaximized: boolean) => {
    if (nextMaximized) dismissOpenHeaderPopovers(cardElement);
  }, [cardElement]);

  // 대상·탭·서버가 바뀐 첫 렌더에서도 이전 화면이 새 제목 아래 잠시 비치지 않게 키를 맞춘다.
  const activeSession = streamSessionState && streamSessionState.key === frameKey ? streamSessionState.session : null;
  const activeStatus = streamStatus.key === frameKey ? streamStatus : EMPTY_STREAM_STATUS;
  const displayUrl = formatDisplayUrl(preview.url);
  const titleText = preview.title.trim() || displayUrl || t("terminal.browser.preview.untitled");
  const isHandoff = preview.action === "handoff";
  const handoffRemainingSec = handoffExpiresAt !== null ? Math.max(0, Math.ceil((handoffExpiresAt - nowMs) / 1000)) : null;
  const handoffExpired = isHandoff && handoffRemainingSec !== null && handoffRemainingSec <= 0;
  const handoffReason = isHandoff && typeof preview.handoffReason === "string" && preview.handoffReason.trim().length > 0
    ? preview.handoffReason.trim()
    : null;

  // 공용 상태 칩 인터페이스를 통해 꼭 필요한 상태(핸드오프·진행 중인 구체 동작)만 은은하게 전달한다.
  const status: ShareCardStatus | null = useMemo(() => {
    if (preview.action === null) return null;
    const actionText = formatBrowserPreviewAction(preview.action, t);
    if (isHandoff) {
      const label = handoffExpired
        ? `${actionText} · ${t("terminal.browser.handoff.expired")}`
        : handoffRemainingSec !== null
          ? `${actionText} · ${formatCountdown(handoffRemainingSec)}`
          : actionText;
      return {
        label,
        title: handoffReason ? `${label} — ${handoffReason}` : label,
        tone: handoffExpired ? "danger" : "warn",
        pulse: !handoffExpired,
        ariaLabel: t("terminal.browser.preview.openInBrowser", { actor: actorLabel, title: titleText }),
        className: `browser-tab-preview-status is-handoff${handoffExpired ? " is-expired" : ""}`,
        labelClassName: "browser-tab-preview-action",
        onClick: () => {
          void openBrowserTab(previewSpaceId, previewTabId);
        },
      };
    }
    return {
      label: actionText,
      title: actionText,
      tone: "active",
      pulse: true,
      className: "browser-tab-preview-status",
      labelClassName: "browser-tab-preview-action",
    };
  }, [actorLabel, handoffExpired, handoffReason, handoffRemainingSec, isHandoff, preview.action, previewSpaceId, previewTabId, t, titleText]);

  const actions = useMemo<readonly ShareCardAction[]>(() => [
    {
      key: "open",
      className: "browser-tab-preview-open",
      label: t("terminal.browser.preview.openInBrowser", { actor: actorLabel, title: titleText }),
      title: t("terminal.browser.preview.openButton"),
      icon: (
        <svg className="browser-tab-preview-open-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M6 3h7v7M13 3 6.5 9.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ),
      onClick: () => {
        void openBrowserTab(previewSpaceId, previewTabId);
      },
    },
  ], [actorLabel, previewSpaceId, previewTabId, t, titleText]);

  return (
    <FloatingShareCard
      cardRef={setCardElement}
      className="browser-tab-preview-card"
      stageClassName="browser-tab-preview-stage"
      headClassName="browser-tab-preview-head"
      titleClassName="browser-tab-preview-title"
      subtitleClassName="browser-tab-preview-url"
      maximizeClassName="browser-tab-preview-maximize"
      resizeClassName="browser-tab-preview-resize"
      dataAttributes={{
        "data-browser-preview-owner": preview.ownerId,
        "data-browser-preview-participant": preview.participantId,
        "data-browser-preview-space": preview.spaceId,
        "data-browser-preview-tab": preview.tabId,
        "data-browser-preview-index": index,
      }}
      ariaLabel={t("terminal.browser.preview.cardAria", { actor: actorLabel, title: titleText })}
      actor={actorChip}
      title={titleText}
      titleTooltip={titleText}
      subtitle={displayUrl || null}
      subtitleTooltip={preview.url}
      actions={actions}
      maximizeLabel={t("terminal.browser.preview.maximize")}
      restoreLabel={t("terminal.browser.preview.restore")}
      onMaximizeChange={handleMaximizeChange}
      status={status}
      defaultWidth={CARD_DEFAULT_WIDTH}
      defaultStageRatio={CARD_DEFAULT_STAGE_RATIO}
      minWidth={CARD_MIN_WIDTH}
      minHeight={CARD_MIN_HEIGHT}
      aspectRatio={frameRatio}
      portraitCompact
      cardGap={CARD_GAP}
      edgeMargin={CARD_EDGE_MARGIN}
      index={index}
      total={total}
      offsetX={offsetX}
      offsetY={offsetY}
      rightCssVar="--browser-preview-right"
      bottomCssVar="--browser-preview-bottom"
      resizeLabel={t("terminal.browser.preview.resize")}
      onReportMetrics={onReportMetrics}
      onReportSize={handleReportCardSize}
    >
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
    </FloatingShareCard>
  );
}

/**
 * 사령관 채팅 전용 실시간 브라우저 탭 미리보기 카드 묶음(로컬 관리 Desktop 한정).
 *
 * - 공용 `FloatingShareCard`(SSOT)로 컴퓨터 유스 화면공유 카드와 동일한 틀·빈 공간 쪽 리사이즈·이동·최대화·상태 칩 인터페이스를 공유한다.
 * - 이 사령관(`commodore:<id>`)과 소속 목표의 모든 활성 세션을 조작자별 카드로 함께 보여 주고, 도킹 칸이 표시 중인 `tabId` 카드만 제외한다.
 * - 각 카드가 실제로 보이는 동안에만 공용 원격 스트림(`RemoteStreamCanvas`, quality `"high"`)을 구독하고 숨김·도킹·종료 시 즉시 해제한다.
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

  const [parentMetrics, setParentMetrics] = useState<ShareCardParentMetrics>(EMPTY_SHARE_CARD_PARENT_METRICS);
  const [cardSizes, setCardSizes] = useState<Readonly<Record<string, ShareCardDimensions>>>({});
  const handleReportMetrics = useCallback((next: ShareCardParentMetrics) => {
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
  const handleReportSize = useCallback((participantId: string, next: ShareCardDimensions) => {
    setCardSizes((previous) => {
      const current = previous[participantId];
      return current && current.width === next.width && current.height === next.height
        ? previous
        : { ...previous, [participantId]: next };
    });
  }, []);

  if (!enabled || visiblePreviews.length === 0) return null;

  const reserveRight = hasComputerShare && (parentMetrics.width === 0 || parentMetrics.width > COMPUTER_SHARE_NARROW_BREAKPOINT)
    ? COMPUTER_SHARE_WIDE_OFFSET
    : 0;
  const reserveBottom = hasComputerShare && parentMetrics.width > 0 && parentMetrics.width <= COMPUTER_SHARE_NARROW_BREAKPOINT
    ? COMPUTER_SHARE_NARROW_OFFSET
    : 0;

  const offsets = computeFloatingShareCardOffsets(
    visiblePreviews.map((item) => item.participantId),
    parentMetrics,
    cardSizes,
    {
      defaultWidth: CARD_DEFAULT_WIDTH,
      defaultHeight: CARD_DEFAULT_HEIGHT,
      gap: CARD_GAP,
      edgeMargin: CARD_EDGE_MARGIN,
      reserveRight,
      reserveBottom,
    },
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
