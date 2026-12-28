import { readObjectiveLaunch } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { InPlaceNavigationContext } from "../../../../../workspace/client/conversation/in-place-navigation.js";
import { useConversationDockHeight } from "../../../../../workspace/client/conversation/conversation-dock-height.js";
import { OpenUINavigationContext } from "../../openui-boundary.js";
import type { ConversationSpeaker, GroupConversationActions } from "../../../../shared/conversation/types.js";
import * as React from "react";

import { useConsoleState } from "../../../../../../core/client/src/hooks/use-store.js";
import { getActiveServer } from "../../../../../../core/client/src/runtime/server-bucket.js";
import type { ObjectiveRecord } from "../../../../../../core/client/src/integration/types.js";
import {
  setConversationBodyRenderer,
  setConversationStandInComposer,
  type ConversationBodyContext,
} from "../../../../../workspace/client/conversation/conversation-slots.js";
import { stopAgentChatTurn } from "../../api.js";
import { CliFailureCard } from "../../../../../commodore/client/commodore-cli-status.js";
import { getT as getCommodoreT } from "../../../../../commodore/client/i18n/index.js";
import { useAllObjectiveUseRequests, type ObjectiveUseRequest } from "../../../../../computer-use/client/computer-screen-share.js";
import { BrowserActivityLines } from "../../../../../browser/client/browser-activity.js";
import { ChatFileDialog } from "../../chat-file-dialog.js";
import { MarkdownLinkBoundary } from "../../markdown-link-boundary.js";
import { useObjectiveLinks } from "../../objective-links.js";
import { useGroupClusters, useGroupConversationStatus, useGroupTimeline } from "../group-timeline-store.js";
import { DecisionCard, UseRequestGroupCard } from "./group-cards.js";
import { fillGroupComposerDraft, GroupComposer } from "./group-composer.js";
import { CommanderFlowConversation } from "./commander-flow.js";
import { useLocalizedSnapshot } from "./speaker-mark.js";
import { registerObjectiveContextRail } from "./context-rail.js";

/**
 * 그룹 대화를 대화 중심 화면에 끼운다 — 가운데 칸 본문 렌더러·컨텍스트 레일.
 *
 * 실행 기능의 설치 수명이 등록하고 걷는다(호스트 번들 안의 슬롯이라 플러그인 번들에서 부르지 않는다).
 * 본문은 `useGroupTimeline` 의 구독자일 뿐이고, 연결은 같은 설치 수명의 전역 관측이 쥔다.
 *
 * 가운데 칸 규칙:
 * - 목표 대화의 뿌리(지휘관)이거나 구성원을 가진 채팅 루트를 보고 있으면 그룹 대화가 선다 — 구성원이 아직 없는 지휘관도
 *   같은 화면이다. 루트의 기존 본문은 칸에 붙지 않으므로 본문 풀에서 주차되고(bodyLive=false) 자기 소켓을 열지 않는다.
 * - 목표가 아닌 1:1 채팅이거나 루트가 터미널(CLI)로 열려 있으면 기본 본문을 그대로 둔다.
 */
export function installGroupConversationSurface(): () => void {
  const disposeBody = setConversationBodyRenderer(renderConversationBody);
  const disposeComposer = setConversationStandInComposer((objectiveId, language) => <StandInComposer key={objectiveId} rootId={objectiveId} language={language} />);
  const disposeRail = registerObjectiveContextRail();
  return () => { disposeRail(); disposeComposer(); disposeBody(); };
}

function renderConversationBody(context: ConversationBodyContext): React.ReactNode {
  return <GroupConversationBody context={context} />;
}

/**
 * 첫 방문 서버의 `objectives/state` 판정이 끝나기 전(`"unknown"`)에는 소켓을 여는 `defaultBody`나 `RootBody`를
 * 세우지 않고 비워 둔 채 기다렸다가, 판정이 정해지면 한 번만 마운트한다.
 */
function GroupConversationBody({ context }: { readonly context: ConversationBodyContext }) {
  const status = useGroupConversationStatus(context.objectiveRecord, context.nestedObjectiveRecords.length > 0);
  if (status === "unknown") return null;
  if (status === "single") return <>{context.defaultBody}</>;
  // 데스크톱 가운데 칸의 그룹 대화는 루트(지휘관) Objective 본문 대신 선다 — 그 본문의 채팅 링크 경계를 잃지 않게 같은 길로 감싼다.
  const links: GroupLinkPorts = { navigate: context.navigate, ...(context.openObjectiveBrowser ? { openObjectiveBrowser: context.openObjectiveBrowser } : {}) };
  return <RootBody root={context.objectiveRecord} language={context.language} links={links} />;
}

/** 제독 대화창에 세우는 지휘관 대화. 가운데 칸과 같은 본문과 입력창이고, 폭이 좁으면 휴대폰의 세로 흐름으로 선다. */
export function CommanderConversation({ root, language, narrow, navigate }: {
  readonly root: ObjectiveRecord;
  readonly language: "en" | "ko";
  readonly narrow: boolean;
  readonly navigate: ConversationBodyContext["navigate"];
}) {
  return <RootBody root={root} language={language} phone={narrow} links={{ navigate }} />;
}

/** 모바일 Objective 화면의 그룹 대화 — 살아 있는 그룹 채팅 루트에서 0.31.0 수직 thread 문법으로 세운다. */
export function MobileGroupConversation({ root, language }: { readonly root: ObjectiveRecord; readonly language: "en" | "ko" }) {
  return <RootBody root={root} language={language} phone />;
}

/** 가운데 칸이 기본 본문 대신 그룹 대화를 세울 때 넘겨받는 링크 창구 — 기본 본문(루트 Objective 본문)이 받는 것과 같은 자리다. */
interface GroupLinkPorts {
  readonly navigate: ConversationBodyContext["navigate"];
  readonly openObjectiveBrowser?: () => void;
}

function RootBody({ root, language, phone = false, links }: { readonly root: ObjectiveRecord; readonly language: "en" | "ko"; readonly phone?: boolean; readonly links?: GroupLinkPorts }) {
  return links
    ? <GroupLinkBoundary root={root} language={language} ports={links}><RootConversation root={root} language={language} phone={phone} /></GroupLinkBoundary>
    : <RootConversation root={root} language={language} phone={phone} />;
}

/**
 * 그룹 대화의 링크 경계 — 루트(지휘관) Objective 의 1:1 채팅과 같은 길(useObjectiveLinks)이다: 파일·좌표 링크 분류와 열기, 왼클릭의 3행 카드
 * (Objective 브라우저 행은 이 대화의 오른쪽 칸), 수정키·가운데 클릭의 직접 열기. 문서 링크 라우터는 이 영역을 건너뛴다(`self`).
 */
function GroupLinkBoundary({ root, language, ports, children }: {
  readonly root: ObjectiveRecord;
  readonly language: "en" | "ko";
  readonly ports: GroupLinkPorts;
  readonly children: React.ReactNode;
}) {
  const { navigate, openObjectiveBrowser } = ports;
  const openCompanion = React.useCallback(() => openObjectiveBrowser?.(), [openObjectiveBrowser]);
  const links = useObjectiveLinks({ commodoreId: root.commodoreId, objectiveId: root.id, theaterId: root.theaterId, language, navigate, openCompanion });
  return (
    <MarkdownLinkBoundary className="group-chat-link-boundary" onClick={links.onLinkClick} onAuxClick={links.onLinkClick} fleetLink="self" openUIChoose={links.choose} {...links.fileLinks}>
      {children}
      {links.fileFeedback && <ChatFileDialog feedback={links.fileFeedback} language={language} dismiss={links.dismissFile} />}
      {links.card}
    </MarkdownLinkBoundary>
  );
}

/** 플러그인이 소유한 검증·저장·전달 경로만 노출한다. */
function useGroupConversationActions(rootObjectiveId: string | null): GroupConversationActions | null {
  return useGroupClusters().find((cluster) => cluster.conversation?.objectiveId === rootObjectiveId)?.conversation?.actions ?? null;
}

/** 답변 좌표는 원 요청의 objectiveId다. 그룹 뿌리로 바꾸지 않는다. */
function useGroupUseRequests(rootObjectiveId: string | null): readonly ObjectiveUseRequest[] {
  const state = useConsoleState();
  const requests = useAllObjectiveUseRequests();
  return React.useMemo(() => {
    if (!rootObjectiveId) return [];
    const ids = new Set([rootObjectiveId, ...state.nestedObjectiveRecords.filter((objectiveRecord) => objectiveRecord.parentObjectiveId === rootObjectiveId).map((objectiveRecord) => objectiveRecord.id)]);
    return requests.filter((request) => ids.has(request.objectiveId));
  }, [rootObjectiveId, state.nestedObjectiveRecords, requests]);
}

function RootConversation({ root, language, phone = false }: { readonly root: ObjectiveRecord; readonly language: "en" | "ko"; readonly phone?: boolean }) {
  const snapshot = useLocalizedSnapshot(useGroupTimeline(root.id), language);
  const actions = useGroupConversationActions(root.id);
  const useRequests = useGroupUseRequests(root.id);
  const clusters = useGroupClusters();
  const conversation = clusters.find((cluster) => cluster.conversation?.objectiveId === root.id)?.conversation;
  const here = React.useContext(InPlaceNavigationContext);
  const board = conversation?.openUIOpen;
  const openUIOpen = React.useMemo(() => here && board ? {
    ...board,
    open: (target: Parameters<typeof board.open>[0], at: Parameters<typeof board.open>[1]) => {
      if (target.kind !== "objective") board.open(target, at);
      else if (board.accepts(target)) here.openObjective(target.id);
    },
  } : board, [board, here]);
  // 답이 받아들여진 요청은 보드가 요청을 걷기 전에도 카드를 내린다. 답은 보드가 결정으로 남긴 대화 줄로 그 시각 자리에 선다.
  const [answered, setAnswered] = React.useState<readonly string[]>([]);
  React.useEffect(() => setAnswered([]), [root.id]);
  const cliT = getCommodoreT(language);
  const commander = snapshot.participants.find((participant) => participant.speaker.kind === "commander")?.speaker ?? null;
  const decision = snapshot.decision && !answered.includes(snapshot.decision.id) ? snapshot.decision : null;
  const resendCliFailure = React.useCallback(() => {
    if (!actions || !snapshot.cliFailurePrompt) return;
    void actions.send({ kind: "commander" }, snapshot.cliFailurePrompt).catch(() => {});
  }, [actions, snapshot.cliFailurePrompt]);
  const cards = (
    <>
      {decision ? (
        <DecisionCard
          decision={decision}
          actions={actions}
          asker={commander}
          language={language}
          onAnswered={(id) => setAnswered((current) => (current.includes(id) ? current : [...current, id]))}
        />
      ) : null}
      {useRequests.map((request) => <UseRequestGroupCard key={request.id} request={request} />)}
      {snapshot.cliFailure ? (
        <CliFailureCard
          t={cliT}
          cause={snapshot.cliFailure}
          {...(readObjectiveLaunch(root).model ? { model: readObjectiveLaunch(root).model } : {})}
          canResend={Boolean(actions && snapshot.cliFailurePrompt)}
          onResend={resendCliFailure}
        />
      ) : null}
    </>
  );
  // 답 단추(OpenUI)는 이 말의 화자에게 기존 대화 전송 계약으로 보낸다. 초안 단추는 보내지 않고 입력창에 채운다.
  // 보드의 소식마다 동작이 새 객체로 온다. 누를 때 최신 것을 읽어, 지난 루프를 다시 그리지 않는다.
  const actionsRef = React.useRef(actions);
  actionsRef.current = actions;
  const sendOpenUI = React.useCallback((text: string, speaker: ConversationSpeaker) => {
    void actionsRef.current?.send({ kind: speaker.kind === "commodore" ? "commodore" : "commander" }, text).catch(() => {});
  }, []);
  const draftOpenUI = React.useCallback((text: string) => {
    fillGroupComposerDraft(root.id, text);
  }, [root.id]);
  const composer = (
    <GroupComposer
      key={root.id}
      rootObjectiveId={root.id}
      snapshot={snapshot}
      actions={actions}
      language={language}
      cliFailure={snapshot.cliFailure ?? null}
      onStopOne={stopOne}
    />
  );
  return (
    <OpenUINavigationContext.Provider value={openUIOpen ?? null}>
      <CommanderFlowConversation
        snapshot={snapshot}
        language={language}
        variant={phone ? "thread" : "canvas"}
        awaitingCheckpoint={Boolean(decision) || useRequests.length > 0}
        cards={cards}
        composer={composer}
        browserNotice={<BrowserActivityLines objectiveId={root.id} />}
        {...(actions ? { onOpenUISend: sendOpenUI, onOpenUIDraft: draftOpenUI } : {})}
      />
    </OpenUINavigationContext.Provider>
  );
}

/**
 * 아직 서지 않은(시작 전) 또는 보관된(완료한) 지휘관 자리의 입력창 — 플러그인 대화가 자리를 고르고, 입력창은 그 id 의 묶음 대화 계약으로
 * 같은 그룹 입력창이 선다. 일하는 참여자가 없으므로 정지는 서지 않는다.
 */
export function StandInComposer({ rootId, language }: { readonly rootId: string; readonly language: "en" | "ko" }) {
  const dockRef = React.useRef<HTMLDivElement | null>(null);
  useConversationDockHeight(dockRef);
  const snapshot = useLocalizedSnapshot(useGroupTimeline(rootId), language);
  const actions = useGroupConversationActions(rootId);
  return <div ref={dockRef} className="group-standin-dock">
    <GroupComposer rootObjectiveId={rootId} snapshot={snapshot} actions={actions} language={language} onStopOne={stopOne} />
  </div>;
}

/** 한 명 정지 — 기존 실행 중 중지 경로(채팅 턴만 닫는다. 백그라운드 작업은 그대로). */
function stopOne(speaker: ConversationSpeaker): Promise<void> {
  return speaker.objectiveId ? stopAgentChatTurn(speaker.objectiveId, undefined, getActiveServer()) : Promise.resolve();
}
