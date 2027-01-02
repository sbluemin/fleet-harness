import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { admiralContextSession } from "../../../../features/admiral/client/admiral-context-rail.js";
import { AdmiralNavigationContext, type AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { hasVisibleAdmiralTranscript, openAdmiralPlanning, useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { commodoreContextSession } from "../../../../features/commodore/client/commodore-context.js";
import { useTaskforceContextSessions } from "../../../../features/commodore/client/commodore-context-rail.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../../../features/commodore/client/commodore-panel-host.js";
import { useCommodoreName, useCommodoreView } from "../../../../features/commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import { useCommandBoardOpen } from "../../../../features/flow/client/command-board-store.js";
import { FLEET_FEED_SURFACE_ID } from "../../../../features/fleet-feed/client/nav.js";
import type { WorldConversationFrameProps } from "../../../../features/the-world/client/deps.js";
import { ContextRailHost, UNIFIED_CONTEXT_KEY, peakSessionOf } from "../../../../features/workbench/client/conversation/context-rail/rail.js";
import { ConversationDockHost, useConversationStageGeometry } from "../../../../features/workbench/client/conversation/conversation-dock-height.js";
import { InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workbench/client/conversation/in-place-navigation.js";
import { OwnerPanel } from "../../../../features/workbench/client/conversation/owner-panel.js";
import type { ContextRailScope, ContextRailSession } from "../../../../features/workbench/shared/context-rail.js";
import { readAdmiralFace } from "../app/companion-admiral.js";
import { useCommanderSession, useCompanionCommander } from "../app/companion-commander.js";
import {
  CompanionNoticeCards,
  useApprovalOwners,
  useCompanionApprovals,
  useCompanionDirectAsks,
  useCompanionReviews,
} from "../app/companion-notice-cards.js";
import { commanderKey, CompanionPartnerHeader } from "../app/companion-partner-header.js";
import { useAfterComposition, useCompanionPartners, useFleetFeedPartner, useHeldEnter } from "../app/companion-partners.js";
import { useReviewFold } from "../app/companion-review-fold.js";
import { leaveWorldForFlow } from "../app/flow-world-return.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY } from "../runtime/screen-storage.js";
import { FleetAvatarScope } from "./fleet-read.js";
import { homeOfCommodore, taskforceHome } from "./world-fleet.js";
import "../app/companion-chat.css";

interface WorldConversationValue {
  readonly headerSessionId: string | undefined;
  readonly notices: ReactNode;
  readonly directAsks: ReturnType<typeof useCompanionDirectAsks>;
}

const WorldConversationContext = createContext<WorldConversationValue | null>(null);

/** 제독 본문이 그리는, 사령관이 사람에게 바로 물은 질문들. */
export function useWorldDirectAsks(): WorldConversationValue["directAsks"] | undefined {
  return useContext(WorldConversationContext)?.directAsks;
}

/** 월드 서랍의 대화 틀. 콘솔 가운데 칸과 같은 머리와 도구 자리를 그리고, 상대가 바뀌어도 머리는 그대로 남아 얼굴이 이어 움직인다. */
export function WorldConversationFrame(props: WorldConversationFrameProps) {
  const { partner } = props;
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const server = partner.kind === "commodore" ? homeOfCommodore(partner.id) : partner.kind === "taskforce" ? taskforceHome(partner.id) : null;
  return (
    <MachineScope machine={server}>
      <ConversationDockHost.Provider value={stage}>
        <Frame {...props} stage={stage} onStage={setStage} />
      </ConversationDockHost.Provider>
    </MachineScope>
  );
}

function Frame({
  partner, language, tools, close, origin, panelOpen, onPanelOpen,
  onPickAdmiral, onPickCommodore, onPickTaskforce, onPickFeed, onOpenCommodore, onOpenTaskforce, onOpenObjective, onClose, children,
  stage, onStage,
}: WorldConversationFrameProps & { readonly stage: HTMLElement | null; readonly onStage: (stage: HTMLDivElement | null) => void }) {
  const lang: "ko" | "en" = language === "ko" ? "ko" : "en";
  const afterComposition = useAfterComposition(stage);
  const heldEnter = useHeldEnter();
  const flightRef = useRef<((source: Element | null) => void) | null>(null);

  const people = useCompanionPartners();
  const feed = useFleetFeedPartner(language);
  const partners = useMemo(() => feed ? [feed, ...people] : people, [feed, people]);
  // 도란도란에서 얼굴을 눌러 왔으면 콘솔과 똑같이 그 그림이 돌아가는 자리에 선다.
  const fromFeed = origin?.feed === true;
  const commodoreId = partner.kind === "commodore" ? partner.id : null;
  const taskforceId = partner.kind === "taskforce" ? partner.id : null;
  const commanderId = partner.kind === "objective" ? partner.id : null;
  const partnerId = commodoreId ?? taskforceId;
  const row = partners.find(({ id }) => id === partnerId);

  const turnTo = (id: string | null): void => {
    if (id === null) onPickAdmiral();
    else if (id === FLEET_FEED_SURFACE_ID) { if (fromFeed) origin.onBack(); else onPickFeed(); }
    else if (partners.some((candidate) => candidate.id === id && candidate.members)) onPickTaskforce(id);
    else onPickCommodore(id);
  };

  const snap = useAdmiralSettled();
  const star = snap.state?.star;
  const ct = getCommodoreT(lang);
  const view = useCommodoreView(commodoreId);
  const name = useCommodoreName(commodoreId ?? "", ct);
  const memberSessions = useTaskforceContextSessions(row?.members, lang, turnTo);
  const commander = useCompanionCommander(commanderId, lang);
  const commanderSession = useCommanderSession(commander);
  const session: ContextRailSession = commodoreId !== null
    ? commodoreContextSession(commodoreId, name, view?.run?.context, ct)
    : taskforceId !== null
      ? { id: UNIFIED_CONTEXT_KEY, name: row?.name ?? "", role: "commodore", measure: peakSessionOf(memberSessions).measure, focus: false }
      : admiralContextSession(getAdmiralT(language)("admiral.name"), snap.state?.run.context, language);

  const { answered, ...approvals } = useCompanionApprovals();
  const directAsks = useCompanionDirectAsks();
  const reviews = useCompanionReviews();
  const reviewFold = useReviewFold(reviews.items, approvals.items);
  const owners = useApprovalOwners(approvals.items);
  const launches = snap.state?.approvals?.length ?? 0;
  const isAdmiral = partner.kind === "admiral";
  const own = useMemo(
    () => commodoreId === null ? [] : approvals.items.filter(({ item }) => owners.get(item.id) === commodoreId),
    [approvals.items, commodoreId, owners],
  );
  const admiralWaiting = launches > 0
    || star?.state === "complete"
    || approvals.items.length > own.length
    || reviews.items.some(({ item }) => item.commodoreId !== commodoreId)
    || star?.state === "attention" && (star.attentionCount ?? 0) > directAsks.items.length;

  // 제독과 아직 나눈 말이 없으면 첫 화면 가운데의 제독이 머리를 대신한다.
  const headed = !isAdmiral || origin !== null || hasVisibleAdmiralTranscript(snap);
  const headerSessionId = headed && commanderId === null ? session.id : undefined;
  const value = useMemo<WorldConversationValue>(() => ({
    headerSessionId,
    directAsks,
    notices: taskforceId !== null || commanderId !== null ? null : (
      <CompanionNoticeCards
        key={`notices:${partnerId ?? "admiral"}`}
        approvals={isAdmiral ? approvals.items : own}
        onApprovalAnswered={answered}
        launches={isAdmiral ? launches : 0}
        reviews={isAdmiral ? reviews.items : []}
        onReviewFold={isAdmiral ? reviewFold.setFolded : undefined}
        focus={null}
        folded={isAdmiral && reviewFold.folded}
        language={language}
        openObjective={(objective) => onOpenObjective(objective.id, objective.commodoreId)}
      />
    ),
  }), [answered, approvals.items, commanderId, directAsks, headerSessionId, isAdmiral, language, launches, onOpenObjective, own, partnerId, reviewFold, reviews.items, taskforceId]);

  // 서랍은 좁아 옆 패널이 늘 대화를 덮어 열린다. 여닫힘과 가는 곳은 월드가 정한다.
  const { width: stageWidth } = useConversationStageGeometry();
  const panel = useMemo<CommodorePanelHost>(() => ({
    open: panelOpen,
    setOpen: onPanelOpen,
    isDrawer: true,
    dockStageWidth: stageWidth,
    areaWidth: stageWidth,
    widthKey: ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY,
    openObjective: onOpenObjective,
    openCommodore: (id) => onOpenCommodore(id),
  }), [onOpenCommodore, onOpenObjective, onPanelOpen, panelOpen, stageWidth]);
  const navigation = useMemo<AdmiralNavigationOverrides>(() => ({
    openCommodore: onOpenCommodore,
    openObjective: onOpenObjective,
    openTaskforce: onOpenTaskforce,
    // 갑판은 월드 위의 제독에게서 열린다. 같은 말이 두 곳에 보이지 않게 서랍은 닫는다.
    openPlanning: () => {
      openAdmiralPlanning();
      onClose();
    },
    activityPanel: { open: panelOpen, setOpen: onPanelOpen, toggle: () => onPanelOpen(!panelOpen) },
  }), [onClose, onOpenCommodore, onOpenObjective, onOpenTaskforce, onPanelOpen, panelOpen]);
  const here = useMemo<InPlaceNavigation>(() => ({
    openObjective: onOpenObjective,
    openObjectiveDetail: ({ objectiveId, commodoreId: owner }) => onOpenObjective(objectiveId, owner),
    openCommodore: (id) => onOpenCommodore(id),
    openTaskforce: (id) => onOpenTaskforce(id),
  }), [onOpenCommodore, onOpenObjective, onOpenTaskforce]);
  // 옆 패널에서 플로우를 열면 월드를 내리고, 플로우를 닫으면 이 대화로 돌아온다.
  const boardOpen = useCommandBoardOpen();
  const boardWasOpen = useRef(boardOpen);
  useEffect(() => {
    if (boardOpen && !boardWasOpen.current) leaveWorldForFlow();
    boardWasOpen.current = boardOpen;
  }, [boardOpen]);
  // 대화 속 위임이나 보고가 활동을 펴 달라고 하면 옆 패널을 연다.
  const heardRail = useRef(snap.railOpenRequestNonce);
  useEffect(() => {
    if (snap.railOpenRequestNonce === heardRail.current) return;
    heardRail.current = snap.railOpenRequestNonce;
    if (isAdmiral) onPanelOpen(true);
  }, [isAdmiral, onPanelOpen, snap.railOpenRequestNonce]);

  return (
    <InPlaceNavigationContext.Provider value={here}>
    <AdmiralNavigationContext.Provider value={navigation}>
    <CommodorePanelHostContext.Provider value={panel}>
    <div className="companion-chat-shell the-world-talk" data-form="chat" data-partner-kind={partner.kind}>
      <div ref={onStage} className="conversation-stage companion-admiral-stage has-side-panel" data-form="chat">
        <div
          className={`companion-chat-body conversation-column companion-admiral${headed ? " has-partner has-avatar-header" : ""}`}
          onKeyDownCapture={heldEnter.onKeyDownCapture}
        >
          {headed ? (
            <div className="companion-partner-slot">
              <FleetAvatarScope>
                <CompanionPartnerHeader
                  language={language as AdmiralLanguage}
                  partnerId={commanderId !== null ? commanderKey(commanderId) : partnerId}
                  partners={partners}
                  commander={commander}
                  backToFlow={false}
                  backToFeed={fromFeed}
                  origin={fromFeed ? null : origin}
                  flightRef={flightRef}
                  session={commanderSession ?? session}
                  memberSessions={taskforceId === null ? undefined : memberSessions}
                  admiralFace={readAdmiralFace(snap)}
                  admiralWaiting={admiralWaiting}
                  onPick={(id, byKey, apply) => {
                    heldEnter.hold(byKey);
                    afterComposition(() => { apply(); turnTo(id); });
                  }}
                  onBack={(byKey, apply) => {
                    heldEnter.hold(byKey);
                    afterComposition(() => { apply(); origin?.onBack(); });
                  }}
                />
              </FleetAvatarScope>
            </div>
          ) : null}
          <div className="conversation-pill-row companion-tools">{tools}</div>
          <div className="the-world-talk-close">{close}</div>
          <WorldConversationContext.Provider value={value}>{children}</WorldConversationContext.Provider>
        </div>
        {commanderId === null ? (
          <div className="companion-side-panel">
            <OwnerPanel key={partnerId ?? "admiral"} owner={{ commodoreId, taskforceId }} language={lang} />
          </div>
        ) : null}
      </div>
    </div>
    </CommodorePanelHostContext.Provider>
    </AdmiralNavigationContext.Provider>
    </InPlaceNavigationContext.Provider>
  );
}

/** 대화 본문과 오른쪽 레일. 본문은 그 상대의 머신에서, 머리는 틀에서 그린다. */
export function WorldConversationMain({ role, railScope, children }: {
  readonly role: string;
  readonly railScope: ContextRailScope;
  readonly children: ReactNode;
}) {
  const frame = useContext(WorldConversationContext);
  return (
    <div className="the-world-real-chat-host" data-role={role}>
      <ContextRailHost scope={railScope} headerSessionId={frame?.headerSessionId}>
        <div className="conversation-body is-surface">
          {frame?.notices}
          {children}
        </div>
      </ContextRailHost>
    </div>
  );
}
