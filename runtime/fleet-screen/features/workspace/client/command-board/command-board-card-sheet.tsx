import { VoyageCriterionDetail, VoyageReturnedReason, voyageStateLabel } from "../../../objectives/client/voyage-criteria.js";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type AnimationEvent as ReactAnimationEvent, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefCallback, type RefObject } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { BriefMarkdown } from "@fleet-console/markdown/brief";
import "@fleet-console/markdown/styles.css";

import { heldItemStands, livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { criterionSealed, runsWithoutMissions,
  missionTitle,
  type Objective,
  type ObjectiveCriterionProposal,
  type ObjectiveMission,
  type ObjectiveResult,
  type PersonHoldTarget,
} from "@fleet-console/protocol/features/objectives/shared/types";
import type { SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry-context.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { CaptionTipHost, CaptionWorldGlyph } from "../components/caption-actions.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { commodoreAvatarKey, objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useAvatarAccent } from "../avatar-accent.js";
import { usePanelFadeLeaving } from "../../../commodore/client/panel-fade.js";
import { revealCommodoreTurn } from "../../../commodore/client/commodore-conversation-nav.js";
import { openTaskforceRequest, TASKFORCE_SURFACE_ID } from "../../../commodore/client/taskforce/nav.js";
import { useCommodore, useCommodoreName } from "../../../commodore/client/commodore-state.js";
import { commodoreConsultationCutoff } from "../../../commodore/client/commodore-chat.js";
import { projectCommodoreObjectiveSplit, type ObjectivePanelTimeline } from "../../../commodore/client/commodore-objective-timeline.js";
import { useCommodoreObjectiveIndex } from "../../../commodore/client/commodore-reference-input.js";
import { buildDispatchGroups } from "../../../execution/client/agent/chat/group/dispatch-flow-model.js";
import { ConversationCommodoreContext } from "../../../execution/client/agent/chat/group/speaker-mark.js";
import { openObjectiveDetail, type OpenObjectiveDetailRequest } from "../../../objectives/client/unified-detail-nav.js";
import type { CommodoreReferenceValue } from "../../../commodore/client/commodore-reference-input.js";
import { CommandBoardConversationDrawer } from "./command-board-conversation-drawer.js";
import { CommandBoardPhoneHandoff } from "./command-board-phone-handoff.js";
import { createFlowPresence } from "./flow-presence.js";
import {
  criterionFoldKey,
  foldEntryKey,
  missionFoldKey,
  moreFoldKey,
  resolveFold,
  sectionFoldDefault,
  sectionFoldKey,
  useFoldOverrides,
  withFoldOverride,
  type DetailFoldSection,
} from "./command-board-detail-fold.js";
import { ObjectiveFlowStrip } from "./command-board-flow-strip.js";
import { cardDraftKey, getQuickDraft, type ConversationOpenRequest } from "./command-board-store.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { prefersReducedMotion } from "../../../commodore/client/motion.js";
import { actorDid, criterionApproval } from "../../../objectives/client/actors.js";
import { NoteAttachments } from "../../../objectives/client/attachments.js";
import { objectiveStatusLabel } from "../../../objectives/client/objective-status-chip.js";
import { bandReason } from "../../../objectives/client/board-action-reasons.js";
import { livePersonHolds } from "../../../objectives/client/board-commodore.js";
import { resultFileUrl, sharedFileUrl } from "../../../objectives/client/file-urls.js";
import { FollowupBatchResults, FollowupCandidateList, FollowupDiscardedTrace } from "../../../objectives/client/followups-view.js";
import { discardedFollowups, openFollowups, readBatches, readHistory, readOrigin } from "../../../objectives/client/followups.js";
import { goToObjective } from "../../../objectives/client/fresh-conversation.js";
import { isDueDateOverdue, useLocalTodayIso } from "../../../objectives/client/local-date.js";
import { graphMissionStates } from "../../../objectives/client/mission-states.js";
import { HandedFollowupCard } from "../../../objectives/client/handed-followups.js";
import { CommodoreLinkNavigation } from "../../../commodore/client/commodore-link-navigation.js";
import { ReviewEvidence } from "./command-board-card-sheet-review.js";
import { HandedInboxDetail } from "../../../objectives/client/handed-inbox.js";
import { getT, type ObjectiveMessageKey } from "../../../objectives/client/i18n/index.js";
import { addressGroupMember } from "../../../execution/client/agent/chat/group/group-composer.js";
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
import { useSharedFolder } from "../../../objectives/client/shared-folder-count.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import {
  classifyObjectiveColumn,
  decisionLabelKey,
  formatShortDueDate,
  type CommandBoardCardItem,
  type CommandBoardCommodore,
} from "./command-board-data.js";
import { FlowNavigationContext } from "./flow-navigation.js";
import { InPlaceNavigationContext, ObjectiveOpensGlyph } from "../conversation/in-place-navigation.js";
import "./command-board-card-sheet.css";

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

const FollowupGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 8a5 5 0 1 0 1.4-3.5L3 6" />
    <path d="M3 3.2V6h2.8M8 5.4V8l2 1.2" />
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

/** 딥링크(구역·임무·사람 차례 대상)가 가리키는 접힘 키. 저장하지 않고 이번 표시에서만 펼친다. */
export function deepLinkFoldKeys(
  section: OpenObjectiveDetailRequest["section"] | undefined,
  focusMissionId: string | undefined,
  decisionTarget: PersonHoldTarget | undefined,
): ReadonlySet<string> {
  const keys = new Set<string>();
  if (section) keys.add(sectionFoldKey(section));
  if (focusMissionId) {
    keys.add(sectionFoldKey("missions"));
    keys.add(missionFoldKey(focusMissionId));
  }
  if (decisionTarget === "criteria") keys.add(sectionFoldKey("criteria"));
  if (decisionTarget === "followup") keys.add(sectionFoldKey("followup"));
  return keys;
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
  readonly closing?: boolean;
  readonly language: "en" | "ko";
  readonly phone?: boolean;
  readonly autoFocusClose?: boolean;
  readonly conversationRequest?: ConversationOpenRequest;
  readonly decisionTarget?: PersonHoldTarget;
  readonly focusMemberId?: string | undefined;
  readonly focusMissionId?: string;
  readonly section?: OpenObjectiveDetailRequest["section"];
  readonly focusNonce?: number;
  readonly timeline?: ObjectivePanelTimeline;
  /** `true`면 상단 뒤로가기 버튼을 숨긴다(지휘관 채팅 우측 원페이지 상세). */
  readonly hideBack?: boolean;
  /** `true`면 더 월드 퀘스트 바로가기 글리프를 숨긴다(더 월드 인월드 드로어 내부 렌더용). */
  readonly hideWorldShortcut?: boolean;
  /** `true`면 `timeline` prop 없이도 사령관 기록에서 메인 언급·보드 흐름을 직접 구독한다. */
  readonly resolveTimeline?: boolean;
  readonly expandBrief?: boolean;
  readonly headerAction?: ReactNode;
  /** 우측 패널(태스크포스 등)이 상세 시트의 강조 채널을 방 시그니처 색으로 통일할 때 전달한다. */
  readonly accent?: CSSProperties | undefined;
  /** 좌측 뒤로 버튼의 접근성 이름(호스트별 복귀 목적지 명시; 생략 시 콘솔 기본값 사용). */
  readonly backLabel?: string | undefined;
  readonly onClose: () => void;
  /** `null`이면 이미 해당 목표 대화 안에 있으므로 '대화 열기' 버튼을 숨긴다. */
  readonly onOpenObjective?: (() => void) | null;
  /** 이미 그 대화 안이라 `onOpenObjective`가 없을 때, 같은 자리에 세울 밖으로 나가는 단추. */
  readonly outsideLink?: { readonly label: string; readonly open: () => void } | undefined;
  readonly onOpenCommodore?: () => void;
  readonly onSelectObjective?: (objectiveId: string) => boolean;
  readonly onDispatch?: (value: CommodoreReferenceValue) => Promise<void>;
}

/** 목록 필터·완료 구간·보드의 표시 여부와 무관하게 같은 목표를 실시간으로 읽는다. */
export function CommandBoardCardSheet(props: CommandBoardCardSheetProps) {
  const { objectiveId, item, language, hideBack = false, headerAction, backLabel, onClose } = props;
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
    return (
      <CommandBoardSheetFrame
        sheetId={objectiveId}
        detailHost={item ? "flow" : hideBack ? "commander" : "commodore"}
        title={failed || objective?.removed ? t("commandBoard.sheet.unavailable") : getT(language)("objectives.results.loading")}
        status
        hideBack={hideBack}
        backLabel={backLabel ?? t(item ? "commandBoard.returnToBoardAria" : "commandBoard.sheet.back")}
        backTitle={backLabel}
        onClose={onClose}
        topbarActions={headerAction}
      />
    );
  }
  return <ObjectiveDetailBody {...props} objective={objective} />;
}

/** 플로우의 메인 참조와 보드 동작은 하단 대화와 같은 사령관 기록을 구독한다. */
function BoardTimeline({ commodoreId, language, objectiveId, children }: {
  commodoreId: string; language: "en" | "ko"; objectiveId: string;
  children: (timeline: ObjectivePanelTimeline | undefined) => ReactNode;
}) {
  const { view, entries, live, hasMore, transcriptLoaded, clearedAt } = useCommodore(commodoreId);
  const index = useCommodoreObjectiveIndex(commodoreId);
  const cutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  const timeline = useMemo(() => projectCommodoreObjectiveSplit({
    t: getCommodoreT(language), commodoreId, entries, live, objectives: index.live, finished: index.finished,
    asks: view?.state.asks, clearedAt: cutoff,
  }).byObjective.get(objectiveId), [language, commodoreId, entries, live, index, view?.state.asks, cutoff, objectiveId]);
  return <>{children(timeline)}</>;
}

/** "메인에서 언급" 행은 스크롤 맨 위(메타 줄 아래)에 남는다. */
function ObjectiveMainRefs({ timeline, commodoreId, language, onOpenCommodore }: {
  timeline: ObjectivePanelTimeline | undefined; commodoreId: string; language: "en" | "ko";
  onOpenCommodore?: (() => void) | undefined;
}) {
  const ct = getCommodoreT(language);
  return <>
    {timeline?.items.map((item) => item.kind === "main-ref" ? (
      <div key={item.id} className="command-board-sheet-mainref" data-objective-main-ref={item.seq}>
        <span>{ct("commodore.panel.mainMention", { excerpt: item.excerpt })}</span>
        <button type="button" className="command-board-sheet-mainref-btn" onClick={() => {
          onOpenCommodore?.();
          revealCommodoreTurn(commodoreId, item.at, `c${item.seq}`, "mention");
        }}>{ct("commodore.panel.viewInMain")}</button>
      </div>
    ) : null)}
  </>;
}

/** 이 목표의 흐름 묶음. 여러 목표를 함께 다룬 묶음은 이 목표 대상만 남겨 늘 컴팩트로 보인다. */
function ObjectiveFlowFooter({ timeline, commodoreId, objectiveId, language, onOpenObjective }: {
  timeline: ObjectivePanelTimeline | undefined; commodoreId: string; objectiveId: string; language: "en" | "ko";
  onOpenObjective?: (() => void) | undefined;
}) {
  const ct = getCommodoreT(language);
  const groups = useMemo(() => buildDispatchGroups(timeline?.boardActions ?? [], language)
    .map((group) => {
      const own = group.targets.filter((target) => target.targetId === objectiveId);
      return own.length > 0 && own.length < group.targets.length ? { ...group, targets: own } : group;
    }), [timeline, language, objectiveId]);
  if (groups.length === 0) return null;
  return <ConversationCommodoreContext.Provider value={commodoreId}>
    <ObjectiveFlowStrip groups={groups} commodoreId={commodoreId} objectiveId={objectiveId} language={language}
      onOpenRecord={onOpenObjective} openLabel={ct("commodore.trail.open")} />
  </ConversationCommodoreContext.Provider>;
}

/**
 * 달성 기준 한 줄 행. 보조 내용(근거·제안자)이 있거나 문구가 실제로 잘린 행만 눌러 펼친다.
 * 잘리지 않고 보조 내용도 없는 행은 반응하지 않는다. 펼친 동안에는 잘림을 잴 수 없으므로 마지막 판정을 유지한다.
 */
function CriterionRow({ met, sealed = false, index, text, stateLabel, notice, secondary, open, onToggle, detailId }: {
  met: boolean; sealed?: boolean; index: number; text: string; stateLabel: string;
  /** 접혀 있어도 줄 아래에 보이는 말 — 항해의 돌려보낸 이유. */
  notice?: ReactNode; secondary: ReactNode;
  open: boolean; onToggle: () => void; detailId: string;
}) {
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [cut, setCut] = useState(false);
  const expandable = Boolean(secondary) || cut;
  const shownOpen = expandable && open;
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || shownOpen) return;
    const measure = () => setCut(el.scrollWidth > el.clientWidth + 0.5);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shownOpen, text]);
  const inner = (
    <>
      <span className="command-board-sheet-criterion-num" aria-hidden="true">
        {met ? <CheckMarkGlyph /> : index + 1}
      </span>
      <span ref={textRef} className="command-board-sheet-criterion-text"><LinkText text={text} /></span>
      <span className="command-board-sheet-criterion-state">{stateLabel}</span>
    </>
  );
  const cls = `command-board-sheet-criterion${met ? " is-met" : sealed ? " is-sealed" : ""}${shownOpen ? " is-open" : ""}${expandable ? "" : " is-static"}`;
  // 행 요소는 늘 같은 div다. 잘림 판정이 바뀌어도 글 span이 다시 만들어지지 않아 관찰이 끊기지 않고,
  // 펼칠 수 없는 행 안의 링크도 그대로 눌린다. 펼칠 수 있을 때만 버튼 역할·포커스·키 조작을 얹는다.
  return (
    <li className={cls}>
      <div className="command-board-sheet-criterion-row"
        {...(expandable ? {
          role: "button",
          tabIndex: 0,
          "aria-expanded": shownOpen,
          "aria-controls": secondary ? detailId : undefined,
          onClick: (event: ReactMouseEvent<HTMLDivElement>) => {
            if ((event.target as Element).closest?.("a")) return;
            onToggle();
          },
          onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
            if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
            event.preventDefault();
            onToggle();
          },
        } : {})}>
        {inner}
      </div>
      {notice ? <div className="command-board-sheet-criterion-notice">{notice}</div> : null}
      {secondary ? (
        <div className="command-board-sheet-fold" id={detailId} data-open={shownOpen} inert={!shownOpen}>
          <div className="command-board-sheet-fold-inner">
            <div className="command-board-sheet-criterion-detail">{secondary}</div>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function SectionChevron() {
  return <ChevronGlyph direction="down" className="command-board-sheet-fold-chev" />;
}

/**
 * 접히는 구역 프레임: 제목 줄 전체가 누름 영역이고 끝에 작은 꺾쇠가 있다.
 * 비어 있으면 제목 옆에 "없음"만 두고 누를 수 없다. `always`는 접혀도 늘 보이는 처리 상자(제안·보류)다.
 */
export function FoldSection({ ref, section, glyph, title, meta, tools, empty, noneLabel, open, onToggle, always, bodyClassName, children }: {
  ref?: RefCallback<HTMLElement>; section: string; glyph: ReactNode; title: ReactNode; meta?: ReactNode; tools?: ReactNode;
  empty: boolean; noneLabel: string; open: boolean; onToggle: () => void;
  always?: ReactNode; bodyClassName?: string; children?: ReactNode;
}) {
  const bodyId = useId();
  if (empty) {
    return (
      <section ref={ref} className="command-board-sheet-sec is-empty" data-sheet-section={section}>
        <div className="command-board-sheet-sec-head is-static">
          <div className="command-board-sheet-sec-heading">
            <span className="command-board-sheet-sec-icon">{glyph}</span>
            <h4 className="command-board-sheet-sec-title">{title}</h4>
            <span className="command-board-sheet-sec-none">{noneLabel}</span>
          </div>
        </div>
        {always}
      </section>
    );
  }
  return (
    <section ref={open ? ref : undefined} className="command-board-sheet-sec" data-sheet-section={section} data-fold={open ? "open" : "closed"}>
      <div className="command-board-sheet-sec-head is-toggle">
        <h4 className="command-board-sheet-sec-title">
          <button type="button" className="command-board-sheet-sec-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
            <span className="command-board-sheet-sec-icon">{glyph}</span>
            <span className="command-board-sheet-sec-label">{title}</span>
          </button>
        </h4>
        <span className="command-board-sheet-sec-fill" />
        {meta}
        {tools ? <span className="command-board-sheet-sec-tools">{tools}</span> : null}
        <SectionChevron />
      </div>
      <div className="command-board-sheet-fold" id={bodyId} data-open={open} inert={!open}>
        <div className="command-board-sheet-fold-inner">
          <div className={`command-board-sheet-sec-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>{children}</div>
        </div>
      </div>
      {always}
    </section>
  );
}

export interface CommandBoardSheetFrameProps {
  readonly sheetId: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly detailHost: string;
  readonly title: string;
  readonly accent?: CSSProperties | undefined;
  readonly hideBack?: boolean;
  readonly backLabel: string;
  readonly backTitle?: string | undefined;
  readonly backRef?: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly topbarActions?: ReactNode;
  readonly rootRef?: RefObject<HTMLDivElement | null>;
  readonly testId?: string;
  readonly status?: boolean;
  readonly children?: ReactNode;
}

/**
 * 목표 상세(`CommandBoardCardSheet`)와 제독 비연결 위임 상세가 공유하는 시트 외곽·상단바 프레임.
 */
export function CommandBoardSheetFrame({
  sheetId,
  executionMode,
  detailHost,
  title,
  accent,
  hideBack = false,
  backLabel,
  backTitle,
  backRef,
  onClose,
  topbarActions,
  rootRef,
  testId,
  status = false,
  children,
}: CommandBoardSheetFrameProps) {
  const Heading = status ? "div" : "h2";
  const backId = useId();
  const label = <span id={`${backId}-label`} className="command-board-sheet-label" title={title}><SwarmGlyph mode={executionMode} />{title}</span>;
  return (
    <div
      ref={rootRef}
      className="command-board-sheet"
      data-command-board-sheet={sheetId}
      data-detail-host={detailHost}
      data-testid={testId}
      style={accent}
    >
      <header className="command-board-sheet-topbar">
        <Heading className="command-board-sheet-title" role={status ? "status" : undefined}>
          {hideBack ? label : (
            <button
              type="button"
              ref={backRef}
              data-detail-back=""
              className="command-board-sheet-back"
              onClick={onClose}
              id={backId}
              aria-label={backLabel}
              aria-labelledby={`${backId}-label ${backId}`}
              title={backTitle}
            >
              <ChevronGlyph direction="left" />
              {label}
            </button>
          )}
        </Heading>
        {topbarActions}
      </header>
      {children}
    </div>
  );
}

function BriefRequestLink({ taskforceId, seq }: { taskforceId: string; seq: number }) {
  const t = useT();
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");
  const here = useContext(InPlaceNavigationContext);
  const open = async (event: ReactMouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    setStatus("loading");
    const opened = await openTaskforceRequest(
      taskforceId, seq, () => button.isConnected && !button.closest("[inert]"), here?.openTaskforce,
    );
    setStatus(opened ? "idle" : "failed");
  };
  return (
    <span className="command-board-sheet-sec-tools">
      <button type="button" className="command-board-link-btn" onClick={open} disabled={status === "loading"}>
        <span aria-live="polite">{status === "failed" ? t("commandBoard.sheet.requestUnavailable")
          : status === "loading" ? t("commandBoard.sheet.requestLoading") : t("commandBoard.sheet.requestSource")}</span>
        <ObjectiveOpensGlyph />
      </button>
    </span>
  );
}

function ObjectiveDetailBody({
  objective, item, closing, language, autoFocusClose = false, conversationRequest, decisionTarget, focusMemberId, focusMissionId,
  section, focusNonce, timeline, hideBack = false, hideWorldShortcut = false, resolveTimeline = false, expandBrief = false, headerAction, accent: accentOverride, backLabel, onClose, onOpenObjective, outsideLink, onOpenCommodore, onSelectObjective, onDispatch,
}: CommandBoardCardSheetProps & { objective: Objective }) {
  const t = useT();
  const ot = useMemo(() => getT(language), [language]);
  const ct = useMemo(() => getCommodoreT(language), [language]);
  const openBriefLink = useObjectiveBriefOpenLink();
  const activeServer = useOptionalActiveServerStore();
  const { theWorld, conversationSurfaces } = useFeatureRegistry();
  const subscribeWorldEnabled = useCallback(
    (listener: () => void) => (theWorld?.subscribeEnabled ? theWorld.subscribeEnabled(listener) : () => {}),
    [theWorld],
  );
  const readWorldEnabled = useCallback(
    () => (theWorld?.isEnabled ? theWorld.isEnabled() : false),
    [theWorld],
  );
  const subscribeWorldActive = useCallback(
    (listener: () => void) => (theWorld?.subscribeActive ? theWorld.subscribeActive(listener) : () => {}),
    [theWorld],
  );
  const readWorldActive = useCallback(
    () => (theWorld?.isActive ? theWorld.isActive() : false),
    [theWorld],
  );
  const theWorldEnabled = useSyncExternalStore(subscribeWorldEnabled, readWorldEnabled, () => false);
  const theWorldActive = useSyncExternalStore(subscribeWorldActive, readWorldActive, () => false);
  const objectiveSummaries = useObjectiveSummaries();
  const now = useNow();
  const today = useLocalTodayIso();

  const commodoreId = item?.commodoreId ?? objective.commodoreId;
  const detailHost = item ? "flow" : hideBack ? "commander" : "commodore";
  const avatarAccent = useAvatarAccent(
    detailHost === "commander" ? objectiveRecordAvatarKey(objective.id) : commodoreAvatarKey(commodoreId),
  );
  const accent = accentOverride ?? avatarAccent;
  const ownerSummary = objectiveSummaries.find((summary) => summary.id === objective.id);
  const column = item?.column ?? classifyObjectiveColumn(objective, null, ownerSummary ? (ownerSummary.ownActivity ?? ownerSummary.activity) : null);
  const due = column !== "done" && objective.dueDate
    ? { date: objective.dueDate, overdue: isDueDateOverdue(objective.dueDate, false, today) }
    : null;

  const sharedFolder = useSharedFolder(objective, true);
  const sharedEntries = sharedFolder.list?.entries ?? [];
  const sharedGroups = useMemo(() => groupSharedFolderEntries(sharedEntries), [sharedEntries]);

  // 섹션별 로컬 인터랙션 상태(임무 기록 펼침, 인라인 기준 제안, 인라인 증거/공유 행 확장, 후속 후보 펼침)
  const [expandedMissionRecords, setExpandedMissionRecords] = useState<ReadonlySet<string>>(() => new Set());
  const [inlinePreview, setInlinePreview] = useState<InlinePreview | null>(null);
  const [collapsingPreview, setCollapsingPreview] = useState<InlinePreview | null>(null);
  const [followupOpenId, setFollowupOpenId] = useState<string | null>(null);

  const [criteriaBusy, setCriteriaBusy] = useState(false);
  const [criteriaError, setCriteriaError] = useState<string | null>(null);
  const [annotatingProposalId, setAnnotatingProposalId] = useState<string | null>(null);

  const sheetRootRef = useRef<HTMLDivElement | null>(null);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const sheetServer = activeServer ?? getActiveServer();
  const leaving = usePanelFadeLeaving() === true;
  const presenceServer = closing || leaving ? null : sheetServer;
  const presence = useMemo(
    () => createFlowPresence(presenceServer, { kind: "objective", objectiveId: objective.id }),
    [presenceServer, objective.id],
  );
  useLayoutEffect(() => presence?.mount(sheetRootRef.current), [presence]);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const pendingAnchorRef = useRef<{ readonly key: string; readonly top: number } | null>(null);
  const viewerOpenRef = useRef(false);
  const revealCleanupRef = useRef<(() => void) | null>(null);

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
  const results = objective.results ?? [];
  const attachments = objective.attachments ?? [];
  const noteText = (typeof objective.note === "string" ? objective.note : item?.note ?? "").trim();

  const criteriaHold = !objective.removed ? livePersonHold(objective, "criteria") : null;
  const reviewHold = !objective.removed ? livePersonHold(objective, "review") : null;
  const followupHold = !objective.removed ? livePersonHold(objective, "followup") : null;
  const activeHolds = livePersonHolds(objective);
  const mobile = !!useContext(CommodoreLinkNavigation);
  const commodoreName = useCommodoreName(commodoreId, ct);
  const returned = !objective.removed && !objective.archived
    ? objective.personHolds?.filter(hold => hold.settled?.outcome === "returned" &&
      heldItemStands(objective, { target: hold.target, ...(hold.requestId ? { requestId: hold.requestId } : {}) }))
    : undefined;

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

  const followupOpenList = useMemo(() => openFollowups(objective), [objective]);
  const followupDiscarded = useMemo(() => discardedFollowups(objective), [objective]);
  const followupBatches = useMemo(() => readBatches(objective), [objective]);
  const followupHistory = useMemo(() => readHistory(objective), [objective]);
  const followupOrigin = useMemo(() => readOrigin(objective), [objective]);

  // 항해는 기준이 곧 진척이다. 봉인은 증거가 담겼다는 뜻이고, 충족 표시는 사령관이 완료했을 때 선다.
  const voyage = objective.executionMode === "voyage";
  const metCriteriaCount = criteria.filter((criterion) => voyage ? criterionSealed(criterion) : Boolean(criterion.met)).length;
  const criteriaPct = criteria.length > 0 ? Math.round((metCriteriaCount / criteria.length) * 100) : 0;
  const doneMissionsCount = missions.filter((mission) => mission.done).length;
  const missionsPct = missions.length > 0 ? Math.round((doneMissionsCount / missions.length) * 100) : 0;
  const evidenceTotalCount = (voyage ? 0 : results.length) + sharedEntries.length;

  const statusLabel = objectiveStatusLabel(objective, mobile && criteriaHold ? ot("objectives.review.approval") : ct(column === "done" ? "commodore.panel.statusDone" : column === "review" ? "commodore.panel.statusReview"
    : column === "fresh" ? "commodore.panel.statusFresh" : "commodore.panel.statusRunning"), language);
  // ── 접힘: 상태별 기본값 + 사람이 바꾼 것만 저장 + 딥링크 대상 강제 펼침 ──
  const [foldOverrides, writeFoldOverrides] = useFoldOverrides(foldEntryKey(commodoreId, objective.id));
  const deepLinkKey = `${objective.id}|${focusNonce ?? ""}|${section ?? ""}|${focusMissionId ?? ""}|${decisionTarget ?? ""}`;
  const [forcedFolds, setForcedFolds] = useState(() => ({ key: deepLinkKey, keys: deepLinkFoldKeys(section, focusMissionId, decisionTarget) }));
  // 결정에서 방문한 임무는 대화로 돌아갈 때까지만 펼친다. 직접 접고 펼친 키만 저장한다.
  const { drawer } = getQuickDraft(cardDraftKey(commodoreId, objective.id), sheetServer);
  // 본문으로 점프할 때만 저장된 대화를 접어 스크롤·포커스 전에 본문의 inert를 푼다.
  useLayoutEffect(() => {
    if ((decisionTarget || section || focusMissionId) && drawer.read().open) drawer.setOpen(false);
  }, [drawer, decisionTarget, section, focusMissionId, focusNonce]);

  const [missionVisit, setMissionVisit] = useState<{
    drawer: typeof drawer; missionId: string; returnToDecision: () => void; keys: ReadonlySet<string>;
  } | null>(null);
  if (missionVisit && (missionVisit.drawer !== drawer || forcedFolds.key !== deepLinkKey || !missionById.has(missionVisit.missionId))) {
    setMissionVisit(null);
  }
  useLayoutEffect(() => {
    if (!missionVisit) return;
    return drawer.subscribe(() => {
      if (drawer.read().open) setMissionVisit(null);
    });
  }, [drawer, missionVisit]);

  let forcedKeys = forcedFolds.keys;
  if (forcedFolds.key !== deepLinkKey) {
    const next = { key: deepLinkKey, keys: deepLinkFoldKeys(section, focusMissionId, decisionTarget) };
    setForcedFolds(next);
    forcedKeys = next.keys;
  }
  const sectionDefault = (key: DetailFoldSection): boolean => {
    if (key === "brief" && expandBrief) return true;
    if (key === "criteria" && (voyage || criteriaProposals.length > 0 || criteriaHold)) return true;
    if (key === "followup" && followupHold) return true;
    return sectionFoldDefault(column, key);
  };
  const foldOpen = (key: string, fallback: boolean): boolean =>
    forcedKeys.has(key) || missionVisit?.keys.has(key) || resolveFold(foldOverrides, key, fallback);
  const toggleFold = (key: string, fallback: boolean) => {
    const current = foldOpen(key, fallback);
    if (missionVisit?.keys.has(key)) {
      const keys = new Set(missionVisit.keys);
      keys.delete(key);
      setMissionVisit({ ...missionVisit, keys });
    }
    if (forcedKeys.has(key)) {
      setForcedFolds((prev) => {
        const keys = new Set(prev.keys);
        keys.delete(key);
        return { ...prev, keys };
      });
    }
    writeFoldOverrides(withFoldOverride(foldOverrides, key, !current, fallback));
  };
  const sectionOpen = (key: DetailFoldSection) => foldOpen(sectionFoldKey(key), sectionDefault(key));
  const toggleSection = (key: DetailFoldSection) => toggleFold(sectionFoldKey(key), sectionDefault(key));
  const forceFolds = useCallback((keys: readonly string[]) => {
    setForcedFolds((prev) => keys.every((key) => prev.keys.has(key)) ? prev : { ...prev, keys: new Set([...prev.keys, ...keys]) });
  }, []);
  const foldIdBase = useId();

  // 브리핑 축약: 본문 높이가 축약 높이(약 5.5줄)를 넘을 때만 흐림·꺾쇠를 둔다.
  const briefClipId = `${foldIdBase}-brief`;
  const briefInnerRef = useRef<HTMLDivElement | null>(null);
  const briefProbeRef = useRef<HTMLSpanElement | null>(null);
  const [briefMeasure, setBriefMeasure] = useState({ overflow: false, full: 0 });
  useLayoutEffect(() => {
    const inner = briefInnerRef.current;
    const probe = briefProbeRef.current;
    if (!inner || !probe) return;
    const measure = () => {
      const full = inner.offsetHeight;
      const clip = probe.offsetHeight;
      const overflow = clip > 0 && full > clip + 1;
      setBriefMeasure((prev) => (prev.overflow === overflow && Math.abs(prev.full - full) < 1 ? prev : { overflow, full }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [noteText]);

  const scrollToDetail = useCallback((target: HTMLElement) => {
    const scroll = mainScrollRef.current;
    if (!scroll) return;
    scroll.scrollTo?.({
      top: scroll.scrollTop + target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, []);
  const missionRef = useRef<HTMLLIElement | null>(null);
  const missionReady = !!focusMissionId && missionById.has(focusMissionId);
  useLayoutEffect(() => {
    if (!focusMissionId && !section) return;
    const member = focusMemberId && section === "members"
      ? mainScrollRef.current?.querySelector<HTMLElement>(`[data-member-id="${CSS.escape(focusMemberId)}"]`) : null;
    const reason = member?.querySelector<HTMLDetailsElement>("details[data-turn-failure]");
    if (reason) reason.open = true;
    const target = member?.querySelector<HTMLElement>(".objectives-member") ?? missionRef.current ?? mainScrollRef.current?.querySelector<HTMLElement>(`[data-sheet-section="${section}"]`);
    if (!target) return;
    const frame = requestAnimationFrame(() => scrollToDetail(target));
    return () => cancelAnimationFrame(frame);
  }, [section, focusMemberId, focusMissionId, missionReady, focusNonce, scrollToDetail]);

  const visitedMissionRef = useRef<HTMLButtonElement | null>(null);
  const visitedMissionId = missionVisit?.missionId;
  useLayoutEffect(() => {
    const target = visitedMissionRef.current;
    if (!target || !visitedMissionId) return;
    target.focus({ preventScroll: true });
    // 접힌 구역 아래쪽 임무는 두 겹의 펼침이 끝나야 스크롤 범위에 들어온다.
    const folds = [target.closest(".command-board-sheet-fold"), target.nextElementSibling];
    const transitions = folds.flatMap((fold) => fold?.getAnimations?.() ?? []);
    let cancelled = false;
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      if (!cancelled && target.ownerDocument.activeElement === target) scrollToDetail(target);
    });
    return () => { cancelled = true; };
  }, [visitedMissionId, scrollToDetail]);

  // 실제 live personHold DOM이 있을 때만 해당 기존 결정 위치로 스크롤하고 비파괴 포커스를 옮긴다.
  const focusDecisionTarget = useCallback((target: PersonHoldTarget): boolean => {
    if (target === "criteria" || target === "followup") forceFolds([sectionFoldKey(target)]);
    const targetEl = mainScrollRef.current?.querySelector<HTMLElement>(`[data-sheet-decision="${target}"]`);
    if (!targetEl) return false;
    targetEl.scrollIntoView?.({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: target === "review" ? "nearest" : "start",
    });
    targetEl.focus?.({ preventScroll: true });
    return true;
  }, [forceFolds]);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (decisionTarget && focusDecisionTarget(decisionTarget)) return;
      if (autoFocusClose) closeRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [autoFocusClose, decisionTarget, focusDecisionTarget, focusNonce]);

  const handleOpenChat = useCallback(() => {
    if (onOpenObjective === null) return;
    if (onOpenObjective) onOpenObjective();
    else openCommanderConversation(commodoreId, objective.id);
  }, [commodoreId, objective.id, onOpenObjective]);
  const openObjectiveAction = onOpenObjective === null ? undefined : handleOpenChat;
  const flow = useContext(FlowNavigationContext);
  const here = useContext(InPlaceNavigationContext);

  const handleOpenRelatedObjective = useCallback((targetId: string) => {
    if (onSelectObjective?.(targetId)) return;
    if (!item) {
      if (here) here.openObjective(targetId);
      else openObjectiveDetail({ objectiveId: targetId });
      return;
    }
    const navigateTo = (target: Objective | null) => {
      if (!target || target.removed) return;
      // 이 창 안에서 다녀오면 보던 상세로 돌아온다.
      if (!here) onClose();
      // 플로우를 세운 창마다 대화가 서는 곳이 다르다.
      if (flow) flow.openObjective(target.commodoreId, target.id);
      else goToObjective(target.id, target.theaterId, Boolean(target.done));
    };
    const cached = findAnyObjective(targetId);
    if (cached) {
      navigateTo(cached);
      return;
    }
    void loadObjective(targetId).then(navigateTo).catch(() => undefined);
  }, [flow, here, item, onClose, onSelectObjective]);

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

    let cachedScrollRect: DOMRect | null = null;
    const revealIfNeeded = (smoothDiscrete: boolean) => {
      if (cancelled || !row.isConnected || !scroll.isConnected) return;
      const scrollRect = cachedScrollRect ?? scroll.getBoundingClientRect();
      cachedScrollRect = scrollRect;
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
    const scroll = mainScrollRef.current;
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
  }, [activePreviewKey, findPreviewRow, startRowReveal]);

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
    const scroll = mainScrollRef.current;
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
          const activeScroll = scroll?.isConnected ? scroll : mainScrollRef.current;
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

    const foldKey = missionFoldKey(mission.id);
    const rowDefault = state === "running";
    const open = foldOpen(foldKey, rowDefault);
    const detailId = `${foldIdBase}-mission-${index}`;

    return (
      <li key={mission.id} ref={mission.id === focusMissionId ? missionRef : undefined} data-mission-id={mission.id}
        className={`command-board-sheet-mission${mission.done ? " is-done" : ""}${open ? " is-open" : ""}`}>
        <button type="button" className="command-board-sheet-mission-top" aria-expanded={open} aria-controls={detailId}
          ref={mission.id === visitedMissionId ? visitedMissionRef : undefined}
          onClick={() => toggleFold(foldKey, rowDefault)}>
          <span className={`command-board-sheet-mission-check${mission.done ? " is-done" : ""}`} aria-hidden="true">
            {mission.done ? <CheckMarkGlyph /> : <span>{index + 1}</span>}
          </span>
          <span className="command-board-sheet-mission-title">{title}</span>
          <span className={`command-board-sheet-mission-state is-${state}`}>
            {ot(`objectives.graph.state.${state}` as ObjectiveMessageKey)}
          </span>
        </button>

        <div className="command-board-sheet-fold" id={detailId} data-open={open} inert={!open}>
        <div className="command-board-sheet-fold-inner">
        <div className="command-board-sheet-mission-detail">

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
        </div>
        </div>
        </div>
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

  const noneLabel = t("commandBoard.sheet.none");

  // 증거·공유 폴더 묶음: 처음 3개만, 나머지는 "외 N개"로 펼친다. 인라인 미리보기가 나머지에 있으면 펼쳐 둔다.
  const renderLimited = (groupKey: string, rows: ReadonlyArray<{ readonly key: string; readonly node: ReactNode }>) => {
    const head = rows.slice(0, 3);
    const rest = rows.slice(3);
    const key = moreFoldKey(groupKey);
    const previewInRest = activePreviewKey !== null && rest.some((row) => row.key === activePreviewKey);
    const open = foldOpen(key, false) || previewInRest;
    const restId = `${foldIdBase}-more-${groupKey}`;
    return (
      <div className="command-board-sheet-limited">
        <div className="command-board-sheet-evidence-list">{head.map((row) => row.node)}</div>
        {rest.length > 0 ? (
          <>
            <div className="command-board-sheet-fold" id={restId} data-open={open} inert={!open}>
              <div className="command-board-sheet-fold-inner">
                <div className="command-board-sheet-evidence-list is-rest">{rest.map((row) => row.node)}</div>
              </div>
            </div>
            <button type="button" className="command-board-sheet-more" aria-expanded={open} aria-controls={restId}
              onClick={() => {
                if (open && previewInRest) {
                  stopReveal();
                  setInlinePreview(null);
                }
                writeFoldOverrides(withFoldOverride(foldOverrides, key, !open, false));
              }}>
              {open ? t("commandBoard.sheet.showLess") : t("commandBoard.sheet.moreCount", { n: rest.length })}
              <SectionChevron />
            </button>
          </>
        ) : null}
      </div>
    );
  };

  const resultRows = results.map((result) => {
    const missionNum = result.sourceMissionId ? missionIndexById.get(result.sourceMissionId) ?? 0 : 0;
    const mission = result.sourceMissionId ? missionById.get(result.sourceMissionId) : undefined;
    const missionTag = missionNum > 0 && mission
      ? ` · #${missionNum} ${missionTitle(mission)}`
      : "";
    const key = `result:${result.id}`;

    if (result.kind === "pr") {
      return {
        key,
        node: (
          <div key={result.id} data-inline-preview-key={key}>
            <PrRow
              result={result}
              t={ot}
              language={language}
              now={now}
              missionTag={missionTag}
            />
          </div>
        ),
      };
    }

    if (result.kind === "artifact") {
      const safeUrl = safeExternalResultUrl(result.url);
      const title = resultDisplayName(result, ot("objectives.results.artifact.untitled"));
      return {
        key,
        node: (
          <div
            key={result.id}
            data-inline-preview-key={key}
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
        ),
      };
    }

    return { key, node: renderEvidenceRow(result, missionTag) };
  });

  const criteriaEmpty = criteria.length === 0 && criteriaProposals.length === 0 && !criteriaHold;
  // 항해의 증거는 기준 줄에 선다. 이 칸에는 공유 폴더와 앞선 스웜의 보고만 남는다.
  const sharedOnly = voyage || (objective.executionMode === "swarm" && results.length === 0);
  const evidenceEmpty = (voyage ? !objective.swarmReport : results.length === 0) && !sharedFolder.failed && sharedFolder.list !== null && sharedGroups.length === 0;
  const followupEmpty = !followupHold && followupOpenList.length === 0 && followupBatches.length === 0 && !followupHistory;
  const source = objective.requestSource;
  const requestLink = source?.kind === "taskforce" && source.taskforceId && source.seq !== undefined
    && Number.isSafeInteger(source.seq) && source.seq > 0
    && (here !== null || !theWorldActive && conversationSurfaces.some((surface) => surface.id === TASKFORCE_SURFACE_ID))
    ? <BriefRequestLink key={objective.id} taskforceId={source.taskforceId} seq={source.seq} /> : null;
  const briefOpen = sectionOpen("brief");
  const briefEmpty = !noteText && attachments.length === 0 && !followupOrigin;

  const renderBody = (conversationTimeline: ObjectivePanelTimeline | undefined) => (
      <div className="command-board-sheet-body">
      <div ref={mainScrollRef} className="command-board-sheet-columns" data-detail-scroll="">
        <aside className="command-board-sheet-context">
          <div className="command-board-sheet-summary">
          <div className="command-board-sheet-context-head">
            <span className="command-board-sheet-context-meta">
              {statusLabel}{missions.length ? ` · ${ct("commodore.panel.missionsCount", { done: doneMissionsCount, total: missions.length })}` : voyage ? ` · ${ot("objectives.voyage.count", { done: metCriteriaCount, total: criteria.length })}` : ""}
            </span>
            {openObjectiveAction ? (
              <button type="button" className="command-board-sheet-open-link" onClick={openObjectiveAction}>
                {column === "review" ? ct("commodore.panel.openReview") : t(column === "fresh" ? "commandBoard.card.openStart" : "commandBoard.card.openChat")}
                <ObjectiveOpensGlyph />
              </button>
            ) : outsideLink ? (
              <button type="button" className="command-board-sheet-open-link" onClick={outsideLink.open}>
                {outsideLink.label}
                <ExternalGlyph />
              </button>
            ) : null}
          </div>
          {due ? <span className={`command-board-due${due.overdue ? " is-overdue" : ""}`} title={due.date}>
            {due.overdue ? t("commandBoard.card.overdue", { date: formatShortDueDate(due.date) }) : formatShortDueDate(due.date)}
          </span> : null}
          <ObjectiveMainRefs timeline={conversationTimeline} commodoreId={commodoreId} language={language} onOpenCommodore={onOpenCommodore} />
          </div>
        </aside>
        <div className="command-board-sheet-main">
          {/* 사람 차례 요약 띠 + review personHold 제자리 처리 (접힘 밖) */}
          {returned?.map(hold => {
            const reason = hold.settled?.annotation?.trim();
            const shownOnCriterion = voyage && reason && criteria.some(criterion => criterion.returned?.reason.trim() === reason);
            return (
              <div key={hold.target} className="command-board-sheet-return" role="status">
                <strong>
                  {commodoreName === ct("commodore.name")
                    ? ot("objectives.review.returned")
                    : ot("objectives.review.returnedNamed", { name: commodoreName })}
                  {returned.length > 1 ? ` · ${t(decisionLabelKey(hold.target))}` : null}
                </strong>
                {!shownOnCriterion ? <span>{reason || ot("objectives.review.noReason")}</span> : null}
              </div>
            );
          })}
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
              {mobile && reviewHold && (
                <ReviewEvidence objective={objective} t={ot} callbacks={() => viewerCallbacks(false)} />
              )}
              {reviewHold ? (
                <div className="command-board-sheet-hold-inline" data-mobile-review={mobile || undefined} data-sheet-decision="review" tabIndex={-1}>
                  <HandedInboxDetail objectiveId={objective.id} kind="review" language={language} />
                </div>
              ) : null}
            </div>
          ) : item?.column === "review" && item.reviewNote ? (
            <div className="command-board-review-pill">
              <span className="command-board-review-dot" aria-hidden="true" />
              <span className="command-board-review-text">{item.reviewNote}</span>
            </div>
          ) : null}

          {mobile && !reviewHold && objective.awaitingReview && (
            <ReviewEvidence objective={objective} t={ot} callbacks={() => viewerCallbacks(false)} />
          )}
          {/* ① 브리핑 — 약 5.5줄로 줄이고 끝을 흐린다. 다 들어가면 흐림·꺾쇠 없음. 비었으면 제목 옆 "없음". */}
          {briefEmpty ? (
            <section ref={presence?.anchor} className="command-board-sheet-sec is-empty" data-sheet-section="brief">
              <div className="command-board-sheet-sec-head is-static">
                <div className="command-board-sheet-sec-heading">
                  <span className="command-board-sheet-sec-icon"><DescriptionGlyph /></span>
                  <h4 className="command-board-sheet-sec-title">{ot("objectives.objective.memo")}</h4>
                  <span className="command-board-sheet-sec-none">{noneLabel}</span>
                </div>
                {requestLink}
              </div>
            </section>
          ) : (
          <section ref={!briefMeasure.overflow || briefOpen ? presence?.anchor : undefined} className="command-board-sheet-sec" data-sheet-section="brief"
            data-fold={briefMeasure.overflow ? (briefOpen ? "open" : "closed") : undefined}>
            {briefMeasure.overflow ? (
              <div className="command-board-sheet-sec-head is-toggle">
                <h4 className="command-board-sheet-sec-title">
                  <button type="button" className="command-board-sheet-sec-toggle" aria-expanded={briefOpen} aria-controls={briefClipId}
                    onClick={() => toggleSection("brief")}>
                    <span className="command-board-sheet-sec-icon"><DescriptionGlyph /></span>
                    <span className="command-board-sheet-sec-label">{ot("objectives.objective.memo")}</span>
                  </button>
                </h4>
                <span className="command-board-sheet-sec-fill" />
                {requestLink}
                {attachments.length > 0 ? (
                  <span className="command-board-sheet-sec-meta">{ot("objectives.brief.images", { count: attachments.length })}</span>
                ) : null}
                <SectionChevron />
              </div>
            ) : (
              <div className="command-board-sheet-sec-head is-static">
                <div className="command-board-sheet-sec-heading">
                  <span className="command-board-sheet-sec-icon"><DescriptionGlyph /></span>
                  <h4 className="command-board-sheet-sec-title">{ot("objectives.objective.memo")}</h4>
                </div>
                <span className="command-board-sheet-sec-fill" />
                {requestLink}
                {attachments.length > 0 ? (
                  <span className="command-board-sheet-sec-meta">{ot("objectives.brief.images", { count: attachments.length })}</span>
                ) : null}
              </div>
            )}

            <div className="command-board-sheet-sec-body">
              {followupOrigin ? (
                <div className="command-board-sheet-origin">
                  {followupOrigin.title ? (
                    <button
                      type="button"
                      className="command-board-link-btn"
                      onClick={() => handleOpenRelatedObjective(followupOrigin.objectiveId)}
                    >
                      <span>{ot("objectives.origin.label")} · <SwarmGlyph referenceId={followupOrigin.objectiveId} />{followupOrigin.title}</span>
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

              <div id={briefClipId}
                className={`command-board-sheet-brief-clip${briefMeasure.overflow ? " is-clipped" : ""}${briefOpen ? " is-open" : ""}`}
                style={briefMeasure.overflow && briefOpen && briefMeasure.full > 0 ? { maxHeight: `${briefMeasure.full}px` } : undefined}>
                <div ref={briefInnerRef} className="command-board-sheet-brief-inner">
                  {noteText ? (
                    <BriefMarkdown text={noteText} className="command-board-sheet-brief" onOpenLink={openBriefLink} />
                  ) : null}
                </div>
                {briefMeasure.overflow && !briefOpen ? (
                  <button type="button" className="command-board-sheet-brief-tail" tabIndex={-1}
                    aria-label={t("commandBoard.sheet.briefExpand")} onClick={() => toggleSection("brief")} />
                ) : null}
              </div>
              <span ref={briefProbeRef} className="command-board-sheet-brief-probe" aria-hidden="true" />
            </div>
          </section>
          )}

          {/* ④ 구성원 — 구성원이 없는 새 목표에서는 지휘관 실행 설정만 남는다. */}
          <FoldSection ref={presence?.anchor} section="members" glyph={<UsersGlyph />} title={ot(objective.executionMode === "solo" ? "objectives.commander.title" : "objectives.members.title")}
            meta={objective.executionMode === "solo" ? null : <span className="command-board-sheet-sec-meta">{members.length + 1}</span>}
            empty={false} noneLabel={noneLabel} open={sectionOpen("members")} onToggle={() => toggleSection("members")}>
            {objective.commander && <MemberRoster objective={objective} t={ot} touchable={!objective.done && !objective.archived}
              onRequest={(member) => {
                addressGroupMember(objective.id, member, sheetServer);
                handleOpenChat();
              }}
              objectiveRecordState={objectiveRecordState} objectiveRecordOwnState={objectiveRecordOwnState}
              request={requestMemberChange} call={(path, body) => requestMemberChange(path, body).catch((error) => {
                setMemberError(ot("objectives.band.failedAction", { reason: bandReason(ot, error) }));
              })} />}
            {memberError && <p role="alert" className="command-board-error">{memberError}</p>}
          </FoldSection>

          {/* ② 달성 기준 — 한 줄 행. 보조 내용이 있는 행만 펼친다. 제안·보류 상자는 접혀도 보인다. */}
          {objective.executionMode === "swarm" && criteria.length === 0 && criteriaProposals.length === 0 && !criteriaHold ? null : (
          <FoldSection ref={presence?.anchor} section="criteria" glyph={<ChecklistGlyph />} title={ot("objectives.criteria.title")}
            meta={criteriaProposals.length === 0 && criteria.length > 0 ? (
              <span className="command-board-sheet-sec-meta">
                {voyage ? ot("objectives.voyage.count", { done: metCriteriaCount, total: criteria.length }) : ot("objectives.criteria.count", { met: metCriteriaCount, total: criteria.length })}
              </span>
            ) : undefined}
            tools={criteriaProposals.length > 0 || (!criteriaHold && !objective.done && criteriaProposals.length > 1) ? (
              <>
                {criteriaProposals.length > 0 ? (
                  <span className="command-board-sheet-badge is-warn">
                    {ot("objectives.criteria.pending", { count: criteriaProposals.length })}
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
              </>
            ) : undefined}
            empty={criteriaEmpty} noneLabel={noneLabel} open={sectionOpen("criteria")} onToggle={() => toggleSection("criteria")}
            always={criteriaHold ? (
              <div className="command-board-sheet-hold-box" data-sheet-decision="criteria" tabIndex={-1}>
                {criteriaHold.reason ? (
                  <div className="group-card-handed">
                    <span className="group-card-handed-label">{ot("objectives.decision.handed")}</span>
                    <LinkText text={criteriaHold.reason} />
                  </div>
                ) : null}
                <HandedInboxDetail objectiveId={objective.id} kind="criteria" language={language} />
              </div>
            ) : criteriaProposals.length > 0 ? (
              <div className="command-board-sheet-proposals">
                {criteriaProposals.map(renderProposalRow)}
                {criteriaError ? <p className="command-board-error" role="alert">{criteriaError}</p> : null}
              </div>
            ) : undefined}>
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
                    const foldKey = criterionFoldKey(criterion.id);
                    if (voyage) return (
                      <CriterionRow key={criterion.id} met={!!objective.done && criterionSealed(criterion)} sealed={criterionSealed(criterion)} index={index} text={criterion.text}
                        stateLabel={voyageStateLabel(criterion, ot)}
                        notice={criterion.returned ? <VoyageReturnedReason criterion={criterion} t={ot} /> : undefined}
                        secondary={<VoyageCriterionDetail objectiveId={objective.id} criterion={criterion} t={ot} renderResult={(id) => resultRows.find((row) => row.key === `result:${id}`)?.node ?? null} />}
                        open={foldOpen(foldKey, false)} onToggle={() => toggleFold(foldKey, false)}
                        detailId={`${foldIdBase}-criterion-${index}`} />
                    );
                    const met = Boolean(criterion.met);
                    const approvedBy = !met && criterion.by === "commander"
                      ? actorDid(ot, criterionApproval(objective, criterion), "approved")
                      : null;
                    const secondary = criterion.met ? (
                      <p className="command-board-sheet-criterion-ev">
                        <LinkText text={ot("objectives.criteria.evidence", { evidence: criterion.met })} />
                      </p>
                    ) : criterion.by === "commander" ? (
                      <p className="command-board-sheet-sub">
                        {approvedBy
                          ? ot("objectives.criteria.proposedBy", { did: approvedBy })
                          : ot("objectives.criteria.proposed")}
                      </p>
                    ) : null;
                    return (
                      <CriterionRow key={criterion.id} met={met} index={index} text={criterion.text}
                        stateLabel={ot(met ? "objectives.criteria.met" : "objectives.criteria.unchecked")}
                        secondary={secondary} open={foldOpen(foldKey, false)} onToggle={() => toggleFold(foldKey, false)}
                        detailId={`${foldIdBase}-criterion-${index}`} />
                    );
                  })}
                </ul>
              </>
            ) : null}
          </FoldSection>
          )}

          {/* ③ 임무 — 한 줄 행. 기본은 진행 중 임무만 펼친다. */}
          {runsWithoutMissions(objective.executionMode) && missions.length === 0 ? null : (
          <FoldSection ref={presence?.anchor} section="missions" glyph={<MissionsGlyph />} title={ot("objectives.missions.title")}
            meta={missions.length > 0 ? (
              <span className="command-board-sheet-sec-meta">
                {ot("objectives.missions.count", { done: doneMissionsCount, total: missions.length })}
              </span>
            ) : undefined}
            empty={missions.length === 0} noneLabel={noneLabel} open={sectionOpen("missions")} onToggle={() => toggleSection("missions")}>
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
          </FoldSection>
          )}

          {/* ⑥ 증거 · 공유 폴더 — 묶음마다 3개 + 외 N개. 유형 묶음·별도 창·인라인 미리보기는 그대로. */}
          <FoldSection ref={presence?.anchor} section="evidence" glyph={<AttachmentGlyph />} title={sharedOnly ? ot("objectives.shared.title") : t("commandBoard.sheet.evidenceShared")}
            meta={evidenceTotalCount > 0 ? <span className="command-board-sheet-sec-meta">{evidenceTotalCount}</span> : undefined}
            tools={results.length > 0 && !voyage ? (
              <button
                type="button"
                className="command-board-link-btn"
                onClick={(event) => openResultViewer(objective.id, previewResult?.id ?? results[0]!.id, event.currentTarget, viewerCallbacks())}
              >
                <span>{t("commandBoard.sheet.openViewer")}</span>
                <ExternalGlyph />
              </button>
            ) : undefined}
            empty={evidenceEmpty} noneLabel={noneLabel} open={sectionOpen("evidence")} onToggle={() => toggleSection("evidence")}
            bodyClassName="is-evidence">
            {/* 봉인 증거 · 결과물 */}
            {voyage && objective.swarmReport ? (
              <div className="command-board-sheet-subblock">
                <div className="command-board-sheet-subhead">{ot("objectives.voyage.swarmReport")}</div>
                {objective.swarmReport.summary.map((line, index) => <p key={index} className="command-board-sheet-record-line"><LinkText text={line} /></p>)}
                {objective.swarmReport.files.length > 0 ? <p className="command-board-sheet-sub">{objective.swarmReport.files.join(" · ")}</p> : null}
              </div>
            ) : null}
            {sharedOnly ? null : (
            <div className="command-board-sheet-subblock">
              {results.length > 0 ? (
                <>
                  <div className="command-board-sheet-subhead">
                    {ot("objectives.results.title")} ({results.length})
                  </div>
                  {renderLimited("evidence", resultRows)}
                </>
              ) : (
                <div className="command-board-sheet-subhead is-none">
                  <span>{ot("objectives.results.title")}</span>
                  <span className="command-board-sheet-subhead-none">{noneLabel}</span>
                </div>
              )}
            </div>
            )}

            {/* 공유 폴더 */}
            <div className="command-board-sheet-subblock">
              {sharedOnly && !(voyage && objective.swarmReport) ? (
                sharedFolder.list?.truncated ? (
                  <div className="command-board-sheet-subhead">{ot("objectives.shared.truncated")}</div>
                ) : null
              ) : sharedFolder.list !== null && !sharedFolder.failed && sharedGroups.length === 0 ? (
                <div className="command-board-sheet-subhead is-none">
                  <span>{ot("objectives.shared.title")}</span>
                  <span className="command-board-sheet-subhead-none">{noneLabel}</span>
                </div>
              ) : (
                <div className="command-board-sheet-subhead">
                  {ot("objectives.shared.title")}{sharedEntries.length > 0 ? ` (${sharedEntries.length})` : ""}
                  {sharedFolder.list?.truncated ? ` · ${ot("objectives.shared.truncated")}` : ""}
                </div>
              )}
              {sharedFolder.failed ? (
                <p className="command-board-sheet-empty">{ot("objectives.shared.failed")}</p>
              ) : sharedFolder.list === null ? (
                <p className="command-board-sheet-empty">{ot("objectives.results.loading")}</p>
              ) : sharedGroups.length === 0 ? null : (
                <div className="command-board-sheet-shared-groups">
                  {sharedGroups.map((group) => (
                    <div key={group.id} className="command-board-sheet-shared-group">
                      <div className="command-board-sheet-shared-group-label">
                        {ot(`objectives.shared.group.${group.id}` as ObjectiveMessageKey)} ({group.entries.length})
                      </div>
                      {renderLimited(`shared:${group.id}`, group.entries.map((entry) => ({ key: `shared:${entry.path}`, node: renderSharedEntryRow(entry) })))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </FoldSection>

          {/* ⑦ 후속 — 사람 차례 후속 상자는 접혀도 보인다. */}
          {runsWithoutMissions(objective.executionMode) && followupEmpty && !followupHold ? null : (
          <FoldSection ref={presence?.anchor} section="followup" glyph={<FollowupGlyph />} title={t("commandBoard.sheet.followup")}
            tools={followupHold ? (
              <span className="command-board-sheet-badge is-warn">{t("commandBoard.sheet.personTurn")}</span>
            ) : undefined}
            empty={followupEmpty} noneLabel={noneLabel} open={sectionOpen("followup")} onToggle={() => toggleSection("followup")}
            always={followupHold ? (
              <div className="command-board-sheet-subblock" data-sheet-decision="followup" tabIndex={-1}>
                <HandedFollowupCard
                  objectiveId={objective.id}
                  language={language}
                  open={openObjectiveAction}
                />
              </div>
            ) : undefined}>
            {!followupHold && !objective.done && followupOpenList.length > 0 ? (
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
          </FoldSection>
          )}
        </div>
      </div>
      <CommandBoardConversationDrawer objective={objective} language={language} onDispatch={onDispatch} boundaryRef={sheetRootRef}
        openRequest={conversationRequest}
        onVisitMission={(missionId: string, returnToDecision: () => void) => {
          if (!missionById.has(missionId)) return;
          stopReveal();
          setMissionVisit({ drawer, missionId, returnToDecision, keys: deepLinkFoldKeys(undefined, missionId, undefined) });
        }}
        flow={<ObjectiveFlowFooter timeline={conversationTimeline} commodoreId={commodoreId} objectiveId={objective.id}
          language={language} onOpenObjective={openObjectiveAction} />} />
      </div>
  );

  const showWorldShortcut = !hideWorldShortcut
    && theWorldEnabled
    && !theWorldActive
    && typeof theWorld?.enterObjectiveQuest === "function";
  const worldQuestLabel = t("conversation.pill.openInWorld");
  const worldQuestAria = t("conversation.pill.openInWorldAria", { title: objective.title });

  return (
    <CommandBoardSheetFrame
      rootRef={sheetRootRef}
      sheetId={objective.id}
      detailHost={detailHost}
      executionMode={objective.executionMode}
      title={objective.title}
      accent={accent}
      hideBack={hideBack}
      backRef={closeRef}
      backLabel={backLabel ?? t(item ? "commandBoard.returnToBoardAria" : "commandBoard.sheet.back")}
      backTitle={backLabel}
      onClose={onClose}
      topbarActions={(
        <>
          <CommandBoardPhoneHandoff
            commodoreId={commodoreId}
            objectiveId={objective.id}
            activeServer={sheetServer}
          />
          {showWorldShortcut ? (
            <CaptionTipHost label={worldQuestLabel}>
              <button
                type="button"
                className="command-board-icon-btn command-board-world-quest-btn"
                data-testid="command-board-world-quest-shortcut"
                data-objective-id={objective.id}
                aria-label={worldQuestAria}
                onClick={() => { theWorld.enterObjectiveQuest(commodoreId, objective.id); }}
              >
                <CaptionWorldGlyph />
              </button>
            </CaptionTipHost>
          ) : null}
          {missionVisit && (
            <button type="button" className="command-board-link-btn" onClick={() => {
              setMissionVisit(null);
              missionVisit.returnToDecision();
            }}>
              <ChevronGlyph direction="left" />
              {t("commandBoard.sheet.returnToDecision")}
            </button>
          )}
          {headerAction}
        </>
      )}
    >
      {(item || resolveTimeline) && onOpenCommodore ? (
        <BoardTimeline commodoreId={commodoreId} objectiveId={objective.id} language={language}>{renderBody}</BoardTimeline>
      ) : renderBody(timeline)}
    </CommandBoardSheetFrame>
  );
}
