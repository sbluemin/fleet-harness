import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import { commodoreBrowserSpaceId } from "@fleet-console/protocol/desktop/browser-chrome";

import { ChromePreviewCanvas } from "./chrome-preview-canvas.js";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { getActiveServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import {
  createRemoteStreamClient,
  RemoteStreamCanvas,
  type RemoteStreamTargetSession,
  type RemoteStreamTargetSnapshot,
} from "../../../foundation/remote-stream/index.js";
import {
  FloatingShareCard,
  ShareStackHost,
  useHasShareStack,
  type ShareCardAction,
  type ShareCardStatus,
  type ShareStackLanguage,
} from "../../../foundation/share-card/index.js";
import {
  useCommodoreBrowserPreviews,
  useManagedDesktopConnection,
} from "../../computer-use/client/computer-screen-share.js";
import { useBrowserEngine } from "./browser-engine.js";
import {
  clearBrowserHandoffReturnStrip,
  executeBrowserHandoffReturn,
  openBrowserTab,
  publishBrowserHandoffReturnStrip,
  useBrowserHandoffReturnCue,
  useBrowserHandoffReturnStrip,
  useDockedBrowserTabId,
  type BrowserHandoffReturnAction,
  type BrowserHandoffReturnCue,
} from "./browser-surface.js";
import { getT as getBrowserT } from "./i18n.js";
import "./browser-tab-preview.css";

function subscribeActiveServerChanges(listener: () => void): () => void {
  return subscribeActiveServer(() => {
    listener();
  }, { immediate: false });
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

function formatHandoffReturnAction(
  cue: BrowserHandoffReturnCue,
  t: ReturnType<typeof getBrowserT>,
): BrowserHandoffReturnAction {
  if (cue.kind === "close") {
    const label = t("terminal.browser.preview.returnChatOnly");
    return {
      kind: "close",
      label,
      ariaLabel: t("terminal.browser.preview.returnChatOnlyAria"),
      title: label,
      execute: () => {
        void executeBrowserHandoffReturn();
      },
    };
  }
  const displayUrl = formatDisplayUrl(cue.url);
  const pagePart = (displayUrl && displayUrl !== "about:blank")
    ? displayUrl
    : (cue.title.trim() || t("terminal.browser.preview.untitled"));
  const target = [cue.spaceLabel.trim(), pagePart].filter(Boolean).join(" · ");
  const label = t("terminal.browser.preview.returnToTab", { target });
  return {
    kind: "tab",
    label,
    ariaLabel: label,
    title: label,
    tabId: cue.tabId,
    execute: () => {
      void executeBrowserHandoffReturn();
    },
  };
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

function previewCardId(preview: BrowserChatPreview): string {
  return preview.source === "chrome" ? `chrome:${preview.tabId}` : `browser:${preview.participantId}`;
}

interface BrowserTabPreviewItemProps {
  readonly preview: BrowserChatPreview;
  readonly actorLabel: string;
  readonly actorChip: ReactNode;
  readonly chromeServer: ServerStore | null;
  readonly onChromeEnd: (tabId: string) => void;
  readonly streamHost: BrowserPreviewStreamHost | null;
  readonly index: number;
  readonly language: ShareStackLanguage;
  readonly t: ReturnType<typeof getBrowserT>;
  readonly returnAction: BrowserHandoffReturnAction | null;
}

function BrowserTabPreviewItem({
  preview,
  actorLabel,
  actorChip,
  chromeServer,
  onChromeEnd,
  streamHost,
  index,
  language,
  t,
  returnAction,
}: BrowserTabPreviewItemProps) {
  const [cardElement, setCardElement] = useState<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [streamSessionState, setStreamSessionState] = useState<{
    readonly key: string;
    readonly session: RemoteStreamTargetSession;
  } | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamStatusState>(EMPTY_STREAM_STATUS);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const handoffExpiresAt = preview.action === "handoff" && typeof preview.handoffExpiresAt === "number" && Number.isFinite(preview.handoffExpiresAt)
    ? preview.handoffExpiresAt
    : null;

  useEffect(() => {
    if (handoffExpiresAt === null) return undefined;
    let timer: number | null = null;
    const stop = (): void => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const sync = (): void => {
      const current = Date.now();
      setNowMs(current);
      if (current >= handoffExpiresAt || document.visibilityState === "hidden") {
        stop();
        return;
      }
      if (timer === null) {
        timer = window.setInterval(() => {
          const next = Date.now();
          setNowMs(next);
          if (next >= handoffExpiresAt) stop();
        }, 1000);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [handoffExpiresAt]);

  const isChrome = preview.source === "chrome";
  const previewSpaceId = preview.spaceId;
  const previewOwnerId = preview.ownerId;
  const previewTabId = preview.tabId;
  const previewParticipantId = preview.participantId;
  const frameKey = `${streamHost?.serverId ?? ""}\0${previewSpaceId}\0${previewOwnerId}\0${previewParticipantId}\0${previewTabId}`;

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
  }, [frameKey]);

  const [maximized, setMaximized] = useState(false);
  const handleMaximizeChange = useCallback((nextMaximized: boolean) => {
    if (isChrome) setMaximized(nextMaximized);
    if (nextMaximized) dismissOpenHeaderPopovers(cardElement);
  }, [cardElement, isChrome]);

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

  // 카드가 떠 있는 동안 공용 상태 칩을 늘 유지해 도구 호출 사이(action === null) 깜박임을 막고, 기본 문구·진행 중 동작·핸드오프를 은은하게 전달한다.
  const status: ShareCardStatus = useMemo(() => {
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
    let label = isChrome ? titleText : actionText;
    if (isChrome && preview.chromeActivity) {
      label = preview.chromeActivityLabel
        ? t(preview.chromeActivity === "input" ? "terminal.browser.preview.chrome.namedInput" : "terminal.browser.preview.chrome.namedPress", { target: preview.chromeActivityLabel })
        : t(`terminal.browser.preview.chrome.${preview.chromeActivity}`);
    }
    return {
      label,
      title: isChrome ? label : actionText,
      tone: "active",
      pulse: true,
      className: "browser-tab-preview-status",
      labelClassName: "browser-tab-preview-action",
    };
  }, [actorLabel, handoffExpired, handoffReason, handoffRemainingSec, isChrome, isHandoff, preview.action, preview.chromeActivity, preview.chromeActivityLabel, previewSpaceId, previewTabId, t, titleText]);

  const actions = useMemo<readonly ShareCardAction[]>(() => {
    const openAction: ShareCardAction | null = returnAction !== null
      ? {
          key: "open",
          className: "browser-tab-preview-open is-return",
          label: returnAction.ariaLabel,
          title: returnAction.title,
          text: returnAction.label,
          dataAttributes: {
            "data-browser-return-action": returnAction.kind,
            ...(returnAction.tabId ? { "data-browser-return-tab": returnAction.tabId } : {}),
          },
          icon: returnAction.kind === "close" ? (
            <svg className="browser-tab-preview-open-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M10.5 3.5 6 8l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg className="browser-tab-preview-open-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M6.5 4.5 3 8l3.5 3.5M3.5 8H10a3 3 0 0 1 0 6H8.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ),
          onClick: returnAction.execute,
        }
      : isChrome ? null : {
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
        };
    return openAction ? [openAction] : [];
  }, [actorLabel, isChrome, previewSpaceId, previewTabId, returnAction, t, titleText]);

  return (
    <FloatingShareCard
      cardId={previewCardId(preview)}
      cardRef={setCardElement}
      className="browser-tab-preview-card"
      stageClassName="browser-tab-preview-stage"
      maximizeClassName="browser-tab-preview-maximize"
      dataAttributes={{
        "data-browser-preview-owner": preview.ownerId,
        "data-browser-preview-participant": preview.participantId,
        "data-browser-preview-space": preview.spaceId,
        "data-browser-preview-tab": preview.tabId,
        "data-browser-preview-index": index,
      }}
      ariaLabel={t("terminal.browser.preview.cardAria", { actor: actorLabel, title: titleText })}
      actor={actorChip}
      caption={t("terminal.browser.chip")}
      title={titleText}
      titleTooltip={titleText}
      actions={actions}
      maximizeLabel={t("terminal.browser.preview.maximize")}
      restoreLabel={t("terminal.browser.preview.restore")}
      onMaximizeChange={handleMaximizeChange}
      status={status}
      urgent={isHandoff}
      keepCaptionVisible={isChrome || returnAction !== null}
      language={language}
    >
      {chromeServer && visible ? (
        <ChromePreviewCanvas
          server={chromeServer}
          maximized={maximized}
          tabId={previewTabId}
          onEnd={onChromeEnd}
          waiting={t("terminal.browser.preview.waiting")}
        />
      ) : null}
      {activeSession !== null ? (
        <RemoteStreamCanvas
          className={activeStatus.hasFrame ? "browser-tab-preview-canvas" : "browser-tab-preview-canvas is-empty"}
          session={activeSession}
          onSnapshot={handleStreamSnapshot}
        />
      ) : null}
      {!isChrome && !activeStatus.hasFrame ? (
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
 * - 각 카드가 실제로 보이는 동안에만 내장 탭 스트림을 구독하거나 Chrome 프레임을 요청하고 숨김·도킹·종료 시 즉시 해제한다.
 */
export function BrowserTabPreviewCard({
  commodoreId,
  resolveActors,
  className,
}: BrowserTabPreviewCardProps) {
  const ownerKey = useId();
  const locale = useConsoleLocale();
  const t = getBrowserT(locale);
  const hasShareStack = useHasShareStack();
  const managedDesktop = useManagedDesktopConnection();
  const hasNativePages = useOptionalScreenSlots()?.pages != null;
  const engine = useBrowserEngine();
  const surfaceAllowed = engine === null || engine.surfaceMode === "native";
  const enabled = managedDesktop && hasNativePages && surfaceAllowed;

  const contextServer = useOptionalActiveServerStore();
  const fallbackServer = useSyncExternalStore(subscribeActiveServerChanges, getActiveServer, getActiveServer);
  const activeServer = contextServer ?? fallbackServer;
  const activeServerStatus = useOptionalSlotValue(activeServer?.connection.status ?? null, null);
  const serverCanFetch = activeServer === null || activeServerStatus === "open" || activeServerStatus === "reconnecting";

  const rawPreviews = useCommodoreBrowserPreviews(enabled ? commodoreId : null);
  const [endedChrome, setEndedChrome] = useState<readonly string[]>([]);
  const onChromeEnd = useCallback((id: string) => {
    setEndedChrome((ids) => [...ids, id]);
  }, []);
  // 종료 응답이 상태 이벤트보다 먼저 와도 확대 화면과 레일에서 즉시 제거한다.
  useEffect(() => {
    setEndedChrome((ids) => {
      const remaining = ids.filter((id) => rawPreviews.some((item) => item.source === "chrome" && item.tabId === id));
      return remaining.length === ids.length ? ids : remaining;
    });
  }, [rawPreviews]);
  const previews = useMemo(() => rawPreviews.filter((item) => item.source !== "chrome"
    || (activeServerStatus === "open" && !endedChrome.includes(item.tabId))), [rawPreviews, activeServerStatus, endedChrome]);
  const dockedTabId = useDockedBrowserTabId();
  const visiblePreviews = useMemo(
    () => (dockedTabId === null ? previews : previews.filter((item) => item.source === "chrome" || item.tabId !== dockedTabId)),
    [previews, dockedTabId],
  );
  const resolvedActors = useMemo(
    () => (visiblePreviews.length === 0 ? [] : resolveActors(visiblePreviews)),
    [resolveActors, visiblePreviews],
  );

  const commodoreSpaceId = commodoreBrowserSpaceId(commodoreId);
  const rawReturnCue = useBrowserHandoffReturnCue();
  const effectiveReturnCue = enabled && rawReturnCue !== null && rawReturnCue.helpedSpaceId !== commodoreSpaceId
    ? rawReturnCue
    : null;
  const returnAction = useMemo(
    () => (effectiveReturnCue ? formatHandoffReturnAction(effectiveReturnCue, t) : null),
    [effectiveReturnCue, t],
  );

  // 보이는 카드가 하나도 없을 때만 복귀 동작을 대화 상단 스트립으로 넘긴다. 카드가 보이면 카드 캡션이 복귀 버튼을 싣는다.
  const returnStripAction = enabled && visiblePreviews.length === 0 ? returnAction : null;
  useEffect(() => {
    if (returnStripAction === null) {
      clearBrowserHandoffReturnStrip(ownerKey);
      return;
    }
    publishBrowserHandoffReturnStrip({ ownerKey, commodoreId, returnAction: returnStripAction });
  }, [commodoreId, ownerKey, returnStripAction]);

  useEffect(() => () => {
    clearBrowserHandoffReturnStrip(ownerKey);
  }, [ownerKey]);

  const [streamHost, setStreamHost] = useState<BrowserPreviewStreamHost | null>(null);
  const hasVisibleBuiltInPreviews = enabled && visiblePreviews.some((item) => item.source !== "chrome");
  useEffect(() => {
    if (!hasVisibleBuiltInPreviews || !serverCanFetch || !activeServer) {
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
  }, [hasVisibleBuiltInPreviews, serverCanFetch, activeServer]);

  if (!enabled || visiblePreviews.length === 0) return null;

  const returnTargetIndex = returnAction !== null
    ? Math.max(0, returnAction.tabId ? visiblePreviews.findIndex((item) => item.source !== "chrome" && item.tabId === returnAction.tabId) : 0)
    : -1;

  const items = visiblePreviews.map((preview, index) => {
    const actor = resolvedActors[index]!;
    return (
      <BrowserTabPreviewItem
        key={previewCardId(preview)}
        preview={preview}
        actorLabel={actor.label}
        actorChip={actor.chip}
        chromeServer={preview.source === "chrome" ? activeServer : null}
        onChromeEnd={onChromeEnd}
        streamHost={preview.source === "chrome" ? null : streamHost}
        index={index}
        language={locale}
        t={t}
        returnAction={index === returnTargetIndex ? returnAction : null}
      />
    );
  });

  if (hasShareStack) return <>{items}</>;

  return (
    <ShareStackHost language={locale} className={className}>
      {items}
    </ShareStackHost>
  );
}

/**
 * C2: 보이는 미리보기 카드가 없을 때 타 사령관 요청 반환 뒤 이전 탭(또는 대화만 보기) 복귀 동작을
 * 대화 본문(.objectives-commodore-conversation-log) 위의 in-flow 스트립으로 보여 준다.
 * 대화 로그가 이 줄 아래에서 시작하므로 어떤 창 폭·스크롤 위치에서도 본문 문자를 덮지 않는다.
 */
export function BrowserHandoffReturnStrip({ commodoreId }: { readonly commodoreId: string }) {
  const t = getBrowserT(useConsoleLocale());
  const stripState = useBrowserHandoffReturnStrip();
  if (stripState === null || stripState.commodoreId !== commodoreId) return null;
  const { returnAction } = stripState;
  return (
    <div
      className="browser-return-strip"
      data-browser-return-strip="true"
      role="group"
      aria-label={t("terminal.browser.title")}
    >
      <button
        type="button"
        className="browser-return-strip-btn"
        data-browser-return-action={returnAction.kind}
        data-browser-return-tab={returnAction.tabId}
        title={returnAction.title}
        aria-label={returnAction.ariaLabel}
        onClick={returnAction.execute}
      >
        {returnAction.kind === "close" ? (
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M10.5 3.5 6 8l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M6.5 4.5 3 8l3.5 3.5M3.5 8H10a3 3 0 0 1 0 6H8.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        <span className="browser-return-strip-label">{returnAction.label}</span>
      </button>
    </div>
  );
}
