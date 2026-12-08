import type { ObjectiveKindDescriptor } from "../../shared/client-contract.js";
import { AGENT_OBJECTIVE_KIND } from "../../shared/objective-kind.js";
import type { ExecutionClientDeps } from "../deps.js";
import { OpenUINavigationContext } from "./openui-boundary.js";
import { MarkdownLinkBoundary } from "./markdown-link-boundary.js";
import "@fleet-console/font-picker/styles.css";
import { CaptionBrowserUseGlyph, CaptionComputerUseGlyph } from "../../../workspace/client/components/caption-actions.js";
import type { ClientModelsCapability } from "../../../ai-gateway/shared/model-ports.js";
import { defineNotificationKind } from "../notifications.js";
import type { ClientFeatureDescriptor } from "../../../workspace/shared/feature-surfaces.js";
import type { ObjectiveMenuContext, ObjectiveRenderContext } from "../../shared/client-contract.js";
import * as React from "react";
import { focusObjective as focusConsoleObjective, requestObjectiveKeyboardFocus } from "../../../../core/client/src/integration/store.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { ComputerUseStopButton, useObjectiveComputerOperators, useObjectiveUse } from "../../../computer-use/client/computer-screen-share.js";
import { disposeObjectiveViewState, installObjectiveViewState } from "../objective-view-state.js";
import { clearObjectiveMarks, pruneObjectiveMarks } from "../objective-marks.js";
import "./agent-cli.css";
import { BROWSER_COMPANION_ID, openBrowserCompanion } from "./browser-companion.js";
import { useObjectiveLinks } from "./objective-links.js";
import { MobileSurfaceProvider, mobileObjectiveOf, useMobileSurface } from "./mobile-surface.js";
import { clearComposerInbox, pruneComposerInbox, pushComposerInbox } from "./chat/composer-inbox.js";
import { OBJECTIVE_REVEAL_EVENT_CHANNEL, clearObjectiveReveal, getObjectiveReveal, isObjectiveRevealEvent, pruneObjectiveReveals, recordObjectiveReveal, subscribeObjectiveReveals, type ObjectiveReveal } from "./experiments-api.js";
import { getT } from "./i18n/index.js";


import { aiGatewaySettingsSection as agentSettingsSection } from "../../../ai-gateway/client/settings.js";
import { discardLaunchAttachment, messageAgentSession, terminateAgentSession, uploadLaunchAttachment } from "./api.js";
import { AgentChatView } from "./chat/chat-view.js";
import { installGroupTimeline, useGroupClusters, useGroupConversationStatus } from "./chat/group-timeline-store.js";
import { pruneCommanderLedgers, setCommanderLedger } from "./chat/group/commander-ledger.js";
import { disposeGroupComposerDraft, pruneGroupComposerDrafts } from "./chat/group/group-composer.js";
import { installGroupConversationSurface, MobileGroupConversation } from "./chat/group/index.js";
import { clearSessionActivity, startAgentConnection } from "./connection.js";
import { removeSession, useAgentState } from "./store.js";

export const agentObjectiveKind: ObjectiveKindDescriptor = ({
  ...AGENT_OBJECTIVE_KIND,
  title: (locale) => getT(locale)("terminal.kind.agent"),
  subtitle: () => "Claude Code",
  render: (context) => <AgentObjectiveView context={context} />,
  // 플릿 브라우저의 직접 여는 문은 대화 머리가 아니라 왼쪽 사이드바의 찾기 왼쪽 버튼이다(시안 3 1단계).
  captionActions: (context) => <AgentCaptionActions context={context} />,
  // 켜진 스위치는 사이드바 칩에도 마크로 선다 — 목록에서 "이 세션은 콘솔을 잡고 있다"가 읽히게.
  objectiveRecordMarks: (context) => <AgentObjectiveMarks context={context} />,
  canOpenCompanions: () => true,
  companions: [
    // 플릿 브라우저 — 표면(칸·독립 창)과 그 안의 화면은 Desktop 셸이 그린다. 이 선언은 캡션의 지구본 문과 Alt+B 만 맡고 Console 에는 그릴 것이 없다.
    { id: BROWSER_COMPANION_ID, title: (locale) => getT(locale)("terminal.companion.browser"), defaultHidden: true, shortcut: { code: "KeyB", label: "B" }, render: () => null },
  ],
});

export { aiGatewaySettingsSection as agentSettingsSection } from "../../../ai-gateway/client/settings.js";

export const agentAttentionNotification = defineNotificationKind({
  id: "agent.attention",
  title: (locale) => getT(locale)("terminal.notifications.agentInputWaiting"),
});

// id에 ".end"를 포함시켜 core mapNotificationKind가 이 알림을 "ended"(turn 종료)로 분류하게 한다.
// (idle 전이는 에이전트 턴 종료이므로 ALERTS의 ended 상태로 분류해야 한다.)
const agentEndedNotification = defineNotificationKind({
  id: "agent.ended",
  title: (locale) => getT(locale)("terminal.notifications.agentTurnEnded"),
});

export const agentExecution: ClientFeatureDescriptor = {
  id: null,
  objectiveRecordKinds: [agentObjectiveKind],
  settingsSections: [agentSettingsSection],
  notificationKinds: [agentAttentionNotification, agentEndedNotification],
  closeObjective: async (objectiveId) => {
    const originatingStore = getActiveServer();
    try {
      await terminateAgentSession(objectiveId, undefined, originatingStore);
    } finally {
      disposeObjectiveViewState(objectiveId, originatingStore);
      disposeGroupComposerDraft(objectiveId, originatingStore);
      clearComposerInbox(objectiveId, originatingStore);
      setCommanderLedger(objectiveId, false, originatingStore);
      clearObjectiveReveal(objectiveId);
      clearObjectiveMarks(objectiveId, originatingStore);
      clearSessionActivity(objectiveId, originatingStore);
      removeSession(objectiveId, originatingStore);
    }
  },
  // 새 세션 멘션 전달. 실패 표현은 컴포저가 거절 코드로 소유하므로 여기서는 알림을 내지 않는다.
  messageableObjectiveTypes: ["agent"],
  messageObjective: async (objectiveId, text, attachmentIds) => {
    await messageAgentSession(objectiveId, text, attachmentIds, undefined, getActiveServer());
  },
  // 새 세션 이미지 첨부. 업로드 시작 시점의 서버를 잡아 전환 중에도 끊기지 않고, 버림도 시작 서버로만 간다.
  uploadLaunchAttachment: async (file) => {
    const originatingStore = getActiveServer();
    const result = await uploadLaunchAttachment(file, undefined, originatingStore);
    if (originatingStore) rememberLaunchAttachmentOrigin(result.id, originatingStore);
    return result;
  },
  discardLaunchAttachment: async (id) => {
    const originatingStore = takeLaunchAttachmentOrigin(id) ?? getActiveServer();
    await discardLaunchAttachment(id, undefined, originatingStore);
  },
};

const launchAttachmentOrigins = new Map<string, ServerStore>();
const LAUNCH_ATTACHMENT_OWNED_IDS_KEY = "execution:launch-attachment-origins";
const MAX_LAUNCH_ATTACHMENT_ORIGINS = 256;

function rememberLaunchAttachmentOrigin(id: string, store: ServerStore): void {
  const prevStore = launchAttachmentOrigins.get(id);
  if (prevStore && prevStore !== store) {
    prevStore.getRetained<Set<string>>(LAUNCH_ATTACHMENT_OWNED_IDS_KEY)?.delete(id);
  }
  const ownedIds = store.retain<Set<string>>(
    LAUNCH_ATTACHMENT_OWNED_IDS_KEY,
    () => new Set<string>(),
    (ids) => {
      for (const ownedId of ids) {
        if (launchAttachmentOrigins.get(ownedId) === store) launchAttachmentOrigins.delete(ownedId);
      }
      ids.clear();
    },
  );
  ownedIds.delete(id);
  ownedIds.add(id);
  launchAttachmentOrigins.delete(id);
  launchAttachmentOrigins.set(id, store);
  while (ownedIds.size > MAX_LAUNCH_ATTACHMENT_ORIGINS) {
    const oldestId = ownedIds.values().next().value;
    if (oldestId === undefined) break;
    ownedIds.delete(oldestId);
    if (launchAttachmentOrigins.get(oldestId) === store) launchAttachmentOrigins.delete(oldestId);
  }
  while (launchAttachmentOrigins.size > MAX_LAUNCH_ATTACHMENT_ORIGINS) {
    const oldest = launchAttachmentOrigins.entries().next().value;
    if (oldest === undefined) break;
    const [oldestId, oldestStore] = oldest;
    launchAttachmentOrigins.delete(oldestId);
    oldestStore.getRetained<Set<string>>(LAUNCH_ATTACHMENT_OWNED_IDS_KEY)?.delete(oldestId);
  }
}

function takeLaunchAttachmentOrigin(id: string): ServerStore | null {
  const store = launchAttachmentOrigins.get(id) ?? null;
  if (store) {
    launchAttachmentOrigins.delete(id);
    store.getRetained<Set<string>>(LAUNCH_ATTACHMENT_OWNED_IDS_KEY)?.delete(id);
  }
  return store;
}

/** 플러그인 소유 에이전트 기록의 채팅 렌더러 — 코어가 플러그인 install 컨텍스트의 `chat.Transcript` 로 넘긴다. */
export { AgentChatTranscript } from "./chat/chat-transcript.js";
/** 플러그인 소유 대화의 대화 화면 렌더러 — 코어가 플러그인 install 컨텍스트의 `chat.Conversation` 으로 넘긴다. */
export { AgentConversation } from "./chat/agent-conversation.js";
/** 입력창 위 한 줄(왼쪽 진행 줄, 오른쪽 끝 호스트 요약) — 목표 그룹 입력창이 요약 칸으로 쓴다. */
export { ComposerTopEntries } from "./chat/composer-top-entries.js";
/** 플러그인이 사람에게 묻는 결정 카드 — 코어가 플러그인 install 컨텍스트의 `chat.DecisionCard` 로 넘긴다. 그룹 대화의 결정 카드와 같은 컴포넌트다. */
export { AgentDecisionCard } from "./chat/agent-decision-card.js";
/** 참여자의 원장 — 코어가 플러그인 install 컨텍스트의 `chat.Ledger` 로 넘긴다. 그룹 대화가 지휘관 원장을 여는 그 틀·본문·바닥 줄이다. */
export { AgentLedger } from "./chat/agent-ledger.js";

export const objectiveRecordKinds = [agentObjectiveKind] as const;

// close·message 훅은 install context를 받지 못하므로 notifications만 모듈 스코프로 캡처한다.
// (같은 프로세스 내 plugin 인스턴스는 하나라 core의 단일 install 계약과 충돌하지 않는다.)
let installedNotifications: ExecutionClientDeps["notifications"] | null = null;
let installedModels: ClientModelsCapability | undefined;

export function installAgentExecution(ctx: ExecutionClientDeps): () => void {
  installedNotifications = ctx.notifications;
  installedModels = ctx.models;
  const disposeViewState = installObjectiveViewState(ctx.consoleState, (liveIds, activeStore) => {
    pruneGroupComposerDrafts(liveIds, activeStore);
    pruneComposerInbox(liveIds, activeStore);
    pruneCommanderLedgers(liveIds, activeStore);
    pruneObjectiveReveals(liveIds);
    pruneObjectiveMarks(liveIds, activeStore);
  });
  const disposeGroupTimeline = installGroupTimeline(ctx);
  const disposeGroupConversation = installGroupConversationSurface();
  // `objective:reveal` — 에이전트가 "여기를 봐 달라"고 한 Objective 을 앞에 세우고 사유를 캡션 말풍선에 남긴다.
  // 사용자가 입력 중이면(활성 요소가 편집 가능) 포커스를 빼앗지 않고 말풍선만 띄운다.
  const disposeReveal = ctx.consoleEvents.subscribe(OBJECTIVE_REVEAL_EVENT_CHANNEL, (payload) => {
    if (!isObjectiveRevealEvent(payload)) return;
    recordObjectiveReveal(payload);
    const active = document.activeElement;
    const typing = active instanceof HTMLElement && (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA");
    if (typing) return;
    focusConsoleObjective(payload.objectiveId);
    requestObjectiveKeyboardFocus(payload.objectiveId);
  });
  // 이 플러그인은 런타임 축의 권위를 가진다 — 첫 스냅샷이 도착하기 전까지는 그 축을 신뢰할 수 없다고
  // 먼저 선언하고 시작한다.
  ctx.runtime.setHydration("pending");
  // 서버 보관 종료 뒤에는 클라이언트 캐시만 해제한다. 늦은 stop 요청이 복원된 세션을 끊지 않는다.
  const disposeArchive = ctx.consoleEvents.subscribe("objective:cluster-changed", (payload) => {
    const ids = (payload as { removedIds?: unknown } | null)?.removedIds;
    if (!Array.isArray(ids)) return;
    for (const id of ids) if (typeof id === "string") {
      disposeObjectiveViewState(id);
      disposeGroupComposerDraft(id);
      clearComposerInbox(id);
      setCommanderLedger(id, false);
      clearObjectiveReveal(id);
      clearObjectiveMarks(id);
      clearSessionActivity(id);
      removeSession(id);
    }
  });
  const disposeConnection = startAgentConnection({
    objectiveRecords: ctx.objectiveRecords,
    notifications: ctx.notifications,
    runtime: ctx.runtime,
    refreshObjectiveRecords: ctx.api.resync,
  });
  return () => {
    installedNotifications = null;
    installedModels = undefined;
    disposeReveal();
    disposeConnection();
    disposeGroupConversation();
    disposeGroupTimeline();
    disposeArchive();
    disposeViewState();
  };
}

/**
 * 모바일 Objective 화면에서는 셸이 막대를 그리고 보기 전환 등 본문 크롬은 셸 계약에 따른다 — 캡션 선반을
 * 비워 막대 빈칸에 칩이 끼지 않게 한다. 창구의 유무는 한 마운트 동안 바뀌지 않지만, 훅 순서를 판정에
 * 걸지 않으려고 안쪽 컴포넌트로 가른다.
 */
function AgentCaptionActions({ context }: { readonly context: ObjectiveRenderContext }) {
  if (mobileObjectiveOf(context)) return null;
  return <AgentCaptionActionsBody context={context} />;
}

function AgentCaptionActionsBody({ context }: { readonly context: ObjectiveRenderContext }) {
  const t = getT(context.language ?? "en");

  // 브라우저 문 — 대화 중심 화면에서는 이 Session 의 브라우저를 바로 연다. 허용은 패널 안에서 켠다.
  // 자식 세션(목표 구성원)은 루트의 브라우저를 함께 쓴다 — 쓰는 중인지도 루트의 것을 읽는다.
  const scopeId = context.objectiveRecord.parentObjectiveId ?? context.objectiveId;
  const using = useObjectiveUse(scopeId);
  // 구성원 화면에서는 자기 조작자만 표시한다(다른 구성원의 조작자를 단일 배지에 섞지 않는다).
  const computerOperators = useObjectiveComputerOperators([context.objectiveId]);

  // console_reveal 말풍선 — 선반 끝에 폭 없는 앵커를 두어 ··· 버튼 왼쪽 아래에 선다.
  // 산 이벤트에만 뜬다(지난 사건은 다시 튀어나오지 않는다).
  const liveReveal = React.useSyncExternalStore(subscribeObjectiveReveals, () => getObjectiveReveal(context.objectiveId), () => null);
  const bubble = liveReveal
    ? <span className="session-watch-host"><RevealBubble context={context} reveal={liveReveal} /></span>
    : null;

  // 표식·말풍선이 없을 때는 빈 조각을 넘기지 않는다 — 머리 줄이 빈 캡슐을 세우지 않게.
  if (!using.computer && computerOperators.length === 0 && bubble === null) return null;
  return (
    <>
      <span className="agent-objective-marks">
        {computerOperators.length > 0 ? computerOperators.map((operator) => {
          const appsText = operator.apps.join(", ");
          const target = appsText || t("terminal.experiments.computerUse");
          return (
            <span key={operator.id} className="agent-computer-operator" data-computer-operator-id={operator.id}>
              <ObjectiveUseBadge active kind="computer" label={target} />
              {appsText ? <span className="agent-computer-operator-apps">{appsText}</span> : null}
              <ComputerUseStopButton operatorId={operator.id} target={target} />
            </span>
          );
        }) : <ObjectiveUseBadge active={using.computer} kind="computer" label={t("terminal.experiments.computerUse")} />}
      </span>
      {bubble}
    </>
  );
}

function ObjectiveUseBadge({ active, kind, label }: { active: boolean; kind: "computer" | "browser"; label: string }) {
  const [present, setPresent] = React.useState(active);
  React.useEffect(() => {
    if (active) { setPresent(true); return; }
    const timer = setTimeout(() => setPresent(false), 180);
    return () => clearTimeout(timer);
  }, [active]);
  if (!present && !active) return null;
  return <span className={`agent-control-badge is-${kind}${active ? "" : " is-leaving"}`} role="img" aria-label={label} title={label}>
    <span className="agent-control-badge-glyph">
      {kind === "browser" ? <CaptionBrowserUseGlyph /> : <CaptionComputerUseGlyph />}
    </span>
  </span>;
}

/**
 * console_reveal 의 말풍선 — 캡션 동작 선반 끝(··· 버튼 왼쪽) 아래에 선다. 어떤 누름·입력이든 닫는다: 사유는
 * 알려야 하지만 화면을 차지해서는 안 된다. 산 사건에만 뜬다.
 */
function RevealBubble({ context, reveal }: { readonly context: ObjectiveRenderContext; readonly reveal: ObjectiveReveal | null }) {
  const t = getT(context.language ?? "en");
  const [visibleFor, setVisibleFor] = React.useState<number | null>(null);
  const keyRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!reveal || reveal.at === keyRef.current) return;
    keyRef.current = reveal.at;
    setVisibleFor(reveal.at);
  }, [reveal]);
  React.useEffect(() => {
    if (visibleFor === null) return;
    const dismiss = () => setVisibleFor(null);
    const timer = window.setTimeout(() => {
      document.addEventListener("pointerdown", dismiss, true);
      document.addEventListener("keydown", dismiss, true);
    }, 150);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", dismiss, true);
    };
  }, [visibleFor]);
  if (visibleFor === null || !reveal) return null;
  return (
    <div className="session-watch-bubble is-reveal" role="status" aria-live="polite">
      <span className="session-watch-bubble__text">{t("terminal.experiments.revealBubble", { reason: reveal.reason })}</span>
    </div>
  );
}

/**
 * 모바일 Objective 화면이면 본문 전체를 모바일 판정으로 감싸고(CSS는 `[data-mobile-surface]`만 읽는다)
 * ⋮ 항목을 셸에 올린다. 데스크톱은 감싸지 않아 DOM이 그대로다.
 */
function AgentObjectiveView({ context }: { readonly context: ObjectiveRenderContext }) {
  const mobile = mobileObjectiveOf(context);
  if (!mobile) return <AgentObjectiveBody context={context} />;
  return (
    <MobileSurfaceProvider mobile>
      <div className="agent-mobile-surface" data-mobile-surface="">
        <AgentObjectiveBody context={context} />
      </div>
    </MobileSurfaceProvider>
  );
}

function AgentObjectiveBody({ context }: { readonly context: ObjectiveRenderContext }) {
  const t = getT(context.language ?? "en");
  const mobileSurface = useMobileSurface();
  const state = useAgentState();
  const observed = state.sessions[context.objectiveId];
  // 주소를 누르면 어디서 열지 먼저 묻는다 — 떠 있는 터미널과 채팅이 같은 카드를 쓴다.
  // 수식 없는 왼클릭은 3행 카드, 수정키·중간 클릭은 카드를 건너뛰어 곧장 연다.
  // shared 중에는 카드 없이 내 브라우저로 열고 처음 한 번 안내한다(채팅·CLI 공통). 가운데 칸의 그룹 대화도 같은 길을 쓴다(objective-links).
  const links = useObjectiveLinks({
    objectiveId: context.objectiveId,
    theaterId: context.objectiveRecord.theaterId,
    language: context.language,
    navigate: context.navigate,
    openCompanion: () => openBrowserCompanion(context),
  });
  const fileLinkFailure = links.fileLinkFailure;
  // 모바일의 살아 있는 그룹 채팅 루트는 1:1 원장 대신 그룹 대화를 세운다(데스크톱 가운데 칸과 같은 화면).
  const groupStatus = useGroupConversationStatus(context.objectiveRecord);
  const openUIOpen = useGroupClusters().find((cluster) => cluster.conversation?.objectiveId === context.objectiveId)?.conversation?.openUIOpen;
  const chatView = (
    <OpenUINavigationContext.Provider value={openUIOpen ?? null}><AgentChatView context={context} models={installedModels} fileLinkError={fileLinkFailure === null ? null
      : t(fileLinkFailure === "unsupported" ? "terminal.fileLink.unsupported" : "terminal.fileLink.failed")} /></OpenUINavigationContext.Provider>
  );
  return (
    <MarkdownLinkBoundary className="agent-stream-host" onClick={links.onLinkClick} onAuxClick={links.onLinkClick} fleetLink="self" openUIChoose={links.choose} {...links.fileLinks}>
      {mobileSurface && groupStatus === "unknown"
        ? null
        : mobileSurface && groupStatus === "group" && observed?.chatActive === true
          ? <MobileGroupConversation root={context.objectiveRecord} language={context.language ?? "en"}>{chatView}</MobileGroupConversation>
          : chatView}
      {links.card}
    </MarkdownLinkBoundary>
  );
}

/** 사용 배지는 캡션과 같은 수명을 공유한다. */
function AgentObjectiveMarks({ context }: { readonly context: ObjectiveMenuContext }) {
  const t = getT(context.language);
  const using = useObjectiveUse(context.objectiveRecord.id);
  return (
    <span className="agent-objective-marks">
      <ObjectiveUseBadge active={using.computer} kind="computer" label={t("terminal.experiments.computerUse")} />
      <ObjectiveUseBadge active={using.browser} kind="browser" label={t("terminal.browser.agentUsing")} />
    </span>
  );
}

export const browserServices = { pushComposerInbox };
