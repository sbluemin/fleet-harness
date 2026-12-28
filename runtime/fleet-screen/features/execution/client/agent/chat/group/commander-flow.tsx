import type { ConsoleLocale } from "@fleet-console/i18n";
import * as React from "react";
import { LiveSweep } from "@fleet-console/ui/live-sweep";
import { ChevronGlyph, useChromeHeightProperty } from "@fleet-console/ui/react";

import { getT as getCoreT } from "../../../../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../../../core/client/src/runtime/screen-context.js";
import { SentBubbleContext, useSentBubble } from "../../../composer-primitives/sent-bubble.js";
import { useAvatarAccent } from "../../../../../workspace/client/avatar-accent.js";
import { useConversationDockHeight } from "../../../../../workspace/client/conversation/conversation-dock-height.js";
import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { conversationActivityPhrase, useObjectiveMongleActivities } from "../../../avatar-activity.js";
import { getT } from "../../i18n/index.js";
import { useMobileSurface } from "../../mobile-surface.js";
import { StreamedMarkdown } from "../../streamed-markdown.js";
import { ChatDispatchAttachments, ReadMedia } from "../chat-dispatch-attachments.js";
import { useCodeBlockCopy } from "../code-block-copy.js";
import type { ConversationParticipant, ConversationSpeaker, GroupTimelineSnapshot } from "../../../../shared/conversation/types.js";
import {
  buildCommanderFlow,
  type FlowBranchReport,
  type FlowEdge,
  type FlowErrorItem,
  type FlowLoop,
  type FlowMessageEntry,
  type FlowNode,
  type FlowPostStageItem,
  type FlowRecoveredIncident,
} from "./commander-flow-model.js";
import { FlowPacket } from "./commander-flow-packet.js";
import { FlowWireDashes } from "./commander-flow-wire.js";
import {
  buildRibbonAccessibleName,
  buildRibbonPlateText,
  computeAnchorScrollAdjustment,
  computeSelectionLoopRange,
  estimateLoopHeight,
  isLongFlowRecord,
  resolveCollapsedLoopMessage,
  resolveLoopModes,
  stripMarkdownToPlainText,
} from "./commander-flow-virtual.js";
import { getGroupT } from "./group-chat-i18n.js";
import { SpeakerMark, SpeakerName, speakerKey, speakerNameStyle, speakerTone } from "./speaker-mark.js";
import { CHROME_DISCONNECTED_CODE } from "../../../../../browser/client/fleet-chrome-recovery.js";
import { FleetChromeRecoveryAction } from "../../../../../browser/client/fleet-chrome-recovery-note.js";
import { reuseRows } from "../../../../../../core/client/src/runtime/reuse-equal.js";
import "@fleet-console/markdown/styles.css";
import "../chat.css";
import "./group-chat.css";
import "./commander-flow.css";

/**
 * 지휘관 Inner Loop Flow 표면 — 캔버스(시안 D)와 컴팩트 표면용 수직 Quiet Thread(시안 A)를 지원한다.
 *
 * - 1:1 사령관 대화(`AgentConversation`)는 기존 `GroupConversation` 을 그대로 쓰고, 목표의 지휘관·구성원 Inner Loop 만
 *   이 플로우 표면으로 보여준다.
 * - 모든 오류(`session-error`·전달 실패·실패 `plugin-notice`·CLI 차단)는 절대 접지 않고 즉시 드러낸다.
 */
export interface CommanderFlowConversationProps {
  readonly snapshot: GroupTimelineSnapshot;
  readonly language: ConsoleLocale | undefined;
  readonly variant: "canvas" | "thread";
  readonly awaitingCheckpoint?: boolean;
  readonly cards?: React.ReactNode;
  readonly composer?: React.ReactNode;
  /** 플릿 브라우저 안내 줄·핸드오프 카드. 대화 로그 아래, 컴포저 위에 선다. */
  readonly browserNotice?: React.ReactNode;
  readonly onOpenUISend?: (reply: string, speaker: ConversationSpeaker) => void;
  readonly onOpenUIDraft?: (draft: string, speaker: ConversationSpeaker) => void;
}

interface InspectedItem {
  readonly loopId: string;
  readonly title: string;
  readonly body: string;
}

const USER_SCROLL_MS = 250;
const PLATE_ROOT_MARGIN = "480px 0px";
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const THREAD_TIME_BREAK_GAP_MS = 5 * 60_000;
const THREAD_TIME_FORMATS = {
  en: new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "2-digit", minute: "2-digit" }),
};
const THREAD_DATE_FORMATS = {
  en: new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }),
  ko: new Intl.DateTimeFormat("ko", { month: "long", day: "numeric" }),
};

function formatThreadBreakLabel(at: number, now: number, language: ConsoleLocale | undefined): string {
  const locale = language ?? "en";
  const time = THREAD_TIME_FORMATS[locale].format(new Date(at));
  const atDay = new Date(at).toDateString();
  if (atDay === new Date(now).toDateString()) return time;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const t = getGroupT(locale);
  if (atDay === yesterday.toDateString()) return t("group.time.yesterday", { time });
  return t("group.time.dated", { date: THREAD_DATE_FORMATS[locale].format(new Date(at)), time });
}
function loopIdOfDomNode(log: HTMLElement, node: Node | null): string | null {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  if (!el || !log.contains(el)) return null;
  return el.closest("[data-flow-loop]")?.getAttribute("data-flow-loop") ?? null;
}

function readSelectionLoopIds(log: HTMLElement | null, loops: readonly FlowLoop[]): ReadonlySet<string> {
  if (!log || loops.length === 0 || typeof window === "undefined" || typeof window.getSelection !== "function") {
    return EMPTY_STRING_SET;
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return EMPTY_STRING_SET;
  const range = sel.getRangeAt(0);
  const startId = loopIdOfDomNode(log, range.startContainer);
  const endId = loopIdOfDomNode(log, range.endContainer);
  if (startId && endId) return computeSelectionLoopRange(loops, startId, endId);
  if (startId) return computeSelectionLoopRange(loops, startId, loops[loops.length - 1]!.id);
  if (endId) return computeSelectionLoopRange(loops, loops[0]!.id, endId);
  return EMPTY_STRING_SET;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

function modesEqual(a: ReadonlyMap<string, boolean>, b: ReadonlyMap<string, boolean>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

export function CommanderFlowConversation({
  snapshot,
  language,
  variant,
  awaitingCheckpoint = false,
  cards,
  composer,
  browserNotice,
  onOpenUISend,
  onOpenUIDraft,
}: CommanderFlowConversationProps) {
  const t = getGroupT(language);
  const coreT = getCoreT(language ?? "en");
  const mobileThread = useMobileSurface() && variant === "thread";
  const { onClick: onCodeCopyClick, announcement: codeCopyAnnouncement } = useCodeBlockCopy(getT(language));
  const commanderId = snapshot.rootObjectiveId
    ?? snapshot.participants.find(({ speaker }) => speaker.kind === "commander" || speaker.kind === "objectiveRecord")?.speaker.objectiveId
    ?? null;
  const accent = useAvatarAccent(commanderId ? objectiveRecordAvatarKey(commanderId) : null);

  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const logRef = React.useRef<HTMLDivElement | null>(null);
  const dockRef = React.useRef<HTMLDivElement | null>(null);
  useChromeHeightProperty(dockRef, rootRef, "--group-chat-dock-h");
  useChromeHeightProperty(dockRef, rootRef, "--m-dock-h");
  useConversationDockHeight(dockRef);

  // 바닥 자동 따라가기 — 사용자가 위로 스크롤하면 따라가기를 풀고 바닥 60px 안으로 돌아오면 다시 켠다.
  const nearBottomRef = React.useRef(true);
  const lastScrollTopRef = React.useRef(0);
  const userScrollAt = React.useRef(-Infinity);
  const markUserScroll = React.useCallback(() => { userScrollAt.current = performance.now(); }, []);

  // 화면 밖 접힌 리본 글자판 가상화 상태: 스크롤러별 교차 관찰자 + 요소 ResizeObserver(결정 dfd43182) + 실측 높이 캐시 + 선택 대칭 동결.
  const [containerWidth, setContainerWidth] = React.useState(860);
  const containerWidthRef = React.useRef(860);
  const [focusedLoopId, setFocusedLoopId] = React.useState<string | null>(null);
  const [, setVirtualTick] = React.useState(0);
  const ioVisibleRef = React.useRef<Set<string>>(new Set());
  const ioReadyRef = React.useRef(false);
  const observerRef = React.useRef<IntersectionObserver | null>(null);
  const pendingSpines = React.useRef<SpineMeasurement[]>([]);
  const queueSpine = React.useCallback((measure: SpineMeasurement) => {
    pendingSpines.current.push(measure);
  }, []);
  const loopElementsRef = React.useRef<Map<string, HTMLElement>>(new Map());
  const elementLoopIdRef = React.useRef<WeakMap<Element, string>>(new WeakMap());
  const measuredHeightsRef = React.useRef<Map<string, number>>(new Map());
  const estimatedHeightsRef = React.useRef<Map<string, {
    readonly outcomeText: string | null;
    readonly variant: "canvas" | "thread";
    readonly width: number;
    readonly errorCount: number;
    readonly hasAttachments: boolean;
    readonly height: number;
  }>>(new Map());
  const prevModesRef = React.useRef<ReadonlyMap<string, boolean>>(new Map());
  const prevMeasuredWidthRef = React.useRef(860);
  const lastSelectionRef = React.useRef<ReadonlySet<string>>(EMPTY_STRING_SET);
  const pendingAnchorRef = React.useRef<{ readonly loopId: string; readonly offsetTop: number } | null>(null);
  const pendingFocusRestoreRef = React.useRef<string | null>(null);

  const server = useOptionalActiveServerStore();
  const motion = useSentBubble({
    scope: commanderId ? `${server?.id ?? ""}:${commanderId}:${variant}` : null,
    logRef,
    findBubble: (log, entryId) => log.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(entryId)}"]`),
    onStart: () => { pendingAnchorRef.current = null; },
    onFinish: (log, arrived) => {
      lastScrollTopRef.current = log.scrollTop;
      nearBottomRef.current = arrived || log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    },
  });
  const sending = motion.active;

  // 실시간 작업 중인 참여자들의 활동 문구("파일 읽는 중", "명령 실행 중" 등)를 구독한다.
  const objectiveParticipantIds = React.useMemo(
    () => snapshot.participants.map((p) => (p.speaker.kind !== "commodore" && p.speaker.kind !== "human" ? (p.speaker.objectiveId ?? null) : null)),
    [snapshot.participants],
  );
  const rawActivities = useObjectiveMongleActivities(objectiveParticipantIds);
  const activityPhrases = React.useMemo(() => {
    const map = new Map<string, string>();
    objectiveParticipantIds.forEach((id, index) => {
      const activity = rawActivities[index];
      if (id && activity) map.set(id, conversationActivityPhrase(coreT, activity));
    });
    return map;
  }, [objectiveParticipantIds, rawActivities, coreT]);

  const lastLoopsRef = React.useRef<readonly FlowLoop[]>([]);
  const model = React.useMemo(() => {
    const next = buildCommanderFlow(snapshot, { language, awaitingCheckpoint, activityPhrases });
    // 그대로인 루프는 앞 객체를 쓴다. 흘러나오는 글이 늘 때마다 지난 루프까지 다시 그리지 않는다.
    lastLoopsRef.current = reuseRows(lastLoopsRef.current, next.loops);
    return { ...next, loops: lastLoopsRef.current };
  }, [snapshot, language, awaitingCheckpoint, activityPhrases]);

  const [toggledLoops, setToggledLoops] = React.useState<Readonly<Record<string, boolean>>>({});
  const [inspected, setInspected] = React.useState<InspectedItem | null>(null);

  // 다른 Objective 로 전환하면 펼침·검사·가상화 상태를 비운다.
  React.useEffect(() => {
    setToggledLoops({});
    setInspected(null);
    setFocusedLoopId(null);
    nearBottomRef.current = true;
    lastScrollTopRef.current = 0;
    ioVisibleRef.current.clear();
    ioReadyRef.current = false;
    measuredHeightsRef.current.clear();
    estimatedHeightsRef.current.clear();
    prevModesRef.current = new Map();
    lastSelectionRef.current = EMPTY_STRING_SET;
    pendingAnchorRef.current = null;
    pendingFocusRestoreRef.current = null;
  }, [snapshot.rootObjectiveId]);

  const toggleLoop = React.useCallback((loopId: string, currentlyOpen: boolean) => {
    setToggledLoops((current) => ({ ...current, [loopId]: !currentlyOpen }));
  }, []);

  const closeInspector = React.useCallback(() => {
    setInspected(null);
  }, []);

  const alwaysRealIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (let i = 0; i < model.loops.length; i += 1) {
      const loop = model.loops[i]!;
      const isLast = i === model.loops.length - 1;
      const forcedOpen = loop.status === "live" || loop.hasErrors || loop.status === "await";
      const isOpen = forcedOpen ? true : (toggledLoops[loop.id] ?? isLast);
      if (isOpen || isLast || inspected?.loopId === loop.id || focusedLoopId === loop.id || motion.targetId === loop.triggerMessage?.id) {
        ids.add(loop.id);
      }
    }
    return ids;
  }, [model.loops, toggledLoops, inspected, focusedLoopId, motion.targetId]);

  const loopsRef = React.useRef(model.loops);
  loopsRef.current = model.loops;
  const alwaysRealRef = React.useRef(alwaysRealIds);
  alwaysRealRef.current = alwaysRealIds;

  const captureViewportAnchor = React.useCallback(() => {
    const log = logRef.current;
    if (!log || sending.current || nearBottomRef.current) return;
    const logRect = log.getBoundingClientRect();
    let bestId: string | null = null;
    let bestTop = Infinity;
    const candidates = ioVisibleRef.current.size > 0 ? ioVisibleRef.current : loopElementsRef.current.keys();
    for (const id of candidates) {
      const el = loopElementsRef.current.get(id);
      if (!el || !el.isConnected) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > logRect.top + 1 && r.top < logRect.bottom && r.top < bestTop) {
        bestTop = r.top;
        bestId = id;
      }
    }
    if (bestId !== null) {
      pendingAnchorRef.current = { loopId: bestId, offsetTop: bestTop - logRect.top };
    }
  }, [sending]);

  const reconcileModes = React.useCallback(() => {
    const loops = loopsRef.current;
    const selectionLockedIds = readSelectionLoopIds(logRef.current, loops);
    lastSelectionRef.current = selectionLockedIds;
    const nextModes = resolveLoopModes({
      loops,
      ioVisibleIds: ioVisibleRef.current,
      alwaysRealIds: alwaysRealRef.current,
      selectionLockedIds,
      prevModes: prevModesRef.current,
      ioReady: ioReadyRef.current,
    });
    if (modesEqual(prevModesRef.current, nextModes)) return;
    // 실물→글자판으로 내려가는 루프의 직전 실측 높이를 캐시해 전환 시 0px 높이를 유지한다.
    for (const [id, wasReal] of prevModesRef.current) {
      if (wasReal && nextModes.get(id) === false) {
        const el = loopElementsRef.current.get(id);
        if (el?.isConnected) {
          const h = el.getBoundingClientRect().height;
          if (h > 0) measuredHeightsRef.current.set(id, h);
        }
      }
    }
    captureViewportAnchor();
    setVirtualTick((v) => v + 1);
  }, [captureViewportAnchor]);

  React.useEffect(() => {
    const log = logRef.current;
    const column = log?.firstElementChild;
    if (!log || !column || typeof ResizeObserver === "undefined") return;
    const initialW = Math.round(log.clientWidth);
    if (initialW > 0) {
      containerWidthRef.current = initialW;
      setContainerWidth(initialW);
    }
    const observer = new ResizeObserver(() => {
      if (log.closest("[inert]") || log.clientHeight === 0) return;
      const nextW = Math.round(log.clientWidth);
      if (nextW > 0 && Math.abs(nextW - containerWidthRef.current) >= 2) {
        containerWidthRef.current = nextW;
        measuredHeightsRef.current.clear();
        captureViewportAnchor();
        setContainerWidth(nextW);
      }
      if (nearBottomRef.current && !sending.current) {
        log.scrollTop = log.scrollHeight;
        lastScrollTopRef.current = log.scrollTop;
      }
    });
    observer.observe(column);
    observer.observe(log);
    return () => observer.disconnect();
  }, [captureViewportAnchor, sending]);

  React.useEffect(() => {
    const log = logRef.current;
    if (!log || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        let changed = !ioReadyRef.current;
        ioReadyRef.current = true;
        for (const entry of entries) {
          const id = elementLoopIdRef.current.get(entry.target);
          if (!id) continue;
          const had = ioVisibleRef.current.has(id);
          if (entry.isIntersecting && !had) {
            ioVisibleRef.current.add(id);
            changed = true;
          } else if (!entry.isIntersecting && had) {
            ioVisibleRef.current.delete(id);
            changed = true;
          }
        }
        if (changed) reconcileModes();
      },
      { root: log, rootMargin: PLATE_ROOT_MARGIN },
    );
    observerRef.current = io;
    for (const el of loopElementsRef.current.values()) io.observe(el);
    return () => {
      io.disconnect();
      if (observerRef.current === io) observerRef.current = null;
    };
  }, [reconcileModes]);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const onSelectionChange = () => {
      const nextSel = readSelectionLoopIds(logRef.current, loopsRef.current);
      if (setsEqual(lastSelectionRef.current, nextSel)) return;
      lastSelectionRef.current = nextSel;
      reconcileModes();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [reconcileModes]);

  const registerLoopElement = React.useCallback((loopId: string, el: HTMLElement | null) => {
    const prev = loopElementsRef.current.get(loopId);
    if (prev === el) return;
    if (prev) {
      observerRef.current?.unobserve(prev);
      loopElementsRef.current.delete(loopId);
      ioVisibleRef.current.delete(loopId);
    }
    if (el) {
      loopElementsRef.current.set(loopId, el);
      elementLoopIdRef.current.set(el, loopId);
      observerRef.current?.observe(el);
    }
  }, []);

  const currentSelectionLocked = readSelectionLoopIds(logRef.current, model.loops);
  const loopModes = resolveLoopModes({
    loops: model.loops,
    ioVisibleIds: ioVisibleRef.current,
    alwaysRealIds,
    selectionLockedIds: currentSelectionLocked,
    prevModes: prevModesRef.current,
    ioReady: ioReadyRef.current,
  });

  React.useLayoutEffect(() => {
    // 처음 서거나 글자판에서 돌아온 루프의 좌표를 모두 읽은 뒤 한 번에 그린다.
    // 진행선은 자리를 차지하지 않으므로, 아래에서 높이와 자리를 다 읽은 뒤에 쓴다. 먼저 쓰면 읽을 때마다 레이아웃을 다시 계산한다.
    const spineWrites = pendingSpines.current.map((measure) => measure(false));
    pendingSpines.current.length = 0;
    const modesChanged = !modesEqual(prevModesRef.current, loopModes);
    const widthChanged = prevMeasuredWidthRef.current !== containerWidth;
    prevModesRef.current = loopModes;
    prevMeasuredWidthRef.current = containerWidth;
    const log = logRef.current;
    if (!log) {
      for (const write of spineWrites) write?.();
      return;
    }

    // 포커스를 받아 글자판→실물로 승격된 루프에서 버튼이 교체된 경우(예: thread 변형) 페인트 전에 포커스를 이어준다.
    const restoreFocusLoopId = pendingFocusRestoreRef.current;
    if (restoreFocusLoopId && loopModes.get(restoreFocusLoopId) === true) {
      pendingFocusRestoreRef.current = null;
      const article = loopElementsRef.current.get(restoreFocusLoopId);
      if (article?.isConnected && !article.contains(document.activeElement)) {
        const btn = article.querySelector<HTMLElement>(
          "button.commander-flow-ribbon, button.commander-flow-thread-toggle, button.commander-flow-collapse-btn, button",
        );
        btn?.focus({ preventScroll: true });
      }
    }

    // 모드나 폭이 바뀐 렌더에서만 실물 루프 높이를 실측해 스트리밍 중 불필요한 강제 레이아웃을 막는다.
    if (modesChanged || widthChanged) {
      for (const [id, isReal] of loopModes) {
        if (!isReal) continue;
        const el = loopElementsRef.current.get(id);
        if (el?.isConnected) {
          const h = el.getBoundingClientRect().height;
          if (h > 0) measuredHeightsRef.current.set(id, h);
        }
      }
    }

    const anchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    if (anchor && !nearBottomRef.current) {
      const anchorEl = loopElementsRef.current.get(anchor.loopId);
      if (anchorEl?.isConnected) {
        const afterOffset = anchorEl.getBoundingClientRect().top - log.getBoundingClientRect().top;
        const delta = computeAnchorScrollAdjustment(anchor.offsetTop, afterOffset);
        if (delta !== 0) {
          log.scrollTop += delta;
          lastScrollTopRef.current = log.scrollTop;
        }
      }
    }
    for (const write of spineWrites) write?.();
  });

  const unavailableNames = snapshot.unavailableObjectiveIds
    .map((id) => snapshot.participants.find((p) => p.speaker.objectiveId === id)?.speaker.name)
    .filter((name): name is string => typeof name === "string");

  const handleNodeClick = React.useCallback((loopId: string, node: FlowNode) => {
    const hasDetail = Boolean(node.detailBody && node.detailBody.trim().length > 0);
    if (hasDetail) {
      setInspected((current) => (
        current?.loopId === loopId && current.title === (node.detailTitle ?? node.title)
          ? null
          : {
              loopId,
              title: node.detailTitle ?? node.title,
              body: node.detailBody!,
            }
      ));
      return;
    }
  }, []);

  const handleEdgeClick = React.useCallback((loopId: string, edge: FlowEdge) => {
    if (edge.detailBody && edge.detailBody.trim().length > 0) {
      setInspected((current) => (
        current?.loopId === loopId && current.title === (edge.detailTitle ?? edge.label)
          ? null
          : {
              loopId,
              title: edge.detailTitle ?? edge.label,
              body: edge.detailBody!,
            }
      ));
      return;
    }
  }, []);

  const showOutcomeMark = React.useMemo(() => showsSpeakerMarks(snapshot.participants), [snapshot.participants]);

  const logElement = (
    <div
      ref={logRef}
      className="group-chat-log commander-flow-log"
      role="log"
      aria-label={t("group.flow.aria")}
      aria-busy={snapshot.loading}
      onWheel={markUserScroll}
      onTouchMove={markUserScroll}
      onPointerDown={markUserScroll}
      onFocusCapture={(event) => {
        const target = event.target instanceof Element ? event.target : null;
        const id = target?.closest("[data-flow-loop]")?.getAttribute("data-flow-loop") ?? null;
        if (id && target?.closest(".commander-flow-plate-ribbon")) {
          pendingFocusRestoreRef.current = id;
        }
        setFocusedLoopId((cur) => (cur === id ? cur : id));
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
        const id = next && logRef.current?.contains(next)
          ? (next.closest("[data-flow-loop]")?.getAttribute("data-flow-loop") ?? null)
          : null;
        setFocusedLoopId((cur) => (cur === id ? cur : id));
      }}
      onScroll={(event) => {
        const log = event.currentTarget;
        if (sending.current || log.closest("[inert]") || log.clientHeight === 0) return;
        const top = log.scrollTop;
        // ⌘F·Home/PageUp·스크롤바 드래그·scrollIntoView 등 휠 이벤트 없이 위로 이동한 경우에도 바닥 고정을 해제한다.
        const scrolledUp = top < lastScrollTopRef.current - 2;
        lastScrollTopRef.current = top;
        const byUser = scrolledUp || performance.now() - userScrollAt.current < USER_SCROLL_MS;
        if (!byUser && nearBottomRef.current) return;
        nearBottomRef.current = log.scrollHeight - top - log.clientHeight < 60;
      }}
    >
      <div className="group-chat-column commander-flow-column">
        {snapshot.truncated ? <p className="commander-flow-notice">{t("group.truncated")}</p> : null}
        {snapshot.unavailableObjectiveIds.length > 0 ? (
          <p className="commander-flow-notice">
            {unavailableNames.length > 0 ? t("group.unavailable", { names: unavailableNames.join(", ") }) : t("group.unavailableOne")}
          </p>
        ) : null}

        {model.loops.length === 0 && model.pendingPrompts.length === 0 ? (
          <p className="commander-flow-empty">{snapshot.loading ? t("group.loading") : t("group.flow.empty")}</p>
        ) : model.loops.map((loop, index) => {
          const isLast = index === model.loops.length - 1;
          const forcedOpen = loop.status === "live" || loop.hasErrors || loop.status === "await";
          const defaultOpen = forcedOpen || isLast;
          const isOpen = forcedOpen ? true : (toggledLoops[loop.id] ?? defaultOpen);
          const activeInspector = inspected?.loopId === loop.id ? inspected : null;
          const isReal = loopModes.get(loop.id) ?? true;
          let plateHeight: number | null = null;
          if (!isReal) {
            const measured = measuredHeightsRef.current.get(loop.id);
            if (measured !== undefined) {
              plateHeight = measured;
            } else {
              const outcomeText = resolveCollapsedLoopMessage(loop)?.text ?? null;
              const errorCount = loop.errors.length;
              const hasAttachments = Boolean(loop.triggerMessage?.attachments?.length);
              const cached = estimatedHeightsRef.current.get(loop.id);
              if (
                cached
                && cached.outcomeText === outcomeText
                && cached.variant === variant
                && cached.width === containerWidth
                && cached.errorCount === errorCount
                && cached.hasAttachments === hasAttachments
              ) {
                plateHeight = cached.height;
              } else {
                plateHeight = estimateLoopHeight(loop, variant, containerWidth);
                estimatedHeightsRef.current.set(loop.id, {
                  outcomeText,
                  variant,
                  width: containerWidth,
                  errorCount,
                  hasAttachments,
                  height: plateHeight,
                });
              }
            }
          }

          const prevLoopAt = index > 0 ? model.loops[index - 1]!.startedAt : null;
          const showThreadBreak = mobileThread
            && loop.startedAt !== null
            && (
              index === 0
              || prevLoopAt === null
              || loop.startedAt - prevLoopAt > THREAD_TIME_BREAK_GAP_MS
              || new Date(loop.startedAt).toDateString() !== new Date(prevLoopAt).toDateString()
            );

          return (
            <React.Fragment key={loop.id}>
              {showThreadBreak ? (
                <div className="group-chat-time">{formatThreadBreakLabel(loop.startedAt!, Date.now(), language)}</div>
              ) : null}
              <FlowLoopSection
                loop={loop}
                variant={variant}
                mobileThread={mobileThread}
                isReal={isReal}
                isLast={isLast}
                plateHeight={plateHeight}
                isOpen={isOpen}
                canCollapse={!forcedOpen}
                showOutcomeMark={showOutcomeMark}
                language={language}
                inspector={activeInspector}
                queueSpine={queueSpine}
                onRegisterElement={registerLoopElement}
                onToggle={toggleLoop}
                onNodeClick={handleNodeClick}
                onEdgeClick={handleEdgeClick}
                onCloseInspector={closeInspector}
                onOpenUISend={onOpenUISend}
                onOpenUIDraft={onOpenUIDraft}
              />
            </React.Fragment>
          );
        })}

        {model.pendingPrompts.length > 0 ? (
          <div className="commander-flow-pending-list" role="status">
            {model.pendingPrompts.map((entry) => (
              <div key={entry.id} className="commander-flow-pending" data-entry-id={entry.id}>
                <span className="commander-flow-human-mark" aria-hidden="true">
                  {Array.from(t("group.you"))[0] ?? "Y"}
                </span>
                <span className="commander-flow-pending-text">{entry.text}</span>
                <span className="commander-flow-ribbon-meta">{t("group.pending")}</span>
              </div>
            ))}
          </div>
        ) : null}

        {cards}
      </div>
    </div>
  );

  return (
    <div
      ref={rootRef}
      className="group-chat commander-flow"
      style={accent}
      onClick={onCodeCopyClick}
    >
      <span className="agent-chat-sr-only" aria-live="polite" aria-atomic="true">{codeCopyAnnouncement}</span>
      {logElement}

      <div ref={dockRef} className="group-chat-dock">
        {browserNotice ? <div className="commander-flow-browser-notice">{browserNotice}</div> : null}
        {composer ? (
          <div className="group-chat-dock-composer">
            <SentBubbleContext.Provider value={motion.begin}>{composer}</SentBubbleContext.Provider>
          </div>
        ) : null}
      </div>
    </div>
  );
}

type SpineMeasurement = (animateAdvance: boolean) => (() => void) | undefined;

interface FlowLoopSectionProps {
  readonly queueSpine: (measure: SpineMeasurement) => void;
  readonly loop: FlowLoop;
  readonly variant: "canvas" | "thread";
  readonly mobileThread: boolean;
  readonly isReal: boolean;
  readonly isLast: boolean;
  readonly plateHeight: number | null;
  readonly isOpen: boolean;
  readonly canCollapse: boolean;
  readonly showOutcomeMark: boolean;
  readonly language: ConsoleLocale | undefined;
  readonly inspector: InspectedItem | null;
  readonly onRegisterElement: (loopId: string, el: HTMLElement | null) => void;
  readonly onToggle: (loopId: string, currentlyOpen: boolean) => void;
  readonly onNodeClick: (loopId: string, node: FlowNode) => void;
  readonly onEdgeClick: (loopId: string, edge: FlowEdge) => void;
  readonly onCloseInspector: () => void;
  readonly onOpenUISend?: (reply: string, speaker: ConversationSpeaker) => void;
  readonly onOpenUIDraft?: (draft: string, speaker: ConversationSpeaker) => void;
}

function sameSpeakerList(a: readonly ConversationSpeaker[], b: readonly ConversationSpeaker[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.kind !== y.kind
      || x.name !== y.name
      || x.objectiveId !== y.objectiveId
      || x.mark?.number !== y.mark?.number
      || x.mark?.tone !== y.mark?.tone
    ) return false;
  }
  return true;
}

function sameOutcome(a: FlowLoop["outcome"], b: FlowLoop["outcome"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id
    && a.readMedia === b.readMedia
    && a.text === b.text
    && a.streaming === b.streaming
    && (a.attachments?.length ?? 0) === (b.attachments?.length ?? 0)
    && a.speaker.kind === b.speaker.kind
    && a.speaker.name === b.speaker.name
    && a.speaker.objectiveId === b.speaker.objectiveId
    && a.speaker.mark?.number === b.speaker.mark?.number
    && a.speaker.mark?.tone === b.speaker.mark?.tone
  );
}

/** 스트리밍 중 buildCommanderFlow가 새 FlowLoop 배열을 만들어도 변하지 않은 글자판·접힌 실물 루프의 재렌더를 건너뛴다. */
function areFlowLoopPropsEqual(prev: FlowLoopSectionProps, next: FlowLoopSectionProps): boolean {
  if (
    prev.isReal !== next.isReal
    || prev.isLast !== next.isLast
    || prev.plateHeight !== next.plateHeight
    || prev.isOpen !== next.isOpen
    || prev.canCollapse !== next.canCollapse
    || prev.showOutcomeMark !== next.showOutcomeMark
    || prev.variant !== next.variant
    || prev.mobileThread !== next.mobileThread
    || prev.language !== next.language
    || prev.inspector !== next.inspector
    || prev.queueSpine !== next.queueSpine
    || prev.onRegisterElement !== next.onRegisterElement
    || prev.onToggle !== next.onToggle
    || prev.onNodeClick !== next.onNodeClick
    || prev.onEdgeClick !== next.onEdgeClick
    || prev.onCloseInspector !== next.onCloseInspector
    || prev.onOpenUISend !== next.onOpenUISend
    || prev.onOpenUIDraft !== next.onOpenUIDraft
  ) return false;
  if (prev.loop === next.loop) return true;
  if (prev.loop.soloCommanderReply !== next.loop.soloCommanderReply) return false;
  if (!prev.isReal && !next.isReal) {
    return (
      prev.loop.id === next.loop.id
      && prev.loop.status === next.loop.status
      && prev.loop.prompt === next.loop.prompt
      && prev.loop.durationLabel === next.loop.durationLabel
      && prev.loop.steps.length === next.loop.steps.length
      && prev.loop.preDelegationNotes.length === next.loop.preDelegationNotes.length
      && prev.loop.postStages.length === next.loop.postStages.length
      && prev.loop.commanderNotes.length === next.loop.commanderNotes.length
      && prev.loop.branchReports.length === next.loop.branchReports.length
      && sameSpeakerList(prev.loop.miniActors, next.loop.miniActors)
      && sameOutcome(resolveCollapsedLoopMessage(prev.loop), resolveCollapsedLoopMessage(next.loop))
    );
  }
  if (
    prev.isReal
    && !prev.isOpen
    && prev.variant === "canvas"
    && prev.loop.errors.length === 0
    && next.loop.errors.length === 0
    && !prev.loop.triggerMessage?.attachments?.length
    && !next.loop.triggerMessage?.attachments?.length
  ) {
    return (
      prev.loop.id === next.loop.id
      && prev.loop.status === next.loop.status
      && prev.loop.prompt === next.loop.prompt
      && prev.loop.durationLabel === next.loop.durationLabel
      && prev.loop.postStages.length === next.loop.postStages.length
      && prev.loop.branchReports.length === next.loop.branchReports.length
      && sameSpeakerList(prev.loop.miniActors, next.loop.miniActors)
      && sameOutcome(resolveCollapsedLoopMessage(prev.loop), resolveCollapsedLoopMessage(next.loop))
    );
  }
  return false;
}

function hasRenderableMessage(entry: FlowMessageEntry | null): entry is FlowMessageEntry {
  if (!entry) return false;
  return entry.streaming || entry.text.trim().length > 0 || !!entry.readMedia?.length || Boolean(entry.attachments?.length);
}

function formatStageClock(at: number | null, language: ConsoleLocale | undefined): string {
  if (at === null || !Number.isFinite(at)) return "";
  return new Date(at).toLocaleTimeString(language === "ko" ? "ko-KR" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const FlowLoopSection = React.memo(function FlowLoopSection({
  loop,
  variant,
  mobileThread,
  isReal,
  isLast,
  plateHeight,
  isOpen,
  canCollapse,
  showOutcomeMark,
  language,
  inspector,
  queueSpine,
  onRegisterElement,
  onToggle,
  onNodeClick,
  onEdgeClick,
  onCloseInspector,
  onOpenUISend,
  onOpenUIDraft,
}: FlowLoopSectionProps) {
  const t = getGroupT(language);
  const articleRef = React.useRef<HTMLElement | null>(null);
  const spineTrackRef = React.useRef<HTMLDivElement | null>(null);
  const spineFillRef = React.useRef<HTMLDivElement | null>(null);
  const prevStageCountRef = React.useRef<number | null>(null);
  const advanceTimerRef = React.useRef<number | null>(null);

  const [reportsOpenMap, setReportsOpenMap] = React.useState<Readonly<Record<string, boolean>>>({});
  const [foldedOverrides, setFoldedOverrides] = React.useState<Readonly<Record<string, boolean>>>({});

  const bindArticleRef = React.useCallback(
    (el: HTMLElement | null) => {
      articleRef.current = el;
      onRegisterElement(loop.id, el);
    },
    [loop.id, onRegisterElement],
  );
  const handleToggle = React.useCallback(() => onToggle(loop.id, isOpen), [loop.id, isOpen, onToggle]);
  const revealOutcome = React.useRef(false);
  const handleNode = React.useCallback((node: FlowNode) => {
    const outcome = loop.outcome;
    if (node.role !== "commander" || !outcome || outcome.streaming || !node.detailBody?.trim() || node.detailBody !== outcome.text) {
      onNodeClick(loop.id, node);
      return;
    }
    onCloseInspector();
    revealOutcome.current = true;
    setFoldedOverrides((prev) => ({ ...prev, outcome: false }));
  }, [loop.id, loop.outcome, onCloseInspector, onNodeClick]);

  React.useLayoutEffect(() => {
    if (!revealOutcome.current) return;
    revealOutcome.current = false;
    const body = articleRef.current?.querySelector<HTMLElement>('[data-flow-record-body="outcome"]');
    body?.focus({ preventScroll: true });
    body?.scrollIntoView({ block: "nearest" });
  }, [foldedOverrides]);
  const handleEdge = React.useCallback((edge: FlowEdge) => onEdgeClick(loop.id, edge), [loop.id, onEdgeClick]);

  const toggleReports = React.useCallback((key: string) => {
    setReportsOpenMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);
  const toggleRecordFold = React.useCallback((key: string, currentlyFolded: boolean) => {
    setFoldedOverrides((prev) => ({ ...prev, [key]: !currentlyFolded }));
  }, []);

  const hasBranches = loop.nodes.some((node) => node.role === "branch");
  const showTriggerStage = variant === "canvas" && isOpen && hasBranches;
  const visiblePreNotes = React.useMemo(
    () => (showTriggerStage ? loop.preDelegationNotes.filter((entry) => hasRenderableMessage(entry)) : []),
    [showTriggerStage, loop.preDelegationNotes],
  );
  const visiblePostStages = React.useMemo<readonly FlowPostStageItem[]>(() => {
    if (variant !== "canvas") {
      // thread 변형에서는 보고 카드 대신 기존 QuietThreadLoop가 스텝을 그리므로 중간 지휘관 본문만 보존한다.
      return loop.commanderNotes
        .filter((entry) => hasRenderableMessage(entry))
        .map((entry) => ({ kind: "note" as const, id: `note:${entry.id}`, entry }));
    }
    if (!isOpen) return [];
    const items: FlowPostStageItem[] = [];
    for (const item of loop.postStages) {
      if (item.kind === "reports") {
        if (item.reports.length > 0) items.push(item);
      } else if (item.kind === "recovered") {
        if (item.incidents.length > 0) items.push(item);
      } else if (hasRenderableMessage(item.entry)) {
        items.push(item);
      }
    }
    return items;
  }, [variant, isOpen, loop.commanderNotes, loop.postStages]);

  const visibleOutcome = hasRenderableMessage(loop.outcome) ? loop.outcome : null;
  // 접힌 데스크톱(canvas) 루프에서 최종 착지(outcome)가 아직 없고 지휘관 발화가 노트에만 남아 있다면 마지막 발화를 보존한다.
  // thread 변형에서는 visiblePostStages가 이미 commanderNotes를 그리므로 중복 렌더링하지 않는다.
  const collapsedFallbackNote = variant === "canvas" && !isOpen && !visibleOutcome
    ? [...loop.commanderNotes].reverse().find((entry) => hasRenderableMessage(entry)) ?? null
    : null;

  const activeStageKey = visibleOutcome
    ? "outcome"
    : !isOpen && collapsedFallbackNote
      ? `note:${collapsedFallbackNote.id}`
      : visiblePostStages.length > 0
        ? visiblePostStages[visiblePostStages.length - 1]!.id
        : "orchestration";
  const stageCount = (showTriggerStage ? 1 : 0)
    + visiblePreNotes.length
    + 1
    + visiblePostStages.length
    + (visibleOutcome || collapsedFallbackNote ? 1 : 0);

  const measureSpineGeometry = React.useCallback<SpineMeasurement>((animateAdvance) => {
    const article = articleRef.current;
    const track = spineTrackRef.current;
    const fill = spineFillRef.current;
    if (!article || !track || !fill || !article.isConnected || article.closest("[inert]")) return;
    const anchors = article.querySelectorAll<HTMLElement>("[data-flow-waypoint-anchor]");
    if (anchors.length === 0) {
      return () => { track.style.display = "none"; };
    }
    const first = anchors[0]!;
    const last = anchors[anchors.length - 1]!;
    const rootRect = article.getBoundingClientRect();
    const firstRect = first.getBoundingClientRect();
    const lastRect = last.getBoundingClientRect();
    if (rootRect.height === 0 && firstRect.height === 0) return;

    const x = firstRect.left + firstRect.width / 2 - rootRect.left;
    const top = firstRect.top + firstRect.height / 2 - rootRect.top;
    const endY = lastRect.top + lastRect.height / 2 - rootRect.top;
    const height = Math.max(0, endY - top);

    return () => {
      track.style.display = "";
      track.style.left = `${x}px`;
      track.style.top = `${top}px`;
      track.style.height = `${height}px`;

      if (animateAdvance) {
        fill.classList.add("is-advancing");
        if (advanceTimerRef.current !== null) window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = window.setTimeout(() => {
          advanceTimerRef.current = null;
          fill.classList.remove("is-advancing");
        }, 320);
      } else {
        if (advanceTimerRef.current !== null) {
          window.clearTimeout(advanceTimerRef.current);
          advanceTimerRef.current = null;
        }
        fill.classList.remove("is-advancing");
      }
      fill.style.height = `${height}px`;
    };
  }, []);

  React.useLayoutEffect(() => {
    if (!isReal || variant !== "canvas") {
      prevStageCountRef.current = null;
      return;
    }
    const prevCount = prevStageCountRef.current;
    prevStageCountRef.current = stageCount;
    // 최초 배치는 부모의 레이아웃 효과가 맡는다. 보고 펼침 등 이 루프만 바뀌는 경우는 즉시 맞춘다.
    if (prevCount === null) queueSpine(measureSpineGeometry);
    else measureSpineGeometry(stageCount > prevCount)?.();
  }, [
    isReal,
    variant,
    stageCount,
    activeStageKey,
    isOpen,
    reportsOpenMap,
    foldedOverrides,
    inspector,
    visiblePreNotes,
    visiblePostStages,
    visibleOutcome?.text,
    visibleOutcome?.streaming,
    collapsedFallbackNote?.text,
    loop.errors.length,
    queueSpine,
    measureSpineGeometry,
  ]);

  React.useEffect(() => {
    if (!isReal || variant !== "canvas") return;
    const article = articleRef.current;
    if (!article || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      measureSpineGeometry(false)?.();
    });
    ro.observe(article);
    for (const child of Array.from(article.children)) {
      if (child instanceof HTMLElement && !child.hasAttribute("data-flow-spine-track")) {
        ro.observe(child);
      }
    }
    return () => {
      ro.disconnect();
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }
    };
  }, [isReal, variant, stageCount, isOpen, reportsOpenMap, loop.errors.length, measureSpineGeometry]);

  if (!isReal) {
    const expandLabel = t("group.flow.expand");
    const ribbonText = buildRibbonPlateText(loop, expandLabel, variant !== "canvas" || !loop.soloCommanderReply);
    const hasPlateButton = variant === "canvas" || loop.steps.length > 0;
    const threadActorNames = variant === "thread" ? loop.miniActors.map((actor) => actor.name).join(" · ") : "";
    const plateAriaLabel = variant === "canvas"
      ? buildRibbonAccessibleName(loop, expandLabel)
      : `${t("group.flow.stepCount", { count: loop.steps.length })}${threadActorNames ? ` · ${threadActorNames}` : ""}`;
    const plateMessage = resolveCollapsedLoopMessage(loop);
    const outcomeText = plateMessage ? `${plateMessage.speaker.name}\n${stripMarkdownToPlainText(plateMessage.text)}` : null;
    return (
      <article
        ref={bindArticleRef}
        className="commander-flow-loop is-plate"
        data-flow-loop={loop.id}
        data-flow-status={loop.status}
        style={plateHeight !== null ? { height: `${plateHeight}px` } : undefined}
      >
        {hasPlateButton ? (
          <button
            type="button"
            className="commander-flow-plate-ribbon"
            aria-expanded={false}
            aria-label={plateAriaLabel}
            onClick={handleToggle}
          >
            {ribbonText}
          </button>
        ) : (
          <div className="commander-flow-plate-ribbon">
            {ribbonText}
          </div>
        )}
        {plateMessage && outcomeText !== null ? (
          <div className="commander-flow-plate-outcome" data-entry-id={plateMessage.id}>
            {outcomeText}
          </div>
        ) : null}
      </article>
    );
  }

  return (
    <article
      ref={bindArticleRef}
      className={`commander-flow-loop${variant === "canvas" ? " is-spined" : ""}`}
      data-flow-loop={loop.id}
      data-flow-status={loop.status}
    >
      {variant === "canvas" ? (
        <div ref={spineTrackRef} className="commander-flow-spine" aria-hidden="true" data-flow-spine-track="">
          <div
            ref={spineFillRef}
            className={`commander-flow-spine-fill is-${loop.status}`}
            data-flow-spine-fill=""
            data-flow-spine-stage={activeStageKey}
          />
        </div>
      ) : null}

      {showTriggerStage ? (
        <div className="commander-flow-stage is-trigger" data-flow-stage="trigger">
          <div className="commander-flow-waypoint-rail">
            <span
              className="commander-flow-waypoint-dot is-done"
              data-flow-waypoint-anchor="trigger"
              aria-hidden="true"
            >
              <span className="commander-flow-waypoint-core" aria-hidden="true" />
            </span>
          </div>
          <div className="commander-flow-stage-content">
            <div className="commander-flow-stage-head">
              <span className="commander-flow-stage-who">
                {loop.triggerSpeaker && loop.triggerSpeaker.kind !== "human" ? (
                  <SpeakerMark speaker={loop.triggerSpeaker} size="sm" state="idle" />
                ) : (
                  <span className="commander-flow-human-mark" aria-hidden="true">
                    {Array.from(t("group.you"))[0] ?? "Y"}
                  </span>
                )}
                <span className="commander-flow-stage-speaker">
                  {loop.triggerSpeaker?.name ?? t("group.flow.trigger")}
                </span>
              </span>
              <span className="commander-flow-stage-kind">{t("group.flow.stage.trigger")}</span>
              {loop.startedAt !== null ? (
                <span className="commander-flow-stage-meta">{formatStageClock(loop.startedAt, language)}</span>
              ) : null}
            </div>
            <p className="commander-flow-directive" data-entry-id={loop.triggerMessage?.id}>{loop.prompt}</p>
            {loop.triggerMessage?.attachments?.length ? (
              <div className="commander-flow-trigger-attachments">
                <ChatDispatchAttachments attachments={loop.triggerMessage.attachments} language={language ?? "en"} />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {visiblePreNotes.map((note) => {
        const noteKey = `note:${note.id}`;
        const foldable = !note.streaming && isLongFlowRecord(note.text);
        const folded = foldable ? (foldedOverrides[noteKey] ?? true) : false;
        return (
          <FlowStageMessage
            key={note.id}
            entry={note}
            stageKind="note"
            recordKey={noteKey}
            stageLabel={t("group.flow.stage.note")}
            variant={variant}
            isActiveWaypoint={false}
            loopStatus={loop.status}
            foldable={foldable}
            folded={folded}
            onToggleFold={() => toggleRecordFold(noteKey, folded)}
            showMark={showOutcomeMark}
            language={language}
            onOpenUISend={onOpenUISend}
            onOpenUIDraft={onOpenUIDraft}
          />
        );
      })}

      {variant === "canvas" ? (
        isOpen ? (
          <div className="commander-flow-shell" data-flow-stage="orchestration">
            <div className="commander-flow-head">
              <div className="commander-flow-head-left">
                <span
                  className={`commander-flow-status-dot is-${loop.status}`}
                  aria-hidden="true"
                  data-flow-waypoint-anchor="orchestration"
                  data-flow-waypoint-active={activeStageKey === "orchestration" ? "true" : undefined}
                />
                {/* 분기가 열리면 발화는 위 지시문으로 옮겨 간다. 기존 발화 노드를 작업 제목으로 재사용하지 않는다. */}
                <span
                  key={showTriggerStage ? "orchestration" : "prompt"}
                  className="commander-flow-head-prompt"
                  title={loop.prompt}
                  data-entry-id={showTriggerStage ? undefined : loop.triggerMessage?.id}
                >
                  {showTriggerStage
                    ? `${t("group.flow.card.orchestration")} · ${loop.miniActors.map((actor) => actor.name).join(" → ")}`
                    : loop.prompt}
                </span>
              </div>
              <div className="commander-flow-head-right">
                {loop.durationLabel ? (
                  <span className={`commander-flow-head-dur is-${loop.status}`}>{loop.durationLabel}</span>
                ) : null}
                {canCollapse ? (
                  <button type="button" className="commander-flow-collapse-btn" onClick={handleToggle}>
                    <span>{t("group.flow.collapse")}</span>
                    <ChevronGlyph direction="up" />
                  </button>
                ) : null}
              </div>
            </div>

            <N8nFlowBoard
              loop={loop}
              language={language}
              onNodeClick={handleNode}
              onEdgeClick={handleEdge}
            />

            {inspector ? (
              <div className="commander-flow-inspector" role="region" aria-label={inspector.title}>
                <div className="commander-flow-inspector-head">
                  <span className="commander-flow-inspector-title">{inspector.title}</span>
                  <div className="commander-flow-inspector-actions">
                    <button
                      type="button"
                      className="commander-flow-collapse-btn"
                      onClick={onCloseInspector}
                      aria-label={t("group.flow.inspectorClose")}
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <div className="commander-flow-inspector-body">{inspector.body}</div>
              </div>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            className="commander-flow-ribbon"
            aria-expanded={false}
            data-flow-stage="orchestration"
            onClick={handleToggle}
          >
            <span
              className="commander-flow-ribbon-check"
              aria-hidden="true"
              data-flow-waypoint-anchor="orchestration"
              data-flow-waypoint-active={activeStageKey === "orchestration" ? "true" : undefined}
            >
              ✓
            </span>
            <span className="commander-flow-ribbon-prompt" data-entry-id={loop.triggerMessage?.id}>{loop.prompt}</span>
            <span className="commander-flow-ribbon-chain" aria-hidden="true">
              {loop.soloCommanderReply ? (
                <SpeakerMark speaker={loop.miniActors[0]!} size="sm" />
              ) : loop.miniActors.slice(0, 4).map((actor, idx) => (
                <React.Fragment key={speakerKey(actor)}>
                  {idx > 0 ? <span className="commander-flow-mini-sep">→</span> : null}
                  <span className="commander-flow-mini-chip">
                    <SpeakerMark speaker={actor} size="sm" />
                    <span>{actor.name}</span>
                  </span>
                </React.Fragment>
              ))}
            </span>
            {loop.durationLabel ? <span className="commander-flow-ribbon-meta">{loop.durationLabel}</span> : null}
            <span className="commander-flow-ribbon-toggle">
              <span>{t("group.flow.expand")}</span>
              <ChevronGlyph direction="down" />
            </span>
          </button>
        )
      ) : (
        <QuietThreadLoop
          loop={loop}
          mobileThread={mobileThread}
          isOpen={isOpen}
          language={language}
          onToggle={handleToggle}
        />
      )}

      {!showTriggerStage && loop.triggerMessage?.attachments?.length ? (
        <div className={`commander-flow-trigger-attachments${variant === "canvas" ? " is-spined" : ""}`}>
          <ChatDispatchAttachments attachments={loop.triggerMessage.attachments} language={language ?? "en"} />
        </div>
      ) : null}

      {visiblePostStages.map((stage) => {
        if (stage.kind === "reports") {
          const isReportsOpen = Boolean(reportsOpenMap[stage.id]);
          return (
            <FlowBranchReportsStage
              key={stage.id}
              stageKey={stage.id}
              reports={stage.reports}
              open={isReportsOpen}
              isActiveWaypoint={activeStageKey === stage.id}
              loopStatus={loop.status}
              language={language}
              onToggle={() => toggleReports(stage.id)}
            />
          );
        }
        if (stage.kind === "recovered") {
          const isRecoveredOpen = Boolean(reportsOpenMap[stage.id]);
          return (
            <FlowRecoveredStage
              key={stage.id}
              stageKey={stage.id}
              incidents={stage.incidents}
              open={isRecoveredOpen}
              isActiveWaypoint={activeStageKey === stage.id}
              language={language}
              onToggle={() => toggleReports(stage.id)}
            />
          );
        }
        const note = stage.entry;
        const noteKey = stage.id;
        const isCurrentNote = activeStageKey === noteKey;
        const foldable = !note.streaming && isLongFlowRecord(note.text);
        const defaultFolded = !(isLast && isCurrentNote);
        const folded = foldable ? (foldedOverrides[noteKey] ?? defaultFolded) : false;
        return (
          <FlowStageMessage
            key={note.id}
            entry={note}
            stageKind="note"
            recordKey={noteKey}
            stageLabel={t("group.flow.stage.note")}
            variant={variant}
            isActiveWaypoint={isCurrentNote}
            loopStatus={loop.status}
            foldable={foldable}
            folded={folded}
            onToggleFold={() => toggleRecordFold(noteKey, folded)}
            showMark={showOutcomeMark}
            language={language}
            onOpenUISend={onOpenUISend}
            onOpenUIDraft={onOpenUIDraft}
          />
        );
      })}

      {loop.errors.length > 0 ? (
        <div className={`commander-flow-errors${variant === "canvas" ? " is-spined" : ""}`}>
          {loop.errors.map((err) => (
            <FlowErrorCard key={err.id} error={err} language={language} />
          ))}
        </div>
      ) : null}

      {visibleOutcome ? (() => {
        const outcomeFoldable = !visibleOutcome.streaming && isLongFlowRecord(visibleOutcome.text);
        const defaultOutcomeFolded = !isLast;
        const outcomeFolded = outcomeFoldable ? (foldedOverrides.outcome ?? defaultOutcomeFolded) : false;
        const stageLabel = hasBranches && loop.status !== "await"
          ? t("group.flow.stage.landing")
          : variant === "canvas" && loop.soloCommanderReply && visibleOutcome.speaker.name === t("group.commander")
            ? t("group.flow.stage.soloReply")
            : t("group.flow.stage.reply");
        return (
          <FlowStageMessage
            entry={visibleOutcome}
            stageKind="outcome"
            recordKey="outcome"
            stageLabel={stageLabel}
            variant={variant}
            isActiveWaypoint={activeStageKey === "outcome"}
            loopStatus={loop.status}
            foldable={outcomeFoldable}
            folded={outcomeFolded}
            onToggleFold={() => toggleRecordFold("outcome", outcomeFolded)}
            showMark={showOutcomeMark}
            language={language}
            onOpenUISend={onOpenUISend}
            onOpenUIDraft={onOpenUIDraft}
          />
        );
      })() : collapsedFallbackNote ? (() => {
        const noteKey = `note:${collapsedFallbackNote.id}`;
        const foldable = !collapsedFallbackNote.streaming && isLongFlowRecord(collapsedFallbackNote.text);
        const folded = foldable ? (foldedOverrides[noteKey] ?? !isLast) : false;
        return (
          <FlowStageMessage
            entry={collapsedFallbackNote}
            stageKind="note"
            recordKey={noteKey}
            stageLabel={t("group.flow.stage.note")}
            variant={variant}
            isActiveWaypoint={activeStageKey === noteKey}
            loopStatus={loop.status}
            foldable={foldable}
            folded={folded}
            onToggleFold={() => toggleRecordFold(noteKey, folded)}
            showMark={showOutcomeMark}
            language={language}
            onOpenUISend={onOpenUISend}
            onOpenUIDraft={onOpenUIDraft}
          />
        );
      })() : null}
    </article>
  );
}, areFlowLoopPropsEqual);

function N8nFlowBoard({
  loop,
  language,
  onNodeClick,
  onEdgeClick,
}: {
  readonly loop: FlowLoop;
  readonly language: ConsoleLocale | undefined;
  readonly onNodeClick: (node: FlowNode) => void;
  readonly onEdgeClick: (edge: FlowEdge) => void;
}) {
  const t = getGroupT(language);
  const incoming = React.useMemo(() => new Set(loop.edges.map((edge) => edge.to)), [loop.edges]);
  const outgoing = React.useMemo(() => new Set(loop.edges.map((edge) => edge.from)), [loop.edges]);
  // 고정 픽셀 보드는 좁은 대화 열(1280 + 임무 도크)에서 가로로 넘친다. 가려진 쪽 가장자리를 흐려 이어지는 노드가 있음을 알린다.
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const boardRef = React.useRef<HTMLDivElement>(null);
  const [fades, setFades] = React.useState({ start: false, end: false });
  React.useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const read = () => {
      const start = scroller.scrollLeft > 1;
      const end = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
      setFades((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    read();
    scroller.addEventListener("scroll", read, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(scroller);
    if (boardRef.current) observer?.observe(boardRef.current);
    return () => {
      scroller.removeEventListener("scroll", read);
      observer?.disconnect();
    };
  }, []);

  return (
    <div
      ref={scrollRef}
      className="commander-flow-board-scroll"
      data-fade-start={fades.start || undefined}
      data-fade-end={fades.end || undefined}
    >
      <div ref={boardRef} className="commander-flow-board" style={{ width: `${loop.width}px`, height: `${loop.height}px` }}>
        <svg className="commander-flow-svg" viewBox={`0 0 ${loop.width} ${loop.height}`} aria-hidden="true">
          {loop.edges.map((edge) => <path key={edge.id} d={edge.path} className={`commander-flow-wire is-${edge.status}`} />)}
        </svg>
        {loop.edges.map((edge) => (
          edge.status === "live" ? <FlowWireDashes key={`${edge.id}:flow`} path={edge.path} width={loop.width} height={loop.height} /> : null
        ))}

        {loop.edges.map((edge) => (
          edge.status === "live" || edge.status === "await"
            ? <FlowPacket key={`${edge.id}:packet`} path={edge.path} status={edge.status} />
            : null
        ))}

        {loop.nodes.map((node) => {
          const isLive = node.status === "live";
          return (
            <button
              key={node.id}
              type="button"
              className={`commander-flow-node is-${node.status}`}
              style={{
                left: `${node.x}px`,
                top: `${node.y}px`,
                width: `${node.w}px`,
                height: `${node.h}px`,
              }}
              data-flow-node={node.role}
              data-flow-node-status={node.status}
              disabled={!node.detailBody?.trim()}
              onClick={() => onNodeClick(node)}
            >
              {incoming.has(node.id) ? <span className={`commander-flow-port is-in is-${node.status}`} aria-hidden="true" /> : null}
              {outgoing.has(node.id) ? <span className={`commander-flow-port is-out is-${node.status}`} aria-hidden="true" /> : null}
              <div className="commander-flow-node-head">
                <span className="commander-flow-node-who">
                  {node.speaker && node.speaker.kind !== "human" ? (
                    <SpeakerMark speaker={node.speaker} size="sm" state={isLive ? "running" : "idle"} acting={isLive} />
                  ) : (
                    <span className="commander-flow-human-mark" aria-hidden="true">
                      {Array.from(t("group.you"))[0] ?? "Y"}
                    </span>
                  )}
                  {node.speaker && node.speaker.kind !== "human" && (node.role === "commander" || node.role === "branch") && node.status !== "error" && node.status !== "await" ? (
                    <SpeakerName speaker={node.speaker} className="commander-flow-node-title" avatarTone />
                  ) : (
                    <span className="commander-flow-node-title">{node.title}</span>
                  )}
                </span>
                {node.meta ? <span className="commander-flow-node-meta">{node.meta}</span> : null}
              </div>
              <div className="commander-flow-node-sub">{node.subtitle}</div>
            </button>
          );
        })}

        {loop.edges.map((edge) => (
          edge.label ? (
            <button
              key={`${edge.id}:badge`}
              type="button"
              className={`commander-flow-wire-badge is-${edge.status}`}
              style={{ left: `${edge.midX}px`, top: `${edge.midY}px` }}
              disabled={!edge.detailBody?.trim()}
              onClick={() => onEdgeClick(edge)}
            >
              {edge.label}
            </button>
          ) : null
        ))}
      </div>
    </div>
  );
}

function QuietThreadLoop({
  loop,
  mobileThread,
  isOpen,
  language,
  onToggle,
}: {
  readonly loop: FlowLoop;
  readonly mobileThread: boolean;
  readonly isOpen: boolean;
  readonly language: ConsoleLocale | undefined;
  readonly onToggle: () => void;
}) {
  const t = getGroupT(language);
  const actorNames = loop.miniActors.map((actor) => actor.name).join(" · ");

  return (
    <>
      {mobileThread ? (
        <div className="commander-flow-thread-human">
          <div className="commander-flow-thread-anchor" data-entry-id={loop.triggerMessage?.id}>
            <span className="commander-flow-thread-prompt">{loop.triggerMessage?.text || loop.prompt}</span>
          </div>
          {loop.durationLabel ? <span className="commander-flow-thread-meta">{loop.durationLabel}</span> : null}
        </div>
      ) : (
        <div className="commander-flow-thread-anchor" data-entry-id={loop.triggerMessage?.id}>
          <span className="commander-flow-thread-prompt">{loop.triggerMessage?.text || loop.prompt}</span>
          {loop.durationLabel ? <span className="commander-flow-ribbon-meta">{loop.durationLabel}</span> : null}
        </div>
      )}

      {loop.steps.length > 0 ? (
        <div className="commander-flow-thread-block">
          <div className="commander-flow-thread-rail" aria-hidden="true">
            <span className={`commander-flow-thread-dot is-${loop.status}`} />
            <span className="commander-flow-thread-spine" />
          </div>
          <div className="commander-flow-thread-body">
            <button type="button" className="commander-flow-thread-toggle" aria-expanded={isOpen} onClick={onToggle}>
              <span className={loop.status === "live" ? "agent-chat-live-text" : undefined}>
                {t("group.flow.stepCount", { count: loop.steps.length })}
                {actorNames ? ` · ${actorNames}` : ""}
                {loop.status === "live" ? <LiveSweep /> : null}
              </span>
              <ChevronGlyph direction={isOpen ? "up" : "down"} />
            </button>

            {isOpen ? (
              <div className="commander-flow-thread-steps">
                {loop.steps.map((step) => (
                  <div
                    key={step.id}
                    className={`commander-flow-thread-step is-${step.status}`}
                  >
                    <SpeakerMark speaker={step.actor} size="sm" state={step.status === "live" ? "running" : "idle"} />
                    <SpeakerName speaker={step.actor} avatarTone />
                    {step.target ? (
                      <>
                        <span className="commander-flow-mini-sep" aria-hidden="true">→</span>
                        <SpeakerName speaker={step.target} avatarTone />
                      </>
                    ) : null}
                    <span className="commander-flow-thread-step-text">{step.summary}</span>
                    {step.meta ? <span className="commander-flow-ribbon-meta">{step.meta}</span> : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

function FlowErrorCard({
  error,
  language,
}: {
  readonly error: FlowErrorItem;
  readonly language: ConsoleLocale | undefined;
}) {
  const isWarn = error.severity === "warn";
  const timeText = error.at !== null
    ? new Date(error.at).toLocaleTimeString(language === "ko" ? "ko-KR" : "en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
    : "";

  return (
    <div className={`commander-flow-alert${isWarn ? " is-warn" : ""}`} role="alert" data-flow-error={error.code}>
      <div className="commander-flow-alert-head">
        <span className="commander-flow-alert-title">
          <span aria-hidden="true">{isWarn ? "▲" : "●"}</span>
          <span>{error.title}</span>
        </span>
        {timeText ? (
          <span className="commander-flow-alert-code">{timeText}</span>
        ) : null}
      </div>
      <div className="commander-flow-alert-detail">{error.detail}</div>
      {error.code === CHROME_DISCONNECTED_CODE ? <FleetChromeRecoveryAction language={language === "ko" ? "ko" : "en"} /> : null}
    </div>
  );
}

function formatRecoveredTimeRange(incidents: readonly FlowRecoveredIncident[], language: ConsoleLocale | undefined): string {
  const times = incidents
    .flatMap((item) => [item.at, item.endAt])
    .filter((value): value is number => value !== null && Number.isFinite(value));
  if (times.length === 0) return "";
  const first = formatStageClock(Math.min(...times), language);
  const last = formatStageClock(Math.max(...times), language);
  return first && last && first !== last ? `${first}–${last}` : (first || last);
}

function renderRecordToggle(stageKey: string, open: boolean, toggleLabel: string, onToggle: () => void) {
  return (
    <button
      type="button"
      className="commander-flow-record-btn"
      data-flow-record-toggle={stageKey}
      aria-expanded={open}
      onClick={onToggle}
    >
      <span>{toggleLabel}</span>
      <ChevronGlyph direction={open ? "up" : "down"} />
    </button>
  );
}

function FlowRecoveredStage({
  stageKey,
  incidents,
  open,
  isActiveWaypoint,
  language,
  onToggle,
}: {
  readonly stageKey: string;
  readonly incidents: readonly FlowRecoveredIncident[];
  readonly open: boolean;
  readonly isActiveWaypoint: boolean;
  readonly language: ConsoleLocale | undefined;
  readonly onToggle: () => void;
}) {
  const t = getGroupT(language);
  const single = incidents.length === 1 ? incidents[0]! : null;
  const allDelivery = incidents.every((item) => item.kind === "delivery");
  const title = single
    ? single.title
    : allDelivery
      ? t("group.flow.recovered.deliveryMany", { count: incidents.length })
      : t("group.flow.recovered.stageMany", { count: incidents.length });
  const timeRange = formatRecoveredTimeRange(incidents, language);
  const toggleLabel = open ? t("group.flow.recovered.collapse") : t("group.flow.recovered.expand");
  const previewText = single
    ? [
        single.speakers.length > 3
          ? t("group.flow.recovered.moreActors", {
              names: single.speakers.slice(0, 3).map((speaker) => speaker.name).join(" · "),
              count: single.speakers.length - 3,
            })
          : single.speakers.length > 1
            ? single.speakers.map((speaker) => speaker.name).join(" · ")
            : "",
        single.detail,
        single.recoveryNote,
      ].filter(Boolean).join(" · ")
    : incidents.map((item) => item.title).join(" · ");

  return (
    <div
      className={`commander-flow-stage is-recovered${isActiveWaypoint ? " is-active" : ""}`}
      data-flow-stage="recovered"
    >
      <div className="commander-flow-waypoint-rail">
        <button
          type="button"
          className="commander-flow-waypoint-dot is-interactive is-recovered"
          data-flow-waypoint-anchor="recovered"
          data-flow-waypoint-active={isActiveWaypoint ? "true" : undefined}
          aria-expanded={open}
          aria-label={`${title} · ${toggleLabel}`}
          onClick={onToggle}
        >
          <span className="commander-flow-waypoint-core" aria-hidden="true" />
        </button>
      </div>

      <div className="commander-flow-stage-content">
        <div className="commander-flow-stage-head">
          <button
            type="button"
            className="commander-flow-stage-title-btn is-recovered"
            aria-expanded={open}
            onClick={onToggle}
          >
            {title}
          </button>
          {timeRange ? <span className="commander-flow-stage-meta">{timeRange}</span> : null}
          {renderRecordToggle(stageKey, open, toggleLabel, onToggle)}
        </div>

        {open ? (
          <div className="commander-flow-reports-grid" data-flow-record-body={stageKey}>
            {incidents.map((item) => {
              const clock = item.at !== null
                ? new Date(item.at).toLocaleTimeString(language === "ko" ? "ko-KR" : "en-US", {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    hour12: false,
                  })
                : "";
              return (
                <div key={item.id} className="commander-flow-report-card is-recovered" data-flow-recovered={item.code}>
                  <div className="commander-flow-report-head">
                    <span className="commander-flow-recovered-title">{item.title}</span>
                    {clock ? <span className="commander-flow-stage-meta">{clock}</span> : null}
                  </div>
                  <div className="commander-flow-report-body">{item.detail}</div>
                  {item.speakers.length > 1 ? (
                    <div className="commander-flow-recovered-actors">
                      {item.speakers.map((speaker) => speaker.name).join(" · ")}
                    </div>
                  ) : null}
                  {item.recoveryNote ? (
                    <div className="commander-flow-recovered-note">{item.recoveryNote}</div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : previewText ? (
          <p className="commander-flow-reports-preview">{previewText}</p>
        ) : null}
      </div>
    </div>
  );
}

/** 사람 말고 상대가 둘 이상이면 말풍선 옆 아바타를 세우고, 혼자(구성원 없는 지휘관)이면 사령관 1:1 채팅처럼 이름만 둔다. */
function showsSpeakerMarks(participants: readonly ConversationParticipant[]): boolean {
  let agents = 0;
  for (const participant of participants) {
    if (participant.speaker.kind === "human") continue;
    agents += 1;
    if (agents > 1) return true;
  }
  return false;
}

function FlowBranchReportsStage({
  stageKey,
  reports,
  open,
  isActiveWaypoint,
  loopStatus,
  language,
  onToggle,
}: {
  readonly stageKey: string;
  readonly reports: readonly FlowBranchReport[];
  readonly open: boolean;
  readonly isActiveWaypoint: boolean;
  readonly loopStatus: FlowLoop["status"];
  readonly language: ConsoleLocale | undefined;
  readonly onToggle: () => void;
}) {
  const t = getGroupT(language);
  const title = reports.length === 1
    ? t("group.flow.stage.reportOne")
    : t("group.flow.stage.reports", { count: reports.length });
  const toggleLabel = open ? t("group.flow.reports.collapse") : t("group.flow.reports.expand");
  const dotStatus = isActiveWaypoint ? loopStatus : "done";

  return (
    <div
      className={`commander-flow-stage is-reports${isActiveWaypoint ? " is-active" : ""}`}
      data-flow-stage="reports"
    >
      <div className="commander-flow-waypoint-rail">
        <button
          type="button"
          className={`commander-flow-waypoint-dot is-interactive is-${dotStatus}`}
          data-flow-waypoint-anchor="reports"
          data-flow-waypoint-active={isActiveWaypoint ? "true" : undefined}
          aria-expanded={open}
          aria-label={`${title} · ${toggleLabel}`}
          onClick={onToggle}
        >
          <span className="commander-flow-waypoint-core" aria-hidden="true" />
        </button>
      </div>

      <div className="commander-flow-stage-content">
        <div className="commander-flow-stage-head">
          <button
            type="button"
            className="commander-flow-stage-title-btn"
            aria-expanded={open}
            onClick={onToggle}
          >
            {title}
          </button>
          <span className="commander-flow-stage-actors">
            {reports.map((rep) => rep.speaker.name).join(" · ")}
          </span>
          {renderRecordToggle(stageKey, open, toggleLabel, onToggle)}
        </div>

        {open ? (
          <div className="commander-flow-reports-grid" data-flow-record-body={stageKey}>
            {reports.map((rep) => {
              return (
                <div key={rep.id} className={`commander-flow-report-card is-${rep.status}`}>
                  <div className="commander-flow-report-head">
                    <span className="commander-flow-report-who">
                      <SpeakerMark speaker={rep.speaker} size="sm" state={rep.status === "live" ? "running" : "idle"} />
                        <SpeakerName speaker={rep.speaker} className="commander-flow-stage-speaker" avatarTone />
                    </span>
                    <span className="commander-flow-stage-meta">{rep.meta}</span>
                  </div>
                  <div className="commander-flow-report-body">{rep.body}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="commander-flow-reports-preview">
            {reports.map((rep) => `${rep.speaker.name}: ${rep.summary}`).join(" · ")}
          </p>
        )}
      </div>
    </div>
  );
}

function FlowStageMessage({
  entry,
  stageKind,
  recordKey,
  stageLabel,
  variant,
  isActiveWaypoint,
  loopStatus,
  foldable,
  folded,
  onToggleFold,
  showMark,
  language,
  onOpenUISend,
  onOpenUIDraft,
}: {
  readonly entry: FlowMessageEntry;
  readonly stageKind: "note" | "outcome";
  readonly recordKey: string;
  readonly stageLabel: string;
  readonly variant: "canvas" | "thread";
  readonly isActiveWaypoint: boolean;
  readonly loopStatus: FlowLoop["status"];
  readonly foldable: boolean;
  readonly folded: boolean;
  readonly onToggleFold: () => void;
  readonly showMark: boolean;
  readonly language: ConsoleLocale | undefined;
  readonly onOpenUISend?: (reply: string, speaker: ConversationSpeaker) => void;
  readonly onOpenUIDraft?: (draft: string, speaker: ConversationSpeaker) => void;
}) {
  const t = getGroupT(language);
  const speaker = entry.speaker;
  const openui = speaker.kind === "commander" || speaker.kind === "commodore";
  const reply = React.useMemo(() => (onOpenUISend ? (text: string) => onOpenUISend(text, speaker) : undefined), [onOpenUISend, speaker]);
  const draft = React.useMemo(() => (onOpenUIDraft ? (text: string) => onOpenUIDraft(text, speaker) : undefined), [onOpenUIDraft, speaker]);
  const rowTone = speakerTone(speaker);
  const clock = formatStageClock(entry.at, language);
  const dotStatus = entry.streaming ? "live" : (isActiveWaypoint ? loopStatus : "done");
  const toggleLabel = folded ? t("group.flow.record.expand") : t("group.flow.record.collapse");

  const nameEl = (
    <SpeakerName speaker={speaker} className="commander-flow-stage-speaker" avatarTone />
  );

  const dotGlyph = stageKind === "outcome" && !entry.streaming && dotStatus === "done"
    ? <span className="commander-flow-waypoint-check" aria-hidden="true">✓</span>
    : <span className="commander-flow-waypoint-core" aria-hidden="true" />;

  return (
    <div
      className={`commander-flow-stage is-${stageKind}${variant === "thread" ? " is-thread" : ""}${isActiveWaypoint ? " is-active" : ""}`}
      data-flow-stage={stageKind}
      data-entry-id={entry.id}
      data-speaker-tone={rowTone ?? undefined}
      style={speakerNameStyle(rowTone)}
    >
      {variant === "canvas" ? (
        <div className="commander-flow-waypoint-rail">
          {foldable ? (
            <button
              type="button"
              className={`commander-flow-waypoint-dot is-interactive is-${dotStatus}`}
              data-flow-waypoint-anchor={stageKind}
              data-flow-waypoint-active={isActiveWaypoint ? "true" : undefined}
              aria-expanded={!folded}
              aria-label={`${speaker.name} ${stageLabel} · ${toggleLabel}`}
              onClick={onToggleFold}
            >
              {dotGlyph}
            </button>
          ) : (
            <span
              className={`commander-flow-waypoint-dot is-${dotStatus}`}
              data-flow-waypoint-anchor={stageKind}
              data-flow-waypoint-active={isActiveWaypoint ? "true" : undefined}
              aria-hidden="true"
            >
              {dotGlyph}
            </span>
          )}
        </div>
      ) : null}

      <div className="commander-flow-stage-content">
        <div className="commander-flow-stage-head">
          <span className="commander-flow-stage-who">
            {showMark ? (
              <SpeakerMark speaker={speaker} size="sm" state={entry.streaming ? "running" : "idle"} acting={entry.streaming} />
            ) : null}
            {nameEl}
          </span>
          <span className={`commander-flow-stage-kind${entry.streaming ? " is-live" : ""}`}>
            {entry.streaming ? t("group.streaming") : stageLabel}
          </span>
          {clock ? <span className="commander-flow-stage-meta">{clock}</span> : null}
          {foldable ? renderRecordToggle(recordKey, !folded, toggleLabel, onToggleFold) : null}
        </div>

        <div
          className={`commander-flow-stage-body${folded ? " is-folded" : ""}`}
          tabIndex={stageKind === "outcome" ? -1 : undefined}
          data-flow-record-body={recordKey}
          data-flow-record-folded={folded ? "true" : "false"}
        >
          {entry.attachments?.length ? <ChatDispatchAttachments attachments={entry.attachments} language={language ?? "en"} /> : null}
          {entry.text.trim().length === 0
            ? (entry.streaming ? <span className="group-chat-writing agent-chat-live-text">{t("group.streaming")}<LiveSweep /></span> : null)
            : (
              <StreamedMarkdown
                text={entry.text}
                streaming={entry.streaming}
                preserveStreamingDom
                className="agent-chat-answer-body markdown-body group-chat-md commander-flow-md"
                language={language}
                siteLinks
                openui={openui}
                {...(openui && reply ? { onOpenUISend: reply } : {})}
                {...(openui && draft ? { onOpenUIDraft: draft } : {})}
              />
            )}
          {entry.readMedia?.length ? <ReadMedia entry={entry} language={language ?? "en"} /> : null}
        </div>
      </div>
    </div>
  );
}
