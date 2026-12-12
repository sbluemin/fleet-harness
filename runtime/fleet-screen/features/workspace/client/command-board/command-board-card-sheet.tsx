import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type AnimationEvent as ReactAnimationEvent, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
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
import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";
import { openCommodoreConversation } from "../../../commodore/client/commodore-conversation.js";
import { CommodoreComposer, fillCommodoreComposerDraft, hasCommodoreComposerDraft } from "../../../commodore/client/commodore-inbox-section.js";
import { cardDraftKey, getQuickDraft } from "./command-board-store.js";
import { MAX_COMMODORE_REFERENCES } from "../../../commodore/client/commodore-reference-input.js";
import { messageCommodore } from "../../../commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { prefersReducedMotion } from "../../../commodore/client/motion.js";
import { MentionChip } from "../../../execution/client/composer-primitives/mention-chip.js";
import { actorDid, criterionApproval } from "../../../objectives/client/actors.js";
import { NoteAttachments } from "../../../objectives/client/attachments.js";
import { bandReason } from "../../../objectives/client/board-action-reasons.js";
import { livePersonHolds } from "../../../objectives/client/board-commodore.js";
import { DecisionList } from "../../../objectives/client/decisions.js";
import { resultFileUrl, sharedFileUrl } from "../../../objectives/client/file-urls.js";
import { FollowupBatchResults, FollowupCandidateList, FollowupDiscardedTrace } from "../../../objectives/client/followups-view.js";
import { discardedFollowups, openFollowups, readBatches, readHistory, readOrigin } from "../../../objectives/client/followups.js";
import { goToObjective } from "../../../objectives/client/fresh-conversation.js";
import { graphMissionStates } from "../../../objectives/client/graph.js";
import { HandedFollowupCard } from "../../../objectives/client/handed-followups.js";
import { HandedInboxDetail } from "../../../objectives/client/handed-inbox.js";
import { getT, type ObjectiveMessageKey } from "../../../objectives/client/i18n/index.js";
import { launchedWords, launchWords, ProviderGlyph, useLaunchRows } from "../../../objectives/client/launch-control.js";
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
import { openResultWindow, openSharedFolderWindow } from "../../../objectives/client/result-window.js";
import { Retrospective } from "../../../objectives/client/retrospective.js";
import { useSharedFolder } from "../../../objectives/client/shared-folder-count.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import {
  COMMAND_BOARD_COLUMNS,
  commandBoardPresets,
  decisionLabelKey,
  formatRelativeTime,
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

const ActivityGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 3.5h10a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.5L3.2 14v-2.3H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" />
    <path d="M5.2 6.8h5.6M5.2 9.2h3.6" />
  </svg>
);

const EMPTY_IDS: ReadonlySet<string> = new Set();

const FOCUSABLE_SELECTOR = [
  "button:not(:disabled)",
  "a[href]",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

type InlinePreview =
  | { readonly kind: "result"; readonly id: string }
  | { readonly kind: "shared"; readonly path: string };

function shownActivity(activity: string): string {
  return activity === "background" ? "running" : activity;
}

function memberStateWord(
  ot: ReturnType<typeof getT>,
  state: string,
  outcome?: string,
): { readonly label: string; readonly tone: "running" | "awaiting" | "failed" | "idle" } {
  const isWorkingOrAwaiting = state === "running" || state === "awaiting";
  if (outcome === "failed" && !isWorkingOrAwaiting) return { label: ot("objectives.members.failed"), tone: "failed" };
  if (state === "archived") return { label: ot("objectives.members.archived"), tone: "idle" };
  if (state === "ended" || state === "closed") return { label: ot("objectives.members.dormant"), tone: "idle" };
  if (state === "running") return { label: ot("objectives.members.working"), tone: "running" };
  if (state === "awaiting") return { label: ot("objectives.awaiting.word"), tone: "awaiting" };
  return { label: ot("objectives.members.idle"), tone: "idle" };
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

function collectFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute("hidden") || el.closest("[aria-hidden='true']")) return false;
    return el.getClientRects().length > 0 || el.offsetParent !== null;
  });
}

/**
 * 카드 모달 컴포저 본문의 인라인 U+FFFC 표식과 참조 배열을 서버 계약(routes.ts: 표식 수 === 참조 수, 중복·상한 금지)에 맞게 맞춘다.
 * 이미 현재 목표가 멘션돼 있으면 표식·참조를 그대로 유지하고, 아니면 현재 목표 표식을 맨 앞에 붙이면서 상한을 넘는 추가 표식·참조를 함께 잘라낸다.
 */
export function buildCardDispatchPayload(
  objectiveId: string,
  rawText: string,
  references: readonly (string | { readonly kind: "commodore"; readonly id: string })[],
): {
  readonly body: string;
  readonly references: readonly (string | { readonly kind: "commodore"; readonly id: string })[];
} {
  const trimmed = rawText.trim();
  const segments = trimmed.split(CONVERSATION_REFERENCE_MARK);
  const inlineCount = Math.min(segments.length - 1, references.length);
  const hasSelf = references.slice(0, inlineCount).some((entry) => entry === objectiveId);

  if (hasSelf) {
    const keptCount = Math.min(inlineCount, MAX_COMMODORE_REFERENCES);
    let body = segments[0] ?? "";
    for (let i = 0; i < segments.length - 1; i += 1) {
      if (i < keptCount) body += CONVERSATION_REFERENCE_MARK;
      body += segments[i + 1] ?? "";
    }
    return {
      body: body.trim(),
      references: references.slice(0, keptCount),
    };
  }

  const maxExtra = Math.max(0, MAX_COMMODORE_REFERENCES - 1);
  const keptExtra = Math.min(inlineCount, maxExtra);
  let rest = segments[0] ?? "";
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (i < keptExtra) rest += CONVERSATION_REFERENCE_MARK;
    rest += segments[i + 1] ?? "";
  }
  const cleanRest = rest.trim();
  return {
    body: cleanRest ? `${CONVERSATION_REFERENCE_MARK} ${cleanRest}` : CONVERSATION_REFERENCE_MARK,
    references: [objectiveId, ...references.slice(0, keptExtra)],
  };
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
 * 카드 모달 닫힘 애니메이션 종료 뒤 언마운트를 보장하는 표시 상태 훅.
 * 실제 브라우저에서는 CSS exit 애니메이션이 끝날 때까지 모달을 유지하고,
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
  readonly item: CommandBoardCardItem;
  readonly commodore: CommandBoardCommodore;
  readonly tone: string;
  readonly language: "en" | "ko";
  readonly phone?: boolean;
  readonly autoFocusClose?: boolean;
  readonly decisionTarget?: PersonHoldTarget;
  readonly topSlot?: ReactNode;
  readonly headerAction?: ReactNode;
  readonly onClose: () => void;
  readonly onOpenObjective?: () => void;
  readonly onOpenCommodore?: () => void;
  readonly onSelectObjective?: (objectiveId: string) => boolean;
  readonly onDispatch: (text: string) => Promise<void>;
}

/**
 * 트렐로형 가운데 카드 모달(카드 뒷면) — 왼쪽 본문(제목·구성원·브리핑·달성 기준·임무·증거/공유 폴더·후속/회고)과
 * 오른쪽 '활동' 칸(상단 사령관 입력창 재사용 + 상담·결정 흐름) 2단 구성으로 7그룹 정보를 손실 없이 정돈한다.
 * 기준 제안 승인·검토 완료·후속 채택/폐기·결정 패킷 연동을 제자리에서 유지한다.
 */
export function CommandBoardCardSheet({
  item,
  commodore,
  tone,
  language,
  phone = false,
  autoFocusClose = false,
  decisionTarget,
  topSlot,
  headerAction,
  onClose,
  onOpenObjective,
  onOpenCommodore,
  onSelectObjective,
  onDispatch,
}: CommandBoardCardSheetProps) {
  const t = useT();
  const ot = useMemo(() => getT(language, phone), [language, phone]);
  const ct = useMemo(() => getCommodoreT(language), [language]);
  const openBriefLink = useObjectiveBriefOpenLink();
  const activeServer = useOptionalActiveServerStore();
  const launchRows = useLaunchRows();
  const objectiveSummaries = useObjectiveSummaries();
  const now = useNow();

  // 카드가 열린 동안 실시간 구독 + 전체 목표 데이터 수화(결정·결과·회고·후속·상담 누락 방지)
  const readLiveObjective = useCallback(() => findAnyObjective(item.id), [item.id]);
  const liveObjective = useSyncExternalStore(subscribeObjectiveOrFinished, readLiveObjective, readLiveObjective);
  const objective = liveObjective ?? item.objective;

  useEffect(() => {
    if (!objectivesApi()) return;
    void loadObjective(item.id).catch(() => undefined);
  }, [item.id]);

  // 공유 폴더 실시간 로드(모달이 열려 있는 동안)
  const sharedFolder = useSharedFolder(objective, true);
  const sharedEntries = sharedFolder.list?.entries ?? [];
  const sharedGroups = useMemo(() => groupSharedFolderEntries(sharedEntries), [sharedEntries]);

  // 섹션별 로컬 인터랙션 상태(임무 기록 펼침, 인라인 기준 제안, 인라인 증거/공유 미리보기, 후속 후보 펼침, 지시 컴포저)
  const [expandedMissionRecords, setExpandedMissionRecords] = useState<ReadonlySet<string>>(() => new Set());
  const [inlinePreview, setInlinePreview] = useState<InlinePreview | null>(null);
  const [followupOpenId, setFollowupOpenId] = useState<string | null>(null);

  const [criteriaBusy, setCriteriaBusy] = useState(false);
  const [criteriaError, setCriteriaError] = useState<string | null>(null);
  const [annotatingProposalId, setAnnotatingProposalId] = useState<string | null>(null);

  const [pickedPresetId, setPickedPresetId] = useState<string | null>(null);
  const [composerError, setComposerError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const draftKey = cardDraftKey(commodore.id, objective.id);
  const draftServer = activeServer ?? getActiveServer();
  useLayoutEffect(() => {
    // 입력기가 선 뒤 빈 상세로만 한 번 옮긴다. 전송 중이거나 상세에 글·참조·첨부가 있으면 둘 다 둔다.
    if (draftServer !== getActiveServer() || hasCommodoreComposerDraft(draftKey, draftServer)) return;
    const quick = getQuickDraft(draftKey, draftServer);
    const source = quick.read();
    if (source.sending || !source.text.trim()) return;
    fillCommodoreComposerDraft(draftKey, source.text);
    if (quick.read() === source && hasCommodoreComposerDraft(draftKey, draftServer)) quick.edit("");
  }, [draftKey, draftServer]);

  useEffect(() => {
    setExpandedMissionRecords(new Set());
    setInlinePreview(null);
    setFollowupOpenId(null);
    setCriteriaError(null);
    setAnnotatingProposalId(null);
    setPickedPresetId(null);
    setComposerError(null);
  }, [item.id]);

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
  const noteText = (typeof objective.note === "string" ? objective.note : item.note ?? "").trim();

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

  const colMeta = COMMAND_BOARD_COLUMNS.find((c) => c.id === item.column);
  const presets = commandBoardPresets({ ...item, personHolds: activeHolds });
  const launchLabels = useMemo(
    () => ({ auto: ot("objectives.commander.effortAuto"), fallback: ot("objectives.launch.default") }),
    [ot],
  );

  const toneStyle = {
    "--cb-tone-ink": `var(--id-${tone})`,
    "--cb-tone-body": `var(--mongle-${tone})`,
  } as CSSProperties;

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
      if (autoFocusClose) closeRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [autoFocusClose, decisionTarget, focusDecisionTarget]);

  const handleOpenChat = useCallback(() => {
    if (onOpenObjective) onOpenObjective();
    else openCommanderConversation(item.commodoreId, item.id);
  }, [item.commodoreId, item.id, onOpenObjective]);

  const handleOpenCommodore = useCallback(() => {
    if (onOpenCommodore) onOpenCommodore();
    else openCommodoreConversation(commodore.id);
  }, [commodore.id, onOpenCommodore]);

  const handleOpenRelatedObjective = useCallback((targetId: string) => {
    if (onSelectObjective?.(targetId)) return;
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
  }, [onClose, onSelectObjective]);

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

  // 모달 내부 포커스 트랩 — Tab / Shift+Tab이 뒤 보드로 빠져나가지 않도록 순환한다.
  const handleSheetKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const root = rootRef.current;
    if (!root) return;
    const focusables = collectFocusable(root);
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (!active || active === first || !root.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !root.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  // 사령관 공용 입력창(CommodoreComposer)의 전송을 카드 대상(@목표 참조) 지시 경로로 연결한다.
  const handleComposerSend = useCallback(async ({
    text,
    attachmentIds,
    references,
  }: {
    readonly text: string;
    readonly attachmentIds: readonly string[];
    readonly references: readonly (string | { readonly kind: "commodore"; readonly id: string })[];
  }) => {
    setComposerError(null);
    if (attachmentIds.length === 0 && references.length === 0) {
      await onDispatch(text);
      setPickedPresetId(null);
      return;
    }
    const payload = buildCardDispatchPayload(objective.id, text, references);
    await messageCommodore(
      commodore.id,
      payload.body,
      attachmentIds.length > 0 ? attachmentIds : undefined,
      payload.references,
    );
    setPickedPresetId(null);
    onClose();
  }, [commodore.id, objective.id, onClose, onDispatch]);

  const handleComposerFail = useCallback((caught: unknown) => {
    const code = caught instanceof Error && caught.message ? caught.message : "failed";
    setComposerError(t("commandBoard.error.sendFailed", { code }));
  }, [t]);

  const handleComposerClear = useCallback(() => {
    setComposerError(null);
  }, []);

  // 현재 선택된 인라인 증거/공유 폴더 미리보기 대상 해소
  const previewResult = inlinePreview?.kind === "result"
    ? results.find((entry) => entry.id === inlinePreview.id) ?? null
    : null;
  const previewShared = inlinePreview?.kind === "shared"
    ? sharedEntries.find((entry) => entry.path === inlinePreview.path) ?? null
    : null;

  const commanderState = memberStateWord(
    ot,
    objectiveRecordOwnState(objective.id),
    objective.commander?.outcome,
  );
  const commanderHasSession = Boolean(objective.commander?.started || objective.hasSession);
  const commanderModelInfo = commanderHasSession
    ? launchedWords(launchRows, objective.commander?.model, objective.commander?.effort, launchLabels)
    : (() => {
        const words = launchWords(launchRows, objective.commander?.model, objective.commander?.effort, launchLabels.auto);
        return { model: objective.commander?.model ?? null, words, title: `${words.model} · ${words.effort}` };
      })();
  const commanderMissionCount = missions.filter((mission) => mission.member === null).length;

  const titleText = objective.title || item.title;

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
      <li key={mission.id} className={`command-board-sheet-mission${mission.done ? " is-done" : ""}`}>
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

  const renderInlinePreview = () => {
    if (previewResult && previewResult.kind === "evidence") {
      const title = resultDisplayName(previewResult, ot("objectives.results.artifact.untitled"));
      const src = resultFileUrl(objective.id, previewResult);
      return (
        <div className="command-board-sheet-preview">
          <div className="command-board-sheet-preview-head">
            <div className="command-board-sheet-preview-titles">
              <span className="command-board-sheet-preview-name">{title}</span>
              <span className="command-board-sheet-preview-meta">
                {previewResult.name} · {bytesLabel(previewResult.bytes)}
                {previewResult.width && previewResult.height ? ` · ${previewResult.width}×${previewResult.height}` : ""}
                {` · ${absolute(previewResult.capturedAt, language)}`}
              </span>
            </div>
            <div className="command-board-sheet-preview-acts">
              <button
                type="button"
                className="command-board-link-btn"
                onClick={(event) => openResultWindow(objective.id, previewResult.id, event.currentTarget)}
              >
                <span>{t("commandBoard.sheet.openViewer")}</span>
                <ExternalGlyph />
              </button>
              <button
                type="button"
                className="command-board-icon-btn is-compact"
                aria-label={t("commandBoard.sheet.previewClose")}
                onClick={() => setInlinePreview(null)}
              >
                <CloseGlyph />
              </button>
            </div>
          </div>
          {previewResult.note ? (
            <p className="command-board-sheet-preview-note"><LinkText text={previewResult.note} /></p>
          ) : null}
          <div className="command-board-sheet-preview-stage">
            {previewResult.mediaType === "text/plain" ? (
              <EvidenceTextContent
                key={`${previewResult.id}:${previewResult.evidenceId}`}
                t={ot}
                src={src}
                name={previewResult.name}
              />
            ) : (
              <img
                className="command-board-sheet-preview-img"
                key={`${previewResult.id}:${previewResult.evidenceId}`}
                src={resolveObjectiveMediaUrl(src, activeServer)}
                alt={title}
                draggable={false}
              />
            )}
          </div>
        </div>
      );
    }

    if (previewShared) {
      const sharedName = previewShared.path.split("/").at(-1) ?? previewShared.path;
      const previewable = sharedFolderPreviewable(previewShared);
      return (
        <div className="command-board-sheet-preview">
          <div className="command-board-sheet-preview-head">
            <div className="command-board-sheet-preview-titles">
              <span className="command-board-sheet-preview-name">{sharedName}</span>
              <span className="command-board-sheet-preview-meta">
                {previewShared.path !== sharedName ? `${previewShared.path} · ` : ""}
                {bytesLabel(previewShared.bytes)} · {absolute(previewShared.modifiedAt, language)}
              </span>
            </div>
            <div className="command-board-sheet-preview-acts">
              <a
                className="command-board-link-btn"
                href={resolveObjectiveMediaUrl(sharedFileUrl(objective.id, previewShared.path, true), activeServer)}
                download
              >
                {ot("objectives.shared.download")}
              </a>
              <button
                type="button"
                className="command-board-link-btn"
                onClick={(event) => openSharedFolderWindow(objective.id, sharedEntries, previewShared.path, event.currentTarget)}
              >
                <span>{t("commandBoard.sheet.openViewer")}</span>
                <ExternalGlyph />
              </button>
              <button
                type="button"
                className="command-board-icon-btn is-compact"
                aria-label={t("commandBoard.sheet.previewClose")}
                onClick={() => setInlinePreview(null)}
              >
                <CloseGlyph />
              </button>
            </div>
          </div>
          <div className="command-board-sheet-preview-stage">
            {!previewable ? (
              <div className="command-board-sheet-empty">{ot("objectives.shared.noPreview")}</div>
            ) : previewShared.kind === "image" ? (
              <img
                className="command-board-sheet-preview-img"
                key={previewShared.path}
                src={resolveObjectiveMediaUrl(sharedFileUrl(objective.id, previewShared.path), activeServer)}
                alt={sharedName}
                draggable={false}
              />
            ) : (
              <SharedFileTextContent
                key={previewShared.path}
                t={ot}
                objectiveId={objective.id}
                entry={previewShared}
                plain={!/\.(md|markdown|json)$/i.test(sharedName)}
              />
            )}
          </div>
        </div>
      );
    }

    return null;
  };

  const renderSharedEntryRow = (entry: SharedFolderEntry) => {
    const fileName = entry.path.split("/").at(-1) ?? entry.path;
    const isSelected = inlinePreview?.kind === "shared" && inlinePreview.path === entry.path;
    const previewable = sharedFolderPreviewable(entry);
    return (
      <div key={entry.path} className={`command-board-sheet-file-row${isSelected ? " is-selected" : ""}`}>
        <button
          type="button"
          className="command-board-sheet-file-main"
          aria-pressed={isSelected}
          onClick={() => setInlinePreview(isSelected ? null : { kind: "shared", path: entry.path })}
        >
          {entry.kind === "image" && previewable ? (
            <img
              className="command-board-sheet-file-thumb"
              src={resolveObjectiveMediaUrl(sharedFileUrl(objective.id, entry.path), activeServer)}
              alt=""
              loading="lazy"
              draggable={false}
            />
          ) : (
            <span className="command-board-sheet-file-ext" aria-hidden="true">{fileExtBadge(fileName)}</span>
          )}
          <span className="command-board-sheet-file-info">
            <span className="command-board-sheet-file-name">{fileName}</span>
            <span className="command-board-sheet-file-sub">
              {entry.path !== fileName ? `${entry.path} · ` : ""}{bytesLabel(entry.bytes)}
            </span>
          </span>
        </button>
        <a
          className="command-board-link-btn"
          href={resolveObjectiveMediaUrl(sharedFileUrl(objective.id, entry.path, true), activeServer)}
          download
        >
          {ot("objectives.shared.download")}
        </a>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className="command-board-sheet"
      data-command-board-sheet={objective.id}
      style={toneStyle}
      onKeyDown={handleSheetKeyDown}
    >
      {/* 상단 얇은 바: 상태 열·사령관·기한 + 결정 패킷/상태 이동·대화 링크·닫기 */}
      <header className="command-board-sheet-topbar">
        <div className="command-board-sheet-topbar-meta">
          {colMeta ? (
            <span className="command-board-sheet-col-badge">
              <span className={`command-board-col-dot is-${colMeta.id}`} aria-hidden="true" />
              <span>{t(colMeta.labelKey)}</span>
            </span>
          ) : null}
          <span className="command-board-sheet-comm">
            <CommodoreAvatar
              commodoreId={commodore.id}
              state={commodore.running ? "running" : "idle"}
              size={16}
              label=""
              decorative
            />
            <span>{commodore.name}</span>
          </span>
          {item.due ? (
            <span className={`command-board-due${item.due.overdue ? " is-overdue" : ""}`}>
              {item.due.overdue
                ? t("commandBoard.card.overdue", { date: formatShortDueDate(item.due.date) })
                : formatShortDueDate(item.due.date)}
            </span>
          ) : null}
        </div>

        <div className="command-board-sheet-head-actions">
          {headerAction}
          {!phone || onOpenCommodore ? (
            <button type="button" className="command-board-link-btn" onClick={handleOpenCommodore}>
              <span>{t("commandBoard.card.openCommodoreChat")}</span>
              <ExternalGlyph />
            </button>
          ) : null}
          <button type="button" className="command-board-link-btn" onClick={handleOpenChat}>
            <span>{item.column === "fresh" ? t("commandBoard.card.openStart") : t("commandBoard.card.openChat")}</span>
            <ExternalGlyph />
          </button>
          <button
            ref={closeRef}
            type="button"
            className="command-board-icon-btn is-compact"
            aria-label={t("commandBoard.inspector.closeAria")}
            onClick={onClose}
          >
            <CloseGlyph />
          </button>
        </div>
      </header>

      {/* 트렐로 2단 본문: 왼쪽 카드 상세(6그룹) + 오른쪽 활동 칸(사령관 입력창 + 상담·결정) */}
      <div className="command-board-sheet-columns">
        <div ref={mainScrollRef} className="command-board-sheet-main">
          {topSlot}

          {/* 목표 제목 */}
          <div className="command-board-sheet-hero">
            <span className={`command-board-sheet-status-ring is-${item.column}`} aria-hidden="true">
              {item.column === "done" ? <CheckMarkGlyph /> : null}
            </span>
            <h2 className="command-board-sheet-title">{titleText}</h2>
          </div>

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
          ) : item.column === "review" && item.reviewNote ? (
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
              <ul className="command-board-sheet-member-strip">
                {/* 지휘관 */}
                <li className="command-board-sheet-member-chip">
                  <ObjectiveAvatar
                    objectiveId={objective.id}
                    role="commander"
                    state={commanderMongleState(objective, objectiveRecordState(objective.id))}
                    size={24}
                  />
                  <div className="command-board-sheet-member-main">
                    <div className="command-board-sheet-member-top">
                      <span className="command-board-sheet-member-role">{ot("objectives.commander.title")}</span>
                      <span className={`command-board-sheet-member-state is-${commanderState.tone}`}>
                        <span className="command-board-sheet-member-dot" aria-hidden="true" />
                        <span>{commanderState.label}</span>
                      </span>
                    </div>
                    <div className="command-board-sheet-member-meta">
                      <span className="command-board-sheet-model" title={commanderModelInfo.title}>
                        <ProviderGlyph model={commanderModelInfo.model ?? undefined} />
                        <span>{commanderModelInfo.words.model} · {commanderModelInfo.words.effort}</span>
                      </span>
                      {commanderMissionCount > 0 ? (
                        <span>{ot("objectives.members.missions", { count: commanderMissionCount })}</span>
                      ) : null}
                    </div>
                  </div>
                </li>

                {/* 편성된 구성원 */}
                {members.map((member) => {
                  const rawActivity = member.sessionName !== null ? objectiveRecordOwnState(member.id) : "closed";
                  const stateInfo = memberStateWord(ot, rawActivity, member.outcome);
                  const assignedCount = missions.filter((mission) => mission.member === member.id).length;
                  const modelSummary = member.model
                    ? launchedWords(launchRows, member.model, member.effort, launchLabels)
                    : member.launch?.model
                      ? (() => {
                          const words = launchWords(launchRows, member.launch.model, member.launch.effort, launchLabels.auto);
                          return { model: member.launch.model, words, title: `${words.model} · ${words.effort}` };
                        })()
                      : null;
                  return (
                    <li key={member.id} className="command-board-sheet-member-chip" title={member.brief || undefined}>
                      <ObjectiveAvatar
                        objectiveId={member.id}
                        role="member"
                        state={memberMongleState(objective, member.id, member.sessionName !== null ? objectiveRecordState(member.id) : "closed")}
                        size={24}
                      />
                      <div className="command-board-sheet-member-main">
                        <div className="command-board-sheet-member-top">
                          <span className="command-board-sheet-member-role">{member.role}</span>
                          <span className={`command-board-sheet-member-state is-${stateInfo.tone}`}>
                            <span className="command-board-sheet-member-dot" aria-hidden="true" />
                            <span>{stateInfo.label}</span>
                          </span>
                        </div>
                        {member.brief ? (
                          <p className="command-board-sheet-sub">{member.brief}</p>
                        ) : null}
                        <div className="command-board-sheet-member-meta">
                          {modelSummary ? (
                            <span className="command-board-sheet-model" title={modelSummary.title}>
                              <ProviderGlyph model={modelSummary.model ?? undefined} />
                              <span>{modelSummary.words.model} · {modelSummary.words.effort}</span>
                            </span>
                          ) : (
                            <span>{ot("objectives.members.assigned")}</span>
                          )}
                          {assignedCount > 0 ? (
                            <span>{ot("objectives.members.missions", { count: assignedCount })}</span>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {members.length === 0 ? (
                <p className="command-board-sheet-empty">{ot("objectives.members.empty")}</p>
              ) : null}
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

          {/* ⑥ 증거 · 공유 폴더 (트렐로 첨부 목록 + 1층 인라인 미리보기) */}
          <section className="command-board-sheet-sec" data-sheet-section="evidence-shared">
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
                    onClick={(event) => openResultWindow(objective.id, results[0]!.id, event.currentTarget)}
                  >
                    <span>{t("commandBoard.sheet.openViewer")}</span>
                    <ExternalGlyph />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="command-board-sheet-sec-body">
              {renderInlinePreview()}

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
                          <PrRow
                            key={result.id}
                            result={result}
                            t={ot}
                            language={language}
                            now={now}
                            missionTag={missionTag}
                          />
                        );
                      }

                      if (result.kind === "artifact") {
                        const safeUrl = safeExternalResultUrl(result.url);
                        const title = resultDisplayName(result, ot("objectives.results.artifact.untitled"));
                        return (
                          <div key={result.id} className="command-board-sheet-file-row">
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
                        );
                      }

                      const isSelected = inlinePreview?.kind === "result" && inlinePreview.id === result.id;
                      const title = resultDisplayName(result, ot("objectives.results.artifact.untitled"));
                      const fileUrl = resultFileUrl(objective.id, result);
                      return (
                        <div key={result.id} className={`command-board-sheet-file-row${isSelected ? " is-selected" : ""}`}>
                          <button
                            type="button"
                            className="command-board-sheet-file-main"
                            aria-pressed={isSelected}
                            onClick={() => setInlinePreview(isSelected ? null : { kind: "result", id: result.id })}
                          >
                            {result.mediaType !== "text/plain" ? (
                              <img
                                className="command-board-sheet-file-thumb"
                                src={resolveObjectiveMediaUrl(fileUrl, activeServer)}
                                alt=""
                                loading="lazy"
                                draggable={false}
                              />
                            ) : (
                              <span className="command-board-sheet-file-ext" aria-hidden="true">{fileExtBadge(result.name)}</span>
                            )}
                            <span className="command-board-sheet-file-info">
                              <span className="command-board-sheet-file-name">{title}</span>
                              <span className="command-board-sheet-file-sub">
                                {bytesLabel(result.bytes)}{missionTag}{result.note ? ` · ${result.note}` : ""}
                              </span>
                            </span>
                          </button>
                        </div>
                      );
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
          <section className="command-board-sheet-sec" data-sheet-section="followup-retro">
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

        {/* 오른쪽 '활동' 칸: 맨 위 사령관 입력창(재사용, 팝오버 없음) + ⑤ 상담·결정 흐름 */}
        <aside className="command-board-sheet-activity" aria-label={t("commandBoard.sheet.activity")}>
          <div className="command-board-sheet-activity-head">
            <div className="command-board-sheet-sec-heading">
              <span className="command-board-sheet-sec-icon"><ActivityGlyph /></span>
              <h4 className="command-board-sheet-sec-title">{t("commandBoard.sheet.activity")}</h4>
            </div>
            <span className="command-board-sheet-sec-meta">{formatRelativeTime(item.updatedAt, language)}</span>
          </div>

          {/* 트렐로 'Write a comment…' 자리: 추가 클릭·팝오버 없이 바로 사령관에게 지시 */}
          <div className="command-board-sheet-composer-slot">
            <div className="command-board-sheet-composer-target">
              <span className="command-board-sheet-composer-who">
                <CommodoreAvatar
                  commodoreId={commodore.id}
                  state={commodore.running ? "running" : "idle"}
                  size={16}
                  label=""
                  decorative
                />
                <span>{t("commandBoard.card.instructHeading", { name: commodore.name })}</span>
              </span>
              <span className="command-board-sheet-composer-ref" data-command-board-ref-chip={objective.id}>
                <MentionChip
                  label={titleText}
                  title={`@${titleText}`}
                  tone={tone}
                  mark={
                    <ObjectiveAvatar
                      objectiveId={objective.id}
                      role="commander"
                      state={commanderMongleState(objective, objectiveRecordState(objective.id))}
                      size={16}
                    />
                  }
                />
              </span>
            </div>

            <div className="command-board-sheet-composer-host">
              <CommodoreComposer
                t={ct}
                theaterId={commodore.id}
                draftKey={draftKey}
                active
                placeholder={t("commandBoard.card.promptPlaceholder")}
                ariaLabel={t("commandBoard.card.promptAria", { name: commodore.name })}
                onFail={handleComposerFail}
                onClear={handleComposerClear}
                sender={handleComposerSend}
              />
              {composerError ? <p className="command-board-error" role="alert">{composerError}</p> : null}
            </div>

            <div className="command-board-presets" role="group" aria-label={t("commandBoard.card.presetsAria")}>
              {presets.map((preset) => {
                if ("target" in preset) {
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className="command-board-preset-chip is-decision"
                      data-command-board-decision-preset={preset.target}
                      onClick={() => {
                        focusDecisionTarget(preset.target);
                      }}
                    >
                      {t("commandBoard.decision.open", { label: t(preset.labelKey) })}
                    </button>
                  );
                }
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`command-board-preset-chip${pickedPresetId === preset.id ? " is-picked" : ""}`}
                    onClick={() => {
                      const text = t(preset.promptKey);
                      setPickedPresetId(preset.id);
                      setComposerError(null);
                      fillCommodoreComposerDraft(draftKey, text);
                    }}
                  >
                    {t(preset.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ⑤ 상담 · 결정 흐름 */}
          <section className="command-board-sheet-activity-feed" data-sheet-section="consultations-decisions">
            <div className="command-board-sheet-sec-head">
              <h4 className="command-board-sheet-subhead">{t("commandBoard.sheet.consultDecisions")}</h4>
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
      </div>
    </div>
  );
}
