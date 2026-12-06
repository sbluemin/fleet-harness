import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  useCommodoreBrowserPreviews,
  useCommodoreComputerShareActive,
  useManagedDesktopConnection,
} from "../../computer-use/client/computer-screen-share.js";
import { useBrowserEngine } from "./browser-engine.js";
import { openBrowserTab, useDockedBrowserTabId } from "./browser-surface.js";
import { getT as getBrowserT } from "./i18n.js";
import "./browser-tab-preview.css";

const NORMAL_POLL_INTERVAL_MS = 450;
const ERROR_BACKOFF_INITIAL_MS = 1500;
const ERROR_BACKOFF_STEP_MS = 500;
const ERROR_BACKOFF_MAX_MS = 3000;
const REQUEST_TIMEOUT_MS = 5000;

function subscribeActiveServerChanges(listener: () => void): () => void {
  return subscribeActiveServer(() => {
    listener();
  }, { immediate: false });
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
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

type FrameStatus = "waiting" | "ready" | "error";
type FrameState = { readonly key: string | null; readonly url: string | null; readonly status: FrameStatus };
const WAITING_FRAME: FrameState = { key: null, url: null, status: "waiting" };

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
  readonly activeServer: ServerStore | null;
  readonly serverCanFetch: boolean;
  readonly t: ReturnType<typeof getBrowserT>;
}

function BrowserTabPreviewItem({
  preview,
  actorLabel,
  actorChip,
  activeServer,
  serverCanFetch,
  t,
}: BrowserTabPreviewItemProps) {
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [frame, setFrame] = useState<FrameState>(WAITING_FRAME);

  const previewSpaceId = preview.spaceId;
  const previewOwnerId = preview.ownerId;
  const previewTabId = preview.tabId;
  const previewParticipantId = preview.participantId;
  const frameKey = `${activeServer?.id ?? ""}\0${previewSpaceId}\0${previewOwnerId}\0${previewParticipantId}\0${previewTabId}`;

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
    if (!serverCanFetch || !visible) {
      setFrame(WAITING_FRAME);
      return undefined;
    }
    const originServer = activeServer;
    const controller = new AbortController();
    let currentUrl: string | null = null;
    const revokeCurrent = () => {
      if (currentUrl !== null) {
        URL.revokeObjectURL(currentUrl);
        currentUrl = null;
      }
    };
    setFrame({ key: frameKey, url: null, status: "waiting" });

    const run = async (signal: AbortSignal) => {
      let errorBackoffMs = ERROR_BACKOFF_INITIAL_MS;
      const path = `/api/v1/browser/objectives/${encodeURIComponent(previewSpaceId)}/preview-frame`
        + `?participantId=${encodeURIComponent(previewParticipantId)}`
        + `&tabId=${encodeURIComponent(previewTabId)}`;
      while (!signal.aborted) {
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
        let response: Response;
        try {
          response = await requestServer(path, { cache: "no-store", signal: requestSignal }, originServer);
        } catch {
          if (signal.aborted) return;
          setFrame((previous) => ({ key: frameKey, url: previous.key === frameKey ? previous.url : null, status: "error" }));
          await waitAbortable(errorBackoffMs, signal);
          errorBackoffMs = Math.min(ERROR_BACKOFF_MAX_MS, errorBackoffMs + ERROR_BACKOFF_STEP_MS);
          continue;
        }
        if (signal.aborted) return;

        if (response.status === 200) {
          let blob: Blob;
          try {
            blob = await response.blob();
          } catch {
            if (signal.aborted) return;
            setFrame((previous) => ({ key: frameKey, url: previous.key === frameKey ? previous.url : null, status: "error" }));
            await waitAbortable(errorBackoffMs, signal);
            errorBackoffMs = Math.min(ERROR_BACKOFF_MAX_MS, errorBackoffMs + ERROR_BACKOFF_STEP_MS);
            continue;
          }
          if (signal.aborted) return;
          if (blob.size > 0) {
            revokeCurrent();
            currentUrl = URL.createObjectURL(blob);
            errorBackoffMs = ERROR_BACKOFF_INITIAL_MS;
            setFrame({ key: frameKey, url: currentUrl, status: "ready" });
          }
          await waitAbortable(NORMAL_POLL_INTERVAL_MS, signal);
          continue;
        }

        if (response.status === 204) {
          errorBackoffMs = ERROR_BACKOFF_INITIAL_MS;
          await waitAbortable(NORMAL_POLL_INTERVAL_MS, signal);
          continue;
        }

        if (response.status === 404) {
          // 대상 탭·세션 종료 — 기존 이미지를 즉시 폐기하고 폴링을 멈춘다.
          revokeCurrent();
          setFrame({ key: frameKey, url: null, status: "waiting" });
          return;
        }

        // 401/403/409 등은 낡은 이미지를 즉시 가리고 느린 간격으로 재시도한다.
        const clearOnError = response.status === 401 || response.status === 403 || response.status === 409;
        if (clearOnError) revokeCurrent();
        setFrame((previous) => ({ key: frameKey, url: clearOnError ? null : (previous.key === frameKey ? previous.url : null), status: "error" }));
        await waitAbortable(errorBackoffMs, signal);
        errorBackoffMs = Math.min(ERROR_BACKOFF_MAX_MS, errorBackoffMs + ERROR_BACKOFF_STEP_MS);
      }
    };

    void run(controller.signal);
    return () => {
      controller.abort();
      revokeCurrent();
      setFrame(WAITING_FRAME);
    };
  }, [serverCanFetch, visible, activeServer, frameKey, previewSpaceId, previewParticipantId, previewTabId]);

  // 대상·탭·서버가 바뀐 첫 렌더에서도 이전 이미지가 새 제목 아래 잠시 비치지 않게 키를 맞춘다.
  const activeFrame = frame.key === frameKey ? frame : WAITING_FRAME;
  const displayUrl = formatDisplayUrl(preview.url);
  const titleText = preview.title.trim() || displayUrl || t("terminal.browser.preview.untitled");
  const actionText = formatBrowserPreviewAction(preview.action, t);

  return (
    <button
      ref={cardRef}
      type="button"
      className="browser-tab-preview-card"
      data-browser-preview-owner={preview.ownerId}
      data-browser-preview-participant={preview.participantId}
      data-browser-preview-space={preview.spaceId}
      data-browser-preview-tab={preview.tabId}
      aria-label={t("terminal.browser.preview.cardAria", { actor: actorLabel, title: titleText })}
      onClick={(event) => {
        event.stopPropagation();
        void openBrowserTab(preview.spaceId, preview.tabId);
      }}
    >
      <span className="browser-tab-preview-head">
        <span className="browser-tab-preview-actor-row">
          <span className="browser-tab-preview-actor-slot">{actorChip}</span>
          <svg className="browser-tab-preview-open-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M6 3h7v7M13 3 6.5 9.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className="browser-tab-preview-title" title={titleText}>{titleText}</span>
        {displayUrl ? (
          <span className="browser-tab-preview-url" title={preview.url}>{displayUrl}</span>
        ) : null}
      </span>

      <span className="browser-tab-preview-stage">
        {activeFrame.url !== null ? (
          <img className="browser-tab-preview-img" src={activeFrame.url} alt="" draggable={false} />
        ) : (
          <span className={`browser-tab-preview-placeholder${activeFrame.status === "error" ? " is-error" : ""}`} role="status">
            {t(activeFrame.status === "error" ? "terminal.browser.preview.error" : "terminal.browser.preview.waiting")}
          </span>
        )}
      </span>

      <span className="browser-tab-preview-footer">
        <span className="browser-tab-preview-action" title={actionText}>{actionText}</span>
      </span>
    </button>
  );
}

/**
 * 사령관 채팅 전용 실시간 브라우저 탭 미리보기 카드 묶음(로컬 관리 Desktop 한정).
 *
 * - 이 사령관(`commodore:<id>`)과 소속 목표의 모든 활성 세션을 조작자별 카드로 함께 보여 준다.
 * - 도킹 칸이 실제로 표시 중인 `tabId` 카드만 제외하고, 나머지 활성 카드는 유지한다.
 * - 각 카드가 실제로 보이는 동안에만 `spaceId` 기준 `preview-frame` 을 순차 1회씩(정상 약 2fps) 요청하고,
 *   숨김·도킹·탭 전환·종료·unmount·서버 전환 시 즉시 요청을 취소하고 기존 이미지를 폐기한다.
 * - 클릭하면 해당 조작자의 `spaceId`·`tabId` 로 플릿 브라우저 칸을 연다.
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

  if (!enabled || visiblePreviews.length === 0) return null;

  return (
    <aside
      className={`browser-tab-preview${className ? ` ${className}` : ""}${hasComputerShare ? " has-computer-share" : ""}${visiblePreviews.length > 1 ? " is-multi" : ""}`}
      data-browser-preview-count={visiblePreviews.length}
      aria-label={t("terminal.browser.preview.aria")}
    >
      {visiblePreviews.map((preview, index) => {
        const actor = resolvedActors[index]!;
        return (
          <BrowserTabPreviewItem
            key={preview.participantId}
            preview={preview}
            actorLabel={actor.label}
            actorChip={actor.chip}
            activeServer={activeServer}
            serverCanFetch={serverCanFetch}
            t={t}
          />
        );
      })}
    </aside>
  );
}
