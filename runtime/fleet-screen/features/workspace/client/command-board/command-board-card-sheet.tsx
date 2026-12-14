import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type AnimationEvent as ReactAnimationEvent, type ReactNode } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { BriefMarkdown } from "@fleet-console/markdown/brief";
import "@fleet-console/markdown/styles.css";

import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import {
  missionTitle,
  type Objective,
  type ObjectiveCriterionProposal,
  type ObjectiveMission,
  type ObjectiveResult,
  type PersonHoldTarget,
} from "@fleet-console/protocol/features/objectives/shared/types";
import type { SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useAvatarAccent } from "../avatar-accent.js";
import { revealCommodoreTurn } from "../../../commodore/client/commodore-conversation-nav.js";
import { useCommodore, loadCommodore, loadTranscript, transcriptNeeded } from "../../../commodore/client/commodore-state.js";
import { commodoreConsultationCutoff } from "../../../commodore/client/commodore-chat.js";
import { projectCommodoreObjectiveSplit, type ObjectivePanelTimeline } from "../../../commodore/client/commodore-objective-timeline.js";
import { useCommodoreObjectiveIndex } from "../../../commodore/client/commodore-reference-input.js";
import { DispatchFlowBlock } from "../../../execution/client/agent/chat/group/dispatch-flow.js";
import { buildDispatchTimeline } from "../../../execution/client/agent/chat/group/dispatch-flow-model.js";
import { ConversationCommodoreContext } from "../../../execution/client/agent/chat/group/speaker-mark.js";
import { openObjectiveDetail, type OpenObjectiveDetailRequest } from "../../../objectives/client/unified-detail-nav.js";
import { cardDraftKey, getQuickDraft } from "./command-board-store.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { prefersReducedMotion } from "../../../commodore/client/motion.js";
import { actorDid, criterionApproval } from "../../../objectives/client/actors.js";
import { NoteAttachments } from "../../../objectives/client/attachments.js";
import { bandReason } from "../../../objectives/client/board-action-reasons.js";
import { livePersonHolds } from "../../../objectives/client/board-commodore.js";
import { DecisionList } from "../../../objectives/client/decisions.js";
import { resultFileUrl, sharedFileUrl } from "../../../objectives/client/file-urls.js";
import { FollowupBatchResults, FollowupCandidateList, FollowupDiscardedTrace } from "../../../objectives/client/followups-view.js";
import { discardedFollowups, openFollowups, readBatches, readHistory, readOrigin } from "../../../objectives/client/followups.js";
import { goToObjective } from "../../../objectives/client/fresh-conversation.js";
import { graphMissionStates } from "../../../objectives/client/mission-states.js";
import { HandedFollowupCard } from "../../../objectives/client/handed-followups.js";
import { HandedInboxDetail } from "../../../objectives/client/handed-inbox.js";
import { getT, type ObjectiveMessageKey } from "../../../objectives/client/i18n/index.js";
import { MemberRoster } from "../../../objectives/client/member-roster.js";
import { LinkText, useObjectiveBriefOpenLink } from "../../../objectives/client/link-text.js";
import { commanderMongleState, memberMongleState, ObjectiveAvatar } from "../../../objectives/client/objective-avatar.js";
import {
  applyObjectiveResponse,
  findAnyObjective,
  loadObjective,
  objectivesApi,
  post,
  subscribeObjectiveOrFinished,
  useObjectiveSummaries,
} from "../../../objectives/client/objectives-state.js";
import {
  absolute,
  bytesLabel,
  EvidenceTextContent,
  groupSharedFolderEntries,
  PrRow,
  safeExternalResultUrl,
  SharedFileTextContent,
  sharedFolderPreviewable,
  useNow,
} from "../../../objectives/client/result-content.js";
import { openResultViewer, openSharedFolderViewer, type EvidenceViewerCallbacks } from "../../../objectives/client/evidence-viewer.js";
import { Retrospective } from "../../../objectives/client/retrospective.js";
import { useSharedFolder } from "../../../objectives/client/shared-folder-count.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import {
  classifyObjectiveColumn,
  dispatchObjectivePrompt,
  decisionLabelKey,
  formatShortDueDate,
  type CommandBoardCardItem,
  type CommandBoardCommodore,
} from "./command-board-data.js";
import "./command-board-card-sheet.css";

const CloseGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

const ExternalGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6" />
  </svg>
);

const CheckMarkGlyph = () => (
  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.2 6.2 4.8 8.8 9.8 3.2" />
  </svg>
);

const DescriptionGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 4h11M2.5 7.5h11M2.5 11h7" />
  </svg>
);

const ChecklistGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
    <path d="M5.2 8.2 7.2 10.2 11 6" />
  </svg>
);

const MissionsGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 4.2 4 5.7 6.5 3.2M8.5 4.5h5M2.5 8.5h1.5M8.5 8.5h5M2.5 12.2h1.5M8.5 12.2h5" />
  </svg>
);

const UsersGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="6.2" cy="5.5" r="2.3" />
    <path d="M2.2 12.8c.4-2 1.9-3.1 4-3.1s3.6 1.1 4 3.1" />
    <path d="M10.4 4.2a2 2 0 0 1 0 3.6M11.6 10c1.3.3 2.1 1.2 2.3 2.6" />
  </svg>
);

const AttachmentGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10.8 4.8 6 9.6a1.7 1.7 0 0 0 2.4 2.4l5.1-5.1a3 3 0 0 0-4.2-4.2L4 8a4.3 4.3 0 0 0 6.1 6.1l4-4" />
  </svg>
);

const RetroGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 8a5 5 0 1 0 1.4-3.5L3 6" />
    <path d="M3 3.2V6h2.8M8 5.4V8l2 1.2" />
  </svg>
);

const SendGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 12.5V3.5M4.2 7.2 8 3.4l3.8 3.8" />
  </svg>
);

const EMPTY_IDS: ReadonlySet<string> = new Set();

type InlinePreview =
  | { readonly kind: "result"; readonly id: string }
  | { readonly kind: "shared"; readonly path: string };

function inlinePreviewKey(preview: InlinePreview | null): string | null {
  if (!preview) return null;
  return preview.kind === "result" ? `result:${preview.id}` : `shared:${preview.path}`;
}

function shownActivity(activity: string): string {
  return activity === "background" ? "running" : activity;
}

function formatRecordStamp(at: number, language: "en" | "ko"): string {
  const date = new Date(at);
  const locale = language === "ko" ? "ko-KR" : "en-US";
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date)} ${time}`;
}

function resultDisplayName(result: ObjectiveResult, untitled: string): string {
  if (result.label) return result.label;
  if (result.kind === "evidence") return result.name;
  if (result.kind === "pr") return result.observation.title ?? `${result.owner}/${result.repo} #${result.number}`;
  return untitled;
}

function resolveObjectiveMediaUrl(path: string, serverStore: ServerStore | null): string {
  return (serverStore ?? getActiveServer())?.mediaUrl(path) ?? path;
}

function fileExtBadge(name: string): string {
  const ext = name.includes(".") ? name.split(".").at(-1) ?? "" : "";
  return ext ? ext.toUpperCase().slice(0, 5) : "FILE";
}

export interface PresentedCardSheet {
  readonly card: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
}

function hasRunningExitAnimation(el: HTMLElement | null): boolean {
  if (!el || typeof window === "undefined") return false;
  if (typeof el.getAnimations !== "function") return false;
  const style = window.getComputedStyle(el);
  const name = style.animationName;
  if (!name || name === "none") return false;
  const duration = Number.parseFloat(style.animationDuration || "0");
  return Number.isFinite(duration) && duration > 0.01;
}

/**
 * 상세 패널 닫힘 애니메이션 종료 뒤 언마운트를 보장하는 표시 상태 훅.
 * 실제 브라우저에서는 CSS exit 애니메이션이 끝날 때까지 패널을 유지하고,
 * prefers-reduced-motion·JSDOM·즉시 해제(dismissAllLayers)에서는 지연 없이 언마운트한다.
 */
export function useCardSheetPresentation(
  selectedCard: CommandBoardCardItem | null,
  selectedCommodore: CommandBoardCommodore | null,
  options?: { readonly onExited?: () => void },
) {
  const current = selectedCard && selectedCommodore
    ? { card: selectedCard, commodore: selectedCommodore }
    : null;
  const currentRef = useRef<PresentedCardSheet | null>(current);
  currentRef.current = current;

  const [presented, setPresented] = useState<PresentedCardSheet | null>(current);
  const presentedRef = useRef<PresentedCardSheet | null>(presented);
  presentedRef.current = presented;
  const [closing, setClosing] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const immediateCloseRef = useRef(false);
  const onExitedRef = useRef(options?.onExited);
  onExitedRef.current = options?.onExited;

  const finishExit = useCallback(() => {
    immediateCloseRef.current = false;
    setClosing(false);
    setPresented(null);
    onExitedRef.current?.();
  }, []);

  const dismissImmediately = useCallback(() => {
    immediateCloseRef.current = true;
    setClosing(false);
    setPresented(null);
  }, []);

  const activeId = current?.card.id ?? null;
  useLayoutEffect(() => {
    const latest = currentRef.current;
    if (latest) {
      immediateCloseRef.current = false;
      if (presentedRef.current?.card.id !== latest.card.id || presentedRef.current?.commodore.id !== latest.commodore.id) {
        setPresented(latest);
      }
      setClosing(false);
      return;
    }
    if (!presentedRef.current) return;
    if (immediateCloseRef.current) {
      finishExit();
      return;
    }
    setClosing(true);
  }, [activeId, finishExit]);

  useLayoutEffect(() => {
    if (!closing || !presented) return;
    const panel = panelRef.current;
    if (!hasRunningExitAnimation(panel)) {
      finishExit();
      return;
    }
    const timer = window.setTimeout(finishExit, 240);
    return () => window.clearTimeout(timer);
  }, [closing, presented, finishExit]);

  const handlePanelAnimationEnd = useCallback((event: ReactAnimationEvent<HTMLDivElement>) => {
    if (!closing || event.target !== event.currentTarget) return;
    finishExit();
  }, [closing, finishExit]);

  return {
    presented: current ?? presented,
    closing: !current && closing,
    panelRef,
    handlePanelAnimationEnd,
    dismissImmediately,
  };
}

export interface CommandBoardCardSheetProps {
  readonly objectiveId: string;
  readonly item?: CommandBoardCardItem;
  readonly language: "en" | "ko";
  readonly phone?: boolean;
  readonly autoFocusClose?: boolean;
  readonly decisionTarget?: PersonHoldTarget;
  readonly focusMissionId?: string;
  readonly section?: OpenObjectiveDetailRequest["section"];
  readonly timeline?: ObjectivePanelTimeline;
  readonly headerAction?: ReactNode;
  readonly onClose: () => void;
  readonly onOpenObjective?: () => void;
  readonly onOpenCommodore?: () => void;
  readonly onSelectObjective?: (objectiveId: string) => boolean;
  readonly onDispatch?: (text: string) => Promise<void>;
}

/** 목록 필터·완료 구간·보드의 표시 여부와 무관하게 같은 목표를 실시간으로 읽는다. */
export function CommandBoardCardSheet(props: CommandBoardCardSheetProps) {
  const { objectiveId, item, language, onClose } = props;
  const t = useT();
  const readLive = useCallback(() => findAnyObjective(objectiveId), [objectiveId]);
  const live = useSyncExternalStore(subscribeObjectiveOrFinished, readLive, readLive);
  const objective = live ?? item?.objective;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!objectivesApi()) return;
    let active = true;
    void loadObjective(objectiveId).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [objectiveId]);
  if (!objective || objective.removed) {
    return <div className="command-board-sheet-topbar">
      <button type="button" className="command-board-icon-btn" onClick={onClose} aria-label={t("commandBoard.sheet.back")}><ChevronGlyph direction="left" /></button>
      <span role="status">{failed || objective?.removed ? t("commandBoard.sheet.unavailable") : getT(language)("objectives.results.loading")}</span>
    </div>;
  }
  return <ObjectiveDetailBody {...props} objective={objective} />;
}

/** 플로우에서는 사령관 대화가 마운트되지 않으므로 여기서 기록을 읽는다. */
function BoardConversation({ commodoreId, language, objectiveId, onOpenCommodore, onOpenObjective }: {
  commodoreId: string; language: "en" | "ko"; objectiveId: string;
  onOpenCommodore: () => void; onOpenObjective: () => void;
}) {
  const { view, entries, live, hasMore, transcriptLoaded, clearedAt } = useCommodore(commodoreId);
  const index = useCommodoreObjectiveIndex(commodoreId);
  useEffect(() => {
    void loadCommodore(commodoreId);
    if (transcriptNeeded(commodoreId)) void loadTranscript(commodoreId);
  }, [commodoreId]);
  const cutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  const timeline = useMemo(() => projectCommodoreObjectiveSplit({
    t: getCommodoreT(language), commodoreId, entries, live, objectives: index.live, finished: index.finished,
    asks: view?.state.asks, clearedAt: cutoff,
  }).byObjective.get(objectiveId), [language, commodoreId, entries, live, index, view?.state.asks, cutoff, objectiveId]);
  return <ObjectiveConversation {...{ timeline, commodoreId, language, onOpenCommodore, onOpenObjective }} />;
}

function ObjectiveConversation({ timeline, commodoreId, language, onOpenCommodore, onOpenObjective }: {
  timeline: ObjectivePanelTimeline | undefined; commodoreId: string; language: "en" | "ko";
  onOpenCommodore?: () => void; onOpenObjective: () => void;
}) {
  const ct = getCommodoreT(language);
  const groups = useMemo(() => buildDispatchTimeline(timeline?.boardActions ?? [], language, false)
    .flatMap((entry) => entry.kind === "dispatch-group" ? [entry.group] : []), [timeline, language]);
  return <ConversationCommodoreContext.Provider value={commodoreId}>
    {timeline?.items.map((item) => item.kind === "main-ref" ? (
      <div key={item.id} className="command-board-sheet-mainref" data-objective-main-ref={item.seq}>
        <span>{ct("commodore.panel.mainMention", { excerpt: item.excerpt })}</span>
        <button type="button" className="command-board-sheet-mainref-btn" onClick={() => {
          onOpenCommodore?.();
          revealCommodoreTurn(commodoreId, item.at, `c${item.seq}`, "mention");
        }}>{ct("commodore.panel.viewInMain")}</button>
      </div>
    ) : null)}
    {groups.map((group) => <DispatchFlowBlock key={group.id} group={group} language={language}
      onOpenRecord={onOpenObjective} openLabel={ct("commodore.trail.open")} />)}
  </ConversationCommodoreContext.Provider>;
}

function ObjectiveDetailBody({
  objective, item, language, phone = false, autoFocusClose = false, decisionTarget, focusMissionId,
  section, timeline, headerAction, onClose, onOpenObjective, onOpenCommodore, onSelectObjective, onDispatch,
}: CommandBoardCardSheetProps & { objective: Objective }) {
  const t = useT();
  const ot = useMemo(() => getT(language, phone), [language, phone]);
  const ct = useMemo(() => getCommodoreT(language), [language]);
  const openBriefLink = useObjectiveBriefOpenLink();
  const activeServer = useOptionalActiveServerStore();
  const objectiveSummaries = useObjectiveSummaries();
  const now = useNow();

  const commodoreId = item?.commodoreId ?? objective.commodoreId;
  const accent = useAvatarAccent(commodoreAvatarKey(commodoreId));
  const column = item?.column ?? classifyObjectiveColumn(objective, null, false);

  const sharedFolder = useSharedFolder(objective, true);
  const sharedEntries = sharedFolder.list?.entries ?? [];
  const sharedGroups = useMemo(() => groupSharedFolderEntries(sharedEntries), [sharedEntries]);

  // 섹션별 로컬 인터랙션 상태(임무 기록 펼침, 인라인 기준 제안, 인라인 증거/공유 행 확장, 후속 후보 펼침, 지시 컴포저)
  const [expandedMissionRecords, setExpandedMissionRecords] = useState<ReadonlySet<string>>(() => new Set());
  const [inlinePreview, setInlinePreview] = useState<InlinePreview | null>(null);
  const [collapsingPreview, setCollapsingPreview] = useState<InlinePreview | null>(null);
  const [followupOpenId, setFollowupOpenId] = useState<string | null>(null);

  const [criteriaBusy, setCriteriaBusy] = useState(false);
  const [criteriaError, setCriteriaError] = useState<string | null>(null);
  const [annotatingProposalId, setAnnotatingProposalId] = useState<string | null>(null);

  const [composerError, setComposerError] = useState<string | null>(null);

  const sheetRootRef = useRef<HTMLDivElement | null>(null);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const wideScrollRef = useRef<HTMLDivElement | null>(null);
  const detailScroll = useCallback(() => {
    const wide = wideScrollRef.current;
    if (wide) {
      const overflowY = typeof window !== "undefined" ? window.getComputedStyle?.(wide).overflowY : "";
      if (overflowY === "auto" || overflowY === "scroll" || wide.scrollHeight > wide.clientHeight) return wide;
    }
    return mainScrollRef.current;
  }, []);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const pendingAnchorRef = useRef<{ readonly key: string; readonly top: number } | null>(null);
  const viewerOpenRef = useRef(false);
  const revealCleanupRef = useRef<(() => void) | null>(null);

  // 빠른 지시와 상세는 같은 서버·목표 초안을 공유한다. 늦은 응답은 다른 목표의 초안을 지우지 않는다.
  const draft = getQuickDraft(cardDraftKey(commodoreId, objective.id), activeServer ?? getActiveServer());
  const { text, sending } = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const send = async () => {
    if (!text.trim() || sending) return;
    setComposerError(null);
    try {
      await draft.send(onDispatch ?? (async (body) => { await dispatchObjectivePrompt(commodoreId, objective.id, body); }));
    } catch (error) {
      setComposerError(t("commandBoard.error.sendFailed", { code: error instanceof Error ? error.message : "failed" }));
    }
  };

  const summaryMap = useMemo(
    () => new Map(objectiveSummaries.map((entry) => [entry.id, entry])),
    [objectiveSummaries],
  );
  const objectiveRecordState = useCallback(
    (id: string): string => shownActivity(summaryMap.get(id)?.activity ?? "closed"),
    [summaryMap],
  );
  const objectiveRecordOwnState = useCallback(
    (id: string): string => {
      const entry = summaryMap.get(id);
      return entry ? shownActivity(entry.ownActivity ?? entry.activity) : "closed";
    },
    [summaryMap],
  );

  // 방어적 컬렉션 읽기(테스트 모의 객체의 부분 필드 대응)
  const criteria = objective.criteria ?? [];
  const criteriaProposals = objective.criteriaProposals ?? [];
  const missions = objective.missions ?? [];
  const members = objective.members ?? [];
  const consultations = objective.consultations ?? [];
  const decisions = objective.decisions ?? [];
  const results = objective.results ?? [];
  const attachments = objective.attachments ?? [];
  const noteText = (typeof objective.note === "string" ? objective.note : item?.note ?? "").trim();

  const criteriaHold = !objective.removed ? livePersonHold(objective, "criteria") : null;
  const reviewHold = !objective.removed ? livePersonHold(objective, "review") : null;
  const followupHold = !objective.removed ? livePersonHold(objective, "followup") : null;
  const activeHolds = livePersonHolds(objective);

  const missionStates = useMemo(
    () => (missions.length > 0 ? graphMissionStates(objective, objectiveRecordOwnState) : new Map()),
    [missions.length, objective, objectiveRecordOwnState],
  );
  const missionIndexById = useMemo(
    () => new Map(missions.map((mission, idx) => [mission.id, idx + 1])),
    [missions],
  );
  const missionById = useMemo(
    () => new Map(missions.map((mission) => [mission.id, mission])),
    [missions],
  );
  const memberById = useMemo(
    () => new Map(members.map((member) => [member.id, member])),
    [members],
  );

  const openConsultations = useMemo(
    () => consultations.filter((consult) => !consult.reply),
    [consultations],
  );
  const orderedConsultations = useMemo(
    () => [
      ...openConsultations,
      ...[...consultations.filter((consult) => Boolean(consult.reply))].reverse(),
    ],
    [consultations, openConsultations],
  );

  const followupOpenList = useMemo(() => openFollowups(objective), [objective]);
  const followupDiscarded = useMemo(() => discardedFollowups(objective), [objective]);
  const followupBatches = useMemo(() => readBatches(objective), [objective]);
  const followupHistory = useMemo(() => readHistory(objective), [objective]);
  const followupOrigin = useMemo(() => readOrigin(objective), [objective]);

  const metCriteriaCount = criteria.filter((criterion) => Boolean(criterion.met)).length;
  const criteriaPct = criteria.length > 0 ? Math.round((metCriteriaCount / criteria.length) * 100) : 0;
  const doneMissionsCount = missions.filter((mission) => mission.done).length;
  const missionsPct = missions.length > 0 ? Math.round((doneMissionsCount / missions.length) * 100) : 0;
  const evidenceTotalCount = results.length + sharedEntries.length;

  const statusLabel = ct(column === "done" ? "commodore.panel.statusDone" : column === "review" ? "commodore.panel.statusReview"
    : column === "fresh" ? "commodore.panel.statusFresh" : "commodore.panel.statusRunning");
  const missionRef = useRef<HTMLLIElement | null>(null);
  const missionReady = !!focusMissionId && missionById.has(focusMissionId);
  useLayoutEffect(() => {
    if (!focusMissionId && !section) return;
    const target = missionRef.current ?? mainScrollRef.current?.querySelector<HTMLElement>(`[data-sheet-section="${section}"]`);
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      const scroll = detailScroll();
      if (!scroll) return;
      scroll.scrollTo?.({
        top: scroll.scrollTop + target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [section, focusMissionId, missionReady]);

  // 실제 live personHold DOM이 있을 때만 해당 기존 결정 위치로 스크롤하고 비파괴 포커스를 옮긴다.
  const focusDecisionTarget = useCallback((target: PersonHoldTarget): boolean => {
    const targetEl = mainScrollRef.current?.querySelector<HTMLElement>(`[data-sheet-decision="${target}"]`);
    if (!targetEl) return false;
    targetEl.scrollIntoView?.({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: target === "review" ? "nearest" : "start",
    });
    targetEl.focus?.({ preventScroll: true });
    return true;
  }, []);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (decisionTarget && focusDecisionTarget(decisionTarget)) return;
      if (autoFocusClose) closeRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [autoFocusClose, decisionTarget, focusDecisionTarget]);

  const handleOpenChat = useCallback(() => {
    if (onOpenObjective) onOpenObjective();
    else openCommanderConversation(commodoreId, objective.id);
  }, [commodoreId, objective.id, onOpenObjective]);

  const handleOpenRelatedObjective = useCallback((targetId: string) => {
    if (onSelectObjective?.(targetId)) return;
    if (!item) { openObjectiveDetail({ objectiveId: targetId }); return; }
    const navigateTo = (target: Objective | null) => {
      if (!target || target.removed) return;
      onClose();
      goToObjective(target.id, target.theaterId, Boolean(target.done));
    };
    const cached = findAnyObjective(targetId);
    if (cached) {
      navigateTo(cached);
      return;
    }
    void loadObjective(targetId).then(navigateTo).catch(() => undefined);
  }, [item, onClose, onSelectObjective]);

  // personHold가 없더라도 대기 중인 기준 제안 제자리 처리 (/criterion/* 계약 재사용)
  const runCriterionAction = useCallback(async (path: string, body: Record<string, unknown>) => {
    if (criteriaBusy) return;
    const api = objectivesApi();
    if (!api) return;
    setCriteriaBusy(true);
    setCriteriaError(null);
    try {
      const result = await post<{ objective?: Objective }>(api, path, {
        objectiveId: objective.id,
        language,
        ...body,
      });
      if (result?.objective) applyObjectiveResponse(result.objective);
    } catch (caught: unknown) {
      setCriteriaError(ot("objectives.band.failedAction", { reason: bandReason(ot, caught) }));
    } finally {
      setCriteriaBusy(false);
    }
  }, [criteriaBusy, language, objective.id, ot]);

  const handleRetryFollowup = useCallback((batchId: string, candidateId: string) => {
    const api = objectivesApi();
    if (!api) return;
    void post<{ objective?: Objective }>(api, "/followup/retry", {
      objectiveId: objective.id,
      batchId,
      candidateId,
      language,
    }).then((result) => {
      if (result?.objective) applyObjectiveResponse(result.objective);
    }).catch(() => undefined);
  }, [language, objective.id]);

  const memberMarkOf = useCallback((memberId: string) => {
    const member = memberById.get(memberId);
    if (!member) return null;
    const activity = member.sessionName !== null ? objectiveRecordState(member.id) : "closed";
    return {
      mark: <ObjectiveAvatar objectiveId={member.id} role="member" state={memberMongleState(objective, member.id, activity)} size={16} />,
      role: member.role,
    };
  }, [memberById, objective, objectiveRecordState]);

  const toggleMissionRecords = useCallback((missionId: string) => {
    setExpandedMissionRecords((prev) => {
      const next = new Set(prev);
      if (next.has(missionId)) next.delete(missionId);
      else next.add(missionId);
      return next;
    });
  }, []);

  const [memberError, setMemberError] = useState<string | null>(null);
  const requestMemberChange = async (path: string, body: Record<string, unknown>) => {
    const api = objectivesApi();
    if (!api) return null;
    setMemberError(null);
    const response = await post<{ objective?: Objective }>(api, path, { ...body, language });
    if (response.objective) applyObjectiveResponse(response.objective);
    return response;
  };

  const activePreviewKey = inlinePreviewKey(inlinePreview);
  const collapsingPreviewKey = inlinePreviewKey(collapsingPreview);

  const findPreviewRow = useCallback((key: string): HTMLElement | null => {
    const root = sheetRootRef.current;
    if (!root) return null;
    const rows = root.querySelectorAll<HTMLElement>("[data-inline-preview-key]");
    for (const row of rows) {
      if (row.dataset.inlinePreviewKey === key) return row;
    }
    return null;
  }, []);

  const stopReveal = useCallback(() => {
    revealCleanupRef.current?.();
    revealCleanupRef.current = null;
  }, []);

  // 선택 행 확장 시 하단 공간이 부족할 때만 필요한 만큼 부드럽게 스크롤한다.
  const startRowReveal = useCallback((row: HTMLElement, scroll: HTMLElement, trackTransition: boolean) => {
    stopReveal();
    const TOP_MARGIN = 12;
    const BOTTOM_MARGIN = 12;
    const reduced = prefersReducedMotion();
    let cancelled = false;
    let rafId = 0;
    let tracking = trackTransition && !reduced;
    const startedAt = performance.now();
    const drawer = row.querySelector<HTMLElement>(".command-board-sheet-file-drawer");
    let observer: ResizeObserver | null = null;
    let idleTimer = 0;

    const revealIfNeeded = (smoothDiscrete: boolean) => {
      if (cancelled || !row.isConnected || !scroll.isConnected) return;
      const scrollRect = scroll.getBoundingClientRect();
      if (scrollRect.height <= 0) return;
      const rowRect = row.getBoundingClientRect();
      const overflowBottom = rowRect.bottom - (scrollRect.bottom - BOTTOM_MARGIN);
      if (overflowBottom <= 1) return;
      // 행 머리글이 스크롤 상단 위로 밀려나지 않도록 이동량을 제한한다.
      const maxDown = Math.max(0, rowRect.top - (scrollRect.top + TOP_MARGIN));
      const delta = Math.min(overflowBottom, maxDown);
      if (delta <= 1) return;
      if (smoothDiscrete && !reduced && typeof scroll.scrollTo === "function") {
        scroll.scrollTo({ top: scroll.scrollTop + delta, behavior: "smooth" });
      } else {
        scroll.scrollTop += delta;
      }
    };

    const cleanup = () => {
      if (cancelled) return;
      cancelled = true;
      tracking = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      observer?.disconnect();
      observer = null;
      drawer?.removeEventListener("transitionend", onTransitionEnd);
      scroll.removeEventListener("wheel", cleanup);
      scroll.removeEventListener("touchstart", cleanup);
      scroll.removeEventListener("pointerdown", cleanup);
      window.clearTimeout(idleTimer);
      if (revealCleanupRef.current === cleanup) revealCleanupRef.current = null;
    };

    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== drawer || event.propertyName !== "grid-template-rows") return;
      tracking = false;
      revealIfNeeded(false);
    };

    drawer?.addEventListener("transitionend", onTransitionEnd);
    scroll.addEventListener("wheel", cleanup, { passive: true });
    scroll.addEventListener("touchstart", cleanup, { passive: true });
    scroll.addEventListener("pointerdown", cleanup, { passive: true });

    if (tracking) {
      const step = () => {
        if (cancelled) return;
        revealIfNeeded(false);
        if (tracking && performance.now() - startedAt < 340) {
          rafId = requestAnimationFrame(step);
        } else {
          tracking = false;
        }
      };
      rafId = requestAnimationFrame(step);
    } else {
      rafId = requestAnimationFrame(() => revealIfNeeded(true));
    }

    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        if (cancelled || tracking) return;
        revealIfNeeded(true);
      });
      observer.observe(row);
    }

    idleTimer = window.setTimeout(cleanup, 1800);
    revealCleanupRef.current = cleanup;
    return cleanup;
  }, [stopReveal]);

  useEffect(() => {
    stopReveal();
    pendingAnchorRef.current = null;
    viewerOpenRef.current = false;
    setInlinePreview(null);
    setCollapsingPreview(null);
  }, [objective.id, stopReveal]);

  useEffect(() => {
    if (!collapsingPreviewKey) return;
    const timer = window.setTimeout(() => setCollapsingPreview(null), 240);
    return () => window.clearTimeout(timer);
  }, [collapsingPreviewKey]);

  useLayoutEffect(() => {
    if (!activePreviewKey || viewerOpenRef.current) return;
    const row = findPreviewRow(activePreviewKey);
    const scroll = detailScroll();
    const anchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    if (!row || !scroll) return;

    // 위쪽 기존 확장 행이 접힐 때 클릭한 행이 화면에서 위로 튀지 않도록 첫 페인트 전에 앵커 위치를 보정한다.
    if (anchor && anchor.key === activePreviewKey) {
      const currentTop = row.getBoundingClientRect().top;
      const shift = currentTop - anchor.top;
      if (Math.abs(shift) > 0.5) {
        scroll.scrollTop = Math.max(0, scroll.scrollTop + shift);
      }
    }

    return startRowReveal(row, scroll, true);
  }, [activePreviewKey, detailScroll, findPreviewRow, startRowReveal]);

  const handleToggleInlinePreview = useCallback((next: InlinePreview) => {
    const nextKey = inlinePreviewKey(next)!;
    if (activePreviewKey === nextKey) {
      pendingAnchorRef.current = null;
      stopReveal();
      setCollapsingPreview(prefersReducedMotion() ? null : inlinePreview);
      setInlinePreview(null);
      return;
    }
    const clickedRow = findPreviewRow(nextKey);
    pendingAnchorRef.current = clickedRow
      ? { key: nextKey, top: clickedRow.getBoundingClientRect().top }
      : null;
    setCollapsingPreview(null);
    setInlinePreview(next);
  }, [activePreviewKey, findPreviewRow, inlinePreview, stopReveal]);

  const viewerCallbacks = (syncInline = true): EvidenceViewerCallbacks => {
    const scroll = detailScroll();
    const openedTop = scroll?.scrollTop ?? 0;
    const openedKey = activePreviewKey;
    let latestKey = openedKey;
    stopReveal();
    viewerOpenRef.current = true;
    return {
      ...(syncInline ? {
        onSelectResult: (id: string) => {
          latestKey = `result:${id}`;
          setCollapsingPreview(null);
          setInlinePreview({ kind: "result", id });
        },
        onSelectShared: (path: string) => {
          latestKey = `shared:${path}`;
          setCollapsingPreview(null);
          setInlinePreview({ kind: "shared", path });
        },
      } : {}),
      onClose: () => {
        viewerOpenRef.current = false;
        requestAnimationFrame(() => {
          const activeScroll = scroll?.isConnected ? scroll : detailScroll();
          if (!activeScroll?.isConnected) return;
          if (!syncInline || latestKey === openedKey) {
            activeScroll.scrollTop = openedTop;
            return;
          }
          if (!latestKey) return;
          const row = findPreviewRow(latestKey);
          if (!row) return;
          const scrollRect = activeScroll.getBoundingClientRect();
          const rowRect = row.getBoundingClientRect();
          const MARGIN = 12;
          if (rowRect.top < scrollRect.top + MARGIN) {
            activeScroll.scrollTop = Math.max(0, activeScroll.scrollTop + (rowRect.top - (scrollRect.top + MARGIN)));
          } else if (rowRect.bottom > scrollRect.bottom - MARGIN) {
            const overflowBottom = rowRect.bottom - (scrollRect.bottom - MARGIN);
            const maxDown = Math.max(0, rowRect.top - (scrollRect.top + MARGIN));
            activeScroll.scrollTop += Math.min(overflowBottom, maxDown);
          }
          startRowReveal(row, activeScroll, false);
          if (!document.activeElement || document.activeElement === document.body) {
            row.querySelector<HTMLElement>(".command-board-sheet-file-main")?.focus({ preventScroll: true });
          }
        });
      },
    };
  };

  // 현재 선택된 인라인 증거 대상 해소(섹션 헤더의 별도 창으로 보기 초기 선택에 사용)
  const previewResult = inlinePreview?.kind === "result"
    ? results.find((entry) => entry.id === inlinePreview.id) ?? null
    : null;


  const renderProposalRow = (proposal: ObjectiveCriterionProposal) => {
    const targetIndex = proposal.target ? criteria.findIndex((criterion) => criterion.id === proposal.target) : -1;
    const target = targetIndex >= 0 ? criteria[targetIndex]! : null;
    const n = targetIndex + 1;
    const label = proposal.kind === "add"
      ? ot("objectives.proposal.add")
      : ot(
          proposal.kind === "revise"
            ? "objectives.proposal.revise"
            : proposal.kind === "recheck"
              ? "objectives.proposal.recheck"
              : "objectives.proposal.retire",
          { n },
        );
    const touchable = !objective.done;
    const annotating = annotatingProposalId === proposal.id;
    return (
      <div key={proposal.id} className="command-board-sheet-proposal" role="group" aria-label={label}>
        <div className="command-board-sheet-proposal-head">
          <span className="command-board-sheet-proposal-kind">{label}</span>
          <span className="command-board-sheet-badge is-warn">{ot("objectives.proposal.state")}</span>
        </div>
        {proposal.kind === "revise" && target ? (
          <del className="command-board-sheet-proposal-del"><LinkText text={target.text} /></del>
        ) : null}
        {proposal.kind === "retire" ? (
          <del className="command-board-sheet-proposal-del"><LinkText text={target?.text ?? ""} /></del>
        ) : proposal.kind === "recheck" ? (
          <p className="command-board-sheet-proposal-text"><LinkText text={target?.text ?? ""} /></p>
        ) : (
          <p className="command-board-sheet-proposal-text"><LinkText text={proposal.text ?? ""} /></p>
        )}
        {proposal.reason ? (
          <p className="command-board-sheet-sub"><LinkText text={ot("objectives.proposal.reason", { reason: proposal.reason })} /></p>
        ) : null}
        {proposal.annotation && !annotating ? (
          <p className="command-board-sheet-sub">
            <b>{ot("objectives.proposal.annotation")}:</b> <LinkText text={proposal.annotation} />
          </p>
        ) : null}
        {touchable ? (
          <div className="command-board-sheet-proposal-acts">
            <button
              type="button"
              className="command-board-sheet-btn is-quiet"
              disabled={criteriaBusy}
              onClick={() => { void runCriterionAction("/criterion/reject", { proposalId: proposal.id }); }}
            >
              {ot("objectives.proposal.reject")}
            </button>
            <button
              type="button"
              className="command-board-sheet-btn is-primary"
              disabled={criteriaBusy}
              onClick={() => { void runCriterionAction("/criterion/approve", { proposalId: proposal.id }); }}
            >
              {ot("objectives.proposal.approve")}
            </button>
            <button
              type="button"
              className="command-board-sheet-btn is-quiet"
              disabled={criteriaBusy}
              aria-expanded={annotating}
              onClick={() => setAnnotatingProposalId((current) => (current === proposal.id ? null : proposal.id))}
            >
              {ot(proposal.annotation ? "objectives.proposal.annotateEdit" : "objectives.proposal.annotate")}
            </button>
          </div>
        ) : null}
        {annotating ? (
          <textarea
            className="command-board-sheet-note-input"
            rows={2}
            maxLength={300}
            defaultValue={proposal.annotation ?? ""}
            aria-label={ot("objectives.proposal.annotationAria")}
            onBlur={(event) => {
              const value = event.target.value.trim();
              if (value !== (proposal.annotation ?? "")) {
                void runCriterionAction("/criterion/annotate", { proposalId: proposal.id, annotation: value });
              }
            }}
          />
        ) : null}
      </div>
    );
  };

  const renderMissionCard = (mission: ObjectiveMission, index: number) => {
    const state = missionStates.get(mission.id) ?? (mission.done ? "done" : "ready");
    const title = missionTitle(mission);
    const bodyDiffers = mission.text.trim() !== "" && mission.text.trim() !== title.trim();
    const ownerMember = mission.member ? memberById.get(mission.member) ?? null : null;
    const ownerActivity = ownerMember
      ? (ownerMember.sessionName !== null ? objectiveRecordState(ownerMember.id) : "closed")
      : objectiveRecordState(objective.id);
    const records = mission.records ?? [];
    const recordsOpen = expandedMissionRecords.has(mission.id);
    const latestRecord = records.at(-1);
    const prereqs = mission.prerequisites ?? [];

    return (
      <li key={mission.id} ref={mission.id === focusMissionId ? missionRef : undefined} data-mission-id={mission.id}
        className={`command-board-sheet-mission${mission.done ? " is-done" : ""}`}>
        <div className="command-board-sheet-mission-top">
          <span className={`command-board-sheet-mission-check${mission.done ? " is-done" : ""}`} aria-hidden="true">
            {mission.done ? <CheckMarkGlyph /> : <span>{index + 1}</span>}
          </span>
          <span className="command-board-sheet-mission-title">{title}</span>
          <span className={`command-board-sheet-mission-state is-${state}`}>
            {ot(`objectives.graph.state.${state}` as ObjectiveMessageKey)}
          </span>
        </div>

        {bodyDiffers ? (
          <p className="command-board-sheet-mission-body">
            <LinkText text={mission.text} />
          </p>
        ) : null}

        <div className="command-board-sheet-mission-meta">
          <span className="command-board-sheet-mission-owner">
            {ownerMember ? (
              <ObjectiveAvatar
                objectiveId={ownerMember.id}
                role="member"
                state={memberMongleState(objective, ownerMember.id, ownerActivity)}
                size={16}
              />
            ) : (
              <ObjectiveAvatar
                objectiveId={objective.id}
                role="commander"
                state={commanderMongleState(objective, ownerActivity)}
                size={16}
              />
            )}
            <span>{ownerMember?.role ?? ot("objectives.graph.commander")}</span>
          </span>

          {prereqs.length > 0 ? (
            <span className="command-board-sheet-mission-prereqs">
              <span className="command-board-sheet-meta-label">{ot("objectives.graph.parents")}:</span>
              {prereqs.map((prereqId) => {
                const prereq = missionById.get(prereqId);
                const prereqNum = missionIndexById.get(prereqId);
                const why = mission.why?.[prereqId];
                const tooltip = why && why !== "human" ? why : prereq ? missionTitle(prereq) : undefined;
                return (
                  <span
                    key={prereqId}
                    className={`command-board-sheet-prereq-chip${prereq?.done ? " is-done" : ""}`}
                    title={tooltip}
                  >
                    #{prereqNum ?? "?"} {prereq ? missionTitle(prereq) : prereqId}
                  </span>
                );
              })}
            </span>
          ) : mission.unplaced ? (
            <span className="command-board-sheet-prereq-chip">{ot("objectives.graph.unplaced")}</span>
          ) : null}
        </div>

        {records.length > 0 ? (
          <div className="command-board-sheet-records-wrap">
            <div className="command-board-sheet-records-head">
              {latestRecord?.lines[0] && !recordsOpen ? (
                <span className="command-board-sheet-record-summary">
                  <LinkText text={latestRecord.lines[0]} />
                </span>
              ) : null}
              <button
                type="button"
                className="command-board-sheet-records-toggle"
                aria-expanded={recordsOpen}
                onClick={() => toggleMissionRecords(mission.id)}
              >
                <ChevronGlyph direction={recordsOpen ? "down" : "right"} />
                <span>{t("commandBoard.sheet.recordsToggle", { n: records.length })}</span>
              </button>
            </div>
            {recordsOpen ? (
              <div className="command-board-sheet-records-list">
                {records.map((record) => (
                  <div key={record.id} className="command-board-sheet-record-entry">
                    <div className="command-board-sheet-record-meta">
                      <span>{formatRecordStamp(record.at, language)}</span>
                      <span aria-hidden="true">·</span>
                      <span className={record.kind === "redone" ? "is-redone" : undefined}>
                        {ot(record.kind === "redone" ? "objectives.records.redone" : "objectives.records.done")}
                      </span>
                    </div>
                    {record.lines.map((line, lineIdx) => (
                      <p key={lineIdx} className={lineIdx === 0 ? "command-board-sheet-record-lead" : "command-board-sheet-record-line"}>
                        <LinkText text={line} />
                      </p>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  const renderEvidenceRow = (result: Extract<ObjectiveResult, { kind: "evidence" }>, missionTag: string) => {
    const rowKey = `result:${result.id}`;
    const isSelected = activePreviewKey === rowKey;
    const isCollapsing = !isSelected && collapsingPreviewKey === rowKey;
    const showDrawerContent = isSelected || isCollapsing;
    const title = resultDisplayName(result, ot("objectives.results.artifact.untitled"));
    const fileUrl = resultFileUrl(objective.id, result);
    const resolvedUrl = resolveObjectiveMediaUrl(fileUrl, activeServer);
    const isImage = result.mediaType !== "text/plain";
    const drawerId = `sheet-preview-result-${result.id}`;
    const hasDimensions = Boolean(result.width && result.height && result.width > 0 && result.height > 0);
    const expandedMeta = [
      result.label && result.label !== result.name ? result.name : null,
      bytesLabel(result.bytes),
      hasDimensions ? `${result.width}×${result.height}` : null,
      missionTag ? missionTag.replace(/^ · /, "") : null,
      absolute(result.capturedAt, language),
    ].filter(Boolean).join(" · ");

    return (
      <div
        key={result.id}
        data-inline-preview-key={rowKey}
        className={`command-board-sheet-file-row is-expandable${isSelected ? " is-selected is-expanded" : ""}${isCollapsing ? " is-collapsing" : ""}`}
      >
        <div className="command-board-sheet-file-head">
          {isImage ? (
            <button
              type="button"
              className="command-board-sheet-file-thumb-btn"
              aria-label={ot("objectives.results.openAria", { name: title })}
              title={title}
              onClick={(event) => openResultViewer(objective.id, result.id, event.currentTarget, viewerCallbacks(isSelected))}
            >
              <img
                className="command-board-sheet-file-thumb"
                src={resolvedUrl}
                alt=""
                loading="lazy"
                draggable={false}
              />
            </button>
          ) : null}
          <button
            type="button"
            className="command-board-sheet-file-main"
            data-result-id={result.id}
            aria-expanded={isSelected}
            aria-controls={showDrawerContent ? drawerId : undefined}
            title={isSelected ? t("commandBoard.sheet.previewClose") : undefined}
            onClick={() => handleToggleInlinePreview({ kind: "result", id: result.id })}
          >
            {!isImage ? (
              <span className="command-board-sheet-file-ext" aria-hidden="true">{fileExtBadge(result.name)}</span>
            ) : null}
            <span className="command-board-sheet-file-info">
              <span className="command-board-sheet-file-name">{title}</span>
              <span className="command-board-sheet-file-sub">
                {isSelected
                  ? expandedMeta
                  : `${bytesLabel(result.bytes)}${missionTag}${result.note ? ` · ${result.note}` : ""}`}
              </span>
            </span>
            <span className="command-board-sheet-file-chevron" aria-hidden="true">
              <ChevronGlyph direction="down" />
            </span>
          </button>
        </div>
        <div
          id={drawerId}
          className="command-board-sheet-file-drawer"
          aria-hidden={!isSelected}
          onTransitionEnd={(event) => {
            if (isCollapsing && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
              setCollapsingPreview(null);
            }
          }}
        >
          <div className="command-board-sheet-file-drawer-inner">
            {showDrawerContent ? (
              <div className="command-board-sheet-file-drawer-body">
                {result.note ? (
                  <p className="command-board-sheet-preview-note"><LinkText text={result.note} /></p>
                ) : null}
                {!isImage ? (
                  <div className="command-board-sheet-preview-stage is-text">
                    <EvidenceTextContent
                      key={`${result.id}:${result.evidenceId}`}
                      t={ot}
                      src={fileUrl}
                      name={result.name}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`command-board-sheet-preview-stage is-image${hasDimensions ? "" : " is-fixed-ratio"}`}
                    style={hasDimensions ? { aspectRatio: `${result.width} / ${result.height}` } : undefined}
                    aria-label={ot("objectives.results.openAria", { name: title })}
                    title={title}
                    tabIndex={isSelected ? undefined : -1}
                    onClick={(event) => {
                      if (!isSelected) return;
                      openResultViewer(objective.id, result.id, event.currentTarget, viewerCallbacks());
                    }}
                  >
                    <img
                      className="command-board-sheet-preview-img"
                      key={`${result.id}:${result.evidenceId}`}
                      src={resolvedUrl}
                      alt=""
                      draggable={false}
                    />
                  </button>
                )}
                <div className="command-board-sheet-file-drawer-foot">
                  <a
                    className="command-board-link-btn"
                    href={resolvedUrl}
                    download={result.name}
                  >
                    {ot("objectives.shared.download")}
                  </a>
                  {!isImage ? (
                    <button
                      type="button"
                      className="command-board-link-btn"
                      onClick={(event) => openResultViewer(objective.id, result.id, event.currentTarget, viewerCallbacks())}
                    >
                      <span>{t("commandBoard.sheet.openViewer")}</span>
                      <ExternalGlyph />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  const renderSharedEntryRow = (entry: SharedFolderEntry) => {
    const fileName = entry.path.split("/").at(-1) ?? entry.path;
    const rowKey = `shared:${entry.path}`;
    const isSelected = activePreviewKey === rowKey;
    const isCollapsing = !isSelected && collapsingPreviewKey === rowKey;
    const showDrawerContent = isSelected || isCollapsing;
    const previewable = sharedFolderPreviewable(entry);
    const isImage = previewable && entry.kind === "image";
    const drawerId = `sheet-preview-shared-${encodeURIComponent(entry.path)}`;
    const baseSub = `${entry.path !== fileName ? `${entry.path} · ` : ""}${bytesLabel(entry.bytes)}`;

    return (
      <div
        key={entry.path}
        data-inline-preview-key={rowKey}
        className={`command-board-sheet-file-row is-expandable${isSelected ? " is-selected is-expanded" : ""}${isCollapsing ? " is-collapsing" : ""}`}
      >
        <div className="command-board-sheet-file-head">
          {isImage ? (
            <button
              type="button"
              className="command-board-sheet-file-thumb-btn"
              aria-label={ot("objectives.shared.openAria", { name: fileName })}
              title={fileName}
              onClick={(event) => openSharedFolderViewer(objective.id, sharedEntries, entry.path, event.currentTarget, viewerCallbacks(isSelected))}
            >
              <img
                className="command-board-sheet-file-thumb"
                src={resolveObjectiveMediaUrl(sharedFileUrl(objective.id, entry.path), activeServer)}
                alt=""
                loading="lazy"
                draggable={false}
              />
            </button>
          ) : null}
          <button
            type="button"
            className="command-board-sheet-file-main"
            data-shared-path={entry.path}
            aria-expanded={isSelected}
            aria-controls={showDrawerContent ? drawerId : undefined}
            title={isSelected ? t("commandBoard.sheet.previewClose") : undefined}
            onClick={() => handleToggleInlinePreview({ kind: "shared", path: entry.path })}
          >
            {!isImage ? (
              <span className="command-board-sheet-file-ext" aria-hidden="true">{fileExtBadge(fileName)}</span>
            ) : null}
            <span className="command-board-sheet-file-info">
              <span className="command-board-sheet-file-name">{fileName}</span>
              <span className="command-board-sheet-file-sub">
                {isSelected ? `${baseSub} · ${absolute(entry.modifiedAt, language)}` : baseSub}
              </span>
            </span>
            <span className="command-board-sheet-file-chevron" aria-hidden="true">
              <ChevronGlyph direction="down" />
            </span>
          </button>
          <a
            className="command-board-link-btn command-board-sheet-file-download"
            href={resolveObjectiveMediaUrl(sharedFileUrl(objective.id, entry.path, true), activeServer)}
            download
          >
            {ot("objectives.shared.download")}
          </a>
        </div>
        <div
          id={drawerId}
          className="command-board-sheet-file-drawer"
          aria-hidden={!isSelected}
          onTransitionEnd={(event) => {
            if (isCollapsing && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
              setCollapsingPreview(null);
            }
          }}
        >
          <div className="command-board-sheet-file-drawer-inner">
            {showDrawerContent ? (
              <div className="command-board-sheet-file-drawer-body">
                {!previewable ? (
                  <div className="command-board-sheet-preview-stage is-empty">
                    <div className="command-board-sheet-empty">{ot("objectives.shared.noPreview")}</div>
                  </div>
                ) : isImage ? (
                  <button
                    type="button"
                    className="command-board-sheet-preview-stage is-image is-fixed-ratio"
                    aria-label={ot("objectives.shared.openAria", { name: fileName })}
                    title={fileName}
                    tabIndex={isSelected ? undefined : -1}
                    onClick={(event) => {
                      if (!isSelected) return;
                      openSharedFolderViewer(objective.id, sharedEntries, entry.path, event.currentTarget, viewerCallbacks());
                    }}
                  >
                    <img
                      className="command-board-sheet-preview-img"
                      key={entry.path}
                      src={resolveObjectiveMediaUrl(sharedFileUrl(objective.id, entry.path), activeServer)}
                      alt=""
                      draggable={false}
                    />
                  </button>
                ) : (
                  <div className="command-board-sheet-preview-stage is-text">
                    <SharedFileTextContent
                      key={entry.path}
                      t={ot}
                      objectiveId={objective.id}
                      entry={entry}
                      plain={!/\.(md|markdown|json)$/i.test(fileName)}
                    />
                  </div>
                )}
                {!isImage ? (
                  <div className="command-board-sheet-file-drawer-foot">
                    <button
                      type="button"
                      className="command-board-link-btn"
                      onClick={(event) => openSharedFolderViewer(objective.id, sharedEntries, entry.path, event.currentTarget, viewerCallbacks())}
                    >
                      <span>{t("commandBoard.sheet.openViewer")}</span>
                      <ExternalGlyph />
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div ref={sheetRootRef} className="command-board-sheet" data-command-board-sheet={objective.id} data-detail-host={item ? "flow" : "commodore"} style={accent}>
      <header className="command-board-sheet-topbar">
        <button type="button" ref={closeRef} data-detail-back="" className="command-board-icon-btn" onClick={onClose}
          aria-label={t(item ? "commandBoard.returnToBoardAria" : "commandBoard.sheet.back")}>
          <ChevronGlyph direction="left" />
        </button>
        <h2 className="command-board-sheet-title" title={objective.title}>{objective.title}</h2>
        {headerAction}
        {item ? <button type="button" className="command-board-icon-btn" aria-label={t("commandBoard.inspector.closeAria")} onClick={onClose}><CloseGlyph /></button> : null}
      </header>
      <div className="command-board-sheet-body">
      <div ref={mainScrollRef} className="command-board-sheet-columns" data-detail-scroll="">
        <aside className="command-board-sheet-context">
          <div className="command-board-sheet-summary">
          <div className="command-board-sheet-context-head">
            <span className="command-board-sheet-context-meta">
              {statusLabel}{missions.length ? ` · ${ct("commodore.panel.missionsCount", { done: doneMissionsCount, total: missions.length })}` : ""}
            </span>
            <button type="button" className="command-board-sheet-open-link" onClick={handleOpenChat}>
              {column === "review" ? ct("commodore.panel.openReview") : t(column === "fresh" ? "commandBoard.card.openStart" : "commandBoard.card.openChat")}
              <ExternalGlyph />
            </button>
          </div>
          {item?.due ? <span className={`command-board-due${item.due.overdue ? " is-overdue" : ""}`}>
            {item.due.overdue ? t("commandBoard.card.overdue", { date: formatShortDueDate(item.due.date) }) : formatShortDueDate(item.due.date)}
          </span> : null}
          {item && onOpenCommodore ? (
            <BoardConversation commodoreId={commodoreId} objectiveId={objective.id} language={language} onOpenCommodore={onOpenCommodore} onOpenObjective={handleOpenChat} />
          ) : (
            <ObjectiveConversation {...{ timeline, commodoreId, language, onOpenCommodore }} onOpenObjective={handleOpenChat} />
          )}
          </div>
          <section className="command-board-sheet-sec" data-sheet-section="consultations-decisions">
            <div className="command-board-sheet-sec-head">
              <h4 className="command-board-sheet-sec-title">{t("commandBoard.sheet.consultDecisions")}</h4>
              <div className="command-board-sheet-sec-tools">
                {openConsultations.length > 0 ? (
                  <span className="command-board-sheet-badge is-warn">
                    {ot("objectives.consultations.unanswered")} {openConsultations.length}
                  </span>
                ) : null}
                {decisions.length > 0 ? (
                  <span className="command-board-sheet-sec-meta">
                    {ot("objectives.decisions.title")} {decisions.length}
                  </span>
                ) : null}
              </div>
            </div>

            {orderedConsultations.length > 0 ? (
              <div className="command-board-sheet-subblock">
                <div className="command-board-sheet-subhead">{ot("objectives.consultations.title")}</div>
                <ul className="command-board-sheet-consult-list">
                  {orderedConsultations.map((consult) => {
                    const missionNum = consult.missionId ? missionIndexById.get(consult.missionId) ?? 0 : 0;
                    const unanswered = !consult.reply;
                    return (
                      <li key={consult.id} className={`command-board-sheet-consult${unanswered ? " is-open" : ""}`}>
                        <div className="command-board-sheet-consult-meta">
                          <span className={`command-board-sheet-badge${unanswered ? " is-warn" : ""}`}>
                            {unanswered
                              ? ot("objectives.consultations.unanswered")
                              : consult.reply?.kind === "no-additional-advice"
                                ? ot("objectives.consultations.none")
                                : ot("objectives.consultations.title")}
                          </span>
                          {missionNum > 0 ? (
                            <span className="command-board-sheet-sub">{ot("objectives.decisions.mission", { n: missionNum })}</span>
                          ) : null}
                          <span className="command-board-sheet-sub">{formatRecordStamp(consult.at, language)}</span>
                        </div>
                        <p className="command-board-sheet-consult-q"><LinkText text={consult.question} /></p>
                        {consult.reply?.kind === "advice" ? (
                          <p className="command-board-sheet-consult-a"><LinkText text={consult.reply.text} /></p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {decisions.length > 0 ? (
              <div className="command-board-sheet-subblock">
                <div className="command-board-sheet-subhead">
                  {ot("objectives.decisions.title")} {decisions.length}
                </div>
                <DecisionList
                  objective={objective}
                  t={ot}
                  language={language}
                  flash={null}
                  memberMark={memberMarkOf}
                />
              </div>
            ) : null}

            {consultations.length === 0 && decisions.length === 0 ? (
              <p className="command-board-sheet-empty">{t("commandBoard.sheet.consultDecisionsEmpty")}</p>
            ) : null}
          </section>
        </aside>
        <div className="command-board-sheet-main" ref={wideScrollRef}>
          {/* 사람 차례 요약 띠 + review personHold 제자리 처리 */}
          {activeHolds.length > 0 ? (
            <div className={`command-board-sheet-hold-banner${reviewHold ? " is-review" : ""}`} role="region" aria-label={t("commandBoard.sheet.personTurn")}>
              {activeHolds.map((hold) => (
                <div key={hold.target} className="command-board-sheet-hold-head">
                  <span className="command-board-sheet-badge is-warn">
                    {t("commandBoard.decision.turn", { label: t(decisionLabelKey(hold.target)) })}
                  </span>
                  {hold.reason ? (
                    <span className="command-board-sheet-hold-reason">
                      <LinkText text={hold.reason} />
                    </span>
                  ) : null}
                  {hold.target !== "review" ? (
                    <button
                      type="button"
                      className="command-board-link-btn"
                      onClick={() => focusDecisionTarget(hold.target)}
                    >
                      {t("commandBoard.sheet.jumpAction")}
                    </button>
                  ) : null}
                </div>
              ))}
              {reviewHold ? (
                <div className="command-board-sheet-hold-inline" data-sheet-decision="review" tabIndex={-1}>
                  <HandedInboxDetail objectiveId={objective.id} kind="review" language={language} phone={phone} />
                </div>
              ) : null}
            </div>
          ) : item?.column === "review" && item.reviewNote ? (
            <div className="command-board-review-pill">
              <span className="command-board-review-dot" aria-hidden="true" />
              <span className="command-board-review-text">{item.reviewNote}</span>
            </div>
          ) : null}

          {/* ① 브리핑 (설명) */}
          <section className="command-board-sheet-sec" data-sheet-section="brief">
            <div className="command-board-sheet-sec-head">
              <div className="command-board-sheet-sec-heading">
                <span className="command-board-sheet-sec-icon"><DescriptionGlyph /></span>
                <h4 className="command-board-sheet-sec-title">{ot("objectives.objective.memo")}</h4>
              </div>
              {attachments.length > 0 ? (
                <span className="command-board-sheet-sec-meta">{ot("objectives.brief.images", { count: attachments.length })}</span>
              ) : null}
            </div>

            <div className="command-board-sheet-sec-body">
              {followupOrigin ? (
                <div className="command-board-sheet-origin">
                  {followupOrigin.title ? (
                    <button
                      type="button"
                      className="command-board-link-btn"
                      onClick={() => handleOpenRelatedObjective(followupOrigin.objectiveId)}
                    >
                      <span>{ot("objectives.origin.label")} · {followupOrigin.title}</span>
                      <ExternalGlyph />
                    </button>
                  ) : (
                    <span className="command-board-sheet-sub">{ot("objectives.origin.label")} · {ot("objectives.origin.deleted")}</span>
                  )}
                  {followupOrigin.userImpact ? (
                    <p className="command-board-sheet-sub">
                      <b>{ot("objectives.followup.impact")}</b> <LinkText text={followupOrigin.userImpact} />
                    </p>
                  ) : null}
                </div>
              ) : null}

              {attachments.length > 0 ? (
                <NoteAttachments
                  objective={objective}
                  t={ot}
                  touchable={false}
                  error={null}
                  sending={0}
                  onRemove={() => {}}
                />
              ) : null}

              {noteText ? (
                <BriefMarkdown text={noteText} className="command-board-sheet-brief" onOpenLink={openBriefLink} />
              ) : (
                <p className="command-board-sheet-empty">{t("commandBoard.inspector.noBrief")}</p>
              )}
            </div>
          </section>

          {/* ④ 구성원 (담당자 아바타 줄) */}
          <section className="command-board-sheet-sec" data-sheet-section="members">
            <div className="command-board-sheet-sec-head">
              <div className="command-board-sheet-sec-heading">
                <span className="command-board-sheet-sec-icon"><UsersGlyph /></span>
                <h4 className="command-board-sheet-sec-title">{ot("objectives.members.title")}</h4>
              </div>
              <span className="command-board-sheet-sec-meta">{members.length + 1}</span>
            </div>

            <div className="command-board-sheet-sec-body">
              {objective.commander && <MemberRoster objective={objective} t={ot} touchable={!objective.done && !objective.archived}
                objectiveRecordState={objectiveRecordState} objectiveRecordOwnState={objectiveRecordOwnState}
                request={requestMemberChange} call={(path, body) => requestMemberChange(path, body).catch((error) => {
                  setMemberError(ot("objectives.band.failedAction", { reason: bandReason(ot, error) }));
                })} />}
              {memberError && <p role="alert" className="command-board-error">{memberError}</p>}
            </div>
          </section>

          {/* ② 달성 기준 (체크리스트 + 진행 막대) */}
          <section className="command-board-sheet-sec" data-sheet-section="criteria">
            <div className="command-board-sheet-sec-head">
              <div className="command-board-sheet-sec-heading">
                <span className="command-board-sheet-sec-icon"><ChecklistGlyph /></span>
                <h4 className="command-board-sheet-sec-title">{ot("objectives.criteria.title")}</h4>
              </div>
              <div className="command-board-sheet-sec-tools">
                {criteriaProposals.length > 0 ? (
                  <span className="command-board-sheet-badge is-warn">
                    {ot("objectives.criteria.pending", { count: criteriaProposals.length })}
                  </span>
                ) : criteria.length > 0 ? (
                  <span className="command-board-sheet-sec-meta">
                    {ot("objectives.criteria.count", { met: metCriteriaCount, total: criteria.length })}
                  </span>
                ) : null}
                {!criteriaHold && !objective.done && criteriaProposals.length > 1 ? (
                  <button
                    type="button"
                    className="command-board-sheet-btn is-primary"
                    disabled={criteriaBusy}
                    onClick={() => { void runCriterionAction("/criterion/approve-all", {}); }}
                  >
                    {ot("objectives.criteria.approveAll")}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="command-board-sheet-sec-body">
              {criteria.length > 0 ? (
                <>
                  <div className="command-board-sheet-progress" aria-hidden="true">
                    <span className="command-board-sheet-progress-pct">{criteriaPct}%</span>
                    <div className="command-board-sheet-progress-track">
                      <div
                        className={`command-board-sheet-progress-fill${criteriaPct === 100 ? " is-complete" : ""}`}
                        style={{ width: `${criteriaPct}%` }}
                      />
                    </div>
                  </div>
                  <ul className="command-board-sheet-criteria-list">
                    {criteria.map((criterion, index) => {
                      const met = Boolean(criterion.met);
                      const approvedBy = !met && criterion.by === "commander"
                        ? actorDid(ot, criterionApproval(objective, criterion), "approved")
                        : null;
                      return (
                        <li key={criterion.id} className={`command-board-sheet-criterion${met ? " is-met" : ""}`}>
                          <span className="command-board-sheet-criterion-num" aria-hidden="true">
                            {met ? <CheckMarkGlyph /> : index + 1}
                          </span>
                          <div className="command-board-sheet-criterion-body">
                            <p className="command-board-sheet-criterion-text"><LinkText text={criterion.text} /></p>
                            {criterion.met ? (
                              <p className="command-board-sheet-criterion-ev">
                                <LinkText text={ot("objectives.criteria.evidence", { evidence: criterion.met })} />
                              </p>
                            ) : criterion.by === "commander" ? (
                              <p className="command-board-sheet-sub">
                                {approvedBy
                                  ? ot("objectives.criteria.proposedBy", { did: approvedBy })
                                  : ot("objectives.criteria.proposed")}
                              </p>
                            ) : null}
                          </div>
                          <span className="command-board-sheet-criterion-state">
                            {ot(met ? "objectives.criteria.met" : "objectives.criteria.unchecked")}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : null}

              {criteriaHold ? (
                <div className="command-board-sheet-hold-box" data-sheet-decision="criteria" tabIndex={-1}>
                  {criteriaHold.reason ? (
                    <div className="group-card-handed">
                      <span className="group-card-handed-label">{ot("objectives.decision.handed")}</span>
                      <LinkText text={criteriaHold.reason} />
                    </div>
                  ) : null}
                  <HandedInboxDetail objectiveId={objective.id} kind="criteria" language={language} phone={phone} />
                </div>
              ) : criteriaProposals.length > 0 ? (
                <div className="command-board-sheet-proposals">
                  {criteriaProposals.map(renderProposalRow)}
                  {criteriaError ? <p className="command-board-error" role="alert">{criteriaError}</p> : null}
                </div>
              ) : null}

              {criteria.length === 0 && criteriaProposals.length === 0 ? (
                <p className="command-board-sheet-empty">{t("commandBoard.sheet.criteriaEmpty")}</p>
              ) : null}
            </div>
          </section>

          {/* ③ 임무 (체크리스트 + 진행 막대) */}
          <section className="command-board-sheet-sec" data-sheet-section="missions">
            <div className="command-board-sheet-sec-head">
              <div className="command-board-sheet-sec-heading">
                <span className="command-board-sheet-sec-icon"><MissionsGlyph /></span>
                <h4 className="command-board-sheet-sec-title">{ot("objectives.missions.title")}</h4>
              </div>
              {missions.length > 0 ? (
                <span className="command-board-sheet-sec-meta">
                  {ot("objectives.missions.count", { done: doneMissionsCount, total: missions.length })}
                </span>
              ) : null}
            </div>

            <div className="command-board-sheet-sec-body">
              {missions.length > 0 ? (
                <>
                  <div className="command-board-sheet-progress" aria-hidden="true">
                    <span className="command-board-sheet-progress-pct">{missionsPct}%</span>
                    <div className="command-board-sheet-progress-track">
                      <div
                        className={`command-board-sheet-progress-fill${missionsPct === 100 ? " is-complete" : ""}`}
                        style={{ width: `${missionsPct}%` }}
                      />
                    </div>
                  </div>
                  <ul className="command-board-sheet-mission-list">
                    {missions.map(renderMissionCard)}
                  </ul>
                </>
              ) : (
                <p className="command-board-sheet-empty">{ot("objectives.graph.dock.empty")}</p>
              )}
            </div>
          </section>

          {/* ⑥ 증거 · 공유 폴더 (선택 행 인라인 확장) */}
          <section className="command-board-sheet-sec" data-sheet-section="evidence">
            <div className="command-board-sheet-sec-head">
              <div className="command-board-sheet-sec-heading">
                <span className="command-board-sheet-sec-icon"><AttachmentGlyph /></span>
                <h4 className="command-board-sheet-sec-title">{t("commandBoard.sheet.evidenceShared")}</h4>
              </div>
              <div className="command-board-sheet-sec-tools">
                {evidenceTotalCount > 0 ? (
                  <span className="command-board-sheet-sec-meta">{evidenceTotalCount}</span>
                ) : null}
                {results.length > 0 ? (
                  <button
                    type="button"
                    className="command-board-link-btn"
                    onClick={(event) => openResultViewer(objective.id, previewResult?.id ?? results[0]!.id, event.currentTarget, viewerCallbacks())}
                  >
                    <span>{t("commandBoard.sheet.openViewer")}</span>
                    <ExternalGlyph />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="command-board-sheet-sec-body">
              {/* 봉인 증거 · 결과물 */}
              <div className="command-board-sheet-subblock">
                <div className="command-board-sheet-subhead">
                  {ot("objectives.results.title")}{results.length > 0 ? ` (${results.length})` : ""}
                </div>
                {results.length > 0 ? (
                  <div className="command-board-sheet-evidence-list">
                    {results.map((result) => {
                      const missionNum = result.sourceMissionId ? missionIndexById.get(result.sourceMissionId) ?? 0 : 0;
                      const mission = result.sourceMissionId ? missionById.get(result.sourceMissionId) : undefined;
                      const missionTag = missionNum > 0 && mission
                        ? ` · #${missionNum} ${missionTitle(mission)}`
                        : "";

                      if (result.kind === "pr") {
                        return (
                          <div key={result.id} data-inline-preview-key={`result:${result.id}`}>
                            <PrRow
                              result={result}
                              t={ot}
                              language={language}
                              now={now}
                              missionTag={missionTag}
                            />
                          </div>
                        );
                      }

                      if (result.kind === "artifact") {
                        const safeUrl = safeExternalResultUrl(result.url);
                        const title = resultDisplayName(result, ot("objectives.results.artifact.untitled"));
                        return (
                          <div
                            key={result.id}
                            data-inline-preview-key={`result:${result.id}`}
                            className="command-board-sheet-file-row"
                          >
                            <div className="command-board-sheet-file-head">
                              <div className="command-board-sheet-file-main is-static">
                                <span className="command-board-sheet-file-ext" aria-hidden="true">↗</span>
                                <span className="command-board-sheet-file-info">
                                  <span className="command-board-sheet-file-name">{title}</span>
                                  <span className="command-board-sheet-file-sub">
                                    {result.note ? `${result.note}${missionTag}` : missionTag.replace(/^ · /, "") || "claude.ai"}
                                  </span>
                                </span>
                              </div>
                              {safeUrl ? (
                                <a className="command-board-link-btn" href={safeUrl} target="_blank" rel="noopener noreferrer">
                                  {ot("objectives.results.artifact.newTab")}
                                  <ExternalGlyph />
                                </a>
                              ) : null}
                            </div>
                          </div>
                        );
                      }

                      return renderEvidenceRow(result, missionTag);
                    })}
                  </div>
                ) : (
                  <p className="command-board-sheet-empty">{t("commandBoard.sheet.evidenceEmpty")}</p>
                )}
              </div>

              {/* 공유 폴더 */}
              <div className="command-board-sheet-subblock">
                <div className="command-board-sheet-subhead">
                  {ot("objectives.shared.title")}{sharedEntries.length > 0 ? ` (${sharedEntries.length})` : ""}
                  {sharedFolder.list?.truncated ? ` · ${ot("objectives.shared.truncated")}` : ""}
                </div>
                {sharedFolder.failed ? (
                  <p className="command-board-sheet-empty">{ot("objectives.shared.failed")}</p>
                ) : sharedFolder.list === null ? (
                  <p className="command-board-sheet-empty">{ot("objectives.results.loading")}</p>
                ) : sharedGroups.length === 0 ? (
                  <p className="command-board-sheet-empty">{ot("objectives.shared.empty")}</p>
                ) : (
                  <div className="command-board-sheet-shared-groups">
                    {sharedGroups.map((group) => (
                      <div key={group.id} className="command-board-sheet-shared-group">
                        <div className="command-board-sheet-shared-group-label">
                          {ot(`objectives.shared.group.${group.id}` as ObjectiveMessageKey)} ({group.entries.length})
                        </div>
                        <div className="command-board-sheet-evidence-list">
                          {group.entries.map(renderSharedEntryRow)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* ⑦ 후속 · 회고 */}
          <section className="command-board-sheet-sec" data-sheet-section="followup">
            <div className="command-board-sheet-sec-head">
              <div className="command-board-sheet-sec-heading">
                <span className="command-board-sheet-sec-icon"><RetroGlyph /></span>
                <h4 className="command-board-sheet-sec-title">{t("commandBoard.sheet.followupRetro")}</h4>
              </div>
              {followupHold ? (
                <span className="command-board-sheet-badge is-warn">{t("commandBoard.sheet.personTurn")}</span>
              ) : null}
            </div>

            <div className="command-board-sheet-sec-body">
              {/* 회고 */}
              {objective.handoff ? (
                <div className="command-board-sheet-subblock">
                  <div className="command-board-sheet-subhead">{ot("objectives.retro.title")}</div>
                  <Retrospective
                    t={ot}
                    by={objective.handoff.by}
                    good={objective.handoff.retrospective?.wentWell.map((pair) => ({ text: pair.point, aside: pair.because })) ?? []}
                    regret={objective.handoff.retrospective?.fellShort.map((pair) => ({ text: pair.point, aside: pair.ifOnly })) ?? []}
                  />
                </div>
              ) : null}

              {/* 사람 차례 후속 승격(1클릭 채택·폐기·돌려주기 제자리 처리) */}
              {followupHold ? (
                <div className="command-board-sheet-subblock" data-sheet-decision="followup" tabIndex={-1}>
                  <HandedFollowupCard
                    objectiveId={objective.id}
                    language={language}
                    phone={phone}
                    open={handleOpenChat}
                  />
                </div>
              ) : !objective.done && followupOpenList.length > 0 ? (
                <div className="command-board-sheet-subblock">
                  <div className="command-board-sheet-subhead">
                    {ot("objectives.followup.results")} ({followupOpenList.length})
                  </div>
                  <FollowupCandidateList
                    candidates={followupOpenList}
                    selectable={false}
                    selection={EMPTY_IDS}
                    t={ot}
                    idPrefix={`sheet-followup-${objective.id}`}
                    openId={followupOpenId}
                    onOpenChange={setFollowupOpenId}
                    onToggleCheck={() => {}}
                  />
                  <FollowupDiscardedTrace discarded={followupDiscarded} t={ot} />
                </div>
              ) : null}

              {/* 후속 배치 결과 및 완료 뒤 남은 후보 */}
              {followupBatches.length > 0 || followupHistory || (objective.done && followupOpenList.length > 0) ? (
                <div className="command-board-sheet-subblock">
                  <div className="command-board-sheet-subhead">{ot("objectives.followup.results")}</div>
                  <FollowupBatchResults
                    batches={followupBatches}
                    leftover={objective.done ? followupOpenList : []}
                    historyTotal={followupHistory}
                    language={language}
                    t={ot}
                    onRetry={handleRetryFollowup}
                    onOpenObjective={handleOpenRelatedObjective}
                  />
                </div>
              ) : null}

              {!objective.handoff && !followupHold && followupOpenList.length === 0 && followupBatches.length === 0 && !followupHistory ? (
                <p className="command-board-sheet-empty">{t("commandBoard.sheet.followupRetroEmpty")}</p>
              ) : null}
            </div>
          </section>
        </div>
      </div>
      <footer className="command-board-sheet-footer">
      {composerError ? <p className="command-board-error" role="alert">{composerError}</p> : null}
      <form className="command-board-sheet-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <input type="text" className="command-board-sheet-input" value={text}
          placeholder={ct("commodore.panel.composerPlaceholder")} aria-label={ct("commodore.panel.composerPlaceholder")}
          onChange={(event) => draft.edit(event.target.value.split(CONVERSATION_REFERENCE_MARK).join(""))}
          onKeyDown={(event) => { if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }}
          autoComplete="off" />
        <button type="submit" className="command-board-sheet-send" aria-label={ct("commodore.panel.composerSend")} disabled={sending || !text.trim()}>
          <SendGlyph />
        </button>
      </form>
      </footer>
      </div>
    </div>
  );
}
