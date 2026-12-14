import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import { useCommodoreOpenUIPort } from "./openui-ports.js";
import { commodoreName, renameCommodore, subscribeCommodorePruned, useCommodoreName } from "./commodore-state.js";
import { subscribeCommodoreLifecycle } from "./commodore-delete-events.js";
import { subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import type { ObjectiveRecord } from "../../../core/client/src/integration/types.js";
import type { AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import type { ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { ObjectiveCluster } from "../../objectives/shared/objective-clusters.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import type { ConversationSurfaceDescriptor } from "../../workspace/shared/conversation-surfaces.js";

import { actionFailureWord } from "./commodore-chat.js";
import { CommodoreChatPane } from "./commodore-chat-pane.js";
import { attachToCommodoreComposer, CommodoreDescription, fillCommodoreComposerDraft } from "./commodore-inbox-section.js";
import { useCommodoreChatWidth } from "./commodore-chat-width.js";
import { CommodoreObjectivePanel } from "./commodore-objective-panel.js";
import {
  hasActiveCommanderSession,
  isObjectivePanelDockedOpen,
  subscribeObjectivePanel,
} from "./commodore-objective-panel-store.js";
import { useCommodoreReferenceHost } from "./commodore-reference-input.js";
import { commodoreMongleState } from "./commodore-header.js";
import { CommodoreMapScreen } from "./commodore-map/map-view.js";
import { CommodoreMapToggle } from "./commodore-map/map-toggle.js";
import { formatMemoryReviewDraft, mapPanelFacts } from "./commodore-map/map-panel.js";
import { readCommodoreMapMode, requestCommodoreMapEdit, setCommodoreMapMode, setCommodoreMapSelection, subscribeCommodoreMapMode, useCommodoreMapEditRequest, useCommodoreMapMode } from "./commodore-map/map-mode.js";
import { COMMODORE_INBOX_SECTION_ID, openCommodoreMobile, readCommodore, subscribeCommodore, useCommodore, useCommodoreMemory } from "./commodore-state.js";
import { openCommanderConversation } from "../../workspace/client/commander-tab/commander-navigation.js";
import { useCommandBoardAsk } from "../../workspace/client/command-board/command-board-store.js";
import { useConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import { useTheaterInboxState } from "../../workspace/client/theater-inbox/store.js";
import { readCommodoreSidebarLayout, setZoneCommodore, subscribeCommodoreList, useZoneCommodore } from "./commodore-list.js";
import { commodoreSectionName } from "./sidebar-sections.js";
import {
  COMMODORE_SURFACE_ID,
  COMMODORE_UUID,
  consumeCommodoreReveal,
  openCommodoreConversation,
  openCommodoreTheaterSettings,
  readCommodoreConversationParams,
  useCommodoreReveal,
} from "./commodore-conversation-nav.js";
import { getT } from "./i18n/index.js";
import { commodoreContextSession } from "./commodore-context.js";
import { ComputerScreenShare, type ComputerScreenShareActorTarget } from "../../computer-use/client/computer-screen-share.js";
import { ShareStackHost } from "../../../foundation/share-card/index.js";
import { useGroupClusters } from "../../execution/client/agent/chat/group-timeline-store.js";
import { BrowserTabPreviewCard } from "../../browser/client/browser-tab-preview.js";
import { SpeakerMark } from "../../execution/client/agent/chat/group/speaker-mark.js";
import { getGroupT } from "../../execution/client/agent/chat/group/group-chat-i18n.js";
import { findFinishedObjective, readTheater, subscribeObjective, useObjectiveTheater } from "./board.js";

/**
 * 대화 중심 화면(Console 실험 기능)의 사령관 — 가운데 칸에 기록과 입력이 서고, 우측 사이드바 없이 채팅창 내부에
 * 정체성(상단 pill 프로필 팝오버), 목표·루틴(우측 부유 엣지 스택), 신경망 상세(지도 무대 안 부유 글래스 인스펙터)가 통합된다.
 * 데이터·쓰기 경로는 Inbox 시트와 같은 사령관 상태이고, 여닫기는 SDK 능력(`ctx.conversation`)만 쓴다.
 */

export {
  COMMODORE_SURFACE_ID,
  commodoreHomeTheater,
  commodoreRailTab,
  connectCommodoreConversation,
  isCommodoreConversationActive,
  isCommodoreConversationOpen,
  isCommodoreConversationSelected,
  openCommodoreConversation,
  openCommodoreLog,
  openCommodoreMap,
  openCommodoreTasksPanel,
  openCommodoreTheaterSettings,
  revealCommodoreTurn,
  subscribeCommodoreConversationActive,
  useCommodoreConversationActive,
  type CommodoreConversationOptions,
} from "./commodore-conversation-nav.js";

/**
 * 지금 다루는 사령관(작전 구역 사령관)을 따라 둔다 — 가운데 칸에 선 사령관 대화가 먼저, 대화가 없으면 기억한 사령관, 그다음 열린
 * Inbox 의 사령관이다. 새 세션 진입이 이 값을 읽는다. Theater 목록은 설정 탭 맨 위에 있어 따로 탭을 세우지 않는다.
 */
export function CommodoreZoneHost(): null {
  const selection = useConversationSurface();
  const inbox = useTheaterInboxState();
  const zone = useZoneCommodore();
  const fromSelection = selection?.surfaceId === COMMODORE_SURFACE_ID && typeof selection.params.commodoreId === "string" ? selection.params.commodoreId : null;
  const fromInbox = inbox !== null && COMMODORE_UUID.test(inbox.theaterId) ? inbox.theaterId : null;
  const commodoreId = fromSelection ?? (selection === null ? zone ?? fromInbox : fromInbox);
  useEffect(() => {
    if (commodoreId && COMMODORE_UUID.test(commodoreId)) setZoneCommodore(commodoreId);
  }, [commodoreId]);
  return null;
}

/* ── 사령관 원장 — 가운데 칸의 읽기 전용 턴 기록 ─────────────────────── */

/**
 * 원장을 연 Theater — 그룹 대화의 지휘관 원장처럼 가운데 칸 상태로만, 페이지 수명 동안 쥔다(저장하지 않고 다른 표면과 나누지 않는다).
 * 원장은 채팅뷰와 같은 펼친 턴 기록(`ctx.chat.Transcript` + `commodoreChatEntries`)이다 — 턴 중 주입·대기·다시 실음이 그 어휘로 선다.
 */
const ledgers = new Set<string>();
const ledgerListeners = new Set<() => void>();

subscribeCommodorePruned((commodoreId) => {
  if (ledgers.delete(commodoreId)) {
    for (const listener of ledgerListeners) listener();
  }
});
subscribeCommodoreLifecycle((event) => {
  if (event.op !== "removed") return;
  let changed = ledgers.delete(event.commodoreId);
  for (const theaterId of event.theaterIds) {
    if (ledgers.delete(theaterId)) changed = true;
  }
  if (changed) {
    for (const listener of ledgerListeners) listener();
  }
});
subscribeActiveServer((_store, reason) => {
  if (reason === "switch" && ledgers.size > 0) {
    ledgers.clear();
    for (const listener of ledgerListeners) listener();
  }
}, { immediate: false });

function setCommodoreLedger(theaterId: string, open: boolean): void {
  if (ledgers.has(theaterId) === open) return;
  if (open) ledgers.add(theaterId); else ledgers.delete(theaterId);
  for (const listener of ledgerListeners) listener();
}

function useCommodoreLedger(theaterId: string): boolean {
  return useSyncExternalStore(
    (listener) => { ledgerListeners.add(listener); return () => { ledgerListeners.delete(listener); }; },
    () => ledgers.has(theaterId),
    () => false,
  );
}

/* ── 실패 한 줄 — 가운데 본문과 머리 pill 옆 지우기 단추가 함께 쓴다 ─────────── */

const failures = new Map<string, string>();
const failureListeners = new Set<() => void>();
// 실패 줄이 지금 서 있는 Theater — 본문이 세운다. 닫히거나 다른 Theater 로 바뀐 뒤에 끝난 요청의 실패는 적지 않는다
// (모듈 공유라 적으면 다음에 열 때 지난 실패가 선다).
const liveFailureLines = new Map<string, number>();

function setConversationFailure(theaterId: string, failure: string | null): void {
  if (failure !== null && !liveFailureLines.has(theaterId)) return;
  if ((failures.get(theaterId) ?? null) === failure) return;
  if (failure === null) failures.delete(theaterId);
  else failures.set(theaterId, failure);
  for (const listener of failureListeners) listener();
}

function useConversationFailure(theaterId: string): string | null {
  useEffect(() => {
    liveFailureLines.set(theaterId, (liveFailureLines.get(theaterId) ?? 0) + 1);
    return () => {
      const left = (liveFailureLines.get(theaterId) ?? 1) - 1;
      if (left > 0) liveFailureLines.set(theaterId, left);
      else liveFailureLines.delete(theaterId);
      setConversationFailure(theaterId, null);
    };
  }, [theaterId]);
  return useSyncExternalStore(
    (listener) => { failureListeners.add(listener); return () => { failureListeners.delete(listener); }; },
    () => failures.get(theaterId) ?? null,
    () => null,
  );
}

/* ── 가운데 칸 ─────────────────────────────────────────────────────────── */

const readParams = readCommodoreConversationParams;

/** 사령관 채팅 화면공유 카드의 조작자(사령관 자기 자신·소속 지휘관·구성원)를 표식·이름으로 푼다. */
export function resolveCommodoreShareSpeaker({
  participantId,
  target,
  commodoreId,
  commodoreLabel,
  language,
  boardObjectives,
  clusters,
  objectiveRecords,
  nestedObjectiveRecords,
}: {
  readonly participantId: string;
  readonly target: ComputerScreenShareActorTarget;
  readonly commodoreId: string;
  readonly commodoreLabel: string;
  readonly language: "en" | "ko";
  readonly boardObjectives: readonly { readonly id: string; readonly title: string }[];
  readonly clusters: readonly ObjectiveCluster[];
  readonly objectiveRecords: readonly Pick<ObjectiveRecord, "id" | "title">[];
  readonly nestedObjectiveRecords: readonly Pick<ObjectiveRecord, "id" | "title" | "parentObjectiveId">[];
}): ConversationSpeaker {
  const groupT = getGroupT(language);
  if (target.ownerKind === "commodore" || (target.objectiveId === null && participantId === commodoreId)) {
    return { kind: "commodore", name: commodoreLabel, commodoreId };
  }

  const rootObjectiveId = target.objectiveId;
  const clusterForRoot = rootObjectiveId
    ? clusters.find((cluster) => cluster.root === rootObjectiveId || cluster.conversation?.objectiveId === rootObjectiveId)
    : undefined;
  const searchClusters = clusterForRoot
    ? [
      clusterForRoot,
      ...clusters.filter((cluster) => cluster !== clusterForRoot && cluster.commodoreId === commodoreId),
      ...clusters.filter((cluster) => cluster !== clusterForRoot && cluster.commodoreId !== commodoreId),
    ]
    : [
      ...clusters.filter((cluster) => cluster.commodoreId === commodoreId),
      ...clusters.filter((cluster) => cluster.commodoreId !== commodoreId),
    ];

  const findClusterMember = (): ConversationSpeaker | null => {
    for (const cluster of searchClusters) {
      const convMember = cluster.conversation?.members.find((member) => member.objectiveId === participantId);
      if (convMember) {
        const name = convMember.name.trim();
        if (name) return { kind: "member", objectiveId: participantId, name, ...(convMember.mark ? { mark: convMember.mark } : {}) };
      }
      const member = cluster.members.find((item) => item.objectiveId === participantId);
      if (member) {
        const name = member.name?.trim() || member.label.trim();
        if (name) {
          return {
            kind: "member",
            objectiveId: participantId,
            name,
            ...(member.tone ? { mark: { number: (member.order ?? 0) + 1, tone: member.tone } } : {}),
          };
        }
      }
    }
    return null;
  };

  const nestedRecord = nestedObjectiveRecords.find((record) => record.id === participantId) ?? null;
  const isMember = (rootObjectiveId !== null && participantId !== rootObjectiveId) || nestedRecord !== null;
  if (isMember) {
    const clusterSpeaker = findClusterMember();
    if (clusterSpeaker) return clusterSpeaker;
    const nestedTitle = nestedRecord?.title?.trim() ?? "";
    const shortId = participantId.slice(0, 8);
    const fallbackName = nestedTitle && nestedTitle !== shortId
      ? nestedTitle
      : `${groupT("group.member")} · ${participantId.slice(0, 6)}`;
    return { kind: "member", objectiveId: participantId, name: fallbackName };
  }

  // 지휘관(목표 루트) — 같은 사령관 아래 여러 지휘관을 구분할 수 있도록 목표 제목을 우선 쓴다.
  const commanderId = rootObjectiveId ?? participantId;
  const rawTitle = boardObjectives.find((objective) => objective.id === commanderId)?.title?.trim()
    || clusterForRoot?.title?.trim()
    || clusters.find((cluster) => cluster.root === commanderId || cluster.conversation?.objectiveId === commanderId)?.title?.trim()
    || objectiveRecords.find((record) => record.id === commanderId)?.title?.trim()
    || findFinishedObjective(commanderId)?.title?.trim()
    || "";
  const commanderName = !rawTitle || rawTitle.toLowerCase() === "commander"
    ? groupT("group.commander")
    : rawTitle;
  return { kind: "commander", objectiveId: commanderId, name: commanderName };
}

/** 사령관 대화(데스크톱·모바일 공통)의 화면공유 미리보기 — 사령관 자신·소속 지휘관·구성원별 조작자 칩을 그린다. */
export function CommodoreComputerScreenShare({
  commodoreId,
  language,
  className = "is-commodore",
}: {
  readonly commodoreId: string;
  readonly language: "en" | "ko";
  readonly className?: string;
}) {
  const t = getT(language);
  const groupT = getGroupT(language);
  const commodoreLabel = useCommodoreName(commodoreId, t);
  const board = useObjectiveTheater(commodoreId);
  const clusters = useGroupClusters();
  const consoleState = useConsoleState();
  const renderActor = useCallback((participantId: string, target: ComputerScreenShareActorTarget) => {
    const speaker = resolveCommodoreShareSpeaker({
      participantId,
      target,
      commodoreId,
      commodoreLabel,
      language,
      boardObjectives: board.objectives,
      clusters,
      objectiveRecords: consoleState.objectiveRecords,
      nestedObjectiveRecords: consoleState.nestedObjectiveRecords,
    });
    return (
      <span className="group-share-actor" data-share-actor-kind={speaker.kind}>
        <span className="group-share-actor-dot" aria-hidden="true" />
        <SpeakerMark speaker={speaker} size="sm" />
        <span className="group-share-actor-label">{groupT("group.share.actor", { name: speaker.name })}</span>
      </span>
    );
  }, [commodoreId, commodoreLabel, language, board.objectives, clusters, consoleState.objectiveRecords, consoleState.nestedObjectiveRecords, groupT]);
  return (
    <ComputerScreenShare
      commodoreId={commodoreId}
      className={className}
      actor={renderActor}
    />
  );
}

const RAW_PREVIEW_UUID = /^(?:commodore:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanPreviewName(raw: string | null | undefined, genericRole?: string): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || RAW_PREVIEW_UUID.test(trimmed)) return "";
  if (genericRole && (trimmed.toLowerCase() === genericRole || trimmed.toLowerCase() === "commodore" || trimmed.toLowerCase() === "commander" || trimmed.toLowerCase() === "member")) {
    return "";
  }
  return trimmed;
}

/** 사령관 채팅 브라우저 미리보기 카드들의 조작자(사령관 자신·소속 지휘관·구성원) 표식·이름을 한 번에 푼다. */
export function resolveCommodoreBrowserPreviewSpeakers({
  previews,
  commodoreId,
  commodoreLabel,
  language,
  boardObjectives,
  clusters,
}: {
  readonly previews: readonly BrowserChatPreview[];
  readonly commodoreId: string;
  readonly commodoreLabel: string;
  readonly language: "en" | "ko";
  readonly boardObjectives: readonly { readonly id: string; readonly title: string }[];
  readonly clusters: readonly ObjectiveCluster[];
}): readonly ConversationSpeaker[] {
  const groupT = getGroupT(language);
  const roleNames = {
    commodore: groupT("group.commodore"),
    commander: groupT("group.commander"),
    member: groupT("group.member"),
  };
  const boardTitles = new Map(boardObjectives.map((objective) => [objective.id, objective.title]));
  const ownedClusters = new Map<string, ObjectiveCluster>();
  for (const cluster of clusters) {
    if (cluster.commodoreId !== commodoreId) continue;
    if (cluster.root) ownedClusters.set(cluster.root, cluster);
    if (cluster.conversation?.objectiveId) ownedClusters.set(cluster.conversation.objectiveId, cluster);
  }

  const baseEntries = previews.map((preview) => {
    if (preview.ownerId === preview.spaceId) {
      const name = cleanPreviewName(preview.actorLabel, roleNames.commodore.toLowerCase()) || commodoreLabel;
      return { preview, objectiveTitle: "", speaker: { kind: "commodore", name, commodoreId } as ConversationSpeaker };
    }
    const cluster = ownedClusters.get(preview.ownerId);
    const objectiveTitle = cleanPreviewName(boardTitles.get(preview.ownerId), roleNames.commander.toLowerCase())
      || cleanPreviewName(cluster?.title, roleNames.commander.toLowerCase());
    if (preview.participantId === preview.ownerId) {
      const name = cleanPreviewName(preview.actorLabel, roleNames.commander.toLowerCase())
        || objectiveTitle
        || `${roleNames.commander} · ${preview.ownerId.slice(0, 6)}`;
      return { preview, objectiveTitle, speaker: { kind: "commander", objectiveId: preview.ownerId, name } as ConversationSpeaker };
    }
    const convMember = cluster?.conversation?.members.find((member) => member.objectiveId === preview.participantId);
    const rawMember = cluster?.members.find((member) => member.objectiveId === preview.participantId);
    const mark = convMember?.mark
      ?? (rawMember?.tone ? { number: (rawMember.order ?? 0) + 1, tone: rawMember.tone } : undefined);
    const name = cleanPreviewName(convMember?.name, roleNames.member.toLowerCase())
      || cleanPreviewName(rawMember?.name || rawMember?.label, roleNames.member.toLowerCase())
      || cleanPreviewName(preview.actorLabel, roleNames.member.toLowerCase())
      || `${roleNames.member} · ${preview.participantId.slice(0, 6)}`;
    return {
      preview,
      objectiveTitle,
      speaker: { kind: "member", objectiveId: preview.participantId, name, ...(mark ? { mark } : {}) } as ConversationSpeaker,
    };
  });

  const baseCounts = new Map<string, number>();
  for (const entry of baseEntries) {
    const key = entry.speaker.name.toLowerCase();
    baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
  }

  return baseEntries.map((entry) => {
    const baseKey = entry.speaker.name.toLowerCase();
    if ((baseCounts.get(baseKey) ?? 0) <= 1) return entry.speaker;
    const sameBase = baseEntries.filter((other) => other.speaker.name.toLowerCase() === baseKey);
    const withObjective = (item: (typeof baseEntries)[number]) => (
      item.objectiveTitle && item.objectiveTitle.toLowerCase() !== item.speaker.name.toLowerCase()
        ? `${item.speaker.name} · ${item.objectiveTitle}`
        : item.speaker.name
    );
    const candidate = withObjective(entry);
    if (
      candidate !== entry.speaker.name
      && sameBase.filter((other) => withObjective(other).toLowerCase() === candidate.toLowerCase()).length <= 1
    ) {
      return { ...entry.speaker, name: candidate };
    }
    const roleOf = (kind: ConversationSpeaker["kind"]) => (
      kind === "commodore" ? roleNames.commodore : kind === "commander" ? roleNames.commander : roleNames.member
    );
    if (sameBase.some((other) => other.speaker.kind !== entry.speaker.kind)) {
      const withRole = `${candidate} · ${roleOf(entry.speaker.kind)}`;
      if (sameBase.filter((other) => `${withObjective(other)} · ${roleOf(other.speaker.kind)}`.toLowerCase() === withRole.toLowerCase()).length <= 1) {
        return { ...entry.speaker, name: withRole };
      }
    }
    return { ...entry.speaker, name: `${candidate} · ${entry.preview.participantId.slice(0, 6)}` };
  });
}

/** 사령관 채팅 전용 실시간 브라우저 탭 미리보기 — 사령관 자신·소속 지휘관·구성원별 조작자 칩을 그린다. */
export function CommodoreBrowserTabPreviews({
  commodoreId,
  language,
  className = "is-commodore",
}: {
  readonly commodoreId: string;
  readonly language: "en" | "ko";
  readonly className?: string;
}) {
  const t = getT(language);
  const commodoreLabel = useCommodoreName(commodoreId, t);
  const board = useObjectiveTheater(commodoreId);
  const clusters = useGroupClusters();
  const resolveActors = useCallback((previews: readonly BrowserChatPreview[]) => {
    const speakers = resolveCommodoreBrowserPreviewSpeakers({
      previews,
      commodoreId,
      commodoreLabel,
      language,
      boardObjectives: board.objectives,
      clusters,
    });
    return speakers.map((speaker) => ({
      label: speaker.name,
      chip: (
        <span className="group-share-actor browser-tab-preview-actor" data-share-actor-kind={speaker.kind} title={speaker.name}>
          <span className="group-share-actor-dot" aria-hidden="true" />
          <SpeakerMark speaker={speaker} size="sm" />
          <span className="browser-tab-preview-actor-label">{speaker.name}</span>
        </span>
      ),
    }));
  }, [commodoreId, commodoreLabel, language, board.objectives, clusters]);

  return (
    <BrowserTabPreviewCard
      commodoreId={commodoreId}
      className={className}
      resolveActors={resolveActors}
    />
  );
}

/**
 * 가운데 칸의 사령관 대화 — 공유 사령관 대화 본문(`CommodoreChatPane`) 위에 메인 창 전용
 * 신경망 지도(`CommodoreMapScreen`), 화면공유 미리보기,
 * 보드 행위·OpenUI 탐색 경로를 얹는다.
 */
function CommodoreConversationBody({ commodoreId, readOnly, startMap, language, onBack }: { readonly commodoreId: string; readonly readOnly: boolean; readonly startMap: { readonly node: string | null } | null; readonly language: "en" | "ko"; readonly onBack: () => void }) {
  const t = getT(language);
  const reveal = useCommodoreReveal(commodoreId);
  const boardAsk = useCommandBoardAsk(commodoreId);
  const activeBoardAsk = readOnly ? null : boardAsk;
  const failure = useConversationFailure(commodoreId);
  const setFailure = useCallback((next: string | null) => setConversationFailure(commodoreId, next), [commodoreId]);
  const ledgerOpen = useCommodoreLedger(commodoreId);
  const setLedgerOpen = useCallback((open: boolean) => setCommodoreLedger(commodoreId, open), [commodoreId]);

  // 다시 들어오면 채팅으로 시작한다 — 신경망으로 연 대화(없어진 「정보」 칸 주소)만 신경망에서 그 노드를 고른 채 시작한다.
  const startMapRef = useRef(startMap);
  startMapRef.current = startMap;
  useEffect(() => {
    const landing = startMapRef.current;
    if (!landing) { setCommodoreMapMode(commodoreId, "chat"); return; }
    setCommodoreMapMode(commodoreId, "map");
    setCommodoreMapSelection(commodoreId, landing.node);
  }, [commodoreId]);

  // 보드에서 질문으로 직행하면 원장·신경망 위에 가려지지 않게 대화 본문으로 돌아온다.
  useEffect(() => {
    if (!activeBoardAsk) return;
    setCommodoreLedger(commodoreId, false);
    setCommodoreMapMode(commodoreId, "chat");
  }, [activeBoardAsk, commodoreId]);

  const references = useCommodoreReferenceHost(t, commodoreId);
  const openUIOpen = useCommodoreOpenUIPort(commodoreId, undefined, openCommodoreConversation);
  // 행위 줄과 기록 참조는 가운데 칸의 목표 대화로 간다. 우측 사령관 패널의 열림은 바꾸지 않는다.
  const openBoardAction = useMemo<AgentConversationProps["openBoardAction"]>(() => ({
    label: t("commodore.trail.open"),
    open: (entry) => {
      if (entry.objectiveId.startsWith("commodore:")) references.open?.(entry.objectiveId);
      else if (entry.objectiveId) openCommanderConversation(commodoreId, entry.objectiveId);
    },
  }), [t, commodoreId, references]);

  const mapMode = useCommodoreMapMode(commodoreId);
  const editRequest = useCommodoreMapEditRequest(commodoreId);
  const [mapFailure, setMapFailure] = useState<string | null>(null);
  useEffect(() => { setMapFailure(null); }, [commodoreId]);
  const failMap = useCallback((error: unknown) => setMapFailure(actionFailureWord(t, error)), [t]);
  const clearMapFailure = useCallback(() => setMapFailure(null), []);
  const requestMapReview = useCallback((entry: MemoryEntry) => {
    fillCommodoreComposerDraft(commodoreId, formatMemoryReviewDraft(t, entry), { preserveExisting: true });
    setCommodoreMapMode(commodoreId, "chat");
  }, [commodoreId, t]);
  const openChatObjective = useCallback((objectiveId: string) => {
    openCommanderConversation(commodoreId, objectiveId);
  }, [commodoreId]);
  const openReportDetail = useCallback((objectiveId: string) => {
    openObjectiveDetail({ commodoreId, objectiveId });
  }, [commodoreId]);

  const { view } = useCommodore(commodoreId);
  const storedChatWidth = useCommodoreChatWidth();
  const chatWidth = readOnly ? undefined : storedChatWidth;
  const mapScreen = mapMode === "map" && view ? (
    <CommodoreMapScreen
      t={t}
      commodoreId={commodoreId}
      state={view.state}
      facts={mapPanelFacts(view.run, view.defaults.model)}
      floatingPanel
      onQuickEdit={(target) => { clearMapFailure(); requestCommodoreMapEdit(commodoreId, target); }}
      onPanelClear={clearMapFailure}
      editors={() => ({
        description: <CommodoreDescription key={commodoreId} t={t} commodoreId={commodoreId} description={view.state.description} {...(editRequest?.target === "desc" ? { autoEditKey: editRequest.nonce } : {})} onFail={failMap} onClear={clearMapFailure} />,
      })}
      failureLine={mapFailure ? <p className="objectives-commodore-failure" role="alert">{mapFailure}</p> : null}
      {...(readOnly ? {} : { onRequestReview: requestMapReview })}
      onOpenObjective={openChatObjective}
      onExit={() => setCommodoreMapMode(commodoreId, "chat")}
    />
  ) : null;

  return (
    <CommodoreChatPane
      commodoreId={commodoreId}
      language={language}
      readOnly={readOnly}
      onBack={onBack}
      reveal={reveal}
      onConsumeReveal={consumeCommodoreReveal}
      boardAsk={activeBoardAsk}
      onOpenReportObjective={openReportDetail}
      openBoardAction={openBoardAction}
      openUIOpen={openUIOpen}
      inlineWorking={readOnly ? false : "persistent"}
      composerTopEntries={!readOnly}
      composerSettings={!readOnly}
      chatWidth={chatWidth}
      composerActions={!readOnly}
      separateObjectives={!readOnly}
      ledgerOpen={ledgerOpen}
      onLedgerOpenChange={setLedgerOpen}
      failure={failure}
      onFailureChange={setFailure}
      alternateBody={mapScreen}
      afterLog={mapMode === "chat" ? (
        <ShareStackHost language={language}>
          <CommodoreComputerScreenShare commodoreId={commodoreId} language={language} />
          <CommodoreBrowserTabPreviews commodoreId={commodoreId} language={language} />
        </ShareStackHost>
      ) : null}
    />
  );
}

/* ── 상단 pill 프로필 팝오버 하단 — 설명 미리보기와 신경망 바로가기 ─────── */

export function CommodoreProfileFooter({ commodoreId, language, onClose }: { readonly commodoreId: string; readonly language: "en" | "ko"; readonly onClose: () => void }) {
  const t = getT(language);
  const { view } = useCommodore(commodoreId);
  const memory = useCommodoreMemory(commodoreId);
  const mapMode = useCommodoreMapMode(commodoreId);
  const description = view?.state.description.text.trim() ?? "";
  const memoryCount = memory.entries.length;
  return (
    <div className="commodore-profile-footer">
      {description ? <p className="commodore-profile-desc">{description}</p> : null}
      <div className="commodore-profile-meta">
        <span>{t("commodore.map.countMemory", { n: memoryCount })}</span>
        {mapMode !== "map" ? (
          <button
            type="button"
            className="commodore-profile-map-link"
            onClick={() => {
              onClose();
              setCommodoreMapMode(commodoreId, "map");
            }}
          >
            {description ? t("commodore.edge.editInMap") : t("commodore.edge.openMap")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Console 이 가운데 칸에 세우는 사령관 대화 — 우측 사이드바 없이 채팅창 내부에 정체성·목표·루틴·신경망을 통합한다. */
export const commodoreConversationSurface: ConversationSurfaceDescriptor = {
  id: COMMODORE_SURFACE_ID,
  pillOwner: (ctx) => {
    const params = readParams(ctx.params);
    return params ? { kind: "commodore", id: params.commodoreId } : null;
  },
  title: (ctx) => {
    const commodoreId = readParams(ctx.params)?.commodoreId ?? "";
    return commodoreName(commodoreId, getT(ctx.language));
  },
  subtitle: (ctx) => (readParams(ctx.params)?.readOnly ? getT(ctx.language)("commodore.conversation.readOnly") : null),
  // 상단 pill 프로필 팝오버에서 지휘관 이름처럼 그 자리에서 고친다 — 읽기 전용 대화는 고치지 않는다.
  rename: (ctx) => {
    const params = readParams(ctx.params);
    return params && !params.readOnly ? (title: string) => { void renameCommodore(params.commodoreId, title).catch(() => undefined); } : null;
  },
  profileFooter: (ctx, close) => {
    const params = readParams(ctx.params);
    return params && !params.readOnly ? <CommodoreProfileFooter commodoreId={params.commodoreId} language={ctx.language} onClose={close} /> : null;
  },
  avatar: (ctx) => {
    const params = readParams(ctx.params);
    if (!params) return null;
    // 모습은 사령관 UUID 열쇠로 읽고 쓴다 — 만들기 창·사이드바·폰 모습 시트와 같은 열쇠다.
    return { key: commodoreAvatarKey(params.commodoreId), role: "commodore", label: commodoreName(params.commodoreId, getT(ctx.language)), state: commodoreMongleState(readCommodore(params.commodoreId).view, readTheater(params.commodoreId).objectives) };
  },
  // 메인 데스크톱 사령관 대화(!readOnly)는 독립 아바타 + 이름 알약 헤더를 쓰고, 비우기·대화 폭은 입력창 오른쪽으로 옮긴다.
  avatarHeader: (ctx) => {
    const params = readParams(ctx.params);
    if (!params || params.readOnly) return null;
    const t = getT(ctx.language);
    const label = commodoreName(params.commodoreId, t);
    const { view } = readCommodore(params.commodoreId);
    const section = commodoreSectionName(readCommodoreSidebarLayout(), params.commodoreId);
    return {
      context: commodoreContextSession(params.commodoreId, label, view?.run?.context, t),
      section,
      titleTone: true,
      lead: {
        key: commodoreAvatarKey(params.commodoreId),
        role: "commodore",
        label,
        state: commodoreMongleState(view, readTheater(params.commodoreId).objectives),
      },
    };
  },
  subscribe: (listener) => {
    const offCommodore = subscribeCommodore(listener);
    const offBoard = subscribeObjective(listener);
    const offList = subscribeCommodoreList(listener);
    // 지도 모드 전환과 목표 패널 토글도 머리·스테이지 다시 그리기가 알아야 한다.
    const offMapMode = subscribeCommodoreMapMode(listener);
    const offObjectivePanel = subscribeObjectivePanel(listener);
    return () => { offCommodore(); offBoard(); offList(); offMapMode(); offObjectivePanel(); };
  },
  // 사령관 세션은 이 scope 로 Session 브라우저를 얻는다(Console 사령관 feature의 tools.browser). 호스트가 지구본·카드·칸을 그린다.
  sessionBrowser: (ctx) => {
    const params = readParams(ctx.params);
    if (!params) return null;
    // 플릿 브라우저의 주석·스크린샷은 이 대화의 사령관 입력창에 붙는다 — 읽기 전용(보관) 대화에는 입력창이 없다.
    return { scopeId: `commodore:${params.commodoreId}`, ...(params.readOnly || !params.theaterId ? {} : { attach: (files: readonly File[]) => attachToCommodoreComposer(params.commodoreId, files) }) };
  },
  // 목표에서 연 읽기 전용 기록에는 엣지 스택이 없으므로 기존 머리 줄 전환을 유지한다.
  toolbarTail: (ctx) => {
    const params = readParams(ctx.params);
    return params?.readOnly ? <CommodoreMapToggle commodoreId={params.commodoreId} language={ctx.language} placement="header" /> : null;
  },
  hideContextRail: (ctx) => {
    const params = readParams(ctx.params);
    return params?.readOnly === true && readCommodoreMapMode(params.commodoreId) === "map";
  },
  render: (ctx) => {
    const params = readParams(ctx.params);
    return params ? <CommodoreConversationBody commodoreId={params.commodoreId} readOnly={params.readOnly} startMap={params.map} language={ctx.language} onBack={ctx.close} /> : null;
  },
  sidePanel: (ctx) => {
    const params = readParams(ctx.params);
    if (!params || params.readOnly || readCommodoreMapMode(params.commodoreId) === "map") return null;
    return <CommodoreObjectivePanel commodoreId={params.commodoreId} theaterId={params.theaterId} language={ctx.language} />;
  },
  sidePanelOpen: (ctx) => {
    const params = readParams(ctx.params);
    if (!params || params.readOnly || readCommodoreMapMode(params.commodoreId) === "map") return false;
    return isObjectivePanelDockedOpen(params.commodoreId, hasActiveCommanderSession(readTheater(params.commodoreId).objectives));
  },
  // 소유 사령관의 도구 문맥과 대화 탐색 목록을 함께 쓴다.
  commodoreId: (ctx) => {
    const params = readParams(ctx.params);
    return params && !params.readOnly ? params.commodoreId : null;
  },
  // 이 대화는 그 Theater 의 Inbox 「사령관」 섹션을 대신한다.
  theater: (ctx) => {
    const params = readParams(ctx.params);
    return params ? { theaterId: params.commodoreId, inboxSection: COMMODORE_INBOX_SECTION_ID } : null;
  },
  onLeaveDesktop: ({ params }) => {
    const target = readParams(params);
    if (!target || target.readOnly) return;
    openCommodoreMobile("log", target.commodoreId, false);
  },
};
