import type { ChatDestination } from "./console-chat.js";
import { selectAdmiral } from "../../../../features/workbench/client/conversation/show-console-chat.js";
import { openCommanderConversation } from "../../../../features/objectives/client/commanders/commander-navigation.js";
import { CommodoreChatLinks } from "../../../../features/execution/client/agent/link-open.js";
import { CommodoreConversationBody } from "../../../../features/commodore/client/commodore-conversation.js";
import { publishBrowserPluginAttach } from "../../../../features/browser/client/browser-engine.js";
import { readAdmiralDraft } from "../../../../features/admiral/client/admiral-draft.js";
import { useAdmiralDesktop } from "../../../../features/admiral/client/admiral-desktop.js";
import { attachToCommodoreComposer } from "../../../../features/commodore/client/commodore-inbox-section.js";
import { browserServices } from "../../../../features/execution/client/agent/index.js";
import { useSlotValue } from "../runtime/screen-context.js";
import { ConversationLinkBand } from "../chrome/components/conversation-link-band.js";
import { wasConversationRestored } from "../integration/conversation-place.js";
import { taskforceRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { FleetAvatarScope, findFleetObjective, fleetTaskforces } from "../integration/fleet-read.js";
import { MachineScope, useMachine } from "../runtime/machine-scope.js";
import type { ScreenWindowHost } from "../../../../slots/index.js";
import { DeskContext } from "./console-desk-context.js";
import { WindowChatContext } from "./window-chat-context.js";
import { openObjectiveDetail } from "../../../../features/objectives/client/unified-detail-nav.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import { admiralContextSession } from "../../../../features/admiral/client/admiral-context-rail.js";
import { AdmiralConversationBody } from "../../../../features/admiral/client/admiral-conversation.js";
import {
  AdmiralNavigationContext,
  type AdmiralNavigationOverrides,
} from "../../../../features/admiral/client/admiral-nav-context.js";
import {
  ADMIRAL_SURFACE_ID,
  acknowledgeAdmiral,
  closeAdmiralRailDrawer,
  enterAdmiralPlanning, focusAdmiralComposer,
  hasVisibleAdmiralTranscript,
  isAdmiralRailVisible,
  loadAdmiralState,
  openAdmiralDelegationInRail,
  readAdmiralSnapshot,
  setAdmiralRailOpen,
  toggleAdmiralRail,
  useAdmiralSettled
} from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { useAdmiralDrawerMode } from "../../../../features/admiral/client/admiral-panel-layout.js";
import { commodoreContextSession } from "../../../../features/commodore/client/commodore-context.js";
import { COMMODORE_SURFACE_ID, openCommodoreConversation, readCommodoreConversationParams } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { CommanderObjectivePanel } from "../../../../features/commodore/client/commodore-objective-panel.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../../../features/commodore/client/commodore-panel-host.js";
import { useCommodoreView, useCommodoreName } from "../../../../features/commodore/client/commodore-state.js";
import { useTaskforceContextSessions } from "../../../../features/commodore/client/commodore-context-rail.js";
import { OwnerPanel } from "../../../../features/workbench/client/conversation/owner-panel.js";
import { useOutCommodores } from "../../../../features/workbench/client/sidebar/commodore-desktop.js";
import { TASKFORCE_SURFACE_ID, openTaskforce } from "../../../../features/commodore/client/taskforce/nav.js";
import { cameFromFleetFeed, FLEET_FEED_SURFACE_ID, forgetFleetFeedOrigin, leaveFleetFeedFor, openFleetFeed, useFleetFeedOrigin } from "../../../../features/fleet-feed/client/nav.js";
import type { FleetFeedTarget } from "../../../../features/fleet-feed/shared/call.js";
import { FleetFeedSurfaceBody } from "../../../../features/fleet-feed/client/surface.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { ContextRailHost, UNIFIED_CONTEXT_KEY, peakSessionOf } from "../../../../features/workbench/client/conversation/context-rail/rail.js";
import { ConversationDockHost } from "../../../../features/workbench/client/conversation/conversation-dock-height.js";
import type { ContextRailScope, ContextRailSession } from "../../../../features/workbench/shared/context-rail.js";
import { closeCommandBoard, isCommandBoardDirect, isCommandBoardOpen, leaveCommandBoard, openCommandBoard, openWholeCommandBoard, resumeCommandBoard, useCommandBoardOpen } from "../../../../features/flow/client/command-board-store.js";
import { GoalComposer } from "../../../../features/flow/client/command-board.js";
import { BehindConversationContext, InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workbench/client/conversation/in-place-navigation.js";
import type { FlowNavigation } from "../../../../features/flow/client/flow-navigation.js";
import { useStartResume } from "../../../../features/onboarding/client/start/start-onboarding.js";
import { ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY } from "../runtime/screen-storage.js";
import type { ServerStore } from "../runtime/server-store.js";
import { FreshCommanderBody, useCommanderSession, useCompanionCommander } from "./companion-commander.js";
import { TaskforceSurfaceBody } from "../../../../features/commodore/client/taskforce/taskforce.js";
import {
  CompanionNoticeCards,
  useApprovalOwners
} from "./companion-notice-cards.js";
import { CompanionFlow, CompanionFlowAdmiral, useFlowScene, type FlowSceneState } from "./companion-flow.js";
import { commanderKey, CompanionPartnerHeader } from "./companion-partner-header.js";
import { useAfterComposition, useCompanionPartners, useFleetFeedPartner } from "./companion-partners.js";
import { companionChatSignals } from "./companion-chat-target.js";
import { CompanionQuickBubbles, CompanionQuickWords } from "./companion-quick-words.js";
import { useAdmiralNotices } from "./admiral-notices.js";
import "../../../../features/admiral/client/admiral.css";
import "./companion-chat.css";

const ADMIRAL_RAIL_SCOPE: ContextRailScope = {
  kind: "surface",
  surfaceId: ADMIRAL_SURFACE_ID,
  params: {},
};

const FLEET_FEED_RAIL_SCOPE: ContextRailScope = { kind: "surface", surfaceId: FLEET_FEED_SURFACE_ID, params: {} };

export interface CompanionFlowRequestInput {
  readonly nonce: number;
  readonly action?: "open" | "leave";
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly taskforceId?: string;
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
  /** 제독이 사는 함대의 대표. */
  readonly server: ServerStore;
  /** 연 대화가 사는 머신. */
  readonly conversation: ServerStore | null;
  /** 별도 창의 테마. 주어지면 말풍선이 서버 설정이 아닌 이 창의 테마를 따른다. */
  readonly theme?: "dark" | "light" | undefined;
  /** 퀵 입력 카드 기준으로 제독이 서 있는 쪽. 말풍선 정렬과 꼬리 방향에 쓴다. */
  readonly admiralSide?: "left" | "right" | "center" | undefined;
  /** 퀵 입력이 닫히는 중인가. 말풍선이 함께 부드럽게 물러난다. */
  readonly quickClosing?: boolean | undefined;
}

/** 몇 장 안에 입력칸이 서지 않으면 초점을 옮기지 않는다. */
const COMPOSER_FRAMES = 30;
/** 쓰던 입력, 펼친 메뉴, 대화 상자, 질문 카드. 새 상대 입력창이 초점을 빼앗지 않는다. */
const PARTNER_FOCUS_KEEP = 'input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], .commodore-decision-shell';
const PARTNER_COMPOSER_HOST = ":is(.objectives-commodore-foot, .taskforce-foot, .group-chat-dock, .group-standin-dock)";

/** 새 상대의 입력창이 서면 초점을 준다. 손가락으로 쓰는 화면에서는 자판을 띄우지 않는다. */
export function focusPartnerComposer(stage: HTMLElement | null, commander = false): () => void {
  if (!stage || window.matchMedia?.("(hover: none)").matches) return () => undefined;
  let frame = 0;
  let left = COMPOSER_FRAMES;
  const look = (): void => {
    const doc = stage.ownerDocument;
    if (doc.querySelector('[aria-modal="true"]:not([hidden]):not([inert])')) return;
    const active = doc.activeElement;
    // 닫히며 inert가 된 목록(상대 찾기 등)에 남은 초점은 첫 프레임에 아직 activeElement일 수 있다.
    if (active instanceof HTMLElement && !active.closest("[inert], [hidden]") && active.closest(PARTNER_FOCUS_KEEP)) {
      const inStageComposer = stage.contains(active)
        && active.closest(PARTNER_COMPOSER_HOST) !== null
        && !active.closest(".commodore-decision-shell");
      if (!inStageComposer) return;
    }
    const field = stage.querySelector<HTMLElement>(commander
      ? '.companion-commander-layer :is(.group-chat-dock, .group-standin-dock) :is([contenteditable="true"], textarea)'
      : ':is(.objectives-commodore-foot, .taskforce-foot) :is([contenteditable="true"], textarea)');
    if (field && !field.closest("[inert], [hidden]")) {
      field.focus({ preventScroll: true });
      if (doc.activeElement === field) return;
    }
    if (--left > 0) frame = requestAnimationFrame(look);
  };
  frame = requestAnimationFrame(look);
  return () => cancelAnimationFrame(frame);
}

export function readAdmiralFace({ state }: ReturnType<typeof useAdmiralSettled>): AdmiralAvatarProps {
  return {
    state: state?.star.state ?? "idle",
    activity: state?.run.step ?? null,
    attentionTone: state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn",
  };
}

/** 창마다 마지막으로 따른 플로우 요청의 번호. */
const followedRequests = new WeakMap<ScreenWindowHost, number>();
/** 창마다 마지막으로 따른 말의 번호. 가운데 칸을 접었다 펴면 대화가 새로 서는데, 지난 말을 다시 따르면 플로우가 뒤에서 열린다. */
const followedTalks = new WeakMap<ScreenWindowHost, number>();
/** 창(페이지 안의 채팅이면 함대)이 마지막으로 입력창에 초점을 준 요청. 끊긴 머신의 카드에 다녀오면 채팅이 새로 서므로 밖에 둔다. */
const composedRequests = new WeakMap<object, number>();

/** 플로우에서 돌아갈 대화. */
interface WayBack { readonly name: string; readonly go: () => void }

/** 마지막으로 따른 「옆 패널을 펴라」. 다른 함대로 가면 화면이 새로 서므로 화면 밖에 둔다. */
let heardSidePanel = 0;
const SIDE_PANEL_SETTLE_MS = 600;

function CompanionAdmiralStageContent({
  destination,
  language,
  enabled,
  settingsLoad,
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
}: Omit<CompanionAdmiralChatProps, "onQuickHeight"> & { readonly enabled: boolean; readonly settingsLoad: ReturnType<typeof useGlobalSettingsStore>["loadStatus"]; readonly stage: HTMLElement | null; readonly flowHost: HTMLElement | null; readonly flowScene: FlowSceneState; readonly onWayBack: (back: WayBack) => void }) {
  const { askNonce, planNonce, composerNonce, notice } = companionChatSignals(talk);
  const quick = talk.form === "quick";
  /** 퀵 입력에서 골라 펼친 보고. 채팅에서는 활동 패널이 보인다. */
  const [reportId, setReportId] = useState<string | null>(null);
  const onNoticeShown = useCallback(() => onTalk({ type: "shown" }), [onTalk]);
  const onSent = useCallback(() => onTalk({ type: "sent" }), [onTalk]);
  const snap = useAdmiralSettled();
  const t = getAdmiralT(language);
  /** 지금 상대가 사는 머신. */
  const machine = useMachine();
  const reconnecting = useSlotValue(server.connection.status) === "reconnecting" && settingsLoad !== "ready";
  const { isDrawer: stageDrawer, dockStageWidth, areaWidth } = useAdmiralDrawerMode();
  const seat = usePanelSeat(isAdmiralRailVisible(snap, stageDrawer), stageDrawer);
  const isDrawerViewport = stageDrawer;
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
  /** 지휘관 뒤에 남은 본문은 앞의 지휘관과 다른 머신일 수 있다. */
  const surfaceMachine = surface?.server ?? machine;
  const selected = surface?.surfaceId === COMMODORE_SURFACE_ID ? readCommodoreConversationParams(surface.params) : null;
  const readOnly = selected?.readOnly === true;
  const taskforceId = surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof params?.taskforceId === "string" ? params.taskforceId : null;
  const commodoreId = selected?.commodoreId ?? null;
  const fleetFeed = surface?.surfaceId === FLEET_FEED_SURFACE_ID;
  const partnerId = taskforceId ?? commodoreId ?? (fleetFeed ? FLEET_FEED_SURFACE_ID : null);
  const people = useCompanionPartners();
  const feedPartner = useFleetFeedPartner(language);
  const partners = useMemo(() => feedPartner ? [feedPartner, ...people] : people, [feedPartner, people]);
  const partner = partners.find(({ id }) => id === partnerId);
  const [flowReturn, setFlowReturn] = useState<{ readonly objectiveId: string; readonly direct: boolean } | null>(null);
  if (flowReturn && flowReturn.objectiveId !== commanderId) setFlowReturn(null);
  const { approvals, answered, directAsks, reviews, reviewFold, launches, noticeFocus, setNoticeFocus } = useAdmiralNotices({
    enabled, talk, onShown: onNoticeShown,
    // 끝난 일을 읽고 바로 이어서 말할 수 있다. 채팅에서는 활동 패널이 보인다.
    onReport: (id) => {
      if (quick) {
        setReportId(id);
        stage?.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]')?.focus({ preventScroll: true });
      } else openAdmiralDelegationInRail(id);
    },
  });
  const cancelFocus = useRef<() => void>(() => undefined);
  useEffect(() => () => cancelFocus.current(), []);
  const turnTo = useCallback((id: string | null, fromQuestion = false): void => {
    cancelFocus.current();
    closeCommandBoard();
    if (!id) selectAdmiral();
    else if (id === FLEET_FEED_SURFACE_ID) openFleetFeed();
    else if (partners.some((candidate) => candidate.id === id && candidate.members)) openTaskforce(id);
    else openCommodoreConversation(id, { openSingleReview: fromQuestion });
    setNoticeFocus(null);
    cancelFocus.current = focusPartnerComposer(stage);
  }, [partners, stage]);
  const flowOpen = flowScene.scene === "flow" && chatForm;
  // 다른 함대로 가면 대화창이 새로 선다. 창에 남아 있는 지난 요청을 다시 따르지 않는다.
  const windowChat = useContext(WindowChatContext);
  const windowHost = windowChat?.host;
  const deskActive = useContext(DeskContext) !== null;
  const heardFlow = useRef(windowHost ? followedTalks.get(windowHost) ?? 0 : talk.selectionNonce);
  const hearTalk = (): void => {
    heardFlow.current = talk.selectionNonce;
    if (windowHost) followedTalks.set(windowHost, talk.selectionNonce);
  };
  const handledFlowReq = useRef(windowHost ? followedRequests.get(windowHost) ?? 0 : 0);
  useLayoutEffect(() => {
    if (flowRequest && flowRequest.nonce !== handledFlowReq.current) {
      if (flowRequest.action === "leave") {
        handledFlowReq.current = flowRequest.nonce;
        if (windowHost) followedRequests.set(windowHost, flowRequest.nonce);
        hearTalk();
        leaveCommandBoard();
        return;
      }
      if (chatForm) {
        handledFlowReq.current = flowRequest.nonce;
        if (windowHost) followedRequests.set(windowHost, flowRequest.nonce);
        hearTalk();
        if (flowRequest.whole) {
          openWholeCommandBoard({ direct: flowRequest.direct !== false, force: true });
          return;
        }
        if (flowRequest.taskforceId) {
          const members = fleetTaskforces.get().find(({ item }) => item.id === flowRequest.taskforceId)?.item.members ?? [];
          openCommandBoard({
            commodoreIds: members,
            ...(flowRequest.searchQuery !== undefined ? { searchQuery: flowRequest.searchQuery } : {}),
            ...(flowRequest.direct !== undefined ? { direct: flowRequest.direct } : {}),
          });
          return;
        }
        openCommandBoard({
          ...(flowRequest.commodoreId !== undefined ? { commodoreId: flowRequest.commodoreId } : {}),
          ...(flowRequest.searchQuery !== undefined ? { searchQuery: flowRequest.searchQuery } : {}),
          ...(flowRequest.clearCommodoreFilter !== undefined ? { clearCommodoreFilter: flowRequest.clearCommodoreFilter } : {}),
          ...(flowRequest.direct !== undefined ? { direct: flowRequest.direct } : {}),
        });
        return;
      }
    }
    if (!chatForm || heardFlow.current === talk.selectionNonce) return;
    hearTalk();
    // 갈래가 플로우를 골랐으면 플로우를, 다른 것을 골랐으면 그것이 보이는 대화를 앞에 둔다.
    // 바탕화면의 가운데 칸에서는 `ConsoleDesk`가 소유자별 필터까지 함께 연다.
    if (!talk.openFlow) closeCommandBoard();
    else if (!(deskActive && windowChat?.desk?.ask?.to === "flow") && !isCommandBoardOpen()) openWholeCommandBoard({ direct: true });
  }, [chatForm, deskActive, flowRequest, talk.openFlow, talk.selectionNonce, windowChat?.desk?.ask?.to, windowHost]);
  const [goal, setGoal] = useState<string | null>(null);
  if (goal !== null && !chatting) setGoal(null);
  const flightRef = useRef<((source: Element | null) => void) | null>(null);
  const afterComposition = useAfterComposition(stage);
  const openCommander = useCallback((objectiveId: string, owner?: string | null): void => {
    afterComposition(() => {
      if (isCommandBoardOpen()) {
        setFlowReturn({ objectiveId, direct: isCommandBoardDirect() });
        closeCommandBoard();
      } else if (commanderId !== objectiveId) flightRef.current?.(null);
      openCommanderConversation(owner ?? "", objectiveId);
    });
  }, [afterComposition, commanderId]);
  // 선택은 창이 접혔거나 월드가 앞에 있어도 서버에 남는다. 채팅을 펼친 뒤 그 본문에만 초점을 준다.
  const target = destination.surface ?? destination.objectiveId;
  const lastTarget = useRef<typeof target>(target);
  const initialFocusDone = useRef(false);
  useLayoutEffect(() => {
    if (!visible) {
      lastTarget.current = target;
      initialFocusDone.current = false;
      return;
    }
    if (!chatting || !stage) return;
    const changed = lastTarget.current !== target;
    const initialFocus = !initialFocusDone.current;
    if (!changed && !initialFocus) return;
    lastTarget.current = target;
    initialFocusDone.current = true;
    if (!target) return;
    if (changed) {
      setGoal(null);
      setNoticeFocus(null);
      if (isCommandBoardOpen()) {
        if (commander) setFlowReturn({ objectiveId: commanderId, direct: isCommandBoardDirect() });
        closeCommandBoard();
      }
    }
    if (!isCommandBoardOpen()) {
      cancelFocus.current();
      if (commander || !readOnly && params?.focusComposer !== false) cancelFocus.current = focusPartnerComposer(stage, commander);
    }
  }, [chatting, commander, commanderId, params, readOnly, stage, target, visible]);
  const returnToAdmiral = useCallback(() => turnTo(null), [turnTo]);
  // 전체 채팅에서 얼굴을 눌러 왔으면 돌아가는 단추가 누르던 말로 데려간다. 다른 상대로 옮기면 그 길은 사라진다.
  const openFromFeed = useCallback((target: FleetFeedTarget): void => {
    if (target.kind === "admiral") { turnTo(null); leaveFleetFeedFor("admiral"); }
    else if (target.kind === "commodore") { turnTo(target.commodoreId); leaveFleetFeedFor(target.commodoreId); }
    else if (target.kind === "crew") { openCommander(target.objectiveId); leaveFleetFeedFor(target.objectiveId); }
  }, [openCommander, turnTo]);
  const talkingTo = commanderId ?? partnerId ?? "admiral";
  useFleetFeedOrigin();
  const backToFeed = chatting && cameFromFleetFeed(talkingTo);
  useEffect(() => {
    if (chatting && !fleetFeed && !cameFromFleetFeed(talkingTo)) forgetFleetFeedOrigin();
  }, [chatting, fleetFeed, talkingTo]);
  const returnToFlow = useCallback(() => {
    if (!flowReturn) return;
    cancelFocus.current();
    resumeCommandBoard(flowReturn.direct);
    selectAdmiral();
  }, [flowReturn]);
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

  useLayoutEffect(() => {
    closeAdmiralRailDrawer();
    return closeAdmiralRailDrawer;
  }, [enabled]);

  // 첫 줄을 보내거나 하던 입안을 고르면 채팅으로 넘어가지 않고 제독이 선 자리에서 잇는다.
  const admiralName = t("admiral.name");
  const planNavigation = useMemo<AdmiralNavigationOverrides>(() => ({
    ...links,
    openPlanning: () => onTalk({ type: "planning", on: true }),
    activityPanel: seat,
  }), [links, onTalk, seat]);

  const planned = useRef(0);
  const ready = visible && enabled && snap.installed;
  useEffect(() => {
    if (!ready || !planNonce || planNonce === planned.current) return undefined;
    let cancelled = false;
    // 닫혀 있던 동안 입안이 생겼거나 끝났을 수 있어 새로 읽은 뒤에 고른다.
    void loadAdmiralState(language).then(() => {
      if (cancelled) return;
      planned.current = planNonce;
      void enterAdmiralPlanning().then((entered) => {
        if (!cancelled && entered && readAdmiralSnapshot().state?.planning) onTalk({ type: "planning", on: true });
      });
    });
    return () => { cancelled = true; };
  }, [language, onTalk, planNonce, ready]);

  // 한 번 따른 요청은 채팅이 다른 화면 뒤에서 다시 나와도 되풀이하지 않는다. 되풀이하면 새로 고른 상대 대신 제독이 열린다.
  const composerOwner = windowHost ?? server;
  const quickFocusedRef = useRef(0);
  useEffect(() => {
    if (!ready) return undefined;
    if (quick) {
      const quickDoc = stage?.ownerDocument ?? document;
      if (composerNonce) {
        if (!stage || quickFocusedRef.current === composerNonce) return undefined;
        const quickWin = quickDoc.defaultView ?? window;
        let frame = 0;
        let left = COMPOSER_FRAMES;
        const look = (): void => {
          const field = stage.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]');
          if (field && !field.closest("[inert], [hidden]")) {
            field.focus({ preventScroll: true });
            if (quickDoc.activeElement === field) {
              quickFocusedRef.current = composerNonce;
              return;
            }
          }
          if ((left -= 1) > 0) frame = quickWin.requestAnimationFrame(look);
        };
        look();
        return () => quickWin.cancelAnimationFrame(frame);
      }
      if (!planNonce && quickDoc.activeElement?.matches('[data-testid="admiral-composer-input"]')) {
        (quickDoc.activeElement as HTMLElement).blur();
      }
      return undefined;
    }
    // 새로고침 전에 따른 요청은 창에 남아 있다. 되살린 대화를 제독으로 덮지 않는다.
    if (composerNonce && wasConversationRestored() && !composedRequests.has(composerOwner)) composedRequests.set(composerOwner, composerNonce);
    if (composerNonce) {
      if (composedRequests.get(composerOwner) === composerNonce) return undefined;
      composedRequests.set(composerOwner, composerNonce);
      focusAdmiralComposer();
    }
    // 입력창은 전에 초점을 받은 적이 있으면 뜨면서 다시 초점을 갖는다. 소식으로 고른 카드에서 빼앗지 않게 한다.
    else if (!planNonce && document.activeElement?.matches('[data-testid="admiral-composer-input"]')) {
      (document.activeElement as HTMLElement).blur();
    }
    return undefined;
  }, [askNonce, composerNonce, composerOwner, planNonce, quick, ready, stage]);

  useEffect(() => {
    if (!ready || !composerNonce || !askNonce) return undefined;
    const ownerDoc = stage?.ownerDocument ?? document;
    // 말을 걸려고 열어도 기다리던 질문은 펼쳐지며 초점을 갖는다. 그때 한 번만 입력창으로 돌려준다.
    const done = new AbortController();
    const listen = { capture: true, signal: done.signal };
    ownerDoc.addEventListener("focusin", (event) => {
      const target = event.target as Element | null;
      if (!target || typeof target.matches !== "function" || !target.matches('[data-testid="admiral-decision-card"]')) return;
      done.abort();
      if (quick) stage?.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]')?.focus({ preventScroll: true });
      else focusAdmiralComposer();
    }, listen);
    // 사람이 직접 옮긴 초점은 되돌리지 않는다.
    ownerDoc.addEventListener("pointerdown", () => done.abort(), listen);
    ownerDoc.addEventListener("keydown", (event) => { if (event.key === "Tab") done.abort(); }, listen);
    return () => done.abort();
  }, [askNonce, composerNonce, quick, ready, stage]);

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
  const nobodyOut = !useAdmiralDesktop().isOut && useOutCommodores().length === 0;
  /** 퀵 입력에서 Tab으로 단추 사이를 다니는 중이다. */
  const walking = useRef(false);
  /**
   * 바탕화면에 아무도 나와 있지 않으면 빈 퀵 입력에서 Tab이 전체 채팅으로 데려간다. 추천 목록이 떠 있거나 한글을 조합하는 동안에는 입력칸의 것이고,
   * 콘솔 창이 떠 있으면 거기 가운데 화면이 있다. Shift+Tab으로 단추에 간 사람에게는 하던 대로 다음 단추로 간다. 첨부와 모델에 그렇게 닿는다.
   */
  const tabToFeed = (event: KeyboardEvent<HTMLElement>): void => {
    if (!quick) return;
    const walked = walking.current;
    const field = (event.target as Element).closest('[data-testid="admiral-composer-input"]');
    walking.current = event.key === "Shift" ? walked : event.key === "Tab" && (walked || event.shiftKey || !field);
    const desk = windowHost?.desk;
    if (!desk || !nobodyOut || !field || walking.current || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229 || field.getAttribute("aria-expanded") === "true" || (windowChat?.main && !windowChat.desk)) return;
    const draft = readAdmiralDraft();
    const { text, references, report } = draft.read();
    if (text.trim() || references.length > 0 || report || draft.attachments.read().items.length > 0) return;
    event.preventDefault();
    event.stopPropagation();
    desk.open({ feed: true });
  };
  const pickPartner = (id: string | null, byKey: boolean, apply: () => void, fromQuestion: boolean): void => {
    heldEnter.current = byKey;
    afterComposition(() => {
      apply();
      turnTo(id, fromQuestion);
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
  const speaking = useCompanionCommander(commanderId, language === "ko" ? "ko" : "en");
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
    : fleetFeed
    ? FLEET_FEED_RAIL_SCOPE
    : taskforceId === null
      ? { kind: "surface", surfaceId: COMMODORE_SURFACE_ID, params: { commodoreId: partnerId } }
      : { kind: "surface", surfaceId: TASKFORCE_SURFACE_ID, params: { taskforceId } }, [commanderId, destination.memberId, fleetFeed, partnerId, taskforceId]);
  // 다른 상대와 말하는 동안에는 그 사령관이 요청한 승인만 보인다. 검토는 그 대화의 입력창 위에 이미 있다.
  // 나머지는 제독의 줄에서 기다리고, 돌아가는 별이 알린다.
  const approvalOwners = useApprovalOwners(approvals.items);
  const ownApprovals = commodoreId === null ? [] : approvals.items.filter(({ item }) => approvalOwners.get(item.id) === commodoreId);
  const admiralWaiting = launches.length > 0
    || star?.state === "complete"
    || approvals.items.length > ownApprovals.length
    || reviews.items.some(({ item }) => item.commodoreId !== commodoreId)
    || star?.state === "attention" && (star.attentionCount ?? 0) > directAsks.items.length;
  // 바탕화면에서 발밑의 칩을 눌렀다. 그 주인의 대화가 서면 옆 패널을 편다.
  const openSidePanel = windowChat?.openSidePanel ?? null;
  const sidePanelOwnerId = taskforceId !== null ? taskforceRowId(taskforceId) : commodoreId;
  const sidePanelReady = chatting && !commander && dockStageWidth > 0 && openSidePanel !== null && openSidePanel.commodoreId === sidePanelOwnerId;
  useEffect(() => {
    if (!sidePanelReady || heardSidePanel === openSidePanel.seq) return undefined;
    setAdmiralRailOpen(true, isDrawerViewport);
    // 다른 함대로 가면 이 화면이 몇 번 새로 서며 서랍을 닫는다. 자리를 잡을 때까지는 새로 선 화면이 다시 편다.
    const settle = window.setTimeout(() => { heardSidePanel = openSidePanel.seq; }, SIDE_PANEL_SETTLE_MS);
    return () => window.clearTimeout(settle);
  }, [isDrawerViewport, openSidePanel, sidePanelReady]);
  const setDeskWorking = useContext(DeskContext)?.setWorking;
  const showsWork = visible && chatting && !flowOpen && seat.open;
  useLayoutEffect(() => {
    if (quick || !setDeskWorking) return undefined;
    setDeskWorking(showsWork);
    return () => setDeskWorking(false);
  }, [quick, setDeskWorking, showsWork]);
  const ownerId = commander
    ? speaking?.commodoreId ?? (typeof destination.surface?.params.commodoreId === "string" ? destination.surface.params.commodoreId : undefined)
    : partnerId ?? undefined;
  // 분리된 브라우저가 보내는 사진과 주석은 현재 보이는 대화의 입력칸으로만 보낸다.
  useLayoutEffect(() => {
    // 전체 채팅은 받는 사람마다 머신이 달라 그림을 받지 않는다.
    if (!visible || !chatting || flowOpen || goal !== null || (!commanderId && (readOnly || fleetFeed)) || (commanderId && findFleetObjective(commanderId)?.item.archived)) return;
    return publishBrowserPluginAttach((files) => {
      if (commanderId) browserServices.pushComposerInbox(destination.memberId ?? commanderId, { files }, machine);
      else if (partnerId) attachToCommodoreComposer(partnerId, files, machine);
      else readAdmiralDraft().attachments.add(files, (file) => file.name);
    });
  }, [chatting, commanderId, destination.memberId, fleetFeed, flowOpen, goal, machine, partnerId, readOnly, visible]);

  const openObjective = links.openObjective;
  const panelHost = useMemo<CommodorePanelHost | null>(() => partnerId === null && commanderId === null ? null : {
    open: seat.open,
    setOpen: seat.setOpen,
    isDrawer: seat.isDrawer,
    dockStageWidth,
    areaWidth,
    // 작전 패널과 같은 폭으로 서서 상대를 바꿔도 대화의 폭이 흔들리지 않는다.
    widthKey: ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY,
    openObjective: (objectiveId, owner = ownerId) => openObjective?.(objectiveId, owner),
    openCommodore: (id) => turnTo(id),
  }, [areaWidth, commanderId, dockStageWidth, openObjective, ownerId, partnerId, seat, turnTo]);

  return (
    <InPlaceNavigationContext.Provider value={here}>
    <AdmiralNavigationContext.Provider value={planNavigation}>
      <CommodorePanelHostContext.Provider value={panelHost}>
        <div
          className={`companion-chat-body conversation-column companion-admiral${headed ? " has-partner has-avatar-header" : ""}${drawerOpen ? " is-drawer-open" : ""}`}
          onKeyDownCapture={(event) => { holdEnter(event); tabToFeed(event); }}
        >
          <div
            className="companion-chat-handle"
            inert={drawerOpen || undefined}
            aria-hidden={drawerOpen || undefined}
          />
          {headed ? (
            <div className="companion-partner-slot" inert={drawerOpen || undefined} aria-hidden={drawerOpen || undefined}>
              <FleetAvatarScope><CompanionPartnerHeader
                language={language}
                partnerId={commanderId !== null ? commanderKey(commanderId) : partnerId}
                partners={partners}
                commander={speaking}
                backToFlow={flowReturn !== null}
                backToFeed={backToFeed}
                flightRef={flightRef}
                session={commanderSession ?? session}
                memberSessions={taskforceId === null && !fleetFeed || commander ? undefined : memberSessions}
                admiralFace={admiralFace}
                admiralWaiting={admiralWaiting}
                onPick={pickPartner}
                onBack={goBack}
              /></FleetAvatarScope>
            </div>
          ) : null}
          {chatting && headed ? <ConversationLinkBand machine={machine} /> : null}
          {chatting && !flowOpen ? destination.tools : null}
          {/* 월드에 가려진 레일이 남아 있으면 같은 카드 상태를 읽어, 월드 대화 패널에서 연 카드를 닫아 버린다. */}
          <ContextRailHost
            scope={partnerRail}
            headerSessionId={headed && !commander ? session.id : undefined}
            hidden={!visible || !enabled || !snap.installed}
          >
            <ConversationDockHost.Provider value={commander ? null : stage}>
            <MachineScope machine={surfaceMachine}>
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
                    ? <AdmiralConversationBody language={language} directAsks={directAsks} composerOnly={quick} onSent={onSent} />
                    : fleetFeed
                      ? <FleetFeedSurfaceBody language={language === "ko" ? "ko" : "en"} open={openFromFeed} />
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
                  {goal !== null ? <GoalComposer key={goal} commodoreId={goal} onClose={leaveGoal} /> : null}
                </>
              ) : reconnecting ? (
                <p className="companion-chat-empty" role="status" data-companion-admiral-state="reconnecting">
                  {t("admiral.conversation.reconnecting")}
                </p>
              ) : settingsLoad === "pending" ? (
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
            </MachineScope>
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
          <MachineScope machine={surfaceMachine}>
            {!enabled || !snap.installed || quick || readOnly ? null
              : <OwnerPanel owner={{ commodoreId, taskforceId, fleetFeed }} language={language === "ko" ? "ko" : "en"} />}
          </MachineScope>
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

/** 옆 패널의 여닫힘. 콘솔과 바탕화면이 같은 값을 쓰고 기기가 기억한다. 좁으면 서랍으로 덮는다. */
function usePanelSeat(open: boolean, isDrawer: boolean): Pick<CommodorePanelHost, "open" | "setOpen" | "isDrawer"> & { readonly toggle: () => void } {
  return useMemo(() => ({
    open,
    setOpen: (next) => setAdmiralRailOpen(next, isDrawer),
    toggle: () => toggleAdmiralRail(isDrawer),
    isDrawer,
  }), [isDrawer, open]);
}

/** 퀵 입력은 담긴 만큼만 자란다. 창이나 껍데기가 맞출 높이를 알린다. */
export function useQuickHeight(element: HTMLElement | null, onHeight: ((height: number) => void) | undefined): void {
  useLayoutEffect(() => {
    if (!element || !onHeight) return undefined;
    const doc = element.ownerDocument;
    const ownerWin = doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
    const ResizeObserverCtor = ownerWin?.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    if (typeof ResizeObserverCtor !== "function") return undefined;
    const measure = (): void => onHeight(Math.ceil(element.offsetHeight));
    const sizes = new ResizeObserverCtor(measure);
    sizes.observe(element);
    const links = doc?.head ? [...doc.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')] : [];
    for (const link of links) link.addEventListener("load", measure);
    measure();
    return () => {
      sizes.disconnect();
      for (const link of links) link.removeEventListener("load", measure);
    };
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
  const desk = useContext(DeskContext) !== null;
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
        {/* 가운데 칸은 연 대화의 머신에서 읽는다. 제독의 것은 저마다 대표에서 읽는다. */}
        <MachineScope machine={props.conversation}>
          <CompanionAdmiralStageContent {...props} enabled={enabled} settingsLoad={settings.loadStatus} stage={stageEl} flowHost={flowEl} flowScene={flowScene} onWayBack={setWayBack} />
        </MachineScope>
      </ConversationDockHost.Provider>
    </div>
    <div ref={setFlowEl} className="companion-flow-host" />
    {props.visible && flowOpen && (!enabled || !snap.installed) ? (
      <button type="button" className="companion-flow-close companion-chat-action-btn" onClick={leaveCommandBoard}>
        {props.language === "ko" ? "닫기" : "Close"}
      </button>
    ) : null}
    {/* 바탕화면에는 제독이 이미 곁에 서 있다. 대화로는 목록과 제독이 데려간다. */}
    {chatForm && !desk && enabled && snap.installed && wayBack ? (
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
  if (props.talk.form === "quick") return quickRoot ? createPortal(content, quickRoot) : null;
  return content;
}
