import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import * as React from "react";
import { flushSync } from "react-dom";
import { MenuCheckGlyph, ChevronGlyph, useChromeHeightProperty } from "@fleet-console/ui/react";
import { useConversationDockHeight } from "../../../../../workspace/client/conversation/conversation-dock-height.js";
import { useConversationSurface } from "../../../../../workspace/client/conversation/conversation-surface-store.js";
import { useAvatarAccent, useAvatarToneOf } from "../../../../../workspace/client/avatar-accent.js";
import { commodoreAvatarKey, objectiveRecordAvatarKey, type MongleActivity } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { isActiveReportObjectiveState } from "@fleet-console/protocol/features/commodore/shared/report-objectives";
import { getT as getCoreT } from "../../../../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../../../core/client/src/runtime/screen-context.js";
import { captureElementScrollSnapshot, getServerScrollMemory, restoreElementScrollSnapshot, type ScrollSnapshot } from "../../../../../../core/client/src/runtime/scroll-memory.js";
import { ComposerTopEntries } from "../composer-top-entries.js";
import { useViewMode } from "../../../../../../core/client/src/integration/view-mode-store.js";
import type { ServerStore } from "../../../../../../core/client/src/runtime/server-store.js";
import { conversationActivityPhrase, useObjectiveMongleActivities } from "../../../avatar-activity.js";

import { CommodoreMessageLinks } from "../../markdown-link-boundary.js";
import { StreamedMarkdown } from "../../streamed-markdown.js";
import { ChatDispatchAttachments } from "../chat-dispatch-attachments.js";
import { ChatReferenceContext, ChatReferenceText } from "../chat-reference.js";
import { useCodeBlockCopy } from "../code-block-copy.js";
import { getT } from "../../i18n/index.js";
import type { ConversationMessageReport, ConversationParticipant, ConversationSpeaker, GroupTimelineEntry, GroupTimelineSnapshot } from "../../../../shared/conversation/types.js";
import type { AgentConversationEntry, AgentConversationProps } from "../../../../shared/chat-renderer.js";
import { getGroupT } from "./group-chat-i18n.js";
import { DispatchAlertNote, DispatchExchangeCard, DispatchFlowBlock } from "./dispatch-flow.js";
import { buildDispatchTimeline } from "./dispatch-flow-model.js";
import {
  bubbleShown,
  buildMountedSegments,
  buildVirtualLayout,
  compensateAnchorScroll,
  computeVirtualRange,
  DEFAULT_COLUMN_GAP,
  DEFAULT_VIEWPORT_HEIGHT,
  EMPTY_STRING_SET,
  findItemIndexForEntryId,
  measureHeaderOffset,
  MIN_OVERSCAN_ITEMS,
  queryFocusableElements,
  readColumnGap,
  readCurrentVisualAnchor,
  readSelectionRowKeys,
  resolveCachedEstimatedHeight,
  stringSetsEqual,
  virtualItemKey,
  VIRTUALIZE_MIN_ITEMS,
  virtualRangesEqual,
  type CachedEstimatedHeight,
  type DelegationEntry,
  type GroupConversationItem,
  type MessageEntry,
  type TimelineItem,
  type VirtualRange,
  type VisualAnchor,
} from "./group-conversation-virtual.js";
import { RelayConversation, RelayLine, deliveryFailure, useRelayConversation, type RelayOpener } from "./group-relay.js";
import { MentionChip } from "../../../composer-primitives/mention-chip.js";
import { SentBubbleContext, useSentBubble } from "../../../composer-primitives/sent-bubble.js";
import { WorkingCapsule, type WorkingGlyph } from "./working-capsule.js";
import { ConversationCommodoreContext, ConversationSpeakerSection, LedgerTargetContext, LiveSpeakerMark, SpeakerMark, SpeakerName, commodoreDisplayName, speakerKey, speakerNameStyle, speakerTone, useCommodoreSpeakerKey } from "./speaker-mark.js";
import "@fleet-console/markdown/styles.css";
import "../chat.css";
import "./group-chat.css";

/**
 * 그룹 대화 — 지휘관과 구성원의 원장을 한 줄기로 읽는 가운데 칸 본문(읽기 표면).
 *
 * 이 컴포넌트는 구독자일 뿐이다: 스냅숏은 실행 기능 전역 설치 수명의 집계(`useGroupTimeline`)가 주고, 여기서는 연결을
 * 열거나 닫지 않는다. 화면을 닫거나 다른 Objective 을 골라도 세션과 연결은 그대로다.
 *
 * 문법: 사람 말은 오른쪽 말풍선, 지휘관·구성원 말은 왼쪽 말풍선(표식·이름). 구성원끼리 주고받은 전언은 가운데 한 줄
 * (「보낸 사람 [아바타 이름]」)로 두어 사람에게 한 말과 섞이지 않게 한다 — 누르면 대화 칸 전체를 덮는 대화 화면이 같은 참여자
 * 묶음의 전언 전체를 말풍선으로 보이고, 그 위 칩의 구성원 이름은 이 자리에 그 참여자의 원장(기존 채팅 본문 전체)을 읽기 전용으로
 * 세운다(`GroupLedgerFrame`, 문법은 `group-relay.tsx`). 원장은 걸러 낸 요약이 아니다 — 고르는 일은 셸의 구성원 본문 선택이 지고,
 * 이 컴포넌트는 그 문을 콜백으로 받는다.
 * 사람·사령관의 말 없이 플러그인이 혼자 보낸 지시(구성원 실패 알림 등)는 발화자가 아니라 출처이므로 같은 가운데 줄로 선다 —
 * 칩에 출처 글리프와 이름. 사람·사령관이 보드 행위에 덧붙인 말은 그 쪽의 말풍선에 「개시하며」 같은 행위를 단다.
 * 진행 줄은 일하는 참여자를 모두 쌓아 보인다.
 *
 * 쓰기(정지·사령관 기록 열기·원장 열기)는 콜백 자리만 둔다. 콜백이 없으면 그 단추도 서지 않는다 — 눌리는 척하지 않는다.
 *
 * 플러그인 대화(SDK `ctx.chat.Conversation`, 사령관 기록)도 이 화면이다 — 그 대화만 쓰는 노트 줄·이전 쪽 읽기·드러내기는 선택 prop 이라
 * 그룹 대화에서는 서지 않는다.
 */
/** 그룹 스냅숏에 플러그인 대화의 노트 줄을 더한 모양 — 그룹 대화의 스냅숏도 그대로 들어온다. */
export type ConversationLogSnapshot = Omit<GroupTimelineSnapshot, "entries"> & { readonly entries: readonly AgentConversationEntry[] };

export const ConversationMessageContent = React.createContext<AgentConversationProps["messageContent"]>(undefined);

export interface GroupConversationProps {
  readonly snapshot: ConversationLogSnapshot;
  readonly language: ConsoleLocale | undefined;
  readonly accessibleNames?: AgentConversationProps["accessibleNames"];
  /** 한 참여자의 원장을 이 자리에 연다 — 셸의 구성원 본문 선택으로 연결한다. */
  readonly onOpenLedger?: (objectiveId: string) => void;
  /**
   * 사령관 행위 줄에서 그 행위의 기록을 연다.
   * 기록이 없는 줄이면 여는 쪽이 아무 일도 하지 않으므로 단추는 늘 둔다.
   */
  readonly onOpenReportObjective?: AgentConversationProps["onOpenReportObjective"];
  readonly onOpenCommodoreRecord?: (request: BoardActionRecordRequest) => void;
  /** 대화 끝에 서는 카드(결정 요청·허용 요청과 답한 결정 줄). 원장 흐름 맨 아래, 진행 줄 위다. */
  readonly cards?: React.ReactNode;
  /** 진행 줄 아래의 입력창. */
  readonly composer?: React.ReactNode;
  /** 쓰기 가능한 사령관·그룹 대화에서만 진행 줄을 입력창 위 한 줄로 세운다. */
  readonly inlineWorking?: AgentConversationProps["inlineWorking"];
  readonly workingCapsule?: AgentConversationProps["workingCapsule"];
  /** 진행 줄과 같은 줄 오른쪽 끝에 호스트 요약(쿼터 링)을 세운다 — 쓰기 가능한 데스크톱 사령관 대화만 켠다. 결정 대기 중에도 남는다(가운데는 결정 줄이 차지한다). */
  readonly composerTopEntries?: boolean;
  /** 입력창 위 줄 왼쪽 끝에 세울 표면 소유 내용(사령관 설정 칩). 있으면 진행 줄이 그 줄 가운데로 간다. 결정 대기 중에도 남는다(가운데는 결정 줄이 차지한다). */
  readonly composerLead?: React.ReactNode;
  /** 기록된 목표는 같은 진행 노드를 입력창의 제안·요약 줄 안에 세운다. 주지 않으면 기존 독 흐름이다. */
  readonly renderComposerWithWorking?: (working: React.ReactNode) => React.ReactNode;
  /** 사령관 행위 줄의 링크 낱말 — 주지 않으면 「사령관 기록에서 보기」. */
  readonly boardActionLabel?: string;
  /** 빈 대화의 문구 — 주지 않으면 그룹 대화의 문구. */
  readonly empty?: string;
  /** 첫 줄 위에 이전 기록이 있다 — 칼럼 맨 위 글자 단추가 읽는다. 앞에 붙어도 보던 자리를 지킨다. */
  readonly older?: { readonly label: string; readonly loading: boolean; readonly load: () => void } | null;
  /** 이 줄을 보이는 자리로 데려와 잠깐 표시한다. 같은 줄을 다시 부르면 nonce 가 오른다. */
  readonly reveal?: { readonly entryId: string; readonly nonce: number; readonly smoothOnly?: boolean; readonly applied?: () => void } | null;
  /**
   * 구성원 턴 표시 — 그룹 루트는 항상 켜고, 플러그인 소유 대화는 기존 원장 표시를 유지한다. 사용자 선호가 아니다.
   * 짧은 진행 말은 진행 칩 하나로, 긴 말풍선은 높이 상한으로, 말풍선과 겹치는 보고 줄은 머리 꼬리표로 접는다.
   * 구성원이 아닌 말(지휘관·보드 없는 루트·사령관)은 접지 않고 상한도 두지 않는다.
   */
  readonly fold?: boolean;
  /** 대화 칸 위에 떠 있는 것(공유 화면 미리보기). 이 칸(`.group-chat`)이 배치의 부모다. */
  readonly overlay?: React.ReactNode;
  /**
   * 독 안의 결정 한 줄 — 대기 결정이 있으면 한 줄이 입력창 위 줄에 서고, 펼친 내용은 그 위에 선다. 독이 그만큼 자라 대화가 따라간다.
   * 데스크톱에서 입력창 위 줄(설정 | 진행 | 요약)이 서는 대화는 결정 줄이 진행 줄 대신 그 줄 가운데 칸을 쓰고, 펼친 내용은 결정 줄에서
   * 꼬리표처럼 이어져 그 위로 열린다 — 설정과 요약은 제자리에 남아 결정 줄이 따로 한 줄을 더 쓰지 않는다. 그동안 기록은 독 뒤로 흐르지 않고
   * 독 윗선에서 끝나, 위로 읽어도 응답이 결정 줄·펼친 내용과 겹치지 않는다. 폰과 그 줄이 없는 대화는
   * 지금처럼 결정 줄이 독의 한 줄로 서고, 펼친 내용은 그 위 독 흐름에 선다.
   */
  readonly decision?: { readonly line: React.ReactNode; readonly card: React.ReactNode } | null;
  /**
   * 데스크톱 — 표면의 입력창이 `decision`을 캡슐과 한 몸(입력 셸)으로 직접 세운다. 이 대화는 조각을 그리지 않고, 결정이 기다리는 동안
   * 기록을 독 윗선에서 끝낸다(`data-decision-row`). 사령관 작업 칩은 셸 위에 남는다. 폰은 이 값을 읽지 않는다.
   */
  readonly decisionInComposer?: boolean;
  /** 컴퓨터를 지금 조작하는 참여자 — 진행 줄의 그 사람 뒤에 「· 컴퓨터 사용」 꼬리가 붙는다. */
  readonly computerActor?: string | null;
  /** 일하는 사령관이 지금 하는 일의 계열 — 진행 줄의 사령관 이름 뒤 낱말이 된다. Objective 참여자는 세션에서 읽는다. */
  readonly commodoreActivity?: MongleActivity | null;
  /**
   * 사람이 누른 OpenUI 답을 이 말의 화자에게 기존 전송 경로로 보낸다. 초안은 건드리지 않는다.
   * 포트 없는 읽기 전용 대화는 정적 칩이다.
   */
  readonly onOpenUISend?: (reply: string, speaker: ConversationSpeaker) => void;
  /** 사람이 누른 OpenUI 초안을 보내지 않고 대화 입력창에 채운다. */
  readonly onOpenUIDraft?: (draft: string, speaker: ConversationSpeaker) => void;
  /** 말풍선 옆 표식 — 주지 않으면 명부의 에이전트 수로 정한다. 전언 줄에만 서는 상대가 명부에 있는 1:1 대화는 false 를 준다. */
  readonly speakerMarks?: boolean;
  /** 말풍선·디스패치 턴 위의 발화자 이름표(네임플레이트). 기본 true. 상단 아바타 헤더가 이미 화자를 밝히는 1:1 사령관 대화는 false 를 준다. */
  readonly speakerNames?: boolean;
  /** 사령관 1:1 대화 등에서 연속 보드 행위·자문·질문을 중앙 텍스트 로그 대신 인라인 디스패치 플로우로 묶어 표시한다. */
  readonly boardActionFlow?: boolean;
}

/** 사령관 기록을 그 행위의 자리로 여는 요청 — 임무 14의 `BoardActionRecordRequest` 와 같은 필드. */
export interface BoardActionRecordRequest {
  readonly objectiveId: string;
  readonly entryId: string;
  readonly at: number | null;
}

/** 사람의 스크롤 입력 뒤 그 scroll 사건을 사람의 뜻으로 읽는 창 — 입력과 그 scroll 사건 사이의 한두 프레임을 덮는다. */
const USER_SCROLL_MS = 250;
/** 기록을 움직이는 키 — 그 밖의 키 입력은 스크롤 의도가 아니다. */
const SCROLL_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
/** 로그 안에서 End 키를 자기 커서·선택 이동에 쓰는 컨트롤 — 이런 대상에서는 로그 바닥 고정을 가로채지 않는다. */
const END_KEY_OWNING_SELECTOR = 'input, textarea, select, [role="textbox"], [role="slider"], [role="listbox"], [role="combobox"], [role="tablist"], [role="tab"], [role="spinbutton"], [role="tree"], [role="grid"], [role="menu"], [role="menubar"], [role="radiogroup"]';
/** End 키로 가상 꼬리를 마운트한 직후 브라우저 스무스 스크롤·늦은 높이 실측 동안 바닥 고정을 유지하는 창(ms). */
const END_PIN_GRACE_MS = 600;
// 짧은 대화는 실측 높이를 쓰고, 긴 대화도 새 줄과 그 주변은 즉시 배치한다.
const DEFER_LAYOUT_MIN_ITEMS = 100;
const EAGER_TAIL_ITEMS = 8;

export function GroupConversation({ snapshot, language, accessibleNames, onOpenLedger, onOpenReportObjective, onOpenCommodoreRecord, cards, composer, inlineWorking: inlineWorkingRow = false, workingCapsule, composerTopEntries = false, composerLead = null, renderComposerWithWorking, boardActionLabel, empty, older, reveal, fold = false, overlay, decision = null, decisionInComposer = false, computerActor = null, commodoreActivity = null, onOpenUISend, onOpenUIDraft, speakerMarks, speakerNames = true, boardActionFlow = false }: GroupConversationProps) {
  const t = getGroupT(language);
  const { onClick: onCodeCopyClick, announcement: codeCopyAnnouncement } = useCodeBlockCopy(getT(language));
  const relay = useRelayConversation();
  const entries = snapshot.entries;
  const commodoreKey = useCommodoreSpeakerKey();
  const activeServer = useOptionalActiveServerStore();
  const activeSurface = useConversationSurface();
  const givenCommodoreId = React.useContext(ConversationCommodoreContext);
  const commanderId = snapshot.rootObjectiveId ?? snapshot.participants.find(({ speaker }) => speaker.kind === "commander" || speaker.kind === "objectiveRecord")?.speaker.objectiveId;
  const commodore = snapshot.participants.find(({ speaker }) => speaker.kind === "commodore")?.speaker;
  const avatarKey = commanderId ? objectiveRecordAvatarKey(commanderId) : commodore?.commodoreId ? commodoreAvatarKey(commodore.commodoreId) : commodore ? commodoreKey : null;
  const accent = useAvatarAccent(avatarKey);
  const scrollKey = React.useMemo<string | null>(() => {
    if (snapshot.rootObjectiveId) return `group-chat:${snapshot.rootObjectiveId}`;
    if (givenCommodoreId) return `commodore-chat:${givenCommodoreId}`;
    if (activeSurface && typeof activeSurface.params.taskforceId === "string" && activeSurface.params.taskforceId) {
      return `surface-chat:${activeSurface.surfaceId}:${activeSurface.params.taskforceId}`;
    }
    if (commodore?.commodoreId) return `commodore-chat:${commodore.commodoreId}`;
    if (activeSurface) {
      const surfaceTarget = typeof activeSurface.params.commodoreId === "string"
        ? activeSurface.params.commodoreId
        : "";
      return `surface-chat:${activeSurface.surfaceId}:${surfaceTarget}`;
    }
    return null;
  }, [snapshot.rootObjectiveId, givenCommodoreId, commodore?.commodoreId, activeSurface]);
  const scrollBindingId = activeServer && scrollKey ? `${activeServer.id}\0${scrollKey}` : null;
  const appliedScrollBindingRef = React.useRef<string | null>(null);
  const pendingScrollRestoreRef = React.useRef<{ readonly snapshot: ScrollSnapshot; initialGrowth: string | null } | null>(null);
  const activeServerRef = React.useRef<ServerStore | null>(activeServer);
  activeServerRef.current = activeServer;
  const scrollKeyRef = React.useRef<string | null>(scrollKey);
  scrollKeyRef.current = scrollKey;
  const snapshotLoadingRef = React.useRef(snapshot.loading);
  snapshotLoadingRef.current = snapshot.loading;
  const entriesLengthRef = React.useRef(entries.length);
  entriesLengthRef.current = entries.length;
  const logRef = React.useRef<HTMLDivElement | null>(null);
  // 진행 줄과 입력창은 대화 위에 떠 있는 독 하나다(데스크톱·폰 배치 모두) — 기록이 독 뒤까지 내려가고 독 높이(`--m-dock-h`)만큼 아래를 비운다.
  const chatRef = React.useRef<HTMLDivElement | null>(null);
  const dockRef = React.useRef<HTMLDivElement | null>(null);
  useChromeHeightProperty(dockRef, chatRef, "--m-dock-h");
  useConversationDockHeight(dockRef);
  const nearBottomRef = React.useRef(true);
  const programmaticTop = React.useRef<number | null>(null);

  // 그룹 루트는 진행 칩과 말풍선 머리 보고로 접고, 사령관 1:1 대화(`boardActionFlow`)는 연속 보드 행위·자문·질문을 인라인 디스패치 플로우로 묶는다.
  const items = React.useMemo<readonly GroupConversationItem[]>(() => {
    if (boardActionFlow) return buildDispatchTimeline(entries, language ?? "en", snapshot.working.length > 0);
    return fold ? foldTimeline(entries, snapshot.participants, snapshot.rootObjectiveId) : entries.map((entry): TimelineItem => ({ kind: "entry", entry }));
  }, [boardActionFlow, entries, language, snapshot.working.length, fold, snapshot.participants, snapshot.rootObjectiveId]);
  // 칩·플로우 블록은 말풍선 묶음을 끊는 자리(null)다. 시각 줄은 그 자리의 첫 항목(anchor)으로 센다.
  const flow = React.useMemo(() => items.map((item) => item.kind === "entry" ? item.entry : null), [items]);
  const anchors = React.useMemo(() => items.map((item) => item.kind === "entry" ? item.entry : item.anchor), [items]);
  // 발화자마다 가장 최근 말풍선 묶음의 꼬리 — 그 표식만 발화자의 지금 상태를 보인다(지난 묶음은 쉼).
  const liveTails = React.useMemo(() => latestBubbleTails(flow), [flow]);
  // 가운데 시각 줄은 대화가 쉬었다 다시 이어지는 자리에 선다. 묶음의 표식은 마지막 말풍선 옆에 선다(이름은 첫 말풍선 위) —
  // 시각 줄은 같은 발화자의 말도 두 묶음으로 가른다.
  const breaks = React.useMemo(() => timeBreaks(anchors), [anchors]);
  const runTails = React.useMemo(() => bubbleRunTails(flow, breaks), [flow, breaks]);
  const itemKeys = React.useMemo(() => items.map(virtualItemKey), [items]);
  const keyToIndex = React.useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < itemKeys.length; i += 1) map.set(itemKeys[i]!, i);
    return map;
  }, [itemKeys]);

  // 가상화 상태: 뷰포트·폭·실측 높이·창 범위·핀(포커스·선택·펼침)·창 찾기 확장 모드.
  const [viewportMetrics, setViewportMetrics] = React.useState<{ readonly height: number; readonly width: number; readonly gap: number }>({
    height: DEFAULT_VIEWPORT_HEIGHT,
    width: 720,
    gap: DEFAULT_COLUMN_GAP,
  });
  const viewportMetricsRef = React.useRef(viewportMetrics);
  viewportMetricsRef.current = viewportMetrics;
  const [layoutVersion, setLayoutVersion] = React.useState(0);
  const [windowRange, setWindowRange] = React.useState<VirtualRange | null>(null);
  const windowRangeRef = React.useRef<VirtualRange | null>(null);
  const [findExpanded, setFindExpanded] = React.useState(false);
  const findExpandedRef = React.useRef(false);
  findExpandedRef.current = findExpanded;
  const [a11yExpanded, setA11yExpanded] = React.useState(false);
  const [focusedItemKey, setFocusedItemKey] = React.useState<string | null>(null);
  const [stickyRowKeys, setStickyRowKeys] = React.useState<ReadonlySet<string>>(EMPTY_STRING_SET);
  const [detailsOpenKeys, setDetailsOpenKeys] = React.useState<ReadonlySet<string>>(EMPTY_STRING_SET);
  const [openUIInteractedKeys, setOpenUIInteractedKeys] = React.useState<ReadonlySet<string>>(EMPTY_STRING_SET);
  const [selectionLockedKeys, setSelectionLockedKeys] = React.useState<ReadonlySet<string>>(EMPTY_STRING_SET);
  const selectionLockedRef = React.useRef<ReadonlySet<string>>(EMPTY_STRING_SET);
  selectionLockedRef.current = selectionLockedKeys;

  const measuredHeightsRef = React.useRef<Map<string, number>>(new Map());
  const estimatedHeightCacheRef = React.useRef<Map<string, CachedEstimatedHeight>>(new Map());
  const rowElementsRef = React.useRef<Map<string, HTMLElement>>(new Map());
  const elementKeyRef = React.useRef<WeakMap<Element, string>>(new WeakMap());
  const rowResizeObserverRef = React.useRef<ResizeObserver | null>(null);
  const lastAnchorRef = React.useRef<VisualAnchor | null>(null);
  const prevFirstItemKeyRef = React.useRef<string | undefined>(undefined);
  const prevBindingForVirtualRef = React.useRef<string | null>(scrollBindingId);

  const itemsRef = React.useRef(items);
  itemsRef.current = items;
  const itemKeysRef = React.useRef(itemKeys);
  itemKeysRef.current = itemKeys;

  const estimatedHeights = React.useMemo(() => {
    const containerWidth = viewportMetrics.width;
    const cache = estimatedHeightCacheRef.current;
    return items.map((item, index) => {
      const anchor = anchors[index]!;
      const hasTimeBreak = breaks.has(anchor.id) && anchor.at !== null;
      let hasDispatchHead = false;
      if (item.kind === "dispatch-group") {
        const prev = items[index - 1];
        const sameSpeakerPrev =
          !breaks.has(anchor.id) &&
          prev?.kind === "entry" &&
          prev.entry.kind === "message" &&
          speakerKey(prev.entry.speaker) === speakerKey(item.group.hub);
        hasDispatchHead = !sameSpeakerPrev;
      }
      return resolveCachedEstimatedHeight(cache, itemKeys[index]!, item, { hasTimeBreak, hasDispatchHead, fold, containerWidth });
    });
  }, [items, itemKeys, anchors, breaks, fold, viewportMetrics.width]);

  const layout = React.useMemo(
    () => buildVirtualLayout(itemKeys, measuredHeightsRef.current, estimatedHeights, viewportMetrics.gap),
    // layoutVersion 은 실측 높이 맵이 갱신될 때만 오르며 누적 오프셋을 다시 계산한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemKeys, estimatedHeights, viewportMetrics.gap, layoutVersion],
  );
  const layoutRef = React.useRef(layout);
  layoutRef.current = layout;

  const revealed = React.useRef<number | null>(null);
  const revealMatchedIndex = React.useMemo(
    () => (reveal ? findItemIndexForEntryId(items, reveal.entryId) : -1),
    [items, reveal],
  );
  const pendingRevealIndex = !reveal || revealed.current === reveal.nonce ? -1 : revealMatchedIndex;
  const pendingRevealIndexRef = React.useRef(pendingRevealIndex);
  pendingRevealIndexRef.current = pendingRevealIndex;

  // 대화 전환(scrollBindingId 변경) 시 가상화 캐시를 초기화한다.
  const bindingSwitched = prevBindingForVirtualRef.current !== scrollBindingId;
  if (bindingSwitched) {
    prevBindingForVirtualRef.current = scrollBindingId;
    measuredHeightsRef.current.clear();
    estimatedHeightCacheRef.current.clear();
    lastAnchorRef.current = null;
    prevFirstItemKeyRef.current = undefined;
    windowRangeRef.current = null;
  }

  // 이전 기록 prepend 감지: 첫 항목이 뒤로 밀렸으면 읽기 창을 같은 몫만큼 밀어 읽던 행을 언마운트하지 않는다.
  const currentFirstItemKey = itemKeys[0];
  let shiftedRange: VirtualRange | null = null;
  if (
    !bindingSwitched &&
    prevFirstItemKeyRef.current !== undefined &&
    prevFirstItemKeyRef.current !== currentFirstItemKey &&
    windowRangeRef.current !== null &&
    !nearBottomRef.current
  ) {
    const shift = keyToIndex.get(prevFirstItemKeyRef.current);
    if (shift !== undefined && shift > 0) {
      const prev = windowRangeRef.current;
      shiftedRange = {
        start: Math.max(layout.firstRenderable, prev.start + shift - MIN_OVERSCAN_ITEMS),
        end: Math.min(layout.lastRenderable, prev.end + shift),
      };
    }
  }

  // 재진입 첫 렌더에서 저장된 스크롤 스냅숏을 바로 읽어 꼬리 대신 읽던 행 창부터 마운트한다.
  const incomingSavedScroll = appliedScrollBindingRef.current !== scrollBindingId && activeServer && scrollKey
    ? getServerScrollMemory(activeServer).read(scrollKey)
    : null;
  const restoreSnapshot = pendingScrollRestoreRef.current?.snapshot ?? incomingSavedScroll;

  const virtualized = items.length > VIRTUALIZE_MIN_ITEMS && !findExpanded && !a11yExpanded;
  const virtualizedRef = React.useRef(virtualized);
  virtualizedRef.current = virtualized;

  const effectiveRange = React.useMemo<VirtualRange>(() => {
    if (items.length === 0 || layout.firstRenderable === -1) return { start: 0, end: -1 };
    if (!virtualized) return { start: 0, end: items.length - 1 };
    if (pendingRevealIndex >= 0) {
      return computeVirtualRange({
        layout,
        viewportHeight: viewportMetrics.height,
        mode: { kind: "index", index: pendingRevealIndex },
      });
    }
    if (restoreSnapshot && !restoreSnapshot.following) {
      const anchorIdx = restoreSnapshot.anchorKey ? keyToIndex.get(restoreSnapshot.anchorKey) : undefined;
      if (anchorIdx !== undefined) {
        return computeVirtualRange({
          layout,
          viewportHeight: viewportMetrics.height,
          mode: { kind: "index", index: anchorIdx },
        });
      }
      return computeVirtualRange({
        layout,
        viewportHeight: viewportMetrics.height,
        mode: { kind: "scroll", scrollTop: restoreSnapshot.scrollTop },
      });
    }
    if (restoreSnapshot?.following || nearBottomRef.current) {
      return computeVirtualRange({
        layout,
        viewportHeight: viewportMetrics.height,
        mode: { kind: "tail" },
      });
    }
    if (shiftedRange) return shiftedRange;
    if (windowRange && !bindingSwitched) {
      const start = Math.max(layout.firstRenderable, Math.min(layout.lastRenderable, windowRange.start));
      const end = Math.max(start, Math.min(layout.lastRenderable, windowRange.end));
      return { start, end };
    }
    return computeVirtualRange({
      layout,
      viewportHeight: viewportMetrics.height,
      mode: { kind: "tail" },
    });
  }, [
    items.length,
    layout,
    virtualized,
    pendingRevealIndex,
    restoreSnapshot,
    keyToIndex,
    viewportMetrics.height,
    windowRange,
    bindingSwitched,
    scrollBindingId,
    shiftedRange,
  ]);
  windowRangeRef.current = effectiveRange;

  const { begin: beginSend, active: sendingToTail, targetId: sentId, cancel: cancelSendMotion } = useSentBubble({
    scope: scrollBindingId,
    logRef,
    findBubble: (log, id) => log.querySelector<HTMLElement>(`.group-chat-human[data-entry-id="${CSS.escape(id)}"] > .group-chat-bubble`),
    onStart: () => {
      pendingScrollRestoreRef.current = null;
      lastAnchorRef.current = null;
      endPinUntilRef.current = -Infinity;
      autoScrolling.current = false;
      chatRef.current?.removeAttribute("data-reading");
    },
    onScroll: (log) => {
      // 실시간 행이 접수보다 먼저 와도 실제 전환이 시작되기까지는 기존 창을 유지한다.
      nearBottomRef.current = false;
      programmaticTop.current = log.scrollTop;
      syncWindowForScroll(log, false);
    },
    onFinish: (log, arrived) => {
      programmaticTop.current = log.scrollTop;
      lastAnchorRef.current = arrived ? null : readCurrentVisualAnchor(log);
      setFollowing(log, arrived);
      syncWindowForScroll(log, arrived);
      saveScrollSnapshot(activeServerRef.current, scrollKeyRef.current, log, arrived);
    },
  });
  const sentIndex = React.useMemo(() => sentId === null ? -1 : findItemIndexForEntryId(items, sentId), [items, sentId]);
  // 이미 바닥을 보던 중에 접수를 기다리는 내 행 뒤로 다른 창의 발화나 응답이
  // 들어오면 그 행까지는 평소처럼 따라간다. 과거 읽기와 전환 중에는 건너뛰지 않는다.
  const hasLaterRow = React.useRef(false);
  hasLaterRow.current = sentIndex >= 0 && sentIndex < layout.lastRenderable;
  const sendOwnsScroll = React.useCallback(() =>
    sendingToTail.current && !(nearBottomRef.current && hasLaterRow.current), [sendingToTail]);
  const pinnedIndices = React.useMemo<ReadonlySet<number>>(() => {
    if (!virtualized) return new Set<number>();
    const pinned = new Set<number>();
    if (pendingRevealIndex >= 0) pinned.add(pendingRevealIndex);
    if (sentIndex >= 0) pinned.add(sentIndex);
    if (focusedItemKey) {
      const idx = keyToIndex.get(focusedItemKey);
      if (idx !== undefined) pinned.add(idx);
    }
    for (const key of stickyRowKeys) {
      const idx = keyToIndex.get(key);
      if (idx !== undefined) pinned.add(idx);
    }
    for (const key of detailsOpenKeys) {
      const idx = keyToIndex.get(key);
      if (idx !== undefined) pinned.add(idx);
    }
    for (const key of openUIInteractedKeys) {
      const idx = keyToIndex.get(key);
      if (idx !== undefined) pinned.add(idx);
    }
    for (const key of selectionLockedKeys) {
      const idx = keyToIndex.get(key);
      if (idx !== undefined) pinned.add(idx);
    }
    return pinned;
  }, [virtualized, pendingRevealIndex, sentIndex, focusedItemKey, stickyRowKeys, detailsOpenKeys, openUIInteractedKeys, selectionLockedKeys, keyToIndex]);

  const segments = React.useMemo(
    () => buildMountedSegments(layout, effectiveRange, pinnedIndices, !virtualized),
    [layout, effectiveRange, pinnedIndices, virtualized],
  );

  const syncWindowForScroll = React.useCallback((log: HTMLElement, following: boolean) => {
    if (!virtualizedRef.current) return;
    const currentLayout = layoutRef.current;
    if (currentLayout.count === 0 || currentLayout.firstRenderable === -1) return;
    const vh = log.clientHeight > 0 ? log.clientHeight : viewportMetricsRef.current.height;
    const headerOffset = measureHeaderOffset(log.firstElementChild, viewportMetricsRef.current.gap);
    const localScrollTop = Math.max(0, log.scrollTop - headerOffset);
    const nextRange = computeVirtualRange({
      layout: currentLayout,
      viewportHeight: vh,
      mode: following ? { kind: "tail" } : { kind: "scroll", scrollTop: localScrollTop },
      prevRange: following ? null : windowRangeRef.current,
    });
    if (!virtualRangesEqual(windowRangeRef.current, nextRange)) {
      windowRangeRef.current = nextRange;
      setWindowRange(nextRange);
    }
  }, []);

  const exitFindExpanded = React.useCallback((log: HTMLElement | null) => {
    if (!findExpandedRef.current || selectionLockedRef.current.size > 0) return;
    const anchor = readCurrentVisualAnchor(log);
    if (anchor) lastAnchorRef.current = anchor;
    const currentLayout = layoutRef.current;
    if (log && currentLayout.count > 0 && currentLayout.firstRenderable !== -1) {
      const vh = log.clientHeight > 0 ? log.clientHeight : viewportMetricsRef.current.height;
      const anchorIdx = anchor ? itemKeysRef.current.indexOf(anchor.key) : -1;
      const headerOffset = measureHeaderOffset(log.firstElementChild, viewportMetricsRef.current.gap);
      const localScrollTop = Math.max(0, log.scrollTop - headerOffset);
      const nextRange = computeVirtualRange({
        layout: currentLayout,
        viewportHeight: vh,
        mode: nearBottomRef.current
          ? { kind: "tail" }
          : anchorIdx >= 0
            ? { kind: "index", index: anchorIdx }
            : { kind: "scroll", scrollTop: localScrollTop },
      });
      windowRangeRef.current = nextRange;
      setWindowRange(nextRange);
    }
    setFindExpanded(false);
  }, []);

  const expandForA11yReading = React.useCallback((boundaryIndex: number) => {
    const log = logRef.current;
    const targetKey = itemKeysRef.current[boundaryIndex] ?? null;
    if (log) {
      pendingScrollRestoreRef.current = null;
      lastAnchorRef.current = readCurrentVisualAnchor(log);
    }
    flushSync(() => {
      setA11yExpanded(true);
    });
    if (!targetKey) return;
    const rowEl = rowElementsRef.current.get(targetKey) ?? null;
    if (!rowEl) return;
    // 경계 단추가 언마운트되며 activeElement 가 BODY 로 떨어지지 않도록 원래 경계에 이어지는 논리 행으로 읽기 포커스를 인계한다.
    const hadTabIndex = rowEl.hasAttribute("tabindex");
    if (!hadTabIndex) {
      rowEl.tabIndex = -1;
      rowEl.addEventListener("blur", () => {
        if (!hadTabIndex) rowEl.removeAttribute("tabindex");
      }, { once: true });
    }
    rowEl.focus({ preventScroll: true });
  }, []);

  const handleRowStickyChange = React.useCallback((rowKey: string, sticky: boolean) => {
    setStickyRowKeys((current) => {
      if (current.has(rowKey) === sticky) return current;
      const next = new Set(current);
      if (sticky) next.add(rowKey);
      else next.delete(rowKey);
      return next;
    });
  }, []);

  const rowRefCallbacksRef = React.useRef<Map<string, (el: HTMLElement | null) => void>>(new Map());
  const registerVirtualRow = React.useCallback((rowKey: string, el: HTMLElement | null) => {
    const prev = rowElementsRef.current.get(rowKey);
    if (prev === el) return;
    if (prev) {
      rowResizeObserverRef.current?.unobserve(prev);
      rowElementsRef.current.delete(rowKey);
    }
    if (el) {
      rowElementsRef.current.set(rowKey, el);
      elementKeyRef.current.set(el, rowKey);
      rowResizeObserverRef.current?.observe(el);
    } else {
      rowRefCallbacksRef.current.delete(rowKey);
    }
  }, []);
  const getRowRef = React.useCallback((rowKey: string) => {
    let cb = rowRefCallbacksRef.current.get(rowKey);
    if (!cb) {
      cb = (el: HTMLElement | null) => registerVirtualRow(rowKey, el);
      rowRefCallbacksRef.current.set(rowKey, cb);
    }
    return cb;
  }, [registerVirtualRow]);

  // 바닥을 따라가는 동안은 브라우저 scroll anchoring 을 끈다 — 보이던 줄(방금 보낸 말 등)이 재정렬로 목록 위쪽으로 옮겨 가면
  // anchoring 이 그 줄을 따라 scrollTop 을 끌어올리고, 그 scroll 사건을 사람이 위로 올린 것으로 읽어 따라가기가 풀린다.
  // 위로 올려 읽는 중에는 anchoring 이 읽던 자리를 지키므로 켜 둔다.
  // 같은 판정이 대화 칸의 `data-reading` 도 단다 — 위로 읽는 동안 데스크톱 독의 진행·요약 줄이 캡슐 뒤로 비켜난다(group-chat.css).
  // 판정은 스크롤마다 서므로 렌더를 돌리지 않고 속성만 고친다.
  const setFollowing = React.useCallback((log: HTMLElement, following: boolean) => {
    nearBottomRef.current = following;
    log.style.overflowAnchor = following ? "none" : "";
    chatRef.current?.toggleAttribute("data-reading", !following);
  }, []);
  const saveScrollSnapshot = React.useCallback((
    server: ServerStore | null,
    key: string | null,
    log: HTMLElement | null,
    followingOverride?: boolean,
  ) => {
    if (!server || !key || !log) return;
    if (log.closest("[inert]") || log.clientHeight === 0) return;
    if (pendingScrollRestoreRef.current !== null) return;
    const maxScroll = Math.max(0, log.scrollHeight - log.clientHeight);
    if (maxScroll === 0 && log.scrollTop === 0) return;
    const captured = captureElementScrollSnapshot(log, 60);
    const effectiveFollowing = followingOverride === undefined ? captured.following : followingOverride;
    const anchor = effectiveFollowing ? null : (readCurrentVisualAnchor(log) ?? lastAnchorRef.current);
    getServerScrollMemory(server).save(key, {
      ...captured,
      following: effectiveFollowing,
      ...(anchor ? { anchorKey: anchor.key, anchorOffset: anchor.offsetTop } : {}),
    });
  }, []);
  const tryApplyPendingScrollRestore = React.useCallback((log: HTMLElement, loading: boolean, entryCount: number, currentGrowth: string): boolean => {
    const pending = pendingScrollRestoreRef.current;
    if (!pending) return false;
    if (log.closest("[inert]") || log.clientHeight === 0) return false;
    setFollowing(log, pending.snapshot.following);
    if (entryCount === 0) return true;
    if (pending.initialGrowth !== null && pending.initialGrowth !== currentGrowth) {
      pendingScrollRestoreRef.current = null;
      return false;
    }
    if (!loading && pending.initialGrowth === null) {
      pending.initialGrowth = currentGrowth;
    }
    if (pending.snapshot.following) {
      log.scrollTop = Math.max(0, log.scrollHeight - log.clientHeight);
      programmaticTop.current = log.scrollTop;
      if (!loading) pendingScrollRestoreRef.current = null;
      return true;
    }
    const anchorKey = pending.snapshot.anchorKey;
    const anchorEl = anchorKey ? rowElementsRef.current.get(anchorKey) : undefined;
    const logRect = log.getBoundingClientRect();
    const anchorRect = anchorEl?.isConnected ? anchorEl.getBoundingClientRect() : null;
    if (anchorKey && anchorRect && anchorRect.height > 0 && logRect.height > 0) {
      const targetOffset = pending.snapshot.anchorOffset ?? 0;
      const desiredTop = log.scrollTop + (anchorRect.top - logRect.top) - targetOffset;
      const maxScroll = Math.max(0, log.scrollHeight - log.clientHeight);
      log.scrollTop = Math.min(maxScroll, Math.max(0, desiredTop));
      programmaticTop.current = log.scrollTop;
      lastAnchorRef.current = { key: anchorKey, offsetTop: targetOffset, scrollTop: log.scrollTop };
      if (!loading) pendingScrollRestoreRef.current = null;
      return true;
    }
    const maxScroll = Math.max(0, log.scrollHeight - log.clientHeight);
    restoreElementScrollSnapshot(log, pending.snapshot);
    programmaticTop.current = log.scrollTop;
    syncWindowForScroll(log, false);
    if (!loading && (maxScroll >= pending.snapshot.scrollTop || pending.snapshot.scrollTop === 0)) {
      pendingScrollRestoreRef.current = null;
    }
    return true;
  }, [setFollowing, syncWindowForScroll]);
  // 사람이 이 기록을 스크롤한 마지막 입력 시각 — 그 직후의 scroll 사건은 사람의 뜻으로 읽는다.
  const userScrollAt = React.useRef(-Infinity);
  const endPinUntilRef = React.useRef(-Infinity);
  const markUserScroll = React.useCallback(() => {
    userScrollAt.current = performance.now();
    endPinUntilRef.current = -Infinity;
    pendingScrollRestoreRef.current = null;
    programmaticTop.current = null;
  }, []);
  // 스크롤바를 누른 뒤 한참 있다 움직일 수도 있다 — 누르는 동안은 250ms 창과 별개로 사람의 입력이다.
  const scrollPointers = React.useRef(new Set<number>());
  const autoScrolling = React.useRef(false);
  React.useEffect(() => {
    const endAutoScroll = () => {
      if (!autoScrolling.current) return;
      autoScrolling.current = false;
      saveScrollSnapshot(activeServerRef.current, scrollKeyRef.current, logRef.current, nearBottomRef.current);
    };
    const release = (event: PointerEvent) => {
      if (scrollPointers.current.delete(event.pointerId)) markUserScroll();
    };
    const blur = () => {
      if (scrollPointers.current.size > 0) markUserScroll();
      scrollPointers.current.clear();
      endAutoScroll();
    };
    const find = (event: KeyboardEvent) => {
      endAutoScroll();
      // 브라우저 찾기 종료(Escape) 시 선택 영역이 없으면 현재 읽고 있는 위치 중심으로 가상화 창에 복귀한다.
      if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        exitFindExpanded(logRef.current);
        return;
      }
      // 브라우저 찾기는 페이지 밖에서 움직인다 — 찾기를 열거나 다음 결과로 가면 먼저 읽기로 전환하고 전체 행을 마운트해 화면 밖 텍스트도 찾게 한다.
      if (!((event.metaKey || event.ctrlKey) && ["f", "g"].includes(event.key.toLowerCase())) && event.key !== "F3") return;
      const log = logRef.current;
      if (log && !log.closest("[inert]") && log.clientHeight > 0) {
        endPinUntilRef.current = -Infinity;
        pendingScrollRestoreRef.current = null;
        setFollowing(log, false);
        lastAnchorRef.current = readCurrentVisualAnchor(log);
        saveScrollSnapshot(activeServerRef.current, scrollKeyRef.current, log, false);
        if (itemsRef.current.length > VIRTUALIZE_MIN_ITEMS && !findExpandedRef.current) {
          flushSync(() => {
            setFindExpanded(true);
          });
        }
        lastAnchorRef.current = null;
      }
    };
    // 기록 밖에서 놓거나 창을 떠나도 드래그가 남지 않게 한다. 기본 단축키·포인터 동작은 가로채지 않는다.
    window.addEventListener("pointerdown", endAutoScroll, true);
    window.addEventListener("wheel", endAutoScroll, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", find, true);
    return () => {
      window.removeEventListener("pointerdown", endAutoScroll, true);
      window.removeEventListener("wheel", endAutoScroll, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", find, true);
      scrollPointers.current.clear();
      endAutoScroll();
    };
  }, [exitFindExpanded, markUserScroll, saveScrollSnapshot, setFollowing]);
  const last = entries[entries.length - 1];
  const first = entries[0]?.id;
  const growth = `${entries.length}:${first ?? ""}:${last?.id ?? ""}:${snapshot.decision?.id ?? ""}:${snapshot.holds.map((hold) => hold.id).join(",")}`;
  const growthRef = React.useRef(growth);
  growthRef.current = growth;
  const placed = React.useRef<{ readonly first: string | undefined; readonly height: number } | null>(null);

  // 대화 전환 시 React 상태(찾기·접근성 확장·포커스·펼침·창)를 정리한다.
  React.useEffect(() => {
    setFindExpanded(false);
    setA11yExpanded(false);
    setFocusedItemKey(null);
    setStickyRowKeys(EMPTY_STRING_SET);
    setDetailsOpenKeys(EMPTY_STRING_SET);
    setOpenUIInteractedKeys(EMPTY_STRING_SET);
    setSelectionLockedKeys(EMPTY_STRING_SET);
    setWindowRange(null);
  }, [scrollBindingId]);

  // 드래그 선택·찾기 선택이 걸린 행은 언마운트하지 않도록 선택 변화를 구독한다.
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const onSelectionChange = () => {
      const next = readSelectionRowKeys(logRef.current, itemKeysRef.current);
      if (stringSetsEqual(selectionLockedRef.current, next)) return;
      selectionLockedRef.current = next;
      setSelectionLockedKeys(next);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  // 네이티브 `<details>` 펼침과 OpenUI 폼·체크리스트·액션 상호작용 행을 추적해 화면 밖 언마운트로 지역 상태가 사라지지 않게 보존한다.
  React.useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const onToggle = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLDetailsElement)) return;
      const row = target.closest<HTMLElement>("[data-virtual-key]");
      const rowKey = row?.dataset.virtualKey;
      if (!row || !rowKey) return;
      const hasOpen = row.querySelector("details[open]") !== null;
      setDetailsOpenKeys((current) => {
        if (current.has(rowKey) === hasOpen) return current;
        const next = new Set(current);
        if (hasOpen) next.add(rowKey);
        else next.delete(rowKey);
        return next;
      });
    };
    const onOpenUIInteract = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const owned = target.closest("[data-openui-owned]");
      if (!owned) return;
      if (event.type === "click") {
        const control = target.closest("button, input, select, textarea, label, [role='tab'], [role='checkbox']");
        if (!control || (control instanceof HTMLButtonElement && control.disabled)) return;
      }
      const rowKey = owned.closest<HTMLElement>("[data-virtual-key]")?.dataset.virtualKey;
      if (!rowKey) return;
      setOpenUIInteractedKeys((current) => {
        if (current.has(rowKey)) return current;
        const next = new Set(current);
        next.add(rowKey);
        return next;
      });
    };
    log.addEventListener("toggle", onToggle, true);
    log.addEventListener("input", onOpenUIInteract, true);
    log.addEventListener("change", onOpenUIInteract, true);
    log.addEventListener("click", onOpenUIInteract, true);
    return () => {
      log.removeEventListener("toggle", onToggle, true);
      log.removeEventListener("input", onOpenUIInteract, true);
      log.removeEventListener("change", onOpenUIInteract, true);
      log.removeEventListener("click", onOpenUIInteract, true);
    };
  }, []);

  // 서버 전환 복귀 시 저장된 스크롤 위치(`core:scroll-memory`)를 첫 페인트 전에 복원한다.
  React.useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;
    if (appliedScrollBindingRef.current !== scrollBindingId) {
      appliedScrollBindingRef.current = scrollBindingId;
      const saved = activeServer && scrollKey ? getServerScrollMemory(activeServer).read(scrollKey) : null;
      if (saved) {
        pendingScrollRestoreRef.current = { snapshot: saved, initialGrowth: null };
        setFollowing(log, saved.following);
      } else {
        pendingScrollRestoreRef.current = null;
        setFollowing(log, true);
        if (!log.closest("[inert]") && log.clientHeight > 0) {
          const nextTop = Math.max(0, log.scrollHeight - log.clientHeight);
          if (log.scrollTop !== nextTop) {
            log.scrollTop = nextTop;
            programmaticTop.current = log.scrollTop;
          }
        }
      }
    }
    tryApplyPendingScrollRestore(log, snapshot.loading, entries.length, growth);
  }, [activeServer, scrollKey, scrollBindingId, snapshot.loading, entries.length, growth, setFollowing, tryApplyPendingScrollRestore]);

  // 이전 쪽이 앞에 붙는 경우·가상 창 이동·동적 높이 보정에서 커밋 직후 보던 줄을 지킨다.
  React.useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;

    // 창 범위가 prepend/reveal 등으로 파생 계산된 경우 상태에도 동기화해 다음 렌더에서 되돌아가지 않게 한다.
    if (virtualized && !virtualRangesEqual(windowRange, effectiveRange)) {
      setWindowRange(effectiveRange);
    }

    const prevFirstKey = prevFirstItemKeyRef.current;
    prevFirstItemKeyRef.current = currentFirstItemKey;
    const isPrepend =
      prevFirstKey !== undefined &&
      prevFirstKey !== currentFirstItemKey &&
      keyToIndex.has(prevFirstKey);

    const before = placed.current;
    let height = before?.height ?? 0;

    // 가상화 모드에서만 마운트된 행의 실측 높이를 커밋 직후 동기 반영한다(비가상화는 ResizeObserver가 비동기 기록).
    if (virtualized && !log.closest("[inert]") && log.clientHeight > 0) {
      let measuredChanged = false;
      for (const [key, el] of rowElementsRef.current) {
        if (!el.isConnected) continue;
        const h = el.getBoundingClientRect().height;
        if (h > 0) {
          const prevH = measuredHeightsRef.current.get(key);
          if (prevH === undefined || Math.abs(prevH - h) >= 0.5) {
            measuredHeightsRef.current.set(key, h);
            measuredChanged = true;
          }
        }
      }
      if (measuredChanged) {
        setLayoutVersion((v) => v + 1);
      }
    }

    if (sendOwnsScroll()) {
      placed.current = { first, height: log.scrollHeight };
      return;
    }
    if (pendingScrollRestoreRef.current === null && pendingRevealIndex < 0 && !log.closest("[inert]") && log.clientHeight > 0) {
      if (nearBottomRef.current) {
        height = log.scrollHeight;
        if (height - log.clientHeight - log.scrollTop > 1) {
          log.scrollTop = Math.max(0, height - log.clientHeight);
          programmaticTop.current = log.scrollTop;
        }
      } else {
        const compensatedByAnchor = compensateAnchorScroll(log, lastAnchorRef, rowElementsRef.current, programmaticTop);
        if (isPrepend || (before?.first !== undefined && before.first !== first && entries.some((entry) => entry.id === before.first))) {
          height = log.scrollHeight;
          if (!compensatedByAnchor) {
            log.scrollTop += height - (before?.height ?? 0);
            programmaticTop.current = log.scrollTop;
          }
        }
        if (findExpanded) {
          lastAnchorRef.current = null;
        } else {
          const nextAnchor = readCurrentVisualAnchor(log);
          if (nextAnchor) {
            lastAnchorRef.current = nextAnchor;
          } else if (virtualized && log.getBoundingClientRect().height > 0) {
            syncWindowForScroll(log, false);
          }
        }
      }
    } else if (before?.first !== undefined && before.first !== first && entries.some((entry) => entry.id === before.first)) {
      height = log.scrollHeight;
      if (!nearBottomRef.current) {
        log.scrollTop += height - before.height;
        programmaticTop.current = log.scrollTop;
      }
    }
    placed.current = { first, height };
  }, [first, currentFirstItemKey, effectiveRange, findExpanded, a11yExpanded, keyToIndex, virtualized, windowRange, growth, syncWindowForScroll]); // eslint-disable-line react-hooks/exhaustive-deps -- entries 는 growth/first 와 함께 바뀐다.

  // 초기 배치·흐르는 말·늦은 마크다운·결정 카드·개별 행 동적 크기 변화를 관찰한다.
  React.useEffect(() => {
    const log = logRef.current;
    const column = log?.firstElementChild;
    if (!log || !column || typeof ResizeObserver === "undefined") return;
    setFollowing(log, nearBottomRef.current);

    const isPanelMotionActive = () => log.closest('[data-objective-panel-motion="true"], [data-browser-panel-motion="true"]') !== null;

    const updateViewportMetrics = () => {
      if (log.closest("[inert]") || log.clientHeight === 0) return;
      if (isPanelMotionActive()) return;
      const nextH = Math.round(log.clientHeight);
      const nextW = Math.round(log.clientWidth);
      const nextGap = readColumnGap(column);
      const prev = viewportMetricsRef.current;
      const widthChanged = nextW > 0 && Math.abs(nextW - prev.width) >= 2;
      const heightChanged = nextH > 0 && Math.abs(nextH - prev.height) >= 2;
      const gapChanged = Math.abs(nextGap - prev.gap) >= 0.5;
      if (widthChanged) {
        // 폭이 바뀌면 줄바꿈이 달라지므로 비마운트 행의 캐시 높이를 비운다.
        const mountedKeys = new Set(rowElementsRef.current.keys());
        for (const cachedKey of Array.from(measuredHeightsRef.current.keys())) {
          if (!mountedKeys.has(cachedKey)) measuredHeightsRef.current.delete(cachedKey);
        }
      }
      if (widthChanged || heightChanged || gapChanged) {
        setViewportMetrics({
          height: nextH > 0 ? nextH : prev.height,
          width: nextW > 0 ? nextW : prev.width,
          gap: nextGap,
        });
      }
    };

    const stabilizeScrollOnResize = (panelMotion: boolean) => {
      // 크기 측정은 계속하되 발신 중에는 패널 정착도 같은 프레임의 이동에 맡긴다.
      if (sendOwnsScroll()) return;
      if (nearBottomRef.current) {
        const height = log.scrollHeight;
        placed.current = { first: placed.current?.first, height };
        log.scrollTop = height;
        programmaticTop.current = log.scrollTop;
        return;
      }
      if (lastAnchorRef.current === null) {
        lastAnchorRef.current = readCurrentVisualAnchor(log);
      }
      compensateAnchorScroll(log, lastAnchorRef, rowElementsRef.current, programmaticTop, panelMotion);
    };

    updateViewportMetrics();

    const rowObserver = new ResizeObserver((observerEntries) => {
      if (log.closest("[inert]") || log.clientHeight === 0) return;
      let changed = false;
      for (const entry of observerEntries) {
        const key = elementKeyRef.current.get(entry.target);
        if (!key) continue;
        const h = entry.target.getBoundingClientRect().height;
        if (h <= 0) continue;
        const prevH = measuredHeightsRef.current.get(key);
        if (prevH === undefined || Math.abs(prevH - h) >= 0.5) {
          measuredHeightsRef.current.set(key, h);
          changed = true;
        }
      }
      if (!changed) return;
      const panelMotion = isPanelMotionActive();
      if (pendingScrollRestoreRef.current === null && pendingRevealIndexRef.current < 0) {
        stabilizeScrollOnResize(panelMotion);
      }
      if (virtualizedRef.current && !panelMotion) {
        setLayoutVersion((v) => v + 1);
      }
    });
    rowResizeObserverRef.current = rowObserver;
    for (const el of rowElementsRef.current.values()) rowObserver.observe(el);

    const observer = new ResizeObserver(() => {
      // 산 채로 숨긴 대화의 배치는 읽기 위치나 따라가기 의도를 바꾸지 않는다.
      if (log.closest("[inert]") || log.clientHeight === 0) return;
      const panelMotion = isPanelMotionActive();
      updateViewportMetrics();
      const height = log.scrollHeight;
      placed.current = { first: placed.current?.first, height };
      if (tryApplyPendingScrollRestore(log, snapshotLoadingRef.current, entriesLengthRef.current, growthRef.current)) {
        return;
      }
      if (pendingRevealIndexRef.current >= 0) return;
      stabilizeScrollOnResize(panelMotion);
      if (!panelMotion) syncWindowForScroll(log, nearBottomRef.current);
    });
    observer.observe(column);
    observer.observe(log);
    const stage = log.closest<HTMLElement>(".conversation-stage");
    const onPanelSettled = () => {
      if (log.closest("[inert]") || log.clientHeight === 0) return;
      updateViewportMetrics();
      if (pendingScrollRestoreRef.current === null && pendingRevealIndexRef.current < 0) {
        stabilizeScrollOnResize(true);
        syncWindowForScroll(log, nearBottomRef.current);
      }
      if (virtualizedRef.current) {
        setLayoutVersion((v) => v + 1);
      }
    };
    stage?.addEventListener("fleet:objective-panel-settled", onPanelSettled);
    stage?.addEventListener("fleet:browser-panel-settled", onPanelSettled);
    // 새로 선 OpenUI 블록(흐르던 말풍선이 확정 줄로 바뀌는 턴 끝 등)은 첫 그림 전까지 비어 있다 — 그 사이 강제 레이아웃이
    // scrollTop 을 자르고 높이가 같은 크기로 돌아오면 RO 가 침묵해, 잘린 자리로 한 프레임이 그려진다. 블록 상태가 바뀐 직후
    // (마이크로태스크, 페인트 전) 따라가는 중이면 바닥을 다시 맞춘다. 위로 읽는 중이면 건드리지 않는다.
    const drawn = typeof MutationObserver === "undefined" ? null : new MutationObserver((records) => {
      if (!nearBottomRef.current || log.closest("[inert]") || log.clientHeight === 0) return;
      if (!records.some((record) => record.oldValue !== (record.target as Element).getAttribute("data-openui-state"))) return;
      const height = log.scrollHeight;
      if (height - log.clientHeight - log.scrollTop <= 1) return;
      placed.current = { first: placed.current?.first, height };
      log.scrollTop = height;
      programmaticTop.current = log.scrollTop;
    });
    drawn?.observe(column, { subtree: true, attributes: true, attributeFilter: ["data-openui-state"], attributeOldValue: true });
    return () => {
      stage?.removeEventListener("fleet:objective-panel-settled", onPanelSettled);
      stage?.removeEventListener("fleet:browser-panel-settled", onPanelSettled);
      observer.disconnect();
      rowObserver.disconnect();
      if (rowResizeObserverRef.current === rowObserver) rowResizeObserverRef.current = null;
      drawn?.disconnect();
    };
  }, [sendOwnsScroll, setFollowing, syncWindowForScroll, tryApplyPendingScrollRestore]);

  // 드러내기 — 그 줄이 아직 없으면(쪽을 읽는 중) 줄이 올 때 다시 찾는다. 찾은 요청만 끝낸다.
  React.useEffect(() => {
    if (!reveal || revealed.current === reveal.nonce) return;
    cancelSendMotion();
    const nodes = Array.from(logRef.current?.querySelectorAll<HTMLElement>("[data-entry-id], [data-entry-ids]") ?? []);
    const target =
      nodes.find((node) => node.dataset.entryId === reveal.entryId)
      ?? nodes.find((node) => node.dataset.entryIds?.split(" ").includes(reveal.entryId));
    if (!target) return;
    revealed.current = reveal.nonce;
    // 부드러운 이동의 첫 사건은 아직 바닥 60px 안이라, 따라가기가 다시 켜지고 다음 사건이 바닥으로 되돌린다.
    // 한 번에 옮기면 그 사건은 이미 대상 자리라 따라가기를 다시 켜지 않는다.
    if (logRef.current) {
      const log = logRef.current;
      pendingScrollRestoreRef.current = null;
      setFollowing(log, false);
      // 기록 상자만 옮긴다. scrollIntoView 는 overflow:hidden 인 바깥 조상까지 굴려, 바닥의 줄을 가운데로 못 올리는 몫만큼
      // 대화 열(독·입력창 포함)을 통째로 위로 밀어 아래를 비운다.
      const box = log.getBoundingClientRect();
      const row = target.getBoundingClientRect();
      let top: number;
      if (row.height > 0 || box.height > 0) {
        top = log.scrollTop + row.top - box.top - log.clientTop + row.height / 2 - log.clientHeight / 2;
      } else {
        const idx = findItemIndexForEntryId(itemsRef.current, reveal.entryId);
        const curLayout = layoutRef.current;
        const headerOffset = measureHeaderOffset(log.firstElementChild, viewportMetricsRef.current.gap);
        const itemCenter = idx >= 0 ? headerOffset + curLayout.offsets[idx]! + curLayout.heights[idx]! / 2 : 0;
        top = itemCenter - log.clientHeight / 2;
      }
      const destination = Math.max(0, Math.min(top, Math.max(0, log.scrollHeight - log.clientHeight)));
      if (reveal.smoothOnly && log.scrollTo && Math.abs(log.scrollTop - destination) > 1
        && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        && !["stepped", "inactive"].includes(document.documentElement.dataset.stateMotion ?? "")) {
        // 목표 언급은 강조 없이 이동한다. 시작 직후 바닥 근처의 스크롤도 사용자 추종으로 오인하지 않는다.
        autoScrolling.current = true;
        const finish = () => {
          log.removeEventListener("scrollend", finish);
          window.clearTimeout(fallback);
          if (!autoScrolling.current || revealed.current !== reveal.nonce || logRef.current !== log) return;
          autoScrolling.current = false;
          saveScrollSnapshot(activeServerRef.current, scrollKeyRef.current, log, false);
        };
        const fallback = window.setTimeout(finish, 1200);
        log.addEventListener("scrollend", finish);
        log.scrollTo({ top: destination, behavior: "smooth" });
        reveal.applied?.();
        return;
      }
      log.scrollTop = destination;
      programmaticTop.current = log.scrollTop;
      const revealedRange = windowRangeRef.current;
      if (revealedRange) setWindowRange(revealedRange);
      const anchor = readCurrentVisualAnchor(log);
      if (anchor) lastAnchorRef.current = anchor;
      saveScrollSnapshot(activeServerRef.current, scrollKeyRef.current, log, false);
    }
    if (reveal.smoothOnly) { reveal.applied?.(); return; }
    target.classList.remove("is-revealed");
    void target.offsetWidth;
    target.classList.add("is-revealed");
    const timer = window.setTimeout(() => target.classList.remove("is-revealed"), 1_600);
    // 줄을 찾은 즉시 알린다. 다음 프레임으로 미루면 StrictMode 재실행이나 growth 변경이 그 예약을 취소하고,
    // 재실행은 이미 기록한 nonce 에서 돌아와 소비가 영영 빠진다.
    reveal.applied?.();
    return () => window.clearTimeout(timer);
  }, [reveal, growth, effectiveRange.start, effectiveRange.end, saveScrollSnapshot, setFollowing, cancelSendMotion]);

  // 상대가 하나뿐이면(사령관 채팅, 구성원 없는 지휘관) 말풍선 옆 아바타를 두지 않는다. 구성원이 명부에 서면 다시 붙는다.
  // 사령관 채팅은 전언 상대가 명부에 서도 말풍선의 화자는 하나라 대화가 직접 끈다.
  const showMark = speakerMarks ?? showsSpeakerMarks(snapshot.participants);
  const showName = speakerNames;
  const now = Date.now();

  // 키보드 Tab/Shift+Tab 이 비마운트 경계를 넘으려 할 때 한 번에 전체 읽기 모드로 전환해
  // 브라우저 기본 탭 순서를 누락 없이 그대로 이어 간다.
  const handleChatKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!virtualizedRef.current) return;
    const log = logRef.current;
    const column = log?.firstElementChild;
    if (!log || !column || log.closest("[inert]")) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!active) return;

    const currentItems = itemsRef.current;
    if (currentItems.length === 0) return;

    const mountedRows = Array.from(column.querySelectorAll<HTMLElement>("[data-virtual-row]"))
      .map((el) => ({ el, index: Number.parseInt(el.dataset.virtualIndex ?? "-1", 10) }))
      .filter((row) => row.index >= 0);
    if (mountedRows.length === 0) return;

    const expandForKeyboardTraversal = () => {
      markUserScroll();
      setFollowing(log, false);
      lastAnchorRef.current = readCurrentVisualAnchor(log);
      flushSync(() => {
        setA11yExpanded(true);
      });
    };

    const activeRowEl = active.closest<HTMLElement>("[data-virtual-row]");
    if (activeRowEl && log.contains(activeRowEl)) {
      const pos = mountedRows.findIndex((row) => row.el === activeRowEl);
      if (pos === -1) return;
      const curRow = mountedRows[pos]!;
      const rowFocusables = queryFocusableElements(curRow.el);
      if (rowFocusables.length === 0) return;

      if (event.shiftKey && active === rowFocusables[0]) {
        const prevMountedIndex = pos > 0 ? mountedRows[pos - 1]!.index : -1;
        if (curRow.index - 1 > prevMountedIndex) expandForKeyboardTraversal();
        return;
      }
      if (!event.shiftKey && active === rowFocusables[rowFocusables.length - 1]) {
        const nextMountedIndex = pos < mountedRows.length - 1 ? mountedRows[pos + 1]!.index : currentItems.length;
        if (curRow.index + 1 < nextMountedIndex) expandForKeyboardTraversal();
      }
      return;
    }

    // 「이전 기록」 단추에서 Tab 으로 내려갈 때 앞쪽 비마운트 구간이 있으면 전체를 펼쳐 브라우저 기본 순서를 지킨다.
    if (!event.shiftKey && active.classList.contains("group-chat-older") && log.contains(active)) {
      if (mountedRows[0]!.index > 0) expandForKeyboardTraversal();
      return;
    }

    // 입력 독의 첫 포커스 요소에서 Shift+Tab 으로 올라올 때 뒤쪽 비마운트 구간이 있으면 전체를 펼쳐 마지막 요소부터 이어진다.
    if (event.shiftKey && dockRef.current?.contains(active)) {
      const dockFocusables = queryFocusableElements(dockRef.current);
      if (dockFocusables[0] !== active) return;
      const lastMounted = mountedRows[mountedRows.length - 1]!;
      const cardsAfterLast = Array.from(column.children).slice(Array.from(column.children).indexOf(lastMounted.el) + 1)
        .filter((el) => !el.hasAttribute("data-virtual-spacer") && !el.hasAttribute("data-virtual-a11y-expand"));
      if (cardsAfterLast.some((el) => queryFocusableElements(el).length > 0)) return;
      if (lastMounted.index < currentItems.length - 1) expandForKeyboardTraversal();
    }
  }, [markUserScroll, setFollowing]);

  const unavailableNames = snapshot.unavailableObjectiveIds
    .map((id) => findSpeaker(snapshot, id)?.name)
    .filter((name): name is string => typeof name === "string");
  const renderedComposer = composer;
  const inlineWorking = Boolean(renderComposerWithWorking || (inlineWorkingRow && renderedComposer));
  const workingLine = <GroupWorkingLine working={snapshot.working} participants={snapshot.participants} language={language} onOpenLedger={onOpenLedger} computerActor={computerActor} inline={inlineWorking} workingCapsule={workingCapsule} commodoreActivity={commodoreActivity} />;
  // 데스크톱 입력창 위 줄이 서는 대화면 결정 줄과 펼친 내용이 그 줄 가운데 칸에 함께 선다. 위 줄은 결정 전후로 같은 자리에 남아
  // 설정 칩·쿼터 링이 다시 그려지지 않는다. 폰은 이 줄에 설정·요약이 없어 지금처럼 결정 줄이 독의 한 줄이다.
  // 그동안 대화 칸은 `data-decision-row`를 단다 — 기록이 독 뒤로 흐르지 않고 독 윗선에서 끝나며, 위로 읽어도 결정 묶음은 선다(group-chat.css).
  const dockLayout = useViewMode().effective;
  const desktopDock = dockLayout !== "mobile";
  // 데스크톱은 결정을 입력 셸(입력창이 캡슐과 한 몸으로 세운다) 안에 둔다 — 이 칸은 그리지 않고 진행 줄 자리만 내준다.
  const decisionInShell = decision !== null && decisionInComposer && desktopDock;
  const decisionInTop = decision !== null && !decisionInShell && !renderComposerWithWorking && inlineWorking && desktopDock;
  // 데스크톱 쿼터 링은 컨텍스트 레일 맨 아래에 선다 — 입력창 위 줄에는 세우지 않는다(폰은 원래 이 줄에 요약을 세우지 않는다).
  const topEntriesHere = composerTopEntries && !desktopDock;
  // 사령관 작업 칩은 읽는 동안에도, 입력 셸에 결정이 들어와도 같은 독 자리를 지킨다.
  const keepWorkingChip = desktopDock && inlineWorking && inlineWorkingRow === "persistent"
    && workingCapsule === "commodore" && snapshot.working.length > 0 && !decisionInTop;
  // 데스크톱 진행 줄은 일하는 이가 있을 때만 선다 — 쉬는 동안 입력창 위에 빈 높이를 남기지 않는다.
  const topRowHere = !desktopDock || composerLead !== null || snapshot.working.length > 0;

  const renderItemAt = (index: number): React.ReactNode => {
    const item = items[index]!;
    const rowKey = itemKeys[index]!;
    const anchor = anchors[index]!;
    const time = breaks.has(anchor.id) && anchor.at !== null ? <div className="group-chat-time">{breakLabel(anchor.at, now, language)}</div> : null;
    let body: React.ReactNode;
    if (item.kind === "notes") {
      body = <TurnNotes item={item} participants={snapshot.participants} language={language} onOpenLedger={onOpenLedger} rowKey={rowKey} onStickyStateChange={handleRowStickyChange} />;
    } else if (item.kind === "dispatch-group") {
      const prev = items[index - 1];
      const sameSpeakerPrev =
        !breaks.has(anchor.id) &&
        prev?.kind === "entry" &&
        prev.entry.kind === "message" &&
        speakerKey(prev.entry.speaker) === speakerKey(item.group.hub);
      body = (
        <>
          {!showName || sameSpeakerPrev ? null : (
            <DispatchTurnHead
              speaker={item.group.hub}
              participants={snapshot.participants}
              language={language}
              onOpenLedger={onOpenLedger}
            />
          )}
          <DispatchFlowBlock
            group={item.group}
            language={language}
            onOpenRecord={onOpenCommodoreRecord}
            openLabel={boardActionLabel}
            revealedEntryId={reveal?.entryId ?? null}
            revealedNonce={reveal?.nonce ?? null}
            rowKey={rowKey}
            onStickyStateChange={handleRowStickyChange}
          />
        </>
      );
    } else if (item.kind === "exchange") {
      body = (
        <DispatchExchangeCard
          exchange={item.exchange}
          language={language}
          onOpenRelay={relay.open}
          onOpenRecord={onOpenCommodoreRecord}
          openLabel={boardActionLabel}
          revealedEntryId={reveal?.entryId ?? null}
          revealedNonce={reveal?.nonce ?? null}
          rowKey={rowKey}
          onStickyStateChange={handleRowStickyChange}
        />
      );
    } else if (item.kind === "alert-note") {
      body = <DispatchAlertNote entry={item.entry} language={language} />;
    } else {
      const prevItem = items[index - 1];
      const continuedAfterDispatch =
        !breaks.has(item.entry.id) &&
        prevItem?.kind === "dispatch-group" &&
        item.entry.kind === "message" &&
        speakerKey(item.entry.speaker) === speakerKey(prevItem.group.hub);
      body = (
        <TimelineEntry
          entry={item.entry}
          previous={flow[index - 1] ?? undefined}
          breakBefore={breaks.has(item.entry.id)}
          continuedAfterDispatch={continuedAfterDispatch}
          tail={runTails.has(item.entry.id)}
          live={liveTails.has(item.entry.id)}
          participants={snapshot.participants}
          language={language}
          onOpenLedger={onOpenLedger}
          onOpenReportObjective={onOpenReportObjective}
          onOpenCommodoreRecord={onOpenCommodoreRecord}
          boardActionLabel={boardActionLabel}
          capped={fold}
          deferLayout={!virtualized && (fold || findExpanded || a11yExpanded) && items.length >= DEFER_LAYOUT_MIN_ITEMS && index < items.length - EAGER_TAIL_ITEMS}
          report={"report" in item ? item.report : undefined}
          showMark={showMark}
          showName={showName}
          onOpenRelay={relay.open}
          onOpenUISend={onOpenUISend}
          onOpenUIDraft={onOpenUIDraft}
          rowKey={rowKey}
          onStickyStateChange={handleRowStickyChange}
        />
      );
    }
    return (
      <div
        key={rowKey}
        className="group-chat-virtual-row"
        data-virtual-row=""
        data-virtual-key={rowKey}
        data-virtual-index={index}
        ref={getRowRef(rowKey)}
      >
        {time}
        {body}
      </div>
    );
  };

  return (
    <div ref={chatRef} className="group-chat" data-decision-row={decisionInTop || decisionInShell ? "" : undefined} style={accent} onClick={onCodeCopyClick} onKeyDown={handleChatKeyDown}>
      <span className="agent-chat-sr-only" aria-live="polite" aria-atomic="true">{codeCopyAnnouncement}</span>
      <div
        ref={logRef}
        className="group-chat-log"
        role="log"
        aria-label={accessibleNames?.log ?? t("group.aria.log")}
        aria-busy={snapshot.loading}
        onWheel={markUserScroll}
        onTouchMove={markUserScroll}
        onPointerDown={(event) => {
          markUserScroll();
          scrollPointers.current.add(event.pointerId);
          // 가운데 버튼 자동 스크롤은 버튼을 놓은 뒤에도 이어진다 — 다음 클릭·wheel·키 입력까지 읽기를 유지한다.
          if (event.button === 1) {
            autoScrolling.current = true;
            setFollowing(event.currentTarget, false);
          }
        }}
        // Tab·프로그램 포커스 이동이 일으키는 scroll 도 사람의 읽기 위치를 지키고, 포커스가 든 행은 화면 밖으로 나가도 언마운트하지 않는다.
        onFocusCapture={(event) => {
          markUserScroll();
          const target = event.target instanceof Element ? event.target : null;
          const rowKey = target?.closest("[data-virtual-key]")?.getAttribute("data-virtual-key") ?? null;
          setFocusedItemKey((current) => (current === rowKey ? current : rowKey));
        }}
        onBlurCapture={(event) => {
          const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
          const rowKey = next && logRef.current?.contains(next)
            ? (next.closest("[data-virtual-key]")?.getAttribute("data-virtual-key") ?? null)
            : null;
          setFocusedItemKey((current) => (current === rowKey ? current : rowKey));
        }}
        onKeyDown={(event) => {
          if (
            event.key === "End" &&
            !event.defaultPrevented &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey
          ) {
            const target = event.target instanceof Element ? event.target : null;
            const isEditableTarget = target instanceof HTMLElement && target.isContentEditable;
            if (!isEditableTarget && !target?.closest(END_KEY_OWNING_SELECTOR)) {
              const log = event.currentTarget;
              if (!log.closest("[inert]") && log.clientHeight > 0) {
                endPinUntilRef.current = performance.now() + END_PIN_GRACE_MS;
                pendingScrollRestoreRef.current = null;
                lastAnchorRef.current = null;
                setFollowing(log, true);
                exitFindExpanded(log);
                const currentLayout = layoutRef.current;
                if (
                  virtualizedRef.current &&
                  currentLayout.lastRenderable >= 0 &&
                  (windowRangeRef.current === null || windowRangeRef.current.end < currentLayout.lastRenderable)
                ) {
                  const tailRange = computeVirtualRange({
                    layout: currentLayout,
                    viewportHeight: log.clientHeight > 0 ? log.clientHeight : viewportMetricsRef.current.height,
                    mode: { kind: "tail" },
                  });
                  flushSync(() => {
                    windowRangeRef.current = tailRange;
                    setWindowRange(tailRange);
                  });
                }
                const maxScroll = Math.max(0, log.scrollHeight - log.clientHeight);
                log.scrollTop = maxScroll;
                programmaticTop.current = log.scrollTop;
                saveScrollSnapshot(activeServerRef.current, scrollKeyRef.current, log, true);
                return;
              }
            }
          }
          if (SCROLL_KEYS.has(event.key)) markUserScroll();
        }}
        onScroll={(event) => {
          const log = event.currentTarget;
          if (log.closest("[inert]") || log.clientHeight === 0) return;
          if (sendingToTail.current) return;
          if (autoScrolling.current) {
            lastAnchorRef.current = readCurrentVisualAnchor(log);
            syncWindowForScroll(log, false);
            return;
          }
          const now = performance.now();
          // 우리가 바닥으로 옮긴 scroll 사건은 읽기 의도가 아니다. 포인터 해제가 누락돼도 이 기존 방어는 유지하되
          // 한 번 소비하고 비추종 상태라면 현재 scrollTop 에 맞춰 가상 창을 동기화한다.
          if (log.scrollTop === programmaticTop.current) {
            programmaticTop.current = null;
            if (!nearBottomRef.current) syncWindowForScroll(log, false);
            return;
          }
          // End 키 직후 브라우저의 구 추정 높이 스무스 스크롤이나 꼬리 실측 성장이 바닥 고정을 풀지 못하게 한다.
          if (nearBottomRef.current && now < endPinUntilRef.current) {
            const maxScroll = Math.max(0, log.scrollHeight - log.clientHeight);
            if (maxScroll - log.scrollTop > 1) {
              log.scrollTop = maxScroll;
              programmaticTop.current = log.scrollTop;
            }
            return;
          }
          const gesture = scrollPointers.current.size > 0 || now - userScrollAt.current < USER_SCROLL_MS;
          // 손을 놓은 뒤의 관성 scroll 은 창을 연장하되, 우리가 쓴 좌표의 사건으로는 사슬을 잇지 않는다.
          if (gesture) {
            userScrollAt.current = now;
            pendingScrollRestoreRef.current = null;
          }
          programmaticTop.current = null;
          const height = log.scrollHeight;
          if (nearBottomRef.current && !gesture) {
            // 입력 없는 clamp 는 따라가기 의도를 바꾸지 않는다. 줄었다 같은 크기로 돌아오면 RO 가 침묵할 수 있으므로
            // 다음 RO 를 기다리지 않고 여기서 바닥을 복구한다. 복귀·폭 전이의 축소와 원장 재생 성장도 같은 길이다.
            log.scrollTop = height;
            programmaticTop.current = log.scrollTop;
            return;
          }
          // 목표·브라우저 패널 폭 전환 중 사람 입력 없이 발생한 scroll(높이 축소 클램프 등)은
          // 읽기 앵커와 비추종 상태를 덮어쓰지 않고 앵커 보정만 다시 맞춘다.
          if (!gesture && log.closest('[data-objective-panel-motion="true"], [data-browser-panel-motion="true"]') !== null) {
            compensateAnchorScroll(log, lastAnchorRef, rowElementsRef.current, programmaticTop, true);
            return;
          }
          // 위로 읽는 중이거나 사람 입력 뒤에는 지금 높이로만 잰다 — 위쪽 성장에 anchoring 된 좌표를 cached 높이와
          // 견줘 바닥으로 오인하지 않는다. 찾기 전체 DOM 확장 중에는 사람 입력 없는 클램프 scroll 로 따라가기를 다시 켜지 않는다.
          const nextFollowing = (!findExpandedRef.current || gesture) && (height - log.scrollTop - log.clientHeight < 60);
          lastAnchorRef.current = nextFollowing || findExpandedRef.current ? null : readCurrentVisualAnchor(log);
          setFollowing(log, nextFollowing);
          if (nextFollowing && gesture) {
            exitFindExpanded(log);
          }
          saveScrollSnapshot(activeServer, scrollKey, log, nextFollowing);
          syncWindowForScroll(log, nextFollowing);
        }}
      >
        <div className="group-chat-column">
          {older ? (
            <button type="button" className="group-chat-link group-chat-older" disabled={older.loading} onClick={older.load}>{older.label}</button>
          ) : null}
          {snapshot.truncated ? <p className="group-chat-notice">{t("group.truncated")}</p> : null}
          {snapshot.unavailableObjectiveIds.length > 0 ? (
            <p className="group-chat-notice">
              {unavailableNames.length > 0 ? t("group.unavailable", { names: unavailableNames.join(", ") }) : t("group.unavailableOne")}
            </p>
          ) : null}
          {entries.length === 0 ? (
            <p className="group-chat-empty">{snapshot.loading ? t("group.loading") : empty ?? t("group.empty")}</p>
          ) : segments.map((segment, segIdx) => {
            if (segment.kind !== "spacer") return renderItemAt(segment.index);
            const isLeading = segIdx === 0;
            const isTrailing = segIdx === segments.length - 1;
            const a11yRole = isLeading ? "earlier" : isTrailing ? "later" : null;
            return (
              <React.Fragment key={segment.key}>
                {a11yRole ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    className="agent-chat-sr-only"
                    data-virtual-a11y-expand={a11yRole}
                    onClick={() => expandForA11yReading(segment.start)}
                  >
                    {t(a11yRole === "earlier" ? "group.virtual.showEarlier" : "group.virtual.showLater", { count: segment.hiddenCount })}
                  </button>
                ) : null}
                <div
                  className="group-chat-virtual-spacer"
                  data-virtual-spacer=""
                  aria-hidden="true"
                  role="presentation"
                  style={{ height: `${segment.height}px` }}
                />
              </React.Fragment>
            );
          })}
          {cards}
        </div>
      </div>
      <div
        ref={dockRef}
        className="group-chat-dock"
        onFocusCapture={() => {
          exitFindExpanded(logRef.current);
        }}
      >
        {decision && !decisionInTop && !decisionInShell ? decision.card : null}
        {decision && !decisionInTop && !decisionInShell ? decision.line : null}
        {renderComposerWithWorking ? <SentBubbleContext.Provider value={beginSend}>{renderComposerWithWorking(workingLine)}</SentBubbleContext.Provider> : <>
          {keepWorkingChip ? <div className="group-chat-working-track">{workingLine}</div> : null}
          {keepWorkingChip || decisionInShell
            ? null
            : decision && !decisionInTop
              ? <ComposerTopEntries start={composerLead} omitEntries={!(inlineWorking && topEntriesHere)} />
              : inlineWorking
                ? (decision || topRowHere ? <ComposerTopEntries leading={decision ? <div className="group-chat-decision">{decision.card}{decision.line}</div> : workingLine} start={composerLead} omitEntries={!topEntriesHere} decision={decision !== null} /> : null)
                : workingLine}
          {/* 플러그인이 준 입력 자리(입력창 또는 단추 하나)는 상자 없는 슬롯에 담는다 — 독 빈 자리의 포인터 통과 규칙이 그 루트를 가리지 않게(group-chat.css). */}
          {renderedComposer ? (
            <div className="group-chat-dock-composer" {...(accessibleNames?.composer ? { role: "group", "aria-label": accessibleNames.composer } : {})}>
              <SentBubbleContext.Provider value={beginSend}>{renderedComposer}</SentBubbleContext.Provider>
            </div>
          ) : null}
        </>}
      </div>
      <RelayConversation {...relay.layer} entries={entries} participants={snapshot.participants} language={language} onOpenLedger={onOpenLedger} timeLabel={(at) => breakLabel(at, Date.now(), language)} />
      {overlay}
    </div>
  );
}

/**
 * 한 참여자의 원장을 그룹 대화 자리에 세우는 틀 — 위에 「읽기 전용」 머리, 가운데 그 Objective 의 기존 본문(셸이 주는
 * 기본 본문: 채팅이면 도구 스텝까지 담은 구성원 원장, 터미널이면 터미널). 대화로 돌아가는 길은 머리 끝의 「대화로 돌아가기」다 —
 * 원장은 말풍선 머리에서도 열리고 오른쪽 「구성원」 탭은 닫혀 있거나 다른 탭일 수 있으므로, 돌아갈 단서를 틀 안에 둔다.
 * 「구성원」 탭에서 보고 있는 줄을 다시 누르는 길도 그대로 남는다. 콜백이 없으면 그 링크는 서지 않는다.
 * 본문은 셸의 기존 구성원 본문 경로가 그리므로 이 틀은 연결을 만들지 않는다. 사람 입력창은 서지 않는다 — 구성원 본문에는
 * 처음부터 입력 틀이 없다.
 */
export function GroupLedgerFrame({ speaker, language, onBack, notice, children }: {
  readonly speaker: ConversationSpeaker;
  readonly language: ConsoleLocale | undefined;
  /** 원장을 닫고 그룹 대화로 돌아간다. */
  readonly onBack?: () => void;
  /** 원장 머리 아래의 조작 상태와 중지 동작. */
  readonly notice?: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  const t = getGroupT(language);
  // 폰 배치에서 머리 카드는 상단 막대 아래에 떠 있다 — 본문이 막대와 이 카드 뒤로 흐르고, 카드 높이(`--group-ledger-head`)만큼 위를 비운다.
  const ledgerRef = React.useRef<HTMLDivElement | null>(null);
  const headRef = React.useRef<HTMLDivElement | null>(null);
  const backRef = React.useRef<HTMLButtonElement | null>(null);
  useChromeHeightProperty(headRef, ledgerRef, "--group-ledger-head");
  React.useLayoutEffect(() => {
    // 전언 화면과 머리 pill 이 모두 걷힌 다음 받는다 — 어느 입구로 열어도 같은 원장 틀이 포커스를 맡는다.
    const frame = requestAnimationFrame(() => (backRef.current ?? ledgerRef.current)?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [speaker.objectiveId]);
  return (
    <div ref={ledgerRef} className="group-ledger" tabIndex={-1}>
      <div ref={headRef} className="group-ledger-head">
        <SpeakerMark speaker={speaker} size="sm" />
        <span className="group-ledger-banner" role="status">{t("group.ledger.banner", { name: speaker.name })}</span>
        {onBack ? <button ref={backRef} type="button" className="group-ledger-back" onClick={onBack}>{t("group.ledger.back")}</button> : null}
      </div>
      {notice}
      <div className="group-ledger-body">{children}</div>
    </div>
  );
}

function findSpeaker(snapshot: ConversationLogSnapshot, objectiveId: string): ConversationSpeaker | null {
  return snapshot.participants.find((participant) => participant.speaker.objectiveId === objectiveId)?.speaker ?? null;
}

/**
 * 앞 말과 한 묶음인가 — 같은 발화자가 같은 보드 행위(`via`)로 같은 받는 이에게 한 말일 때만 잇는다. 행위나 받는 이가 다른 말
 * (스티어링 뒤의 자문 답, 다른 목표 지휘관에게 연달아 간 자문 답)은 머리의 「→ 받는 이 · 행위」 줄이 그 말이 누구에게 무엇인지
 * 말하므로 새 묶음을 연다.
 */
function sameSpeaker(entry: AgentConversationEntry | undefined, next: Pick<Extract<AgentConversationEntry, { kind: "message" }>, "speaker" | "via" | "recipient">): boolean {
  if (entry?.kind !== "message" || speakerKey(entry.speaker) !== speakerKey(next.speaker) || entry.via !== next.via) return false;
  return (entry.recipient ? speakerKey(entry.recipient) : null) === (next.recipient ? speakerKey(next.recipient) : null);
}

/**
 * 사람이 아닌 발화자마다 가장 최근 말풍선 묶음의 꼬리 말 id. 묶음은 같은 발화자의 이어진 말이고 꼬리는 그 마지막으로 서는 말(표식이
 * 서는 자리)이다. 흐르는 중인 응답이 있으면 그 말이 꼬리다. 서는 말이 하나도 없는 묶음은 최신으로 치지 않는다.
 */
function latestBubbleTails(entries: readonly (AgentConversationEntry | null)[]): ReadonlySet<string> {
  const latest = new Map<string, string>();
  for (const entry of entries) {
    if (entry?.kind === "message" && entry.speaker.kind !== "human" && bubbleShown(entry)) latest.set(speakerKey(entry.speaker), entry.id);
  }
  return new Set(latest.values());
}

/**
 * 묶음마다 마지막으로 서는 말의 id — 표식이 그 말풍선 옆(묶음 왼쪽 아래)에 선다. 이름은 여전히 묶음 첫 말 위에 선다.
 * 시각 줄이 선 말은 같은 발화자여도 새 묶음을 연다. 문면 없는 말은 말풍선이 서지 않으므로 꼬리로 치지 않는다. 턴 접기의 칩(null)은
 * 묶음을 끊는다 — 칩은 자기 표식을 단다.
 */
function bubbleRunTails(entries: readonly (AgentConversationEntry | null)[], breaks: ReadonlySet<string>): ReadonlySet<string> {
  const tails = new Set<string>();
  let tail: string | null = null;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry?.kind !== "message" || entry.speaker.kind === "human") { if (tail) tails.add(tail); tail = null; continue; }
    const previous = entries[index - 1] ?? undefined;
    if (!sameSpeaker(previous, entry) || breaks.has(entry.id)) { if (tail) tails.add(tail); tail = null; }
    if (bubbleShown(entry)) tail = entry.id;
  }
  if (tail) tails.add(tail);
  return tails;
}

/** 이 길이보다 짧은 진행 말은 턴 접기에서 칩으로 접힌다(시안 B 기준). 턴의 마지막 말은 길이와 무관하게 말풍선으로 선다. */
const NOTE_MAX_CHARS = 200;

/**
 * 턴 접기 — 1:1 채팅·모바일 원장의 「최종 답 하나 + 작업 접힘」 문법을 구성원 턴에 옮긴다. 구성원이 아닌 말(지휘관·보드 없는 루트·사령관)은 대상이 아니다.
 *
 * - 구성원 한 명의 한 턴(`turn`)에서 뒤에 말이 더 이어지는 200자 미만의 말은 칩 하나로 모인다. 칩은 그 턴의 가장 최근 접힌 말(흐르는
 *   말이 있으면 그 말) 자리에 서서 진행을 따라 내려온다 — 오래 도는 턴에서도 지금 진행이 대화 바닥 근처에 보인다. 그 사이에 완성된
 *   200자 이상의 말풍선은 제자리에 남아 칩 위로 쌓인다. 턴이 끝나면 칩은 마지막 접힌 말 자리, 곧 그 턴의 답 바로 위에 남는다
 *   (「접힌 진행 → 최종 답」). 턴이 아직 열려 있으면(원장이 연 턴이 이 턴이고 그 참여자가 살아 있다) 마지막 말도
 *   아직 진행 말이다 — 턴이 끝나야 마지막 말이 그 턴의 답으로 말풍선이 된다. 열린 턴은 원장의 좌표로 판정하므로, 같은 발화자가
 *   새 턴을 열고 아직 말이 없는 동안에도 지난 턴의 답은 말풍선으로 남는다.
 * - 접을지는 말이 완성될 때 한 번 정한다. 흐르는 중인 구성원 말은 길이와 무관하게 칩의 최신 한 줄로만 보인다 —
 *   완성되어 200자 이상이면 그때 그 자리에 말풍선으로 선다. 흐르는 동안 칩과 말풍선을 오가지 않는다.
 *   흐르는 중인 구성원이 아닌 말은 칩이 아니라 말풍선으로 선다.
 * - 구성원이 지휘관에게 보낸 보고 줄은 같은 턴에 말풍선이 있으면 빠지고, 그 턴의 마지막 말풍선 머리에 꼬리표로 붙는다(누르면
 *   보고 전문). 그 턴이 아직 열려 있거나 흐르는 말이 있으면 말풍선이 정해지지 않았으므로 줄을 세우지 않는다 — 턴이 끝나도 말풍선이
 *   없으면 그때 줄로 선다. 받는 이가 아직 풀리지 않은 구성원의 전언(도구 결과 전)도 열린 턴 동안은 같은 이유로 기다린다.
 *   전달에 실패한 줄은 늘 남는다.
 * 구성원이 아닌 말(사람·지휘관·보드 없는 루트·사령관·플러그인 대화)과 그 밖의 줄은 그대로다. 그 말은 턴이 있어도 칩으로 접지 않는다.
 */
function foldTimeline(entries: readonly AgentConversationEntry[], participants: readonly ConversationParticipant[], rootObjectiveId: string | null): readonly TimelineItem[] {
  const turns = new Map<string, MessageEntry[]>();
  for (const entry of entries) {
    // 구성원 말만 접는다. 지휘관·보드 없는 루트(objectiveRecord)·사령관·사람은 턴이 있어도, 흐르는 중에도 말풍선으로 남긴다.
    if (entry.kind !== "message" || entry.speaker.kind !== "member" || !entry.turn || !bubbleShown(entry)) continue;
    const list = turns.get(entry.turn);
    if (list) list.push(entry); else turns.set(entry.turn, [entry]);
  }
  // 지금 열린 턴 — 원장이 연 턴이고 그 참여자가 살아 있다(휴면 기록이 턴 중간에서 끝났어도 닫힌 것으로 읽는다).
  const openTurns = new Set(participants.flatMap(({ turn, activity }) => turn && activity !== "ended" && activity !== "unknown" ? [turn] : []));
  const folded = new Set<string>();
  const writing = new Map<string, MessageEntry>();
  const answers = new Map<string, string>();
  for (const [turn, list] of turns) {
    const settled = list.filter((entry) => !entry.streaming);
    const last = settled[settled.length - 1];
    const open = openTurns.has(turn) || settled.length < list.length;
    for (const entry of list) {
      if (entry.streaming) writing.set(turn, entry);
      else if (entry.text.length < NOTE_MAX_CHARS && (open || entry !== last)) folded.add(entry.id);
    }
    const bubbles = settled.filter((entry) => !folded.has(entry.id));
    if (bubbles.length > 0) answers.set(turn, bubbles[bubbles.length - 1]!.id);
  }
  // 말풍선으로 옮길 보고 줄 — 받는 이가 모두 지휘관(목표가 아닌 묶음이면 루트)인 구성원의 전언이다.
  const toLead = (recipient: ConversationSpeaker) => recipient.kind === "commander" || (rootObjectiveId !== null && recipient.objectiveId === rootObjectiveId);
  const reports = new Map<string, DelegationEntry>();
  const moved = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "delegation" || entry.sender.kind !== "member" || !entry.turn || deliveryFailure(entry) !== null) continue;
    const pending = openTurns.has(entry.turn) || writing.has(entry.turn);
    // 도구 결과가 오기 전 받는 이는 이름 힌트뿐이다(Objective 미확정). 지휘관 보고인지 모르는 동안은 열린 턴이면 기다린다 —
    // 풀린 뒤 지휘관이 아니면 줄로 서고, 턴이 끝나도 풀리지 않으면 정보가 사라지지 않게 줄로 선다.
    if (entry.recipients.length === 0 || entry.recipients.some((recipient) => !recipient.objectiveId && recipient.kind !== "commander")) {
      if (pending) moved.add(entry.id);
      continue;
    }
    if (!entry.recipients.every(toLead)) continue;
    const answer = answers.get(entry.turn);
    if (answer && !reports.has(answer)) { reports.set(answer, entry); moved.add(entry.id); continue; }
    // 그 턴의 말풍선이 아직 정해지지 않았다 — 섰다가 꼬리표로 옮겨 가지 않도록 기다린다.
    if (!answer && pending) moved.add(entry.id);
  }
  // 칩이 설 자리 — 턴마다 칩에 드는 말(접힌 말·흐르는 말) 가운데 원장에서 가장 뒤의 말이다.
  const inChip = (entry: AgentConversationEntry): entry is MessageEntry =>
    entry.kind === "message" && !!entry.turn && (folded.has(entry.id) || writing.get(entry.turn) === entry);
  const chipAt = new Map<string, string>();
  for (const entry of entries) if (inChip(entry)) chipAt.set(entry.turn!, entry.id);
  const items: TimelineItem[] = [];
  for (const entry of entries) {
    if (moved.has(entry.id)) continue;
    if (inChip(entry) && entry.turn) {
      if (chipAt.get(entry.turn) !== entry.id) continue;
      items.push({ kind: "notes", id: `notes:${entry.turn}`, speaker: entry.speaker, notes: turns.get(entry.turn)!.filter((note) => folded.has(note.id)), writing: writing.get(entry.turn) ?? null, anchor: entry });
      continue;
    }
    const report = reports.get(entry.id);
    items.push(report ? { kind: "entry", entry, report } : { kind: "entry", entry });
  }
  return items;
}

/**
 * 진행 칩 — 발화자 이름과 최신 말의 마지막 줄. 누르면 그 자리에서 전부 펼친다. 흐르는 중이면 그 말이 최신이고 그동안 점이 숨
 * 쉰다(접힌 말이 아직 없으면 이름 뒤에 「쓰는 중」). 개수는 화면 글자에 두지 않는다 — 접근성 이름과 툴팁만 진행 말 개수를 말한다.
 * 칩이 그 턴의 유일한 자취일 수 있으므로(아직 도는 턴) 펼친 칸에 그 발화자의 원장 링크를 둔다 — 머리의 원장 열기와 같은 길이다.
 */
function TurnNotes({ item, participants, language, onOpenLedger, rowKey, onStickyStateChange }: {
  readonly item: Extract<TimelineItem, { kind: "notes" }>;
  readonly participants: GroupTimelineSnapshot["participants"];
  readonly language: ConsoleLocale | undefined;
  readonly onOpenLedger: GroupConversationProps["onOpenLedger"];
  readonly rowKey?: string | undefined;
  readonly onStickyStateChange?: ((rowKey: string, sticky: boolean) => void) | undefined;
}) {
  const t = getGroupT(language);
  const ledgerOf = React.useContext(LedgerTargetContext);
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    if (!rowKey || !onStickyStateChange) return;
    onStickyStateChange(rowKey, open);
  }, [onStickyStateChange, open, rowKey]);
  const detailId = React.useId();
  const latest = item.writing ?? item.notes[item.notes.length - 1];
  const live = item.writing !== null;
  const speaker = item.speaker.kind === "commodore" ? { ...item.speaker, name: commodoreDisplayName(item.speaker.name, t("group.commodore")) } : item.speaker;
  const ledger = onOpenLedger ? ledgerOf(speaker, participants) : null;
  const preview = latest ? tailExcerpt(latest.text, 80) : "";
  const shown = item.writing ? [...item.notes, item.writing] : item.notes;
  const count = shown.length;
  return (
    <div className="group-chat-notes" data-entry-id={item.id}>
      <button
        type="button"
        className={`group-chat-notes-chip${live ? " is-live" : ""}`}
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        aria-label={t(open ? "group.notes.collapse" : "group.notes.expand", { name: speaker.name, count })}
        title={t("group.notes.count", { count })}
        onClick={() => setOpen((current) => !current)}
      >
        <SpeakerMark speaker={speaker} size="sm" />
        <span className="group-chat-notes-count"><SpeakerName speaker={speaker} />{item.notes.length > 0 ? null : <><span className="group-chat-line-sep" aria-hidden="true">·</span>{t("group.streaming")}</>}</span>
        {preview ? <TailExcerpt text={preview} /> : null}
        <ChevronGlyph direction="down" className="group-chat-line-chev" />
      </button>
      {open ? (
        <div className="group-chat-notes-list" id={detailId}>
          {shown.map((note) => (
            <div key={note.id} className="group-chat-notes-item">
              {note.text.trim().length === 0
                ? <span className="agent-chat-live-text">{t("group.streaming")}</span>
                : <StreamedMarkdown text={note.text} streaming={note.streaming} className="group-chat-md markdown-body" language={language} />}
            </div>
          ))}
          {ledger ? (
            <div className="group-chat-line-actions">
              <button type="button" className="group-chat-link" onClick={() => onOpenLedger!(ledger)}>{t("group.delegation.openLedger", { name: speaker.name })}</button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 진행 칩의 꼬리 줄 — 칩이 좁아도 줄의 끝(지금 쓰는 자리)이 보이도록 오른쪽 끝에 붙여 앞쪽을 자른다. 글자 순서와 방향은 그대로다
 * (자르기는 배치로만 한다). 잘렸을 때만 앞 가장자리를 흐려 앞이 더 있음을 보인다 — 글이 자라거나 칩 폭이 바뀌면 다시 잰다.
 */
function TailExcerpt({ text }: { readonly text: string }) {
  const boxRef = React.useRef<HTMLSpanElement | null>(null);
  const textRef = React.useRef<HTMLSpanElement | null>(null);
  const [clipped, setClipped] = React.useState(false);
  React.useLayoutEffect(() => {
    const box = boxRef.current;
    const line = textRef.current;
    if (!box || !line) return;
    // 소수 폭의 반올림 차이로 잘림을 오인하지 않게 반 픽셀 여유를 둔다.
    const measure = () => setClipped(line.getBoundingClientRect().width - box.getBoundingClientRect().width > 0.5);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(line);
    return () => observer.disconnect();
  }, []);
  return (
    <span ref={boxRef} className="group-chat-notes-excerpt" data-clipped={clipped || undefined}>
      <span ref={textRef} className="group-chat-notes-excerpt-text">{text}</span>
    </span>
  );
}

/** 대화가 이만큼 쉬었다 이어지면 가운데 시각 줄이 선다. */
const TIME_BREAK_GAP_MS = 5 * 60_000;
const dayOf = (at: number): string => new Date(at).toDateString();

/**
 * 가운데 시각 줄이 설 말의 id — 서는 첫 말, 앞의 기록과 5분 넘게 떨어진 말, 날이 바뀐 말. 시각을 스스로 다는 줄(위임·참여 등)과
 * 화면에 서지 않는 기록(개시 알림 등)은 줄 대신 간격의 기준으로만 센다. 서지 않는 말에는 세우지 않는다.
 */
function timeBreaks(entries: readonly AgentConversationEntry[]): ReadonlySet<string> {
  const breaks = new Set<string>();
  let last: number | null = null;
  let firstShown = true;
  for (const entry of entries) {
    if (entry.at === null) continue;
    const shown = entry.kind === "message" && bubbleShown(entry);
    if (shown && (firstShown || last === null || entry.at - last > TIME_BREAK_GAP_MS || dayOf(entry.at) !== dayOf(last))) breaks.add(entry.id);
    if (shown) firstShown = false;
    last = entry.at;
  }
  return breaks;
}

const TIME_FORMATS = {
  en: new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "2-digit", minute: "2-digit" }),
};
const DATE_FORMATS = {
  en: new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }),
  ko: new Intl.DateTimeFormat("ko", { month: "long", day: "numeric" }),
};
const timeOf = (at: number | null, language: ConsoleLocale | undefined): string | undefined =>
  at === null ? undefined : TIME_FORMATS[language ?? "en"].format(new Date(at));

/** 시각 줄의 문구 — 오늘은 시각만, 어제는 「어제」를 앞에, 그 전은 날짜를 앞에 둔다. */
function breakLabel(at: number, now: number, language: ConsoleLocale | undefined): string {
  const time = timeOf(at, language)!;
  if (dayOf(at) === dayOf(now)) return time;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const t = getGroupT(language);
  if (dayOf(at) === yesterday.toDateString()) return t("group.time.yesterday", { time });
  return t("group.time.dated", { date: DATE_FORMATS[language ?? "en"].format(new Date(at)), time });
}

/** 줄마다 마크다운 표식을 걷은 글자 줄 — 빈 줄은 뺀다. */
const plainLines = (text: string): string[] =>
  text.split(/\r?\n/).map((line) => line.replace(/^\s*(?:>\s?|#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, "").replace(/\*\*|[*`]/g, "").trim()).filter((line) => line.length > 0);

/** 본문 마지막 줄의 끝 조각 — 진행 칩에 선다. 흐르는 말이면 지금 쓰는 줄이고, 길면 앞을 줄여 끝을 보인다. */
function tailExcerpt(text: string, max: number): string {
  const lines = plainLines(text);
  const last = lines[lines.length - 1] ?? "";
  return last.length > max ? `…${last.slice(-max)}` : last;
}

/** 사령관 1:1 턴 통합 머리줄 — 디스패치 플로우와 이어지는 말풍선이 하나의 발화자 이름 아래로 묶이게 한다. */
function DispatchTurnHead({
  speaker: rawSpeaker,
  participants,
  language,
  onOpenLedger,
}: {
  readonly speaker: ConversationSpeaker;
  readonly participants: GroupTimelineSnapshot["participants"];
  readonly language: ConsoleLocale | undefined;
  readonly onOpenLedger: GroupConversationProps["onOpenLedger"];
}) {
  const t = getGroupT(language);
  const sectionOf = React.useContext(ConversationSpeakerSection);
  const ledgerOf = React.useContext(LedgerTargetContext);
  const speaker = rawSpeaker.kind === "commodore"
    ? { ...rawSpeaker, name: commodoreDisplayName(rawSpeaker.name, t("group.commodore")) }
    : rawSpeaker;
  const target = onOpenLedger ? ledgerOf(speaker, participants) : null;
  const open = target ? () => onOpenLedger!(target) : undefined;
  const label = open ? t("group.speaker.openLedger", { name: speaker.name }) : undefined;
  const section = sectionOf?.(speaker) ?? null;
  return (
    <div className="dispatch-flow-turn-head">
      {open ? (
        <button type="button" className="group-chat-speaker-hit is-name group-chat-agent-name" data-ledger-speaker={speaker.kind} aria-label={label} title={label} onClick={open}>
          <SpeakerName speaker={speaker} avatarTone section={section} />
        </button>
      ) : (
        <SpeakerName speaker={speaker} className="group-chat-agent-name" avatarTone section={section} />
      )}
    </div>
  );
}

const TimelineEntry = React.memo(function TimelineEntry({ entry, previous, breakBefore, continuedAfterDispatch = false, tail, live, participants, language, onOpenLedger, onOpenReportObjective, onOpenCommodoreRecord, boardActionLabel, capped = false, deferLayout, report, showMark = true, showName = true, onOpenRelay, onOpenUISend, onOpenUIDraft, rowKey, onStickyStateChange }: {
  readonly entry: AgentConversationEntry;
  readonly previous: AgentConversationEntry | undefined;
  /** 이 말 앞에 가운데 시각 줄이 선다 — 같은 발화자의 이어진 말이어도 새 묶음의 머리다. */
  readonly breakBefore: boolean;
  /** 바로 앞의 디스패치 플로우가 이미 같은 발화자의 턴 머리줄을 세웠다. */
  readonly continuedAfterDispatch?: boolean;
  readonly tail: boolean;
  readonly live: boolean;
  readonly participants: GroupTimelineSnapshot["participants"];
  readonly language: ConsoleLocale | undefined;
  readonly onOpenLedger: GroupConversationProps["onOpenLedger"];
  readonly onOpenReportObjective: AgentConversationProps["onOpenReportObjective"];
  readonly onOpenCommodoreRecord: GroupConversationProps["onOpenCommodoreRecord"];
  readonly boardActionLabel: string | undefined;
  readonly capped?: boolean;
  readonly deferLayout: boolean;
  readonly report?: DelegationEntry | undefined;
  /** 말풍선 옆 아바타. 상대가 하나뿐인 대화에서는 끄고, 그 칸은 말풍선이 쓴다. */
  readonly showMark?: boolean;
  /** 말풍선 위 발화자 이름표. 1:1 사령관 대화처럼 상단 아바타 헤더가 화자를 밝히는 대화에서는 끈다. */
  readonly showName?: boolean;
  /** 전언 줄(위임·플러그인 지시)을 눌러 대화 화면을 연다. */
  readonly onOpenRelay?: RelayOpener;
  readonly onOpenUISend?: GroupConversationProps["onOpenUISend"];
  readonly onOpenUIDraft?: GroupConversationProps["onOpenUIDraft"];
  readonly rowKey?: string | undefined;
  readonly onStickyStateChange?: ((rowKey: string, sticky: boolean) => void) | undefined;
}) {
  switch (entry.kind) {
    case "message": return <MessageBubble entry={entry} continued={(continuedAfterDispatch || sameSpeaker(previous, entry)) && !breakBefore} tail={tail} live={live} participants={participants} language={language} onOpenLedger={onOpenLedger} onOpenReportObjective={onOpenReportObjective} capped={capped} deferLayout={deferLayout} report={report} showMark={showMark} showName={showName} onOpenUISend={onOpenUISend} onOpenUIDraft={onOpenUIDraft} rowKey={rowKey} onStickyStateChange={onStickyStateChange} />;
    case "delegation": return <RelayLine entry={entry} language={language} onOpen={onOpenRelay} />;
    case "member-joined":
    case "member-left": return <MembershipLine entry={entry} language={language} />;
    case "board-action": return <BoardActionLine entry={entry} language={language} onOpenRecord={onOpenCommodoreRecord} label={boardActionLabel} />;
    case "decision-answer": return <DecisionAnswerLine entry={entry} asker={participants.find((participant) => participant.speaker.kind === "commander")?.speaker ?? null} language={language} />;
    case "plugin-notice": return <RelayLine entry={entry} language={language} onOpen={onOpenRelay} />;
    case "session-error": return <NoteLine entry={{ kind: "note", id: entry.id, at: entry.at, tone: "warn", text: `${entry.speaker.name} · ${entry.code}` }} language={language} />;
    case "note": return <NoteLine entry={entry} language={language} />;
  }
}, (before, after) => {
  if (before.entry !== after.entry || before.live !== after.live || before.language !== after.language || before.onOpenLedger !== after.onOpenLedger || before.onOpenReportObjective !== after.onOpenReportObjective || before.onOpenCommodoreRecord !== after.onOpenCommodoreRecord || before.boardActionLabel !== after.boardActionLabel || before.onOpenRelay !== after.onOpenRelay || before.onOpenUISend !== after.onOpenUISend || before.onOpenUIDraft !== after.onOpenUIDraft || before.rowKey !== after.rowKey || before.onStickyStateChange !== after.onStickyStateChange) return false;
  if (before.breakBefore !== after.breakBefore || before.continuedAfterDispatch !== after.continuedAfterDispatch || before.tail !== after.tail || before.capped !== after.capped || before.deferLayout !== after.deferLayout || before.report !== after.report || before.showMark !== after.showMark || before.showName !== after.showName) return false;
  // 결정 답 줄은 받는 이(지휘관)를 참여자에서 읽는다 — 명부가 늦게 와도 그 표식이 선다.
  if (after.entry.kind === "decision-answer") {
    const commander = (participants: readonly ConversationParticipant[]) => participants.find((participant) => participant.speaker.kind === "commander")?.speaker;
    return commander(before.participants) === commander(after.participants);
  }
  if (after.entry.kind !== "message") return true;
  const speaker = after.entry.speaker;
  if (before.entry.kind === "message" && (before.entry.via !== after.entry.via || before.entry.recipient !== after.entry.recipient)) return false;
  if (sameSpeaker(before.previous, after.entry) !== sameSpeaker(after.previous, after.entry)) return false;
  // 최신 표식만 참여자 활동을 읽는다. 다른 참여자의 델타 때문에 지난 말까지 다시 그리지 않는다.
  const activity = (participants: readonly ConversationParticipant[]) => participants.find((participant) => speakerKey(participant.speaker) === speakerKey(speaker))?.activity;
  return !after.live || activity(before.participants) === activity(after.participants);
});

/** 누구의 말도 아닌 가운데 줄 — 세션 교대·실패 알림(플러그인 대화만 쓴다). 실패는 신호 잉크다. */
function NoteLine({ entry, language }: {
  readonly entry: Extract<AgentConversationEntry, { kind: "note" }>;
  readonly language: ConsoleLocale | undefined;
}) {
  const time = timeOf(entry.at, language);
  return (
    <div className={`group-chat-line group-chat-note${entry.tone === "warn" ? " is-warn" : ""}`} data-entry-id={entry.id}>
      <span className="group-chat-note-text">{entry.text}</span>
      {time ? <span className="group-chat-line-time">{time}</span> : null}
    </div>
  );
}

/**
 * 말풍선 옆 아바타를 둘 대화인가. 스냅숏 참여자는 지금 명부다 — 루트(지휘관)·구성원·아직 기동하지 않은 명부.
 * 떠난 구성원은 여기에 없다. 사람 말고 상대가 둘 이상이면 아바타가 선다. 하나뿐이면(사령관 채팅, 구성원 없는 지휘관) 끈다.
 */
function showsSpeakerMarks(participants: readonly ConversationParticipant[]): boolean {
  let agents = 0;
  for (const participant of participants) {
    if (participant.speaker.kind === "human") continue;
    agents += 1;
    if (agents > 1) return true;
  }
  return false;
}

function MessageBubble({ entry, continued, tail, live, participants, language, onOpenLedger, onOpenReportObjective, capped = false, deferLayout, report, showMark = true, showName = true, onOpenUISend, onOpenUIDraft, rowKey, onStickyStateChange }: {
  readonly entry: Extract<GroupTimelineEntry, { kind: "message" }>;
  readonly continued: boolean;
  readonly tail: boolean;
  readonly live: boolean;
  readonly participants: GroupTimelineSnapshot["participants"];
  readonly language: ConsoleLocale | undefined;
  readonly onOpenLedger: GroupConversationProps["onOpenLedger"];
  readonly onOpenReportObjective: AgentConversationProps["onOpenReportObjective"];
  /** 턴 접기 — 구성원 말풍선에 높이 상한을 두고 넘치면 「전체 보기」로 펼친다. 구성원이 아닌 말에는 걸지 않는다. */
  readonly capped?: boolean;
  readonly deferLayout: boolean;
  /** 턴 접기 — 이 말풍선으로 옮긴 보고 줄. 머리의 꼬리표가 되고 누르면 보고 전문이 펼쳐진다. */
  readonly report?: DelegationEntry | undefined;
  /** 말풍선 옆 아바타. 상대가 하나뿐이면 끄고 이름만 남긴다. 원장을 여는 이름 단추는 그대로다. */
  readonly showMark?: boolean;
  /** 말풍선 위 발화자 이름표. 1:1 사령관 대화에서는 끈다. */
  readonly showName?: boolean;
  readonly onOpenUISend?: GroupConversationProps["onOpenUISend"];
  readonly onOpenUIDraft?: GroupConversationProps["onOpenUIDraft"];
  readonly rowKey?: string | undefined;
  readonly onStickyStateChange?: ((rowKey: string, sticky: boolean) => void) | undefined;
}) {
  const t = getGroupT(language);
  const content = React.useContext(ConversationMessageContent)?.(entry);
  const sectionOf = React.useContext(ConversationSpeakerSection);
  // 답 단추는 이 말의 화자에게 보낸다 — 훅은 이른 반환보다 앞에 선다.
  const replySpeaker = entry.speaker;
  const reply = React.useMemo(() => (onOpenUISend ? (text: string) => onOpenUISend(text, replySpeaker) : undefined), [onOpenUISend, replySpeaker]);
  const draft = React.useMemo(() => (onOpenUIDraft ? (text: string) => onOpenUIDraft(text, replySpeaker) : undefined), [onOpenUIDraft, replySpeaker]);
  const ledgerOf = React.useContext(LedgerTargetContext);
  // 이 대화의 주인 사령관 — 사령관 자기 대화에서는 그 사령관의 말을 왼쪽 자기 말풍선으로 세운다.
  const ownerCommodore = React.useContext(ConversationCommodoreContext);
  // 높이 상한은 구성원 말풍선만. 그 밖의 지휘관·보드 없는 루트·사령관 말은 접기를 켜도 상한 없이 선다.
  const canDeferLayout = deferLayout && !entry.streaming && !entry.pending;
  const clip = useBubbleClip(capped && entry.speaker.kind === "member", canDeferLayout);
  const [reportOpen, setReportOpen] = React.useState(false);
  const hasStickyState = reportOpen || clip.expanded;
  React.useEffect(() => {
    if (!rowKey || !onStickyStateChange) return;
    onStickyStateChange(rowKey, hasStickyState);
  }, [hasStickyState, onStickyStateChange, rowKey]);
  const reportId = React.useId();
  // 문면이 없는 말(표시 문면 없이 보낸 플러그인 지시 등)은 빈 말풍선으로 세우지 않는다. 흐르는 중이면 「쓰는 중」이 선다.
  const text = entry.text;
  if (!entry.streaming && text.trim().length === 0 && !entry.attachments?.length) return null;
  // 보드 행위에 덧붙인 말이면 받는 이 뒤에 그 행위를 단다 — 그냥 대화가 아니라 개시·구상·방향 수정과 함께 간 말이다.
  const via = entry.via ? <><span className="group-chat-line-sep" aria-hidden="true">·</span><span className="group-chat-via">{t(`group.via.${entry.via}`)}</span></> : null;
  if (entry.speaker.kind === "human") {
    // 받는 이는 말풍선 위 머리가 아니라 말풍선 안 앞머리 멘션으로 둔다 — 같은 멘션 문법(16px 아바타 + 톤 이름)이고,
    // 받는 이가 여럿이면 차례로 선다. 묶음은 받는 이를 이름으로 읽어 스크린리더에도 그 자리가 남는다.
    const recipients = entry.recipient ? [entry.recipient] : [];
    return (
      <div className="group-chat-human" data-entry-id={entry.id} data-defer-layout={canDeferLayout || undefined}>
        <div className={`group-chat-bubble is-human${entry.pending ? " is-pending" : ""}${entry.format === "markdown" ? " is-markdown" : ""}`}>
          {entry.attachments?.length ? <ChatDispatchAttachments attachments={entry.attachments} language={language ?? "en"} /> : null}
          {recipients.length > 0 ? (
            <span className="group-chat-human-mentions" role="group" aria-label={t("group.bubble.to", { names: recipients.map((recipient) => recipient.name).join(", ") })}>
              {recipients.map((recipient) => (
                <MentionChip
                  key={speakerKey(recipient)}
                  label={recipient.name}
                  mark={<SpeakerMark speaker={recipient} size="sm" />}
                  tone={speakerTone(recipient)}
                />
              ))}
              {via}
            </span>
          ) : null}
          {content?.body ?? (entry.format === "markdown"
            ? <StreamedMarkdown text={entry.text} streaming={false} className="agent-chat-dispatch-md" language={language} />
            : <ChatReferenceText text={entry.text} references={entry.references} />)}
          {content?.footer}
        </div>
        {entry.pending ? <span className="group-chat-pending">{t("group.pending")}</span> : null}
        {entry.undelivered ? <span className="agent-chat-undelivered" title={t("group.undelivered")}>{t("group.undelivered")}</span> : null}
        {entry.deliveryNote ? <span className="agent-chat-undelivered">{entry.deliveryNote}</span> : null}
      </div>
    );
  }
  // 지휘관·구성원의 응답은 채팅과 같이 마크다운이다. 흐르는 동안에는 글자 단위로 자란다.
  // 역할 이름인 사령관은 이 화면의 언어로 부른다 — 원장이 실어 오는 이름은 언어를 모른다. 별칭은 그대로 둔다.
  const speaker = entry.speaker.kind === "commodore" ? { ...entry.speaker, name: commodoreDisplayName(entry.speaker.name, t("group.commodore")) } : entry.speaker;
  // 묶음 머리의 이름과 꼬리의 표식은 그 발화자의 원장을 여는 한 대상이다 — 탭 정지는 이름 하나, 표식은 마우스·터치용 복제 히트
  // 영역이다. 원장이 없는 발화자(사람·사령관·명부에 없는 id)와 콜백이 없는 대화(플러그인 대화)에서는 눌리는 척하지 않는다.
  const target = (continued && !tail) || !onOpenLedger ? null : ledgerOf(speaker, participants);
  const open = target ? () => onOpenLedger!(target) : undefined;
  const label = open ? t("group.speaker.openLedger", { name: speaker.name }) : undefined;
  // 생성형 UI(OpenUI 펜스)는 사령관·지휘관의 말에서만 그린다 — 구성원의 말은 지금처럼 코드 블록이다.
  const openui = speaker.kind === "commodore" || speaker.kind === "commander";
  // 표식은 묶음 꼬리(마지막으로 서는 말풍선) 옆에 선다 — 묶음 왼쪽 아래.
  const mark = !tail ? null : live ? <LiveSpeakerMark speaker={speaker} participants={participants} /> : <SpeakerMark speaker={speaker} />;
  // 보드 행위 줄(via)의 발화자는 사람·사령관뿐이라 원장 대상이 아니다 — 단추는 일반 머리 이름에만 선다.
  // 소속 칩 — 사령관·TF 대화가 준 섹션만. 지휘관·구성원 대화는 주지 않아 이름만이다.
  const section = sectionOf?.(speaker) ?? null;
  const markdown = content?.body ?? (text.trim().length === 0
    ? entry.streaming ? <span className="group-chat-writing agent-chat-live-text">{t("group.streaming")}</span> : null
    : <StreamedMarkdown text={text} streaming={entry.streaming} preserveStreamingDom className="agent-chat-answer-body markdown-body group-chat-md" language={language} siteLinks openui={openui} {...(openui && reply ? { onOpenUISend: reply } : {})} {...(openui && draft ? { onOpenUIDraft: draft } : {})} />);
  const body = content?.fileTarget
    ? <CommodoreMessageLinks target={content.fileTarget} language={language}>{markdown}</CommodoreMessageLinks>
    : markdown;
  const name = open
    ? <button type="button" className="group-chat-speaker-hit is-name group-chat-agent-name" data-ledger-speaker={speaker.kind} aria-label={label} title={label} onClick={open}><SpeakerName speaker={speaker} avatarTone section={section} /></button>
    : <SpeakerName speaker={speaker} className="group-chat-agent-name" avatarTone section={section} />;
  // 보고 꼬리표 — 은은한 보조 낱말. 말풍선과 문면이 다를 수 있으므로 누르면 보낸 보고 전문이 그 아래에 펼쳐진다.
  const reportTag = report ? (
    <button type="button" className="group-chat-report-tag" aria-expanded={reportOpen} aria-controls={reportOpen ? reportId : undefined} onClick={() => setReportOpen((current) => !current)}>
      {t("group.report.tag", { name: report.recipients[0]?.name ?? t("group.commander") })}
    </button>
  ) : null;
  // 사령관이 보드로 보낸 말(via — 보드 행위에 덧붙인 말)에만 오른쪽 윤곽 말풍선을 쓴다.
  // 1:1 사령관 대화의 답이나 태스크포스 말(via 없음)은 왼쪽 경로를 그대로 지난다(원장 이름 단추·표식 포함).
  // via 머리줄의 이름은 왼쪽과 같이 단추가 아닌 글자로 선다.
  if (speaker.kind === "commodore" && entry.via && entry.recipient && !(ownerCommodore && speaker.commodoreId === ownerCommodore)) {
    return (
      <div className="group-chat-commodore" data-entry-id={entry.id}>
        {continued ? null : (
          <span className="group-chat-commodore-head">
            <SpeakerMark speaker={speaker} size="sm" />
            <SpeakerName speaker={speaker} />
            <span className="group-chat-line-arrow" aria-hidden="true">→</span>
            <SpeakerName speaker={entry.recipient} />
            {via}
          </span>
        )}
        <div className={`group-chat-bubble is-commodore is-markdown${clip.className}`}>
          {/* 본문 칸 — 사람·지휘관 말풍선과 같은 자리(첨부 앞·마크다운 본문·바깥 OpenUI 답)다. 상한이 없으면 꾸밈 없는 블록이다. */}
          <div ref={clip.ref} className="group-chat-bubble-body">
            {entry.attachments?.length ? <ChatDispatchAttachments attachments={entry.attachments} language={language ?? "en"} /> : null}
            {body}
            {content?.footer}
          </div>
        </div>
        {clip.clipped ? <button type="button" className="group-chat-link group-chat-more" onClick={clip.expand}>{t("group.bubble.more")}</button> : null}
      </div>
    );
  }
  // TF 테두리 원천 — 이름 인라인과 같은 단일 출처(`speakerNameStyle`)의 톤 vars를 행에 싣는다.
  // 이 행 attrs만으로는 보이는 것이 바뀌지 않는다(읽는 규칙은 `.taskforce-conversation` 아래에만 둔다).
  const rowTone = speakerTone(speaker);
  const commodoreReport = speaker.kind === "commodore" && !entry.via && entry.report && entry.report.objectives.length > 0 ? entry.report : null;
  return (
    <div className={`group-chat-agent${continued ? " is-continued" : ""}${showMark ? "" : " is-solo"}`} data-entry-id={entry.id} data-defer-layout={canDeferLayout || undefined} data-speaker-tone={rowTone ?? undefined} style={speakerNameStyle(rowTone)}>
      {showMark ? (
        <span className="group-chat-agent-mark">
          {open && mark ? <button type="button" className="group-chat-speaker-hit is-mark" tabIndex={-1} aria-hidden="true" title={label} onClick={open}>{mark}</button> : mark}
        </span>
      ) : null}
      <div className="group-chat-agent-box">
        {continued ? null : via && entry.recipient ? (
          <span className="group-chat-agent-name group-chat-agent-via">
            <SpeakerName speaker={speaker} />
            <span className="group-chat-line-arrow" aria-hidden="true">→</span>
            <SpeakerName speaker={entry.recipient} />
            {via}
          </span>
        ) : !showName ? (
          report ? <span className="group-chat-agent-head">{reportTag}</span> : null
        ) : report ? <span className="group-chat-agent-head">{name}{reportTag}</span> : name}
        <div className={`group-chat-bubble is-agent is-markdown${clip.className}`}>
          {/* 본문 칸 — 높이 상한에 걸리면 이 칸이 그 자리에서 스크롤되고 흐림은 말풍선(바깥 틀)에 고정된다. 상한이 없으면 꾸밈 없는 블록이다. */}
          <div ref={clip.ref} className="group-chat-bubble-body">
            {commodoreReport ? <CommodoreReportGoals report={commodoreReport} owner={speaker.commodoreId} open={onOpenReportObjective} language={language} /> : null}
            {/* 첨부는 사람 말풍선과 같은 자리(본문 앞)에 선다 — 문면 없이 첨부만 실은 말도 빈 말풍선이 아니다. */}
            {entry.attachments?.length ? <ChatDispatchAttachments attachments={entry.attachments} language={language ?? "en"} /> : null}
            {body}
            {content?.footer}
          </div>
        </div>
        {clip.clipped ? <button type="button" className="group-chat-link group-chat-more" onClick={clip.expand}>{t("group.bubble.more")}</button> : null}
        {report && continued ? <span className="group-chat-agent-head is-after">{reportTag}</span> : null}
        {report && reportOpen ? (
          <div className="group-chat-line-detail group-chat-report-detail" id={reportId}>
            <StreamedMarkdown text={report.text} streaming={false} className="group-chat-md markdown-body" language={language} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

const REPORT_GOAL_SETTLE_MS = 1120;
const REPORT_GOAL_STAGGER_STEP_MS = 60;
const REPORT_GOAL_STAGGER_MAX_MS = 120;

function ReportGoalGlyph() {
  return (
    <svg className="group-chat-goal-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12.9 6.6A5.2 5.2 0 1 1 9.4 3.1" />
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 8 13.4 2.6" />
      <path d="M10.9 2.6h2.5v2.5" />
    </svg>
  );
}

/**
 * 사령관 응답 첫 줄의 명시적 보고 목표 표시 — 마운트 시 최종 이름 자리를 먼저 확보해 펼침 중 본문이 밀리지 않게 한다.
 * 같은 보고 안에서도 뒤늦게 붙은 목표만 등장하도록 목표별로 마운트 시각을 고정한다.
 */
function CommodoreReportGoals({ report, owner, open, language }: {
  readonly report: ConversationMessageReport;
  readonly owner: string | undefined;
  readonly open: AgentConversationProps["onOpenReportObjective"];
  readonly language: ConsoleLocale | undefined;
}) {
  const toneOf = useAvatarToneOf();
  const t = getGroupT(language);
  return (
    <div className="group-chat-goal-row">
      {report.objectives.map((objective, index) => {
        const receivedAt = objective.receivedAt ?? report.receivedAt;
        const stateLabel = objective.state ? t(`group.goal.state.${objective.state}`) : undefined;
        return <ReportGoal key={`${report.blockId}:${objective.id}:${receivedAt ?? ""}`}
          title={objective.title} state={objective.state} stateLabel={stateLabel} tone={toneOf(objectiveRecordAvatarKey(objective.id))}
          index={index} receivedAt={receivedAt} onOpen={open ? () => open(objective.id, owner) : undefined} />;
      })}
    </div>
  );
}

function ReportGoal({ title, state, stateLabel, tone, index, receivedAt, onOpen }: {
  readonly title: string;
  readonly state: ConversationMessageReport["objectives"][number]["state"];
  readonly stateLabel: string | undefined;
  readonly tone: string;
  readonly index: number;
  readonly receivedAt: number | undefined;
  readonly onOpen: (() => void) | undefined;
}) {
  const [elapsedMs] = React.useState<number | null>(() => (
    typeof receivedAt === "number" && Number.isFinite(receivedAt) ? Math.max(0, Date.now() - receivedAt) : null
  ));
  const entering = elapsedMs !== null && elapsedMs < REPORT_GOAL_SETTLE_MS;
  const delayStyle = entering
    ? { animationDelay: `${Math.min(index * REPORT_GOAL_STAGGER_STEP_MS, REPORT_GOAL_STAGGER_MAX_MS) - elapsedMs}ms` }
    : undefined;
  return (
    <button type="button" disabled={!onOpen} onClick={onOpen}
      data-goal-state={state}
      className={`group-chat-goal-item is-tone-${tone}${entering ? " is-entering" : ""}`}>
      {entering ? <span className="group-chat-goal-bg" aria-hidden="true" style={delayStyle} /> : null}
      <span className="group-chat-goal-glyph-wrap" aria-hidden="true" style={delayStyle}>
        <ReportGoalGlyph />
      </span>
      <span className="group-chat-goal-label" style={delayStyle}>{title}</span>
      {state && stateLabel ? (
        <span className={`group-chat-goal-state is-state-${state}${isActiveReportObjectiveState(state) ? " is-state-active" : ""}`} style={delayStyle}>
          <span className="group-chat-goal-state-sep" aria-hidden="true">·</span>
          {" "}
          {stateLabel}
        </span>
      ) : null}
    </button>
  );
}
/**
 * 말풍선 높이 상한(시안 B, 상한 값은 CSS 의 본문 칸 max-height) — 글자 수가 아니라 그려진 높이로 넘침을 잰다(표·코드는 짧은 글로도 길다).
 * 늦게 그려지는 마크다운(표·그림)으로 자라는 높이도 따라 잰다. 넘치는 본문 칸은 그 자리에서 스크롤되고(마우스 환경), 가려진 위·아래 가장자리만 흐린다.
 * 턴 접기에서 흐르는 구성원 말은 말풍선이 아니라 「쓰는 중」 칩으로 서므로(foldTimeline) 상한이 걸린 말풍선은 이미 완성된 구성원 말이다.
 * 펼친 말풍선은 이 화면을 보는 동안 펼친 채다(같은 말은 완성 때도 같은 key 라 펼침이 이어진다).
 */
function useBubbleClip(enabled: boolean, deferLayout: boolean): { readonly ref: React.RefCallback<HTMLDivElement>; readonly className: string; readonly clipped: boolean; readonly expanded: boolean; readonly expand: () => void } {
  const [element, setElement] = React.useState<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = React.useState(false);
  const [overflowing, setOverflowing] = React.useState(false);
  // 위로 가려진 줄이 있다(맨 위가 아니다) · 끝까지 내렸다.
  const [scrolled, setScrolled] = React.useState(false);
  const [atEnd, setAtEnd] = React.useState(false);
  const active = enabled && !expanded;
  React.useLayoutEffect(() => {
    if (!active || !element) { setOverflowing(false); setScrolled(false); setAtEnd(false); return; }
    const read = () => {
      // 건너뛴 본문의 치수를 직접 읽으면 레이아웃 지연이 풀린다. 마지막으로 잰 가장자리를 그대로 둔다.
      if (deferLayout && element.checkVisibility?.({ contentVisibilityAuto: true }) === false) return;
      const { scrollHeight, clientHeight, scrollTop } = element;
      setOverflowing(scrollHeight > clientHeight + 1);
      setScrolled(scrollTop > 1);
      setAtEnd(scrollTop + clientHeight >= scrollHeight - 1);
    };
    // 본문 칸 자체는 상한에서 멈추므로 자라는 자식들(첨부·본문)을 함께 본다.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    // 지연할 수 있는 줄은 첫 레이아웃 뒤 관찰 통지에서 잰다. 커밋에서 초기 치수를 강제로 읽지 않는다.
    if (!deferLayout || !observer) read();
    element.addEventListener("scroll", read, { passive: true });
    if (observer) for (const target of [element, ...Array.from(element.children)]) observer.observe(target);
    return () => { element.removeEventListener("scroll", read); observer?.disconnect(); };
  }, [active, deferLayout, element]);
  const expand = React.useCallback(() => setExpanded(true), []);
  const edges = overflowing ? `${scrolled ? " is-scrolled" : ""}${atEnd ? " is-at-end" : ""}` : "";
  return { ref: setElement, className: active ? ` is-capped${overflowing ? " is-clipped" : ""}${edges}` : "", clipped: active && overflowing, expanded, expand };
}



function MembershipLine({ entry, language }: {
  readonly entry: Extract<GroupTimelineEntry, { kind: "member-joined" | "member-left" }>;
  readonly language: ConsoleLocale | undefined;
}) {
  const t = getGroupT(language);
  const time = timeOf(entry.at, language);
  return (
    <div className="group-chat-line group-chat-membership" data-entry-id={entry.id}>
      <SpeakerMark speaker={entry.speaker} size="sm" />
      <span>{t(entry.kind === "member-joined" ? "group.joined" : "group.left", { name: entry.speaker.name })}</span>
      {time ? <span className="group-chat-line-time">{time}</span> : null}
    </div>
  );
}

/**
 * 사람이 답한 결정 — 답한 시각의 자리에 사람이 보낸 말과 같은 오른쪽 말풍선으로 선다(같은 면·반경·여백, 머리의 「→ 받는 이 · 행위」 줄).
 * 질문마다 머리말 칩(있으면, 결정 카드와 같은 칩)·질문(작은 보조 글자)·답(본문 글자)이 쌓이고, 아무리 길어도 말풍선 폭 안에서 줄을 바꾼다.
 */
function DecisionAnswerLine({ entry, asker, language }: {
  readonly entry: Extract<GroupTimelineEntry, { kind: "decision-answer" }>;
  readonly asker: ConversationSpeaker | null;
  readonly language: ConsoleLocale | undefined;
}) {
  const t = getGroupT(language);
  return (
    <div className="group-chat-human" data-entry-id={entry.id}>
      <span className="group-chat-human-to">
        {asker ? <>
          <span aria-hidden="true">→</span>
          <SpeakerMark speaker={asker} size="sm" />
          <SpeakerName speaker={asker} />
          <span className="group-chat-line-sep" aria-hidden="true">·</span>
        </> : null}
        <span className="group-chat-via">{t("group.decision.answered")}</span>
        <span className="group-card-settled-mark" aria-hidden="true"><MenuCheckGlyph /></span>
      </span>
      <div className="group-chat-bubble is-human group-card-settled-body">
        {entry.answers.map((answer, at) => (
          <div key={at} className="group-card-settled-item">
            {answer.header ? <span className="group-card-header">{answer.header}</span> : null}
            <span className="group-card-settled-q">{answer.question}</span>
            <span>{answer.declined === true ? t("group.decision.declined") : answer.answer}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function BoardActionLine({ entry, language, onOpenRecord, label }: {
  readonly entry: Extract<GroupTimelineEntry, { kind: "board-action" }>;
  readonly language: ConsoleLocale | undefined;
  readonly onOpenRecord: GroupConversationProps["onOpenCommodoreRecord"];
  readonly label?: string | undefined;
}) {
  const t = getGroupT(language);
  const references = React.useContext(ChatReferenceContext);
  const time = timeOf(entry.at, language);
  const action = resolveLocalizedText(entry.action, language ?? "en");
  if (entry.target) return <BoardActionTargetLine entry={entry} target={entry.target} language={language} time={time} action={action} onOpenRecord={onOpenRecord} label={label} mark={entry.target.id && references?.mark ? references.mark(entry.target.id) : null} />;
  // 줄만 보고도 무엇을 했는지 알게 행위 낱말 뒤에 그 내용의 첫 줄(판정한 기준 등)을 잇는다. 전문은 펼쳐 읽는다.
  const gist = firstLine(entry.text);
  const summary = (
    <>
      <SpeakerMark speaker={entry.speaker} size="sm" />
      <span className="group-chat-line-who">{entry.speaker.name}</span>
      <span className="group-chat-line-sep" aria-hidden="true">·</span>
      <span className="group-chat-line-act">{action}</span>
      {gist ? <>
        <span className="group-chat-line-sep" aria-hidden="true">·</span>
        <span className="group-chat-line-excerpt" title={gist}>{gist}</span>
      </> : null}
      {time ? <span className="group-chat-line-time">{time}</span> : null}
    </>
  );
  const open = onOpenRecord ? () => onOpenRecord({ objectiveId: entry.objectiveId, entryId: entry.id, at: entry.at }) : null;
  // 펼칠 내용이 없으면 접지 않는다 — 링크만 든 빈 말풍선을 펼치지 않고, 열 기록이 있으면 줄 전체가 그 기록을 여는 단추다.
  if (!gist) {
    if (!open) return <div className="group-chat-line group-chat-board" data-entry-id={entry.id}>{summary}</div>;
    return (
      <button type="button" className="group-chat-line group-chat-board" data-entry-id={entry.id} onClick={open}>
        {summary}
        <span className="group-chat-line-go" aria-hidden="true">↗</span>
      </button>
    );
  }
  return (
    <details className="group-chat-line group-chat-board" data-entry-id={entry.id}>
      <summary className="group-chat-line-summary">
        {summary}
        <ChevronGlyph direction="down" className="group-chat-line-chev" />
      </summary>
      <div className="group-chat-line-detail">
        <StreamedMarkdown text={entry.text} streaming={false} className="group-chat-md markdown-body" language={language} />
        {open ? (
          <div className="group-chat-line-actions">
            <button type="button" className="group-chat-link" onClick={open}>{label ?? t("group.board.openRecord")}</button>
          </div>
        ) : null}
      </div>
    </details>
  );
}

/** 행위 내용의 첫 줄 — 목록·인용·제목 표식을 걷은 글. 내용이 없으면 빈 글이다. */
function firstLine(text: string): string {
  const line = text.split("\n").map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  return line.replace(/^(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+|>\s?)/u, "").trim();
}

/**
 * 여러 목표를 오가는 기록(사령관 대화)의 행위 줄 — 「사령관 · 행위 · (지휘관 얼굴) 목표 이름 · 결말 시각」. 얼굴은 대화의 참조 표식이
 * 그린다(보드와 같은 지휘관 얼굴). 이유가 있으면(질문·답) 펼치고 그 안에 목표를 여는 낱말을 둔다. 이유가 없으면 접지 않는다 — 열 목표가
 * 있으면 줄 전체가 그 목표를 여는 단추이고, 없으면(id 없는 추가·정리·병합, 보드에 없는 목표) 눌리는 척하지 않는 글자 줄이다.
 */
function BoardActionTargetLine({ entry, target, language, time, action, onOpenRecord, label, mark }: {
  readonly entry: Extract<GroupTimelineEntry, { kind: "board-action" }>;
  readonly target: NonNullable<Extract<GroupTimelineEntry, { kind: "board-action" }>["target"]>;
  readonly language: ConsoleLocale | undefined;
  readonly time: string | undefined;
  readonly action: string;
  readonly onOpenRecord: GroupConversationProps["onOpenCommodoreRecord"];
  readonly label: string | undefined;
  readonly mark: React.ReactNode;
}) {
  const t = getGroupT(language);
  const locale = language ?? "en";
  const name = target.label !== undefined ? resolveLocalizedText(target.label, locale) : "";
  const status = entry.status ? resolveLocalizedText(entry.status.text, locale) : "";
  const objectiveId = target.id;
  const open = objectiveId && onOpenRecord ? () => onOpenRecord({ objectiveId, entryId: entry.id, at: entry.at }) : null;
  const summary = (
    <>
      <SpeakerMark speaker={entry.speaker} size="sm" />
      <span className="group-chat-line-who">{entry.speaker.name}</span>
      <span className="group-chat-line-sep" aria-hidden="true">·</span>
      <span className="group-chat-line-act">{action}</span>
      {name ? <>
        <span className="group-chat-line-sep" aria-hidden="true">·</span>
        {mark ? <span className="group-chat-line-target-mark" aria-hidden="true">{mark}</span> : null}
        <span className="group-chat-line-target" title={name}>{name}</span>
      </> : null}
      {status ? <>
        <span className="group-chat-line-sep" aria-hidden="true">·</span>
        <span className={`group-chat-line-status${entry.status?.failed ? " is-failed" : ""}`}>{status}</span>
      </> : null}
      {time ? <span className="group-chat-line-time">{time}</span> : null}
    </>
  );
  if (entry.text.trim()) {
    return (
      <details className="group-chat-line group-chat-board has-target" data-entry-id={entry.id}>
        <summary className="group-chat-line-summary">
          {summary}
          <ChevronGlyph direction="down" className="group-chat-line-chev" />
        </summary>
        <div className="group-chat-line-detail">
          <StreamedMarkdown text={entry.text} streaming={false} className="group-chat-md markdown-body" language={language} />
          {open ? (
            <div className="group-chat-line-actions">
              <button type="button" className="group-chat-link" onClick={open}>{label ?? t("group.board.openRecord")}</button>
            </div>
          ) : null}
        </div>
      </details>
    );
  }
  if (!open) return <div className="group-chat-line group-chat-board has-target" data-entry-id={entry.id}>{summary}</div>;
  return (
    <button type="button" className="group-chat-line group-chat-board has-target" data-entry-id={entry.id} onClick={open}>
      {summary}
      <span className="group-chat-line-go" aria-hidden="true">↗</span>
    </button>
  );
}

/** 진행 줄 낱말을 이름 자리에서 가르는 표 — 번역 문형의 앞뒤 글자를 그대로 두고 이름만 단추로 세우려고 쓴다. */
const WORKING_NAME_SLOT = "\u0000";

/**
 * 진행 줄 — 지금 일하는 참여자(activity=running)를 모두 쌓아 보인다. 받은 전언으로 일한다고 짐작하지 않는다(계약).
 * 표식과 이름은 말풍선 머리와 같은 규칙(`ledgerTarget`)으로 그 참여자의 원장을 연다 — 지휘관이면 루트 id 라 여는 쪽이
 * 지휘관 원장으로 연다. 원장이 없는 참여자와 콜백이 없는 대화에서는 눌리는 척하지 않는다. 진행 줄은 아무도 멈추지 않는다
 * (정지는 입력창과 「구성원」 탭의 몫이다). 표식은 32px 로 서서 사이드바처럼 지금 하는 일(생각·읽기·편집…)을 연기한다.
 * 별도 줄에서는 일하는 이가 없어도 높이를 지킨다. 요약과 같은 줄(inline)에서는 빈 진행 DOM을 만들지 않고 요약이 높이를 지킨다.
 * 이름 뒤에는 지금 하는 일의 계열 낱말(「파일 읽는 중」)이 선다 — 도구 이름·인자 원문은 싣지 않는다. 표식이 연기하는 것과 같은
 * 계열이고, Objective 참여자는 그 세션의 계열을, 사령관은 대화가 넘긴 `commodoreActivity`를 읽는다. 아무의 계열도 모르면 예전
 * 낱말(「작업하는 중」) 그대로다.
 */
export function GroupWorkingLine({ working, participants, language, onOpenLedger, computerActor = null, inline = false, workingCapsule, commodoreActivity = null }: {
  readonly working: readonly ConversationSpeaker[];
  readonly participants: readonly ConversationParticipant[];
  readonly language: ConsoleLocale | undefined;
  readonly onOpenLedger?: (objectiveId: string) => void;
  /** 컴퓨터를 지금 조작하는 참여자. 일하는 사람 중에 있으면 낱말 뒤에 도구 꼬리가 붙는다. */
  readonly computerActor?: string | null;
  /** 같은 줄에서는 빈 높이를 예약하지 않고, 좁아져 이름이 접혀도 표식으로 원장을 열 수 있다. */
  readonly inline?: boolean;
  readonly workingCapsule?: AgentConversationProps["workingCapsule"];
  /** 일하는 사령관이 지금 하는 일의 계열(`run.step`). Objective 참여자의 계열은 여기서 세션으로 읽는다. */
  readonly commodoreActivity?: MongleActivity | null;
}) {
  const t = getGroupT(language);
  const ledgerOf = React.useContext(LedgerTargetContext);
  const objectiveActivities = useObjectiveMongleActivities(working.map((speaker) => (speaker.kind !== "commodore" && speaker.kind !== "human" ? speaker.objectiveId : null)));
  if (working.length === 0) return inline ? null : <div className="group-chat-working is-empty" aria-hidden="true" />;
  const coreT = getCoreT(language ?? "en");
  const targets = working.map((speaker) => (onOpenLedger ? ledgerOf(speaker, participants) : null));
  const openLabel = (speaker: ConversationSpeaker) => t("group.speaker.openLedger", { name: speaker.name });
  if (inline && workingCapsule) {
    // TF가 보내는 것은 발언 예고가 아니라 판단 중인 성원 집합이다. 세 명부터 모양만 합치고 이름은 모두 읽는다.
    const taskforce = workingCapsule === "taskforce";
    const speaker = working[0]!;
    const step = commodoreActivity === "background" ? null : commodoreActivity;
    const glyph: WorkingGlyph = taskforce
      ? working.length === 1 ? "one" : working.length === 2 ? "two" : "three"
      : step ?? "work";
    const label = taskforce
      ? t("group.working.judging", { names: working.map((member) => member.name).join(" · ") })
      : step ? t("group.working.activity", { name: speaker.name, activity: conversationActivityPhrase(coreT, step) })
        : t("group.working.one", { name: speaker.name });
    const target = taskforce ? null : targets[0];
    const capsule = <WorkingCapsule glyph={glyph} />;
    return (
      <div className="group-chat-working is-inline is-capsule" role="status" aria-atomic="true">
        <span className="agent-chat-sr-only">{label}</span>
        {target && onOpenLedger ? (
          <button type="button" className="group-chat-working-hit is-mark" data-ledger-speaker={speaker.kind} aria-label={openLabel(speaker)} onClick={() => onOpenLedger(target)}>
            {capsule}
          </button>
        ) : capsule}
      </div>
    );
  }
  const activities = working.map((speaker, index) => (speaker.kind === "commodore" ? commodoreActivity : objectiveActivities[index] ?? null));
  const phrases = activities.some(Boolean) ? activities.map((activity) => conversationActivityPhrase(coreT, activity)) : null;
  // 별도 줄의 표식은 마우스·터치용 복제다. 통합 줄은 이름이 0폭까지 접힐 수 있어 표식에도 원장 이름과 탭 정지를 둔다.
  const marks = working.map((speaker, index) => {
    const target = targets[index];
    return target ? (
      <button key={speakerKey(speaker)} type="button" className="group-chat-working-hit is-mark" data-ledger-speaker={speaker.kind} tabIndex={inline ? 0 : -1} aria-hidden={inline ? undefined : true} aria-label={inline ? openLabel(speaker) : undefined} title={openLabel(speaker)} onClick={() => onOpenLedger!(target)}>
        <SpeakerMark speaker={speaker} size="lg" state="running" acting />
      </button>
    ) : <SpeakerMark key={speakerKey(speaker)} speaker={speaker} size="lg" state="running" acting />;
  });
  return (
    <div className={`group-chat-working${inline ? " is-inline" : ""}`} role="status" style={inline ? { "--group-working-marks": `${32 + (working.length - 1) * 24}px` } as React.CSSProperties : undefined}>
      <span className="group-chat-working-stack">{marks}</span>
      <WorkingText working={working} targets={targets} phrases={phrases} t={t} openLabel={openLabel} onOpenLedger={onOpenLedger} />
      {toolTail(working, computerActor, t)}
    </div>
  );
}

/** 진행 줄의 도구 꼬리 — 조작자가 일하는 사람 중에 있을 때만. 한 명이면 「· 컴퓨터 사용」, 여럿이면 누구인지 밝힌다. */
function toolTail(working: readonly ConversationSpeaker[], actor: string | null, t: ReturnType<typeof getGroupT>): React.ReactNode {
  const speaker = actor ? working.find((candidate) => candidate.objectiveId === actor) : undefined;
  if (!speaker) return null;
  return <span className="group-chat-working-tool">{working.length === 1 ? t("group.working.computer") : t("group.working.computerBy", { name: speaker.name })}</span>;
}

/**
 * 진행 줄 낱말. 한 명이면 낱말 전체가 그 원장을 여는 단추다. 여럿이면 이름마다 제 원장을 여는 단추가 되고 나머지 글자는 그대로
 * 선다. 물결(`agent-chat-live-text`)은 낱말 상자 하나에 걸어 이름 단추를 지나도 한 물결로 흐른다.
 * 계열 낱말(`phrases`)이 있으면 사람마다 「이름 · 하는 일」로 서고, 여럿이면 쉼표로 잇는다.
 */
function WorkingText({ working, targets, phrases, t, openLabel, onOpenLedger }: {
  readonly working: readonly ConversationSpeaker[];
  readonly targets: readonly (string | null)[];
  readonly phrases: readonly string[] | null;
  readonly t: ReturnType<typeof getGroupT>;
  readonly openLabel: (speaker: ConversationSpeaker) => string;
  readonly onOpenLedger: ((objectiveId: string) => void) | undefined;
}) {
  if (phrases) return <WorkingActivityText working={working} targets={targets} phrases={phrases} t={t} openLabel={openLabel} onOpenLedger={onOpenLedger} />;
  if (working.length === 1) {
    const speaker = working[0]!;
    const target = targets[0];
    const label = t("group.working.one", { name: speaker.name });
    return target
      ? <button type="button" className="group-chat-working-text agent-chat-live-text group-chat-working-hit is-text" data-ledger-speaker={speaker.kind} title={openLabel(speaker)} onClick={() => onOpenLedger!(target)}>{label}</button>
      : <span className="group-chat-working-text agent-chat-live-text">{label}</span>;
  }
  if (!targets.some(Boolean)) {
    return <span className="group-chat-working-text agent-chat-live-text">{t("group.working.many", { names: working.map((speaker) => speaker.name).join(" · ") })}</span>;
  }
  const [before = "", after = ""] = t("group.working.many", { names: WORKING_NAME_SLOT }).split(WORKING_NAME_SLOT);
  return (
    <span className="group-chat-working-text agent-chat-live-text is-parts">
      {before ? <span className="group-chat-working-part is-rest">{before}</span> : null}
      {working.map((speaker, index) => {
        const target = targets[index];
        return (
          <React.Fragment key={speakerKey(speaker)}>
            {index > 0 ? <span className="group-chat-working-part is-sep">{" · "}</span> : null}
            {target
              ? <button type="button" className="group-chat-working-part group-chat-working-hit is-text" data-ledger-speaker={speaker.kind} title={openLabel(speaker)} onClick={() => onOpenLedger!(target)}>{speaker.name}</button>
              : <span className="group-chat-working-part">{speaker.name}</span>}
          </React.Fragment>
        );
      })}
      {after ? <span className="group-chat-working-part is-rest">{after}</span> : null}
    </span>
  );
}

/** 계열 낱말이 있는 진행 줄 — 「지휘관 · 파일 고치는 중, 구현 · 명령 실행 중」. 한 명이면 줄 전체가, 여럿이면 이름이 원장 단추다. */
function WorkingActivityText({ working, targets, phrases, t, openLabel, onOpenLedger }: {
  readonly working: readonly ConversationSpeaker[];
  readonly targets: readonly (string | null)[];
  readonly phrases: readonly string[];
  readonly t: ReturnType<typeof getGroupT>;
  readonly openLabel: (speaker: ConversationSpeaker) => string;
  readonly onOpenLedger: ((objectiveId: string) => void) | undefined;
}) {
  if (working.length === 1) {
    const speaker = working[0]!;
    const target = targets[0];
    const label = t("group.working.activity", { name: speaker.name, activity: phrases[0] ?? "" });
    return target
      ? <button type="button" className="group-chat-working-text agent-chat-live-text group-chat-working-hit is-text" data-ledger-speaker={speaker.kind} title={openLabel(speaker)} onClick={() => onOpenLedger!(target)}>{label}</button>
      : <span className="group-chat-working-text agent-chat-live-text">{label}</span>;
  }
  const [before = "", middle = "", after = ""] = t("group.working.activity", { name: WORKING_NAME_SLOT, activity: WORKING_NAME_SLOT }).split(WORKING_NAME_SLOT);
  const between = t("group.working.activitySeparator");
  return (
    <span className="group-chat-working-text agent-chat-live-text is-parts">
      {working.map((speaker, index) => {
        const target = targets[index];
        return (
          <React.Fragment key={speakerKey(speaker)}>
            {index > 0 ? <span className="group-chat-working-part is-sep">{between}</span> : null}
            {before ? <span className="group-chat-working-part is-rest">{before}</span> : null}
            {target
              ? <button type="button" className="group-chat-working-part group-chat-working-hit is-text" data-ledger-speaker={speaker.kind} title={openLabel(speaker)} onClick={() => onOpenLedger!(target)}>{speaker.name}</button>
              : <span className="group-chat-working-part">{speaker.name}</span>}
            <span className="group-chat-working-part is-rest">{`${middle}${phrases[index] ?? ""}${after}`}</span>
          </React.Fragment>
        );
      })}
    </span>
  );
}
