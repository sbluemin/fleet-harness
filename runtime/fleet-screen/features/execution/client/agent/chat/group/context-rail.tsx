import * as React from "react";

import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useConsoleState } from "../../../../../../core/client/src/hooks/use-store.js";
import { selectNestedBody } from "../../../../../../core/client/src/integration/store.js";
import { useConsoleLocale, useT } from "../../../../../../core/client/src/i18n/index.js";
import { useViewMode } from "../../../../../../core/client/src/integration/view-mode-store.js";
import { useAvatarAccent } from "../../../../../workspace/client/avatar-accent.js";
import { ObjectiveAvatar, objectiveRecordMongleState } from "../../../../../workspace/client/avatars.js";
import { useConversationClusters } from "../../../../../workspace/client/conversation/conversation-slots.js";
import { registerContextRailProvider, type ContextRailProvider } from "../../../../../workspace/client/conversation/context-rail/registry.js";
import type { ContextRailExtraItem, ContextRailMeasure, ContextRailSession } from "../../../../../workspace/shared/context-rail.js";
import {
  isCommanderObjectivePanelVisible,
  toggleCommanderObjectivePanel,
  useCommanderObjectivePanelState,
  useObjectivePanelDrawerMode,
} from "../../../../../commodore/client/commodore-objective-panel-store.js";
import { getT as getCommodoreT } from "../../../../../commodore/client/i18n/index.js";
import { livePersonHolds } from "../../../../../objectives/client/board-commodore.js";
import { findAnyObjective, subscribeObjectiveOrFinished } from "../../../../../objectives/client/objectives-state.js";
import { openObjectiveDetail } from "../../../../../objectives/client/unified-detail-nav.js";
import type { AgentChatContext } from "../chat-events.js";
import { setCommanderLedger } from "./commander-ledger.js";
import { useGroupClusters, useGroupConversationStatus, useParticipantContexts } from "../group-timeline-store.js";

const GoalsChipGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <circle cx="8" cy="8" r="2.3" />
  </svg>
);

function openGroupLedger(rootId: string, objectiveId: string | null): void {
  const commander = objectiveId === rootId;
  setCommanderLedger(rootId, commander);
  selectNestedBody(rootId, commander ? null : objectiveId);
}

/**
 * 목표(Objective) 대화의 컨텍스트 레일 제공자. 지휘관 카드 하나와 구성원마다 카드 하나를 낸다 — 내용은 원장의 컨텍스트 창과 같은 내역이다.
 * 구성원 원장을 보는 중이면 그 구성원이 보는 세션(`focus`)이라 맨 위에 펼쳐진다. 채팅으로 열리지 않은 목표(터미널)는 그릴 컨텍스트가 없다.
 */
const ObjectiveContextRail: ContextRailProvider = ({ scope, children }) => {
  const t = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const ct = getCommodoreT(language);
  const state = useConsoleState();
  const faceClusters = useConversationClusters();
  const desktop = useViewMode().effective !== "mobile";
  const clusters = useGroupClusters();
  const root = scope.kind === "objective" ? scope.objectiveId : null;
  const accent = useAvatarAccent(root ? objectiveRecordAvatarKey(root) : null);
  const rootRecord = root !== null ? state.objectiveRecords.find((record) => record.id === root) ?? null : null;
  const nested = root !== null ? state.nestedObjectiveRecords.filter((record) => record.parentObjectiveId === root) : [];
  const { isDrawer: isDrawerViewport } = useObjectivePanelDrawerMode();
  useCommanderObjectivePanelState();
  const liveObjective = React.useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => (root ? findAnyObjective(root) : null),
    () => null,
  );
  const groupStatus = useGroupConversationStatus(
    rootRecord ?? { id: root ?? "", commodoreId: "", parentObjectiveId: undefined },
    nested.length > 0,
  );
  // 첫 방문 서버의 그룹 판정 전에는 레일 구독이 소켓을 먼저 열지 않게 기다린다.
  const contexts = useParticipantContexts(root !== null && rootRecord !== null && groupStatus !== "unknown" ? root : null);
  const faceOf = (id: string, role: "commander" | "member") => {
    const record = state.nestedObjectiveRecords.find((item) => item.id === id) ?? state.objectiveRecords.find((item) => item.id === id);
    const objectiveRecord = record ?? { id, ...(role === "member" && root ? { parentObjectiveId: root } : {}) };
    // 시작 전(fresh) 반투명은 사이드바·타임라인의 수명 표현이다. 칩은 측정 전을 점선 링과 — 로만 말하므로 여기서만 쉼 얼굴로 그린다.
    const face = objectiveRecordMongleState(id, state, faceClusters);
    return <ObjectiveAvatar objectiveRecord={objectiveRecord} state={face === "fresh" ? "idle" : face} size={26} label="" decorative />;
  };
  if (scope.kind !== "objective" || root === null || !rootRecord) return null;
  const board = clusters.find((cluster) => cluster.conversation?.objectiveId === root)?.conversation;
  const nestedIds = new Set(nested.map((record) => record.id));
  const sessions: ContextRailSession[] = [{
    id: root,
    name: board ? t("cluster.picker.coordinator") : rootRecord.title,
    role: "commander",
    measure: measureOf(contexts.get(root) ?? null),
    focus: scope.bodyObjectiveId === root,
    avatar: faceOf(root, "commander"),
    ...(scope.bodyObjectiveId !== root ? {
      actions: [{
        id: "return-group",
        label: t("conversation.rail.returnGroup"),
        onPress: () => { openGroupLedger(root, null); },
      }],
    } : {}),
  }];
  const seen = new Set<string>([root]);
  for (const member of board?.members ?? []) {
    if (!member.objectiveId || seen.has(member.objectiveId)) continue;
    seen.add(member.objectiveId);
    const memberId = member.objectiveId;
    const hasSession = nestedIds.has(memberId);
    const viewing = scope.bodyObjectiveId === memberId;
    sessions.push({
      id: memberId,
      name: member.name,
      role: "member",
      measure: measureOf(contexts.get(memberId) ?? null),
      focus: viewing,
      avatar: faceOf(memberId, "member"),
      actions: [hasSession ? {
        id: "ledger",
        label: viewing ? t("conversation.rail.returnGroup") : t("conversation.rail.openLedger"),
        active: viewing,
        onPress: () => { openGroupLedger(root, viewing ? null : memberId); },
      } : {
        id: "crew",
        label: t("conversation.rail.viewCrew"),
        onPress: () => { openObjectiveDetail({ objectiveId: root, section: "members" }); },
      }],
    });
  }
  for (const record of nested) {
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    const viewing = scope.bodyObjectiveId === record.id;
    sessions.push({
      id: record.id,
      name: record.title,
      role: "member",
      measure: measureOf(contexts.get(record.id) ?? null),
      focus: viewing,
      avatar: faceOf(record.id, "member"),
      actions: [{
        id: "ledger",
        label: viewing ? t("conversation.rail.returnGroup") : t("conversation.rail.openLedger"),
        active: viewing,
        onPress: () => { openGroupLedger(root, viewing ? null : record.id); },
      }],
    });
  }
  const extras: ContextRailExtraItem[] = [];
  if (desktop && (board !== undefined || liveObjective !== null)) {
    const panelOpen = isCommanderObjectivePanelVisible(isDrawerViewport);
    const missions = liveObjective?.missions ?? [];
    const doneMissions = missions.filter((mission) => mission.done !== null).length;
    const statusText = liveObjective?.done
      ? ct("commodore.panel.statusDone")
      : liveObjective?.awaitingReview
        ? ct("commodore.panel.statusReview")
        : ct("commodore.panel.statusRunning");
    const bubbleDetail = missions.length > 0
      ? `${statusText} · ${ct("commodore.panel.missionsCount", { done: doneMissions, total: missions.length })}`
      : statusText;
    const hasPersonHold = liveObjective !== null && livePersonHolds(liveObjective).length > 0;
    extras.push({
      id: "goals",
      label: panelOpen ? ct("commodore.panel.closeToggle") : ct("commodore.panel.openToggle"),
      icon: <GoalsChipGlyph />,
      value: ct("commodore.tasks.goals"),
      dot: hasPersonHold,
      pressed: panelOpen,
      onPress: () => toggleCommanderObjectivePanel(isDrawerViewport),
      bubbleTitle: liveObjective?.title || rootRecord.title || ct("commodore.tasks.goals"),
      bubbleDetail,
      panelTitle: ct("commodore.tasks.goals"),
      render: () => null,
    });
  }
  // 기록된 목표의 데스크톱 대화는 공급자별 쿼터 링을 입력창 위 줄 대신 레일 카드 맨 아래(브라우저 칩 아래)에 세운다.
  return <>{children(sessions, extras.length > 0 ? extras : undefined, { accent, quota: desktop && board?.recordedObjective === true })}</>;
};

/** 원장의 문맥 상태를 레일 카드의 측정으로 옮긴다. 한 턴도 측정되지 않았으면(내역이 비고 총량이 없다) 측정 전이다. */
export function measureOf(context: AgentChatContext | null): ContextRailMeasure | null {
  if (!context) return null;
  const occupied = context.liveTotal ?? context.total;
  if (occupied <= 0 && context.slices.length === 0) return null;
  return {
    occupied,
    max: context.max,
    ...(context.reserved !== undefined ? { reserved: context.reserved } : {}),
    ...(context.compactAt !== undefined ? { compactAt: context.compactAt } : {}),
    slices: context.slices,
    memoryFiles: context.memoryFiles,
    mcpTools: context.mcpTools,
    skills: context.skills,
  };
}

export function registerObjectiveContextRail(): () => void {
  return registerContextRailProvider(ObjectiveContextRail);
}
