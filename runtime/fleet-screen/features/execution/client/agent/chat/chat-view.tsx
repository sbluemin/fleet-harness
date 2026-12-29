import * as React from "react";
import { MenuCheckGlyph, ChevronGlyph } from "@fleet-console/ui/react";
import { readObjectiveLaunch } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { UseRequestCards } from "../use-request-card.js";
import { ChatDispatchAttachments } from "./chat-dispatch-attachments.js";
import { ChatReferenceText } from "./chat-reference.js";
import { useCodeBlockCopy } from "./code-block-copy.js";
import type { ObjectiveRenderContext } from "../../../shared/client-contract.js";
import { HistoryBand, useHistoryReveal } from "../../components/history-band.js";
import { BrowserActivityLines } from "../../../../browser/client/browser-activity.js";

import { getT } from "../i18n/index.js";
import { useViewMode } from "../../../../../core/client/src/integration/view-mode-store.js";
import { MobileGlyph, useMobileSurface } from "../mobile-surface.js";
import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { useAvatarAccent } from "../../../../commodore/client/avatars/avatar-accent.js";
import { messageAgentSession, readAgentChatJobDetail, stopAgentChatJob } from "../api.js";
import { getComposerDraft } from "../../objective-view-state.js";
import { StreamedMarkdown } from "../streamed-markdown.js";
import { AgentGlyph } from "../agent-glyphs.js";
import { OriginMark, originExcerpt, type AgentChatPluginOrigin } from "./origin-mark.js";
import { useAgentChatStream, type AgentChatViewState } from "./chat-store.js";
import {
  agentChatCliFailure,
  agentChatMcpCall,
  agentChatToolFamily,
  openAgentChatJobs,
  splitAgentChatTurn,
  isPendingCompaction,
  type AgentChatAsk,
  type AgentChatAttachment,
  type AgentChatChange,
  type AgentChatContext,
  type AgentChatCoordinatePair,
  type AgentChatJob,
  type AgentChatJobDetail,
  type AgentChatJobKind,
  type AgentChatQuestion,
  type AgentChatTurn,
  type AgentChatTurnItem,
  chatOriginLabel,
  isPersonQueueEntry,
  rosterSenderLabel,
  type AgentChatQueueEntry,
} from "./chat-events.js";
import type { ClientModelsCapability } from "../../../../models/shared/model-ports.js";
import { readAgentChatSessionCoordinates, type AgentChatSessionCoordinates } from "./session-coordinates.js";
import { CoordinateFace, SessionCoordinateMenu, type CoordinateMenuOpenRequest, type CoordinateMenuStage } from "./coordinate-menu.js";
import { AgentChatComposer, type AgentChatQueueCancelOutcome } from "./composer.js";
import { SentBubbleContext, useSentBubble } from "../../composer-primitives/sent-bubble.js";
import { CliFailureCard } from "../../../../commodore/client/commodore-cli-status.js";
import { getT as getCommodoreT } from "../../../../commodore/client/i18n/index.js";
import { isGroupConversationRoot, subscribeGroupClusters } from "./group-timeline-store.js";
import { LiveSpeakerMark, SpeakerMark, SpeakerName } from "./group/speaker-mark.js";
import { getGroupT } from "./group/group-chat-i18n.js";
import { getState as getConsoleState, subscribe as subscribeConsoleState } from "../../../../../core/client/src/integration/store.js";
import { useOptionalActiveServerStore } from "../../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import { getServerScrollMemory, restoreElementScrollSnapshot, type ScrollSnapshot } from "../../../../../core/client/src/runtime/scroll-memory.js";
import type { ConversationSpeaker } from "../../../shared/conversation/types.js";
import "@fleet-console/markdown/styles.css";
import "./chat.css";
import "./chat-pending.css";

/**
 * 이전 대화를 펼쳤을 때 위로 내미는 꼬리의 높이.
 *
 * 펼치기가 자리를 지키면 화면이 한 픽셀도 움직이지 않고, 그러면 눌렸는지 알 수 없다. 이 값만큼만
 * 덜 지켜서 직전 답의 마지막 줄이 현재 문답 위로 넘어오게 한다 — "위에 생겼다"를 말하는 최소치다.
 * 바닥을 따라가는 중에는 0이다: 그때 자리를 지킨다는 것은 바닥에 머무는 것이고, 꼬리를 내밀면
 * 팔로우가 곧바로 되돌려 깜빡임만 남는다.
 */
const HISTORY_PEEK_PX = 56;
const MOBILE_TIME_BREAK_GAP_MS = 5 * 60_000;
const MOBILE_TIME_FORMATS = {
  en: new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "2-digit", minute: "2-digit" }),
};
const MOBILE_DATE_FORMATS = {
  en: new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }),
  ko: new Intl.DateTimeFormat("ko", { month: "long", day: "numeric" }),
};

function chatTurnTimestamp(turn: AgentChatTurn): number | null {
  return turn.dispatch?.at ?? turn.startedAt ?? null;
}

function shouldShowMobileTimeBreak(turn: AgentChatTurn, previous: AgentChatTurn | undefined): boolean {
  const at = chatTurnTimestamp(turn);
  if (at === null) return false;
  if (!previous) return true;
  const prevAt = chatTurnTimestamp(previous);
  if (prevAt === null) return true;
  return at - prevAt > MOBILE_TIME_BREAK_GAP_MS || new Date(at).toDateString() !== new Date(prevAt).toDateString();
}

function formatMobileTimeBreak(at: number, now: number, language: "en" | "ko"): string {
  const time = MOBILE_TIME_FORMATS[language].format(new Date(at));
  const atDay = new Date(at).toDateString();
  if (atDay === new Date(now).toDateString()) return time;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const t = getGroupT(language);
  if (atDay === yesterday.toDateString()) return t("group.time.yesterday", { time });
  return t("group.time.dated", { date: MOBILE_DATE_FORMATS[language].format(new Date(at)), time });
}

/**
 * Chat Mode의 Objective 본문 — 지휘 로그.
 *
 * 지시는 패널 하단의 귀속 컴포저에서 쓴다(execution composer primitives 블록의 축약 조립 — 쉬는 한 줄로
 * 물러나 있다가 인터랙션에만 펼쳐진다). 새 세션 멘션 전달은 여전히 살아 있는 별도
 * 경로다. 모델이 멈춰 서서 물으면 그 자리에 카드가 서고, 카드 안에서 답한다 — 카드의 입력은
 * 새 턴을 만들지 않고 지금 그 질문에만 살며, 답하면 사라진다.
 *
 * 구성원 모드 — `parentObjectiveId`가 있으면 Objectives 구성원이다. 그때는 입력 틀·예약
 * 목록·이미지 투입구를 빼고 바닥 줄(좌표 · 선반 · 문맥 계기 · 중지 · 채팅 폭)만 남긴다.
 */
export function AgentChatView({
  context,
  models,
}: {
  readonly context: ObjectiveRenderContext;
  readonly models?: ClientModelsCapability;
}) {
  const t = getT(context.language ?? "en");
  const live = context.bodyLive !== false;
  const state = useAgentChatStream(context.objectiveId, live);
  // 재접속 스냅숏은 로그를 비운 뒤 턴을 도착하는 대로 다시 쌓는다. 그 사이에는 직전 화면을 그대로 두고 끝난 순간
  // 한 번에 바꾼다 — 쌓이는 턴마다 바닥을 따라가며 맨 위부터 훑어 내려가는 모습이 보이지 않게. 판단(스크롤·도착 셈·
  // 실행 중 여부)은 계속 state.turns를 본다. 화면에 그리는 목록만 이것이다.
  const shownTurnsRef = React.useRef(state.turns);
  if (!state.snapshotting) shownTurnsRef.current = state.turns;
  const turns = shownTurnsRef.current;
  const isMember = typeof context.objectiveRecord.parentObjectiveId === "string" && context.objectiveRecord.parentObjectiveId.length > 0;
  // 생성형 UI(OpenUI 펜스)는 목표의 지휘관 답에서만 그린다 — 그룹 대화 말풍선과 같은 말이 지휘관 채팅에서 다르게 보이지
  // 않게. 구성원(하위 Objective)과 일반 Objective 채팅은 목표 대화의 뿌리가 아니므로 코드 블록 그대로다.
  const objectiveCommander = useObjectiveCommander(context.objectiveId) && !isMember;
  const activeServer = useOptionalActiveServerStore();
  // 답 단추(OpenUI)는 사람이 누를 때 이 Objective의 기존 메시지 API로 보낸다. 입력창 초안은 건드리지 않는다.
  const objectiveId = context.objectiveId;
  const scrollKey = `agent-chat:${objectiveId}`;
  const sendOpenUI = React.useCallback((text: string) => { void messageAgentSession(objectiveId, text, undefined, undefined, activeServer ?? getActiveServer()).catch(() => {}); }, [objectiveId, activeServer]);
  const draftOpenUI = React.useCallback((text: string) => { getComposerDraft(objectiveId, activeServer ?? undefined).setText(text); }, [objectiveId, activeServer]);
  const openUISend = objectiveCommander ? sendOpenUI : undefined;
  const openUIDraft = objectiveCommander ? draftOpenUI : undefined;
  // 대화 중심 화면의 1:1 대화 — 목표가 아닌 일반 채팅은 그룹 대화와 같은 문법(말풍선·캡슐 입력)으로 선다(지휘관은 구성원이
  // 없어도 그룹 대화가 선다). 기능(도구 단계·생각·변경·첨부·예약·모델·중지)은 이 본문이 그대로 진다 — 바뀌는 것은 모양뿐이다.
  const inMobileSurface = useMobileSurface();
  const viewMode = useViewMode();
  const mobileSurface = inMobileSurface || viewMode.effective === "mobile";
  const conversationStyle = !isMember;
  const accent = useAvatarAccent(mobileSurface && conversationStyle ? objectiveRecordAvatarKey(context.objectiveId) : null);
  const wholeThread = mobileSurface && conversationStyle;
  const speaker = useMobileConversationSpeaker(context.objectiveId, context.language ?? "en", wholeThread);
  // 현재 작업 여부의 권위는 호스트가 쥔 런타임 축 하나다 — 이 뷰가 따로 축을 주장하면 열려 있는
  // 동안만 정직해지고, 패널을 닫는 순간 사이드바가 다시 휴면으로 돌아간다. 축이 degraded면 호스트가
  // null 을 건네므로 진행 중이라고 주장하지 않는다(그 사실은 전역 배너가 말한다).
  const runtime = context.runtimeState;
  const working = runtime?.lifecycle === "live" && runtime.activity === "running";
  // 터미널로 넘어가는 문은 캡션에 서고, 그 시도가 왜 막혔는지는 이 면이 말한다 — 버튼과 문장이
  // 서로 다른 트리에 살므로 사실은 저장소를 거쳐 온다.
  const [stopping, setStopping] = React.useState(false);
  const [stopFailed, setStopFailed] = React.useState(false);
  // 바닥을 따라가는 중인지 — 칩 가시성의 권위. ref 와 같은 값이지만, 스크롤이 바꾼 뒤에는
  // 그려져야 하므로 state 로도 둔다.
  const [following, setFollowing] = React.useState(true);
  // 자리를 세운 뒤 새로 열린 턴 수. 스트리밍 델타를 세면 답 한 건이 수십 건으로 부풀므로,
  // 사용자 지시와 그 응답을 함께 담는 턴의 탄생만 센다.
  const [unseenTurns, setUnseenTurns] = React.useState(0);
  const [answerAnnouncement, setAnswerAnnouncement] = React.useState("");
  const { onClick: onCodeCopyClick, announcement: codeCopyAnnouncement } = useCodeBlockCopy(t);
  // 두 번째 목적지는 대화 **위로** 떠오른다. 탭 교체는 대화를 통째로 숨겼고, 나란히 선 스플릿은
  // 열 때마다 로그의 절반을 가져갔다 — 시트는 대화의 아래쪽을 잠시 덮을 뿐 밀어내지 않고,
  // 접으면 로그와 컴포저는 처음 그 자리다. 여는 것이 레이아웃 사건이 아니어야 닫는 것도 가볍다.
  const [workOpen, setWorkOpen] = React.useState(false);
  // 로그는 마지막 문답만 보여 준다. 앞선 턴은 상단 밴드 뒤에 접혀 있고, 누르거나 맨 위에서
  // 위로 한 번 더 굴리면 펼쳐진다. 새 턴이 서면(팔로우 중일 때) 다시 접힌다.
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [openJobId, setOpenJobId] = React.useState<string | null>(null);
  /** 시트가 대화를 얼마나 덮는가. 이 패널이 사는 동안만 기억한다 — 영속 선호가 아니다. */
  const [workTall, setWorkTall] = React.useState(false);
  // 선반의 문. Esc로 접었을 때 초점이 돌아가는 자리다 — 문을 누르지 않고 닫았어도 다음 Tab이
  // 문 다음에서 이어져야 하고, 그 문은 언제나 같은 자리에 서 있다.
  const ledgeToggleRef = React.useRef<HTMLButtonElement>(null);
  const workSheetRef = React.useRef<HTMLElement>(null);
  /** 이 패널의 뿌리 — 어떤 키가 이 패널 안에서 났는지 가리는 좌표다. */
  const panelRef = React.useRef<HTMLElement>(null);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    const panel = panelRef.current;
    if (!mobileSurface || !body || !panel) return;
    let frame: number | null = null;
    let written: string | null = null;
    const write = () => {
      frame = null;
      const parentBottom = body.parentElement?.getBoundingClientRect().bottom ?? 0;
      const height = parentBottom - body.getBoundingClientRect().bottom;
      const value = `${Math.max(0, Math.ceil(height))}px`;
      if (value === written) return;
      written = value;
      panel.style.setProperty("--m-dock-h", value);
    };
    write();
    if (typeof ResizeObserver === "undefined") {
      return () => { panel.style.removeProperty("--m-dock-h"); };
    }
    const observer = new ResizeObserver(() => {
      if (frame === null) frame = requestAnimationFrame(write);
    });
    observer.observe(body);
    if (body.parentElement) observer.observe(body.parentElement);
    if (body.nextElementSibling instanceof HTMLElement) observer.observe(body.nextElementSibling);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      panel.style.removeProperty("--m-dock-h");
    };
  }, [mobileSurface]);
  const logRef = React.useRef<HTMLDivElement>(null);
  // 로그의 실제 스크롤바 거터를 재서 컴포저 여백에 얹는다 — 클래식 스크롤바(양쪽 예약)와
  // 겹침 스크롤바(0)를 환경마다 다르게 맞춘다. both-edges가 대칭이라 한쪽 몫은 차이의 절반이다.
  // CSS 기본값 10px에서 시작해 첫 측정으로 교정한다. stable 예약이라 오버플로우 유무와 무관하게
  // 같은 값이 나오므로, 로그 크기 변화를 보는 관찰자 하나로 충분하다.
  React.useLayoutEffect(() => {
    const log = logRef.current;
    const panel = panelRef.current;
    if (!log || !panel) return;
    const write = () => {
      const gutterMode = typeof getComputedStyle === "function" ? getComputedStyle(log).scrollbarGutter ?? "" : "";
      const bothEdges = gutterMode === "" || gutterMode.includes("both-edges");
      const gutter = bothEdges ? Math.max(0, (log.offsetWidth - log.clientWidth) / 2) : 0;
      panel.style.setProperty("--agent-chat-gutter", `${gutter}px`);
    };
    write();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(write);
    observer.observe(log);
    return () => observer.disconnect();
  }, []);
  // 팔로우는 두 축이다. 바닥을 따라가는 중이면 스트림이 자랄 때마다 바닥으로 간다. 자리를
  // 세우면 그 자리의 scrollTop 을 지킨다 — 예전에 쓰던 "바닥까지의 거리"는 패널 리사이즈에만
  // 쓴다. 스트림 성장에 거리를 고정하면 읽던 줄이 밑으로 끌려간다.
  const nearBottomRef = React.useRef(true);
  const bottomDistanceRef = React.useRef<number | null>(null);
  const scrollBindingId = activeServer ? `${activeServer.id}\0${scrollKey}` : null;
  const appliedScrollBindingRef = React.useRef<string | null>(null);
  const pendingScrollRestoreRef = React.useRef<ScrollSnapshot | null>(null);
  const scrollReadyRef = React.useRef(false);
  scrollReadyRef.current = !state.snapshotting && !state.replaying && turns.length > 0;
  // 프로그램적 복원이 낳은 scroll 이벤트는 사용자 의도가 아니다. 이것을 걸러내지 않으면 복원 자체가
  // 팔로우 상태를 뒤집어, 한 번 튄 스크롤이 영영 바닥으로 돌아오지 못한다.
  const suppressScrollRef = React.useRef(0);
  const previousTurnCountRef = React.useRef(state.turns.length);
  // 재접속 직전 서버 누적 좌표. 저널 상한으로 화면의 과거 턴이 잘려도 이 값은 역행하지 않는다.
  const snapshotTurnBaselineRef = React.useRef<number | null>(state.snapshotting ? state.observedTurns : null);
  const previousReadyAnswersRef = React.useRef(0);

  // 아직 아무 턴도 오가지 않은 세션. 재생 중이거나 연결 전에는 판단을 미룬다 — 그때의 "비어
  // 있음"은 아직 모른다는 뜻이고, 그것을 초대로 읽으면 과거가 있는 세션에도 초대가 잠깐 스친다.
  const blockedError = state.errorCode === "chat_transcript_missing";
  const cliFailure = agentChatCliFailure(state.errorCode);
  const awaitingFirstTurn = state.turns.length === 0 && !state.replaying && state.connection === "open" && !blockedError;
  // C2 원인 카드 「다시 보내기」는 마지막 턴에 사람이 보낸 지시를 같은 길로 한 번 더 보낸다 — 새 턴이 서고, 지난 턴은
  // 기록에 남는다. 그룹 대화를 거쳐 온 사람 말(plugin origin + humanInput, 사령관 제외)도 사람 발화다.
  const lastDispatch = state.turns[state.turns.length - 1]?.dispatch;
  const isHumanDispatch = lastDispatch !== undefined && lastDispatch !== null && (
    !lastDispatch.by
    || (lastDispatch.by.kind === "plugin" && lastDispatch.by.humanInput !== undefined && lastDispatch.by.humanInput.author !== "commodore")
  );
  const retryText = isHumanDispatch && lastDispatch.text.trim().length > 0 ? lastDispatch.text : null;
  const retry = React.useCallback(() => {
    if (retryText === null) return;
    void messageAgentSession(context.objectiveId, retryText, undefined, undefined, activeServer ?? getActiveServer()).catch(() => undefined);
  }, [context.objectiveId, retryText, activeServer]);

  // 델타가 흐르는 동안에도 바닥 추적이 이어지도록 draft 길이를 스크롤 신호에 합산한다.
  const scrollSignal = state.turns.reduce(
    (count, turn) => count + turn.items.length + (turn.dispatch ? 1 : 0) + turn.draft.length,
    0,
  ) + state.queue.reduce((count, entry) => count + entry.text.length, 0);
  const rememberPosition = React.useCallback((log: HTMLElement, arrived = false) => {
    // 크기를 잃은 순간(패널이 접혔거나 아직 배치 전)의 값으로는 의도를 읽을 수 없다.
    if (log.clientHeight === 0) return;
    pendingScrollRestoreRef.current = null;
    const distance = log.scrollHeight - log.scrollTop - log.clientHeight;
    const atBottom = arrived || distance < 80;
    nearBottomRef.current = atBottom;
    bottomDistanceRef.current = atBottom ? null : distance;
    setFollowing(atBottom);
    if (atBottom) setUnseenTurns(0);
    if (activeServer && (arrived || log.scrollHeight > log.clientHeight || log.scrollTop > 0)) {
      getServerScrollMemory(activeServer).save(scrollKey, {
        scrollTop: Math.max(0, log.scrollTop),
        following: atBottom,
        bottomDistance: atBottom ? 0 : Math.max(0, distance),
      });
    }
  }, [activeServer, scrollKey]);
  const { begin, active: sendingBubble } = useSentBubble({
    scope: live && !isMember ? scrollBindingId ?? scrollKey : null,
    logRef,
    findBubble: (log, id) => log.querySelector<HTMLElement>(`[data-agent-queue-id="${CSS.escape(id)}"]`),
    onStart: () => {
      pendingScrollRestoreRef.current = null;
      setFollowing(true);
    },
    onFinish: rememberPosition,
  });
  const applyScrollTop = React.useCallback((next: number) => {
    const log = logRef.current;
    if (!log || sendingBubble.current) return;
    // Work 탭이 서 있는 동안 로그는 숨어 있다(높이 0). 그 크기로 계산한 좌표를 쓰면 복귀했을 때
    // 맨 위를 가리키게 된다 — 크기를 잃은 순간의 값으로는 의도를 읽을 수 없다는, handleScroll과
    // 성장 효과가 이미 지키는 같은 규율을 유일한 쓰기 지점에서도 지킨다.
    if (log.clientHeight === 0) return;
    if (log.scrollTop === next) return;
    suppressScrollRef.current += 1;
    log.scrollTop = next;
    requestAnimationFrame(() => {
      suppressScrollRef.current = Math.max(0, suppressScrollRef.current - 1);
    });
  }, [sendingBubble]);

  const restoreFollow = React.useCallback(() => {
    const log = logRef.current;
    if (!log || !nearBottomRef.current) return;
    applyScrollTop(log.scrollHeight);
  }, [applyScrollTop]);

  const restorePlace = React.useCallback(() => {
    const log = logRef.current;
    if (!log || nearBottomRef.current) return;
    applyScrollTop(Math.max(0, log.scrollHeight - log.clientHeight - (bottomDistanceRef.current ?? 0)));
  }, [applyScrollTop]);

  // 패널 리사이즈 전용 — 팔로우면 바닥, 언핀이면 기억해 둔 바닥 거리.
  const restoreAnchor = React.useCallback(() => {
    if (nearBottomRef.current) restoreFollow();
    else restorePlace();
  }, [restoreFollow, restorePlace]);

  const tryApplyPendingScrollRestore = React.useCallback((): boolean => {
    const pending = pendingScrollRestoreRef.current;
    const log = logRef.current;
    if (!pending || !log || log.clientHeight === 0 || !scrollReadyRef.current) return false;
    if (pending.following) {
      nearBottomRef.current = true;
      bottomDistanceRef.current = null;
      setFollowing(true);
      applyScrollTop(log.scrollHeight);
      pendingScrollRestoreRef.current = null;
      return true;
    }
    const maxScroll = Math.max(0, log.scrollHeight - log.clientHeight);
    const targetTop = Math.min(maxScroll, Math.max(0, pending.scrollTop));
    nearBottomRef.current = false;
    bottomDistanceRef.current = Math.max(0, maxScroll - targetTop);
    setFollowing(false);
    suppressScrollRef.current += 1;
    restoreElementScrollSnapshot(log, pending);
    requestAnimationFrame(() => {
      suppressScrollRef.current = Math.max(0, suppressScrollRef.current - 1);
    });
    if (maxScroll >= pending.scrollTop || pending.scrollTop === 0) {
      pendingScrollRestoreRef.current = null;
    }
    return true;
  }, [applyScrollTop]);

  // 서버 전환 복귀 시 저장된 스크롤 위치(`core:scroll-memory`)를 첫 페인트 전에 복원한다.
  React.useLayoutEffect(() => {
    if (appliedScrollBindingRef.current !== scrollBindingId) {
      appliedScrollBindingRef.current = scrollBindingId;
      const saved = activeServer ? getServerScrollMemory(activeServer).read(scrollKey) : null;
      if (saved) {
        pendingScrollRestoreRef.current = saved;
        nearBottomRef.current = saved.following;
        bottomDistanceRef.current = saved.following ? null : saved.bottomDistance;
        setFollowing(saved.following);
      } else {
        pendingScrollRestoreRef.current = null;
        nearBottomRef.current = true;
        bottomDistanceRef.current = null;
        setFollowing(true);
      }
    }
    tryApplyPendingScrollRestore();
  }, [activeServer, scrollKey, scrollBindingId, state.snapshotting, state.replaying, turns.length, tryApplyPendingScrollRestore]);

  // 스트림 성장은 팔로우일 때만 바닥으로 간다. 언핀이면 scrollTop 을 그대로 둔다.
  // 다만 그때의 바닥 거리를 갱신하지 않으면, 이후 리사이즈가 성장 전 거리로
  // restorePlace 를 돌려 읽던 줄을 꼬리 쪽으로 끌어올린다.
  const followContentGrowth = React.useCallback(() => {
    if (tryApplyPendingScrollRestore()) return;
    restoreFollow();
    const log = logRef.current;
    if (!log || nearBottomRef.current || log.clientHeight === 0) return;
    bottomDistanceRef.current = Math.max(0, log.scrollHeight - log.scrollTop - log.clientHeight);
  }, [restoreFollow, tryApplyPendingScrollRestore]);
  React.useLayoutEffect(followContentGrowth, [followContentGrowth, scrollSignal, working, state.turns.length]);

  // 마크다운은 델타를 받은 뒤 따로 그려지므로, 상태 신호가 아니라 실제 내용 높이도 따른다.
  // 펼친 역사는 display: contents라 상자 높이가 없다 — 그 자식도 관찰하되 로그의 resize와는 구분한다.
  React.useEffect(() => {
    const log = logRef.current;
    if (!log || typeof ResizeObserver === "undefined") return;
    let width = log.clientWidth;
    let height = log.clientHeight;
    const observer = new ResizeObserver(() => {
      const resized = width !== log.clientWidth || height !== log.clientHeight;
      width = log.clientWidth;
      height = log.clientHeight;
      // 로그 자체가 달라졌을 때는 기존 restoreAnchor 경로가 이전 바닥 거리를 보존한다.
      if (!resized) followContentGrowth();
    });
    const observed = new Set<Element>();
    const observeContents = () => {
      const contents = new Set(log.querySelectorAll(":scope > *, :scope > .agent-chat-history > *"));
      for (const element of observed) {
        if (contents.has(element)) continue;
        observer.unobserve(element);
        observed.delete(element);
      }
      for (const element of contents) {
        if (observed.has(element)) continue;
        observer.observe(element);
        observed.add(element);
      }
    };
    observeContents();
    const mutations = new MutationObserver(observeContents);
    mutations.observe(log, { childList: true, subtree: true });
    return () => {
      mutations.disconnect();
      observer.disconnect();
    };
  }, [followContentGrowth]);

  React.useEffect(() => {
    const previous = previousTurnCountRef.current;
    previousTurnCountRef.current = state.turns.length;
    if (state.snapshotting) {
      // open이 로그를 비우기 전의 수를 보존한다. snapshot 안에서 같은 턴을 복원한 것은 새 도착이 아니다.
      if (snapshotTurnBaselineRef.current === null) snapshotTurnBaselineRef.current = state.observedTurns;
      return;
    }
    const wasSnapshotting = snapshotTurnBaselineRef.current !== null;
    snapshotTurnBaselineRef.current = null;
    // 예약 목록은 여기서 내리지 않는다 — 서버가 시작과 동시에 큐 전량을 다시 보내고, 그것이 이 축의
    // 유일한 권위다. 끊긴 동안 예약이 실제로 시작했는지도 재접속 스냅숏이 그대로 말해 주므로,
    // 화면이 receipt를 세어 맞출 일 자체가 없다.
    //
    // 남는 것은 도착 신호뿐이다. snapshot 안의 증가는 이미 보던 턴의 복원이므로 세지 않고,
    // snapshot 밖에서 직접 열린 턴만 미확인으로 올린다.
    if (wasSnapshotting) return;
    const arrived = Math.max(0, state.turns.length - previous);
    // 직접 발신은 최신 하단으로 이동한다. 그 사이에 역사를 접거나 맨 위로 되감지 않는다.
    if (arrived === 0 || sendingBubble.current) return;
    if (!nearBottomRef.current) {
      setUnseenTurns((current) => current + arrived);
      return;
    }
    // 새 문답이 서면 앞선 문답은 밴드 뒤로 물러나고 그 질문이 로그 상단에 앉는다 — 답은 그
    // 아래에서 자라고, 화면을 넘길 때만 팔로우가 바닥을 따른다.
    setHistoryOpen(false);
    requestAnimationFrame(() => applyScrollTop(0));
  }, [applyScrollTop, sendingBubble, state.observedTurns, state.snapshotting, state.turns.length]);
  // 펼침과 접힘은 현재 문답 **위쪽**의 높이만 바꾼다. 그래서 바닥까지의 거리를 기억해 두면
  // 자리를 되찾을 수 있다 — 아래쪽은 한 줄도 달라지지 않기 때문이다.
  //
  // 삽입된 높이를 그대로 더하지 않는 이유가 있다. 스크롤이 맨 위가 아닌 자리에서는 브라우저의
  // 기본 앵커링이 이미 같은 보정을 하고 있어서, 높이 차를 한 번 더 더하면 두 배로 튄다. 바닥까지의
  // 거리로 목표 좌표를 새로 계산하면 누가 먼저 손을 댔든 결과가 같다.
  const historyAnchorRef = React.useRef<number | null>(null);
  // 패널이 가려지면(주차·다른 모드에서 숨김) 스트림이 닫히고, 다시 보이면 새로 열린다. 가려지는 순간 펼쳐 둔 역사를
  // 접고 바닥 추적으로 돌려 둔다 — 다시 보일 때 접힌 채 마지막 문답에서 시작하고, 펼친 역사가 한 프레임 스치지도 않는다.
  // 보이는 채로 연결만 다시 붙은 경우(네트워크)는 읽던 자리를 건드리지 않는다.
  const reactivatedRef = React.useRef(false);
  const wasLiveRef = React.useRef(live);
  React.useLayoutEffect(() => {
    if (!live) {
      historyAnchorRef.current = null;
      nearBottomRef.current = true;
      bottomDistanceRef.current = null;
      setFollowing(true);
      setHistoryOpen(false);
    } else if (!wasLiveRef.current) {
      reactivatedRef.current = true;
    }
    wasLiveRef.current = live;
  }, [live]);
  const markHistoryAnchor = React.useCallback(() => {
    const log = logRef.current;
    if (!log || log.clientHeight === 0) return;
    historyAnchorRef.current = log.scrollHeight - log.scrollTop;
  }, []);
  const toggleHistory = React.useCallback(() => {
    markHistoryAnchor();
    setHistoryOpen((current) => !current);
  }, [markHistoryAnchor]);
  const revealHistory = React.useCallback(() => {
    markHistoryAnchor();
    setHistoryOpen(true);
  }, [markHistoryAnchor]);
  useHistoryReveal({ ref: logRef, armed: !historyOpen && state.turns.length > 1, onReveal: revealHistory });

  // 스냅숏이 끝나 화면이 바뀌는 순간 — 턴 수가 그대로여도 목록이 통째로 바뀌므로 바닥 추적을 한 번 다시 한다.
  React.useLayoutEffect(() => {
    if (state.snapshotting) return;
    // 다시 보인 패널은 바닥에서 시작한다 — 스냅숏 동안 사용자가 스크롤을 옮겼어도 가려지기 전 약속을 지킨다.
    if (reactivatedRef.current) {
      reactivatedRef.current = false;
      nearBottomRef.current = true;
      requestAnimationFrame(() => restoreFollow());
    }
    restoreFollow();
  }, [restoreFollow, state.snapshotting]);

  // 새 턴 도착이 밴드를 도로 접을 때는 좌표를 남기지 않는다 — 그 경로는 로그를 맨 위로 되돌리는
  // 것이 의도이고, 여기서 자리를 지키면 그 의도를 덮는다.
  React.useLayoutEffect(() => {
    const anchor = historyAnchorRef.current;
    historyAnchorRef.current = null;
    const log = logRef.current;
    if (anchor === null || !log || log.clientHeight === 0) return;
    const peek = nearBottomRef.current ? 0 : HISTORY_PEEK_PX;
    applyScrollTop(Math.max(0, log.scrollHeight - anchor + (historyOpen ? -peek : peek)));
  }, [applyScrollTop, historyOpen]);

  React.useEffect(() => {
    const ready = state.turns.filter((turn) => turn.state !== "working" && turn.answer !== undefined).length;
    const previous = previousReadyAnswersRef.current;
    previousReadyAnswersRef.current = ready;
    // 리플레이된 과거 답변은 읽어 주지 않는다. live 턴 하나가 완료된 전이만 빈 live region의
    // 텍스트를 바꿔, 이미 채워진 status 노드를 삽입할 때 브라우저마다 달라지는 발화를 피한다.
    if (state.replaying || ready <= previous) return;
    setAnswerAnnouncement("");
    requestAnimationFrame(() => setAnswerAnnouncement(t("terminal.chat.answerReady")));
  }, [state.replaying, state.turns, t]);

  // 패널 크기가 바뀌는 순간에도 앵커를 지킨다. 이 복원이 없으면 로그는
  // 바뀐 높이 위에서 예전 scrollTop 을 그대로 들고 있게 되고, 접혀 있던 패널이 펼쳐지는 경우처럼
  // 높이가 0에서 자라면 그 값이 곧 맨 위다.
  React.useEffect(() => {
    const log = logRef.current;
    if (!log || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => restoreAnchor());
    observer.observe(log);
    return () => observer.disconnect();
  }, [restoreAnchor]);

  const handleScroll = React.useCallback(() => {
    const log = logRef.current;
    if (!log || sendingBubble.current || suppressScrollRef.current > 0) return;
    rememberPosition(log);
  }, [rememberPosition, sendingBubble]);

  const handleFollow = React.useCallback(() => {
    pendingScrollRestoreRef.current = null;
    nearBottomRef.current = true;
    bottomDistanceRef.current = null;
    setFollowing(true);
    setUnseenTurns(0);
    const log = logRef.current;
    if (log) {
      applyScrollTop(log.scrollHeight);
      if (activeServer) {
        getServerScrollMemory(activeServer).save(scrollKey, {
          scrollTop: Math.max(0, log.scrollHeight - log.clientHeight),
          following: true,
          bottomDistance: 0,
        });
      }
    }
  }, [activeServer, applyScrollTop, scrollKey]);


  const timeFormat = React.useMemo(
    () => new Intl.DateTimeFormat(context.language === "ko" ? "ko" : "en", { hour: "2-digit", minute: "2-digit" }),
    [context.language],
  );

  // 이 세션의 실행 좌표. Objective payload에 실려 오므로 스트림과 무관하게 첫 프레임부터 서 있다.
  const coordinates = React.useMemo(
    () => readAgentChatSessionCoordinates(context.objectiveRecord),
    [context.objectiveRecord],
  );

  /** `/context`가 컴포저에서 문맥 계기를 여는 신호. 값이 바뀐 사실만 뜻이 있다. */
  /** `/model`·`/effort`가 좌표 메뉴를 여는 신호. 같은 규율이다. */
  const [coordinateOpenRequest, setCoordinateOpenRequest] = React.useState<CoordinateMenuOpenRequest | null>(null);

  const openJobs = openAgentChatJobs(state);
  const selectedJob = openJobId === null ? null : state.jobs.find((job) => job.id === openJobId) ?? null;
  const language = context.language ?? "en";

  // 선반의 작업 상태가 여는 면 — 특정 잡을 고르지 않고 목록(작업 면)을 연다.
  const openWork = React.useCallback(() => {
    setOpenJobId(null);
    setWorkOpen(true);
  }, []);
  // 스트립과 작업 면을 잇는 좌표. 한 화면에 채팅 패널이 여럿 열릴 수 있으므로 마운트마다 고유해야 한다.
  const paneId = React.useId();
  // 잡을 한 번이라도 낳은 세션에만 문이 선다. 하나도 없으면 스트립도 작업 면도 크롬일 뿐이다.
  const hasJobs = state.jobs.length > 0;
  // 마지막 턴이 도는가 — 중지 버튼의 권위. 호스트 런타임 축은 백그라운드 대기까지 working으로
  // 읽으므로 여기서는 쓰지 않는다: 끊을 턴이 없는데 서 있는 중지 버튼은 눌러도 409를 받는다.
  const turnRunning = state.turns.at(-1)?.state === "working";

  React.useEffect(() => {
    if (state.connection === "open" || !turnRunning) setStopFailed(false);
  }, [state.connection, turnRunning]);

  const collapseWork = React.useCallback(() => {
    setWorkOpen(false);
    setOpenJobId(null);
  }, []);

  // 시트 안의 × 로 접는 길. 그 버튼은 눌리는 순간 사라지므로, Esc 와 같은 좌표(선반의 상태
  // 버튼)로 초점을 돌려주지 않으면 다음 Tab 이 패널 밖 body 에서 시작한다.
  const closeWork = React.useCallback(() => {
    collapseWork();
    ledgeToggleRef.current?.focus();
  }, [collapseWork]);

  const handleStop = React.useCallback(async (): Promise<boolean> => {
    setStopping(true);
    setStopFailed(false);
    try {
      await state.stopTurn();
      return true;
    } catch {
      // WebSocket이 끊긴 동안의 중지는 서버에 닿지 않는다. 턴이 닫히지 않은 채 버튼만 원래대로
      // 돌아가면 접수된 것처럼 읽히므로, 재연결 뒤 다시 누를 수 있게 초점 가까이에서 실패를 말한다.
      setStopFailed(true);
      return false;
    } finally {
      setStopping(false);
    }
  }, [state.stopTurn]);

  const handleCancelQueued = React.useCallback(async (queueId: string): Promise<AgentChatQueueCancelOutcome> => {
    try {
      await state.cancelQueued(queueId);
      return "canceled";
    } catch (error) {
      // 서버가 판정한 거절과 서버에 닿지도 못한 실패가 여기서 만난다. 둘을 합치면 연결이 끊긴
      // 사용자에게 "이미 시작됐으니 턴을 중지하라"고 말하게 되는데, 그 지시는 아직 큐에 남아 있을
      // 수 있다 — 도는 턴의 중지가 같은 자리에서 이미 둘을 갈라 말한다(stopFailed).
      //
      // 서버의 판정은 `queue_not_found` 하나뿐이다. 소켓 부재·조기 종료·ACK 시한(chat-store가 던지는
      // 코드들)은 판정이 아니라 판정의 부재이고, 알 수 없는 NACK도 그쪽에 둔다 — 시작했다고 단정할
      // 근거가 없는 실패를 시작으로 읽으면 사용자가 멈추지 않아도 될 턴을 멈춘다.
      return error instanceof Error && error.message === "queue_not_found" ? "started" : "unreachable";
    }
  }, [state.cancelQueued]);

  const toggleWork = React.useCallback(() => {
    if (workOpen) collapseWork();
    else openWork();
  }, [workOpen, collapseWork, openWork]);

  // 잡 원장이 시트 밑에서 비면(재접속이 리듀서를 되감고 저널에 잡이 남지 않은 경우) 선반도
  // 함께 물러난다. 문 없는 시트는 열린 채 굳으므로, 선반이 물러나는 순간 시트도 접는다.
  React.useEffect(() => {
    if (!hasJobs && workOpen) collapseWork();
  }, [hasJobs, workOpen, collapseWork]);

  // 열리거나 목록·상세가 갈아 끼워지면 보이는 내용의 첫 컨트롤로 초점을 보낸다. 시트는 DOM에서
  // 선반보다 앞에 있고, 뷰를 바꾼 버튼은 그 순간 사라진다 — 이 좌표를 듣지 않으면 Tab은 컴포저로
  // 건너뛰고 Esc도 패널 밖 body에서 시작한다. 접을 때는 언제나 선반의 상태 버튼으로 돌아간다.
  React.useEffect(() => {
    if (!workOpen) return;
    workSheetRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [workOpen, selectedJob?.id]);

  // Esc는 이 채팅 패널 안에서 생긴 키만 bubble 단계에서 듣는다. document에 걸면 다른 패널의
  // Esc까지 삼키고, capture 단계면 컴포저의 더 구체적인 덱 닫기보다 먼저 시트를 접는다. 자식이
  // 이미 소비한 Esc와 IME 조합 중 Esc는 그대로 두고, 남은 일반 Esc만 시트를 닫는다.
  const onPanelKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== "Escape") return;
    if (workOpen) {
      event.preventDefault();
      event.stopPropagation();
      collapseWork();
      ledgeToggleRef.current?.focus();
      return;
    }
    // 구성원 Esc. 입력 틀과 그 프레임 리스너가 없는 구성원 모드에서 도는 턴을 끊는 자리다.
    // 섹션 버블 단계에서만 듣는 것은 그대로라 초점이 이 패널 안에 있을 때만 동작하고, 한 화면에
    // 열린 다른 패널의 턴은 건드리지 않는다. 문맥 계기 팝오버가 열려 있으면 그쪽이 capture 단계에서
    // 전파를 끊어 먼저 닫히므로 여기까지 닿지 않는다.
    if (!isMember || !turnRunning || stopping) return;
    event.preventDefault();
    event.stopPropagation();
    void handleStop();
  }, [workOpen, collapseWork, isMember, turnRunning, stopping, handleStop]);

  const onLogPointerDown = React.useCallback(() => {
    if (!workOpen) return;
    collapseWork();
  }, [workOpen, collapseWork]);

  // 좌표·선반·문맥 계기 — 컴포저와 구성원 바닥 줄이 같은 것을 그린다. 좌표만 갈린다: 구성원의
  // 모델·강도는 지휘관의 축이라 읽기 전용이고, 컴포저의 좌표는 바꾸는 문을 겸한다.
  const coordinateNode = isMember
    ? <SessionCoordinate coordinates={coordinates} t={t} />
    : (
      <SessionCoordinateMenu
        objectiveId={context.objectiveId}
        payload={context.objectiveRecord}
        pending={state.coordinatesPending}
        occupied={state.context ? contextOccupied(state.context) : null}
        working={turnRunning}
        language={language}
        openRequest={coordinateOpenRequest}
        formatTokens={formatTokens}
        onCompact={() => { void messageAgentSession(context.objectiveId, "/compact", undefined, undefined, activeServer ?? getActiveServer()).catch(() => undefined); }}
      />
    );
  const ledgeNode = hasJobs ? (compact: boolean) => (
    <WorkLedge
      jobs={state.jobs}
      openJobs={openJobs}
      open={workOpen}
      controlsId={`${paneId}-work`}
      language={language}
      compact={compact}
      toggleRef={ledgeToggleRef}
      onToggle={toggleWork}
    />
  ) : undefined;

  return (
    <section
      ref={panelRef}
      className={`agent-chat${conversationStyle ? " is-conversation" : ""}`}
      {...(mobileSurface ? { "data-mobile-surface": "" } : {})}
      /* CLI 행은 코드 축이다. 터미널을 따로 고른 경우에도 채팅은 코드 축을 유지한다. */
      /* 구성원 모드에서만 초점을 받을 수 있다 — tabIndex=-1이라 패널 안을 누르면 브라우저가
         초점을 준다. Tab 순서에는 들지 않는다. 일반 모드에는 속성을 두지 않는다. */
      {...(isMember ? { tabIndex: -1 } : {})}
      style={(mobileSurface && accent ? { ...accent, "--agent-chat-font": "var(--font-code)" } : { "--agent-chat-font": "var(--font-code)" }) as React.CSSProperties}
      aria-label={t("terminal.chat.aria")}
      onKeyDown={onPanelKeyDown}
      onClick={onCodeCopyClick}
    >
      <span className="agent-chat-sr-only" role="status" aria-atomic="true">{answerAnnouncement}</span>
      <span className="agent-chat-sr-only" aria-live="polite" aria-atomic="true">{codeCopyAnnouncement}</span>
      {/* 대화 면 하나다. 백그라운드 작업은 옆 컬럼도 아래 서랍도 아니라, 컴포저 위 선반에서
          대화 위로 떠오르는 시트다 — 열어도 로그와 컴포저는 한 픽셀도 움직이지 않는다. */}
      <div className="agent-chat-pane">
        {/* 로그와 그 위에 떠 있는 크롬(Follow·잡 스트립·중지)의 좌표계. 컴포저가 pane 하단에
            in-flow로 서면서, pane에 앵커하던 부유물이 컴포저 위에 얹히지 않도록 부유물의
            containing block을 로그 영역으로 좁힌다 — 컴포저 높이가 얼마가 되든 부유물은
            언제나 그 위에 선다. */}
        <div ref={bodyRef} className="agent-chat-body">
        <div
          className={`agent-chat-log${awaitingFirstTurn ? " is-inviting" : ""}${workOpen ? " is-shaded" : ""}`}
          ref={logRef}
          role="log"
          aria-label={t("terminal.chat.aria")}
          aria-live="off"
          onScroll={handleScroll}
          onPointerDown={onLogPointerDown}
        >
      {/* 아직 아무 말도 오가지 않은 패널이 지는 초대. 빈 로그를 그대로 두면 96%가 빈 면이라
          "아직 아무것도 없는 제품"으로 읽힌다 — 이 한 덩어리가 그 자리를 지고, 바로 아래
          가운데에 선 컴포저가 다음 행동을 말한다. 첫 턴이 오면 함께 사라진다. */}
      {awaitingFirstTurn ? (
        isMember ? (
          <>
            <div className="agent-chat-member-spring-top" aria-hidden="true" />
            <div className="agent-chat-hero is-member">
              <span className="agent-chat-hero-sigil" aria-hidden="true">✳</span>
              <h2 className="agent-chat-hero-title">{t("terminal.chat.memberHeroTitle")}</h2>
              <p className="agent-chat-hero-body">{t("terminal.chat.memberHeroBody")}</p>
            </div>
            <div className="agent-chat-member-spring-bottom" aria-hidden="true" />
          </>
        ) : (
          <div className="agent-chat-hero">
            <span className="agent-chat-hero-sigil" aria-hidden="true">✳</span>
            <h2 className="agent-chat-hero-title">{t("terminal.chat.heroTitle")}</h2>
            <p className="agent-chat-hero-body">{t("terminal.chat.heroBody")}</p>
          </div>
        )
      ) : null}
      {/* 시드를 못 세운 세션은 스트림이 오류 하나를 쓰고 닫는다 — 그 뒤로 아무 이벤트도 오지
          않으므로, 이 분기가 없으면 패널은 "연결하는 중…"에 영원히 머문다. 고착된 스피너는
          상태가 아니다: 무엇이 없고 어디로 가야 하는지 말하고, 위 터미널 전환 칩이 그 출구다. */}
      {state.errorCode === "chat_transcript_missing"
        ? <div className="agent-chat-sys agent-chat-sys--error" role="alert">{t("terminal.chat.transcriptMissing")}</div>
          : state.connection === "connecting" && turns.length === 0
            ? <div className="agent-chat-sys">{t("terminal.chat.connecting")}</div>
            : null}
      {/* 재생 자체는 소리 없이 콘텐츠만 되쓴다 — 같은 세션의 지난 턴은 표면(CLI/Chat)을 오가도
          사용자 자기 대화이므로, 그것을 "이전 턴 재생됨"으로 알리면 없던 이전 세션을 가리키는
          오독이 된다. 새 도착 오알림을 막는 replay-start/replay-end 경계는 그대로 남는다. */}
      {state.errorCode === "chat_replay_unavailable"
        ? <div className="agent-chat-sys agent-chat-sys--warn">{t("terminal.chat.replayUnavailable")}</div>
        : null}
      {/* 마지막 턴만 선다. 앞선 턴은 밴드 뒤에 접힌 채 마운트를 유지한다 — 펼치면 문서 순서
          그대로 위에 서고, 접힘은 렌더가 아니라 표시만 거둔다(빠른 Shell 연속성 같은 턴 내부
          상태가 접힘으로 사라지지 않게).

          펼친 높이는 전부 현재 문답 **위**에 생기므로 스크롤은 그만큼 따라가야 한다. 그러지 않으면
          같은 좌표가 세션의 첫 질문을 가리키게 되어, 보던 자리를 잃는다. 위 레이아웃 효과가 바닥
          까지의 거리로 그 자리를 지킨다. */}
      {wholeThread ? null : (
        <HistoryBand
          count={turns.length - 1}
          open={historyOpen}
          onToggle={toggleHistory}
          label={t(historyOpen ? "terminal.chat.historyBandOpen" : "terminal.chat.historyBand", { count: turns.length - 1 })}
        />
      )}
      <div className="agent-chat-history" hidden={!wholeThread && !historyOpen}>
        {turns.slice(0, -1).map((turn, index) => {
          const at = wholeThread && shouldShowMobileTimeBreak(turn, turns[index - 1]) ? chatTurnTimestamp(turn) : null;
          return (
            <React.Fragment key={index}>
              {at !== null ? <div className="agent-chat-time-break">{formatMobileTimeBreak(at, Date.now(), language)}</div> : null}
              <ChatTurn
                turn={turn}
                language={language}
                timeFormat={timeFormat}
                streaming={false}
                onAnswer={state.answerAsk}
                speaker={speaker}
                openui={objectiveCommander}
                {...(openUISend ? { onOpenUISend: openUISend } : {})}
                {...(openUIDraft ? { onOpenUIDraft: openUIDraft } : {})}
              />
            </React.Fragment>
          );
        })}
      </div>
      {turns.length > 0 ? (() => {
        const lastTurn = turns[turns.length - 1]!;
        const lastAt = wholeThread && shouldShowMobileTimeBreak(lastTurn, turns[turns.length - 2]) ? chatTurnTimestamp(lastTurn) : null;
        return (
          <>
            {lastAt !== null ? <div className="agent-chat-time-break">{formatMobileTimeBreak(lastAt, Date.now(), language)}</div> : null}
            <ChatTurn
              key={turns.length - 1}
              turn={lastTurn}
              language={language}
              timeFormat={timeFormat}
              streaming={lastTurn.state === "working"}
              onAnswer={state.answerAsk}
              speaker={speaker}
              liveSpeaker
              openui={objectiveCommander}
              {...(openUISend ? { onOpenUISend: openUISend } : {})}
              {...(openUIDraft ? { onOpenUIDraft: openUIDraft } : {})}
              {...(mobileSurface && retryText !== null && !working ? { onRetry: retry } : {})}
            />
          </>
        );
      })() : null}
      {/* 예약된 사람 말 — 컴포저 위 목록은 취소 자리로 남고, 대화에는 아직 처리 전인 말로 선다.
          서버가 시작·취소 때 큐를 통째로 바꾸므로, 처리가 시작되면 이 자리는 걷히고 확정 말이 잇는다. */}
      <PendingPrompts queue={state.queue} language={language} />
      {mobileSurface && turns.length > 0 ? <p className="agent-chat-end-note">{t("terminal.mobile.endNote")}</p> : null}
      {cliFailure !== null
        ? <CliFailureCard t={getCommodoreT(language)} cause={cliFailure} {...(readObjectiveLaunch(context.objectiveRecord).model ? { model: readObjectiveLaunch(context.objectiveRecord).model } : {})} canResend={retryText !== null} onResend={retry} />
        : state.errorCode === "chat_model_unsupported"
          ? <div className="agent-chat-sys agent-chat-sys--error" role="alert">
              {t("terminal.chat.modelUnsupported")}{state.modelRefusal ? ` ${state.modelRefusal}` : null}
            </div>
          : state.errorCode === "chat_account_switch_pending"
            ? <div className="agent-chat-sys agent-chat-sys--error" role="alert">{t("terminal.chat.accountSwitchPending")}</div>
            : state.errorCode === "chat_turn_failed"
              ? <div className="agent-chat-sys agent-chat-sys--error">{t("terminal.chat.turnFailed")}</div>
              : null}
      {stopFailed
        ? <div className="agent-chat-sys agent-chat-sys--error" role="alert">{t("terminal.chat.stopFailed")}</div>
        : null}
      {state.connection === "lost"
        ? <div className="agent-chat-sys agent-chat-sys--error">{t("terminal.chat.connectionLost")}</div>
        : null}
        </div>

        {/* 자리를 세운 동안만 로그 하단 중앙에 선다. 라벨은 Follow이고, 안 읽은 수는 Wave 2. 회신 말풍선은 우하단을 지킨다.
            떠 있는 컨트롤은 전부 대화 면 안에 산다 — 패널 전체에 걸어 두면 작업 면이 열린
            순간 그 위로 넘어가, 도구 표를 회신 버튼이 덮는다. */}
        {!following ? (
          <button
            type="button"
            className="agent-chat-follow"
            aria-label={unseenTurns > 0 ? t("terminal.chat.followUnreadAria", { count: unseenTurns }) : t("terminal.chat.followAria")}
            onClick={handleFollow}
          >
            {unseenTurns > 0 ? t("terminal.chat.followUnread", { count: unseenTurns }) : t("terminal.chat.follow")}
          </button>
        ) : null}

        {/* 백그라운드 작업의 시트. 로그의 좌표계(이 body) 안에서 바닥에 붙어 대화의 아래쪽을
            덮는다 — 선반 바로 위에서 자라므로 문과 내용이 한 이음새다. Follow 칩보다 위층이라
            열린 동안 그 칩은 시트 뒤로 들어간다. */}
        {workOpen ? (
          <WorkSheet
            id={`${paneId}-work`}
            sheetRef={workSheetRef}
            jobs={state.jobs}
            job={selectedJob}
            objectiveId={context.objectiveId}
            language={language}
            tall={workTall}
            onToggleTall={() => setWorkTall((value) => !value)}
            onClose={closeWork}
            onOpen={setOpenJobId}
            onBack={() => setOpenJobId(null)}
          />
        ) : null}
        {/* 플릿 브라우저 핸드오프 카드 — 사람 조치가 필요할 때만 타임라인 끝에 선다.
            구성원(자식 세션)은 루트의 브라우저를 함께 쓰므로 루트 대화 하나에만 둔다. */}
        {context.objectiveRecord.parentObjectiveId === undefined ? <BrowserActivityLines objectiveId={context.objectiveId} /> : null}
        {/* 패널 안 허용 요청 — 대화 면 바닥, 컴포저 바로 위에 선다. 초점은 가져가지 않는다. */}
        <UseRequestCards objectiveId={context.objectiveId} childSessionIds={context.objectiveRecord.sessions?.map((child) => child.id)} />
        </div>

        {/* 이 패널에 귀속된 축약 컴포저 — 읽던 자리에서 바로, 언제나 서 있다. 말풍선 문
            (새 세션으로 가는 회신 버튼)은 이 컴포저가 대체했다 — 새 세션 멘션
            전달은 여전히 살아 있는 별도 경로다.

            선반은 잡이 하나라도 태어난 세션에서만 넘긴다 — 컴포저 표시줄의 가운데 칸이 그
            자리이고, 아무것도 없으면 그 칸은 비어 좌표와 폭 글리프가 예전처럼 양 끝을 지킨다.

            구성원 모드에서는 이 자리 대신 바닥 줄(MemberChatFooter)이 선다 — 입력 틀·예약
            목록·이미지 투입구는 없고, 좌표 · 선반 · 문맥 계기 · 중지 · 채팅 폭만 남는다. */}
        {isMember ? (
          <MemberChatFooter
            coordinate={coordinateNode}
            ledge={ledgeNode}
            language={language}
            turnRunning={turnRunning}
            stopping={stopping}
            onStop={handleStop}
          />
        ) : (
          <SentBubbleContext.Provider value={begin}>
            <AgentChatComposer
              context={context}
              coordinate={coordinateNode}
              ledge={ledgeNode}
              onOpenCoordinates={(stage: CoordinateMenuStage) => setCoordinateOpenRequest((previous) => ({ seq: (previous?.seq ?? 0) + 1, stage }))}
              catalogEpoch={state.catalogEpoch}
              turnRunning={turnRunning}
              stopping={stopping}
              queue={state.queue}
              onStop={handleStop}
              onCancelQueued={handleCancelQueued}
              cliFailure={cliFailure}
              disabled={blockedError}
            />
          </SentBubbleContext.Provider>
        )}

        {/* 첫 턴 전 컴포저를 가운데로 올려 두는 받침. 첫 턴이 오면 flex-grow가 0으로 줄며
            컴포저가 하단으로 내려앉는다 — 움직이는 것은 컴포저 하나이고, 컴포저 자신은 언제나
            in-flow라 대화의 마지막 줄을 덮지 않는다. 높이를 직접 애니메이션하지 않는 이유는
            패널 높이가 사용자 손에 달려 있어서다: 비율로 두면 어떤 높이에서도 같은 자리다.
            구성원 모드에서는 히어로가 위 1 : 아래 1.38 받침으로 같은 자리를 지키므로 이 받침은
            서지 않는다 — 첫 메시지가 오면 제자리에서 대화로 바뀐다(내려앉는 움직임 없음). */}
        <div className={isMember || !awaitingFirstTurn ? "agent-chat-settle" : "agent-chat-settle is-inviting"} aria-hidden="true" />
      </div>
    </section>
  );
}

/**
 * 이 세션의 실행 좌표를 상시로 말하는 각인.
 *
 * 여러 채팅 패널이 한 화면에 서면, 무거운 지시를 어디로 던질지는 좌표가 정한다 — 그래서 이 표식은
 * 대화 안이 아니라 컴포저 툴 행 맨 앞, 패널을 훑는 눈이 먼저 닿는 자리에 선다. 최근 백그라운드
 * 작업 글리프처럼 별도 배지를 두르지 않고 프레임에 직접 놓여, 컴포저를 여러 상자로 쪼개지 않는다.
 * 평상시에는 중립이라 대화를 이기지 않고, 신호(상태) 채널도 쓰지 않는다. 색을 얻는 것은 강도뿐이며,
 * 그 어휘는 런치 트랙의 것을 그대로 쓴다.
 *
 * 이 읽기 전용 표식은 구성원 바닥 줄의 것이다 — 구성원의 모델·강도는 지휘관이 정하는 축이라 여기서
 * 누를 수 있게 그리면 "여기서 바꿀 수 있다"는 거짓 약속이 된다. 컴포저의 좌표는 같은 글자를
 * `SessionCoordinateMenu`로 세워 바꾸는 문을 겸한다.
 */
export function SessionCoordinate({
  coordinates,
  t,
}: {
  readonly coordinates: AgentChatSessionCoordinates;
  readonly t: ReturnType<typeof getT>;
}) {
  const model = coordinates.model ?? t("terminal.chat.coordDefaultModel");
  const effort = coordinates.effort ?? t("terminal.chat.coordAutoEffort");
  return (
    // 이름을 지는 역할이 필요하다 — 일반 span의 aria-label은 지원 대상이 아니라 무시될 수 있고,
    // 그러면 남는 것은 "Opus · HIGH"라는 조각뿐이다. 상태 아이콘이 쓰는 것과 같은 role로
    // 이 복합 표식 전체가 한 문장으로 읽히게 한다.
    <span
      className="agent-chat-coord"
      role="img"
      aria-label={t("terminal.chat.coordAria", { model, effort })}
      {...(coordinates.title ? { title: coordinates.title } : {})}
    >
      {/* 이름만으로는 같은 자리에 선 두 모델이 어디서 온 것인지 말하지 못한다 — 공급자 글리프가
          그 축을 진다(런치 메뉴과 같은 표식). 공급자를 읽지 못한 세션은 중립 마름모로
          돌아간다. */}
      <CoordinateFace coordinates={coordinates} model={model} effort={effort} />
    </span>
  );
}

/**
 * 구성원 바닥 줄 — 입력 틀이 빠진 자리에 남는 한 줄이다. 순서는 좌표 · 선반 ·
 * [문맥 계기][중지][자동 접기 글리프][채팅 폭 글리프]. 컴포저 표시줄과 같은 세 칸 그리드와 같은 글리프
 * 규격을 쓰므로(CSS 클래스 공유), 두 표면이 같은 과녁과 같은 리듬을 지킨다.
 *
 * 함께 빠지는 것: 입력 틀, 예약 목록(예약할 입력이 없다), 이미지 투입구. 허용 요청 카드와
 * 작업 시트·선반은 이 줄 밖에 살아 있다.
 */
function MemberChatFooter({
  coordinate,
  ledge,
  language,
  turnRunning,
  stopping,
  onStop,
}: {
  readonly coordinate: React.ReactNode;
  readonly ledge: ((compact: boolean) => React.ReactNode) | undefined;
  readonly language: "en" | "ko";
  readonly turnRunning: boolean;
  readonly stopping: boolean;
  readonly onStop: () => Promise<boolean>;
}) {
  const t = getT(language);
  return (
    <div className="agent-chat-member-foot">
      <div className="agent-chat-composer-meta">
        {coordinate}
        {ledge !== undefined ? ledge(false) : <span className="agent-chat-composer-gap" aria-hidden="true" />}
        <span className="agent-chat-member-tools">
          {/* 멈추기는 쓰기가 아니다 — 구성원 턴이 엉뚱한 방향으로 갈 때 이 패널에서 바로
              끊는다. 도는 동안에만 서고, 끝나면 물러난다. 같은 일을 Esc도 함께 진다(패널
              리스너). */}
          {turnRunning ? (
            <button
              type="button"
              className="agent-chat-composer-stop"
              disabled={stopping}
              onClick={() => { void onStop(); }}
              aria-label={t("terminal.chat.stopAria")}
              title={t("terminal.chat.stopTitle")}
            >
              <span className="agent-chat-composer-stop-mark" aria-hidden="true" />
            </button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

/** 토큰 수를 계기와 같은 자로 접는다 — 두 표면이 다른 자를 쓰면 같은 압축이 다른 크기로 읽힌다. */
function formatCompactTokens(tokens: number): string {
  return tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1000)}k`;
}

/**
 * 정비 명령 한 줄. 일반 턴과 분리한다.
 *
 * 계기가 채우는 것은 **되찾은 문맥**이다. 진척률이 아닌 이유는 그 값이 존재하지 않기 때문이다 —
 * 자식은 압축 중이라는 사실만 말하고 얼마나 남았는지는 말하지 않는다(실측). 그래서 도는 동안은
 * 끝을 모른다는 뜻의 왕복 띠이고, 끝난 뒤에야 실제 비율이 선다. 지어낸 퍼센트를 그리면 그 숫자가
 * 처음 몇 초 동안 유일하게 확신에 찬 거짓말이 된다.
 */
/** 기록 줄에 서는 좌표 한 쌍. 좌표 표식과 같은 어휘로 읽힌다. */
function describeCoordinatePair(pair: AgentChatCoordinatePair, t: ReturnType<typeof getT>): string {
  const coordinates = readAgentChatSessionCoordinates({ session: pair });
  return `${coordinates.model ?? t("terminal.chat.coordDefaultModel")} · ${coordinates.effort ?? t("terminal.chat.coordAutoEffort")}`;
}

function ChatCommandRow({
  command,
  state,
  language,
}: {
  readonly command: NonNullable<AgentChatTurn["command"]>;
  readonly state: AgentChatTurn["state"];
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const running = state === "working";
  const failed = state === "error";
  const compact = command.compact;
  // 되찾은 비율은 자식이 잰 두 수에서만 나온다. `after`가 없으면 비율도 없다 — 그때는 계기를
  // 세우지 않고 앞의 크기만 말한다.
  const reclaimed = compact?.after === undefined
    ? null
    : Math.max(0, Math.min(100, Math.round(((compact.before - compact.after) / Math.max(1, compact.before)) * 100)));
  const gauge = running || reclaimed !== null;
  const coordinateChange = command.coordinates;
  // 압축이 실제로 경계를 그었다 — 이 줄 위의 대화는 이제 요약으로만 자식에게 남는다. 사람이 친
  // `/compact`든 자식이 스스로 한 압축이든 같은 사실이라 같은 안내를 단다. 숫자 없는 결말은
  // 경계를 그었다고 말할 근거가 없으므로 달지 않는다.
  const boundary = !running && !failed && compact !== undefined && !coordinateChange;
  const detail = coordinateChange
    ? `${describeCoordinatePair(coordinateChange.from, t)} → ${describeCoordinatePair(coordinateChange.to, t)}`
    : running
    ? command.phase === "compacting"
      ? t("terminal.chat.commandCompacting")
      : t("terminal.chat.commandRunning")
    : compact
      ? compact.after === undefined
        ? t("terminal.chat.commandCompactedFrom", { before: formatCompactTokens(compact.before) })
        : t("terminal.chat.commandCompacted", {
          before: formatCompactTokens(compact.before),
          after: formatCompactTokens(compact.after),
          percent: String(reclaimed),
        })
      : command.summary ?? (failed
        ? t(command.trigger ? "terminal.chat.compactFailed" : "terminal.chat.commandFailed")
        : t("terminal.chat.commandDone"));
  return (
    <p
      className={`agent-chat-command-row${running ? " is-running" : ""}${failed ? " is-failed" : ""}${boundary ? " is-boundary" : ""}`}
      {...(running ? { role: "status" } : {})}
    >
      <span className="agent-chat-command-dot" aria-hidden="true" />
      {/* 자식이 스스로 한 압축은 사람이 낸 명령이 아니다 — `/compact`로 적으면 사용자가 그것을
          자기가 보낸 명령으로 읽는다. 자동·수동은 자식이 말한 trigger가 가른다. */}
      <span className="agent-chat-command-name">
        {command.trigger === undefined
          ? `/${command.name}`
          : t(command.trigger === "manual" ? "terminal.chat.compactManual" : "terminal.chat.compactAuto")}
      </span>
      <span className="agent-chat-command-detail">{detail}</span>
      {gauge ? (
        <span
          className="agent-chat-command-gauge"
          role="progressbar"
          aria-label={t("terminal.chat.commandGaugeLabel")}
          // 도는 동안은 `aria-valuenow`를 싣지 않는다 — 없는 값을 실으면 보조기술이 그것을
          // 진척률로 읽어 주고, 그 낭독은 화면보다 더 확신에 차 있다.
          {...(reclaimed === null ? {} : { "aria-valuenow": reclaimed, "aria-valuemin": 0, "aria-valuemax": 100 })}
        >
          <span
            className="agent-chat-command-gauge-fill"
            style={reclaimed === null ? undefined : { "--agent-chat-gauge-fill": `${reclaimed}%` } as React.CSSProperties}
          />
        </span>
      ) : null}
      {compact?.durationMs !== undefined ? (
        <span className="agent-chat-command-elapsed">{(compact.durationMs / 1000).toFixed(1)}s</span>
      ) : null}
      {boundary ? <span className="agent-chat-command-note">{t("terminal.chat.compactBoundaryNote")}</span> : null}
    </p>
  );
}

/** 턴 안에서 자식이 스스로 한 압축 한 자리를 정비 줄과 같은 문법으로 그린다. */
function ChatCompactionRow({ item, language }: { readonly item: AgentChatTurnItem; readonly language: "en" | "ko" }) {
  const pending = isPendingCompaction(item);
  return (
    <ChatCommandRow
      command={{
        name: "compact",
        trigger: item.compact?.trigger ?? "auto",
        ...(item.compact === undefined ? {} : { compact: item.compact }),
        ...(item.failed && item.text !== undefined ? { summary: item.text } : {}),
        ...(pending ? { phase: "compacting" as const } : {}),
      }}
      state={pending ? "working" : item.failed ? "error" : "done"}
      language={language}
    />
  );
}

// 턴은 props가 모두 안정적이다 — 패널 틀이 다시 그려질 때(모드 전환·정렬·줌) 수십 턴이 함께 다시 그려지지 않게 비교한다.
/** 큐에 있는 사람 말. 처리 전이므로 흐린 말풍선이고, 큐에서 빠지면(시작·취소) 이 자리도 걷힌다. */
function PendingPrompts({ queue, language }: { readonly queue: readonly AgentChatQueueEntry[]; readonly language: "en" | "ko" }) {
  const t = getT(language);
  const prompts = queue.filter(isPersonQueueEntry);
  if (prompts.length === 0) return null;
  return (
    <>
      {prompts.map((entry) => (
        <div key={entry.id} className="agent-chat-dispatch is-pending">
          <div className="agent-chat-dispatch-meta">
            <span>{t("terminal.chat.queuePending")}</span>
          </div>
          <div className="agent-chat-dispatch-bubble" data-agent-queue-id={entry.id}>
            <span className="agent-chat-dispatch-text">{entry.text.trim().length > 0 ? entry.text : t("terminal.chat.queueAttachments", { count: String(entry.attachments ?? 0) })}</span>
          </div>
        </div>
      ))}
    </>
  );
}

const ChatTurn = React.memo(function ChatTurn({
  turn,
  language,
  timeFormat,
  streaming,
  onAnswer,
  speaker = null,
  liveSpeaker = false,
  onRetry,
  openui = false,
  onOpenUISend,
  onOpenUIDraft,
}: {
  readonly speaker?: MobileConversationSpeaker | null;
  readonly liveSpeaker?: boolean;
  readonly onRetry?: () => void;
  readonly openui?: boolean;
  /** 사람이 누른 OpenUI 답을 이 표면의 기존 전송 경로로 보낸다. */
  readonly onOpenUISend?: (reply: string) => void;
  /** 사람이 누른 OpenUI 초안을 보내지 않고 입력창에 채운다. */
  readonly onOpenUIDraft?: (draft: string) => void;
  readonly turn: AgentChatTurn;
  readonly language: "en" | "ko";
  readonly timeFormat: Intl.DateTimeFormat;
  readonly streaming: boolean;
  readonly onAnswer: AgentChatViewState["answerAsk"];
}) {
  const t = getT(language);
  const mobileSurface = useMobileSurface();
  const view = splitAgentChatTurn(turn);
  const working = turn.state === "working";
  const [changesOpened, setChangesOpened] = React.useState(false);
  const toggleChanges = React.useCallback(() => { setChangesOpened((open) => !open); }, []);
  // 정비 명령은 대화가 아니다. 말풍선도 턴 노드도 경과 시계도 세우지 않는다 — 그 문법 전체가
  // "모델이 생각하고 있다"를 말하는데, 이 동작들은 세션 상태를 즉시 바꾸고 둘은 모델을 아예
  // 부르지 않는다. 한 줄이 지시와 진행과 결말을 함께 진다.
  if (turn.command) return <ChatCommandRow command={turn.command} state={turn.state} language={language} />;
  return (
    <>
      {turn.dispatch?.by?.kind === "plugin" ? (
        <div className="agent-chat-received-head">
          <OriginLine by={turn.dispatch.by} text={turn.dispatch.text} format={turn.dispatch.format} attachments={turn.dispatch.attachments} at={turn.dispatch.at} language={language} />
        </div>
      ) : turn.dispatch ? (
        <div className="agent-chat-dispatch">
          <div className="agent-chat-dispatch-meta">
            {/* "새 세션으로 전달" 배지는 퇴역했다 — 패널 컴포저가 주 경로가 되면서 들어온 문이
                더는 특기 사항이 아니고, 경로를 가르는 origin 와이어는 배지 하나 값이 아니다. */}
            {turn.dispatch.by ? <span className="chat-by-agent">{chatOriginLabel(turn.dispatch.by)}</span> : null}
            {turn.dispatch.at !== undefined ? <span>{timeFormat.format(new Date(turn.dispatch.at))}</span> : null}
            {turn.dispatch.undelivered ? <span className="agent-chat-undelivered" title={t("terminal.chat.undeliveredHint")}>{t("terminal.chat.undelivered")}</span> : null}
          </div>
          <div className={`agent-chat-dispatch-bubble${turn.dispatch.format === "markdown" ? " is-markdown" : ""}`} data-agent-queue-id={turn.dispatch.queueId}>
            {turn.dispatch.attachments && turn.dispatch.attachments.length > 0
              ? <ChatDispatchAttachments attachments={turn.dispatch.attachments} language={language} />
              : null}
            {/* 플러그인·다른 Objective 저자가 준 문면은 마크다운일 수 있다 — 자식에게 간 프롬프트와 별개인, 사람이 읽을 요약. */}
            {turn.dispatch.text
              ? turn.dispatch.format === "markdown"
                ? <StreamedMarkdown text={turn.dispatch.text} streaming={false} className="agent-chat-dispatch-md" language={language} />
                : <span className="agent-chat-dispatch-text"><ChatReferenceText text={turn.dispatch.text} references={turn.dispatch.references} language={language} /></span>
              : null}
          </div>
        </div>
      ) : null}
      {/* 닫힌 턴 뒤에 도착한 메시지는 다음 턴의 머리에 선다 — 접힘 밖이라 턴이 닫혀도 사라지지 않는다. */}
      {view.received.length > 0 ? (
        <div className="agent-chat-received-head">
          {view.received.map((item) => <ReceivedLine key={item.id} item={item} language={language} />)}
        </div>
      ) : null}
      {turn.items.length > view.received.length || working || view.answer !== null ? (
        <div className={`agent-chat-turn is-${turn.state}`}>
          <div className="agent-chat-turn-body">
            {working ? (
              <div className="agent-chat-turn-head">
                <TurnElapsedLabel turn={turn} language={language} />
              </div>
            ) : null}
            <ChangeStrip changes={view.changes} language={language} opened={changesOpened} onToggle={toggleChanges} />
            {view.messages.map((item, at) => {
              if (item.type === "text") return <StreamedMarkdown key={at} text={item.text ?? ""} streaming={false} className="agent-chat-stream markdown-body" siteLinks language={language} />;
              if (item.type === "inject") {
                return item.by?.kind === "plugin"
                  ? <OriginLine key={at} by={item.by} text={item.text ?? ""} format={item.format} attachments={item.attachments} at={item.at} language={language} />
                  : <InjectLine key={at} item={item} language={language} />;
              }
              if (item.type === "received") {
                return <ReceivedLine key={at} item={item} language={language} />;
              }
              if (item.type === "compact") {
                return <ChatCompactionRow key={at} item={item} language={language} />;
              }
              return item.type === "ask" && item.ask
                ? <AskCard key={`ask-${item.ask.id}`} ask={item.ask} language={language} onAnswer={onAnswer} />
                : null;
            })}
            {view.streamingText !== null ? (
              <SpeakerRow speaker={speaker} live={liveSpeaker} named>
                <StreamedMarkdown
                  className="agent-chat-stream markdown-body"
                  siteLinks
                  text={view.streamingText}
                  streaming={working && streaming}
                  language={language}
                  openui={openui}
                  {...(openui && onOpenUISend ? { onOpenUISend } : {})}
                  {...(openui && onOpenUIDraft ? { onOpenUIDraft } : {})}
                />
              </SpeakerRow>
            ) : null}
            {!working && view.answer !== null ? (
              <SpeakerRow speaker={speaker} live={liveSpeaker} named={view.streamingText === null}>
                <div className="agent-chat-answer">
                  <div className="agent-chat-answer-kicker">{t("terminal.chat.answerLabel")}</div>
                  <StreamedMarkdown
                    className="agent-chat-answer-body markdown-body"
                    siteLinks
                    text={view.answer}
                    streaming={false}
                    language={language}
                    openui={openui}
                    {...(openui && onOpenUISend ? { onOpenUISend } : {})}
                    {...(openui && onOpenUIDraft ? { onOpenUIDraft } : {})}
                  />
                  {mobileSurface && !speaker ? <AnswerActions text={view.answer} language={language} {...(onRetry ? { onRetry } : {})} /> : null}
                </div>
              </SpeakerRow>
            ) : null}
            {!working && view.answer !== null && mobileSurface && speaker
              ? <AnswerActions text={view.answer} language={language} {...(onRetry ? { onRetry } : {})} />
              : null}
          </div>
        </div>
      ) : null}
    </>
  );
});

interface MobileConversationSpeaker {
  readonly speaker: ConversationSpeaker;
  readonly named: boolean;
}

/** 목표 대화(보드)의 뿌리, 곧 지휘관 Objective 인가 — 조합 루트가 묶은 클러스터 원천의 기존 판정을 그대로 구독한다. */
function useObjectiveCommander(objectiveId: string): boolean {
  const read = React.useCallback(() => isGroupConversationRoot(objectiveId), [objectiveId]);
  return React.useSyncExternalStore(subscribeGroupClusters, read, read);
}

function useMobileConversationSpeaker(objectiveId: string, language: "en" | "ko", enabled: boolean): MobileConversationSpeaker | null {
  const subscribe = React.useCallback((listener: () => void) => {
    const disposeClusters = subscribeGroupClusters(listener);
    const disposeConsole = subscribeConsoleState(listener);
    return () => { disposeClusters(); disposeConsole(); };
  }, []);
  const read = React.useCallback(
    () => isGroupConversationRoot(objectiveId) || getConsoleState().nestedObjectiveRecords.some((objectiveRecord) => objectiveRecord.parentObjectiveId === objectiveId),
    [objectiveId],
  );
  const groupRoot = React.useSyncExternalStore(subscribe, read, read);
  return React.useMemo(() => {
    if (!enabled) return null;
    return {
      speaker: { kind: "commander", name: getGroupT(language)("group.commander"), objectiveId },
      named: groupRoot,
    };
  }, [enabled, groupRoot, language, objectiveId]);
}

function SpeakerRow({ speaker, live, named, children }: {
  readonly speaker: MobileConversationSpeaker | null;
  readonly live: boolean;
  readonly named: boolean;
  readonly children: React.ReactNode;
}) {
  if (!speaker) return <>{children}</>;
  return (
    <div className="agent-chat-speaker-row">
      <span className="agent-chat-speaker-mark">
        {live ? <LiveSpeakerMark speaker={speaker.speaker} participants={[]} /> : <SpeakerMark speaker={speaker.speaker} />}
      </span>
      <div className="agent-chat-speaker-box">
        {speaker.named && named ? <SpeakerName speaker={speaker.speaker} className="agent-chat-speaker-name" avatarTone /> : null}
        {children}
      </div>
    </div>
  );
}

function AnswerActions({ text, language, onRetry }: { readonly text: string; readonly language: "en" | "ko"; readonly onRetry?: () => void }) {
  const t = getT(language);
  const [copy, setCopy] = React.useState<{ readonly state: "idle" | "copied" | "failed"; readonly seq: number }>({ state: "idle", seq: 0 });
  React.useEffect(() => {
    if (copy.state === "idle") return;
    const timer = window.setTimeout(() => setCopy((current) => ({ state: "idle", seq: current.seq })), copy.state === "copied" ? 1600 : 3000);
    return () => window.clearTimeout(timer);
  }, [copy]);
  const requestRef = React.useRef(0);
  const doCopy = () => {
    requestRef.current += 1;
    const request = requestRef.current;
    const settle = (state: "copied" | "failed") => {
      if (request !== requestRef.current) return;
      setCopy((current) => ({ state, seq: current.seq + 1 }));
    };
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") { settle("failed"); return; }
    let write: Promise<void>;
    try { write = clipboard.writeText(text); } catch { settle("failed"); return; }
    void write.then(() => settle("copied"), () => settle("failed"));
  };
  const label = copy.state === "copied" ? t("terminal.mobile.copied") : copy.state === "failed" ? t("terminal.mobile.copyFailed") : t("terminal.mobile.copy");
  return (
    <div className="agent-chat-answer-actions">
      <button type="button" className="agent-chat-answer-action" aria-label={label} onClick={doCopy}>
        <MobileGlyph name={copy.state === "copied" ? "check" : copy.state === "failed" ? "info" : "copy"} size={18} />
      </button>
      {onRetry ? (
        <button type="button" className="agent-chat-answer-action" aria-label={t("terminal.mobile.retry")} onClick={onRetry}>
          <MobileGlyph name="retry" size={18} />
        </button>
      ) : null}
      <span className="agent-chat-sr-only" aria-live="polite">{copy.state === "idle" ? "" : label}</span>
    </div>
  );
}

/** 진행 중 턴 헤드의 라이브 티커 — 시각 전용이라 라이브 리전이 아니다(매초 재낭독 방지).
 *  집계 줄과 같은 명도 물결을 진다: 둘 다 "이 턴이 아직 살아 있다"를 말하므로 같은 어휘다. */
function TurnElapsedLabel({
  turn,
  language,
}: {
  readonly turn: AgentChatTurn;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const elapsedMs = useTurnElapsedMs(turn.startedAt, turn.state === "working");
  return (
    <span className="agent-chat-turn-clock" aria-hidden="true">
      {t("terminal.chat.turnWorking", { elapsed: formatElapsed(elapsedMs) })}
    </span>
  );
}

/** 목록이 대화를 밀어내기 시작하는 지점. 그 위는 접고, 편 상태는 이 턴이 화면에 있는 동안만 산다. */
const CHANGE_ROWS_VISIBLE = 6;

/** 큰 것부터 — 이 턴이 무엇을 크게 건드렸는지가 먼저 읽힌다. 같은 몫이면 이름 순으로 자리를 굳힌다. */
function orderedChanges(changes: readonly AgentChatChange[]): readonly AgentChatChange[] {
  return [...changes].sort((a, b) => {
    const weight = (b.added + b.removed) - (a.added + a.removed);
    return weight !== 0 ? weight : a.file.localeCompare(b.file);
  });
}

/**
 * 경로의 허리를 접는다 — 줄 끝을 자르는 ellipsis는 하필 파일명을 먹고, 파일명은 이 줄이
 * 말하려는 것 자체다. 첫 마디와 마지막 마디는 "어느 갈래의 어느 자리"를 말하므로 남긴다.
 * 접힌 줄에도 전체 경로는 hover로 남는다.
 */
function foldedDirectory(file: string): string {
  const cut = file.lastIndexOf("/");
  if (cut < 0) return "";
  const segments = file.slice(0, cut).split("/");
  if (segments.length <= 2) return `${segments.join("/")}/`;
  return `${segments[0]}/…/${segments.at(-1)}/`;
}

/**
 * 이 턴이 건드린 파일 — 턴 맨 위에 선다. 도구의 나열보다 먼저 읽히는 것은 "무엇이 남았는가"다.
 * 줄 수는 쓰기 도구의 입력에서 서버가 접어 보낸 값이고, 파일 본문은 스트림에 실리지 않는다.
 *
 * 파일 하나가 한 줄이다. 칩으로 흩어 놓으면 wrap 때문에 같은 자리에 오는 숫자가 없어 "어느
 * 파일이 컸는가"를 눈이 세어야 했다 — 지금은 두 열이 오른쪽에 고정되고 0은 숫자를 쓰지 않는다.
 *
 * 펼침은 자기 것이 아니라 턴의 것이다. 라이브 목록과 접힘 안 목록은 트리의 다른 자리에 서므로
 * 턴이 완료로 넘어가는 순간 이 컴포넌트는 remount된다 — 상태를 안에 두면 방금 펼친 목록이
 * 그 전환 한 번에 다시 접힌다. 턴이 들고 있으면 같은 턴 안에서 살아남고, 다음 턴은 제 상태로 시작한다.
 */
function ChangeStrip({
  changes,
  language,
  opened,
  onToggle,
}: {
  readonly changes: readonly AgentChatChange[];
  readonly language: "en" | "ko";
  readonly opened: boolean;
  readonly onToggle: () => void;
}) {
  const t = getT(language);
  if (changes.length === 0) return null;
  const ordered = orderedChanges(changes);
  const hidden = ordered.length - CHANGE_ROWS_VISIBLE;
  const rows = opened || hidden <= 0 ? ordered : ordered.slice(0, CHANGE_ROWS_VISIBLE);
  return (
    <div className={`agent-chat-changes${ordered.some((change) => (change.written ?? 0) > 0) ? " has-written" : ""}`} aria-label={t("terminal.chat.changesAria")}>
      {rows.map((change) => {
        const directory = foldedDirectory(change.file);
        const content = <>
          <span className="agent-chat-change-path" title={change.file}>
            {directory.length > 0 ? <span className="agent-chat-change-dir">{directory}</span> : null}
            <span className="agent-chat-change-name">{change.file.slice(change.file.lastIndexOf("/") + 1)}</span>
          </span>
          {/* Edit의 old/new와 Write의 입력은 서로 다른 숫자다. 어느 것도 git diff가 아니다. */}
          {change.added > 0 ? <span className="agent-chat-change-add">+{change.added}</span> : null}
          {change.removed > 0 ? <span className="agent-chat-change-del">−{change.removed}</span> : null}
          {(change.written ?? 0) > 0 ? <span className="agent-chat-change-written">{change.added > 0 || change.removed > 0 ? "· " : ""}{t("terminal.chat.writtenLines", { count: change.written ?? 0 })}</span> : null}
          {change.added === 0 && change.removed === 0 && (change.written ?? 0) === 0 ? <span className="agent-chat-change-nil" aria-hidden="true">·</span> : null}
        </>;
        return <div key={change.file} className="agent-chat-change" title={t("terminal.chat.changeCounts")}>{content}</div>;
      })}
      {hidden > 0 ? (
        <button
          type="button"
          className="agent-chat-changes-more"
          aria-expanded={opened}
          onClick={onToggle}
        >
          {opened
            ? t("terminal.chat.changesFewer")
            : hidden === 1
              ? t("terminal.chat.changesMore_one", { count: hidden })
              : t("terminal.chat.changesMore_other", { count: hidden })}
        </button>
      ) : null}
    </div>
  );
}

/**
 * 다른 세션이 보낸 메시지 한 줄. 접히면 보낸 세션과 본문의 짧은 첫 줄을 함께 읽고,
 * 펼치면 축약을 숨기고 전체 본문을 읽는다.
 */
function ReceivedLine({
  item,
  language,
}: {
  readonly item: AgentChatTurnItem;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const text = item.text ?? "";
  const firstLine = text.trim().split(/\r?\n/, 1)[0]?.replace(/\s+/g, " ") ?? "";
  const preview = `${firstLine.slice(0, 160)}${text.trim().length > firstLine.length || firstLine.length > 160 ? "…" : ""}`;
  const line = (
    <span className="agent-chat-tally-text agent-chat-received-text">
      <span className="agent-chat-tally-clause">
        <span className="agent-chat-tally-glyph" aria-hidden="true"><AgentGlyph name="fetch" /></span>
        <span>{t("terminal.chat.received")}</span>
      </span>
      <span className="agent-chat-tally-sep" aria-hidden="true">·</span>
      <span className="agent-chat-tally-name" title={rosterSenderLabel(item.from ?? "", language)}>{rosterSenderLabel(item.from ?? "", language)}</span>
      {preview ? <><span className="agent-chat-tally-sep agent-chat-received-preview" aria-hidden="true">·</span><span className="agent-chat-received-preview agent-chat-received-excerpt">{preview}</span></> : null}
    </span>
  );
  // 펼칠 본문이 없으면 눌리는 척하지 않는다 — 집계 줄과 같은 규칙이다.
  if (text.trim().length === 0) return <div className="agent-chat-tally">{line}</div>;
  return (
    <details className="agent-chat-tally-fold">
      <summary className="agent-chat-tally">
        {line}
        <ChevronGlyph direction="down" className="agent-chat-tally-chev" />
      </summary>
      <div className="agent-chat-tally-body">
        <StreamedMarkdown text={text} streaming={false} className="agent-chat-received-body markdown-body" language={language} />
      </div>
    </details>
  );
}

const ORIGIN_TIME_FORMATS = {
  en: new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "2-digit", minute: "2-digit" }),
};

/**
 * 플러그인이 대신 보낸 말 한 줄 — 받은 메시지와 같은 문법으로 대화 왼편에 선다. 사람의 말풍선이 아니다:
 * 프롬프트는 모델의 몫이라 보이지 않고, 플러그인이 표시 문면으로 준 것(목표라면 사람이 덧붙인 말)만 본문이 된다.
 * 본문이 없으면 출처와 시각만 서고 눌리지 않는다. 본문이 있으면 펼친 채로 서고 접으면 첫 줄 조각이 남는다.
 * 턴을 연 말(dispatch)이든 도는 턴이 도중에 읽은 말(inject)이든 같은 줄이다 — 출처가 같은 말은 같게 읽힌다.
 */
function OriginLine({
  by,
  text,
  format,
  attachments,
  at,
  language,
}: {
  readonly by: AgentChatPluginOrigin;
  readonly text: string;
  readonly format: "markdown" | undefined;
  readonly attachments?: readonly AgentChatAttachment[];
  readonly at: number | undefined;
  readonly language: "en" | "ko";
}) {
  const body = text.trim();
  const excerpt = originExcerpt(body);
  const line = (
    <span className="agent-chat-tally-text agent-chat-received-text">
      <OriginMark by={by} language={language} className="agent-chat-tally-clause agent-chat-origin-source" />
      {excerpt ? <><span className="agent-chat-tally-sep agent-chat-received-preview" aria-hidden="true">·</span><span className="agent-chat-received-preview agent-chat-received-excerpt">{excerpt}</span></> : null}
    </span>
  );
  const time = at !== undefined ? <span className="agent-chat-origin-time">{ORIGIN_TIME_FORMATS[language].format(new Date(at))}</span> : null;
  if (body.length === 0 && !attachments?.length) return <div className="agent-chat-tally agent-chat-origin">{line}{time}</div>;
  return (
    <details className="agent-chat-tally-fold agent-chat-origin-fold" open>
      <summary className="agent-chat-tally agent-chat-origin">
        {line}
        {time}
        <ChevronGlyph direction="down" className="agent-chat-tally-chev" />
      </summary>
      <div className="agent-chat-origin-body">
        {attachments?.length ? <ChatDispatchAttachments attachments={attachments} language={language} /> : null}
        {format === "markdown"
          ? <StreamedMarkdown text={body} streaming={false} className="agent-chat-received-body markdown-body" language={language} />
          : <div className="agent-chat-origin-plain">{body}</div>}
      </div>
    </details>
  );
}

/**
 * 도는 턴이 도중에 집어간 사용자의 말 한 줄.
 *
 * 턴을 여는 말풍선과 같은 모양을 쓰지 않는다 — 그 모양은 "여기서 턴이 시작했다"는 뜻이고,
 * 이 말은 이미 돌던 턴이 읽은 것이다. 대화 폭에 맞춰 서되 캡션 하나가 그 차이를 말한다.
 *
 * 색은 중립이다. 신호 채널(aurora·coral)은 상태를 말하는 자리이고, 사용자가 말을 보탠 것은
 * 상태가 아니다 — 그 자리를 빌리면 이 줄이 경보로 읽힌다.
 */
function InjectLine({
  item,
  language,
}: {
  readonly item: AgentChatTurnItem;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  return (
    <div className="agent-chat-turn-inject" data-agent-queue-id={item.queueId}>
      <span className="agent-chat-turn-inject-caption">{t("terminal.chat.injectCaption")}</span>
      {item.attachments?.length ? <ChatDispatchAttachments attachments={item.attachments} language={language} /> : null}
      {item.format === "markdown"
        ? <StreamedMarkdown text={item.text ?? ""} streaming={false} className="agent-chat-turn-inject-body agent-chat-dispatch-md" language={language} />
        : item.text ? <div className="agent-chat-turn-inject-body"><ChatReferenceText text={item.text} references={item.references} language={language} /></div> : null}
    </div>
  );
}

/**
 * 모델이 멈춰 서서 물은 자리.
 *
 * 이 카드의 입력은 대화 입력창이 아니다 — 새 턴을 만들지 않고, 지금 이 질문에만 살며, 답하면
 * 사라진다. 지시를 보내는 경로는 그대로 새 세션 하나다.
 *
 * 대기에는 만료가 없다(제품 결정). 그래서 나가는 문이 언제나 하나 있어야 한다: 질문에는
 * "답하지 않기", 계획에는 "수정 요청". 후자는 되돌림이 아니라 되묻기라, 모델이 계획을 고쳐 다시 낸다.
 */
function AskCard({
  ask,
  language,
  onAnswer,
}: {
  readonly ask: AgentChatAsk;
  readonly language: "en" | "ko";
  readonly onAnswer: AgentChatViewState["answerAsk"];
}) {
  const t = getT(language);
  const [picks, setPicks] = React.useState<readonly (readonly string[])[]>(() => ask.questions.map(() => []));
  const [free, setFree] = React.useState<readonly string[]>(() => ask.questions.map(() => ""));
  const [note, setNote] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const mobileSurface = useMobileSurface();

  if (ask.outcome !== undefined) return <AskSettled ask={ask} language={language} />;

  const send = async (body: Parameters<AgentChatViewState["answerAsk"]>[0]): Promise<void> => {
    setPending(true);
    setFailed(false);
    try {
      await onAnswer(body);
    } catch {
      // 카드는 자리에 남는다 — 실패로 카드를 걷으면 대기는 계속되는데 답할 방법이 사라진다.
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  if (ask.form === "plan") {
    return (
      <div className="agent-chat-ask is-plan">
        <div className="agent-chat-ask-head">
          <span className="agent-chat-ask-badge">
            <span className="agent-chat-ask-dot" aria-hidden="true" />
            {t("terminal.chat.ask.planBadge")}
          </span>
        </div>
        <StreamedMarkdown
          className="agent-chat-ask-plan markdown-body"
          text={ask.plan ?? ""}
          streaming={false}
          language={language}
        />
        <div className="agent-chat-ask-free">
          <input
            className="agent-chat-ask-input"
            type="text"
            value={note}
            disabled={pending}
            placeholder={t("terminal.chat.ask.revisePlaceholder")}
            aria-label={t("terminal.chat.ask.reviseAria")}
            onChange={(event) => { setNote(event.target.value); }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || note.trim().length === 0) return;
              event.preventDefault();
              void send({ askId: ask.id, message: note.trim() });
            }}
          />
          <button
            type="button"
            className="agent-chat-ask-send is-quiet"
            disabled={pending || note.trim().length === 0}
            onClick={() => { void send({ askId: ask.id, message: note.trim() }); }}
          >
            {t("terminal.chat.ask.revise")}
          </button>
        </div>
        <div className="agent-chat-ask-foot">
          {/* 승인은 "본 것에 동의한다"는 뜻이다. 계획이 잘려 보여 주지 못한 단계가 있으면 그 문을
              열지 않는다 — 앞부분만 보고 누른 승인이 전문을 통과시키기 때문이다. 대신 수정 요청은
              열려 있어, 더 짧은 계획을 받아 볼 수 있다. */}
          <button
            type="button"
            className="agent-chat-ask-send"
            disabled={pending || ask.truncated === true}
            onClick={() => { void send({ askId: ask.id, approve: true }); }}
          >
            {t("terminal.chat.ask.approve")}
          </button>
          <span className="agent-chat-ask-hint">
            {ask.truncated === true ? t("terminal.chat.ask.planTruncated") : t("terminal.chat.ask.approveHint")}
          </span>
        </div>
        {failed ? <div className="agent-chat-ask-error">{t("terminal.chat.ask.failed")}</div> : null}
      </div>
    );
  }

  const values = ask.questions.map((question, index) => {
    const typed = (free[index] ?? "").trim();
    if (typed.length > 0) return typed;
    return (picks[index] ?? []).join(", ");
  });
  const complete = values.every((value) => value.length > 0);
  // 다중 선택은 값이 생긴 뒤에도 더 고를 수 있어야 하므로 자동 전송에서 뺀다. 모바일은 고른 뒤 「답 보내기」로 확정한다.
  const autoSend = !mobileSurface && !ask.questions.some((question) => question.multiSelect);

  const submit = (next: readonly string[]): void => {
    void send({ askId: ask.id, answers: [...next] });
  };

  const choose = (index: number, label: string, multi: boolean): void => {
    const current = picks[index] ?? [];
    const nextPicks = picks.map((entry, at) => {
      if (at !== index) return entry;
      if (!multi) return [label];
      return current.includes(label) ? current.filter((value) => value !== label) : [...current, label];
    });
    setPicks(nextPicks);
    if (!autoSend) return;
    const nextValues = ask.questions.map((question, at) => {
      const typed = (free[at] ?? "").trim();
      if (typed.length > 0) return typed;
      return (nextPicks[at] ?? []).join(", ");
    });
    if (nextValues.every((value) => value.length > 0)) submit(nextValues);
  };

  return (
    <div className="agent-chat-ask">
      {ask.questions.map((question, index) => (
        <AskQuestion
          key={index}
          question={question}
          index={index}
          total={ask.questions.length}
          picks={picks[index] ?? []}
          free={free[index] ?? ""}
          disabled={pending}
          language={language}
          mobile={mobileSurface}
          onClearPicks={() => { setPicks(picks.map((entry, at) => (at === index ? [] : entry))); }}
          onChoose={(label) => { choose(index, label, question.multiSelect); }}
          onType={(value) => { setFree(free.map((entry, at) => (at === index ? value : entry))); }}
        />
      ))}
      <div className="agent-chat-ask-foot">
        <button
          type="button"
          className="agent-chat-ask-mini"
          disabled={pending}
          onClick={() => { void send({ askId: ask.id }); }}
        >
          {t("terminal.chat.ask.dismiss")}
        </button>
        {!autoSend || values.some((value, index) => (free[index] ?? "").trim().length > 0) ? (
          <button
            type="button"
            className="agent-chat-ask-send"
            disabled={pending || !complete}
            onClick={() => { submit(values); }}
          >
            {t("terminal.chat.ask.send")}
          </button>
        ) : null}
        <span className="agent-chat-ask-hint">{t("terminal.chat.ask.hint")}</span>
      </div>
      {failed ? <div className="agent-chat-ask-error">{t("terminal.chat.ask.failed")}</div> : null}
    </div>
  );
}

function AskQuestion({
  question,
  index,
  total,
  picks,
  free,
  disabled,
  language,
  mobile = false,
  onClearPicks,
  onChoose,
  onType,
}: {
  readonly question: AgentChatQuestion;
  readonly index: number;
  readonly total: number;
  readonly picks: readonly string[];
  readonly free: string;
  readonly disabled: boolean;
  readonly language: "en" | "ko";
  readonly mobile?: boolean;
  readonly onClearPicks?: () => void;
  readonly onChoose: (label: string) => void;
  readonly onType: (value: string) => void;
}) {
  const t = getT(language);
  const [ownOpen, setOwnOpen] = React.useState(false);
  const own = mobile && (ownOpen || free.length > 0);
  if (mobile) {
    return (
      <div className="agent-chat-ask-question">
        <div className="agent-chat-ask-head">
          <span className="agent-chat-ask-badge">
            <span className="agent-chat-ask-dot" aria-hidden="true" />
            {t("terminal.chat.ask.questionBadge")}
          </span>
          {total > 1 ? <span className="agent-chat-ask-counter">{t("terminal.chat.ask.counter", { index: index + 1, total })}</span> : null}
        </div>
        {question.header ? <p className="agent-chat-ask-caption">{question.header}</p> : null}
        <p className="agent-chat-ask-text">{question.question}</p>
        {question.multiSelect ? <p className="agent-chat-ask-multi">{t("terminal.mobile.multiHint")}</p> : null}
        <div className="agent-chat-ask-options">
          {question.options.map((option) => {
            const chosen = !own && picks.includes(option.label);
            return (
              <button
                key={option.label}
                type="button"
                className="agent-chat-ask-option"
                disabled={disabled}
                aria-pressed={chosen}
                onClick={() => {
                  if (own) { setOwnOpen(false); onType(""); }
                  onChoose(option.label);
                }}
              >
                <span className={`agent-chat-ask-radio${question.multiSelect ? " is-multi" : ""}`} aria-hidden="true" />
                <span className="agent-chat-ask-option-label">{option.label}</span>
                {option.description ? <span className="agent-chat-ask-option-desc">{option.description}</span> : null}
              </button>
            );
          })}
          <button
            type="button"
            className="agent-chat-ask-option"
            disabled={disabled}
            aria-pressed={own}
            onClick={() => { setOwnOpen(true); onClearPicks?.(); }}
          >
            <span className={`agent-chat-ask-radio${question.multiSelect ? " is-multi" : ""}`} aria-hidden="true" />
            <span className="agent-chat-ask-option-label">{t("terminal.mobile.ownAnswer")}</span>
          </button>
        </div>
        {own ? (
          <textarea
            className="agent-chat-ask-input agent-chat-ask-own"
            value={free}
            disabled={disabled}
            rows={3}
            placeholder={t("terminal.chat.ask.freePlaceholder")}
            aria-label={t("terminal.chat.ask.freeAria")}
            onChange={(event) => { onType(event.target.value); }}
          />
        ) : null}
      </div>
    );
  }
  return (
    <div className="agent-chat-ask-question">
      <div className="agent-chat-ask-head">
        <span className="agent-chat-ask-badge">
          <span className="agent-chat-ask-dot" aria-hidden="true" />
          {question.header}
        </span>
        {total > 1 ? (
          <span className="agent-chat-ask-counter">{t("terminal.chat.ask.counter", { index: index + 1, total })}</span>
        ) : null}
      </div>
      <p className="agent-chat-ask-text">{question.question}</p>
      <div className="agent-chat-ask-options">
        {question.options.map((option) => {
          const chosen = picks.includes(option.label);
          return (
            <button
              key={option.label}
              type="button"
              className="agent-chat-ask-option"
              disabled={disabled}
              // 단일 선택도 고른 상태를 말해야 한다. 질문이 둘 이상이면 전부 채워야 전송되므로,
              // 그 사이 고른 답이 화면에도 스크린 리더에도 남지 않으면 무엇을 골랐는지 잃는다.
              aria-pressed={chosen}
              onClick={() => { onChoose(option.label); }}
            >
              <span className="agent-chat-ask-option-label">{option.label}</span>
              {option.description ? <span className="agent-chat-ask-option-desc">{option.description}</span> : null}
            </button>
          );
        })}
      </div>
      <div className="agent-chat-ask-free">
        <input
          className="agent-chat-ask-input"
          type="text"
          value={free}
          disabled={disabled}
          placeholder={t("terminal.chat.ask.freePlaceholder")}
          aria-label={t("terminal.chat.ask.freeAria")}
          onChange={(event) => { onType(event.target.value); }}
        />
      </div>
    </div>
  );
}

/** 답한 뒤의 한 줄 — 스텝 문법에 합류한다. 무엇으로 갈렸는지가 이 턴의 증거로 남는다. */
function AskSettled({
  ask,
  language,
}: {
  readonly ask: AgentChatAsk;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const mobileSurface = useMobileSurface();
  const settled = ask.outcome === "answered" || ask.outcome === "approved";
  const rows = ask.answers && ask.answers.length > 0
    ? ask.answers
    : [{
      header: ask.form === "plan" ? t("terminal.chat.ask.planBadge") : t("terminal.chat.ask.questionBadge"),
      value: t(`terminal.chat.ask.outcome.${ask.outcome ?? "dismissed"}` as Parameters<typeof t>[0]),
    }];
  if (mobileSurface) {
    return (
      <>
        {rows.map((row, index) => (
          <p key={index} className="agent-chat-ask-settled-line">{t("terminal.mobile.answered", { value: row.value })}</p>
        ))}
      </>
    );
  }
  return (
    <>
      {rows.map((row, index) => (
        <div key={index} className={`agent-chat-ask-settled${settled ? "" : " is-open"}`}>
          <span className="agent-chat-ask-settled-mark" aria-hidden="true">{settled ? <MenuCheckGlyph /> : "✕"}</span>
          <span className="agent-chat-ask-settled-head">{row.header}</span>
          <span aria-hidden="true">→</span>
          <span className="agent-chat-ask-settled-value">{row.value}</span>
          {ask.by ? <span className="chat-by-agent">{chatOriginLabel(ask.by)}</span> : null}
        </div>
      ))}
    </>
  );
}

/**
 * 시트를 접는 ×. 공유 AgentGlyph 표에는 닫기가 없고, 이 한 자리를 위해 그 표를 늘리면 도구
 * 계열 어휘에 창 컨트롤이 섞인다 — 획은 여기서 진다.
 */
function CloseGlyph() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path d="M1.5 1.5 L10.5 10.5 M10.5 1.5 L1.5 10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function settledLabel(count: number, t: ReturnType<typeof getT>): string {
  return count === 1
    ? t("terminal.chat.stripSettled_one", { count })
    : t("terminal.chat.stripSettled_other", { count });
}

function JobGlyph({ kind }: { readonly kind: AgentChatJobKind }) {
  return <AgentGlyph name={kind === "agent" ? "delegate" : kind === "shell" ? "run" : kind === "workflow" ? "workflow" : "other"} />;
}

function jobKindLabel(kind: AgentChatJobKind, language: "en" | "ko"): string {
  return getT(language)(`terminal.chat.jobKind.${kind}` as Parameters<ReturnType<typeof getT>>[0]);
}

/**
 * 결말 한 줄. 열려 있으면 실행 중, 닫혔는데 결말 보고가 없으면 **미상**이다 — 그 자리에
 * 완료를 적는 것이 이 표면 전체가 고치려는 거짓말이다.
 */
function jobOutcome(job: AgentChatJob, language: "en" | "ko"): string {
  const t = getT(language);
  if (job.open) return t("terminal.chat.jobOpen");
  if (job.status === "completed") return t("terminal.chat.jobCompleted");
  if (job.status === "failed") return t("terminal.chat.jobFailed");
  if (job.status === "stopped") return t("terminal.chat.jobStopped");
  return t("terminal.chat.jobUnknown");
}

function jobStateClass(job: AgentChatJob): string {
  if (job.open) return "is-open";
  if (job.status === "completed") return "is-done";
  if (job.status === "failed") return "is-fail";
  if (job.status === "stopped") return "is-stopped";
  return "is-unknown";
}

function jobMetaParts(job: AgentChatJob, language: "en" | "ko"): readonly string[] {
  const t = getT(language);
  const parts: string[] = [jobKindLabel(job.kind, language)];
  if (job.who !== undefined) parts.push(job.who);
  if (job.tokens !== undefined && job.tokens > 0) parts.push(t("terminal.chat.jobTokens", { count: formatCount(job.tokens) }));
  if (job.tools !== undefined && job.tools > 0) parts.push(t("terminal.chat.jobTools", { count: job.tools }));
  if (job.durationMs !== undefined && job.durationMs > 0) parts.push(formatDuration(job.durationMs));
  return parts;
}

/**
 * 작업 면의 잡 한 줄. 누르면 그 잡의 상세로 간다.
 *
 * 예전에는 카드였다 — 테두리를 두르고 제목 줄과 메타 줄을 따로 든 57px짜리 상자였고, 열일곱
 * 건이면 목록이 1,097px이라 62%짜리 시트에 여덟 건이 채 서지 못했다(실측). 카드의 둘째 줄이
 * 들던 값(종류·누구·토큰·도구·소요)은 이 줄의 꼬리로 옮겨 오른쪽에 정렬된다: 같은 사실이
 * 한 줄에 들어가고, 테두리 열일곱 겹이 헤어라인 한 겹으로 준다.
 *
 * 도는 잡만 둘째 줄을 지킨다 — "지금 무엇을"은 열지 않고도 답이 나와야 하는 질문이고, 그 답을
 * 꼬리에 밀어 넣으면 제목과 같은 폭을 다툰다.
 */
function JobRow({
  job,
  language,
  onOpen,
}: {
  readonly job: AgentChatJob;
  readonly language: "en" | "ko";
  readonly onOpen: (id: string) => void;
}) {
  const t = getT(language);
  const now = job.open && (job.lastTool !== undefined || job.note !== undefined);
  return (
    <button
      type="button"
      className={`agent-chat-job-row ${jobStateClass(job)}${now ? " has-now" : ""}`}
      aria-label={t("terminal.chat.workOpenAria")}
      onClick={() => onOpen(job.id)}
    >
      <span className="agent-chat-job-line">
        {job.open
          ? <span className="agent-chat-step-orbit" aria-hidden="true" />
          : <span className="agent-chat-job-mark" aria-hidden="true">{job.status === "failed" ? "✕" : job.status === "completed" ? <MenuCheckGlyph /> : "·"}</span>}
        <span className="agent-chat-job-glyph" aria-hidden="true"><JobGlyph kind={job.kind} /></span>
        <span className="agent-chat-job-title">{job.title}</span>
        <span className="agent-chat-job-tail">
          {/* 종류는 가지 머리가 이미 말했으므로 꼬리에서 뺀다 — 같은 사실을 한 줄 안에서 두 번
              읽게 하지 않는다. 남는 것은 그 잡만 아는 값이다. */}
          {jobMetaParts(job, language).slice(1).map((part, index) => (
            <React.Fragment key={index}>
              {index > 0 ? <span aria-hidden="true">·</span> : null}
              <span>{part}</span>
            </React.Fragment>
          ))}
          {job.kind === "workflow" && job.stages.length > 0 ? <StageDots stages={job.stages} /> : null}
          <span className="agent-chat-job-outcome">{jobOutcome(job, language)}</span>
          <ChevronGlyph direction="right" className="agent-chat-job-chev" />
        </span>
      </span>
      {now ? (
        <span className="agent-chat-job-now">
          <span className="agent-chat-step-orbit" aria-hidden="true" />
          <span className="agent-chat-job-now-verb">
            {job.lastTool !== undefined ? runningVerb(job.lastTool, language) : job.note}
          </span>
          {job.lastTool !== undefined && job.note !== undefined ? (
            <span className="agent-chat-job-now-note">{job.note}</span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}

/** 작업 면에서 끝난 잡이 갈리는 가지의 순서. 목록에 없는 종류는 가지를 세우지 않는다. */
const JOB_KIND_ORDER: readonly AgentChatJobKind[] = ["agent", "shell", "workflow", "other"];

/**
 * 끝난 잡을 종류로 가르는 가지들.
 *
 * 가지 머리는 접힌 채로도 자기 안의 실패 수를 말한다 — 그러지 않으면 접기가 손댈 것을 감춘다.
 * 가지 안의 순서는 도착한 순서 그대로이고, 가지 **사이**의 시간 순서는 이 갈래가 잃는 것이다
 * (그 대가로 "무슨 종류의 일이 얼마나 돌았나"가 한눈에 온다).
 */
function SettledBranches({
  jobs,
  language,
  onOpen,
}: {
  readonly jobs: readonly AgentChatJob[];
  readonly language: "en" | "ko";
  readonly onOpen: (id: string) => void;
}) {
  const t = getT(language);
  // 접힘은 세션 안에서만 산다 — 시트 높이와 같은 급의 값이라 다음 Objective까지 따라가면
  // 그쪽에서 처음 여는 사람이 남의 접힘을 물려받는다.
  const [closed, setClosed] = React.useState<ReadonlySet<AgentChatJobKind>>(() => new Set());
  const branches = JOB_KIND_ORDER.flatMap((kind) => {
    const list = jobs.filter((entry) => entry.kind === kind);
    return list.length > 0 ? [{ kind, list }] : [];
  });
  // 가지가 하나뿐이면 머리를 세우지 않는다. 한 종류만 돈 턴에서 그 머리는 목록을 한 줄 밀어낼
  // 뿐 아무것도 가르지 않는다.
  if (branches.length <= 1) {
    return <>{jobs.map((entry) => <JobRow key={entry.id} job={entry} language={language} onOpen={onOpen} />)}</>;
  }
  return (
    <>
      {branches.map(({ kind, list }) => {
        const open = !closed.has(kind);
        const failed = list.filter((entry) => entry.status === "failed").length;
        return (
          <div className="agent-chat-work-branch" key={kind} data-open={open}>
            <button
              type="button"
              className="agent-chat-work-branch-head"
              aria-expanded={open}
              onClick={() => setClosed((current) => {
                const next = new Set(current);
                if (!next.delete(kind)) next.add(kind);
                return next;
              })}
            >
              <span className="agent-chat-job-glyph" aria-hidden="true"><JobGlyph kind={kind} /></span>
              <span className="agent-chat-work-branch-name">
                {t("terminal.chat.workBranch", { kind: jobKindLabel(kind, language), count: list.length })}
              </span>
              {failed > 0 ? (
                <span className="agent-chat-work-branch-fail">{t("terminal.chat.groupJobFailed", { count: failed })}</span>
              ) : null}
              <ChevronGlyph direction="down" className="agent-chat-work-branch-chev" />
            </button>
            <div className="agent-chat-work-branch-kids" hidden={!open}>
              {list.map((entry) => <JobRow key={entry.id} job={entry} language={language} onOpen={onOpen} />)}
            </div>
          </div>
        );
      })}
    </>
  );
}

/** 워크플로 카드의 단계 점 — 몇 개가 끝났는지가 한눈에 읽힌다. */
function StageDots({ stages }: { readonly stages: readonly AgentChatJob["stages"][number][] }) {
  return (
    <span className="agent-chat-job-dots" aria-hidden="true">
      {stages.map((stage, index) => (
        <React.Fragment key={index}>
          {index > 0 ? <span className="agent-chat-job-dot-gap" /> : null}
          {stage.agents.map((agent, at) => (
            <span key={at} className={`agent-chat-job-dot${agent.state === "done" ? " is-done" : agent.state === "running" ? " is-live" : ""}`} />
          ))}
        </React.Fragment>
      ))}
    </span>
  );
}

/**
 * 선반 — 컴포저 **표시줄 안**에 서는 한 덩어리. 잡이 하나라도 있으면 스피너와 상태 문구가
 * 버튼으로 시트를 연다. 따로 붙인 보기/접기 동사는 상태를 두 번 읽게 하므로 두지 않고, 같은
 * 상태를 다시 누르면 시트가 접힌다.
 *
 * 예전에는 표시줄 위에 자기 행(32px + 헤어라인)을 따로 세웠다. 그 행과 표시줄은 같은 말
 * ("이 세션의 지금")을 두 줄에 나눠 했고, 표시줄의 가운데는 좌표와 폭 글리프 사이에서 비어
 * 있었다 — 잡이 하나라도 태어나면 대화가 33px을 영구히 내주는 값이었다. 지금은 그 빈 칸이
 * 이 자리다: 좌표와 폭 글리프는 자기 끝을 지키고 선반이 남는 폭을 가운데에서 쓴다.
 *
 * 색 규칙은 스트립 시절 그대로다: 도는 개수는 aurora(상태), 정착만 남은 개수는 중립 잉크.
 * brass는 버튼 전체의 hover/focus 예고에만 쓴다.
 */
function WorkLedge({
  jobs,
  openJobs,
  open,
  controlsId,
  language,
  compact,
  toggleRef,
  onToggle,
}: {
  readonly jobs: readonly AgentChatJob[];
  readonly openJobs: readonly AgentChatJob[];
  readonly open: boolean;
  readonly controlsId: string;
  readonly language: "en" | "ko";
  /**
   * 같은 줄에 오류 알림이 서 있는가. 알림은 좌표 자리를 빌리면서 이 줄의 폭을 대부분 가져가므로,
   * 그때 선반은 이름을 내려놓고 개수만 남는다 — 사라지지는 않는다: 도는 잡이 있다는 사실과
   * 시트로 가는 문은 알림보다 오래 산다.
   */
  readonly compact: boolean;
  readonly toggleRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggle: () => void;
}) {
  const t = getT(language);
  const running = openJobs.length > 0;
  return (
    <div className={`agent-chat-ledge${running ? "" : " is-rest"}${compact ? " is-compact" : ""}`}>
      <button
        type="button"
        ref={toggleRef}
        className="agent-chat-ledge-toggle"
        aria-expanded={open}
        aria-controls={controlsId}
        onClick={onToggle}
      >
        {running
          ? <span className="agent-chat-strip-orbit" aria-hidden="true" />
          : <span className="agent-chat-strip-dot" aria-hidden="true" />}
        <span className="agent-chat-strip-count">
          {running ? t("terminal.chat.stripRunning", { count: openJobs.length }) : settledLabel(jobs.length, t)}
        </span>
        {/* 도는 것이 있으면 그 이름을 잇는다 — 개수만으로는 무엇이 도는지 모른다. 정착만 남았을
            때는 개수가 곧 내용이다. 알림이 이 줄을 쓰는 동안에는 이름이 물러난다. */}
        {running && !compact ? <span className="agent-chat-ledge-name">· {openJobs[0]?.title}</span> : null}
      </button>
    </div>
  );
}

/**
 * 시트 — 잡 목록과 잡 하나의 상세. 둘은 같은 자리에서 갈아 끼워진다.
 *
 * 대화 옆 컬럼도 아래 서랍도 아니다. 선반 바로 위에서 대화의 아래쪽을 덮으며 떠오르고, 접으면
 * 로그와 컴포저는 처음 그 자리다.
 *
 * 면은 채팅 패널과 같은 것을 칠한다. 유리 채널(`--glass-tint-strong`)을 쓰던 시절, instrument에서
 * 그 합성값이 카드 면과 대비 1.00으로 겹쳐 카드가 헤어라인만 남기고 사라졌다(실측). 층은 재료가
 * 아니라 위쪽 헤어라인과 그림자가 진다.
 *
 * 접는 문은 머리줄 오른쪽 끝의 × 버튼이다. Esc와 대화 클릭, 선반 재클릭도 그대로 접는다 — 문이
 * 생겼다고 이미 있던 길을 닫지 않는다.
 */
function WorkSheet({
  id,
  sheetRef,
  jobs,
  job,
  objectiveId,
  language,
  tall,
  onToggleTall,
  onClose,
  onOpen,
  onBack,
}: {
  readonly id: string;
  readonly sheetRef: React.RefObject<HTMLElement | null>;
  readonly jobs: readonly AgentChatJob[];
  readonly job: AgentChatJob | null;
  readonly objectiveId: string;
  readonly language: "en" | "ko";
  readonly tall: boolean;
  readonly onToggleTall: () => void;
  readonly onClose: () => void;
  readonly onOpen: (id: string) => void;
  readonly onBack: () => void;
}) {
  const t = getT(language);
  const open = jobs.filter((entry) => entry.open);
  const settled = jobs.filter((entry) => !entry.open);
  return (
    <section
      ref={sheetRef}
      className={`agent-chat-sheet${tall ? " is-tall" : ""}`}
      id={id}
      aria-label={t("terminal.chat.workAria")}
    >
      <div className="agent-chat-sheet-head">
        <span>{t("terminal.chat.workAria")}</span>
        {/* 200스텝짜리 발자국에 62%는 좁다. 높이는 세션 안에서만 기억한다 — 한 번 키운 높이가
            다음 Objective까지 따라가면, 그쪽 잡 둘을 보려고 대화를 82% 덮게 된다. */}
        <button type="button" className="agent-chat-sheet-grow" onClick={onToggleTall}>
          {tall ? t("terminal.chat.sheetShrink") : t("terminal.chat.sheetGrow")}
        </button>
        <button
          type="button"
          className="agent-chat-sheet-close"
          aria-label={t("terminal.chat.sheetClose")}
          onClick={onClose}
        >
          <CloseGlyph />
        </button>
      </div>
      <div className="agent-chat-work-body">
        {job !== null ? (
          <JobDetail job={job} objectiveId={objectiveId} language={language} onBack={onBack} />
        ) : jobs.length === 0 ? (
          <div className="agent-chat-work-empty">{t("terminal.chat.workEmpty")}</div>
        ) : (
          <>
            {open.length > 0 ? (
              <>
                <div className="agent-chat-work-sec">{t("terminal.chat.workRunning")} {open.length}</div>
                {open.map((entry) => <JobRow key={entry.id} job={entry} language={language} onOpen={onOpen} />)}
              </>
            ) : null}
            {settled.length > 0 ? (
              <>
                {/* 라벨은 "끝남"이다. 이 구역이 세는 것은 `!open`이라 실패·중단·결과 미상이 함께
                    들어 있는데, 예전 라벨("완료")은 그 셋을 완료라고 불렀다 — 열여섯 건 중 둘이
                    실패인 목록 위에 "완료 16"이 서 있었다(실측). */}
                <div className="agent-chat-work-sec">{t("terminal.chat.workEnded")} {settled.length}</div>
                <SettledBranches jobs={settled} language={language} onOpen={onOpen} />
              </>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * 잡 하나의 실제 내용. 종류마다 어휘가 다르므로 본문도 다르다 — 워크플로는 단계 트리,
 * 나머지는 그 작업이 돌려준 보고.
 */
function JobDetail({
  job,
  objectiveId,
  language,
  onBack,
}: {
  readonly job: AgentChatJob;
  readonly objectiveId: string;
  readonly language: "en" | "ko";
  readonly onBack: () => void;
}) {
  const t = getT(language);
  const detail = useAgentChatJobDetail(objectiveId, job);
  const stop = useAgentChatJobStop(objectiveId, job);
  return (
    <>
      <div className="agent-chat-detail-head">
        <button type="button" className="agent-chat-detail-back" aria-label={t("terminal.chat.workBackAria")} onClick={onBack}>
          <ChevronGlyph direction="left" /> {t("terminal.chat.workBack")}
        </button>
        <span className="agent-chat-job-glyph" aria-hidden="true"><JobGlyph kind={job.kind} /></span>
        <span className="agent-chat-detail-title">{job.title}</span>
        {/* 제목과 결말 사이의 신축 자리. 이것이 없으면 긴 제목이 머리줄을 밀어 '중단'이 다음
            줄로 내려가고, 되돌릴 수 없는 문이 예상 못한 자리에 선다. */}
        <span className="agent-chat-detail-gap" aria-hidden="true" />
        <span className={`agent-chat-job-outcome ${jobStateClass(job)}`}>{jobOutcome(job, language)}</span>
        {/* 도는 잡에만 선다. 끝난 잡 위의 중단 버튼은 누를 수 없는 문이고, 그 자리에 있는 것만으로
            결말이 아직 열려 있다고 말한다. */}
        {job.open ? (
          <button
            type="button"
            className="agent-chat-detail-stop"
            aria-label={t("terminal.chat.jobStopAria")}
            disabled={stop.state === "stopping"}
            onClick={stop.request}
          >
            {stop.state === "stopping" ? t("terminal.chat.jobStopping") : t("terminal.chat.jobStop")}
          </button>
        ) : null}
      </div>
      {stop.state === "failed" ? <div className="agent-chat-detail-stop-error">{t("terminal.chat.jobStopFailed")}</div> : null}
      <div className="agent-chat-detail-meta">{jobMetaParts(job, language).join(" · ")}</div>
      <JobIdentity detail={detail} language={language} />
      <div className="agent-chat-detail-body">
        {job.kind === "workflow" ? (
          job.stages.length > 0
            ? job.stages.map((stage, index) => <Stage key={index} stage={stage} language={language} />)
            // 단계 트리는 전선에서만 관측되는 값이라 없을 수 있다. 없으면 그 사실을 말한다 —
            // 빈 트리는 "단계가 없다"로 읽히고, 도는 스피너는 영영 돌기 때문이다.
            : <div className="agent-chat-work-empty">{t("terminal.chat.stagesUnavailable")}</div>
        ) : null}
        {job.summary !== undefined ? (
          <>
            <div className="agent-chat-kicker">{t("terminal.chat.jobReport")}</div>
            {/* 보고는 에이전트가 쓴 마크다운이다 — Answer와 같은 공유 컴포넌트로 렌더한다.
                원문을 그대로 세우면 제목·목록·코드 블록이 전부 기호로 남는다. */}
            <StreamedMarkdown
              className="agent-chat-detail-report markdown-body"
              text={job.summary}
              streaming={false}
              language={language}
            />
          </>
        ) : job.kind !== "workflow" && !job.open ? (
          <div className="agent-chat-work-empty">{t("terminal.chat.jobNoReport")}</div>
        ) : null}
        {job.open && job.note !== undefined ? <p className="agent-chat-detail-note">{job.note}</p> : null}
        <JobExtra detail={detail} job={job} language={language} />
      </div>
    </>
  );
}

/**
 * 보고 아래에 붙는 것 — 서브에이전트의 도구 발자국, 또는 셸 출력의 꼬리.
 *
 * 이 두 가지가 답하는 질문은 보고가 답하지 못하는 질문이다. 보고는 그 작업이 **말하기로 고른**
 * 문장이고, 발자국은 실제로 **한 일**이다. 셸은 아예 보고랄 것이 없다 — 출력이 곧 산출물이다.
 */
function JobExtra({
  detail,
  job,
  language,
}: {
  readonly detail: { readonly state: "idle" | "loading" | "ready"; readonly value: AgentChatJobDetail | null };
  readonly job: AgentChatJob;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  // 발자국을 남기지 않는 종류(other)가 도는 동안에도 본문은 비어 있지 않아야 한다. 빈 화면은
  // "기록이 없다"로 읽히는데, 사실은 "이 종류엔 원래 없다"이다.
  if (detail.state === "idle") {
    return job.open && job.kind !== "workflow"
      ? <div className="agent-chat-work-empty">{t("terminal.chat.jobWorking")}</div>
      : null;
  }
  if (detail.state === "loading") {
    return <div className="agent-chat-detail-loading">{t("terminal.chat.jobDetailLoading")}</div>;
  }
  const value = detail.value;
  // 못 읽었다는 것과 비어 있다는 것은 다르다. 전자는 좌표를 못 찾았거나 아직 안 쓰인 것이고,
  // 후자는 그 작업이 정말 아무 도구도 쓰지 않은 것이다 — 둘을 한 문장으로 뭉치면 거짓이 된다.
  // 도는 중에는 셋째가 있다: 아직 첫 줄이 쓰이지 않은 것. 그것을 "기록 없음"으로 적으면 방금
  // 시작한 작업이 실패한 것처럼 읽힌다.
  if (value === null) {
    return (
      <div className="agent-chat-work-empty">
        {job.open
          ? t(job.kind === "shell" ? "terminal.chat.jobOutputPending" : "terminal.chat.jobTrailPending")
          : t("terminal.chat.jobDetailUnavailable")}
      </div>
    );
  }
  if (value.kind === "shell") {
    return (
      <>
        <div className="agent-chat-kicker">{t("terminal.chat.jobOutput")}</div>
        {value.truncated ? <div className="agent-chat-detail-cut">{t("terminal.chat.jobOutputCut")}</div> : null}
        <pre className="agent-chat-detail-tail">{value.tail}</pre>
      </>
    );
  }
  if (value.steps.length === 0) {
    return (
      <>
        <div className="agent-chat-kicker">{t("terminal.chat.jobTrail")}</div>
        <div className="agent-chat-work-empty">
          {t(job.open ? "terminal.chat.jobTrailPending" : "terminal.chat.jobTrailEmpty")}
        </div>
      </>
    );
  }
  // 도는 동안의 개수는 최종값이 아니다 — "지금까지"라고 말해야 다음 응답이 늘린 숫자가 정정이
  // 아니라 진행으로 읽힌다.
  const count = job.open
    ? t("terminal.chat.jobTrailLive", { count: value.steps.length })
    : String(value.steps.length);
  const last = value.steps.length - 1;
  return (
    <>
      <div className="agent-chat-kicker">{t("terminal.chat.jobTrail")} {count}</div>
      {value.truncated ? <div className="agent-chat-detail-cut">{t("terminal.chat.jobTrailCut")}</div> : null}
      <div className="agent-chat-trail">
        {value.steps.map((step, index) => {
          // 결말 없는 마지막 줄은 지금 도는 그 도구다. 끝난 스텝과 같은 ✓를 달면 화면이 아직
          // 오지 않은 결과를 성공으로 적는다. 칸은 비우되 폭은 완료 마크와 같은 9px라 동사가
          // 밀리지 않는다. 원장에서 뺀 궤도 링을 여기 되돌리지 않는다.
          const live = job.open && index === last && step.outcome === undefined && step.failed !== true;
          return (
            // 원장의 스텝과 같은 클래스를 쓴다 — 서브에이전트가 한 일이 이 세션이 한 일과 같은
            // 문법으로 읽혀야, 중첩된 것이 새 화면이 아니라 같은 화면의 한 겹으로 보인다.
            <div key={index} className={`agent-chat-step is-${step.failed === true ? "fail" : "ok"}${live ? " is-live" : ""}`}>
              <span className="agent-chat-step-mark" aria-hidden="true">{live ? null : step.failed === true ? "✕" : <MenuCheckGlyph />}</span>
              <span className="agent-chat-step-verb">{step.name}</span>
              {step.detail !== undefined ? <span className="agent-chat-step-object">{step.detail}</span> : null}
              {step.outcome !== undefined ? (
                <span className={`agent-chat-step-out${step.failed === true ? " is-error" : ""}`}>{step.outcome}</span>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * 서브에이전트의 신원 한 줄 — 누가 이 일을 했는가.
 *
 * 스트립의 `who`는 종류만 말한다. 모델과 중첩 깊이는 전사록 옆 메타에만 있고, 어느 모델이
 * 돌았는지는 Fleet에서 잡을 여는 가장 흔한 이유다.
 */
function JobIdentity({
  detail,
  language,
}: {
  readonly detail: { readonly state: "idle" | "loading" | "ready"; readonly value: AgentChatJobDetail | null };
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const value = detail.value;
  if (value === null || value.kind !== "agent" || value.identity === undefined) return null;
  const identity = value.identity;
  const fields: readonly (readonly [string, string])[] = [
    ...(identity.agentType !== undefined ? [[t("terminal.chat.jobIdentityAgent"), identity.agentType] as const] : []),
    ...(identity.model !== undefined ? [[t("terminal.chat.jobIdentityModel"), modelLabel(identity.model)] as const] : []),
    ...(identity.depth !== undefined ? [[t("terminal.chat.jobIdentityDepth"), String(identity.depth)] as const] : []),
  ];
  if (fields.length === 0) return null;
  return (
    <div className="agent-chat-detail-identity">
      {fields.map(([label, shown]) => (
        <span key={label} className="agent-chat-identity-field">
          <span className="agent-chat-identity-key">{label}</span>
          <span className="agent-chat-identity-value" title={shown}>{shown}</span>
        </span>
      ))}
    </div>
  );
}

/** 도는 잡의 상세를 다시 묻는 간격. 전사록은 append되므로 다시 읽는 것이 곧 따라가는 것이다. */
const JOB_DETAIL_POLL_MS = 2_000;

/**
 * 잡 상세를 읽는다 — 끝난 잡은 한 번, 도는 잡은 결말을 볼 때까지 되풀이해서.
 *
 * 워크플로는 요청하지 않는다: 단계 트리가 이미 맥박으로 흐르고 그것이 곧 상세다.
 *
 * 도는 잡을 묻는 것이 이 훅의 요점이다. 서브에이전트 전사록과 셸 출력 파일은 **작업이 도는 동안
 * 계속 append 된다**(실측: 실행 중 세션의 전사록이 6.5MB·897줄까지 자라며 갱신). 끝난 뒤에만
 * 물으면 도구를 172회 쓴 작업이 그동안 본문 0줄로 서 있게 된다. 반쪽을 보여 주는 것은 문제가
 * 아니다 — 화면이 "지금까지"라고 말하고 다음 응답이 이어 그리기 때문이다.
 *
 * "닫혔다"와 "결말이 보고됐다"는 여전히 같은 순간이 아니다. 백그라운드 셸은 `task_updated`가
 * `killed`로 먼저 닫고, 출력 파일의 좌표는 뒤따르는 `task_notification`이 들고 온다(실측 순서이며
 * 매퍼에도 그렇게 적혀 있다). 그래서 결말 보고가 **도착한 횟수**(`job.ends`)를 계속 의존성에 둔다 —
 * 폴링이 닫히는 순간에 맞춰 멈추더라도, 뒤늦게 온 좌표가 마지막 한 번을 다시 부른다.
 */
function useAgentChatJobDetail(
  objectiveId: string,
  job: AgentChatJob,
): { readonly state: "idle" | "loading" | "ready"; readonly value: AgentChatJobDetail | null } {
  const wanted = job.kind === "agent" || job.kind === "shell";
  const [result, setResult] = React.useState<{ readonly state: "idle" | "loading" | "ready"; readonly value: AgentChatJobDetail | null }>(
    { state: "idle", value: null },
  );
  const activeServer = useOptionalActiveServerStore();
  React.useEffect(() => {
    if (!wanted) {
      setResult({ state: "idle", value: null });
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const originStore = activeServer ?? getActiveServer();
    // 첫 응답까지만 loading이다. 되풀이하는 동안 loading으로 되돌리면 2초마다 발자국이 사라졌다
    // 다시 서고, 읽던 자리가 그때마다 날아간다.
    setResult((prev) => (prev.state === "idle" ? { state: "loading", value: null } : prev));
    const read = (): void => {
      void readAgentChatJobDetail(objectiveId, job.id, controller.signal, originStore)
        .then((value) => {
          if (!live || originStore !== getActiveServer()) return;
          // 도는 중의 null은 "없다"가 아니라 "아직"이다 — 이미 그린 발자국을 그것으로 지우지 않는다.
          setResult((prev) => (value === null && job.open && prev.value !== null ? prev : { state: "ready", value }));
        })
        .catch(() => { if (live && originStore === getActiveServer()) setResult((prev) => (prev.state === "ready" ? prev : { state: "ready", value: null })); })
        .finally(() => { if (live && job.open && originStore === getActiveServer()) timer = setTimeout(read, JOB_DETAIL_POLL_MS); });
    };
    read();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    };
  }, [objectiveId, job.id, wanted, job.open, job.ends, activeServer]);
  return result;
}

/**
 * 잡 하나를 멈추는 자리.
 *
 * 성공을 낙관적으로 그리지 않는다 — 요청이 닿았다는 것과 그 작업이 실제로 끝났다는 것은 다르고,
 * 후자는 자식이 보내는 결말 알림만 말할 수 있다. 그래서 이 훅은 요청 중과 실패만 안다.
 * 잡이 닫히면 카드가 스스로 결말을 그리므로, `job.open`이 꺼지는 것이 곧 성공 표시다.
 */
function useAgentChatJobStop(
  objectiveId: string,
  job: AgentChatJob,
): { readonly state: "idle" | "stopping" | "failed"; readonly request: () => void } {
  const activeServer = useOptionalActiveServerStore();
  const activeServerRef = React.useRef(activeServer);
  const jobIdRef = React.useRef(job.id);
  activeServerRef.current = activeServer;
  jobIdRef.current = job.id;
  const [state, setState] = React.useState<"idle" | "stopping" | "failed">("idle");
  // 다른 잡·서버로 옮겨 가면 앞 잡의 실패 표시를 들고 가지 않는다.
  React.useEffect(() => {
    setState("idle");
  }, [job.id, activeServer]);
  const request = React.useCallback(() => {
    const originView = activeServer;
    const originJobId = job.id;
    const originStore = activeServer ?? getActiveServer();
    setState("stopping");
    void stopAgentChatJob(objectiveId, originJobId, undefined, originStore)
      .then(() => { if (activeServerRef.current === originView && jobIdRef.current === originJobId) setState("idle"); })
      .catch(() => { if (activeServerRef.current === originView && jobIdRef.current === originJobId) setState("failed"); });
  }, [objectiveId, job.id, activeServer]);
  return { state, request };
}

/** 워크플로 한 단계 — 에이전트별로 어떤 신원이 얼마를 썼는지가 이 표의 요점이다. */
function Stage({
  stage,
  language,
}: {
  readonly stage: AgentChatJob["stages"][number];
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const done = stage.agents.filter((agent) => agent.state === "done").length;
  return (
    <div className="agent-chat-stage">
      <div className="agent-chat-stage-head">
        <span>{stage.title}</span>
        <span className="agent-chat-stage-count">{done}/{stage.agents.length}</span>
      </div>
      <div className="agent-chat-stage-rows" role="table">
        <div className="agent-chat-stage-row is-head" role="row">
          <span role="columnheader" />
          <span role="columnheader">{t("terminal.chat.stageAgent")}</span>
          <span role="columnheader">{t("terminal.chat.stageModel")}</span>
          <span role="columnheader" className="is-num">{t("terminal.chat.stageTokens")}</span>
          <span role="columnheader" className="is-num">{t("terminal.chat.stageTools")}</span>
          <span role="columnheader" className="is-num">{t("terminal.chat.stageTime")}</span>
        </div>
        {stage.agents.map((agent, index) => (
          <div className={`agent-chat-stage-row${agent.state === "done" ? "" : " is-pending"}`} role="row" key={index}>
            <span role="cell" className="is-mark" aria-hidden="true">
              {agent.state === "done" ? <MenuCheckGlyph /> : agent.state === "running" ? "◐" : "·"}
            </span>
            <span role="cell" className="is-name" title={agent.result ?? agent.label}>{agent.label}</span>
            <span role="cell" className="is-model" title={agent.model}>{agent.model !== undefined ? modelLabel(agent.model) : "—"}</span>
            <span role="cell" className="is-num">{agent.tokens !== undefined ? formatCount(agent.tokens) : "—"}</span>
            <span role="cell" className="is-num">{agent.tools !== undefined ? agent.tools : "—"}</span>
            <span role="cell" className="is-num">{agent.durationMs !== undefined ? formatDuration(agent.durationMs) : "—"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 게이트웨이 신원의 표시형. `claude-gateway--`는 이 모델이 어디로 실려 갔는지를 말할 뿐
 * 어느 모델인지는 말하지 않는데, 모든 행의 앞자리를 같은 문자열로 채워 정작 다른 부분이
 * 먼저 말줄임에 잘린다. 원본은 셀의 `title`이 계속 진다.
 */
const CATALOG_MODEL_PREFIX = "claude-gateway--";

function modelLabel(model: string): string {
  return model.startsWith(CATALOG_MODEL_PREFIX) ? model.slice(CATALOG_MODEL_PREFIX.length) : model;
}

/** 토큰 수는 자릿수가 커서 그대로 쓰면 표가 흔들린다 — 천 단위로 접는다. */
function formatCount(value: number): string {
  if (value < 1_000) return String(value);
  if (value < 1_000_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

function runningVerb(name: string, language: "en" | "ko"): string {
  const t = getT(language);
  const family = agentChatToolFamily(name);
  // 도는 MCP 호출은 집계 줄의 꼬리에 절로 붙는다. 그 자리에는 절을 감싼 서버가 없으므로
  // 서버와 도구를 함께 말해야 무엇을 쓰는 중인지가 남는다.
  const call = family === "mcp" ? agentChatMcpCall(name) : undefined;
  if (call !== undefined) return t("terminal.chat.activityUsingMcp", { server: call.server, tool: call.tool });
  return family === "other"
    ? t("terminal.chat.activityUsing", { name })
    : t(`terminal.chat.verb.${family}.now` as Parameters<typeof t>[0]);
}

function useTurnElapsedMs(startedAt: number | undefined, working: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!working || startedAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [working, startedAt]);
  if (startedAt === undefined) return 0;
  return Math.max(0, now - startedAt);
}

function formatElapsed(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1_000);
  if (seconds < 90) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1_000;
  if (seconds < 90) return `${seconds.toFixed(1)}s`;
  return `${Math.round(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

// ── 문맥 창 ──────────────────────────────────────────────────────────────────

/**
 * 토큰 수를 사람이 읽는 크기로. 정확한 자릿수가 아니라 **규모**를 읽히는 것이 이 표면의 일이라
 * 천 단위에서 접는다 — 69,432를 그대로 두면 옆의 백분율보다 먼저 눈에 들어온다.
 */
function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(Math.round(tokens));
  // 백만은 "1000k"가 아니라 "1M"이다. 게이트웨이 모델의 실제 창이 이 자리에 실리면서 분모가
  // 백만대에 닿았고, 같은 값을 설정 화면은 이미 M으로 적는다 — 한 제품이 같은 수를 두 단위로
  // 적으면 사용자가 두 번 읽어야 한다.
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return millions < 10 ? `${trimTrailingZero(millions.toFixed(1))}M` : `${Math.round(millions)}M`;
  }
  const thousands = tokens / 1_000;
  return thousands < 10 ? `${thousands.toFixed(1)}k` : `${Math.round(thousands)}k`;
}

function trimTrailingZero(text: string): string {
  return text.endsWith(".0") ? text.slice(0, -2) : text;
}

/**
 * 화면이 총량으로 읽어야 하는 수.
 *
 * 라이브 값이 있으면 그것이다 — 측정된 총량은 마지막 스냅숏 시점의 것이고, 라이브는 마지막 모델
 * 호출 시점의 것이므로 언제나 같거나 더 새롭다. 둘은 같은 자로 잰 같은 계열이다(실측).
 */
function contextOccupied(context: AgentChatContext): number {
  return context.liveTotal ?? context.total;
}
