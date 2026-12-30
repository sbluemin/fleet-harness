import type { ChatDestination } from "./console-chat.js";
import { selectAdmiral } from "../../../../features/workbench/client/conversation/show-console-chat.js";
import { openCommanderConversation } from "../../../../features/objectives/client/commanders/commander-navigation.js";
import { CommodoreChatLinks } from "../../../../features/execution/client/agent/link-open.js";
import { CommodoreConversationBody } from "../../../../features/commodore/client/commodore-conversation.js";
import { findAnyObjective } from "../../../../features/objectives/client/objectives-state.js";
import { publishBrowserPluginAttach } from "../../../../features/browser/client/browser-engine.js";
import { readAdmiralDraft } from "../../../../features/admiral/client/admiral-draft.js";
import { attachToCommodoreComposer } from "../../../../features/commodore/client/commodore-inbox-section.js";
import { browserServices } from "../../../../features/execution/client/agent/index.js";
import { useOptionalScreenRuntime, useSlotValue } from "../runtime/screen-context.js";
import { requestServerJump } from "../runtime/server-navigation.js";
import { FleetLeadScope } from "../runtime/fleet-lead-scope.js";
import { getActiveServer } from "../runtime/server-bucket.js";
import { useFleetLead } from "../runtime/fleet-lead.js";
import { standWithCommodore } from "../integration/fleet-machines.js";
import { showLeadAdmiral } from "../integration/fleet-lead-view.js";
import type { ScreenWindowHost } from "../../../../slots/index.js";
import { WindowChatContext } from "./window-chat-context.js";
import { openObjectiveDetail } from "../../../../features/objectives/client/unified-detail-nav.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { AdmiralTalk, AdmiralTalkEvent, AdmiralTalkNotice } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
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
  useAdmiralSettled,
} from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { useAdmiralDrawerMode } from "../../../../features/admiral/client/admiral-panel-layout.js";
import { commodoreContextSession } from "../../../../features/commodore/client/commodore-context.js";
import { COMMODORE_SURFACE_ID, openCommodoreConversation, readCommodoreConversationParams } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { CommanderObjectivePanel, CommodoreObjectivePanel } from "../../../../features/commodore/client/commodore-objective-panel.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../../../features/commodore/client/commodore-panel-host.js";
import { useCommodoreView, useCommodoreName } from "../../../../features/commodore/client/commodore-state.js";
import { useTaskforceContextSessions } from "../../../../features/commodore/client/commodore-context-rail.js";
import { TaskforceActivityPanel } from "../../../../features/commodore/client/taskforce/taskforce-activity-panel.js";
import { TASKFORCE_SURFACE_ID, openTaskforce } from "../../../../features/commodore/client/taskforce/nav.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { ContextRailHost, UNIFIED_CONTEXT_KEY, peakSessionOf } from "../../../../features/workbench/client/conversation/context-rail/rail.js";
import { ConversationDockHost } from "../../../../features/workbench/client/conversation/conversation-dock-height.js";
import type { ContextRailScope, ContextRailSession } from "../../../../features/workbench/shared/context-rail.js";
import { closeCommandBoard, isCommandBoardDirect, isCommandBoardOpen, leaveCommandBoard, openCommandBoard, openWholeCommandBoard, resumeCommandBoard, takeCarriedCommandBoard, useCommandBoardOpen } from "../../../../features/flow/client/command-board-store.js";
import { GoalComposer } from "../../../../features/flow/client/command-board.js";
import { BehindConversationContext, InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workbench/client/conversation/in-place-navigation.js";
import type { FlowNavigation } from "../../../../features/flow/client/flow-navigation.js";
import { useStartResume } from "../../../../features/onboarding/client/start/start-onboarding.js";
import { ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY } from "../runtime/screen-storage.js";
import type { ServerStore } from "../runtime/server-store.js";
import { FreshCommanderBody, useCommanderSession, useCompanionCommanders } from "./companion-commander.js";
import { TaskforceSurfaceBody } from "../../../../features/commodore/client/taskforce/taskforce.js";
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
import { commanderIdOf, commanderKey, CompanionPartnerHeader } from "./companion-partner-header.js";
import { useAfterComposition, useCompanionPartners } from "./companion-partners.js";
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
  readonly destination: ChatDestination;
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

function readAdmiralFace({ state }: ReturnType<typeof useAdmiralSettled>): AdmiralAvatarProps {
  return {
    state: state?.star.state ?? "idle",
    activity: state?.run.step ?? null,
    attentionTone: state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn",
  };
}

/** 창마다 마지막으로 따른 플로우 요청의 번호. */
const followedRequests = new WeakMap<ScreenWindowHost, number>();

/** 플로우에서 돌아갈 대화. */
interface WayBack { readonly name: string; readonly go: () => void }

function CompanionAdmiralStageContent({
  destination,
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
  const snap = useAdmiralSettled();
  const settings = useGlobalSettingsStore();
  const t = getAdmiralT(language);
  const reconnecting = useSlotValue(server.connection.status) === "reconnecting" && settings.loadStatus !== "ready";
  const { isDrawer: isDrawerViewport, dockStageWidth, areaWidth } = useAdmiralDrawerMode();
  const chatForm = talk.form === "chat";
  const usable = enabled && snap.installed;
  const chatting = usable && chatForm;
  const drawerOpen = enabled && isDrawerViewport && snap.railDrawerOpen;
  const commanderId = chatting ? destination.objectiveId : null;
  const commander = commanderId !== null;
  // 지휘관 뒤의 본문만 그대로 둔다. 돌아갈 상대를 쌓지 않고, 언제나 제독 또는 플로우로 돌아간다.
  const [retained, setRetained] = useState<ChatDestination["surface"]>(null);
  const surface = !chatting ? null : commander ? retained : destination.surface;
  if (!commander && retained !== surface) setRetained(surface);
  const params = surface?.params;
  const selected = surface?.surfaceId === COMMODORE_SURFACE_ID ? readCommodoreConversationParams(surface.params) : null;
  const readOnly = selected?.readOnly === true;
  const taskforceId = surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof params?.taskforceId === "string" ? params.taskforceId : null;
  const commodoreId = selected?.commodoreId ?? null;
  const partnerId = taskforceId ?? commodoreId;
  const partners = useCompanionPartners();
  const partner = partners.find(({ id }) => id === partnerId);
  const [flowReturn, setFlowReturn] = useState<{ readonly objectiveId: string; readonly direct: boolean } | null>(null);
  if (flowReturn && flowReturn.objectiveId !== commanderId) setFlowReturn(null);
  const [noticeFocus, setNoticeFocus] = useState<CompanionNoticeFocus | null>(null);
  const cancelFocus = useRef<() => void>(() => undefined);
  useEffect(() => () => cancelFocus.current(), []);
  const turnTo = useCallback((id: string | null, fromQuestion = false): void => {
    cancelFocus.current();
    closeCommandBoard();
    if (!id) selectAdmiral();
    else if (partners.some((candidate) => candidate.id === id && candidate.members)) openTaskforce(id);
    else {
      standWithCommodore(id);
      openCommodoreConversation(id, { openSingleReview: fromQuestion });
    }
    setNoticeFocus(null);
    cancelFocus.current = focusPartnerComposer(stage);
  }, [partners, stage]);
  const flowOpen = flowScene.scene === "flow" && chatForm;
  const [carried] = useState(takeCarriedCommandBoard);
  const heardFlow = useRef(carried ? talk.selectionNonce : 0);
  // 머신을 옮기면 대화창이 새로 선다. 창에 남아 있는 지난 요청을 다시 따르지 않는다.
  const windowHost = useContext(WindowChatContext)?.host;
  const handledFlowReq = useRef(windowHost ? followedRequests.get(windowHost) ?? 0 : 0);
  useLayoutEffect(() => {
    if (flowRequest && flowRequest.nonce !== handledFlowReq.current) {
      if (flowRequest.action === "leave") {
        handledFlowReq.current = flowRequest.nonce;
        if (windowHost) followedRequests.set(windowHost, flowRequest.nonce);
        heardFlow.current = talk.selectionNonce;
        leaveCommandBoard();
        return;
      }
      if (chatForm) {
        handledFlowReq.current = flowRequest.nonce;
        if (windowHost) followedRequests.set(windowHost, flowRequest.nonce);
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
  }, [chatForm, flowRequest, server, talk.openFlow, talk.selectionNonce, windowHost]);
  const [goal, setGoal] = useState<string | null>(null);
  if (goal !== null && !chatting) setGoal(null);
  const flightRef = useRef<((source: Element | null) => void) | null>(null);
  const afterComposition = useAfterComposition(stage);
  const openCommander = useCallback((objectiveId: string, owner?: string | null): void => {
    afterComposition(() => {
      if (getActiveServer() !== server) return;
      if (owner) standWithCommodore(owner);
      if (getActiveServer() !== server) {
        // 다른 머신의 지휘관이다. 그 머신의 대화창이 서면서 플로우를 비켜 두고 돌아올 자리를 적는다.
        openCommanderConversation(owner ?? "", objectiveId);
        return;
      }
      if (isCommandBoardOpen()) {
        setFlowReturn({ objectiveId, direct: isCommandBoardDirect() });
        closeCommandBoard();
      } else if (commanderId !== objectiveId) flightRef.current?.(null);
      openCommanderConversation(owner ?? "", objectiveId);
    });
  }, [afterComposition, commanderId, server]);
  // 선택은 창이 접혔거나 월드가 앞에 있어도 서버에 남는다. 채팅을 펼친 뒤 그 본문에만 초점을 준다.
  const target = destination.surface ?? destination.objectiveId;
  const lastTarget = useRef<typeof target>(null);
  useLayoutEffect(() => {
    if (!visible) {
      lastTarget.current = target;
      return;
    }
    if (!chatting || lastTarget.current === target) return;
    lastTarget.current = target;
    if (!target) return;
    setGoal(null);
    setNoticeFocus(null);
    if (isCommandBoardOpen()) {
      if (commander) setFlowReturn({ objectiveId: commanderId, direct: isCommandBoardDirect() });
      closeCommandBoard();
    }
    cancelFocus.current();
    if (commander || !readOnly && params?.focusComposer !== false) cancelFocus.current = focusPartnerComposer(stage, commander);
  }, [chatting, commander, params, readOnly, stage, target, visible]);
  const returnToAdmiral = useCallback(() => turnTo(null), [turnTo]);
  const returnToFlow = useCallback(() => {
    if (!flowReturn) return;
    cancelFocus.current();
    resumeCommandBoard(flowReturn.direct);
    selectAdmiral();
  }, [flowReturn]);
  // 제독은 함대에 하나다. 다른 머신의 사령관과 말하다 제독에게 돌아오면 화면도 대표로 옮긴다.
  // 그 머신의 소식과 목표 쓰기는 거기서 마친 뒤에 옮기고, 머신을 직접 골라 서 있을 때는 옮기지 않는다.
  const lead = useFleetLead();
  const away = lead !== null && lead !== server;
  const talkedHere = useRef(false);
  const partnered = Boolean(destination.surface || destination.objectiveId);
  const admiralShown = visible && goal === null && !flowOpen && !notice && !noticeFocus && (quick || chatForm && !partnered);
  useLayoutEffect(() => {
    if (partnered) talkedHere.current = true;
    if (!away || !admiralShown || !quick && !talkedHere.current || isCommandBoardOpen() || getActiveServer() !== server) return;
    showLeadAdmiral();
  }, [admiralShown, away, partnered, quick, server]);
  const here = useMemo<InPlaceNavigation>(() => ({
    openObjective: openCommander,
    openObjectiveDetail,
    openCommodore: turnTo,
    openTaskforce: (id, seq) => {
      closeCommandBoard();
      openTaskforce(id, seq === undefined ? {} : { requestSeq: seq, focusComposer: false });
    },
  }), [openCommander, turnTo]);
  const resumeStart = useStartResume(language === "ko" ? "ko" : "en");
  const links = useMemo<AdmiralNavigationOverrides>(() => ({
    openObjective: openCommander,
    openCommodore: (id, options) => {
      if (options?.objectiveId) openCommander(options.objectiveId, id);
      else openCommodoreConversation(id, options?.askId ? { askId: options.askId } : {});
    },
    openTaskforce: here.openTaskforce,
    createFirstCommodore: resumeStart,
  }), [here, openCommander, resumeStart]);
  const flow = useMemo<FlowNavigation>(() => ({
    ...flowNavigation,
    openObjective: (commodoreId, objectiveId) => openCommander(objectiveId, commodoreId),
    openCommodore: (id) => turnTo(id),
    currentCommodoreId: commander ? null : commodoreId,
    newObjective: enabled ? (id) => {
      if (commander) selectAdmiral();
      closeCommandBoard();
      setGoal(id);
    } : undefined,
  }), [commander, commodoreId, enabled, flowNavigation, openCommander, turnTo]);
  // ⌘B처럼 단추를 거치지 않고 돌아와도 이어서 쓸 수 있다. 새 목표를 쓰러 왔으면 그 입력창이 초점을 갖는다.
  const wasFlow = useRef(flowOpen);
  useEffect(() => {
    const returned = wasFlow.current && !flowOpen && chatting;
    wasFlow.current = flowOpen;
    // 물러난 플로우에 남은 초점은 다음 장에서야 풀린다. 사람이 다른 곳으로 옮긴 초점은 가져오지 않는다.
    const active = document.activeElement;
    if (!returned || goal !== null || active !== null && active !== document.body && !active.closest("[inert]")) return;
    cancelFocus.current();
    cancelFocus.current = focusPartnerComposer(stage, commander);
  }, [chatting, commander, flowOpen, goal, stage]);
  const leaveGoal = useCallback((): void => {
    setGoal(null);
    cancelFocus.current();
    cancelFocus.current = focusPartnerComposer(stage);
  }, [stage]);
  // 제독과 아직 나눈 말이 없는 첫 화면은 가운데 제독이 대신한다. 사령관과의 대화는 비어 있어도 돌아갈 길을 남긴다.
  const headed = chatting && (commander || partnerId !== null || hasVisibleAdmiralTranscript(snap));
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
  const runtime = useOptionalScreenRuntime();
  const planNavigation = useMemo<AdmiralNavigationOverrides>(() => {
    const jump = away && lead && runtime
      ? (commodoreId: string, commanderId: string | null = null) => requestServerJump(runtime.servers, lead, { commodoreId, commanderId })
      : null;
    return {
      ...links,
      // 제독이 말하는 사령관은 대표에 있다. 다른 머신에 서 있으면 대표로 건너가 연다.
      ...(jump ? {
        openObjective: (id, owner) => { if (owner) jump(owner, id); },
        openCommodore: (id, options) => jump(id, options?.objectiveId ?? null),
        openTaskforce: (id) => jump(`taskforce:${id}`),
      } satisfies AdmiralNavigationOverrides : {}),
      openPlanning: () => onTalk({ type: "planning", on: true }),
      welcomeSeat: (avatar) => <WelcomeWaysSeat ways={chatWays} language={language} name={admiralName}>{avatar}</WelcomeWaysSeat>,
    };
  }, [admiralName, away, chatWays, language, lead, links, onTalk, runtime]);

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
    if (visible && enabled && !quick && !flowOpen && !commander && !partnerId && snap.state?.star.state === "complete") void acknowledgeAdmiral();
  }, [enabled, flowOpen, commander, partnerId, quick, snap.state?.star.state, visible]);

  // 제독의 대화에서 보여 줄 것이 생기면(소식, 질문, 보고, 채워 줄 글) 제독에게 돌아가 그 자리를 보인다.
  const calls = [askNonce, planNonce, composerNonce, notice ? talk.selectionNonce : 0, snap.requestedAsk?.nonce,
    snap.requestedReport?.nonce, snap.focusComposerNonce, snap.pendingDraft?.nonce, snap.railOpenRequestNonce];
  const heardCalls = useRef(calls);
  useLayoutEffect(() => {
    // 퀵 입력을 펼치며 사라진 요청은 제독을 새로 부른 것이 아니다.
    const requested = calls.some((nonce, index) => nonce && nonce !== heardCalls.current[index]);
    heardCalls.current = calls;
    if (requested && visible && chatting) selectAdmiral();
  });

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
      returnToFlow();
    });
  };

  const ct = getCommodoreT(language);
  const partnerView = useCommodoreView(commodoreId);
  const partnerName = useCommodoreName(commodoreId ?? "", ct);
  const memberSessions = useTaskforceContextSessions(partner?.members, language === "ko" ? "ko" : "en", turnTo);
  const session: ContextRailSession = partnerId === null
    ? admiralContextSession(admiralName, snap.state?.run.context, language)
    : commodoreId === null
      ? { id: UNIFIED_CONTEXT_KEY, name: partner?.name ?? "", role: "commodore", measure: peakSessionOf(memberSessions).measure, focus: false }
      : commodoreContextSession(commodoreId, partnerName, partnerView?.run?.context, ct);
  const commanders = useCompanionCommanders(commanderId, language === "ko" ? "ko" : "en");
  const speaking = commander ? commanders.find(({ objectiveId }) => objectiveId === commanderId) ?? null : null;
  const commanderSession = useCommanderSession(speaking);
  const star = snap.state?.star;
  const admiralFace = readAdmiralFace(snap);
  const backName = speaking?.title ?? partner?.name ?? admiralName;
  useLayoutEffect(() => {
    onWayBack({ name: backName, go: () => {
      closeCommandBoard();
      cancelFocus.current();
      cancelFocus.current = focusPartnerComposer(stage, commander);
    } });
  }, [backName, commander, onWayBack, stage]);
  const partnerRail = useMemo<ContextRailScope>(() => commanderId !== null
    ? { kind: "objective", objectiveId: commanderId, bodyObjectiveId: destination.memberId ?? commanderId }
    : partnerId === null
    ? ADMIRAL_RAIL_SCOPE
    : taskforceId === null
      ? { kind: "surface", surfaceId: COMMODORE_SURFACE_ID, params: { commodoreId: partnerId } }
      : { kind: "surface", surfaceId: TASKFORCE_SURFACE_ID, params: { taskforceId } }, [commanderId, destination.memberId, partnerId, taskforceId]);
  // 다른 상대와 말하는 동안에는 그 사령관이 요청한 승인만 보인다. 검토는 그 대화의 입력창 위에 이미 있다.
  // 나머지는 제독의 줄에서 기다리고, 돌아가는 별이 알린다.
  const approvalOwners = useApprovalOwners(approvals.items);
  const ownApprovals = commodoreId === null ? [] : approvals.items.filter(({ id }) => approvalOwners.get(id) === commodoreId);
  const admiralWaiting = launches.length > 0
    || star?.state === "complete"
    || (away
      // 다른 머신의 사령관을 보는 동안 그 머신의 승인과 검토는 제독의 줄에 없다.
      ? star?.state === "attention"
      : approvals.items.length > ownApprovals.length
        || reviews.items.some((objective) => objective.commodoreId !== commodoreId)
        || star?.state === "attention" && (star.attentionCount ?? 0) > directAsks.items.length);
  const panelOpen = isAdmiralRailVisible(snap, isDrawerViewport);
  const ownerId = commander
    ? speaking?.commodoreId ?? (typeof destination.surface?.params.commodoreId === "string" ? destination.surface.params.commodoreId : undefined)
    : partnerId ?? undefined;
  // 분리된 브라우저가 보내는 사진과 주석은 현재 보이는 대화의 입력칸으로만 보낸다.
  useLayoutEffect(() => {
    if (!visible || !chatting || flowOpen || goal !== null || (!commanderId && readOnly) || (commanderId && findAnyObjective(commanderId)?.archived)) return;
    return publishBrowserPluginAttach((files) => {
      if (getActiveServer() !== server) return;
      if (commanderId) browserServices.pushComposerInbox(destination.memberId ?? commanderId, { files }, server);
      else if (partnerId) attachToCommodoreComposer(partnerId, files);
      else readAdmiralDraft().attachments.add(files, (file) => file.name);
    });
  }, [chatting, commanderId, destination.memberId, flowOpen, goal, partnerId, readOnly, server, visible]);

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
          />
          {headed ? (
            <div className="companion-partner-slot" inert={drawerOpen || undefined} aria-hidden={drawerOpen || undefined}>
              <CompanionPartnerHeader
                language={language}
                partnerId={commanderId !== null ? commanderKey(commanderId) : partnerId}
                partners={partners}
                commander={speaking}
                commanders={commanders}
                backToFlow={flowReturn !== null}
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
          {chatting && !flowOpen ? destination.tools : null}
          {/* 월드에 가려진 레일이 남아 있으면 같은 카드 상태를 읽어, 월드 대화 패널에서 연 카드를 닫아 버린다. */}
          <ContextRailHost
            scope={partnerRail}
            headerSessionId={headed && !commander ? session.id : undefined}
            hidden={!visible || !enabled || !snap.installed}
          >
            <ConversationDockHost.Provider value={commander ? null : stage}>
            <div className="conversation-body is-surface" data-behind-commander={commander ? true : undefined} inert={commander || undefined}>
              {enabled && snap.installed ? (
                <>
                  {quick ? (
                    <CompanionQuickBubbles
                      reportId={reportId}
                      language={language}
                      theme={theme}
                      side={admiralSide}
                      closing={quickClosing}
                      onSent={onSent}
                    />
                  ) : null}
                  {quick ? <CompanionQuickWords words={talk.words} reportId={reportId} language={language} onSent={onSent} /> : null}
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
                    ? <FleetLeadScope><AdmiralConversationBody language={language} directAsks={directAsks} composerOnly={quick} onSent={onSent} /></FleetLeadScope>
                    : taskforceId !== null
                      ? <TaskforceSurfaceBody key={taskforceId} id={taskforceId} language={language} onOpenObjective={flow.openObjective} />
                      : <CommodoreChatLinks key={partnerId} commodoreId={partnerId} language={language}>
                          <CommodoreConversationBody
                            commodoreId={partnerId}
                            language={language}
                            composerNamed
                            openSingleReview={params?.openSingleReview === true}
                            readOnly={readOnly}
                            startMap={selected?.map ?? null}
                            onBack={() => typeof params?.objectiveId === "string" ? openCommander(params.objectiveId, partnerId) : returnToAdmiral()}
                            onOpenObjective={(id) => openCommander(id, partnerId)}
                            onOpenReportObjective={(id, owner) => openCommander(id, owner ?? partnerId)}
                          />
                        </CommodoreChatLinks>}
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
            {commander ? destination.objectiveBody ?? (
              <div className="conversation-body is-surface companion-commander-layer">
                <FreshCommanderBody
                  key={commanderId}
                  objectiveId={commanderId}
                  language={language === "ko" ? "ko" : "en"}
                  onGone={returnToAdmiral}
                />
              </div>
            ) : null}
          </ContextRailHost>
        </div>
        <BehindConversationContext.Provider value={commander}>
        <div className="companion-side-panel" data-behind-commander={commander ? true : undefined} inert={commander || undefined}>
          {!enabled || !snap.installed || quick || readOnly ? null : partnerId === null
            ? <FleetLeadScope><AdmiralActivityPanel language={language} /></FleetLeadScope>
            : taskforceId !== null
              ? <TaskforceActivityPanel id={taskforceId} language={language} />
              : <CommodoreObjectivePanel commodoreId={partnerId} theaterId={null} language={language} />}
        </div>
        {(flowScene.drawn || flowReturn !== null) && flowHost
          ? createPortal(<CompanionFlow navigation={flow} shown={visible && flowOpen} onLeave={leaveCommandBoard} />, flowHost)
          : null}
        </BehindConversationContext.Provider>
        {commander ? <CommanderObjectivePanel key={commanderId} objectiveId={commanderId} commodoreId={ownerId ?? null} language={language === "ko" ? "ko" : "en"} /> : null}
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
  const snap = useAdmiralSettled();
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
