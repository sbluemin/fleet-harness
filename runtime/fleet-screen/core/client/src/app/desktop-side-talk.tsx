import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ADMIRAL_TALK_AWAY, type AdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { CompanionSideTalkTarget } from "../../../../slots/index.js";
import { admiralContextSession } from "../../../../features/admiral/client/admiral-context-rail.js";
import { AdmiralConversationBody } from "../../../../features/admiral/client/admiral-conversation.js";
import { AdmiralNavigationContext, type AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { ADMIRAL_SURFACE_ID, acknowledgeAdmiral, focusAdmiralComposer, focusAdmiralReport, openAdmiralDelegationInRail, useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT } from "../../../../features/admiral/client/i18n.js";
import { useAvatarAccent } from "../../../../features/commodore/client/avatars/avatar-accent.js";
import { commodoreContextSession } from "../../../../features/commodore/client/commodore-context.js";
import { useCommodoreChatWidth } from "../../../../features/commodore/client/commodore-chat-width.js";
import { useTaskforceContextSessions } from "../../../../features/commodore/client/commodore-context-rail.js";
import { CommodoreConversationBody } from "../../../../features/commodore/client/commodore-conversation.js";
import { COMMODORE_SURFACE_ID, revealCommodoreTurn } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../../../features/commodore/client/commodore-panel-host.js";
import { useCommodore, useCommodoreName, useCommodoreView } from "../../../../features/commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import { PanelFadeSwitch } from "../../../../features/commodore/client/panel-fade.js";
import { TASKFORCE_SURFACE_ID } from "../../../../features/commodore/client/taskforce/nav.js";
import { TaskforceBody } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { CommodoreChatLinks } from "../../../../features/execution/client/agent/link-open.js";
import { ContextRailHost, UNIFIED_CONTEXT_KEY, peakSessionOf } from "../../../../features/workbench/client/conversation/context-rail/rail.js";
import { ContextRailZone, useContextFlyout } from "../../../../features/workbench/client/conversation/context-rail/store.js";
import { ConversationDockHost } from "../../../../features/workbench/client/conversation/conversation-dock-height.js";
import { ObjectiveContent } from "../../../../features/workbench/client/conversation/conversation-shell.js";
import { InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workbench/client/conversation/in-place-navigation.js";
import type { ContextRailScope, ContextRailSession } from "../../../../features/workbench/shared/context-rail.js";
import { useConsoleState } from "../hooks/use-store.js";
import { useFeatureRegistry } from "../integration/feature-registry-context.js";
import { FleetAvatarScope, findFleetObjective } from "../integration/fleet-read.js";
import { objectiveRecordsIncludingNested } from "../integration/store.js";
import { useFleetLead } from "../runtime/fleet.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { focusPartnerComposer, readAdmiralFace } from "./companion-admiral.js";
import { useAdmiralNotices } from "./admiral-notices.js";
import { FreshCommanderBody, useCommanderSession, useCompanionCommander } from "./companion-commander.js";
import { CompanionNoticeCards, useApprovalOwners } from "./companion-notice-cards.js";
import { commanderKey, CompanionPartnerHeader } from "./companion-partner-header.js";
import { useAfterComposition, useCompanionPartners } from "./companion-partners.js";
import type { DesktopLeftView } from "./desktop-side-requests.js";

type Language = "en" | "ko";
/** `quiet`면 대화만 세우고 초점은 그것을 부른 쪽(질문 카드, 보고)이 정한다. */
export type DesktopTalkRequest = CompanionSideTalkTarget & { readonly quiet?: true };

/** 왼쪽 칸에서 다른 곳으로 가는 길. 사람을 고르면 두 칸이, 목표를 고르면 오른쪽 칸이 바뀐다. */
export interface DesktopTalkNavigation {
  /** `null`이면 제독이다. */
  readonly openPerson: (commodoreId: string | null) => void;
  readonly openRoom: (taskforceId: string, seq?: number) => void;
  readonly openDetail: (objectiveId: string) => void;
  readonly closeLeft: () => void;
}

const noTools = () => null;
const viewKey = (view: DesktopLeftView, commodoreId: string | null): string =>
  view.kind === "talk" ? `talk:${commodoreId ?? "admiral"}` : view.kind === "room" ? `room:${view.id}` : `commander:${view.objectiveId}`;

/**
 * 바탕화면의 왼쪽 칸에 선 대화 하나. 본문과 입력창, 위의 얼굴과 이름표, 상대 목록은 콘솔의 것 그대로다.
 * 콘솔이 고른 상대와는 따로 두어, 여기서 누구와 말하든 콘솔에서 보던 대화는 남는다.
 */
export function DesktopSideTalk(props: {
  readonly view: DesktopLeftView;
  /** 오른쪽 칸의 주인인 사령관. 제독이나 단체방이면 `null`이다. */
  readonly commodoreId: string | null;
  /** 오른쪽 칸의 주인인 단체방. 사령관이나 제독이면 `null`이다. */
  readonly ownerRoomId: string | null;
  /** 좁은 화면이라 왼쪽 칸이 오른쪽 칸을 덮고 있다. */
  readonly covers: boolean;
  readonly request: DesktopTalkRequest;
  readonly language: Language;
  /** 펴져 있고 결과에 가려지지 않았다. */
  readonly visible: boolean;
  readonly navigation: DesktopTalkNavigation;
}) {
  const { view, commodoreId, language } = props;
  const lead = useFleetLead();
  const partners = useCompanionPartners();
  const partnerId = view.kind === "talk" ? commodoreId : view.kind === "room" ? view.id : null;
  const partner = partners.find(({ id }) => id === partnerId);
  const commander = useCompanionCommander(view.kind === "commander" ? view.objectiveId : null, language);
  const machine = view.kind === "commander" ? commander?.server ?? findFleetObjective(view.objectiveId)?.server ?? lead : partner?.server ?? lead;
  return (
    <ContextRailZone.Provider value="desktop-side">
      <MachineScope machine={machine}><SideTalk {...props} partners={partners} commander={commander} machine={machine} /></MachineScope>
    </ContextRailZone.Provider>
  );
}

function SideTalk({ view, commodoreId, ownerRoomId, covers, request, language, visible, navigation, partners, commander, machine }: Parameters<typeof DesktopSideTalk>[0] & {
  readonly partners: ReturnType<typeof useCompanionPartners>;
  readonly commander: ReturnType<typeof useCompanionCommander>;
  readonly machine: Parameters<typeof MachineScope>[0]["machine"];
}) {
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const snap = useAdmiralSettled();
  const { state } = snap;
  const talking = view.kind === "talk";
  const admiral = talking && commodoreId === null;
  const talkId = talking ? commodoreId : null;
  const roomId = view.kind === "room" ? view.id : null;
  const objectiveId = view.kind === "commander" ? view.objectiveId : null;
  const partnerId = objectiveId !== null ? commanderKey(objectiveId) : talkId ?? roomId;
  const accent = useAvatarAccent(objectiveId === null ? null : objectiveRecordAvatarKey(objectiveId));

  // 제독의 소식은 콘솔의 대화와 같은 자리에 같은 규칙으로 선다.
  const talk = useMemo<AdmiralTalk>(() => ({
    ...ADMIRAL_TALK_AWAY, form: "chat", notice: request.notice ?? null, openAsk: request.ask === true, selectionNonce: request.seq,
  }), [request]);
  const notices = useAdmiralNotices({ enabled: admiral, talk, onShown: ignore, onReport: revealDelegation });
  const { approvals, answered, directAsks, reviews, reviewFold, launches, noticeFocus } = notices;
  const approvalOwners = useApprovalOwners(approvals.items);
  const ownApprovals = talkId === null ? [] : approvals.items.filter(({ item }) => approvalOwners.get(item.id) === talkId);
  const star = state?.star;
  const admiralWaiting = !admiral && (launches.length > 0
    || star?.state === "complete"
    || approvals.items.length > ownApprovals.length
    || reviews.items.some(({ item }) => item.commodoreId !== talkId)
    || star?.state === "attention" && (star.attentionCount ?? 0) > directAsks.items.length);

  useEffect(() => { if (visible && admiral && star?.state === "complete") void acknowledgeAdmiral(); }, [admiral, star?.state, visible]);

  // 말을 걸려고 폈으면 그 사람의 입력창에, 고른 것이 있으면 그것에 초점을 준다.
  const cancelFocus = useRef<() => void>(ignore);
  useEffect(() => () => cancelFocus.current(), []);
  const key = viewKey(view, commodoreId);
  const picked = talking && (request.notice !== undefined || request.ask === true || request.latest === true || request.quiet === true);
  const latest = useRef(request.latest === true ? request.seq : 0);
  useEffect(() => {
    if (!column) return;
    cancelFocus.current();
    if (picked) {
      latest.current = request.latest ? request.seq : 0;
      return;
    }
    if (admiral) focusAdmiralComposer();
    cancelFocus.current = focusPartnerComposer(column, objectiveId !== null);
  }, [admiral, column, key, objectiveId, picked, request]);

  // 긴 답의 「모두 보기」는 그 답이 시작하는 자리로 간다.
  const answers = snap.transcript;
  useEffect(() => {
    if (!admiral || latest.current === 0) return;
    const answer = answers.findLast((entry) => entry.kind === "text" && !entry.planId);
    if (!answer) return;
    latest.current = 0;
    focusAdmiralReport(answer.seq);
  }, [admiral, answers, request]);

  const partner = partners.find(({ id }) => id === partnerId);
  const view_ = useCommodoreView(talkId);
  const name = useCommodoreName(talkId ?? "", ct);
  const memberSessions = useTaskforceContextSessions(roomId === null ? undefined : partner?.members, language, navigation.openPerson);
  const commanderSession = useCommanderSession(commander);
  const session: ContextRailSession = commanderSession
    ?? (roomId !== null ? { id: UNIFIED_CONTEXT_KEY, name: partner?.name ?? "", role: "commodore", measure: peakSessionOf(memberSessions).measure, focus: false }
      : talkId !== null ? commodoreContextSession(talkId, name, view_?.run?.context, ct)
      : admiralContextSession(t("admiral.name"), state?.run.context, language));
  const rail = useMemo<ContextRailScope>(() => objectiveId !== null
    ? { kind: "objective", objectiveId, bodyObjectiveId: objectiveId }
    : roomId !== null ? {
      kind: "surface",
      surfaceId: TASKFORCE_SURFACE_ID,
      params: roomId === ownerRoomId
        ? { taskforceId: roomId }
        : { taskforceId: roomId, onOpenCommodore: navigation.openPerson },
    }
    : talkId !== null ? { kind: "surface", surfaceId: COMMODORE_SURFACE_ID, params: { commodoreId: talkId } }
    : { kind: "surface", surfaceId: ADMIRAL_SURFACE_ID, params: {} }, [navigation.openPerson, objectiveId, ownerRoomId, roomId, talkId]);

  const { set: setFlyout } = useContextFlyout();
  useEffect(() => {
    if (!visible) setFlyout(null);
  }, [setFlyout, visible]);
  useEffect(() => {
    setFlyout(null);
  }, [key, setFlyout]);

  // 대화에서 고른 목표는 읽던 대화를 두고 오른쪽 칸에 펼친다.
  const here = useMemo<InPlaceNavigation>(() => ({
    openObjective: (id) => navigation.openDetail(id),
    openObjectiveDetail: ({ objectiveId: id }) => navigation.openDetail(id),
    openCommodore: navigation.openPerson,
    openTaskforce: navigation.openRoom,
  }), [navigation]);
  const outerPanelHost = useContext(CommodorePanelHostContext);
  // 오른쪽 칸은 옆 패널의 본체라 레일의 활동·목표 카드로 닫지 않는다. 좁은 화면에서 덮여 있을 때만 눌러 드러낸다.
  const talkPanelHost = useMemo<CommodorePanelHost | null>(() => outerPanelHost ? {
    ...outerPanelHost,
    open: !covers,
    setOpen: (next) => {
      if (!next) return;
      if (covers) navigation.closeLeft();
      else if (objectiveId !== null) navigation.openDetail(objectiveId);
    },
  } : null, [covers, navigation, objectiveId, outerPanelHost]);
  const outer = useContext(AdmiralNavigationContext);
  const links = useMemo<AdmiralNavigationOverrides>(() => ({
    ...outer,
    openObjective: (id) => navigation.openDetail(id),
    activityPanel: {
      open: !covers,
      toggle: () => { if (covers) navigation.closeLeft(); },
      setOpen: (next) => { if (next && covers) navigation.closeLeft(); },
    },
  }), [covers, navigation, outer]);

  const afterComposition = useAfterComposition(column);
  const flight = useRef<((source: Element | null) => void) | null>(null);
  const pick = (id: string | null, _byKey: boolean, apply: () => void): void => afterComposition(() => {
    apply();
    if (id !== null && partners.some((candidate) => candidate.id === id && candidate.members)) navigation.openRoom(id);
    else navigation.openPerson(id);
  });

  return (
    <InPlaceNavigationContext.Provider value={here}>
      <AdmiralNavigationContext.Provider value={links}>
        <CommodorePanelHostContext.Provider value={talkPanelHost}>
          <div ref={setColumn} className="desktop-side-talk companion-chat-body conversation-column companion-admiral has-partner has-avatar-header" style={accent ?? undefined}>
            <FleetAvatarScope>
              <CompanionPartnerHeader
                language={language}
                partnerId={partnerId}
                partners={partners}
                commander={commander}
                backToFlow={false}
                flightRef={flight}
                session={session}
                memberSessions={roomId === null ? undefined : memberSessions}
                admiralFace={readAdmiralFace(snap)}
                admiralWaiting={admiralWaiting}
                onPick={pick}
                onBack={ignore}
              />
            </FleetAvatarScope>
            <ContextRailHost scope={rail} headerSessionId={objectiveId === null ? session.id : undefined}>
              <ConversationDockHost.Provider value={column}>
                <PanelFadeSwitch>
                  <MachineScope key={key} machine={machine}>
                    {objectiveId !== null ? (
                      <CommanderBody objectiveId={objectiveId} commodoreId={commander?.commodoreId ?? null} language={language} onGone={navigation.closeLeft} />
                    ) : (
                      <div className="conversation-body is-surface">
                        {talking ? (
                          <CompanionNoticeCards
                            approvals={admiral ? approvals.items : ownApprovals}
                            onApprovalAnswered={answered}
                            launches={admiral ? launches.length : 0}
                            reviews={admiral ? reviews.items : []}
                            onReviewFold={admiral ? reviewFold.setFolded : undefined}
                            focus={noticeFocus}
                            folded={admiral && reviewFold.folded}
                            language={language}
                            openObjective={(objective) => navigation.openDetail(objective.id)}
                          />
                        ) : null}
                        {admiral ? <AdmiralConversationBody language={language} directAsks={directAsks} />
                          : view.kind === "room" ? <RoomBody id={view.id} seq={view.seq} language={language} navigation={navigation} />
                          : talkId !== null ? <CommodoreBody commodoreId={talkId} request={request} language={language} navigation={navigation} /> : null}
                      </div>
                    )}
                  </MachineScope>
                </PanelFadeSwitch>
              </ConversationDockHost.Provider>
            </ContextRailHost>
          </div>
        </CommodorePanelHostContext.Provider>
      </AdmiralNavigationContext.Provider>
    </InPlaceNavigationContext.Provider>
  );
}

function ignore(): void {}
/** 콘솔의 「활동 패널 열어 둠」은 건드리지 않고, 옆 칸에서 그 작전만 펼친다. */
function revealDelegation(id: string): void { openAdmiralDelegationInRail(id, true); }

function RoomBody({ id, seq, language, navigation }: {
  readonly id: string;
  readonly seq: number | undefined;
  readonly language: Language;
  readonly navigation: DesktopTalkNavigation;
}) {
  const request = useMemo(() => seq === undefined ? undefined : { seq }, [seq]);
  const openObjective = useCallback((_commodoreId: string, objectiveId: string) => navigation.openDetail(objectiveId), [navigation]);
  return <TaskforceBody id={id} language={language} chatWidth={useCommodoreChatWidth()} request={request} onOpenReportDetail={openObjective} onOpenBoardAction={openObjective} />;
}

function CommodoreBody({ commodoreId, request, language, navigation }: {
  readonly commodoreId: string;
  readonly request: CompanionSideTalkTarget;
  readonly language: Language;
  readonly navigation: DesktopTalkNavigation;
}) {
  const { notice, seq, latest } = request;
  const ask = useMemo(() => notice?.kind === "ask" ? { askId: notice.id.slice(notice.id.indexOf(":") + 1), nonce: seq } : null, [notice, seq]);
  const { entries } = useCommodore(commodoreId);
  const seen = useRef(0);
  useLayoutEffect(() => {
    if (!latest || seen.current === seq) return;
    const answer = entries.findLast((entry) => entry.kind === "text");
    if (!answer) return;
    seen.current = seq;
    revealCommodoreTurn(commodoreId, answer.at, `c${answer.seq}`, "message");
  }, [commodoreId, entries, latest, seq]);
  const openObjective = useCallback((id: string) => navigation.openDetail(id), [navigation]);
  return (
    <CommodoreChatLinks commodoreId={commodoreId} language={language}>
      <CommodoreConversationBody
        commodoreId={commodoreId}
        language={language}
        composerNamed
        readOnly={false}
        startMap={null}
        boardAsk={ask}
        onBack={navigation.closeLeft}
        onOpenObjective={openObjective}
        onOpenReportObjective={openObjective}
        onOpenCommodore={navigation.openPerson}
      />
    </CommodoreChatLinks>
  );
}

function CommanderBody({ objectiveId, commodoreId, language, onGone }: {
  readonly objectiveId: string;
  readonly commodoreId: string | null;
  readonly language: Language;
  readonly onGone: () => void;
}) {
  const state = useConsoleState();
  const { objectiveRecordKinds } = useFeatureRegistry();
  const record = objectiveRecordsIncludingNested(state).find(({ id }) => id === objectiveId) ?? null;
  return record ? (
    <ObjectiveContent
      unified
      bodyOnly
      ownerId={commodoreId}
      memberId={state.nestedBodySelection[objectiveId] ?? null}
      state={state}
      objectiveRecord={record}
      language={language}
      objectiveRecordKinds={objectiveRecordKinds}
      onClose={onGone}
      browserSurfaceOpen={false}
      tools={noTools}
    />
  ) : (
    <div className="conversation-body is-surface companion-commander-layer">
      <FreshCommanderBody objectiveId={objectiveId} language={language} onGone={onGone} />
    </div>
  );
}
