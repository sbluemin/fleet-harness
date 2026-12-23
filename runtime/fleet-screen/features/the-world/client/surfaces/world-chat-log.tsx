import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import "@fleet-console/markdown/styles.css";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import {
  Fragment,
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { resolveCommodoreStatusFromActor } from "../../shared/commodore-status-projection.js";
import {
  WORLD_ADMIRAL_ACTOR_ID,
  type WorldActorSpec,
  type WorldAdmiralStyle,
  type WorldChatChannel,
  type WorldChatFeedEntry,
  type WorldWeatherMode,
} from "../../shared/world-types.js";
import type { WorldUniqueTheaterEntry } from "../../shared/world-theater-aggregation.js";
import type { TheWorldClientDeps } from "../deps.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  activateChat,
  consumeChatMention,
  deactivateChat,
  openActorDialogue,
  pushActorSpeech,
  requestApproachActor,
  resolveWorldActorEffectiveHat,
  setAmbientChatCollapsed,
  useAmbientChatCollapsed,
  useWorldStore,
  useWorldWeatherMode,
} from "../world-store.js";
import { playSend, playWakeChime } from "../engine/world-audio.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { WorldInlineMarkdown } from "./world-inline-markdown.js";
import { isExplicitMailboxReport, type WorldMailboxItem } from "./world-mailbox.js";

type ChatFilterKey =
  | "commodoreSpeech"
  | "playerWhisper"
  | "crewSpeech"
  | "peerMail"
  | "asks"
  | "tools"
  | "systemWake"
  | "systemError";

type ChatBackdropMode = "ghost" | "soft" | "solid";

type TabFilterMap = Record<WorldChatChannel, Record<ChatFilterKey, boolean>>;

interface StoredChatPrefs {
  readonly filters: TabFilterMap;
  readonly showTime: boolean;
  readonly backdrop: ChatBackdropMode;
  readonly expanded: boolean;
  readonly customWidth: number | null;
  readonly customHeight: number | null;
}

const PREFS_STORAGE_KEY = "fleet.theWorld.chatPrefs.v3";

const CHAT_DEFAULT_WIDTH = 680;
const CHAT_DEFAULT_HEIGHT = 360;
const CHAT_EXPANDED_HEIGHT = 480;
const CHAT_MIN_WIDTH = 400;
const CHAT_MAX_WIDTH = 1120;
const CHAT_MIN_HEIGHT = 240;
const CHAT_MAX_HEIGHT = 760;
const CHAT_INPUT_MAX_HEIGHT = 112;

function isCaretOnFirstLine(el: HTMLTextAreaElement): boolean {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  return start === end && !el.value.slice(0, start).includes("\n");
}

function isCaretOnLastLine(el: HTMLTextAreaElement): boolean {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  return start === end && !el.value.slice(end).includes("\n");
}

/** 좌하단 고정(left: 사이드바 + 12px) 채팅이므로 좌측 가장자리는 고정이고 우측·상단·우상단 모서리만 크기를 바꾼다. */
type ChatResizeMode = "right" | "top" | "top-right";

/** 좌하단 채팅 좌측 여백(`--space-3`). */
const CHAT_SHELL_LEFT_GAP = 12;
/** 우하단 미니맵(136px + 우측 16px) + 채팅과의 간격 12px. 펼친 채팅의 우측 경계가 미니맵을 넘지 않게 한다. */
const CHAT_MINIMAP_RESERVE = 164;

function getStageSize(el: HTMLElement | null): {
  readonly width: number;
  readonly height: number;
  readonly sidebarInset: number;
} {
  const stage = el?.closest<HTMLElement>(".the-world-root") ?? null;
  if (stage && stage.clientWidth > 0 && stage.clientHeight > 0) {
    const parsedInset = typeof getComputedStyle === "function"
      ? Number.parseFloat(getComputedStyle(stage).getPropertyValue("--world-sidebar-inset"))
      : Number.NaN;
    return {
      width: stage.clientWidth,
      height: stage.clientHeight,
      sidebarInset: Number.isFinite(parsedInset) && parsedInset > 0 ? parsedInset : 0,
    };
  }
  if (typeof window === "undefined") return { width: 1440, height: 900, sidebarInset: 0 };
  return {
    width: window.innerWidth || 1440,
    height: window.innerHeight || 900,
    sidebarInset: 0,
  };
}

/** 좌하단 고정 채팅 폭 상한: 사이드바 우측 + 12px에서 시작해 우하단 미니맵 앞까지. */
function clampChatWidth(width: number, stageWidth = getStageSize(null).width, sidebarInset = 0): number {
  const available = stageWidth - sidebarInset - CHAT_SHELL_LEFT_GAP - CHAT_MINIMAP_RESERVE;
  const maxAllowed = Math.min(CHAT_MAX_WIDTH, Math.max(CHAT_MIN_WIDTH, available));
  return Math.round(Math.max(CHAT_MIN_WIDTH, Math.min(maxAllowed, width)));
}

function clampChatHeight(height: number, stageHeight = getStageSize(null).height): number {
  const maxAllowed = Math.min(CHAT_MAX_HEIGHT, Math.max(CHAT_MIN_HEIGHT, stageHeight - 110));
  return Math.round(Math.max(CHAT_MIN_HEIGHT, Math.min(maxAllowed, height)));
}

const CHANNELS: readonly {
  readonly id: WorldChatChannel;
  readonly labelKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
}[] = [
  { id: "all", labelKey: "theWorld.chat.channelAll", icon: "chat" },
  { id: "chat", labelKey: "theWorld.chat.channelChat", icon: "crew" },
  { id: "system", labelKey: "theWorld.chat.channelSystem", icon: "systemWake" },
  { id: "action", labelKey: "theWorld.chat.channelAction", icon: "tool" },
];

const ROLE_LABEL_KEY: Record<WorldActorSpec["role"], TheWorldMessageKey> = {
  commodore: "theWorld.role.commodore",
  commander: "theWorld.role.commander",
  member: "theWorld.role.member",
};

interface FilterItemMeta {
  readonly key: ChatFilterKey;
  readonly labelKey: TheWorldMessageKey;
  readonly tone: "plain" | "teal" | "cerulean" | "plum" | "amber" | "moss" | "warn";
}

const FILTER_GROUPS: readonly {
  readonly id: string;
  readonly titleKey: TheWorldMessageKey;
  readonly items: readonly FilterItemMeta[];
}[] = [
  {
    id: "dialogue",
    titleKey: "theWorld.chat.groupDialogue",
    items: [
      { key: "commodoreSpeech", labelKey: "theWorld.chat.filterCommodore", tone: "plain" },
      { key: "playerWhisper", labelKey: "theWorld.chat.filterWhisper", tone: "teal" },
      { key: "crewSpeech", labelKey: "theWorld.chat.filterCrew", tone: "cerulean" },
      { key: "peerMail", labelKey: "theWorld.chat.filterPeer", tone: "plum" },
      { key: "asks", labelKey: "theWorld.chat.filterAsks", tone: "amber" },
    ],
  },
  {
    id: "activity",
    titleKey: "theWorld.chat.groupActivity",
    items: [
      { key: "tools", labelKey: "theWorld.chat.filterTools", tone: "moss" },
    ],
  },
  {
    id: "system",
    titleKey: "theWorld.chat.groupSystem",
    items: [
      { key: "systemWake", labelKey: "theWorld.chat.filterWake", tone: "amber" },
      { key: "systemError", labelKey: "theWorld.chat.filterError", tone: "warn" },
    ],
  },
];

function createDefaultFilters(): TabFilterMap {
  return {
    all: {
      commodoreSpeech: true,
      playerWhisper: true,
      crewSpeech: true,
      peerMail: true,
      asks: true,
      tools: false,
      systemWake: false,
      systemError: false,
    },
    chat: {
      commodoreSpeech: true,
      playerWhisper: true,
      crewSpeech: true,
      peerMail: true,
      asks: true,
      tools: false,
      systemWake: false,
      systemError: false,
    },
    system: {
      commodoreSpeech: false,
      playerWhisper: false,
      crewSpeech: false,
      peerMail: false,
      asks: true,
      tools: false,
      systemWake: true,
      systemError: true,
    },
    action: {
      commodoreSpeech: false,
      playerWhisper: false,
      crewSpeech: false,
      peerMail: true,
      asks: false,
      tools: true,
      systemWake: true,
      systemError: true,
    },
  };
}

function loadPrefs(): StoredChatPrefs {
  const defaults: StoredChatPrefs = {
    filters: createDefaultFilters(),
    showTime: true,
    backdrop: "soft",
    expanded: false,
    customWidth: null,
    customHeight: null,
  };
  try {
    const raw = getOptionalScreenStorage()?.device.get(PREFS_STORAGE_KEY) ?? null;
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<StoredChatPrefs>;
    const baseFilters = createDefaultFilters();
    const merged: TabFilterMap = {
      all: { ...baseFilters.all, ...(parsed.filters?.all ?? {}) },
      chat: { ...baseFilters.chat, ...(parsed.filters?.chat ?? {}) },
      system: { ...baseFilters.system, ...(parsed.filters?.system ?? {}) },
      action: { ...baseFilters.action, ...(parsed.filters?.action ?? {}) },
    };
    const customWidth = typeof parsed.customWidth === "number" && Number.isFinite(parsed.customWidth)
      ? Math.round(Math.max(CHAT_MIN_WIDTH, Math.min(CHAT_MAX_WIDTH, parsed.customWidth)))
      : null;
    const customHeight = typeof parsed.customHeight === "number" && Number.isFinite(parsed.customHeight)
      ? Math.round(Math.max(CHAT_MIN_HEIGHT, Math.min(CHAT_MAX_HEIGHT, parsed.customHeight)))
      : null;
    return {
      filters: merged,
      showTime: parsed.showTime === true,
      backdrop: parsed.backdrop === "ghost" || parsed.backdrop === "solid" ? parsed.backdrop : "soft",
      expanded: parsed.expanded === true,
      customWidth,
      customHeight,
    };
  } catch {
    return defaults;
  }
}

function classifyFilterKey(entry: WorldChatFeedEntry): ChatFilterKey {
  switch (entry.kind) {
    case "player":
      return "playerWhisper";
    case "speech":
      return entry.actorRole === "commodore" ? "commodoreSpeech" : "crewSpeech";
    case "peer":
      return "peerMail";
    case "ask":
      return "asks";
    case "action":
      return "tools";
    case "system-wake":
    case "system-info":
      return "systemWake";
    case "system-error":
      return "systemError";
  }
}

function formatClock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

const MAX_COMPACT_CACHE = 512;
const compactLineCache = new Map<string, string>();

/** 마크다운 링크 `[라벨](https://...)` 중간을 자르지 않도록 보존하며 요약을 압축한다. */
function compactReportSummary(text: string, maxLen = 240): string {
  const key = `${maxLen}:${text}`;
  const cached = compactLineCache.get(key);
  if (cached !== undefined) return cached;
  const cleaned = text
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  let result: string;
  if (cleaned.length <= maxLen) {
    result = cleaned;
  } else {
    let cut = maxLen - 1;
    const linkRe = /\[[^\]\r\n]+\]\([^()\r\n]+(?:\([^()\r\n]*\)[^()\r\n]*)*\)/g;
    let match: RegExpExecArray | null;
    while ((match = linkRe.exec(cleaned)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (start < cut && end > cut) {
        cut = end <= maxLen + 120 ? end : start;
        break;
      }
    }
    const sliced = cleaned.slice(0, cut).trimEnd();
    result = sliced.length < cleaned.length ? `${sliced}…` : sliced;
  }
  if (compactLineCache.size >= MAX_COMPACT_CACHE) {
    const oldestKey = compactLineCache.keys().next().value;
    if (oldestKey !== undefined) compactLineCache.delete(oldestKey);
  }
  compactLineCache.set(key, result);
  return result;
}

/** 접힌 텍스트 미리보기에는 카드의 프로그램 대신 앞선 설명(없으면 카드 표지)을 남긴다. */
function previewWords(entry: WorldChatFeedEntry, t: Translate<TheWorldMessageKey>): string {
  if (!entry.openUIOrigin) return entry.text;
  const start = entry.text.search(/^[ \t>]*(?:`{3,}|~{3,})[ \t]*openui(?:-lang)?(?=\s|$)/im);
  return start < 0 ? entry.text : entry.text.slice(0, start).trim() || t("theWorld.chat.visualCard");
}

function formatBubbleSnippet(text: string, maxLen = 36): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

/**
 * 실시간 채팅·감시자 깨우기·도구 활동 피드를 3D 말풍선으로 중계하는 경량 헤드리스 컴포넌트.
 * `WorldStage` 루트가 아닌 독립 자식으로 구독해 LLM 스트리밍 중 루트 리렌더를 원천 차단한다.
 */
export const WorldSpeechSync = memo(function WorldSpeechSync({
  actors,
  deps,
  onPushSpeech,
  onCourierEvent,
  onReportsChanged,
}: {
  readonly actors: readonly WorldActorSpec[];
  readonly deps: TheWorldClientDeps;
  readonly onPushSpeech: (actorId: string, text: string) => void;
  readonly onCourierEvent?: ((fromActorId: string, targetName: string) => void) | undefined;
  readonly onReportsChanged?: ((items: readonly WorldMailboxItem[]) => void) | undefined;
}) {
  const chatFeed = deps.useWorldChatFeed(actors);
  const t = getWorldT(deps.commodore.language());
  const mountedAtRef = useRef(Date.now());
  const lastBubbleSigRef = useRef<Record<string, string>>({});
  const seenLiveEventIdsRef = useRef<Set<string>>(new Set());
  const lastReportsSigRef = useRef<string>("");

  useEffect(() => {
    const mountAt = mountedAtRef.current;
    const cutoff = mountAt - 5_000;
    const latestByActor = new Map<string, (typeof chatFeed)[number]>();
    const latestReportByActor = new Map<string, (typeof chatFeed)[number]>();
    const seen = seenLiveEventIdsRef.current;
    let shouldChime = false;

    for (const entry of chatFeed) {
      // 마운트 이후 새로 도착한 실시간 사건만 효과음/전령 비행 트리거 (초기 히스토리 로드 무음 보장)
      if (entry.at > mountAt && !seen.has(entry.id)) {
        seen.add(entry.id);
        if (entry.kind === "system-wake" || entry.kind === "ask") {
          shouldChime = true;
        } else if (entry.kind === "peer" && entry.targetName && onCourierEvent) {
          onCourierEvent(entry.actorId, entry.targetName);
        }
      }

      if (
        onReportsChanged
        && !entry.streaming
        && entry.kind === "speech"
        && entry.actorRole === "commodore"
        && entry.actorId !== WORLD_ADMIRAL_ACTOR_ID
        && entry.text.trim().length > 0
        && isExplicitMailboxReport(entry.text)
      ) {
        const prevReport = latestReportByActor.get(entry.actorId);
        if (!prevReport || entry.at >= prevReport.at) {
          latestReportByActor.set(entry.actorId, entry);
        }
      }

      if (entry.kind === "player") continue;
      if (entry.at < cutoff && !entry.streaming) continue;
      latestByActor.set(entry.actorId, entry);
    }

    if (seen.size > 400) {
      const keep = chatFeed.map((e) => e.id);
      seen.clear();
      for (const id of keep) seen.add(id);
    }

    if (shouldChime) {
      playWakeChime();
    }

    for (const [actorId, entry] of latestByActor.entries()) {
      const bubbleText = entry.kind === "ask"
        ? formatBubbleSnippet(entry.text, 34)
        : entry.kind === "speech" || entry.kind === "peer"
          ? formatBubbleSnippet(previewWords(entry, t), 38)
          : "";
      if (!bubbleText) continue;
      const sig = `${entry.id}:${bubbleText}`;
      if (lastBubbleSigRef.current[actorId] === sig) continue;
      lastBubbleSigRef.current[actorId] = sig;
      onPushSpeech(actorId, bubbleText);
    }

    if (onReportsChanged) {
      const actorById = new Map<string, WorldActorSpec>();
      for (const actor of actors) {
        actorById.set(actor.id, actor);
      }
      const reports: WorldMailboxItem[] = [];
      for (const entry of latestReportByActor.values()) {
        const summary = compactReportSummary(previewWords(entry, t), 240);
        if (!summary) continue;
        const actor = actorById.get(entry.actorId);
        reports.push({
          key: entry.id,
          kind: "report",
          title: "",
          summary,
          commodoreId: actor?.commodoreId,
          commodoreName: actor?.name ?? entry.actorName,
          commodoreTone: actor?.tone ?? entry.actorTone,
          actorId: entry.actorId,
          at: entry.at,
        });
      }
      reports.sort((a, b) => b.at - a.at);
      const bounded = reports.slice(0, 12);
      const reportsSig = bounded
        .map((item) => `${item.key}:${item.at}:${item.summary.length}:${item.commodoreName}`)
        .join("|");
      if (reportsSig !== lastReportsSigRef.current) {
        lastReportsSigRef.current = reportsSig;
        onReportsChanged(bounded);
      }
    }
  }, [actors, chatFeed, onCourierEvent, onPushSpeech, onReportsChanged, t]);

  return null;
});

function isBubbleKind(kind: WorldChatFeedEntry["kind"]): boolean {
  return kind === "speech" || kind === "player" || kind === "peer" || kind === "ask";
}

function isGroupedWithPrev(
  entry: WorldChatFeedEntry,
  prev: WorldChatFeedEntry | undefined,
): boolean {
  if (!prev) return false;
  if (!isBubbleKind(entry.kind) || !isBubbleKind(prev.kind)) return false;
  if (entry.kind !== prev.kind) return false;
  if (entry.kind === "player") {
    return entry.targetName === prev.targetName && entry.at - prev.at < 120_000;
  }
  return entry.actorId === prev.actorId && entry.at - prev.at < 120_000;
}

const ChatLogLine = memo(function ChatLogLine({
  entry,
  actor,
  admiralStyle,
  weatherMode,
  showTime,
  locale,
  t,
  renderChatMarkdown,
  onFocusActor,
  onReplyActor,
  grouped = false,
  ambient = false,
  clampLines = false,
  expanded = false,
  onToggleExpand,
}: {
  readonly entry: WorldChatFeedEntry;
  readonly actor?: WorldActorSpec | undefined;
  readonly admiralStyle: WorldAdmiralStyle;
  readonly weatherMode: WorldWeatherMode;
  readonly showTime: boolean;
  readonly locale: ConsoleLocale;
  readonly t: Translate<TheWorldMessageKey>;
  readonly renderChatMarkdown: TheWorldClientDeps["renderChatMarkdown"];
  readonly onFocusActor: (actorId: string) => void;
  readonly onReplyActor?: ((actorId: string) => void) | undefined;
  readonly grouped?: boolean | undefined;
  readonly ambient?: boolean | undefined;
  readonly clampLines?: boolean | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggleExpand?: ((entryId: string) => void) | undefined;
}) {
  const timeNode = showTime ? (
    <span className="the-world-chat-time">{formatClock(entry.at)}</span>
  ) : null;

  const canExpand = Boolean(clampLines && onToggleExpand);
  const clampClass = clampLines ? (expanded ? " is-expanded-line" : " is-clamped") : "";
  const useMarkdown = !ambient || expanded;
  const formatBody = (raw: string, limit: number) => (expanded ? raw : compactReportSummary(raw, limit));
  const handleLineClick = canExpand
    ? (e: ReactMouseEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button, a, input, select, summary, [data-action="copy-code"], .diagram-block')) return;
      if (window.getSelection()?.toString()) return;
      e.stopPropagation();
      onToggleExpand?.(entry.id);
    }
    : undefined;
  const handleLinePointerDown = canExpand
    ? (e: ReactPointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
    }
    : undefined;

  // 시스템·도구 항목은 전용 탭이나 필터 활성화 시에만 간결한 중앙 캡슐 알림으로 표시
  if (
    entry.kind === "system-wake"
    || entry.kind === "system-error"
    || entry.kind === "system-info"
    || entry.kind === "action"
  ) {
    const noticeTone = entry.kind === "system-error" || entry.failed
      ? " is-error"
      : entry.kind === "action"
        ? " is-action"
        : " is-wake";
    const noticeLabel = entry.kind === "system-wake"
      ? t("theWorld.chat.tagWatcher")
      : entry.kind === "system-error"
        ? (entry.badge ?? t("theWorld.chat.fallbackError"))
        : entry.kind === "action"
          ? (entry.badge ?? t("theWorld.chat.fallbackTool"))
          : (entry.badge ?? t("theWorld.chat.fallbackInfo"));
    const bodyText = entry.text && entry.text !== entry.badge
      ? formatBody(entry.text, 140)
      : "";
    return (
      <div
        className={`the-world-chat-notice${noticeTone}${clampClass}`}
        onPointerDown={handleLinePointerDown}
        onClick={handleLineClick}
      >
        <span className="the-world-chat-notice-pill">
          <span className="the-world-chat-notice-badge">{noticeLabel}</span>
          <button
            type="button"
            className="the-world-chat-actor-link"
            data-tone={entry.actorTone}
            onClick={() => onFocusActor(entry.actorId)}
          >
            {entry.actorName}
          </button>
          {bodyText ? (
            <span className="the-world-chat-notice-text">
              <WorldInlineMarkdown text={bodyText} />
            </span>
          ) : null}
          {entry.streaming ? <span className="the-world-chat-cursor">⋯</span> : null}
          {timeNode}
        </span>
      </div>
    );
  }

  // 제독(나)의 메시지: 우측 정렬 따뜻한 말풍선
  if (entry.kind === "player") {
    return (
      <div
        className={`the-world-chat-row is-mine${grouped ? " is-grouped" : ""}${ambient ? " is-ambient-row" : ""}`}
        onPointerDown={handleLinePointerDown}
        onClick={handleLineClick}
      >
        <div className="the-world-chat-col is-mine">
          {!grouped && entry.targetName ? (
            <div className="the-world-chat-sender is-mine">
              <span className="the-world-chat-target-pill">→ {entry.targetName}</span>
            </div>
          ) : null}
          <div className="the-world-chat-bubble-line is-mine">
            {timeNode}
            <div className={`the-world-chat-bubble is-mine${useMarkdown ? " is-markdown" : ""}${clampClass}`}>
              {entry.badge ? <span className="the-world-chat-inline-badge">{entry.badge}</span> : null}
              {useMarkdown ? (
                renderChatMarkdown(entry, locale)
              ) : (
                <span className="the-world-chat-bubble-body">
                  <WorldInlineMarkdown text={formatBody(entry.text, 240)} />
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 사령관·지휘관·구성원 메시지: 좌측 정렬 아바타 + 이름 + 말풍선
  const isAsk = entry.kind === "ask";
  const isPeer = entry.kind === "peer";
  const isAdmiralEntry = entry.actorId === WORLD_ADMIRAL_ACTOR_ID;
  const avatarSize = ambient ? 20 : 26;
  const isGenericCommanderLabel = entry.actorName === "지휘관" || entry.actorName === "Commander";
  const displayActorName =
    entry.actorRole === "commander" && isGenericCommanderLabel && actor?.name
      ? actor.name
      : entry.actorName;
  const ownerCommodoreName = entry.ownerCommodoreName ?? actor?.ownerCommodoreName;
  const objectiveTitle = entry.objectiveTitle ?? actor?.objectiveTitle;
  const senderContextParts =
    entry.actorRole === "commander" || entry.actorRole === "member"
      ? [ownerCommodoreName, objectiveTitle].filter((part): part is string => Boolean(part && part.trim()))
      : [];
  const senderContextLabel = senderContextParts.length > 0 ? senderContextParts.join(" · ") : null;
  const senderContext = objectiveTitle ? <>{ownerCommodoreName && `${ownerCommodoreName} · `}<SwarmGlyph mode={entry.executionMode ?? actor?.executionMode} />{objectiveTitle}</> : senderContextLabel;
  const avatarInitial = displayActorName.trim().slice(0, 1) || "?";

  return (
    <div
      className={`the-world-chat-row is-other${grouped ? " is-grouped" : ""}${ambient ? " is-ambient-row" : ""}${isAsk ? " is-ask" : ""}${isPeer ? " is-peer" : ""}`}
      onPointerDown={handleLinePointerDown}
      onClick={handleLineClick}
    >
      <div className="the-world-chat-avatar-slot">
        {!grouped ? (
          <button
            type="button"
            className="the-world-chat-avatar-btn"
            data-tone={entry.actorTone}
            aria-label={t("theWorld.chat.openActorAria", { name: displayActorName })}
            onClick={() => onFocusActor(entry.actorId)}
          >
            {isAdmiralEntry ? (
              <AdmiralAvatar
                state={entry.streaming ? "working" : "idle"}
                hat={admiralStyle.hat}
                tone={admiralStyle.tone}
                cape={admiralStyle.cape}
                size={avatarSize}
                decorative
                testId={ambient ? "world-chat-ambient-admiral-avatar" : "world-chat-admiral-avatar"}
              />
            ) : actor ? (
              <MongleAvatar
                base={actor.baseId}
                tone={actor.tone}
                role={actor.role}
                state={actor.state}
                activity={actor.activity}
                hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
                size={avatarSize}
                label={displayActorName}
                decorative
              />
            ) : (
              <span className="the-world-chat-avatar-fallback">{avatarInitial}</span>
            )}
          </button>
        ) : null}
      </div>

      <div className="the-world-chat-col is-other">
        {!grouped && !ambient ? (
          <div className="the-world-chat-sender">
            <button
              type="button"
              className="the-world-chat-actor-link"
              data-tone={entry.actorTone}
              onClick={() => onFocusActor(entry.actorId)}
            >
              {displayActorName}
            </button>
            {senderContextLabel ? (
              <span className="the-world-chat-sender-context" title={senderContextLabel}>
                {senderContext}
              </span>
            ) : null}
            {isPeer && entry.targetName ? (
              <span className="the-world-chat-target-pill">→ {entry.targetName}</span>
            ) : null}
            {isAsk ? (
              <span className="the-world-chat-ask-chip">{t("theWorld.chat.tagAsk")}</span>
            ) : null}
          </div>
        ) : null}

        <div className="the-world-chat-bubble-line is-other">
          {isAsk ? (
            <div
              role="button"
              tabIndex={ambient ? -1 : 0}
              className={`the-world-chat-bubble is-ask${useMarkdown ? " is-markdown" : ""}${clampClass}`}
              data-tone={entry.actorTone}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('a, button, [data-action="copy-code"], .diagram-block')) return;
                if (window.getSelection()?.toString()) return;
                onFocusActor(entry.actorId);
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onFocusActor(entry.actorId);
                }
              }}
            >
              {ambient && !grouped ? (
                <span className="the-world-chat-ambient-head">
                  {!actor && !isAdmiralEntry ? <span className="the-world-tone-dot" data-tone={entry.actorTone} /> : null}
                  <span className="the-world-chat-ambient-name">{displayActorName}</span>
                  {senderContextLabel ? (
                    <span className="the-world-chat-sender-context" title={senderContextLabel}>
                      {senderContext}
                    </span>
                  ) : null}
                  <span className="the-world-chat-ask-chip">{t("theWorld.chat.tagAsk")}</span>
                </span>
              ) : null}
              {useMarkdown ? (
                renderChatMarkdown(entry, locale)
              ) : (
                <span className="the-world-chat-bubble-body">
                  <WorldInlineMarkdown text={formatBody(entry.text, 200)} />
                </span>
              )}
            </div>
          ) : (
            <div
              className={`the-world-chat-bubble is-other${isPeer ? " is-peer" : ""}${entry.streaming ? " is-streaming" : ""}${useMarkdown ? " is-markdown" : ""}${clampClass}`}
              data-tone={entry.actorTone}
            >
              {ambient && !grouped ? (
                <div className="the-world-chat-ambient-head">
                  {!actor && !isAdmiralEntry ? <span className="the-world-tone-dot" data-tone={entry.actorTone} /> : null}
                  <button
                    type="button"
                    className="the-world-chat-ambient-name"
                    onClick={() => onFocusActor(entry.actorId)}
                  >
                    {displayActorName}
                  </button>
                  {senderContextLabel ? (
                    <span className="the-world-chat-sender-context" title={senderContextLabel}>
                      {senderContext}
                    </span>
                  ) : null}
                  {isPeer && entry.targetName ? (
                    <span className="the-world-chat-target-pill">→ {entry.targetName}</span>
                  ) : null}
                </div>
              ) : null}
              {useMarkdown ? (
                renderChatMarkdown(entry, locale)
              ) : (
                <span className="the-world-chat-bubble-body">
                  <WorldInlineMarkdown text={formatBody(previewWords(entry, t), ambient ? 160 : 260)} />
                </span>
              )}
              {entry.streaming ? <span className="the-world-chat-cursor">▌</span> : null}
            </div>
          )}
          {timeNode}
          {!ambient && actor && onReplyActor ? (
            <button
              type="button"
              className="the-world-chat-reply-btn"
              aria-label={t("theWorld.chat.replyBtnAria", { name: displayActorName })}
              title={t("theWorld.chat.replyBtnTitle", { name: displayActorName })}
              onClick={(e) => {
                e.stopPropagation();
                onReplyActor(actor.id);
              }}
            >
              @
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
});

const MENTION_ALL_ID = "__all__";
const MENTION_SHARED_PREFIX = "shared:";
const BROADCAST_MENTION_TOKENS = ["all", "everyone", "전체", "모두"] as const;
const MENTION_SCOPES = ["all", "actors", "shared"] as const;
const EMPTY_COMMODORE_SUMMARIES: readonly ConsoleCommodoreSummary[] = [];
const NOOP_SUBSCRIBE = () => () => undefined;
const readEmptyCommodoreSummaries = () => EMPTY_COMMODORE_SUMMARIES;

type MentionScope = (typeof MENTION_SCOPES)[number];
type MentionActorStatusKind = "error" | "attention" | "working" | "idle";
type MentionActorPriorityTier = "error" | "attention" | "working" | "recent" | "idle";

const MENTION_TIER_RANK: Record<MentionActorPriorityTier, number> = {
  error: 0,
  attention: 1,
  working: 2,
  recent: 3,
  idle: 4,
};

const MENTION_ROLE_RANK: Record<WorldActorSpec["role"], number> = {
  commodore: 0,
  commander: 1,
  member: 2,
};

function resolveMentionActorTier(
  status: MentionActorStatusKind,
  recentChatAt: number,
): MentionActorPriorityTier {
  if (status === "error") return "error";
  if (status === "attention") return "attention";
  if (status === "working") return "working";
  if (recentChatAt > 0) return "recent";
  return "idle";
}

interface SharedMentionGroup {
  readonly id: string;
  readonly theaterId: string;
  readonly label: string;
  readonly tone: WorldUniqueTheaterEntry["tone"];
  readonly members: readonly WorldActorSpec[];
  readonly memberNames: string;
  readonly status: MentionActorStatusKind;
}

type MentionCandidate =
  | { readonly kind: "broadcast"; readonly id: typeof MENTION_ALL_ID; readonly count: number }
  | {
      readonly kind: "shared";
      readonly id: string;
      readonly group: SharedMentionGroup;
      readonly tier: MentionActorPriorityTier;
      readonly recentChatAt: number;
    }
  | {
      readonly kind: "actor";
      readonly id: string;
      readonly actor: WorldActorSpec;
      readonly status: MentionActorStatusKind;
      readonly tier: MentionActorPriorityTier;
      readonly recentChatAt: number;
    };

type SelectedMentionToken =
  | { readonly kind: "actor"; readonly id: string; readonly actor: WorldActorSpec }
  | { readonly kind: "shared"; readonly id: string; readonly group: SharedMentionGroup };

function resolveMentionActorStatus(actor: WorldActorSpec): MentionActorStatusKind {
  if (actor.role === "commodore") {
    const projected = resolveCommodoreStatusFromActor(actor);
    if (projected.kind === "error") return "error";
    if (projected.kind === "decision") return "attention";
    if (projected.kind === "running" || projected.kind === "queued") return "working";
    return "idle";
  }
  if (actor.state === "error") return "error";
  if (
    actor.needsAttention
    || (actor.askCount ?? 0) > 0
    || actor.state === "awaiting"
    || actor.state === "decision"
    || actor.state === "review"
  ) {
    return "attention";
  }
  if (actor.state === "running" || Boolean(actor.workStep)) return "working";
  return "idle";
}

function resolveMentionSharedStatus(
  theater: WorldUniqueTheaterEntry,
  members: readonly WorldActorSpec[],
): MentionActorStatusKind {
  if (theater.hasError || members.some((m) => resolveMentionActorStatus(m) === "error")) return "error";
  if (theater.needsAttention || members.some((m) => resolveMentionActorStatus(m) === "attention")) return "attention";
  if (Boolean(theater.activeWorkStep) || members.some((m) => resolveMentionActorStatus(m) === "working")) return "working";
  return "idle";
}

function resolveMentionStatusLabel(
  status: MentionActorStatusKind,
  t: Translate<TheWorldMessageKey>,
): string {
  switch (status) {
    case "error":
      return t("theWorld.chat.mentionStatusError");
    case "attention":
      return t("theWorld.chat.mentionStatusAttention");
    case "working":
      return t("theWorld.chat.mentionStatusWorking");
    case "idle":
      return t("theWorld.chat.mentionStatusIdle");
  }
}

function matchesSharedGroupQuery(group: SharedMentionGroup, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const compactQuery = trimmed.replace(/\s+/g, "");
  const lowerLabel = group.label.toLowerCase();
  const compactLabel = lowerLabel.replace(/\s+/g, "");
  if (lowerLabel.includes(trimmed) || compactLabel.includes(compactQuery)) {
    return true;
  }
  if (group.theaterId.toLowerCase().includes(trimmed)) {
    return true;
  }
  return group.members.some((member) => {
    const lowerName = member.name.toLowerCase();
    return lowerName.includes(trimmed) || lowerName.replace(/\s+/g, "").includes(compactQuery);
  });
}

function matchesBroadcastQuery(query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  return BROADCAST_MENTION_TOKENS.some((token) => token.includes(trimmed));
}

interface WorldSlashCommandSpec {
  readonly id: string;
  readonly aliases?: readonly string[] | undefined;
  readonly argHint?: string | undefined;
  readonly takesArg?: boolean | undefined;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly descKey: TheWorldMessageKey;
}

const WORLD_SLASH_COMMANDS: readonly WorldSlashCommandSpec[] = [
  { id: "warp", aliases: ["tp", "go", "이동"], argHint: "[target]", takesArg: true, icon: "compass", tone: "cerulean", descKey: "theWorld.chat.slash.warp" },
  { id: "rally", aliases: ["소집"], icon: "rally", tone: "amber", descKey: "theWorld.chat.slash.rally" },
  { id: "quests", aliases: ["quest", "qb", "퀘스트"], icon: "questBoard", tone: "amber", descKey: "theWorld.chat.slash.quests" },
  { id: "warroom", aliases: ["wr", "상황실"], icon: "warRoom", tone: "teal", descKey: "theWorld.chat.slash.warroom" },
  { id: "mail", aliases: ["mailbox", "우체통"], icon: "mail", tone: "amber", descKey: "theWorld.chat.slash.mail" },
  { id: "gazette", aliases: ["news", "일보"], icon: "gazette", tone: "amber", descKey: "theWorld.chat.slash.gazette" },
  { id: "focus", aliases: ["timer", "집중"], argHint: "[15|25|50]", takesArg: true, icon: "clock", tone: "teal", descKey: "theWorld.chat.slash.focus" },
  { id: "fly", aliases: ["flight", "비행"], icon: "mapOverview", tone: "moss", descKey: "theWorld.chat.slash.fly" },
  { id: "cinema", aliases: ["관전"], icon: "cinema", tone: "teal", descKey: "theWorld.chat.slash.cinema" },
  { id: "weather", aliases: ["날씨"], argHint: "[clear|sakura|rain|snow]", takesArg: true, icon: "weather", tone: "cerulean", descKey: "theWorld.chat.slash.weather" },
  { id: "time", aliases: ["시간"], argHint: "[auto|day|sunset|night]", takesArg: true, icon: "sun", tone: "amber", descKey: "theWorld.chat.slash.time" },
  { id: "console", aliases: ["exit", "콘솔"], icon: "portalExit", tone: "cerulean", descKey: "theWorld.chat.slash.console" },
];

function parseSlashDraft(text: string): { readonly cmdQuery: string; readonly hasSpace: boolean; readonly arg: string } | null {
  if (!text.startsWith("/")) return null;
  const rest = text.slice(1);
  const spaceIdx = rest.search(/\s/);
  if (spaceIdx === -1) {
    return { cmdQuery: rest.toLowerCase(), hasSpace: false, arg: "" };
  }
  return {
    cmdQuery: rest.slice(0, spaceIdx).toLowerCase(),
    hasSpace: true,
    arg: rest.slice(spaceIdx + 1).trim(),
  };
}

/** 입력 문자열 끝의 활성 `@검색어` 토큰(공백 포함 이름 지원)을 추출한다. */
function findTrailingMentionToken(text: string): { readonly start: number; readonly query: string } | null {
  const match = /(?:^|\s)@([^\n@]*)$/.exec(text);
  if (!match) return null;
  const atIndex = text.lastIndexOf("@");
  if (atIndex < 0) return null;
  return { start: atIndex, query: match[1] ?? "" };
}

function extractCommanderObjectiveTitle(
  actor: WorldActorSpec,
  t: Translate<TheWorldMessageKey>,
): string | null {
  if (actor.role !== "commander") return null;
  const raw = actor.subtitle.trim();
  if (!raw) return null;
  const roleLabel = t(ROLE_LABEL_KEY.commander);
  const rolePrefix = `${roleLabel} · `;
  if (raw.startsWith(rolePrefix)) {
    const title = raw.slice(rolePrefix.length).trim();
    return title.length > 0 ? title : null;
  }
  const sepIdx = raw.indexOf("·");
  if (sepIdx >= 0) {
    const title = raw.slice(sepIdx + 1).trim();
    return title.length > 0 ? title : null;
  }
  return raw !== roleLabel ? raw : null;
}

function matchesActorQuery(
  actor: WorldActorSpec,
  query: string,
  t: Translate<TheWorldMessageKey>,
): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const compactQuery = trimmed.replace(/\s+/g, "");
  const lowerName = actor.name.toLowerCase();
  const compactName = lowerName.replace(/\s+/g, "");
  if (lowerName.includes(trimmed) || compactName.includes(compactQuery)) {
    return true;
  }
  const objectiveTitle = extractCommanderObjectiveTitle(actor, t);
  if (!objectiveTitle) return false;
  const combined = `${actor.name} ${objectiveTitle}`.toLowerCase();
  const compactCombined = combined.replace(/\s+/g, "");
  return combined.includes(trimmed) || compactCombined.includes(compactQuery);
}

/** 직접 타이핑한 `@전체 안녕` / `@all hi` / `@nebula-design-kit 안녕` / `@보리 안녕` 문장에서 멘션 대상과 본문을 분리한다. */
function extractInlineMentions(
  rawText: string,
  actors: readonly WorldActorSpec[],
  sharedGroups: readonly SharedMentionGroup[] = [],
): { readonly matched: readonly WorldActorSpec[]; readonly body: string; readonly isBroadcast: boolean } {
  type InlineTarget =
    | { readonly token: string; readonly compactToken: string; readonly members: readonly WorldActorSpec[] };
  const inlineTargets: InlineTarget[] = [
    ...actors.map((actor) => {
      const lowerName = actor.name.toLowerCase();
      return {
        token: lowerName,
        compactToken: lowerName.replace(/\s+/g, ""),
        members: [actor],
      };
    }),
    ...sharedGroups.map((group) => {
      const lowerLabel = group.label.toLowerCase();
      return {
        token: lowerLabel,
        compactToken: lowerLabel.replace(/\s+/g, ""),
        members: group.members,
      };
    }),
  ].sort((a, b) => b.token.length - a.token.length);
  const commodores = actors.filter((a) => a.role === "commodore" && Boolean(a.commodoreId));
  const found: WorldActorSpec[] = [];
  const seen = new Set<string>();
  let isBroadcast = false;
  let remaining = rawText;

  let progress = true;
  while (progress) {
    progress = false;
    const trimmedStart = remaining.trimStart();
    if (!trimmedStart.startsWith("@")) break;
    const afterAt = trimmedStart.slice(1);
    const lowerAfter = afterAt.toLowerCase();

    if (commodores.length > 0) {
      let broadcastConsumed = 0;
      for (const token of BROADCAST_MENTION_TOKENS) {
        if (lowerAfter.startsWith(token)) {
          const nextChar = afterAt[token.length];
          if (nextChar === undefined || /\s/.test(nextChar)) {
            broadcastConsumed = token.length;
            break;
          }
        }
      }
      if (broadcastConsumed > 0) {
        isBroadcast = true;
        for (const cmd of commodores) {
          if (!seen.has(cmd.id)) {
            seen.add(cmd.id);
            found.push(cmd);
          }
        }
        remaining = afterAt.slice(broadcastConsumed).trimStart();
        progress = true;
        continue;
      }
    }

    for (const target of inlineTargets) {
      let consumedLen = 0;
      if (lowerAfter.startsWith(target.token)) {
        const nextChar = afterAt[target.token.length];
        if (nextChar === undefined || /\s/.test(nextChar)) {
          consumedLen = target.token.length;
        }
      } else if (target.compactToken !== target.token && lowerAfter.startsWith(target.compactToken)) {
        const nextChar = afterAt[target.compactToken.length];
        if (nextChar === undefined || /\s/.test(nextChar)) {
          consumedLen = target.compactToken.length;
        }
      }
      if (consumedLen > 0) {
        for (const member of target.members) {
          if (!seen.has(member.id)) {
            seen.add(member.id);
            found.push(member);
          }
        }
        remaining = afterAt.slice(consumedLen).trimStart();
        progress = true;
        break;
      }
    }
  }

  return { matched: found, body: remaining.trim(), isBroadcast };
}

const QUICK_DIRECTIVE_PRESETS = [
  { labelKey: "theWorld.chat.quickBriefingLabel", textKey: "theWorld.chat.quickBriefingText" },
  { labelKey: "theWorld.chat.quickGoalsLabel", textKey: "theWorld.chat.quickGoalsText" },
  { labelKey: "theWorld.chat.quickRoutineLabel", textKey: "theWorld.chat.quickRoutineText" },
] as const;

interface WorldChatComposerHandle {
  readonly focusInput: (moveCaretToEnd?: boolean) => void;
  readonly blurInput: () => void;
  readonly resetPopovers: () => void;
  readonly dismissActivePopover: () => boolean;
  readonly addReplyMention: (actorId: string) => void;
}

interface WorldChatComposerProps {
  readonly actors: readonly WorldActorSpec[];
  readonly sharedTheaters?: readonly WorldUniqueTheaterEntry[] | undefined;
  readonly recentActorAtById: ReadonlyMap<string, number>;
  readonly nearActor: WorldActorSpec | null;
  readonly chatActive: boolean;
  readonly pendingChatMention: ReturnType<typeof useWorldStore>["pendingChatMention"];
  readonly admiralEnabled?: boolean | undefined;
  readonly onOpenAdmiralCommandRoom?: (() => void) | undefined;
  readonly deps: TheWorldClientDeps;
  readonly t: Translate<TheWorldMessageKey>;
  readonly onStatusBanner: (msg: string) => void;
  readonly onExecuteSlashCommand?: ((command: string, arg: string) => boolean) | undefined;
  readonly onAddOptimistic: (entries: readonly WorldChatFeedEntry[]) => void;
  readonly onRemoveOptimistic: (ids: ReadonlySet<string>) => void;
  readonly onEscapeFromInput: () => void;
}

/**
 * 입력창·멘션/슬래시 자동완성·빠른 지시 칩을 별도 경계로 분리해 타이핑마다 채팅 로그 전체가 다시 그려지지 않게 한다.
 */
const WorldChatComposer = memo(forwardRef<WorldChatComposerHandle, WorldChatComposerProps>(function WorldChatComposer({
  actors,
  sharedTheaters,
  recentActorAtById,
  nearActor,
  chatActive,
  pendingChatMention,
  admiralEnabled = false,
  onOpenAdmiralCommandRoom,
  deps,
  t,
  onStatusBanner,
  onExecuteSlashCommand,
  onAddOptimistic,
  onRemoveOptimistic,
  onEscapeFromInput,
}, ref) {
  const weatherMode = useWorldWeatherMode();
  const [mentionIds, setMentionIds] = useState<readonly string[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionScope, setMentionScope] = useState<MentionScope>("all");
  const [mentionDismissedAt, setMentionDismissedAt] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedAt, setSlashDismissedAt] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const mentionListRef = useRef<HTMLDivElement | null>(null);
  const activeMentionItemRef = useRef<HTMLButtonElement | null>(null);
  const sentHistoryRef = useRef<string[]>([]);
  const historyCursorRef = useRef(-1);
  const historySavedDraftRef = useRef("");
  const optimisticSeqRef = useRef(0);
  const actorsRef = useRef(actors);
  actorsRef.current = actors;
  const activePopoverStateRef = useRef<{
    readonly slashVisible: boolean;
    readonly mentionVisible: boolean;
    readonly draft: string;
  }>({ slashVisible: false, mentionVisible: false, draft: "" });

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      const nextHeight = Math.min(el.scrollHeight, CHAT_INPUT_MAX_HEIGHT);
      el.style.height = `${nextHeight}px`;
      el.style.overflowY = el.scrollHeight > CHAT_INPUT_MAX_HEIGHT ? "auto" : "hidden";
    } else {
      el.style.height = "";
      el.style.overflowY = "hidden";
    }
  }, [draft, chatActive, mentionIds.length]);

  useImperativeHandle(ref, () => ({
    focusInput(moveCaretToEnd = false) {
      const input = inputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      if (moveCaretToEnd) {
        const end = input.value.length;
        try {
          input.setSelectionRange(end, end);
        } catch {
          // 선택 범위 설정 미지원 환경 무시
        }
      }
    },
    blurInput() {
      if (document.activeElement === inputRef.current) {
        inputRef.current?.blur();
      }
    },
    resetPopovers() {
      setMentionDismissedAt(null);
      setMentionScope("all");
      setSlashDismissedAt(null);
    },
    dismissActivePopover() {
      const current = activePopoverStateRef.current;
      if (current.slashVisible) {
        setSlashDismissedAt(current.draft);
        return true;
      }
      if (current.mentionVisible) {
        setMentionDismissedAt(current.draft);
        return true;
      }
      return false;
    },
    addReplyMention(actorId: string) {
      if (!actorsRef.current.some((a) => a.id === actorId)) return;
      setMentionDismissedAt(null);
      setMentionIds((prev) => {
        const cleaned = prev.filter((id) => id !== MENTION_ALL_ID);
        return cleaned.includes(actorId) ? cleaned : [...cleaned, actorId];
      });
      window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    },
  }), []);

  // SimCity 구역 Inspector·우클릭 퀵메뉴·하늘 조망 합동 드래그 등의 `@사령관` 멘션 요청을 수신해 칩 삽입 + 프리필 + 자동 활성화 + 포커스한다.
  useEffect(() => {
    const req = pendingChatMention;
    if (!req) return;
    consumeChatMention(req.nonce);
    setMentionDismissedAt(null);
    const nextIds = req.actorIds && req.actorIds.length > 0 ? req.actorIds : [req.actorId];
    setMentionIds((prev) => {
      const merged = prev.filter((id) => id !== MENTION_ALL_ID);
      for (const id of nextIds) {
        if (id && !merged.includes(id)) merged.push(id);
      }
      return merged;
    });
    if (req.prefillText && req.prefillText.trim().length > 0) {
      const trimmedPrefill = req.prefillText.trim();
      const formatted = req.prefillText.endsWith(" ") ? req.prefillText : `${req.prefillText} `;
      setDraft((prev) => {
        if (prev.trim().length === 0) return formatted;
        if (req.appendDraft) {
          if (prev.includes(trimmedPrefill)) return prev;
          return `${prev.trimEnd()} ${trimmedPrefill}`;
        }
        return prev;
      });
    }
    activateChat();
    window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      try {
        input.setSelectionRange(end, end);
      } catch {
        // 선택 범위 설정 미지원 환경 무시
      }
    });
  }, [pendingChatMention]);

  const commodoreActors = useMemo(
    () => actors.filter((a) => a.role === "commodore" && Boolean(a.commodoreId)),
    [actors],
  );
  const admiralSelected = Boolean(admiralEnabled && mentionIds.includes(WORLD_ADMIRAL_ACTOR_ID));
  const broadcastMentionActive = mentionIds.includes(MENTION_ALL_ID) && commodoreActors.length > 0;

  // 상황실 `@all`과 동일한 `sharedTheaters` 집계를 재사용해 2명 이상 공동 담당 공유 구역 묶음을 구성한다.
  const sharedGroups = useMemo<readonly SharedMentionGroup[]>(() => {
    if (!sharedTheaters || sharedTheaters.length === 0) return [];
    const commodoreById = new Map<string, WorldActorSpec>();
    for (const actor of commodoreActors) {
      if (actor.commodoreId) commodoreById.set(actor.commodoreId, actor);
    }
    const groups: SharedMentionGroup[] = [];
    for (const theater of sharedTheaters) {
      const members: WorldActorSpec[] = [];
      const seenMemberIds = new Set<string>();
      for (const owner of theater.owners) {
        const actor = commodoreById.get(owner.commodoreId);
        if (!actor || seenMemberIds.has(actor.id)) continue;
        seenMemberIds.add(actor.id);
        members.push(actor);
      }
      if (members.length < 2) continue;
      groups.push({
        id: `${MENTION_SHARED_PREFIX}${theater.theaterId}`,
        theaterId: theater.theaterId,
        label: theater.label,
        tone: theater.tone,
        members,
        memberNames: members.map((m) => m.name).join(" · "),
        status: resolveMentionSharedStatus(theater, members),
      });
    }
    return groups;
  }, [commodoreActors, sharedTheaters]);

  const sharedGroupById = useMemo(() => {
    const map = new Map<string, SharedMentionGroup>();
    for (const group of sharedGroups) map.set(group.id, group);
    return map;
  }, [sharedGroups]);

  // 사라진 캐릭터·공유 구역이 멘션 칩에 남아 있지 않도록 삽입 순서를 유지하며 정리한다.
  const selectedMentionTokens = useMemo<readonly SelectedMentionToken[]>(() => {
    const tokens: SelectedMentionToken[] = [];
    for (const id of mentionIds) {
      if (id === MENTION_ALL_ID || id === WORLD_ADMIRAL_ACTOR_ID) continue;
      if (id.startsWith(MENTION_SHARED_PREFIX)) {
        const group = sharedGroupById.get(id);
        if (group) tokens.push({ kind: "shared", id, group });
      } else {
        const actor = actors.find((a) => a.id === id);
        if (actor) tokens.push({ kind: "actor", id, actor });
      }
    }
    return tokens;
  }, [actors, mentionIds, sharedGroupById]);

  const slashParsed = useMemo(
    () => (onExecuteSlashCommand && mentionIds.length === 0 ? parseSlashDraft(draft) : null),
    [draft, mentionIds.length, onExecuteSlashCommand],
  );
  const slashOpen =
    slashParsed !== null
    && !slashParsed.hasSpace
    && slashDismissedAt !== draft;

  const slashCandidates = useMemo<readonly WorldSlashCommandSpec[]>(() => {
    if (!slashOpen || !slashParsed) return [];
    const q = slashParsed.cmdQuery;
    if (!q) return WORLD_SLASH_COMMANDS;
    return WORLD_SLASH_COMMANDS.filter((cmd) => {
      if (cmd.id.includes(q)) return true;
      if (cmd.aliases?.some((alias) => alias.toLowerCase().includes(q))) return true;
      if (t(cmd.descKey).toLowerCase().includes(q)) return true;
      return false;
    });
  }, [slashOpen, slashParsed, t]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashParsed?.cmdQuery, slashCandidates.length]);

  const trailingToken = useMemo(() => findTrailingMentionToken(draft), [draft]);
  const mentionOpen = !slashOpen && trailingToken !== null && mentionDismissedAt !== draft;

  useEffect(() => {
    if (!mentionOpen) {
      setMentionScope("all");
    }
  }, [mentionOpen]);

  const matchedActorCandidates = useMemo<readonly Extract<MentionCandidate, { kind: "actor" }>[]>(() => {
    if (!mentionOpen || !trailingToken) return [];
    const list: Array<Extract<MentionCandidate, { kind: "actor" }> & { readonly rosterIndex: number }> = [];
    for (let rosterIndex = 0; rosterIndex < actors.length; rosterIndex += 1) {
      const actor = actors[rosterIndex]!;
      if (mentionIds.includes(actor.id)) continue;
      if (broadcastMentionActive && actor.role === "commodore" && actor.commodoreId) continue;
      if (!matchesActorQuery(actor, trailingToken.query, t)) continue;
      const status = resolveMentionActorStatus(actor);
      const recentChatAt = recentActorAtById.get(actor.id) ?? 0;
      const tier = resolveMentionActorTier(status, recentChatAt);
      list.push({ kind: "actor", id: actor.id, actor, status, tier, recentChatAt, rosterIndex });
    }
    list.sort((a, b) => {
      const tierDiff = MENTION_TIER_RANK[a.tier] - MENTION_TIER_RANK[b.tier];
      if (tierDiff !== 0) return tierDiff;
      if (a.tier === "recent" && a.recentChatAt !== b.recentChatAt) {
        return b.recentChatAt - a.recentChatAt;
      }
      const roleDiff = MENTION_ROLE_RANK[a.actor.role] - MENTION_ROLE_RANK[b.actor.role];
      if (roleDiff !== 0) return roleDiff;
      return a.rosterIndex - b.rosterIndex;
    });
    return list;
  }, [actors, broadcastMentionActive, mentionIds, mentionOpen, recentActorAtById, t, trailingToken]);

  const matchedSharedCandidates = useMemo<readonly Extract<MentionCandidate, { kind: "shared" }>[]>(() => {
    if (!mentionOpen || !trailingToken || sharedGroups.length === 0) return [];
    const list: Array<Extract<MentionCandidate, { kind: "shared" }> & { readonly originalIndex: number }> = [];
    for (let originalIndex = 0; originalIndex < sharedGroups.length; originalIndex += 1) {
      const group = sharedGroups[originalIndex]!;
      if (mentionIds.includes(group.id)) continue;
      if (broadcastMentionActive) continue;
      if (!matchesSharedGroupQuery(group, trailingToken.query)) continue;
      let recentChatAt = 0;
      for (const member of group.members) {
        const at = recentActorAtById.get(member.id) ?? 0;
        if (at > recentChatAt) recentChatAt = at;
      }
      const tier = resolveMentionActorTier(group.status, recentChatAt);
      list.push({ kind: "shared", id: group.id, group, tier, recentChatAt, originalIndex });
    }
    list.sort((a, b) => {
      const tierDiff = MENTION_TIER_RANK[a.tier] - MENTION_TIER_RANK[b.tier];
      if (tierDiff !== 0) return tierDiff;
      if (a.tier === "recent" && a.recentChatAt !== b.recentChatAt) {
        return b.recentChatAt - a.recentChatAt;
      }
      return a.originalIndex - b.originalIndex;
    });
    return list;
  }, [broadcastMentionActive, mentionIds, mentionOpen, recentActorAtById, sharedGroups, trailingToken]);

  const matchedBroadcastCandidate = useMemo<Extract<MentionCandidate, { kind: "broadcast" }> | null>(() => {
    if (!mentionOpen || !trailingToken) return null;
    if (
      commodoreActors.length >= 2
      && !mentionIds.includes(MENTION_ALL_ID)
      && matchesBroadcastQuery(trailingToken.query)
    ) {
      return { kind: "broadcast", id: MENTION_ALL_ID, count: commodoreActors.length };
    }
    return null;
  }, [commodoreActors.length, mentionIds, mentionOpen, trailingToken]);

  const effectiveMentionScope: MentionScope = sharedGroups.length > 0 ? mentionScope : "all";

  const mentionCandidates = useMemo<readonly MentionCandidate[]>(() => {
    if (!mentionOpen || !trailingToken) return [];
    const list: MentionCandidate[] = [];
    if (effectiveMentionScope !== "shared" && matchedBroadcastCandidate) {
      list.push(matchedBroadcastCandidate);
    }
    if (effectiveMentionScope !== "shared") {
      list.push(...matchedActorCandidates);
    }
    if (effectiveMentionScope !== "actors") {
      list.push(...matchedSharedCandidates);
    }
    return list;
  }, [
    effectiveMentionScope,
    matchedActorCandidates,
    matchedBroadcastCandidate,
    matchedSharedCandidates,
    mentionOpen,
    trailingToken,
  ]);

  const defaultMentionIndex = useMemo(() => {
    if (
      mentionCandidates.length > 1
      && mentionCandidates[0]?.kind === "broadcast"
      && (trailingToken?.query.trim().length ?? 0) === 0
    ) {
      return 1;
    }
    return 0;
  }, [mentionCandidates, trailingToken?.query]);

  const matchesAlreadySelectedMention = useMemo(() => {
    if (!mentionOpen || !trailingToken) return false;
    const query = trailingToken.query.trim();
    if (!query) return false;
    if (broadcastMentionActive) {
      if (matchesBroadcastQuery(query)) return true;
      if (commodoreActors.some((actor) => matchesActorQuery(actor, query, t))) return true;
      if (sharedGroups.some((group) => matchesSharedGroupQuery(group, query))) return true;
    }
    for (const token of selectedMentionTokens) {
      if (token.kind === "shared" && matchesSharedGroupQuery(token.group, query)) {
        return true;
      }
      if (token.kind === "actor" && matchesActorQuery(token.actor, query, t)) {
        return true;
      }
    }
    return false;
  }, [broadcastMentionActive, commodoreActors, mentionOpen, selectedMentionTokens, sharedGroups, t, trailingToken]);

  useEffect(() => {
    setMentionIndex(defaultMentionIndex);
    if (mentionListRef.current) {
      mentionListRef.current.scrollTop = 0;
    }
  }, [defaultMentionIndex, trailingToken?.query, effectiveMentionScope, mentionCandidates.length]);

  const activeMentionIndex = mentionCandidates.length > 0
    ? Math.min(mentionIndex, mentionCandidates.length - 1)
    : 0;

  useEffect(() => {
    if (!chatActive || !mentionOpen) return;
    activeMentionItemRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeMentionIndex, chatActive, mentionOpen]);

  const commitMentionCandidate = (candidate: MentionCandidate) => {
    if (candidate.kind === "broadcast") {
      setMentionIds([MENTION_ALL_ID]);
    } else if (candidate.kind === "shared") {
      setMentionIds((prev) => {
        const cleaned = prev.filter((id) => id !== MENTION_ALL_ID);
        return cleaned.includes(candidate.id) ? cleaned : [...cleaned, candidate.id];
      });
    } else {
      setMentionIds((prev) => {
        const cleaned = prev.filter((id) => id !== MENTION_ALL_ID);
        return cleaned.includes(candidate.actor.id) ? cleaned : [...cleaned, candidate.actor.id];
      });
    }
    if (trailingToken) {
      const before = draft.slice(0, trailingToken.start).replace(/[ \t]+$/, "");
      setDraft(before ? (before.endsWith("\n") ? before : `${before} `) : "");
    }
    setMentionDismissedAt(null);
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  };

  const triggerMentionPicker = () => {
    setMentionDismissedAt(null);
    if (!trailingToken) {
      setDraft((prev) => (prev.length === 0 || /\s$/.test(prev) ? `${prev}@` : `${prev} @`));
    }
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  };

  const resolveSlashCommandSpec = useCallback((token: string): WorldSlashCommandSpec | null => {
    const normalized = token.trim().toLowerCase();
    if (!normalized) return null;
    for (const cmd of WORLD_SLASH_COMMANDS) {
      if (cmd.id === normalized || cmd.aliases?.some((a) => a.toLowerCase() === normalized)) {
        return cmd;
      }
    }
    return null;
  }, []);

  const executeSlashDraft = useCallback((commandId: string, arg: string) => {
    if (!onExecuteSlashCommand) return false;
    const ok = onExecuteSlashCommand(commandId, arg);
    setDraft("");
    setSlashDismissedAt(null);
    setMentionDismissedAt(null);
    if (ok) {
      deactivateChat();
      inputRef.current?.blur();
    }
    return ok;
  }, [onExecuteSlashCommand]);

  const handleSend = async () => {
    const raw = draft.trim();
    if (!raw || sending) return;

    if (
      mentionOpen
      && mentionCandidates.length === 0
      && trailingToken
      && matchesAlreadySelectedMention
      && draft.slice(0, trailingToken.start).trim().length === 0
    ) {
      setDraft("");
      setMentionDismissedAt(null);
      window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      return;
    }

    if (onExecuteSlashCommand && mentionIds.length === 0 && raw.startsWith("/")) {
      const parsed = parseSlashDraft(raw);
      const spec = parsed ? resolveSlashCommandSpec(parsed.cmdQuery) : null;
      if (spec) {
        executeSlashDraft(spec.id, parsed?.arg ?? "");
      } else {
        onStatusBanner(t("theWorld.chat.slashUnknownToast", { cmd: parsed?.cmdQuery || "" }));
      }
      return;
    }

    const inline = extractInlineMentions(raw, actors, sharedGroups);
    const recipients: WorldActorSpec[] = [];
    const recipientIds = new Set<string>();
    const addRecipient = (actor: WorldActorSpec) => {
      if (recipientIds.has(actor.id)) return;
      recipientIds.add(actor.id);
      recipients.push(actor);
    };
    if (broadcastMentionActive) {
      for (const cmd of commodoreActors) addRecipient(cmd);
    } else {
      for (const token of selectedMentionTokens) {
        if (token.kind === "shared") {
          for (const member of token.group.members) addRecipient(member);
        } else {
          addRecipient(token.actor);
        }
      }
    }
    for (const candidate of inline.matched) {
      addRecipient(candidate);
    }
    const usedBroadcast = (broadcastMentionActive || inline.isBroadcast) && commodoreActors.length >= 2;

    const body = inline.matched.length > 0 ? inline.body : raw;
    if (!body) return;

    const sendToAdmiral = Boolean(admiralSelected && deps.sendMessageToAdmiral);
    if (recipients.length === 0 && !sendToAdmiral) {
      if (nearActor) {
        recipients.push(nearActor);
      } else {
        triggerMentionPicker();
        onStatusBanner(t("theWorld.chat.mentionRequiredToast"));
        return;
      }
    }

    const prevDraft = draft;
    const prevMentionIds = mentionIds;
    const sendAt = Date.now();
    const senderLabel = t("theWorld.chat.admiralSender");
    const admiralLabel = t("theWorld.admiral.chipLabel");
    const pendingByRecipient = new Map<string, WorldChatFeedEntry>();
    const newOptimistic: WorldChatFeedEntry[] = [];
    if (sendToAdmiral) {
      optimisticSeqRef.current += 1;
      const optEntry: WorldChatFeedEntry = {
        id: `optimistic-player-${sendAt}-${optimisticSeqRef.current}`,
        channel: "chat",
        kind: "player",
        actorId: "player",
        actorName: senderLabel,
        actorRole: "commodore",
        actorTone: "amber",
        targetName: admiralLabel,
        text: body,
        at: sendAt,
      };
      pendingByRecipient.set(WORLD_ADMIRAL_ACTOR_ID, optEntry);
      newOptimistic.push(optEntry);
    }
    for (const recipient of recipients) {
      optimisticSeqRef.current += 1;
      const optEntry: WorldChatFeedEntry = {
        id: `optimistic-player-${sendAt}-${optimisticSeqRef.current}`,
        channel: "chat",
        kind: "player",
        actorId: "player",
        actorName: senderLabel,
        actorRole: "commodore",
        actorTone: "amber",
        targetName: recipient.name,
        text: body,
        at: sendAt,
      };
      pendingByRecipient.set(recipient.id, optEntry);
      newOptimistic.push(optEntry);
    }

    // 전송 직후 우측 말풍선을 즉시 표시하고 입력창을 비워 반응성을 높인다 (실패 시 해당 항목만 롤백)
    if (sentHistoryRef.current[0] !== body) {
      sentHistoryRef.current = [body, ...sentHistoryRef.current].slice(0, 25);
    }
    historyCursorRef.current = -1;
    historySavedDraftRef.current = "";
    onAddOptimistic(newOptimistic);
    setDraft("");
    setMentionIds([]);
    setMentionDismissedAt(null);
    playSend();

    setSending(true);
    try {
      const delivered: string[] = [];
      const failed: string[] = [];
      const failedIds = new Set<string>();
      if (sendToAdmiral && deps.sendMessageToAdmiral) {
        const result = await deps.sendMessageToAdmiral(body);
        if (result.ok) {
          delivered.push(admiralLabel);
        } else {
          const opt = pendingByRecipient.get(WORLD_ADMIRAL_ACTOR_ID);
          if (opt) failedIds.add(opt.id);
          const errorText = deps.formatErrorReason?.(result.error) ?? result.error ?? "unknown";
          failed.push(`${admiralLabel} (${errorText})`);
          optimisticSeqRef.current += 1;
          onAddOptimistic([{
            id: `optimistic-admiral-error-${Date.now()}-${optimisticSeqRef.current}`,
            channel: "chat",
            kind: "system-error",
            actorId: WORLD_ADMIRAL_ACTOR_ID,
            actorName: admiralLabel,
            actorRole: "commodore",
            actorTone: "amber",
            badge: deps.commodore.language() === "en" ? "Send Failed" : "전송 실패",
            text: errorText,
            failed: true,
            at: Date.now(),
          }]);
        }
      }
      for (const recipient of recipients) {
        const result = recipient.role === "commodore" && recipient.commodoreId
          ? await deps.sendMessageToCommodore(recipient.commodoreId, body)
          : recipient.objectiveId
            ? await deps.sendMessageToObjective(recipient.objectiveId, body)
            : { ok: false, error: "no_target" };
        if (result.ok) {
          pushActorSpeech(recipient.id, t("theWorld.chat.receivedSpeech", { text: formatBubbleSnippet(body, 24) }));
          delivered.push(recipient.name);
        } else {
          const opt = pendingByRecipient.get(recipient.id);
          if (opt) failedIds.add(opt.id);
          failed.push(`${recipient.name} (${result.error ?? "unknown"})`);
        }
      }

      if (failedIds.size > 0) {
        onRemoveOptimistic(failedIds);
      }
      if (delivered.length > 0) {
        onStatusBanner(
          usedBroadcast
            ? t("theWorld.chat.broadcastSentToast", { count: delivered.length })
            : t("theWorld.chat.sentToast", { names: delivered.join(", ") }),
        );
      } else {
        setDraft((cur) => (cur.length === 0 ? prevDraft : cur));
        setMentionIds((cur) => (cur.length === 0 ? prevMentionIds : cur));
      }
      if (failed.length > 0) {
        onStatusBanner(t("theWorld.chat.sendFailedToast", { errors: failed.join(", ") }));
      }
    } finally {
      setSending(false);
    }
  };

  if (actors.length === 0) return null;

  const quickDirectivesVisible = chatActive && draft.trim().length === 0 && !mentionOpen;
  const showMentionPopover =
    chatActive
    && mentionOpen
    && (mentionCandidates.length > 0 || (effectiveMentionScope !== "all" && sharedGroups.length > 0));
  activePopoverStateRef.current = {
    slashVisible: chatActive && slashOpen && slashCandidates.length > 0,
    mentionVisible:
      chatActive
      && (showMentionPopover || (mentionOpen && Boolean(trailingToken) && matchesAlreadySelectedMention)),
    draft,
  };
  const showSectionHeaders =
    effectiveMentionScope === "all"
    && matchedActorCandidates.length > 0
    && matchedSharedCandidates.length > 0;
  const placeholderText = broadcastMentionActive
    ? t("theWorld.chat.inputTargetedPlaceholder", {
        names: t("theWorld.chat.mentionAllChip", { count: commodoreActors.length }),
      })
    : selectedMentionTokens.length > 0
      ? t("theWorld.chat.inputTargetedPlaceholder", {
          names: selectedMentionTokens
            .map((token) => (
              token.kind === "shared"
                ? t("theWorld.chat.mentionSharedTargetLabel", {
                    name: token.group.label,
                    count: token.group.members.length,
                  })
                : token.actor.name
            ))
            .join(", "),
        })
      : nearActor
        ? t("theWorld.chat.inputNearPlaceholder", { name: nearActor.name })
        : t("theWorld.chat.inputPlaceholder");

  return (
    <div className="the-world-chat-composer-wrap">
      {/* `/` 월드 슬래시 명령어 자동완성 팝오버 */}
      {chatActive && slashOpen && slashCandidates.length > 0 ? (
        <div
          className="the-world-chat-mention-popover"
          role="listbox"
          aria-label={t("theWorld.chat.slashListAria")}
        >
          <div className="the-world-crest" aria-hidden="true" />
          <div className="the-world-chat-mention-list">
            {slashCandidates.map((cmd, idx) => {
              const active = idx === slashIndex;
              return (
                <button
                  key={cmd.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`the-world-chat-mention-item${active ? " is-active" : ""}`}
                  onMouseEnter={() => setSlashIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (cmd.takesArg) {
                      setDraft(`/${cmd.id} `);
                      setSlashDismissedAt(null);
                      window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
                    } else {
                      executeSlashDraft(cmd.id, "");
                    }
                  }}
                >
                  <span className="the-world-chat-slash-icon" aria-hidden="true">
                    <WorldIcon name={cmd.icon} size={13} tone={cmd.tone} />
                  </span>
                  <span className={`the-world-chat-slash-cmd${cmd.argHint ? "" : " is-grow"}`}>/{cmd.id}</span>
                  {cmd.argHint ? (
                    <span className="the-world-chat-slash-arg">{cmd.argHint}</span>
                  ) : null}
                  <span className="the-world-chat-mention-role">{t(cmd.descKey)}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* `@` 멘션 자동완성 팝오버 (사령관 실시간 상태 점 + 공유 구역 묶음 + 전체 사령관) */}
      {showMentionPopover ? (
        <div
          className="the-world-chat-mention-popover"
          role="listbox"
          aria-label={t("theWorld.chat.mentionListAria")}
        >
          <div className="the-world-crest" aria-hidden="true" />
          {sharedGroups.length > 0 ? (
            <div
              className="the-world-chat-mention-scope-bar"
              role="group"
              aria-label={t("theWorld.chat.mentionScopeAria")}
            >
              {([
                {
                  id: "all" as const,
                  label: t("theWorld.chat.mentionScopeAll"),
                  count: matchedActorCandidates.length + matchedSharedCandidates.length,
                },
                {
                  id: "actors" as const,
                  label: t("theWorld.chat.mentionScopeActors"),
                  count: matchedActorCandidates.length,
                },
                {
                  id: "shared" as const,
                  label: t("theWorld.chat.mentionScopeShared"),
                  count: matchedSharedCandidates.length,
                },
              ]).map((scope) => {
                const active = effectiveMentionScope === scope.id;
                return (
                  <button
                    key={scope.id}
                    type="button"
                    className={`the-world-chat-mention-scope-btn${active ? " is-active" : ""}`}
                    data-mention-scope={scope.id}
                    aria-pressed={active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setMentionScope(scope.id);
                    }}
                  >
                    <span>{scope.label}</span>
                    <span className="the-world-chat-mention-scope-count">{scope.count}</span>
                  </button>
                );
              })}
              <span className="the-world-chat-mention-scope-hint" aria-hidden="true">
                <kbd className="the-world-keycap">Tab</kbd>
                <span>{t("theWorld.chat.mentionScopeTabHint")}</span>
              </span>
            </div>
          ) : null}
          <div ref={mentionListRef} className="the-world-chat-mention-list">
            {mentionCandidates.length === 0 ? (
              <div className="the-world-chat-mention-empty">
                {t("theWorld.chat.mentionEmpty", { query: trailingToken?.query.trim() ?? "" })}
              </div>
            ) : (
              mentionCandidates.map((candidate, idx) => {
                const active = idx === activeMentionIndex;
                const prevCandidate = idx > 0 ? mentionCandidates[idx - 1] : null;
                if (candidate.kind === "broadcast") {
                  return (
                    <Fragment key={candidate.id}>
                      <button
                        ref={active ? activeMentionItemRef : undefined}
                        type="button"
                        role="option"
                        aria-selected={active}
                        data-mention-kind="broadcast"
                        className={`the-world-chat-mention-item is-broadcast${active ? " is-active" : ""}`}
                        onMouseEnter={() => setMentionIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          commitMentionCandidate(candidate);
                        }}
                      >
                        <span className="the-world-chat-mention-all-badge" aria-hidden="true">
                          <WorldIcon name="rally" size={12} tone="amber" />
                        </span>
                        <span className="the-world-chat-mention-name">
                          {t("theWorld.chat.mentionAllLabel")}
                        </span>
                        <span className="the-world-chat-mention-caution-badge">
                          {t("theWorld.chat.mentionAllCautionBadge")}
                        </span>
                        <span className="the-world-chat-mention-role is-broadcast">
                          {t("theWorld.chat.mentionAllRole", { count: candidate.count })}
                        </span>
                      </button>
                      {idx < mentionCandidates.length - 1 ? (
                        <div className="the-world-chat-mention-divider" role="separator" />
                      ) : null}
                    </Fragment>
                  );
                }
                if (candidate.kind === "shared") {
                  const { group, tier } = candidate;
                  const showSharedHeading = showSectionHeaders && prevCandidate?.kind !== "shared";
                  const statusLabel = resolveMentionStatusLabel(group.status, t);
                  return (
                    <Fragment key={group.id}>
                      {showSharedHeading ? (
                        <>
                          {idx > 0 && prevCandidate?.kind !== "broadcast" ? (
                            <div className="the-world-chat-mention-divider" role="separator" />
                          ) : null}
                          <div className="the-world-chat-mention-section-head">
                            {t("theWorld.chat.mentionSectionShared")}
                          </div>
                        </>
                      ) : null}
                      <button
                        ref={active ? activeMentionItemRef : undefined}
                        type="button"
                        role="option"
                        aria-selected={active}
                        data-mention-kind="shared"
                        data-shared-theater-id={group.theaterId}
                        data-status={group.status}
                        data-mention-tier={tier}
                        title={`@${group.label} · ${group.memberNames}`}
                        className={`the-world-chat-mention-item is-shared${active ? " is-active" : ""}`}
                        onMouseEnter={() => setMentionIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          commitMentionCandidate(candidate);
                        }}
                      >
                        <span className="the-world-chat-mention-shared-badge" data-tone={group.tone} aria-hidden="true">
                          <span className="the-world-tone-dot" data-tone={group.tone} />
                        </span>
                        <span className="the-world-chat-mention-name">
                          @{group.label}
                          <span className="the-world-chat-mention-context"> · {group.memberNames}</span>
                        </span>
                        {group.status !== "idle" ? (
                          <span
                            className={`the-world-chat-mention-status-dot is-${group.status}`}
                            title={statusLabel}
                            aria-label={statusLabel}
                          />
                        ) : null}
                        <span className="the-world-chat-mention-role is-shared">
                          {t("theWorld.chat.mentionSharedCount", { count: group.members.length })}
                        </span>
                      </button>
                    </Fragment>
                  );
                }
                const { actor, status, tier } = candidate;
                const showActorsHeading = showSectionHeaders && prevCandidate?.kind !== "actor";
                const objectiveTitle = extractCommanderObjectiveTitle(actor, t);
                const statusLabel = status === "idle" && tier === "recent"
                  ? t("theWorld.chat.mentionStatusRecent")
                  : resolveMentionStatusLabel(status, t);
                const displayLabel = objectiveTitle
                  ? `${actor.name} · ${objectiveTitle} (${statusLabel})`
                  : `${actor.name} (${statusLabel})`;
                return (
                  <Fragment key={actor.id}>
                    {showActorsHeading ? (
                      <div className="the-world-chat-mention-section-head">
                        {t("theWorld.chat.mentionSectionActors")}
                      </div>
                    ) : null}
                    <button
                      ref={active ? activeMentionItemRef : undefined}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-mention-kind="actor"
                      data-actor-id={actor.id}
                      data-status={status}
                      data-mention-tier={tier}
                      title={displayLabel}
                      className={`the-world-chat-mention-item${active ? " is-active" : ""}`}
                      onMouseEnter={() => setMentionIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        commitMentionCandidate(candidate);
                      }}
                    >
                      <MongleAvatar
                        base={actor.baseId}
                        tone={actor.tone}
                        role={actor.role}
                        state={actor.state}
                        activity={actor.activity}
                        hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
                        size={18}
                        label={actor.name}
                        decorative
                      />
                      <span className="the-world-chat-mention-name">
                        {actor.name}
                        {objectiveTitle ? (
                          <span className="the-world-chat-mention-context"> · <SwarmGlyph mode={actor.executionMode} />{objectiveTitle}</span>
                        ) : null}
                      </span>
                      {status !== "idle" ? (
                        <span className={`the-world-chat-mention-status-tag is-${status}`}>
                          {statusLabel}
                        </span>
                      ) : tier === "recent" ? (
                        <span className="the-world-chat-mention-status-tag is-recent">
                          {statusLabel}
                        </span>
                      ) : null}
                      <span className="the-world-chat-mention-role">{t(ROLE_LABEL_KEY[actor.role])}</span>
                    </button>
                  </Fragment>
                );
              })
            )}
          </div>
        </div>
      ) : null}

      <div
        className={`the-world-chat-quick-directives${quickDirectivesVisible ? "" : " is-hidden"}`}
        role="group"
        aria-label={t("theWorld.chat.quickDirectivesAria")}
        aria-hidden={!quickDirectivesVisible}
      >
        {admiralEnabled ? (
          <button
            type="button"
            tabIndex={quickDirectivesVisible ? 0 : -1}
            className={`the-world-chat-quick-chip${admiralSelected ? " is-active" : ""}`}
            data-testid="world-chat-target-admiral"
            aria-pressed={admiralSelected}
            onClick={() => {
              setMentionIds((prev) => {
                const cleaned = prev.filter((id) => id !== MENTION_ALL_ID);
                return cleaned.includes(WORLD_ADMIRAL_ACTOR_ID)
                  ? cleaned.filter((id) => id !== WORLD_ADMIRAL_ACTOR_ID)
                  : [WORLD_ADMIRAL_ACTOR_ID, ...cleaned];
              });
              window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
            }}
          >
            <WorldIcon name="sparkle" size={11} tone="amber" />
            <span>@{t("theWorld.admiral.chipLabel")}</span>
          </button>
        ) : null}
        {QUICK_DIRECTIVE_PRESETS.map((preset) => (
          <button
            key={preset.labelKey}
            type="button"
            tabIndex={quickDirectivesVisible ? 0 : -1}
            className="the-world-chat-quick-chip"
            onClick={() => {
              setDraft(t(preset.textKey));
              window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
            }}
          >
            <WorldIcon name="sparkle" size={11} tone="amber" />
            <span>{t(preset.labelKey)}</span>
          </button>
        ))}
        {admiralEnabled && onOpenAdmiralCommandRoom ? (
          <button
            type="button"
            tabIndex={quickDirectivesVisible ? 0 : -1}
            className="the-world-chat-quick-chip the-world-chat-admiral-continue"
            data-testid="world-chat-continue-admiral"
            onClick={() => onOpenAdmiralCommandRoom()}
          >
            <span>{t("theWorld.admiral.chatContinue")}</span>
          </button>
        ) : null}
      </div>

      <div className="the-world-chat-composer">
        <button
          type="button"
          tabIndex={chatActive ? 0 : -1}
          className={`the-world-chat-at-btn${mentionOpen ? " is-active" : ""}`}
          aria-label={t("theWorld.chat.mentionTriggerAria")}
          title={t("theWorld.chat.mentionTriggerAria")}
          onClick={triggerMentionPicker}
        >
          @
        </button>

        <div className={`the-world-chat-field${broadcastMentionActive ? " is-broadcast" : ""}`}>
          {broadcastMentionActive ? (
            <span className="the-world-chat-mention-chip is-broadcast">
              <WorldIcon name="rally" size={11} tone="amber" />
              <span>@{t("theWorld.chat.mentionAllChip", { count: commodoreActors.length })}</span>
              <span className="the-world-chat-mention-chip-caution">
                {t("theWorld.chat.mentionAllCautionBadge")}
              </span>
              <button
                type="button"
                tabIndex={chatActive ? 0 : -1}
                className="the-world-chat-mention-chip-x"
                aria-label={t("theWorld.chat.mentionAllRemoveAria")}
                onClick={() => setMentionIds((prev) => prev.filter((id) => id !== MENTION_ALL_ID))}
              >
                <WorldIcon name="close" size={10} />
              </button>
            </span>
          ) : null}
          {admiralSelected ? (
            <span className="the-world-chat-mention-chip is-admiral" data-testid="world-chat-admiral-chip">
              <WorldIcon name="sparkle" size={11} tone="amber" />
              <span className="the-world-chat-mention-chip-label">@{t("theWorld.admiral.chipLabel")}</span>
              <button
                type="button"
                tabIndex={chatActive ? 0 : -1}
                className="the-world-chat-mention-chip-x"
                aria-label={t("theWorld.chat.mentionRemoveAria", { name: t("theWorld.admiral.chipLabel") })}
                onClick={() => setMentionIds((prev) => prev.filter((id) => id !== WORLD_ADMIRAL_ACTOR_ID))}
              >
                <WorldIcon name="close" size={10} />
              </button>
            </span>
          ) : null}
          {selectedMentionTokens.map((token) => {
            if (token.kind === "shared") {
              const { group } = token;
              return (
                <span
                  key={group.id}
                  className="the-world-chat-mention-chip is-shared"
                  data-tone={group.tone}
                  data-shared-theater-id={group.theaterId}
                  title={`@${group.label} (${group.memberNames})`}
                >
                  <WorldIcon name="crew" size={11} tone="inherit" />
                  <span className="the-world-chat-mention-chip-label">@{group.label}</span>
                  <span className="the-world-chat-mention-chip-count">
                    {t("theWorld.chat.mentionSharedCount", { count: group.members.length })}
                  </span>
                  <button
                    type="button"
                    tabIndex={chatActive ? 0 : -1}
                    className="the-world-chat-mention-chip-x"
                    aria-label={t("theWorld.chat.mentionRemoveAria", { name: group.label })}
                    onClick={() => setMentionIds((prev) => prev.filter((id) => id !== group.id))}
                  >
                    <WorldIcon name="close" size={10} />
                  </button>
                </span>
              );
            }
            const { actor } = token;
            const objectiveTitle = extractCommanderObjectiveTitle(actor, t);
            const chipLabel = objectiveTitle ? `${actor.name} · ${objectiveTitle}` : actor.name;
            return (
              <span
                key={actor.id}
                className="the-world-chat-mention-chip"
                data-tone={actor.tone}
                title={chipLabel}
              >
                <span className="the-world-chat-mention-chip-label">@{actor.name}{objectiveTitle && <> · <SwarmGlyph mode={actor.executionMode} />{objectiveTitle}</>}</span>
                <button
                  type="button"
                  tabIndex={chatActive ? 0 : -1}
                  className="the-world-chat-mention-chip-x"
                  aria-label={t("theWorld.chat.mentionRemoveAria", { name: actor.name })}
                  onClick={() => setMentionIds((prev) => prev.filter((id) => id !== actor.id))}
                >
                  <WorldIcon name="close" size={10} />
                </button>
              </span>
            );
          })}

          <textarea
            ref={inputRef}
            rows={1}
            tabIndex={chatActive ? 0 : -1}
            className="the-world-chat-input"
            value={draft}
            placeholder={placeholderText}
            onChange={(e) => {
              setDraft(e.target.value);
              setMentionDismissedAt(null);
              setSlashDismissedAt(null);
              historyCursorRef.current = -1;
            }}
            onKeyDown={(e) => {
              const composing = e.nativeEvent.isComposing || e.keyCode === 229;
              if (slashOpen && slashCandidates.length > 0) {
                if (!composing && e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashIndex((prev) => (prev + 1) % slashCandidates.length);
                  return;
                }
                if (!composing && e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashIndex((prev) => (prev - 1 + slashCandidates.length) % slashCandidates.length);
                  return;
                }
                if (!composing && e.key === "Tab") {
                  e.preventDefault();
                  const chosen = slashCandidates[slashIndex];
                  if (chosen) {
                    setDraft(chosen.takesArg ? `/${chosen.id} ` : `/${chosen.id}`);
                  }
                  return;
                }
                if (!composing && e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  e.stopPropagation();
                  const chosen = slashCandidates[slashIndex];
                  if (chosen) {
                    executeSlashDraft(chosen.id, "");
                  }
                  return;
                }
                if (!composing && e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setSlashDismissedAt(draft);
                  return;
                }
              }
              if (
                showMentionPopover
                && sharedGroups.length > 0
                && !composing
                && e.key === "Tab"
                && !e.altKey
                && !e.ctrlKey
                && !e.metaKey
              ) {
                e.preventDefault();
                e.stopPropagation();
                const currentIdx = MENTION_SCOPES.indexOf(effectiveMentionScope);
                const step = e.shiftKey ? -1 : 1;
                const nextScope = MENTION_SCOPES[(currentIdx + step + MENTION_SCOPES.length) % MENTION_SCOPES.length] ?? "all";
                setMentionScope(nextScope);
                if (mentionListRef.current) {
                  mentionListRef.current.scrollTop = 0;
                }
                return;
              }
              if (mentionOpen && mentionCandidates.length > 0) {
                if (!composing && e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIndex((prev) => (prev + 1) % mentionCandidates.length);
                  return;
                }
                if (!composing && e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIndex((prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length);
                  return;
                }
                if (
                  !composing
                  && ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && sharedGroups.length === 0))
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  const chosen = mentionCandidates[activeMentionIndex];
                  if (chosen) commitMentionCandidate(chosen);
                  return;
                }
                if (!composing && e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setMentionDismissedAt(draft);
                  return;
                }
              } else if (mentionOpen && trailingToken && matchesAlreadySelectedMention) {
                if (
                  !composing
                  && ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !showMentionPopover))
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  const before = draft.slice(0, trailingToken.start).replace(/[ \t]+$/, "");
                  setDraft(before ? (before.endsWith("\n") ? before : `${before} `) : "");
                  setMentionDismissedAt(null);
                  window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
                  return;
                }
                if (!composing && e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setMentionDismissedAt(draft);
                  return;
                }
              } else if (showMentionPopover && !composing && e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setMentionDismissedAt(draft);
                return;
              }
              if (!composing && e.key === "ArrowUp" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
                const history = sentHistoryRef.current;
                if (
                  history.length > 0
                  && isCaretOnFirstLine(e.currentTarget)
                  && (historyCursorRef.current >= 0 || draft.length === 0)
                ) {
                  e.preventDefault();
                  if (historyCursorRef.current === -1) {
                    historySavedDraftRef.current = draft;
                    historyCursorRef.current = 0;
                  } else {
                    historyCursorRef.current = Math.min(history.length - 1, historyCursorRef.current + 1);
                  }
                  const nextText = history[historyCursorRef.current];
                  if (nextText !== undefined) setDraft(nextText);
                  return;
                }
              }
              if (
                !composing
                && e.key === "ArrowDown"
                && !e.shiftKey
                && !e.altKey
                && !e.ctrlKey
                && !e.metaKey
                && historyCursorRef.current >= 0
                && isCaretOnLastLine(e.currentTarget)
              ) {
                e.preventDefault();
                const nextCursor = historyCursorRef.current - 1;
                historyCursorRef.current = nextCursor;
                if (nextCursor < 0) {
                  setDraft(historySavedDraftRef.current);
                } else {
                  const nextText = sentHistoryRef.current[nextCursor];
                  if (nextText !== undefined) setDraft(nextText);
                }
                return;
              }
              if (!composing && e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onEscapeFromInput();
                return;
              }
              if (!composing && e.key === "Backspace" && draft.length === 0 && mentionIds.length > 0) {
                e.preventDefault();
                setMentionIds((prev) => prev.slice(0, -1));
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !composing) {
                e.preventDefault();
                e.stopPropagation();
                if (draft.trim().length === 0 && mentionIds.length === 0) {
                  deactivateChat();
                  e.currentTarget.blur();
                  return;
                }
                void handleSend();
              }
            }}
          />
        </div>

        <button
          type="button"
          tabIndex={chatActive ? 0 : -1}
          className={`the-world-chat-send${broadcastMentionActive ? " is-broadcast" : ""}`}
          disabled={sending || draft.trim().length === 0}
          title={
            broadcastMentionActive
              ? t("theWorld.chat.sendBroadcastTitle", { count: commodoreActors.length })
              : undefined
          }
          onClick={() => void handleSend()}
        >
          {broadcastMentionActive ? t("theWorld.chat.sendBroadcastBtn") : t("theWorld.chat.sendBtn")}
        </button>
      </div>
    </div>
  );
}));

/**
 * 좌하단(사이드바 우측) MMORPG 스타일 앰비언트/확장 채팅·시스템 오버레이 + `@` 멘션 자동완성 + 「채팅 설정」 창.
 *
 * - 기본 비활성(`store.chatActive === false`): 배경·헤더·레일·입력창을 숨기고 최근 5줄의
 *   투명 플로팅 로그(`pointer-events: none`)와 작은 `Enter` 활성화 트리거만 표시한다.
 * - 활성(`Enter` / 클릭 / `@멘션` 지시): 부드러운 확장 애니메이션으로 풀 채팅창을 열고 입력창에 포커스한다.
 */
export const WorldChatLog = memo(function WorldChatLog({
  actors,
  sharedTheaters,
  feed: feedProp,
  deps,
  admiralEnabled = false,
  onOpenAdmiralCommandRoom,
  hidden = false,
  onStatusBanner,
  onFocusActor,
  onExecuteSlashCommand,
}: {
  readonly actors: readonly WorldActorSpec[];
  readonly sharedTheaters?: readonly WorldUniqueTheaterEntry[] | undefined;
  readonly feed?: readonly WorldChatFeedEntry[] | undefined;
  readonly deps: TheWorldClientDeps;
  readonly admiralEnabled?: boolean | undefined;
  readonly onOpenAdmiralCommandRoom?: (() => void) | undefined;
  readonly hidden?: boolean | undefined;
  readonly onStatusBanner: (msg: string) => void;
  readonly onFocusActor?: ((actorId: string) => void) | undefined;
  readonly onExecuteSlashCommand?: ((command: string, arg: string) => boolean) | undefined;
}) {
  const store = useWorldStore();
  const ambientCollapsed = useAmbientChatCollapsed();
  const chatActive = store.chatActive && !hidden;
  const subscribedFeed = deps.useWorldChatFeed(actors);
  const feed = feedProp ?? subscribedFeed;
  const subscribeCommodores = deps.subscribeCommodores ?? NOOP_SUBSCRIBE;
  const readCommodores = deps.readCommodores ?? readEmptyCommodoreSummaries;
  const commodoreSummaries = useSyncExternalStore(subscribeCommodores, readCommodores, readCommodores);
  const rawLocale = deps.commodore.language();
  const locale: ConsoleLocale = rawLocale === "ko" ? "ko" : "en";
  const t = getWorldT(rawLocale);

  const [prefs, setPrefs] = useState<StoredChatPrefs>(loadPrefs);
  const [channel, setChannel] = useState<WorldChatChannel>("all");
  const [settingsTab, setSettingsTab] = useState<WorldChatChannel>("all");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [channelAlerts, setChannelAlerts] = useState<{
    readonly system: "none" | "info" | "error";
    readonly action: "none" | "info" | "error";
  }>({ system: "none", action: "none" });
  const [ambientFaded, setAmbientFaded] = useState(false);
  const [ambientHovered, setAmbientHovered] = useState(false);
  const [ambientActivityNonce, setAmbientActivityNonce] = useState(0);
  const [expandedEntryIds, setExpandedEntryIds] = useState<Readonly<Record<string, boolean>>>({});
  const [optimisticEntries, setOptimisticEntries] = useState<readonly WorldChatFeedEntry[]>([]);
  const [resizeDraft, setResizeDraft] = useState<{
    readonly width: number;
    readonly height: number;
    readonly mode: ChatResizeMode;
  } | null>(null);
  const mountedAtRef = useRef(Date.now());
  const seenRailIdsRef = useRef<Set<string>>(new Set());

  const toggleEntryExpand = useCallback((entryId: string) => {
    setExpandedEntryIds((prev) => ({ ...prev, [entryId]: !prev[entryId] }));
  }, []);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const entriesRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<WorldChatComposerHandle | null>(null);
  const searchBarRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const settingsRef = useRef<HTMLElement | null>(null);
  const settingsToggleRef = useRef<HTMLButtonElement | null>(null);
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const stickToBottomRef = useRef(true);
  const scrollRafRef = useRef<number | null>(null);
  const lastSeenIdRef = useRef<string | null>(null);
  const unreadBaselineReadyRef = useRef(false);
  const actorsRef = useRef(actors);
  actorsRef.current = actors;

  useEffect(() => () => {
    if (scrollRafRef.current !== null) {
      window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
  }, []);

  // 채팅창 활성 ↔ 앰비언트 전환 시 입력 포커스·설정 팝오버·스크롤을 동기화한다.
  useEffect(() => {
    if (chatActive) {
      const rafId = window.requestAnimationFrame(() => {
        composerRef.current?.focusInput();
        const el = listRef.current;
        if (el && stickToBottomRef.current) {
          el.scrollTop = el.scrollHeight;
        }
      });
      return () => window.cancelAnimationFrame(rafId);
    } else {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      setResizeDraft(null);
      setSettingsOpen(false);
      setSearchOpen(false);
      setSearchQuery("");
      composerRef.current?.resetPopovers();
      composerRef.current?.blurInput();
      if (document.activeElement === searchInputRef.current) {
        searchInputRef.current?.blur();
      }
    }
  }, [chatActive]);

  // 활성 채팅 중 Cmd/Ctrl+F 검색 오픈 (외부 모달 열림 시 양보).
  useEffect(() => {
    if (!chatActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.code === "KeyF") {
        event.preventDefault();
        event.stopPropagation();
        setSettingsOpen(false);
        setSearchOpen(true);
        window.requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [chatActive]);

  // 플로팅 채팅창 본체를 popup-layer LIFO 스택에 등록해 다른 월드 오버레이와 동일하게 Escape 단계 닫기
  // (@멘션·슬래시 팝오버 → 채팅 패널 축소/닫기) 및 상위 중첩 모달·전술 지도 우선 양보를 보장한다.
  usePopupDismiss({
    open: chatActive,
    enabled: store.minimapMode !== "expanded",
    surfaceRef: panelRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      if (reason === "escape" && composerRef.current?.dismissActivePopover()) {
        return;
      }
      setSettingsOpen(false);
      setSearchOpen(false);
      setSearchQuery("");
      deactivateChat();
      composerRef.current?.blurInput();
    },
  });

  usePopupDismiss({
    open: chatActive && searchOpen,
    surfaceRef: searchBarRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      const ownerDoc = searchBarRef.current?.ownerDocument ?? document;
      if (reason === "escape" && ownerDoc.activeElement === searchInputRef.current && searchQuery.length > 0) {
        setSearchQuery("");
        return;
      }
      setSearchOpen(false);
      setSearchQuery("");
      if (reason === "escape") {
        window.requestAnimationFrame(() => composerRef.current?.focusInput());
      }
    },
  });

  usePopupDismiss({
    open: chatActive && settingsOpen,
    surfaceRef: settingsRef,
    anchorRefs: [settingsToggleRef],
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setSettingsOpen(false);
      if (reason === "escape") {
        window.requestAnimationFrame(() => composerRef.current?.focusInput());
      }
    },
  });

  useEffect(() => {
    try {
      getOptionalScreenStorage()?.device.set(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // 저장 공간이 막혀 있어도 세션 내 동작은 유지한다.
    }
  }, [prefs]);

  const actorsById = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of actors) map.set(actor.id, actor);
    return map;
  }, [actors]);

  // 서버 피드에 동일한 발신 메시지가 반영되거나 일정 시간이 지난 낙관적 말풍선을 자동 정리한다.
  useEffect(() => {
    if (optimisticEntries.length === 0) return;
    const now = Date.now();
    const isMatched = (opt: WorldChatFeedEntry) =>
      opt.kind === "player" && (
        now - opt.at > 45_000 ||
        feed.some(
          (entry) =>
            entry.kind === "player" &&
            entry.text.trim() === opt.text.trim() &&
            (entry.targetName ?? "") === (opt.targetName ?? "") &&
            entry.at >= opt.at - 5_000,
        )
      );
    if (optimisticEntries.some(isMatched)) {
      setOptimisticEntries((prev) => prev.filter((opt) => !isMatched(opt)));
    }
  }, [feed, optimisticEntries]);

  const mergedFeed = useMemo(() => {
    if (optimisticEntries.length === 0) return feed;
    const pending = optimisticEntries.filter(
      (opt) =>
        !feed.some(
          (entry) =>
            entry.kind === "player" &&
            entry.text.trim() === opt.text.trim() &&
            (entry.targetName ?? "") === (opt.targetName ?? "") &&
            entry.at >= opt.at - 5_000,
        ),
    );
    if (pending.length === 0) return feed;
    return [...feed, ...pending].sort((a, b) => a.at - b.at);
  }, [feed, optimisticEntries]);

  const activeFilters = prefs.filters[channel];
  const filtered = useMemo(
    () => mergedFeed.filter((entry) => {
      const key = classifyFilterKey(entry);
      if (activeFilters[key]) return true;
      // 제독 채팅 턴 오류·중지는 별도 시스템 탭으로 숨기지 않고 대화 탭(일반·대화)에서도 같은 채팅 흐름에 표시한다.
      if (entry.channel === "chat" && (entry.kind === "system-error" || entry.kind === "system-info")) {
        return activeFilters.commodoreSpeech;
      }
      return false;
    }),
    [activeFilters, mergedFeed],
  );
  const normalizedSearch = searchOpen ? searchQuery.trim().toLowerCase() : "";
  const visibleEntries = useMemo(() => {
    if (!normalizedSearch) return filtered;
    return filtered.filter((entry) => {
      if (entry.text.toLowerCase().includes(normalizedSearch)) return true;
      if (entry.actorName.toLowerCase().includes(normalizedSearch)) return true;
      if (entry.ownerCommodoreName && entry.ownerCommodoreName.toLowerCase().includes(normalizedSearch)) return true;
      if (entry.objectiveTitle && entry.objectiveTitle.toLowerCase().includes(normalizedSearch)) return true;
      if (entry.targetName && entry.targetName.toLowerCase().includes(normalizedSearch)) return true;
      if (entry.badge && entry.badge.toLowerCase().includes(normalizedSearch)) return true;
      return false;
    });
  }, [filtered, normalizedSearch]);
  const ambientEntries = useMemo(
    () => filtered.slice(ambientHovered ? -4 : -2),
    [ambientHovered, filtered],
  );
  const latestAmbientId = ambientEntries.at(-1)?.id ?? null;

  // 입력창 비활성 + 비호버 상태에서 마지막 메시지 후 10초 경과 시 프리뷰 로그를 부드럽게 페이드아웃한다.
  useEffect(() => {
    if (chatActive || hidden || ambientEntries.length === 0) {
      setAmbientFaded(false);
      return;
    }
    if (ambientHovered) {
      setAmbientFaded(false);
      return;
    }
    setAmbientFaded(false);
    const timer = window.setTimeout(() => {
      setAmbientFaded(true);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [ambientEntries.length, ambientHovered, ambientActivityNonce, chatActive, hidden, latestAmbientId]);

  // 비활성 채널(`system` · `action`)에 마운트 이후 새 이벤트가 도착하면 레일 알림 점을 표시한다.
  useEffect(() => {
    const mountAt = mountedAtRef.current;
    const seen = seenRailIdsRef.current;
    let nextSystem: "none" | "info" | "error" = "none";
    let nextAction: "none" | "info" | "error" = "none";

    for (const entry of mergedFeed) {
      if (entry.at <= mountAt || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const filterKey = classifyFilterKey(entry);
      const severity: "info" | "error" = entry.kind === "system-error" || entry.failed ? "error" : "info";
      if (channel !== "system" && prefs.filters.system[filterKey]) {
        if (severity === "error" || nextSystem === "none") nextSystem = severity;
      }
      if (channel !== "action" && prefs.filters.action[filterKey]) {
        if (severity === "error" || nextAction === "none") nextAction = severity;
      }
    }

    if (seen.size > 400) {
      const keep = mergedFeed.map((e) => e.id);
      seen.clear();
      for (const id of keep) seen.add(id);
    }

    if (nextSystem !== "none" || nextAction !== "none") {
      setChannelAlerts((prev) => {
        const mergedSystem = nextSystem === "error" || prev.system === "error"
          ? "error"
          : nextSystem === "info"
            ? "info"
            : prev.system;
        const mergedAction = nextAction === "error" || prev.action === "error"
          ? "error"
          : nextAction === "info"
            ? "info"
            : prev.action;
        if (mergedSystem === prev.system && mergedAction === prev.action) return prev;
        return { system: mergedSystem, action: mergedAction };
      });
    }
  }, [channel, mergedFeed, prefs.filters]);

  const selectChannel = useCallback((nextChannel: WorldChatChannel) => {
    setChannel(nextChannel);
    if (nextChannel === "system" || nextChannel === "action") {
      setChannelAlerts((prev) => (prev[nextChannel] === "none" ? prev : { ...prev, [nextChannel]: "none" }));
    }
  }, []);

  // 비활성(앰비언트) 상태에서 마운트 이후 새로 도착한 대화만 미확인 카운터를 올리고, 활성화되면 초기화한다.
  useEffect(() => {
    const newestEntry = filtered.at(-1) ?? null;
    const newest = newestEntry?.id ?? null;
    if (chatActive) {
      lastSeenIdRef.current = newest;
      unreadBaselineReadyRef.current = true;
      setUnreadCount(0);
      return;
    }
    if (!newest || !newestEntry) return;
    if (!unreadBaselineReadyRef.current) {
      unreadBaselineReadyRef.current = true;
      lastSeenIdRef.current = newest;
      if (newestEntry.at > mountedAtRef.current) {
        setUnreadCount((prev) => prev + 1);
      }
      return;
    }
    if (newest === lastSeenIdRef.current) return;
    lastSeenIdRef.current = newest;
    if (newestEntry.at > mountedAtRef.current) {
      setUnreadCount((prev) => prev + 1);
    }
  }, [chatActive, filtered]);

  // 바닥에 붙어 있을 때만 최신 줄로 자동 스크롤한다.
  useEffect(() => {
    if (!chatActive || !stickToBottomRef.current) return;
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setIsAtBottom(true);
  }, [chatActive, visibleEntries, prefs.expanded]);

  // 스트리밍 카드가 데이터 커밋 뒤에 그려져 높이가 커져도 최신 줄을 따라간다. 위를 읽는 중에는 그대로 둔다.
  useEffect(() => {
    const log = listRef.current;
    const entries = entriesRef.current;
    if (!chatActive || !log || !entries || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(entries);
    return () => observer.disconnect();
  }, [chatActive]);

  const nearActor = useMemo(
    () => (store.nearActorId ? actors.find((a) => a.id === store.nearActorId) ?? null : null),
    [actors, store.nearActorId],
  );

  // 사령관 요약(last/lastResponse)과 실시간 통합 채팅 피드에서 대상별 최근 대화 시각을 집계해 `@멘션` 정렬에 쓴다.
  const recentActorAtById = useMemo<ReadonlyMap<string, number>>(() => {
    const map = new Map<string, number>();
    const bump = (actorId: string, at: number) => {
      if (!Number.isFinite(at) || at <= 0) return;
      const prev = map.get(actorId) ?? 0;
      if (at > prev) map.set(actorId, at);
    };

    const commodoreActorIdByCommodoreId = new Map<string, string>();
    const actorIdByName = new Map<string, string>();
    for (const actor of actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        commodoreActorIdByCommodoreId.set(actor.commodoreId, actor.id);
      }
      if (!actorIdByName.has(actor.name) || actor.role === "commodore") {
        actorIdByName.set(actor.name, actor.id);
      }
    }

    for (const summary of commodoreSummaries) {
      const actorId = commodoreActorIdByCommodoreId.get(summary.commodoreId);
      if (!actorId) continue;
      const latestAt = Math.max(summary.last?.at ?? 0, summary.lastResponse?.at ?? 0);
      if (latestAt > 0) bump(actorId, latestAt);
    }

    for (const entry of mergedFeed) {
      if (entry.at <= 0) continue;
      if (entry.kind === "player" && entry.targetName) {
        const targetId = actorIdByName.get(entry.targetName);
        if (targetId) bump(targetId, entry.at);
        continue;
      }
      if (
        (entry.kind === "speech" || entry.kind === "peer" || entry.kind === "ask")
        && actorsById.has(entry.actorId)
      ) {
        bump(entry.actorId, entry.at);
      }
    }

    return map;
  }, [actors, actorsById, commodoreSummaries, mergedFeed]);

  const handleFocusActor = useCallback((actorId: string) => {
    if (!actorsRef.current.some((a) => a.id === actorId)) return;
    if (onFocusActor) {
      onFocusActor(actorId);
      return;
    }
    requestApproachActor(actorId);
    openActorDialogue(actorId);
  }, [onFocusActor]);

  const handleQuickReply = useCallback((actorId: string) => {
    composerRef.current?.addReplyMention(actorId);
  }, []);

  const handleLogScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = listRef.current;
      if (!el) return;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
      stickToBottomRef.current = atBottom;
      setIsAtBottom((prev) => (prev === atBottom ? prev : atBottom));
    });
  }, []);

  const scrollToLatest = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    if (scrollRafRef.current !== null) {
      window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    stickToBottomRef.current = true;
    setIsAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  const handleAddOptimistic = useCallback((entries: readonly WorldChatFeedEntry[]) => {
    stickToBottomRef.current = true;
    setIsAtBottom(true);
    setOptimisticEntries((prev) => [...prev, ...entries]);
    setAmbientActivityNonce((n) => n + 1);
  }, []);

  const handleRemoveOptimistic = useCallback((failedIds: ReadonlySet<string>) => {
    setOptimisticEntries((prev) => prev.filter((e) => !failedIds.has(e.id)));
  }, []);

  const handleEscapeFromInput = useCallback(() => {
    if (settingsOpenRef.current) {
      setSettingsOpen(false);
    } else if (searchOpenRef.current) {
      setSearchOpen(false);
      setSearchQuery("");
    } else {
      deactivateChat();
      composerRef.current?.blurInput();
    }
  }, []);

  const toggleFilter = (tab: WorldChatChannel, key: ChatFilterKey) => {
    setPrefs((prev) => ({
      ...prev,
      filters: {
        ...prev.filters,
        [tab]: {
          ...prev.filters[tab],
          [key]: !prev.filters[tab][key],
        },
      },
    }));
  };

  const toggleGroupFilters = (tab: WorldChatChannel, keys: readonly ChatFilterKey[]) => {
    setPrefs((prev) => {
      const currentTab = prev.filters[tab];
      const allChecked = keys.every((k) => currentTab[k]);
      const nextTab = { ...currentTab };
      for (const k of keys) nextTab[k] = !allChecked;
      return {
        ...prev,
        filters: {
          ...prev.filters,
          [tab]: nextTab,
        },
      };
    });
  };

  const resetTabFilters = (tab: WorldChatChannel) => {
    const defaults = createDefaultFilters();
    setPrefs((prev) => ({
      ...prev,
      filters: {
        ...prev.filters,
        [tab]: defaults[tab],
      },
    }));
  };

  const resetChatSize = useCallback(() => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
    setResizeDraft(null);
    setPrefs((prev) => (
      prev.customWidth === null && prev.customHeight === null && !prev.expanded
        ? prev
        : { ...prev, customWidth: null, customHeight: null, expanded: false }
    ));
  }, []);

  const startChatResize = useCallback((mode: ChatResizeMode, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    resizeCleanupRef.current?.();

    const target = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // 합성 이벤트나 미지원 환경에서는 window 리스너 폴백으로 처리한다.
    }

    const panelRect = panelRef.current?.getBoundingClientRect();
    const shellRect = shellRef.current?.getBoundingClientRect();
    const fallbackHeight = prefs.customHeight ?? (prefs.expanded ? CHAT_EXPANDED_HEIGHT : CHAT_DEFAULT_HEIGHT);
    const fallbackWidth = prefs.customWidth ?? CHAT_DEFAULT_WIDTH;
    const startWidth = Math.round((panelRect?.width || shellRect?.width || fallbackWidth));
    const startHeight = Math.round((panelRect?.height || fallbackHeight));
    const startX = event.clientX;
    const startY = event.clientY;
    const resizeWidth = mode === "right" || mode === "top-right";
    const resizeHeight = mode === "top" || mode === "top-right";

    let latestWidth = startWidth;
    let latestHeight = startHeight;
    let moved = false;
    setResizeDraft({ width: startWidth, height: startHeight, mode });

    const onPointerMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      moved = true;
      const stage = getStageSize(shellRef.current);
      // 좌하단 고정(좌측 가장자리 불변)이므로 우측 경계 드래그는 포인터 이동량 1배로 폭을 바꾼다.
      latestWidth = resizeWidth ? clampChatWidth(startWidth + dx, stage.width, stage.sidebarInset) : startWidth;
      latestHeight = resizeHeight ? clampChatHeight(startHeight - dy, stage.height) : startHeight;
      setResizeDraft({ width: latestWidth, height: latestHeight, mode });
    };

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      resizeCleanupRef.current = null;
      try {
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      } catch {
        // noop
      }
      setResizeDraft(null);
      if (commit && moved) {
        setPrefs((prev) => ({
          ...prev,
          customWidth: resizeWidth ? latestWidth : prev.customWidth,
          customHeight: resizeHeight ? latestHeight : prev.customHeight,
          expanded: resizeHeight ? latestHeight >= 440 : prev.expanded,
        }));
      }
    };

    const onPointerUp = () => finish(true);
    const onPointerCancel = () => finish(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    resizeCleanupRef.current = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [prefs.customHeight, prefs.customWidth, prefs.expanded]);

  const handleChatResizeKeyDown = useCallback((mode: ChatResizeMode, event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      event.stopPropagation();
      resetChatSize();
      return;
    }
    const step = event.shiftKey ? 64 : 28;
    const handlesWidth = mode === "right" || mode === "top-right";
    const handlesHeight = mode === "top" || mode === "top-right";
    let dw = 0;
    let dh = 0;
    if (handlesWidth && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      dw = event.key === "ArrowRight" ? step : -step;
    } else if (handlesHeight && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      dh = event.key === "ArrowUp" ? step : -step;
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const stage = getStageSize(shellRef.current);
    setPrefs((prev) => {
      const currentW = prev.customWidth ?? Math.round(panelRef.current?.getBoundingClientRect().width || CHAT_DEFAULT_WIDTH);
      const currentH = prev.customHeight ?? (prev.expanded ? CHAT_EXPANDED_HEIGHT : CHAT_DEFAULT_HEIGHT);
      const nextWidth = dw !== 0 ? clampChatWidth(currentW + dw, stage.width, stage.sidebarInset) : prev.customWidth;
      const nextHeight = dh !== 0 ? clampChatHeight(currentH + dh, stage.height) : prev.customHeight;
      return {
        ...prev,
        customWidth: nextWidth,
        customHeight: nextHeight,
        expanded: nextHeight !== null ? nextHeight >= 440 : prev.expanded,
      };
    });
  }, [resetChatSize]);

  const handleLogClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action="copy-code"]');
    const code = button?.closest("pre")?.getAttribute("data-code");
    if (!button || !code) return;
    event.stopPropagation();
    void navigator.clipboard?.writeText(code).then(() => {
      const original = button.textContent;
      button.textContent = t("theWorld.chat.codeCopied");
      window.setTimeout(() => {
        if (button.isConnected) button.textContent = original;
      }, 1200);
    }, () => undefined);
  }, [t]);

  const activeChannelMeta = CHANNELS.find((c) => c.id === channel) ?? CHANNELS[0]!;
  const editingFilters = prefs.filters[settingsTab];
  const effectiveWidth = resizeDraft?.width ?? prefs.customWidth;
  const effectiveHeight = resizeDraft?.height ?? prefs.customHeight;
  const hasCustomWidth = effectiveWidth !== null;
  const hasCustomHeight = effectiveHeight !== null;
  const hasCustomSize = prefs.customWidth !== null || prefs.customHeight !== null;
  const shellStyle = useMemo<CSSProperties | undefined>(() => (
    effectiveWidth !== null
      ? ({ "--world-chat-width": `${effectiveWidth}px` } as CSSProperties)
      : undefined
  ), [effectiveWidth]);
  const panelStyle = useMemo<CSSProperties | undefined>(() => (
    effectiveHeight !== null
      ? ({ "--world-chat-height": `${effectiveHeight}px` } as CSSProperties)
      : undefined
  ), [effectiveHeight]);
  const resizeHandleTitle = t("theWorld.chat.resizeHandleTitle");

  return (
    <div
      ref={shellRef}
      style={shellStyle}
      className={`the-world-chat-shell${chatActive ? " is-active" : " is-ambient"}${hidden ? " is-hidden" : ""}${hasCustomWidth ? " has-custom-width" : ""}${resizeDraft ? " is-resizing" : ""}`}
      onPointerDown={chatActive ? (e) => e.stopPropagation() : undefined}
      onWheel={chatActive ? (e) => e.stopPropagation() : undefined}
    >
      {/* 기본 비활성(앰비언트) 상태: 게임 화면 위 투명 플로팅 최근 5줄(2줄 클램프·클릭 펼침 · 접기/펼치기 지원) + Enter 트리거 */}
      <div
        className={`the-world-chat-ambient${ambientFaded ? " is-faded" : ""}${ambientCollapsed ? " is-collapsed" : ""}`}
        aria-hidden={chatActive || hidden}
        onMouseEnter={() => setAmbientHovered(true)}
        onMouseLeave={() => setAmbientHovered(false)}
      >
        {!ambientCollapsed && ambientEntries.length > 0 ? (
          <div
            className={`the-world-chat-ambient-lines${ambientFaded ? " is-faded" : ""}`}
            onClick={handleLogClick}
          >
            {ambientEntries.map((entry, idx) => (
              <ChatLogLine
                key={entry.id}
                entry={entry}
                actor={actorsById.get(entry.actorId)}
                admiralStyle={store.admiralStyle}
                weatherMode={store.weatherMode}
                showTime={false}
                locale={locale}
                t={t}
                renderChatMarkdown={deps.renderChatMarkdown}
                onFocusActor={handleFocusActor}
                grouped={isGroupedWithPrev(entry, ambientEntries[idx - 1])}
                ambient
                clampLines
                expanded={Boolean(expandedEntryIds[entry.id])}
                onToggleExpand={toggleEntryExpand}
              />
            ))}
          </div>
        ) : null}
        {(() => {
          const ambientHidden = ambientCollapsed || (ambientFaded && ambientEntries.length > 0);
          const showCollapseCount = ambientHidden && ambientEntries.length > 0;
          const toggleLabel = ambientHidden
            ? t("theWorld.chat.ambientShow")
            : t("theWorld.chat.ambientHide");
          const toggleTitle = ambientHidden
            ? t("theWorld.chat.ambientShowTitle")
            : t("theWorld.chat.ambientHideTitle");
          return (
            <div className="the-world-chat-ambient-bar">
              <button
                type="button"
                className="the-world-chat-ambient-trigger"
                tabIndex={chatActive || hidden ? -1 : 0}
                aria-label={t("theWorld.chat.activateAria")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => activateChat()}
              >
                <WorldIcon name="chat" size={13} tone="amber" />
                <span className="the-world-keycap">Enter</span>
                <span>{t("theWorld.chat.enterHint")}</span>
                {!showCollapseCount && unreadCount > 0 ? (
                  <span className="the-world-chat-unread">{unreadCount}</span>
                ) : null}
              </button>
              <button
                type="button"
                className={`the-world-chat-collapse-btn${ambientHidden ? " is-collapsed" : ""}`}
                tabIndex={chatActive || hidden ? -1 : 0}
                aria-label={t("theWorld.chat.toggleAria")}
                aria-pressed={ambientHidden}
                title={toggleTitle}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  if (ambientHidden) {
                    setAmbientChatCollapsed(false);
                    setAmbientFaded(false);
                    setAmbientActivityNonce((n) => n + 1);
                  } else {
                    setAmbientChatCollapsed(true);
                  }
                }}
              >
                <span aria-hidden="true">{ambientHidden ? "▴" : "▾"}</span>
                <span>{toggleLabel}</span>
                {showCollapseCount ? (
                  <span className="the-world-chat-collapse-count">{ambientEntries.length}</span>
                ) : null}
              </button>
            </div>
          );
        })()}
      </div>

      {/* 활성 상태: 부드러운 확장 애니메이션으로 펼쳐지는 풀 MMORPG 채팅창 */}
      <div className="the-world-chat-panel-wrap" aria-hidden={!chatActive}>
        <div className="the-world-chat-panel-inner">
          <aside
            ref={panelRef}
            style={panelStyle}
            className={`the-world-chat is-backdrop-${prefs.backdrop}${prefs.expanded ? " is-expanded" : ""}${hasCustomHeight ? " has-custom-height" : ""}${resizeDraft ? " is-resizing" : ""}`}
            aria-label={t("theWorld.chat.aria")}
          >
            {/* 상단·좌·우·모서리 드래그 리사이즈 핸들 (더블클릭으로 기본 크기 복원) */}
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label={t("theWorld.chat.resizeHeightAria")}
              aria-valuemin={CHAT_MIN_HEIGHT}
              aria-valuemax={CHAT_MAX_HEIGHT}
              aria-valuenow={effectiveHeight ?? (prefs.expanded ? CHAT_EXPANDED_HEIGHT : CHAT_DEFAULT_HEIGHT)}
              title={resizeHandleTitle}
              tabIndex={chatActive ? 0 : -1}
              className={`the-world-chat-resize-edge is-top${resizeDraft?.mode === "top" ? " is-active" : ""}`}
              onPointerDown={(e) => startChatResize("top", e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                resetChatSize();
              }}
              onKeyDown={(e) => handleChatResizeKeyDown("top", e)}
            />
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t("theWorld.chat.resizeWidthAria")}
              aria-valuemin={CHAT_MIN_WIDTH}
              aria-valuemax={CHAT_MAX_WIDTH}
              aria-valuenow={effectiveWidth ?? CHAT_DEFAULT_WIDTH}
              title={resizeHandleTitle}
              tabIndex={chatActive ? 0 : -1}
              className={`the-world-chat-resize-edge is-right${resizeDraft?.mode === "right" ? " is-active" : ""}`}
              onPointerDown={(e) => startChatResize("right", e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                resetChatSize();
              }}
              onKeyDown={(e) => handleChatResizeKeyDown("right", e)}
            />
            <div
              role="separator"
              aria-label={t("theWorld.chat.resizeCornerAria")}
              title={resizeHandleTitle}
              tabIndex={chatActive ? 0 : -1}
              className={`the-world-chat-resize-corner is-top-right${resizeDraft?.mode === "top-right" ? " is-active" : ""}`}
              onPointerDown={(e) => startChatResize("top-right", e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                resetChatSize();
              }}
              onKeyDown={(e) => handleChatResizeKeyDown("top-right", e)}
            />
            {resizeDraft ? (
              <div className="the-world-chat-resize-readout" aria-hidden="true">
                {resizeDraft.width} × {resizeDraft.height}
              </div>
            ) : null}
            {/* 좌측 세로 채널 아이콘 레일 */}
            <nav className="the-world-chat-rail" role="tablist" aria-label={t("theWorld.chat.tabsAria")}>
              {CHANNELS.map((ch) => {
                const active = channel === ch.id;
                const chLabel = t(ch.labelKey);
                const alertState = ch.id === "system"
                  ? channelAlerts.system
                  : ch.id === "action"
                    ? channelAlerts.action
                    : "none";
                const ariaLabel = alertState !== "none"
                  ? t("theWorld.chat.channelUnreadAria", { label: chLabel })
                  : chLabel;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    role="tab"
                    tabIndex={chatActive ? 0 : -1}
                    aria-selected={active}
                    aria-label={ariaLabel}
                    title={ariaLabel}
                    className={`the-world-chat-rail-btn${active ? " is-active" : ""}`}
                    onClick={() => {
                      selectChannel(ch.id);
                      if (settingsOpen) setSettingsTab(ch.id);
                    }}
                  >
                    <WorldIcon name={ch.icon} size={15} tone={active ? "amber" : "inherit"} />
                    {alertState !== "none" ? (
                      <span
                        className={`the-world-chat-rail-dot${alertState === "error" ? " is-error" : ""}`}
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                );
              })}
            </nav>

            {/* 우측 보더리스 반투명 채팅 본문 */}
            <div className="the-world-chat-main">
              <header className="the-world-chat-head">
                <span className="the-world-chat-title">{t(activeChannelMeta.labelKey)}</span>
                <div className="the-world-chat-tools">
                  <button
                    type="button"
                    tabIndex={chatActive ? 0 : -1}
                    className={`the-world-chat-icon-btn${searchOpen ? " is-active" : ""}`}
                    aria-label={t("theWorld.chat.searchAria")}
                    aria-pressed={searchOpen}
                    title={t("theWorld.chat.searchAria")}
                    onClick={() => {
                      setSearchOpen((prev) => {
                        const next = !prev;
                        if (next) {
                          window.requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
                        } else {
                          setSearchQuery("");
                          window.requestAnimationFrame(() => composerRef.current?.focusInput());
                        }
                        return next;
                      });
                    }}
                  >
                    <WorldIcon name="inspect" size={14} />
                  </button>
                  <button
                    type="button"
                    tabIndex={chatActive ? 0 : -1}
                    className={`the-world-chat-icon-btn${prefs.expanded ? " is-active" : ""}`}
                    aria-label={prefs.expanded ? t("theWorld.chat.compactHeightAria") : t("theWorld.chat.expandHeightAria")}
                    aria-pressed={prefs.expanded}
                    title={prefs.expanded ? t("theWorld.chat.compactHeightAria") : t("theWorld.chat.expandHeightAria")}
                    onClick={() => setPrefs((prev) => ({ ...prev, expanded: !prev.expanded, customHeight: null }))}
                  >
                    <WorldIcon name={prefs.expanded ? "collapse" : "expand"} size={14} />
                  </button>
                  <button
                    ref={settingsToggleRef}
                    type="button"
                    tabIndex={chatActive ? 0 : -1}
                    className={`the-world-chat-icon-btn${settingsOpen ? " is-active" : ""}`}
                    aria-label={t("theWorld.chat.settingsAria")}
                    aria-expanded={settingsOpen}
                    title={t("theWorld.chat.settingsAria")}
                    onClick={() => {
                      setSettingsTab(channel);
                      setSettingsOpen((prev) => !prev);
                    }}
                  >
                    <WorldIcon name="settings" size={15} />
                  </button>
                  <button
                    type="button"
                    tabIndex={chatActive ? 0 : -1}
                    className="the-world-chat-icon-btn"
                    aria-label={t("theWorld.chat.collapseAria")}
                    title={t("theWorld.chat.collapseAria")}
                    onClick={() => {
                      setSettingsOpen(false);
                      setSearchOpen(false);
                      setSearchQuery("");
                      deactivateChat();
                    }}
                  >
                    <WorldIcon name="close" size={15} />
                  </button>
                </div>
              </header>

              {chatActive && searchOpen ? (
                <div ref={searchBarRef} className="the-world-chat-search-bar">
                  <WorldIcon name="inspect" size={12} tone="cerulean" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    className="the-world-chat-search-input"
                    value={searchQuery}
                    placeholder={t("theWorld.chat.searchPlaceholder")}
                    aria-label={t("theWorld.chat.searchAria")}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      const composing = e.nativeEvent.isComposing || e.keyCode === 229;
                      if (e.key === "Escape" && !composing) {
                        e.preventDefault();
                        if (searchQuery.length > 0) {
                          setSearchQuery("");
                        } else {
                          setSearchOpen(false);
                          window.requestAnimationFrame(() => composerRef.current?.focusInput());
                        }
                      }
                    }}
                  />
                  {normalizedSearch ? (
                    <span className="the-world-chat-search-count">
                      {t("theWorld.chat.searchCount", { count: visibleEntries.length })}
                    </span>
                  ) : null}
                  {searchQuery.length > 0 ? (
                    <button
                      type="button"
                      className="the-world-chat-search-clear"
                      aria-label={t("theWorld.chat.searchClearAria")}
                      onClick={() => {
                        setSearchQuery("");
                        searchInputRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      <WorldIcon name="close" size={11} />
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div className="the-world-chat-log-wrap">
                <div
                  ref={listRef}
                  className="the-world-chat-log"
                  onScroll={handleLogScroll}
                  onClick={handleLogClick}
                >
                  <div className="the-world-chat-entries" ref={entriesRef}>
                    {visibleEntries.length === 0 ? (
                      <div className="the-world-chat-empty">
                        {normalizedSearch
                          ? t("theWorld.chat.searchEmpty", { query: searchQuery.trim() })
                          : t("theWorld.chat.emptyLog")}
                      </div>
                    ) : (
                      visibleEntries.map((entry, idx) => (
                        <ChatLogLine
                          key={entry.id}
                          entry={entry}
                          actor={actorsById.get(entry.actorId)}
                          admiralStyle={store.admiralStyle}
                          weatherMode={store.weatherMode}
                          showTime={prefs.showTime}
                          locale={locale}
                          t={t}
                          renderChatMarkdown={deps.renderChatMarkdown}
                          onFocusActor={handleFocusActor}
                          onReplyActor={handleQuickReply}
                          grouped={isGroupedWithPrev(entry, visibleEntries[idx - 1])}
                        />
                      ))
                    )}
                  </div>
                </div>

                {chatActive && !isAtBottom && visibleEntries.length > 0 ? (
                  <button
                    type="button"
                    className="the-world-chat-jump-latest"
                    aria-label={t("theWorld.chat.jumpLatestAria")}
                    onClick={scrollToLatest}
                  >
                    <span>{t("theWorld.chat.jumpLatestBtn")}</span>
                    <span aria-hidden="true">▾</span>
                  </button>
                ) : null}
              </div>

              <WorldChatComposer
                ref={composerRef}
                actors={actors}
                sharedTheaters={sharedTheaters}
                recentActorAtById={recentActorAtById}
                nearActor={nearActor}
                chatActive={chatActive}
                pendingChatMention={store.pendingChatMention}
                admiralEnabled={admiralEnabled}
                onOpenAdmiralCommandRoom={onOpenAdmiralCommandRoom}
                deps={deps}
                t={t}
                onStatusBanner={onStatusBanner}
                onExecuteSlashCommand={onExecuteSlashCommand}
                onAddOptimistic={handleAddOptimistic}
                onRemoveOptimistic={handleRemoveOptimistic}
                onEscapeFromInput={handleEscapeFromInput}
              />
            </div>

            {/* 채팅창 상단에 정확히 도킹되는 AAA MMORPG 스타일 「채팅 설정」 팝오버 (활성 패널 위, 미니맵 비충돌) */}
            {chatActive && settingsOpen ? (
              <section
                ref={settingsRef}
                className="the-world-chat-settings"
                role="dialog"
                aria-label={t("theWorld.chat.settingsAria")}
                onPointerDown={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
              >
                <div className="the-world-chat-settings-crest" aria-hidden="true" />
                <header className="the-world-chat-settings-head">
                  <h3 className="the-world-chat-settings-title">{t("theWorld.chat.settingsTitle")}</h3>
                  <button
                    type="button"
                    className="the-world-chat-icon-btn"
                    aria-label={t("theWorld.panel.closeAria")}
                    onClick={() => setSettingsOpen(false)}
                  >
                    <WorldIcon name="close" size={15} />
                  </button>
                </header>

                <div className="the-world-chat-settings-subhead">
                  <span className="the-world-chat-settings-kicker">
                    <WorldIcon name="systemInfo" size={12} tone="cerulean" />
                    <span>{t("theWorld.chat.tabSettings")}</span>
                  </span>
                  <button
                    type="button"
                    className="the-world-chat-reset-btn"
                    aria-label={t("theWorld.chat.resetFiltersAria")}
                    title={t("theWorld.chat.resetFiltersAria")}
                    onClick={() => resetTabFilters(settingsTab)}
                  >
                    <WorldIcon name="retry" size={13} />
                  </button>
                </div>

                <div className="the-world-chat-settings-tabrow">
                  <span className="the-world-chat-settings-label">{t("theWorld.chat.selectTab")}</span>
                  <div className="the-world-chat-settings-tabpills">
                    {CHANNELS.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        className={`the-world-chat-settings-pill${settingsTab === ch.id ? " is-active" : ""}`}
                        aria-pressed={settingsTab === ch.id}
                        onClick={() => {
                          setSettingsTab(ch.id);
                          selectChannel(ch.id);
                        }}
                      >
                        {t(ch.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="the-world-chat-settings-body">
                  {FILTER_GROUPS.map((group) => {
                    const keys = group.items.map((item) => item.key);
                    const allOn = keys.every((k) => editingFilters[k]);
                    return (
                      <div key={group.id} className="the-world-chat-filter-group">
                        <label className="the-world-chat-check is-group">
                          <input
                            type="checkbox"
                            checked={allOn}
                            onChange={() => toggleGroupFilters(settingsTab, keys)}
                          />
                          <span className="the-world-chat-check-box" aria-hidden="true" />
                          <span className="the-world-chat-check-label">{t(group.titleKey)}</span>
                        </label>
                        <div className="the-world-chat-filter-grid">
                          {group.items.map((item) => (
                            <label key={item.key} className={`the-world-chat-check is-tone-${item.tone}`}>
                              <input
                                type="checkbox"
                                checked={editingFilters[item.key]}
                                onChange={() => toggleFilter(settingsTab, item.key)}
                              />
                              <span className="the-world-chat-check-box" aria-hidden="true" />
                              <span className="the-world-chat-check-label">{t(item.labelKey)}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}

                  <div className="the-world-chat-settings-divider" />

                  <div className="the-world-chat-display-row">
                    <label className="the-world-chat-check">
                      <input
                        type="checkbox"
                        checked={prefs.showTime}
                        onChange={() => setPrefs((prev) => ({ ...prev, showTime: !prev.showTime }))}
                      />
                      <span className="the-world-chat-check-box" aria-hidden="true" />
                      <span className="the-world-chat-check-label">{t("theWorld.chat.showTime")}</span>
                    </label>

                    <div className="the-world-chat-settings-tabpills">
                      {([
                        { id: "ghost", labelKey: "theWorld.chat.backdropGhost" as TheWorldMessageKey },
                        { id: "soft", labelKey: "theWorld.chat.backdropSoft" as TheWorldMessageKey },
                        { id: "solid", labelKey: "theWorld.chat.backdropSolid" as TheWorldMessageKey },
                      ] as const).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          className={`the-world-chat-settings-pill${prefs.backdrop === mode.id ? " is-active" : ""}`}
                          aria-pressed={prefs.backdrop === mode.id}
                          onClick={() => setPrefs((prev) => ({ ...prev, backdrop: mode.id }))}
                        >
                          {t(mode.labelKey)}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={`the-world-chat-settings-pill${prefs.expanded ? " is-active" : ""}`}
                        aria-label={t("theWorld.chat.sizeAria")}
                        aria-pressed={prefs.expanded}
                        onClick={() => setPrefs((prev) => ({ ...prev, expanded: !prev.expanded, customHeight: null }))}
                      >
                        {prefs.expanded ? t("theWorld.chat.sizeCompact") : t("theWorld.chat.sizeExpanded")}
                      </button>
                      {hasCustomSize ? (
                        <button
                          type="button"
                          className="the-world-chat-settings-pill"
                          aria-label={t("theWorld.chat.resetSizeAria")}
                          onClick={resetChatSize}
                        >
                          {t("theWorld.chat.resetSize")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </section>
            ) : null}
          </aside>
        </div>
      </div>
    </div>
  );
});
