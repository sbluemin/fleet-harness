import { findAnyObjective } from "../../../../features/objectives/client/objectives-state.js";
import { publishBrowserPluginAttach } from "../../../../features/browser/client/browser-engine.js";
import { readAdmiralDraft } from "../../../../features/admiral/client/admiral-draft.js";
import { attachToCommodoreComposer } from "../../../../features/commodore/client/commodore-inbox-section.js";
import { browserServices } from "../../../../features/execution/client/agent/index.js";
import { useSlotValue } from "../runtime/screen-context.js";
import { getActiveServer } from "../runtime/server-bucket.js";
import { WindowChatContext } from "./window-chat-context.js";
import { publishChatPartner } from "../../../../features/workspace/client/conversation/conversation-slots.js";
import { openObjectiveDetail } from "../../../../features/objectives/client/unified-detail-nav.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { AdmiralTalk, AdmiralTalkEvent, AdmiralTalkNotice } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { AdmiralActivityPanel } from "../../../../features/admiral/client/admiral-activity-panel.js";
import type { AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import { admiralContextSession } from "../../../../features/admiral/client/admiral-context-rail.js";
import { AdmiralConversationBody } from "../../../../features/admiral/client/admiral-conversation.js";
import { collectAdmiralAskItems, directAskDelegationId } from "../../../../features/admiral/client/admiral-decision-dock.js";
import {
  AdmiralNavigationContext,
  type AdmiralNavigationOverrides,
} from "../../../../features/admiral/client/admiral-nav-context.js";
import {
  ADMIRAL_SURFACE_ID,
  acknowledgeAdmiral,
  closeAdmiralRailDrawer,
  enterAdmiralPlanning,
  focusAdmiralAsk,
  focusAdmiralComposer,
  hasVisibleAdmiralTranscript,
  isAdmiralRailVisible,
  loadAdmiralState,
  openAdmiralDelegationInRail,
  readAdmiralSnapshot,
  setAdmiralRailOpen,
  useAdmiralSnapshot,
} from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { useAdmiralDrawerMode } from "../../../../features/admiral/client/admiral-panel-layout.js";
import { commodoreContextSession } from "../../../../features/commodore/client/commodore-context.js";
import { COMMODORE_SURFACE_ID } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { CommanderObjectivePanel, CommodoreObjectivePanel } from "../../../../features/commodore/client/commodore-objective-panel.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../../../features/commodore/client/commodore-panel-host.js";
import { useCommodore, useCommodoreName } from "../../../../features/commodore/client/commodore-state.js";
import { useTaskforceContextSessions } from "../../../../features/commodore/client/commodore-context-rail.js";
import { TaskforceActivityPanel } from "../../../../features/commodore/client/taskforce/taskforce-activity-panel.js";
import { TASKFORCE_SURFACE_ID } from "../../../../features/commodore/client/taskforce/nav.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { ContextRailHost, UNIFIED_CONTEXT_KEY, peakSessionOf } from "../../../../features/workspace/client/conversation/context-rail/rail.js";
import { ConversationDockHost } from "../../../../features/workspace/client/conversation/conversation-dock-height.js";
import type { ContextRailScope, ContextRailSession } from "../../../../features/workspace/shared/context-rail.js";
import { closeCommandBoard, isCommandBoardDirect, isCommandBoardOpen, leaveCommandBoard, openCommandBoard, openWholeCommandBoard, resumeCommandBoard, useCommandBoardOpen } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { GoalComposer } from "../../../../features/workspace/client/command-board/command-board.js";
import { focusCommanderObjectivePanel } from "../../../../features/commodore/client/commodore-objective-panel-store.js";
import { BehindConversationContext, InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workspace/client/conversation/in-place-navigation.js";
import type { FlowNavigation } from "../../../../features/workspace/client/command-board/flow-navigation.js";
import { ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY } from "../runtime/screen-storage.js";
import type { ServerStore } from "../runtime/server-store.js";
import { CompanionCommanderBody, useCommanderSession, useCompanionCommanders } from "./companion-commander.js";
import { CompanionCommodoreBody, CompanionTaskforceBody } from "./companion-commodore.js";
import { bindCompanionNavigation } from "./companion-navigation.js";
import {
  CompanionNoticeCards,
  useApprovalOwners,
  useCompanionApprovals,
  useCompanionDirectAsks,
  useCompanionReviews,
  type CompanionNoticeFocus,
} from "./companion-notice-cards.js";
import { WelcomeWaysSeat, type ChatAdmiralWays } from "./companion-chat-ways.js";
import { CompanionFlow, CompanionFlowAdmiral, useFlowScene, type FlowSceneState } from "./companion-flow.js";
import { useReviewFold } from "./companion-review-fold.js";
import { commanderIdOf, commanderKey, CompanionPartnerHeader, type CompanionReturn } from "./companion-partner-header.js";
import { useAfterComposition, useCompanionPartners } from "./companion-partners.js";
import { CompanionServerSwitch } from "./companion-server-switch.js";
import { companionChatSignals } from "./companion-chat-target.js";
import { CompanionQuickBubbles, CompanionQuickWords } from "./companion-quick-words.js";
import "../../../../features/admiral/client/admiral.css";
import "./companion-chat.css";

const ADMIRAL_RAIL_SCOPE: ContextRailScope = {
  kind: "surface",
  surfaceId: ADMIRAL_SURFACE_ID,
  params: {},
};

/** 소식을 끝내 받지 못하면 더 기다리지 않는다. 늦게 와도 쓰던 글에서 끌고 가지 않게 한다. */
const NOTICE_WAIT_MS = 8_000;

export interface CompanionFlowRequestInput {
  readonly nonce: number;
  readonly action?: "open" | "leave";
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly searchQuery?: string;
  readonly clearCommodoreFilter?: boolean;
  readonly whole?: boolean;
  readonly direct?: boolean;
}

export interface CompanionAdmiralChatProps {
  /** 퀵 입력으로 뜰지 채팅으로 뜰지, 무엇을 골라 열었는지. */
  readonly talk: AdmiralTalk;
  /** 호스트가 넘긴 플로우 열기·닫기 요청. 자동 진입보다 먼저 적용한다. */
  readonly flowRequest?: CompanionFlowRequestInput | null;
  /** 여기서 일어난 일. 어떻게 바뀔지는 공용 규칙이 정한다. */
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  /** 퀵 입력이 차지할 높이. 채팅일 때는 알리지 않는다. */
  readonly onQuickHeight: ((height: number) => void) | undefined;
  readonly language: AdmiralLanguage;
  readonly visible: boolean;
  readonly flowNavigation: Omit<FlowNavigation, "openCommodore" | "openObjective">;
  readonly server: ServerStore;
  /** 글을 받을 준비가 됐거나 이 서버에서 제독을 쓸 수 없다. */
  readonly onReady: (() => void) | undefined;
  readonly onSelectServer: ((connectionId: string) => void) | undefined;
  /** 별도 창의 테마. 주어지면 말풍선이 서버 설정이 아닌 이 창의 테마를 따른다. */
  readonly theme?: "dark" | "light" | undefined;
  /** 퀵 입력 카드 기준으로 제독이 서 있는 쪽. 말풍선 정렬과 꼬리 방향에 쓴다. */
  readonly admiralSide?: "left" | "right" | "center" | undefined;
  /** 퀵 입력이 닫히는 중인가. 말풍선이 함께 부드럽게 물러난다. */
  readonly quickClosing?: boolean | undefined;
}

/** 몇 장 안에 입력칸이 서지 않으면 초점을 옮기지 않는다. */
const COMPOSER_FRAMES = 30;

/** 새 상대의 입력창이 서면 초점을 준다. 손가락으로 쓰는 화면에서는 자판을 띄우지 않는다. */
function focusPartnerComposer(stage: HTMLElement | null, commander = false): () => void {
  if (!stage || window.matchMedia?.("(hover: none)").matches) return () => undefined;
  let frame = 0;
  let left = COMPOSER_FRAMES;
  const look = (): void => {
    const field = stage.querySelector<HTMLElement>(commander
      ? '.companion-commander-layer :is(.group-chat-dock, .group-standin-dock) :is([contenteditable="true"], textarea)'
      : ':is(.objectives-commodore-foot, .taskforce-foot) :is([contenteditable="true"], textarea)');
    if (field) field.focus({ preventScroll: true });
    else if (--left > 0) frame = requestAnimationFrame(look);
  };
  frame = requestAnimationFrame(look);
  return () => cancelAnimationFrame(frame);
}

function readAdmiralFace({ state }: ReturnType<typeof useAdmiralSnapshot>): AdmiralAvatarProps {
  return {
    state: state?.star.state ?? "idle",
    activity: state?.run.step ?? null,
    attentionTone: state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn",
  };
}

/** 제독이 아닌 상대. 지휘관은 떠나온 자리를 함께 기억해, 한 번 누르면 그리로 돌아간다. */
type Picked =
  | { readonly kind: "partner"; readonly id: string; readonly fromQuestion: boolean; readonly request?: { readonly seq: number } }
  | { readonly kind: "commander"; readonly objectiveId: string; readonly commodoreId: string | null; readonly from: Origin };

interface Origin {
  readonly picked: Picked | null;
  /** 플로우에서 왔다. `direct`는 플로우로 새로 연 창이었다는 뜻이다. */
  readonly flow: { readonly direct: boolean } | null;
  /** 좁은 창에서 덮어 열었던 패널에서 왔다. */
  readonly drawer: boolean;
}

/** 지휘관을 건너뛴, 뒤에 그대로 서 있는 상대. */
function partnerBehind(picked: Picked | null): Extract<Picked, { kind: "partner" }> | null {
  let at = picked;
  while (at?.kind === "commander") at = at.from.picked;
  return at;
}

function hasFlowBehind(picked: Picked | null): boolean {
  for (let at = picked; at?.kind === "commander"; at = at.from.picked) if (at.from.flow) return true;
  return false;
}

/** 이미 거쳐 온 지휘관으로 다시 가면 그때의 자리로 돌아간다. 오가는 동안 길이 끝없이 길어지지 않는다. */
function visited(picked: Picked | null, objectiveId: string): Picked | null {
  for (let at = picked; at?.kind === "commander"; at = at.from.picked) if (at.objectiveId === objectiveId) return at;
  return null;
}

/** 플로우에서 돌아갈 대화. */
interface WayBack { readonly name: string; readonly go: () => void }

function CompanionAdmiralStageContent({
  language,
  enabled,
  visible,
  flowNavigation,
  stage,
  flowHost,
  flowScene,
  onWayBack,
  talk,
  flowRequest,
  onTalk,
  server,
  onReady,
  onSelectServer,
  theme,
  admiralSide,
  quickClosing,
}: Omit<CompanionAdmiralChatProps, "onQuickHeight"> & { readonly enabled: boolean; readonly stage: HTMLElement | null; readonly flowHost: HTMLElement | null; readonly flowScene: FlowSceneState; readonly onWayBack: (back: WayBack) => void }) {
  const { askNonce, planNonce, composerNonce, notice } = companionChatSignals(talk);
  const quick = talk.form === "quick";
  /** 퀵 입력에서 골라 펼친 보고. 채팅에서는 활동 패널이 보인다. */
  const [reportId, setReportId] = useState<string | null>(null);
  const onNoticeShown = useCallback(() => onTalk({ type: "shown" }), [onTalk]);
  const onSent = useCallback(() => onTalk({ type: "sent" }), [onTalk]);
  const onChat = useCallback(() => onTalk({ type: "toggle-chat" }), [onTalk]);
  const snap = useAdmiralSnapshot();
  const settings = useGlobalSettingsStore();
  const t = getAdmiralT(language);
  const reconnecting = useSlotValue(server.connection.status) === "reconnecting" && settings.loadStatus !== "ready";
  const { isDrawer: isDrawerViewport, dockStageWidth, areaWidth } = useAdmiralDrawerMode();
  /** 지금 말하는 사령관이나 태스크포스. 없으면 제독이다. 채팅을 닫거나 접으면 늘 제독으로 돌아온다. */
  const [picked, setPicked] = useState<Picked | null>(null);
  const drawerOpen = enabled && isDrawerViewport && snap.railDrawerOpen;
  const chatting = enabled && snap.installed && talk.form === "chat";
  if (picked !== null && !chatting) setPicked(null);
  const [noticeFocus, setNoticeFocus] = useState<CompanionNoticeFocus | null>(null);
  const cancelFocus = useRef<() => void>(() => undefined);
  useEffect(() => () => cancelFocus.current(), []);
  const turnTo = useCallback((id: string | null, fromQuestion = false, seq?: number): void => {
    cancelFocus.current();
    setPicked(id === null ? null : { kind: "partner", id, fromQuestion, ...(seq === undefined ? {} : { request: { seq } }) });
    setNoticeFocus(null);
    cancelFocus.current = focusPartnerComposer(stage);
  }, [stage]);
  // 플로우는 대화를 밀어내지 않고 그 위에 선다. 상대, 쓰던 글, 읽던 자리는 뒤에 그대로 있다.
  // 제독이 없는 서버에서도 플로우는 선다.
  const chatForm = talk.form === "chat";
  const flowOpen = flowScene.scene === "flow" && chatForm;
  // 지휘관 대화에 다녀오는 동안 플로우는 뒤에 그대로 있다. 돌아와 다시 앞에 설 때까지 내리지 않아 보던 검토와 스크롤이 남는다.
  const flowWanted = useCommandBoardOpen() && chatForm;
  const flowKept = useRef(false);
  if (hasFlowBehind(picked)) flowKept.current = true;
  else if (flowOpen || !flowWanted) flowKept.current = false;
  const heardFlow = useRef(0);
  const handledFlowReq = useRef(0);
  useLayoutEffect(() => {
    if (flowRequest && flowRequest.nonce !== handledFlowReq.current) {
      if (flowRequest.action === "leave") {
        handledFlowReq.current = flowRequest.nonce;
        heardFlow.current = talk.selectionNonce;
        leaveCommandBoard();
        return;
      }
      if (chatForm) {
        handledFlowReq.current = flowRequest.nonce;
        heardFlow.current = talk.selectionNonce;
        if (flowRequest.whole) {
          openWholeCommandBoard({ direct: flowRequest.direct !== false });
          return;
        }
        openCommandBoard({
          ...(flowRequest.commodoreId !== undefined ? { commodoreId: flowRequest.commodoreId } : {}),
          ...(flowRequest.searchQuery !== undefined ? { searchQuery: flowRequest.searchQuery } : {}),
          ...(flowRequest.clearCommodoreFilter !== undefined ? { clearCommodoreFilter: flowRequest.clearCommodoreFilter } : {}),
          ...(flowRequest.direct !== undefined ? { direct: flowRequest.direct } : {}),
        }, server);
        return;
      }
    }
    if (!chatForm || heardFlow.current === talk.selectionNonce) return;
    heardFlow.current = talk.selectionNonce;
    // 갈래가 플로우를 골랐으면 플로우를, 다른 것을 골랐으면 그것이 보이는 대화를 앞에 둔다.
    if (!talk.openFlow) closeCommandBoard();
    else if (!isCommandBoardOpen()) openWholeCommandBoard({ direct: true });
  }, [chatForm, flowRequest, server, talk.openFlow, talk.selectionNonce]);
  const backToChat = useCallback((id: string | null, fromQuestion = false, seq?: number): void => {
    closeCommandBoard();
    turnTo(id, fromQuestion, seq);
  }, [turnTo]);
  const partners = useCompanionPartners();
  /** 지휘관과 말하는 동안에도 떠나온 상대는 뒤에 그대로 서 있다. 읽던 자리, 펼친 질문, 고르던 답이 남는다. */
  const behind = partnerBehind(picked);
  const commander = picked?.kind === "commander" ? picked : null;
  const partner = partners.find(({ id }) => id === behind?.id);
  const partnerId = partner?.id ?? null;
  const taskforceId = partner?.members ? partner.id : null;
  const commodoreId = partner?.members ? null : partnerId;
  /** 대화의 입력창 자리에서 새 목표를 쓰는 중이다. 대화하던 상대와 쓰던 글은 그대로다. */
  const [goal, setGoal] = useState<string | null>(null);
  if (goal !== null && !chatting) setGoal(null);
  const flightRef = useRef<((source: Element | null) => void) | null>(null);
  const afterComposition = useAfterComposition(stage);
  const usable = enabled && snap.installed;
  /** 퀵 입력에서 고른 목표. 채팅이 서면 그 지휘관부터 보인다. */
  const [awaited, setAwaited] = useState<{ readonly objectiveId: string; readonly commodoreId: string | null } | null>(null);
  const openCommander = useCallback((objectiveId: string, commodoreId: string | null = null): void => {
    // 제독을 쓸 수 없는 서버에는 대화가 설 자리가 없다.
    if (!usable) { openObjectiveDetail({ objectiveId, ...(commodoreId ? { commodoreId } : {}) }); return; }
    if (!chatting) {
      setAwaited({ objectiveId, commodoreId });
      onTalk({ type: "chat" });
      return;
    }
    afterComposition(() => {
      const inFlow = isCommandBoardOpen();
      const from: Origin = { picked, flow: inFlow ? { direct: isCommandBoardDirect() } : null, drawer: !inFlow && drawerOpen };
      cancelFocus.current();
      if (inFlow) closeCommandBoard();
      else if (commander?.objectiveId !== objectiveId) flightRef.current?.(null);
      closeAdmiralRailDrawer();
      setPicked(commander?.objectiveId === objectiveId ? commander : visited(picked, objectiveId) ?? { kind: "commander", objectiveId, commodoreId, from });
      setNoticeFocus(null);
      cancelFocus.current = focusPartnerComposer(stage, true);
    });
  }, [afterComposition, chatting, commander, drawerOpen, onTalk, picked, stage, usable]);
  useEffect(() => {
    if (!awaited || !chatting) return;
    setAwaited(null);
    openCommander(awaited.objectiveId, awaited.commodoreId);
  }, [awaited, chatting, openCommander]);
  const returning = useRef<typeof commander>(null);
  useLayoutEffect(() => {
    if (!flowOpen || !returning.current) return;
    if (returning.current === commander) setPicked(commander.from.picked);
    returning.current = null;
  }, [commander, flowOpen]);
  /** 떠나온 채팅이나 플로우로 돌아간다. */
  const returnToOrigin = useCallback((): void => {
    if (!commander) return;
    cancelFocus.current();
    const { picked: back, flow, drawer } = commander.from;
    // 플로우로 거두는 것은 지금 보이는 지휘관 대화다. 거두기 시작한 뒤에 떠나온 상대로 되돌린다.
    if (flow) { returning.current = commander; resumeCommandBoard(flow.direct); return; }
    setPicked(back);
    if (drawer) setAdmiralRailOpen(true, true);
    cancelFocus.current = focusPartnerComposer(stage, back?.kind === "commander");
  }, [commander, stage]);
  const here = useMemo<InPlaceNavigation>(() => ({
    openObjective: (objectiveId, commodoreId) => openCommander(objectiveId, commodoreId ?? null),
    openObjectiveDetail: ({ objectiveId, commodoreId, ...focus }) => {
      // 상세는 그 지휘관 대화의 오른쪽에 선다.
      focusCommanderObjectivePanel(objectiveId, focus, isDrawerViewport);
      openCommander(objectiveId, commodoreId ?? null);
      setAdmiralRailOpen(true, isDrawerViewport);
    },
    openCommodore: (id) => backToChat(id),
    openTaskforce: (id, seq) => backToChat(id, false, seq),
  }), [backToChat, isDrawerViewport, openCommander]);
  /** 제독의 답과 카드가 여는 길. 새로 만들어 아직 목록에 없는 상대는 넘기지 않는다. */
  const links = useMemo<AdmiralNavigationOverrides>(() => ({
    openObjective: (objectiveId, commodoreId) => openCommander(objectiveId, commodoreId ?? null),
    openCommodore: (id, options) => {
      if (options?.objectiveId) openCommander(options.objectiveId, id);
      else backToChat(id, options?.askId !== undefined);
    },
    openTaskforce: (id) => backToChat(id),
  }), [backToChat, openCommander]);
  useEffect(() => visible && usable ? bindCompanionNavigation({
    openObjective: here.openObjective,
    openObjectiveDetail: here.openObjectiveDetail,
    openCommodore: (id) => {
      if (!chatting || !partners.some((candidate) => candidate.id === id)) return false;
      backToChat(id);
      return true;
    },
  }) : undefined, [backToChat, chatting, here, partners, usable, visible]);
  const flow = useMemo<FlowNavigation>(() => ({
    ...flowNavigation,
    openObjective: (commodoreId, objectiveId) => openCommander(objectiveId, commodoreId),
    openCommodore: (id) => backToChat(id),
    currentCommodoreId: commodoreId,
    newObjective: enabled ? (id) => {
      closeCommandBoard();
      setGoal(id);
    } : undefined,
  }), [backToChat, commodoreId, enabled, flowNavigation, openCommander]);
  // ⌘B처럼 단추를 거치지 않고 돌아와도 이어서 쓸 수 있다. 새 목표를 쓰러 왔으면 그 입력창이 초점을 갖는다.
  const wasFlow = useRef(flowOpen);
  useEffect(() => {
    const returned = wasFlow.current && !flowOpen && chatting;
    wasFlow.current = flowOpen;
    // 물러난 플로우에 남은 초점은 다음 장에서야 풀린다. 사람이 다른 곳으로 옮긴 초점은 가져오지 않는다.
    const active = document.activeElement;
    if (!returned || goal !== null || active !== null && active !== document.body && !active.closest("[inert]")) return;
    cancelFocus.current();
    cancelFocus.current = focusPartnerComposer(stage, commander !== null);
  }, [chatting, commander, flowOpen, goal, stage]);
  const leaveGoal = useCallback((): void => {
    setGoal(null);
    cancelFocus.current();
    cancelFocus.current = focusPartnerComposer(stage);
  }, [stage]);
  if (behind !== null && partnerId === null && partners.length > 0) setPicked(null);
  // 제독과 아직 나눈 말이 없는 첫 화면은 가운데 제독이 대신한다. 사령관과의 대화는 비어 있어도 돌아갈 길을 남긴다.
  const headed = chatting && (picked !== null || hasVisibleAdmiralTranscript(snap));
  const focused = useRef(0);
  const branches = snap.state?.delegations;

  useLayoutEffect(() => {
    closeAdmiralRailDrawer();
    return closeAdmiralRailDrawer;
  }, [enabled]);

  const { answered, ...approvals } = useCompanionApprovals();
  const directAsks = useCompanionDirectAsks();
  const reviews = useCompanionReviews();
  const reviewFold = useReviewFold(server, reviews.items, approvals.items);

  useEffect(() => {
    if (!enabled || !askNonce || askNonce === focused.current || !branches) return;
    const delegated = collectAdmiralAskItems(branches)[0];
    const direct = directAsks.items[0];
    if (!delegated && !direct) return;
    focused.current = askNonce;
    closeAdmiralRailDrawer();
    if (delegated) focusAdmiralAsk(delegated.delegation.id, delegated.ask.id);
    else if (direct) focusAdmiralAsk(directAskDelegationId(direct.commodoreId), direct.ask.id);
  }, [askNonce, branches, directAsks, enabled]);

  const launches = snap.state?.approvals ?? [];
  const unfold = useCallback((section: CompanionNoticeFocus["section"], id: string) => {
    setNoticeFocus((current) => ({ section, id, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);

  /** 고른 소식을 보여 줬으면 true. 아직 받지 못했거나 그사이 끝났으면 false. */
  const show = ({ kind, id }: AdmiralTalkNotice): boolean => {
    if (kind === "ask") {
      const askId = id.slice(id.indexOf(":") + 1);
      const delegated = collectAdmiralAskItems(branches ?? []).find((item) => item.ask.id === askId);
      const direct = directAsks.items.find((item) => item.ask.id === askId);
      if (delegated) focusAdmiralAsk(delegated.delegation.id, askId);
      else if (direct) focusAdmiralAsk(directAskDelegationId(direct.commodoreId), askId);
      if (!delegated && !direct) return false;
      unfold("ask", askId);
      return true;
    }
    if (kind === "approval") {
      if (approvals.items.some((item) => item.id === id)) {
        unfold("cards", id);
        return true;
      }
      if (!launches.some((item) => item.id === id)) return false;
      unfold("launch", id);
      return true;
    }
    if (reviews.items.some((item) => item.id === id)) {
      unfold("cards", id);
      return true;
    }
    if (!branches?.some((item) => item.id === id)) return false;
    if (quick) {
      setReportId(id);
      // 끝난 일을 읽고 바로 이어서 말할 수 있다.
      focusAdmiralComposer();
    } else openAdmiralDelegationInRail(id);
    return true;
  };
  // 바탕화면에서는 보여 줬다는 소식이 창을 가진 쪽을 다녀온 뒤에야 `notice`가 비워진다. 그동안 다시 보여 주지 않는다.
  const shownNotice = useRef(0);
  const allLoaded = Boolean(branches) && approvals.loaded && directAsks.loaded && reviews.loaded;
  useEffect(() => {
    // 제독 상태를 받기 전에는 질문이 어느 쪽 것인지 정해지지 않는다.
    if (!enabled || !notice || !branches || shownNotice.current === talk.selectionNonce) return undefined;
    closeAdmiralRailDrawer();
    if (show(notice)) {
      shownNotice.current = talk.selectionNonce;
      onNoticeShown();
      return undefined;
    }
    if (!allLoaded) {
      const timer = setTimeout(onNoticeShown, NOTICE_WAIT_MS);
      return () => clearTimeout(timer);
    }
    // 다른 곳에서 끝난 소식이다. 남은 것이 있으면 그다음 것을 보여 준다.
    const approval = approvals.items[0]?.id ?? launches[0]?.id;
    const ask = collectAdmiralAskItems(branches)[0]?.ask.id ?? directAsks.items[0]?.ask.id;
    const review = reviews.items[0]?.id;
    if (approval) show({ kind: "approval", id: approval });
    else if (ask) show({ kind: "ask", id: `:${ask}` });
    else if (review) show({ kind: "review", id: review });
    shownNotice.current = talk.selectionNonce;
    onNoticeShown();
    return undefined;
  });

  // 첫 줄을 보내거나 하던 입안을 고르면 채팅으로 넘어가지 않고 제독이 선 자리에서 잇는다.
  const admiralName = t("admiral.name");
  const chatWays = useMemo<ChatAdmiralWays>(() => ({ onFlow: () => openWholeCommandBoard() }), []);
  const planNavigation = useMemo<AdmiralNavigationOverrides>(() => ({
    ...links,
    openPlanning: () => onTalk({ type: "planning", on: true }),
    welcomeSeat: (avatar) => <WelcomeWaysSeat ways={chatWays} language={language} name={admiralName}>{avatar}</WelcomeWaysSeat>,
  }), [admiralName, chatWays, language, links, onTalk]);

  const planned = useRef(0);
  const ready = visible && enabled && snap.installed;
  useEffect(() => {
    if (!ready || !planNonce || planNonce === planned.current) return undefined;
    let cancelled = false;
    const epoch = readAdmiralSnapshot().connectionEpoch;
    // 닫혀 있던 동안 입안이 생겼거나 끝났을 수 있어 새로 읽은 뒤에 고른다. 그사이 서버를 바꿨으면 고르지 않는다.
    void loadAdmiralState(language).then(() => {
      // 서버는 화면이 정리되기 조금 전에 바뀐다.
      if (cancelled || epoch !== readAdmiralSnapshot().connectionEpoch) return;
      planned.current = planNonce;
      void enterAdmiralPlanning().then((entered) => {
        if (!cancelled && entered && readAdmiralSnapshot().state?.planning) onTalk({ type: "planning", on: true });
      });
    });
    return () => { cancelled = true; };
  }, [language, onTalk, planNonce, ready]);

  useEffect(() => {
    if (!ready) return;
    if (composerNonce) focusAdmiralComposer();
    // 입력창은 전에 초점을 받은 적이 있으면 뜨면서 다시 초점을 갖는다. 소식으로 고른 카드에서 빼앗지 않게 한다.
    else if (!planNonce && document.activeElement?.matches('[data-testid="admiral-composer-input"]')) {
      (document.activeElement as HTMLElement).blur();
    }
  }, [askNonce, composerNonce, planNonce, ready]);

  const settled = flowOpen || ready || reconnecting || (!enabled && settings.loadStatus !== "pending");
  useEffect(() => {
    // 말을 걸려고 열었으면 입력창이 초점을 가진 뒤에 알린다. 위에서 부른 초점은 다음 그리기에 옮겨진다.
    if (!settled) return;
    if (!flowOpen && ready && composerNonce && !document.activeElement?.matches('[data-testid="admiral-composer-input"]')) return;
    onReady?.();
  }, [composerNonce, flowOpen, onReady, ready, settled, snap.focusComposerNonce]);

  useEffect(() => {
    if (!ready || !composerNonce || !askNonce) return undefined;
    // 말을 걸려고 열어도 기다리던 질문은 펼쳐지며 초점을 갖는다. 그때 한 번만 입력창으로 돌려준다.
    const done = new AbortController();
    const listen = { capture: true, signal: done.signal };
    document.addEventListener("focusin", (event) => {
      if (!(event.target instanceof Element) || !event.target.matches('[data-testid="admiral-decision-card"]')) return;
      done.abort();
      focusAdmiralComposer();
    }, listen);
    // 사람이 직접 옮긴 초점은 되돌리지 않는다.
    document.addEventListener("pointerdown", () => done.abort(), listen);
    document.addEventListener("keydown", (event) => { if (event.key === "Tab") done.abort(); }, listen);
    return () => done.abort();
  }, [askNonce, composerNonce, ready]);

  useEffect(() => {
    // 퀵 입력이나 사령관과 말하는 동안에는 보고가 보이지 않으므로 본 것으로 치지 않는다.
    if (visible && enabled && !quick && !flowOpen && picked === null && snap.state?.star.state === "complete") void acknowledgeAdmiral();
  }, [enabled, flowOpen, picked, quick, snap.state?.star.state, visible]);

  // 제독의 대화에서 보여 줄 것이 생기면(소식, 질문, 보고, 채워 줄 글) 제독에게 돌아가 그 자리를 보인다.
  const admiralCall = [askNonce, planNonce, composerNonce, notice ? talk.selectionNonce : 0, snap.requestedAsk?.nonce, snap.requestedReport?.nonce, snap.focusComposerNonce, snap.pendingDraft?.nonce, snap.railOpenRequestNonce].join(":");
  const heardCall = useRef(admiralCall);
  useLayoutEffect(() => {
    if (heardCall.current === admiralCall) return;
    heardCall.current = admiralCall;
    setPicked(null);
  }, [admiralCall]);

  /** 목록에서 고른 Enter가 떼어지기 전에 새 상대에게 보내지지 않게 한다. */
  const heldEnter = useRef(false);
  useEffect(() => {
    const release = (event: globalThis.KeyboardEvent): void => { if (event.key === "Enter") heldEnter.current = false; };
    window.addEventListener("keyup", release, true);
    return () => window.removeEventListener("keyup", release, true);
  }, []);
  const holdEnter = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Enter" || !(heldEnter.current && event.repeat)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const pickPartner = (id: string | null, byKey: boolean, apply: () => void, fromQuestion: boolean): void => {
    heldEnter.current = byKey;
    afterComposition(() => {
      apply();
      const objectiveId = commanderIdOf(id);
      if (objectiveId) openCommander(objectiveId);
      else turnTo(id, fromQuestion);
    });
  };
  const goBack = (byKey: boolean, apply: () => void): void => {
    heldEnter.current = byKey;
    afterComposition(() => {
      apply();
      returnToOrigin();
    });
  };

  const ct = getCommodoreT(language);
  const { view: partnerView } = useCommodore(commodoreId);
  const partnerName = useCommodoreName(commodoreId ?? "", ct);
  const memberSessions = useTaskforceContextSessions(partner?.members, language === "ko" ? "ko" : "en", turnTo);
  const session: ContextRailSession = partnerId === null
    ? admiralContextSession(admiralName, snap.state?.run.context, language)
    : commodoreId === null
      ? { id: UNIFIED_CONTEXT_KEY, name: partner?.name ?? "", role: "commodore", measure: peakSessionOf(memberSessions).measure, focus: false }
      : commodoreContextSession(commodoreId, partnerName, partnerView?.run?.context, ct);
  const commanders = useCompanionCommanders(commander?.objectiveId ?? null, language === "ko" ? "ko" : "en");
  const speaking = commander ? commanders.find(({ objectiveId }) => objectiveId === commander.objectiveId) ?? null : null;
  const commanderSession = useCommanderSession(speaking);
  const origin = commander?.from ?? null;
  const originId = origin?.picked?.kind === "commander" ? origin.picked.objectiveId : null;
  const originCommander = commanders.find(({ objectiveId }) => objectiveId === originId) ?? null;
  const headReturn: CompanionReturn | null = origin && {
    partnerId: origin.picked?.kind === "commander" ? commanderKey(origin.picked.objectiveId) : partnerId,
    commander: originCommander,
    flow: origin.flow !== null,
  };
  const star = snap.state?.star;
  const admiralFace = readAdmiralFace(snap);
  const backName = speaking?.title ?? partner?.name ?? admiralName;
  useLayoutEffect(() => {
    onWayBack({ name: backName, go: () => {
      closeCommandBoard();
      cancelFocus.current();
      cancelFocus.current = focusPartnerComposer(stage, commander !== null);
    } });
  }, [backName, commander, onWayBack, stage]);
  const commanderId = commander?.objectiveId ?? null;
  const partnerRail = useMemo<ContextRailScope>(() => commanderId !== null
    ? { kind: "objective", objectiveId: commanderId, bodyObjectiveId: commanderId }
    : partnerId === null
    ? ADMIRAL_RAIL_SCOPE
    : taskforceId === null
      ? { kind: "surface", surfaceId: COMMODORE_SURFACE_ID, params: { commodoreId: partnerId } }
      : { kind: "surface", surfaceId: TASKFORCE_SURFACE_ID, params: { taskforceId } }, [commanderId, partnerId, taskforceId]);
  // 다른 상대와 말하는 동안에는 그 사령관이 요청한 승인만 보인다. 검토는 그 대화의 입력창 위에 이미 있다.
  // 나머지는 제독의 줄에서 기다리고, 돌아가는 별이 알린다.
  const approvalOwners = useApprovalOwners(approvals.items);
  const ownApprovals = commodoreId === null ? [] : approvals.items.filter(({ id }) => approvalOwners.get(id) === commodoreId);
  const admiralWaiting = launches.length > 0
    || approvals.items.length > ownApprovals.length
    || reviews.items.some((objective) => objective.commodoreId !== commodoreId)
    || star?.state === "complete"
    || star?.state === "attention" && (star.attentionCount ?? 0) > directAsks.items.length;
  const panelOpen = isAdmiralRailVisible(snap, isDrawerViewport);
  const ownerId = commander ? speaking?.commodoreId ?? commander.commodoreId ?? undefined : partnerId ?? undefined;
  useLayoutEffect(() => {
    if (!visible || !chatting) return;
    publishChatPartner({ commodoreId: commanderId ? ownerId ?? null : commodoreId, objectiveId: commanderId, taskforceId: commanderId ? null : taskforceId });
    return () => publishChatPartner(null);
  }, [chatting, commanderId, commodoreId, ownerId, taskforceId, visible]);
  // 분리된 브라우저가 보내는 사진과 주석은 현재 보이는 대화의 입력칸으로만 보낸다.
  useLayoutEffect(() => {
    if (!visible || !chatting || flowOpen || goal !== null || (commanderId && findAnyObjective(commanderId)?.archived)) return;
    return publishBrowserPluginAttach((files) => {
      if (getActiveServer() !== server) return;
      if (commanderId) browserServices.pushComposerInbox(commanderId, { files }, server);
      else if (partnerId) attachToCommodoreComposer(partnerId, files);
      else readAdmiralDraft().attachments.add(files, (file) => file.name);
    });
  }, [chatting, commanderId, flowOpen, goal, partnerId, server, visible]);

  const openObjective = links.openObjective;
  const panelHost = useMemo<CommodorePanelHost | null>(() => partnerId === null && commanderId === null ? null : {
    open: panelOpen,
    setOpen: (open) => setAdmiralRailOpen(open, isDrawerViewport),
    isDrawer: isDrawerViewport,
    dockStageWidth,
    areaWidth,
    // 작전 패널과 같은 폭으로 서서 상대를 바꿔도 대화의 폭이 흔들리지 않는다.
    widthKey: ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY,
    openObjective: (objectiveId, owner = ownerId) => openObjective?.(objectiveId, owner),
    openCommodore: (id) => turnTo(id),
  }, [areaWidth, commanderId, dockStageWidth, isDrawerViewport, openObjective, ownerId, panelOpen, partnerId, turnTo]);

  return (
    <InPlaceNavigationContext.Provider value={here}>
    <AdmiralNavigationContext.Provider value={planNavigation}>
      <CommodorePanelHostContext.Provider value={panelHost}>
        <div
          className={`companion-chat-body conversation-column companion-admiral${headed ? " has-partner has-avatar-header" : ""}${drawerOpen ? " is-drawer-open" : ""}`}
          onKeyDownCapture={holdEnter}
        >
          <div
            className="companion-chat-handle"
            inert={drawerOpen || undefined}
            aria-hidden={drawerOpen || undefined}
          >
            {/* 제독을 쓸 수 없는 서버에서도 다른 서버로 돌아갈 수 있어야 한다. */}
            {onSelectServer ? <CompanionServerSwitch active={server} language={language} onSelect={onSelectServer} /> : null}
          </div>
          {headed ? (
            <div className="companion-partner-slot" inert={drawerOpen || undefined} aria-hidden={drawerOpen || undefined}>
              <CompanionPartnerHeader
                language={language}
                partnerId={commanderId !== null ? commanderKey(commanderId) : partnerId}
                partners={partners}
                commander={speaking}
                commanders={commanders}
                back={headReturn}
                flightRef={flightRef}
                session={commanderSession ?? session}
                memberSessions={taskforceId === null || commander ? undefined : memberSessions}
                admiralFace={admiralFace}
                admiralWaiting={admiralWaiting}
                ways={chatWays}
                onPick={pickPartner}
                onBack={goBack}
              />
            </div>
          ) : null}
          <ContextRailHost
            scope={partnerRail}
            headerSessionId={headed && !commander ? session.id : undefined}
            hidden={!enabled || !snap.installed}
          >
            <ConversationDockHost.Provider value={commander ? null : stage}>
            <div className="conversation-body is-surface" data-behind-commander={commander ? true : undefined} inert={commander !== null || undefined}>
              {enabled && snap.installed ? (
                <>
                  {quick ? (
                    <CompanionQuickBubbles
                      reportId={reportId}
                      language={language}
                      theme={theme}
                      side={admiralSide}
                      closing={quickClosing}
                      onChat={onChat}
                    />
                  ) : null}
                  {quick ? <CompanionQuickWords words={talk.words} reportId={reportId} language={language} onChat={onChat} /> : null}
                  <CompanionNoticeCards
                    key={`notices:${partnerId ?? "admiral"}`}
                    approvals={partnerId === null ? approvals.items : ownApprovals}
                    onApprovalAnswered={answered}
                    launches={partnerId === null ? launches.length : 0}
                    reviews={partnerId === null ? reviews.items : []}
                    onReviewFold={chatting && partnerId === null ? reviewFold.setFolded : undefined}
                    focus={noticeFocus}
                    folded={quick || (chatting && partnerId === null && reviewFold.folded)}
                    language={language}
                    openObjective={(objective) => openObjective?.(objective.id, objective.commodoreId)}
                  />
                  {partnerId === null
                    ? <AdmiralConversationBody language={language} directAsks={directAsks} composerOnly={quick} onSent={onSent} />
                    : taskforceId !== null
                      ? <CompanionTaskforceBody key={taskforceId} taskforceId={taskforceId} request={behind?.request} language={language} navigation={links} />
                      : <CompanionCommodoreBody key={partnerId} commodoreId={partnerId} openSingleReview={behind?.fromQuestion === true} language={language} navigation={links} />}
                  {goal !== null ? <GoalComposer key={goal} commodoreId={goal} server={server} onClose={leaveGoal} /> : null}
                </>
              ) : reconnecting ? (
                <p className="companion-chat-empty" role="status" data-companion-admiral-state="reconnecting">
                  {t("admiral.conversation.reconnecting")}
                </p>
              ) : settings.loadStatus === "pending" ? (
                <p className="companion-chat-empty" role="status">
                  {t("admiral.rail.loadingMore")}
                </p>
              ) : (
                <section className="companion-chat-empty" role="status" data-companion-admiral-state="unsupported">
                  <p className="companion-chat-empty-title">
                    {language === "ko"
                      ? "이 서버에서는 제독을 사용할 수 없습니다"
                      : "Admiral is unavailable on this server"}
                  </p>
                  <p className="companion-chat-empty-body">
                    {language === "ko"
                      ? "이 서버를 최신 버전으로 업데이트한 뒤 다시 이용해 주세요."
                      : "Update this server to the latest version to use Admiral."}
                  </p>
                  <button type="button" className="companion-chat-action-btn" onClick={() => quick ? onTalk({ type: "flow" }) : openWholeCommandBoard()}>
                    {language === "ko" ? "플로우 열기" : "Open Flow"}
                  </button>
                </section>
              )}
            </div>
            </ConversationDockHost.Provider>
            {commander ? (
              <div className="conversation-body is-surface companion-commander-layer">
                <CompanionCommanderBody
                  key={commander.objectiveId}
                  objectiveId={commander.objectiveId}
                  language={language === "ko" ? "ko" : "en"}
                  narrow={isDrawerViewport}
                  onGone={returnToOrigin}
                />
              </div>
            ) : null}
          </ContextRailHost>
        </div>
        <BehindConversationContext.Provider value={commander !== null}>
        <div className="companion-side-panel" data-behind-commander={commander ? true : undefined} inert={commander !== null || undefined}>
          {!enabled || !snap.installed || quick ? null : partnerId === null
            ? <AdmiralActivityPanel language={language} />
            : taskforceId !== null
              ? <TaskforceActivityPanel id={taskforceId} language={language} />
              : <CommodoreObjectivePanel commodoreId={partnerId} theaterId={null} language={language} />}
        </div>
        {(flowScene.drawn || flowKept.current) && flowHost
          ? createPortal(<CompanionFlow navigation={flow} shown={visible && flowOpen} onLeave={leaveCommandBoard} />, flowHost)
          : null}
        </BehindConversationContext.Provider>
        {commander ? <CommanderObjectivePanel key={commander.objectiveId} objectiveId={commander.objectiveId} commodoreId={commander.commodoreId} language={language === "ko" ? "ko" : "en"} /> : null}
      </CommodorePanelHostContext.Provider>
    </AdmiralNavigationContext.Provider>
    </InPlaceNavigationContext.Provider>
  );
}

/** 퀵 입력은 담긴 만큼만 자란다. 창이나 껍데기가 맞출 높이를 알린다. */
export function useQuickHeight(element: HTMLElement | null, onHeight: ((height: number) => void) | undefined): void {
  useLayoutEffect(() => {
    if (!element || !onHeight || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => onHeight(Math.ceil(element.offsetHeight));
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    measure();
    return () => sizes.disconnect();
  }, [element, onHeight]);
}

export function CompanionAdmiralChat({ onQuickHeight, ...props }: CompanionAdmiralChatProps) {
  const settings = useGlobalSettingsStore();
  const enabled = settings.state?.experiments.admiral === true;
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const [flowEl, setFlowEl] = useState<HTMLDivElement | null>(null);
  // 플로우가 앞에 선 동안 대화는 같은 자리에 남되 그려지거나 초점을 받지 않는다.
  const chatForm = props.talk.form === "chat";
  const flowScene = useFlowScene(useCommandBoardOpen() && chatForm, chatForm, stageEl);
  const flowOpen = flowScene.scene === "flow" && chatForm;
  const snap = useAdmiralSnapshot();
  const [wayBack, setWayBack] = useState<WayBack | null>(null);
  useQuickHeight(stageEl, props.talk.form === "quick" ? onQuickHeight : undefined);

  const quickRoot = useContext(WindowChatContext)?.quickRoot;
  const content = (
    <>
    <div
      ref={setStageEl}
      inert={flowOpen || undefined}
      data-behind-flow={flowOpen || undefined}
      className={`conversation-stage companion-admiral-stage${enabled ? " has-side-panel" : ""}`}
      data-form={props.talk.form}
    >
      <ConversationDockHost.Provider value={stageEl}>
        <CompanionAdmiralStageContent {...props} enabled={enabled} stage={stageEl} flowHost={flowEl} flowScene={flowScene} onWayBack={setWayBack} />
      </ConversationDockHost.Provider>
    </div>
    <div ref={setFlowEl} className="companion-flow-host" />
    {props.visible && flowOpen && (!enabled || !snap.installed) ? (
      <button type="button" className="companion-flow-close companion-chat-action-btn" onClick={leaveCommandBoard}>
        {props.language === "ko" ? "닫기" : "Close"}
      </button>
    ) : null}
    {chatForm && enabled && snap.installed && wayBack ? (
      <CompanionFlowAdmiral
        language={props.language}
        admiralFace={readAdmiralFace(snap)}
        partnerName={wayBack.name}
        shown={props.visible && flowOpen}
        moving={flowScene.moving}
        onBack={wayBack.go}
      />
    ) : null}
    </>
  );
  // 퀵 입력과 플로우는 같은 대화의 일부다. 퀵 입력은 투명한 창의 카드에 직접 놓아 실제 높이를 잰다.
  if (props.talk.form === "quick" && quickRoot) return createPortal(content, quickRoot);
  return content;
}
