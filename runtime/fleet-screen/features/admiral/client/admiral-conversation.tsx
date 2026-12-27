import { ChromeContention, isChromeContention } from "../../browser/client/chrome-contention.js";
import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  ADMIRAL_API_PATHS,
  DELEGATION_FIELD_KEYS,
  delegationFieldTitle,
  type AdmiralApproval,
  type AdmiralDelegation,
  type AdmiralDelegationStatus,
  type AdmiralTask,
  type AdmiralTaskforceSummary,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type { CommodoreMessageReference } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CONVERSATION_REFERENCE_MARK, type ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { AgentChatReferenceHost, AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { createChatLinkInterceptor, useLinkOpenChoice } from "../../execution/client/agent/link-open.js";
import { OpenUIEntityAvatarContext } from "../../execution/client/agent/openui-boundary.js";
import { CaptionTipHost } from "../../workspace/client/components/caption-actions.js";
import { focusComposerDomElement, useRegisterStageComposer } from "../../workspace/client/conversation/conversation-composer-focus.js";
import { ConversationDockHost, useConversationDockHeight } from "../../workspace/client/conversation/conversation-dock-height.js";
import { useAvatarToneOf } from "../../workspace/client/avatar-accent.js";
import { continuesAnswer, readAnswerFlow, strikeFixes } from "./admiral-answers.js";
import { AdmiralAnswerFixes, AdmiralAnswerQuotes, AdmiralAskLines, AdmiralRetryButton, useEarlierReplies } from "./admiral-ask-lines.js";
import { AdmiralReportReplyButton } from "./admiral-report-reply.js";
import { ChatInlineHeaderItem, ChatInlineHeaderRow, type ChatInlineHeaderStateTone } from "../../execution/client/agent/chat/group/chat-inline-header.js";
import { CHROME_DISCONNECTED_CODE } from "../../browser/client/fleet-chrome-recovery.js";
import { FleetChromeRecoveryNote } from "../../browser/client/fleet-chrome-recovery-note.js";
import { CommodoreChatWidthButton, useCommodoreChatWidth } from "../../commodore/client/commodore-chat-width.js";
import { ReferenceMark } from "../../commodore/client/commodore-reference-input.js";
import { commodoreConversationRenderer } from "../../commodore/client/commodore-state.js";
import { useAdmiralDrawerMode } from "./admiral-panel-layout.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { openTaskforce } from "../../commodore/client/taskforce/taskforce.js";
import { openCommandBoard, setCommandBoardSelectedCardId } from "../../workspace/client/command-board/command-board-store.js";
import { findAnyObjective } from "../../objectives/client/objectives-state.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { admiralAccent } from "./admiral-accent.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import { AdmiralComposer, AdmiralComposerNotices, useAdmiralComposer, type AdmiralComposerSlashCommands } from "./admiral-composer.js";
import { readAdmiralDraft, useAdmiralDraft } from "./admiral-draft.js";
import { useAdmiralDecisionDock, type AdmiralDirectAsks } from "./admiral-decision-dock.js";
import { AdmiralWelcomeHero } from "./admiral-welcome.js";
import {
  ADMIRAL_CONNECTION_CHANGED,
  clearAdmiralLastRecall,
  clearAdmiralReportFocus,
  clearAdmiralTranscript,
  decideAdmiralApproval,
  enterAdmiralPlanning,
  fillAdmiralComposerDraft,
  focusAdmiralAsk,
  getAdmiralEntryReceivedAt,
  isAdmiralRailVisible,
  loadAdmiralTranscript,
  loadOlderAdmiralTranscript,
  openAdmiralDelegationInRail,
  openAdmiralPlanning,
  openAdmiralRailOverview,
  sendAdmiralMessage,
  setAdmiralError,
  setAdmiralRailOpen,
  useAdmiralSnapshot,
  type AdmiralRecallNotice,
} from "./admiral-state.js";
import { formatAdmiralAttentionReason, formatAdmiralTurnFailure, getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import { delegationObjectives, delegationRecoveryStatus, renderAdmiralOpenUIEntityAvatar, useAdmiralOpenUIPort, type NormalizedDelegationObjective } from "./openui-ports.js";

const LIVE_TEXT_ID = "admiral:live:text";
/** 보고로 가는 요청과 번호가 겹치지 않게 따로 센다. */
const JUMP_NONCE = 1_000_000_000;

export interface AdmiralConversationBodyProps {
  /** 사람이 직접 시킨 일의 질문도 같은 자리에서 답하게 할 때만 넘긴다. */
  readonly directAsks?: AdmiralDirectAsks | undefined;
  readonly language: AdmiralLanguage;
  /** 대화 기록 없이 입력창만 쓴다. 기록을 지우거나 대화 폭을 바꾸는 것은 두지 않는다. */
  readonly composerOnly?: boolean | undefined;
  readonly compact?: boolean;
  /** 보낸 말을 서버가 받았다. */
  readonly onSent?: (() => void) | undefined;
}

function toConversationReferences(
  source: readonly CommodoreMessageReference[] | undefined,
): readonly ConversationReference[] | undefined {
  if (!source || source.length === 0) return undefined;
  return source.map((ref) => {
    if (ref.kind === "peerObjective") return { id: ref.id, label: ref.title, kind: ref.kind, commodoreId: ref.commodoreId };
    if (ref.kind === "tool" || ref.kind === "tab") return { id: ref.id, label: ref.title, kind: ref.kind };
    if (ref.kind === "commodore") return { id: `commodore:${ref.id}`, label: ref.title, kind: "commodore" };
    if (ref.kind === "taskforce") return { id: `taskforce:${ref.id}`, label: ref.title, kind: "taskforce" };
    if (ref.kind === "operation") return { id: `operation:${ref.id}`, label: ref.title, kind: "operation", emoji: ref.emoji };
    if (ref.kind === "plugin") return { id: `plugin:${ref.id}`, label: ref.title, kind: "plugin" };
    if (ref.kind === "file") {
      const path = typeof ref.path === "string" ? ref.path : ref.id;
      return { id: `file:${path}`, label: ref.title, kind: "file", detail: path };
    }
    return { id: ref.id, label: ref.title };
  });
}

function resolveDelegationTone(
  toneOf: (key: string) => IdentityTone,
  commodoreId: string,
  taskforceId: string | undefined,
  taskforces: readonly AdmiralTaskforceSummary[] | undefined,
): IdentityTone {
  if (taskforceId) {
    const tf = taskforces?.find((item) => item.taskforceId === taskforceId);
    const leadCommodoreId = tf?.members[0]?.commodoreId;
    if (leadCommodoreId) return toneOf(commodoreAvatarKey(leadCommodoreId));
    return toneOf(`theater:taskforce:${taskforceId}`);
  }
  return toneOf(commodoreAvatarKey(commodoreId));
}

function delegationStatePresentation(
  status: AdmiralDelegationStatus,
  needsAttention: boolean,
  hasOpenAsks: boolean,
  excluded: boolean,
  recovery: "recovered" | "superseded" | null,
  recoveredBy: string | undefined,
  t: ReturnType<typeof getAdmiralT>,
): { readonly label: string; readonly tone: ChatInlineHeaderStateTone } {
  if (excluded) return { label: t("admiral.status.excluded"), tone: "default" };
  if (recoveredBy) return { label: t("admiral.status.completed"), tone: "default" };
  if (recovery) return { label: t(`admiral.status.${recovery}`), tone: "default" };
  if (status === "failed") return { label: t("admiral.status.failed"), tone: "error" };
  if (needsAttention || status === "waiting_input" || hasOpenAsks) {
    return { label: t("admiral.status.waiting_input"), tone: "warn" };
  }
  if (status === "working" || status === "queued") {
    return { label: t(`admiral.status.${status}`), tone: "active" };
  }
  return { label: t(`admiral.status.${status}`), tone: "default" };
}

function AdmiralDelegationGlyph() {
  return (
    <svg className="chat-inline-header-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M2.5 11.5v-1a4 4 0 0 1 4-4h7" />
      <path d="M10.5 3.5 13.5 6.5 10.5 9.5" />
    </svg>
  );
}

function AdmiralReportGlyph() {
  return (
    <svg className="chat-inline-header-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M7.5 2.2 8.9 6.1 12.8 7.5 8.9 8.9 7.5 12.8 6.1 8.9 2.2 7.5 6.1 6.1Z" />
      <path d="M12.6 2.4v2.2M11.5 3.5h2.2" />
    </svg>
  );
}

// 제독에게는 정확한 위임 번호를 보낸다. 두 언어의 단추가 만든 원문만 말풍선에서 작업 이름으로 바꾼다.
function cancellationTarget(text: string) {
  const match = /^(.+)에게 맡긴 이 위임만 취소해 주세요\. \(위임 ID: ([\w-]+)\)$/u.exec(text)
    ?? /^Please cancel only this delegation to (.+) \(ID: ([\w-]+)\)\.$/u.exec(text);
  return match ? { alias: match[1]!, delegationId: match[2]! } : null;
}

function AdmiralDelegationEntry({
  compact,
  sending,
  cancellation,
  taskTitle,
  entry,
  liveDelegation,
  recovery,
  taskforces,
  receivedAt,
  language,
}: {
  readonly compact: boolean;
  readonly sending: boolean;
  readonly cancellation: { seq: number; sent: boolean } | undefined;
  readonly taskTitle: string | undefined;
  readonly entry: Extract<AdmiralTranscriptEntry, { readonly kind: "delegation" }>;
  readonly liveDelegation: AdmiralDelegation | undefined;
  readonly recovery: "recovered" | "superseded" | null;
  readonly taskforces: readonly AdmiralTaskforceSummary[] | undefined;
  readonly receivedAt: number | undefined;
  readonly language: AdmiralLanguage;
}) {
  const t = getAdmiralT(language);
  const nav = useAdmiralNavigation();
  const toneOf = useAvatarToneOf();
  // HTTP 응답과 대화 기록 도착 순서가 달라도 두 번 누르지 못하게 한다.
  const [acceptedAfter, setAcceptedAfter] = useState<number | null>(null);
  const requested = cancellation?.sent || (acceptedAfter !== null && acceptedAfter === (cancellation?.seq ?? 0));
  const requestCancellation = async () => {
    if (sending || requested) return;
    const sent = await sendAdmiralMessage(t("admiral.conversation.cancelMessage", {
      id: entry.delegationId,
      alias: entry.commodoreAlias,
    }), language);
    if (sent) setAcceptedAfter(cancellation?.seq ?? 0);
  };
  const excluded = liveDelegation?.excludedAt !== undefined;
  const status = liveDelegation?.status ?? entry.status;
  const openAsks = excluded ? [] : (liveDelegation?.openAsks ?? []);
  const needsAttention = excluded
    ? false
    : (liveDelegation?.needsAttention ?? (status === "waiting_input" || status === "failed"));
  const stateInfo = delegationStatePresentation(
    status,
    needsAttention,
    openAsks.length > 0,
    excluded,
    recovery,
    liveDelegation?.recoveredBy,
    t,
  );
  const taskforceId = liveDelegation?.taskforceId ?? entry.taskforceId;
  const isTaskforce = liveDelegation?.targetKind === "taskforce" || Boolean(taskforceId);
  const targetTone = resolveDelegationTone(toneOf, entry.commodoreId, taskforceId, taskforces);
  const objectives: readonly NormalizedDelegationObjective[] = liveDelegation
    ? delegationObjectives(liveDelegation)
    : (entry.objectiveId ? [{ objectiveId: entry.objectiveId, title: null, commodoreId: undefined }] : []);
  const canRequestCancel = compact && liveDelegation && !excluded && !recovery && !liveDelegation.recoveredBy
    && (status === "queued" || status === "working" || status === "waiting_input");

  const openTarget = () => {
    if (objectives.length > 1) {
      openAdmiralDelegationInRail(entry.delegationId);
    } else if (objectives.length === 1) {
      const { objectiveId, commodoreId, archived, status } = objectives[0]!;
      const owner = commodoreId ?? (!isTaskforce ? entry.commodoreId : undefined);
      if (nav?.openObjective) {
        nav.openObjective(objectiveId, owner ?? null);
      } else if (archived || status === "archived" || findAnyObjective(objectiveId)?.archived) {
        openObjectiveDetail({ objectiveId, ...(owner ? { commodoreId: owner } : {}) });
      } else {
        openCommandBoard();
        setCommandBoardSelectedCardId(objectiveId);
      }
    } else if (isTaskforce && taskforceId) {
      if (nav?.openTaskforce) nav.openTaskforce(taskforceId);
      else openTaskforce(taskforceId);
    } else if (nav?.openCommodore) {
      nav.openCommodore(entry.commodoreId);
    } else {
      openCommodoreConversation(entry.commodoreId);
    }
  };

  return (
    <div className="admiral-entry--delegation" data-delegation-status={status}>
      <div className="admiral-delegation-main">
        <ChatInlineHeaderItem
          className="admiral-delegation-strip"
          glyph={<AdmiralDelegationGlyph />}
          label={t("admiral.conversation.delegationLabel", { alias: entry.commodoreAlias })}
          stateLabel={stateInfo.label}
          stateTone={stateInfo.tone}
          tone={targetTone}
          receivedAt={receivedAt}
          onClick={openTarget}
        />
      </div>
      {compact && liveDelegation?.request ? (
        <details className="admiral-request">
          <summary>{taskTitle && <strong>{taskTitle} · </strong>}{t("admiral.conversation.request")}</summary>
          <div>{liveDelegation.request}</div>
        </details>
      ) : null}
      <div className="admiral-delegation-actions">
        {canRequestCancel && (
          <button
            type="button"
            className="admiral-delegation-drill-btn"
            disabled={sending || requested}
            onClick={() => void requestCancellation()}
          >
            {t(requested ? "admiral.conversation.cancelSent" : "admiral.conversation.cancelRequest")}
          </button>
        )}
        {openAsks.length > 0 ? (
          <button
            type="button"
            className="admiral-delegation-drill-btn is-decide"
            data-testid="admiral-delegation-decide-btn"
            onClick={() => focusAdmiralAsk(entry.delegationId, openAsks[0]!.id)}
          >
            {t("admiral.rail.action.decide")}
          </button>
        ) : null}
        <button
          type="button"
          className="admiral-delegation-drill-btn"
          data-testid="admiral-drilldown-link"
          onClick={openTarget}
        >
          {objectives.length > 1
            ? t("admiral.rail.objectiveCount", { n: objectives.length })
            : objectives.length === 1
              ? t("admiral.rail.action.openObjective")
              : isTaskforce
                ? t("admiral.rail.action.openTaskforce")
                : t(compact ? "admiral.conversation.chat" : "admiral.rail.action.openCommodore")}
        </button>
      </div>
    </div>
  );
}

export function AdmiralAutoReportHeader({
  delegationIds,
  delegationsById,
  taskforces,
  streaming,
  receivedAt,
  language,
}: {
  readonly delegationIds: readonly string[];
  readonly delegationsById: ReadonlyMap<string, AdmiralDelegation>;
  readonly taskforces: readonly AdmiralTaskforceSummary[] | undefined;
  readonly streaming: boolean;
  readonly receivedAt: number | undefined;
  readonly language: AdmiralLanguage;
}) {
  const t = getAdmiralT(language);
  const nav = useAdmiralNavigation();
  const toneOf = useAvatarToneOf();
  const linked = delegationIds
    .map((id) => delegationsById.get(id))
    .filter((item): item is AdmiralDelegation => item !== undefined);
  const badgeLabel = streaming
    ? t("admiral.conversation.reportStreaming")
    : t("admiral.conversation.reportBadge");
  const badgeTone: ChatInlineHeaderStateTone = streaming ? "active" : "default";

  return (
    <ChatInlineHeaderRow className="admiral-report-head" data-testid="admiral-auto-report-header">
      {linked.length > 0 ? (
        linked.map((delegation, index) => {
          const excluded = delegation.excludedAt !== undefined;
          const objectives = delegationObjectives(delegation);
          const openAsks = excluded ? [] : (delegation.openAsks ?? []);
          const targetTone = resolveDelegationTone(toneOf, delegation.commodoreId, delegation.taskforceId, taskforces);
          const primaryLabel = objectives.length > 1
            ? `${delegation.commodoreAlias} · ${t("admiral.rail.objectiveCount", { n: objectives.length })}`
            : objectives[0]?.title
              ? <>{delegation.commodoreAlias} · <SwarmGlyph mode={objectives[0].executionMode} />{objectives[0].title}</>
              : delegation.commodoreAlias;
          const isTaskforce = delegation.targetKind === "taskforce" || Boolean(delegation.taskforceId);
          const openReportTarget = () => {
            if (objectives.length > 1) {
              openAdmiralDelegationInRail(delegation.id);
            } else if (objectives.length === 1) {
              const targetCommodoreId = objectives[0]!.commodoreId ?? (!isTaskforce ? delegation.commodoreId : undefined);
              if (nav?.openObjective) {
                nav.openObjective(objectives[0]!.objectiveId, targetCommodoreId ?? null);
              } else {
                openObjectiveDetail({
                  objectiveId: objectives[0]!.objectiveId,
                  ...(targetCommodoreId ? { commodoreId: targetCommodoreId } : {}),
                });
              }
            } else if (isTaskforce && delegation.taskforceId) {
              if (nav?.openTaskforce) nav.openTaskforce(delegation.taskforceId);
              else openTaskforce(delegation.taskforceId);
            } else if (nav?.openCommodore) {
              nav.openCommodore(delegation.commodoreId);
            } else {
              openCommodoreConversation(delegation.commodoreId);
            }
          };
          return (
            <span key={delegation.id} className="admiral-report-link-group">
              <ChatInlineHeaderItem
                className="admiral-report-link"
                testId="admiral-report-delegation-link"
                glyph={<AdmiralReportGlyph />}
                label={primaryLabel}
                stateLabel={badgeLabel}
                stateTone={badgeTone}
                tone={targetTone}
                index={index}
                receivedAt={receivedAt}
                onClick={openReportTarget}
              />
              {openAsks.length > 0 ? (
                <button
                  type="button"
                  className="admiral-report-decide"
                  data-testid="admiral-report-decide-btn"
                  onClick={() => focusAdmiralAsk(delegation.id, openAsks[0]!.id)}
                >
                  {t("admiral.rail.action.decide")}
                </button>
              ) : null}
            </span>
          );
        })
      ) : (
        <ChatInlineHeaderItem
          className="admiral-report-link"
          glyph={<AdmiralReportGlyph />}
          label={badgeLabel}
          stateTone={badgeTone}
          tone="amber"
          receivedAt={receivedAt}
        />
      )}
    </ChatInlineHeaderRow>
  );
}

function formatApprovalError(code: string, language: AdmiralLanguage): string {
  const t = getAdmiralT(language);
  if (code === "approval_limit") return t("admiral.approval.error.approval_limit");
  if (code === "unknown_approval" || code === "ship_not_waiting") return t("admiral.approval.error.settled");
  if (
    code === "unknown_commodore"
    || code === "commodore_unavailable"
    || code === "unknown_taskforce"
    || code === "taskforce_unavailable"
  ) {
    return t("admiral.approval.error.target_missing");
  }
  return t("admiral.approval.error.failed");
}

function MobileApprovalBar({ approvals, language, cardsRef, dockRef }: {
  readonly approvals: readonly AdmiralApproval[];
  readonly language: AdmiralLanguage;
  readonly cardsRef: RefObject<HTMLDivElement | null>;
  readonly dockRef: RefObject<HTMLElement | null>;
}) {
  const t = getAdmiralT(language);
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [cardsVisible, setCardsVisible] = useState(true);
  const [shortViewport, setShortViewport] = useState(false);
  const index = approvals.findIndex((item) => item.id === selected);
  const current = approvals[index];
  const label = t("admiral.approval.pending", { n: approvals.length });
  // 처리된 자리에서 다음 건을 잘못 누르지 않도록 목록이 바뀌어도 번호 대신 승인 ID를 유지한다.
  useEffect(() => {
    if (current && !dialog.current?.open) dialog.current?.showModal();
    else if (!current) dialog.current?.close();
  }, [current?.id]);

  // 대화 맨 끝의 승인 카드가 화면에 보이면 독의 요약 줄은 숨기고, 위로 읽거나 화면이 낮아지면(키보드) 띄운다.
  useEffect(() => {
    const cards = cardsRef.current;
    const log = cards?.closest<HTMLElement>(".group-chat-log") ?? null;
    const shell = cards?.closest<HTMLElement>(".admiral-conversation-shell") ?? null;
    if (!cards || !log) return undefined;
    const update = () => {
      const short = (shell !== null && shell.clientHeight <= 500)
        || Boolean(cards.closest(".mobile-frame[data-soft-keyboard]"));
      setShortViewport(short);
      const cardsRect = cards.getBoundingClientRect();
      const logRect = log.getBoundingClientRect();
      const dock = dockRef.current?.closest<HTMLElement>(".group-chat-dock") ?? dockRef.current;
      const visibleBottom = dock ? Math.min(logRect.bottom, dock.getBoundingClientRect().top) : logRect.bottom;
      setCardsVisible(cardsRect.bottom > logRect.top + 20 && cardsRect.top < visibleBottom - 20);
    };
    update();
    log.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    if (ro) {
      ro.observe(cards);
      ro.observe(log);
      if (shell) ro.observe(shell);
      const dock = dockRef.current?.closest<HTMLElement>(".group-chat-dock") ?? dockRef.current;
      if (dock) ro.observe(dock);
    }
    return () => {
      log.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [approvals.length, cardsRef, dockRef]);

  const showBar = shortViewport || !cardsVisible;
  const handlePress = () => {
    if (!shortViewport && cardsRef.current) {
      cardsRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
      return;
    }
    setSelected(approvals[0]!.id);
  };

  return (
    <div className="admiral-mobile-approvals" data-bar-visible={showBar || undefined}>
      <button type="button" aria-haspopup={shortViewport ? "dialog" : undefined} onClick={handlePress}>
        <span>{label}</span>
        <span>{t("admiral.approval.review")} <span aria-hidden="true">›</span></span>
      </button>
      <dialog ref={dialog} aria-label={label} onClose={() => setSelected(null)}>
        <div className="admiral-approval-nav">
          <button type="button" onClick={() => dialog.current?.close()}>{t("admiral.approval.close")}</button>
          {approvals.length > 1 && <>
            <button type="button" disabled={index <= 0} onClick={() => setSelected(approvals[index - 1]!.id)}>{t("admiral.approval.previous")}</button>
            <span aria-live="polite">{index + 1}/{approvals.length}</span>
            <button type="button" disabled={index >= approvals.length - 1} onClick={() => setSelected(approvals[index + 1]!.id)}>{t("admiral.approval.next")}</button>
          </>}
        </div>
        {current && <AdmiralApprovalDeck approvals={[current]} language={language} />}
      </dialog>
    </div>
  );
}

/** 제독의 위임 승인 — 제독 대화와 승인 목록이 같은 카드를 쓴다. */
export function AdmiralApprovalDeck({
  approvals,
  language,
  onEnded,
}: {
  readonly approvals: readonly AdmiralApproval[];
  readonly language: AdmiralLanguage;
  /** 다른 곳에서 먼저 처리한 승인 — 카드는 곧 걷히므로 부르는 표면이 말한다. */
  readonly onEnded?: () => void;
}) {
  const t = getAdmiralT(language);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorsById, setErrorsById] = useState<Readonly<Record<string, string>>>({});

  if (approvals.length === 0) return null;

  const handleDecision = async (id: string, approve: boolean) => {
    if (busyId) return;
    setBusyId(id);
    setErrorsById((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      const res = await decideAdmiralApproval(id, approve);
      const ended = res.ok ? res.repeated : res.error === "unknown_approval" || res.error === "approval_pending";
      if (ended && onEnded) onEnded();
      else if (!res.ok) {
        setErrorsById((prev) => ({ ...prev, [id]: formatApprovalError(res.error, language) }));
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="admiral-approval-deck"
      role="region"
      aria-label={t("admiral.approval.regionAria")}
      data-testid="admiral-approval-deck"
    >
      {approvals.map((approval) => {
        const busy = busyId === approval.id;
        const err = errorsById[approval.id];
        return (
          <article
            key={approval.id}
            className="admiral-approval-card"
            data-testid={`admiral-approval-card-${approval.id}`}
          >
            <header className="admiral-approval-head">
              {approval.emoji ? <span className="admiral-approval-emoji" aria-hidden="true">{approval.emoji}</span> : null}
              <div className="admiral-approval-titles">
                <strong>{approval.title}</strong>
                {approval.description ? <p>{approval.description}</p> : null}
              </div>
              <span className="admiral-approval-badge">{t("admiral.approval.badge")}</span>
            </header>
            <ul className="admiral-approval-items">
              {approval.items.map((item, idx) => {
                const sections = item.fields
                  ? DELEGATION_FIELD_KEYS.flatMap((key) => {
                    const value = item.fields?.[key]?.trim();
                    return value ? [[key, value] as const] : [];
                  })
                  : [];
                return (
                  <li
                    key={`${approval.id}-${idx}`}
                    className={`admiral-approval-item${sections.length ? " is-structured" : ""}`}
                  >
                    <span className="admiral-approval-target">{item.alias}</span>
                    {sections.length ? (
                      <dl className="admiral-approval-fields">
                        {sections.map(([key, value]) => (
                          <div key={key} className="admiral-approval-field">
                            <dt>{delegationFieldTitle(key, language)}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <span className="admiral-approval-request">{item.request}</span>
                    )}
                  </li>
                );
              })}
            </ul>
            {err ? <p className="admiral-approval-error" role="alert">{err}</p> : null}
            <div className="admiral-approval-actions">
              <button
                type="button"
                className="admiral-approval-btn is-primary"
                data-testid={`admiral-approval-approve-${approval.id}`}
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => void handleDecision(approval.id, true)}
              >
                {t("admiral.approval.approve")}
              </button>
              <button
                type="button"
                className="admiral-approval-btn"
                data-testid={`admiral-approval-reject-${approval.id}`}
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => void handleDecision(approval.id, false)}
              >
                {t("admiral.approval.reject")}
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function AdmiralRecallResultBanner({
  notice,
  language,
  onOpenObjective,
}: {
  readonly notice: AdmiralRecallNotice;
  readonly language: AdmiralLanguage;
  readonly onOpenObjective: (objectiveId: string, commodoreId?: string) => void;
}) {
  const t = getAdmiralT(language);
  const { cancelled, stopped, posted, objectives } = notice.result;
  const summaryText = cancelled > 0 && stopped > 0
    ? t("admiral.recall.summaryBoth", { cancelled, stopped })
    : cancelled > 0
      ? t("admiral.recall.summaryCancelled", { cancelled })
      : stopped > 0
        ? t("admiral.recall.summaryStopped", { stopped })
        : t("admiral.recall.summaryNone");

  return (
    <div className="admiral-recall-banner" role="status" data-testid="admiral-recall-result">
      <div className="admiral-recall-banner-head">
        <strong>{t("admiral.recall.title")}</strong>
        <button
          type="button"
          className="admiral-recall-dismiss"
          aria-label={t("admiral.recall.dismissAria")}
          onClick={() => clearAdmiralLastRecall()}
        >
          ×
        </button>
      </div>
      <p className="admiral-recall-summary">{summaryText}</p>
      {posted.length > 0 ? (
        <p className="admiral-recall-posted">{t("admiral.recall.posted", { names: posted.join(", ") })}</p>
      ) : null}
      {objectives.length > 0 ? (
        <div className="admiral-recall-objectives">
          <span className="admiral-recall-objectives-label">{t("admiral.recall.objectivesHeading")}</span>
          <div className="admiral-recall-objective-links">
            {objectives.map((obj) => (
              <button
                key={obj.objectiveId}
                type="button"
                className="admiral-recall-objective-link"
                onClick={() => onOpenObjective(obj.objectiveId, obj.commodoreId)}
              >
                <SwarmGlyph referenceId={obj.objectiveId} />
                {obj.title}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AdmiralClearButton({
  language,
  disabled,
  onClear,
}: {
  readonly language: AdmiralLanguage;
  readonly disabled: boolean;
  readonly onClear: () => Promise<void>;
}) {
  const t = getAdmiralT(language);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleClick = async () => {
    if (busy || disabled) return;
    if (!armed) {
      setArmed(true);
      return;
    }
    setBusy(true);
    setArmed(false);
    try {
      await onClear();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="objectives-commodore-clear-wrap is-composer">
      <CaptionTipHost label={t("admiral.composer.clear")}>
        <button
          type="button"
          className={`fc-composer-circle objectives-commodore-composer-action objectives-commodore-clear-composer${armed ? " is-armed" : ""}`}
          disabled={disabled || busy}
          aria-label={armed ? t("admiral.composer.clearConfirm") : t("admiral.composer.clearAria")}
          data-testid="admiral-clear-button"
          onPointerDown={(event) => { event.stopPropagation(); }}
          onClick={() => void handleClick()}
          onBlur={() => setArmed(false)}
        >
          <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m3 10 6-7 6 5-6 7H6zM9 15h6M6 7l6 5" />
          </svg>
          {armed ? <span className="objectives-commodore-clear-confirm" role="status">{t("admiral.composer.clearConfirm")}</span> : null}
        </button>
      </CaptionTipHost>
    </div>
  );
}

/** 퀵 입력에서는 질문과 입력창을 한 번에 맞바꾸고, 두 상태의 실제 높이 사이만 움직인다. */
function useQuickQuestionMotion(dock: RefObject<HTMLElement | null>, quick: boolean, expandedKey: string | null): void {
  const height = useRef(0);
  useLayoutEffect(() => {
    const node = dock.current;
    if (!quick || !node || typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() => { height.current = node.offsetHeight; });
    sizes.observe(node);
    return () => {
      sizes.disconnect();
      height.current = 0;
    };
  }, [dock, quick]);

  useLayoutEffect(() => {
    const node = dock.current;
    const from = height.current;
    if (!quick || !node || !from || !node.animate) return;
    const doc = node.ownerDocument;
    if (doc.documentElement.dataset.reduceMotion === "on" || doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const to = node.offsetHeight;
    if (!to || from === to) return;
    const motion = node.animate(
      [from, to].map(px => ({ height: `${px}px`, overflow: "clip" })),
      { duration: 260, easing: "cubic-bezier(.22, .65, .3, 1)" },
    );
    // 창이 표시 영역을 바꿀 때 아직 화면에 남아 있는 직전 프레임까지 보이게 한다.
    node.dataset.quickQuestionTravel = String(Math.abs(to - from));
    const clear = () => { delete node.dataset.quickQuestionTravel; };
    motion.onfinish = clear;
    return () => {
      motion.onfinish = null;
      motion.cancel();
      clear();
    };
  }, [dock, quick, expandedKey]);
}

/**
 * 제독 대화 본문 — 사령관 `CommodoreChatPane`과 동일한 `AgentConversation`(`commodoreConversationRenderer()`)·
 * `.objectives-commodore-conversation`·`useCommodoreChatWidth()`·`CommodoreChatWidthButton`·
 * `useConversationDockHeight`를 공유한다. 입력창은 `AdmiralComposer`이고, 지우기·대화 폭·패널만 여기서 더한다.
 */
export function AdmiralConversationBody({ language, directAsks, composerOnly = false, compact = false, onSent }: AdmiralConversationBodyProps) {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const snap = useAdmiralSnapshot();
  const { isDrawer: isDrawerViewport } = useAdmiralDrawerMode();
  const railVisible = isAdmiralRailVisible(snap, isDrawerViewport);
  const chatWidth = useCommodoreChatWidth();
  const Conversation = commodoreConversationRenderer();
  const { draft, value: draftValue } = useAdmiralDraft();
  const sending = snap.sending || draftValue.sending;
  const composer = useAdmiralComposer(language);
  const { inputRef } = composer;
  const dockRef = useRef<HTMLElement | null>(null);
  const approvalCardsRef = useRef<HTMLDivElement | null>(null);
  useConversationDockHeight(dockRef);

  useEffect(() => {
    if (!snap.installed) return;
    void loadAdmiralTranscript();
  }, [language, snap.installed]);

  useRegisterStageComposer({
    focus: () => {
      return focusComposerDomElement(inputRef.current?.getElement() ?? null);
    },
    isFocused: () => {
      const element = inputRef.current?.getElement() ?? null;
      return element !== null && element.ownerDocument.activeElement === element;
    },
    contains: (node) => {
      const element = inputRef.current?.getElement() ?? null;
      return element !== null && node !== null && element.contains(node);
    },
  });

  const state = snap.state;
  const isTurning = state?.run.phase === "turn";
  const admiralName = t("admiral.name");
  const delegations = state?.delegations ?? [];
  const delegationsById = useMemo(
    () => new Map(delegations.map((item) => [item.id, item] as const)),
    [delegations],
  );
  const taskTitles = useMemo(() => new Map(state?.tasks.map((task) => [task.id, task.title])), [state?.tasks]);
  const linkOpen = useLinkOpenChoice({ commodoreId: "", language });
  const onLinkClick = useMemo(
    () => createChatLinkInterceptor(linkOpen.choose, () => false),
    [linkOpen.choose],
  );
  const nav = useAdmiralNavigation();
  const ringHost = useContext(ConversationDockHost);
  const openUIOpen = useAdmiralOpenUIPort(language, nav);
  const returnToComposer = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const element = input.getElement();
    if (!element?.isConnected || element.closest("[hidden], [inert]")) return;
    // 리치 편집기가 초안에 기억한 커서와 선택 범위를 함께 복원한다.
    input.focus({ preventScroll: true });
  }, [inputRef]);
  const decisionDock = useAdmiralDecisionDock({
    delegations,
    loaded: snap.loaded,
    directAsks,
    language,
    quick: composerOnly,
    onQuickReturn: returnToComposer,
    requestedAsk: snap.requestedAsk,
    onEnded: (message) => setAdmiralError(message),
  });
  const decisionShell = Conversation !== undefined && Conversation !== null;
  useQuickQuestionMotion(dockRef, composerOnly, decisionDock?.expandedAskKey ?? null);

  const admiralSpeaker = useMemo<ConversationSpeaker>(
    () => ({ kind: "commodore", name: admiralName, commodoreId: "admiral" }),
    [admiralName],
  );
  const humanSpeaker = useMemo<ConversationSpeaker>(
    () => ({ kind: "human", name: "Human" }),
    [],
  );

  const participants = useMemo<readonly ConversationParticipant[]>(
    () => [{ speaker: admiralSpeaker, activity: isTurning ? "running" : "idle" }],
    [admiralSpeaker, isTurning],
  );
  const working = useMemo<readonly ConversationSpeaker[]>(
    () => (isTurning ? [admiralSpeaker] : []),
    [admiralSpeaker, isTurning],
  );

  const linkedReport = draftValue.report;
  // 별도 보고 목록에만 있던 과거 글은 연결했거나 보러 간 동안만 원래 번호로 보여 준다.
  // 같은 글을 대화에서 불러오면 그 자리의 한 건만 남긴다.
  const requestedReport = snap.requestedReport;
  const linkedSeq = linkedReport?.seq;
  const requestedSeq = requestedReport?.seq;
  const transcript = useMemo(() => {
    const past = snap.olderReports?.filter((row) => (row.seq === linkedSeq || row.seq === requestedSeq)
      && !snap.transcript.some((item) => item.seq === row.seq));
    return past?.length ? [...past, ...snap.transcript] : snap.transcript;
  }, [linkedSeq, requestedSeq, snap.transcript, snap.olderReports]);
  const flow = useMemo(() => readAnswerFlow(transcript), [transcript]);
  const replacedSeqs = useMemo(() => [...flow.replacedBy.keys()], [flow]);
  const textSeqs = useMemo(() => transcript.flatMap((entry) => entry.kind === "text" ? [entry.seq] : []), [transcript]);
  const logRef = useRef<HTMLDivElement | null>(null);
  const earlier = useEarlierReplies(logRef, replacedSeqs, textSeqs);
  // 물은 말이나 합친 답으로 간다. 아직 불러오지 않은 말이면 앞쪽을 불러오며, 줄이 오면 그 자리로 옮긴다.
  const reportRequest = `${requestedReport?.nonce ?? ""}:${snap.focusComposerNonce}`;
  const [jumped, setJump] = useState<{ readonly seq: number; readonly nonce: number; readonly after: string } | null>(null);
  // 그 뒤에 보고로 가라는 요청이 오면 그쪽이 이긴다.
  const jump = jumped?.after === reportRequest ? jumped : null;
  const goTo = useCallback((seq: number) => setJump((current) => ({ seq, nonce: (current?.nonce ?? JUMP_NONCE) + 1, after: reportRequest })), [reportRequest]);
  const jumpMissing = jump !== null && !transcript.some((entry) => entry.seq === jump.seq);
  useEffect(() => {
    if (jumpMissing && snap.hasMoreTranscript && !snap.loadingOlder) void loadOlderAdmiralTranscript();
  }, [jumpMissing, snap.hasMoreTranscript, snap.loadingOlder]);
  useEffect(() => clearAdmiralReportFocus, []);
  // 두 요청의 번호가 겹치면 이미 본 요청으로 여겨 옮기지 않으므로, 보러 간 보고는 음수로 센다.
  const reveal = jump ? { entryId: `a${jump.seq}`, nonce: jump.nonce, align: "top" as const } : requestedReport && (!linkedReport || requestedReport.afterFocus === snap.focusComposerNonce)
    ? { entryId: `a${requestedReport.seq}`, nonce: -requestedReport.nonce, align: "top" as const }
    : linkedReport ? { entryId: `a${linkedReport.seq}`, nonce: snap.focusComposerNonce, align: "top" as const } : null;

  const reportContent = useMemo(() => {
    const byId = new Map(transcript.map((entry) => [`a${entry.seq}`, entry]));
    const titles = new Map<string, string>();
    for (const task of state?.tasks ?? []) {
      for (const id of task.delegationIds) titles.set(id, task.title);
    }
    const titleFor = (id: string, seq: number) => titles.get(id) || delegationsById.get(id)?.commodoreAlias
      || `${getAdmiralT(language)("admiral.conversation.reportBadge")} #${seq}`;
    return ({ id }: { id: string }) => {
      const entry = byId.get(id);
      if (entry?.kind === "message" && entry.reportRef) {
        const { seq, delegationId } = entry.reportRef;
        return { header: <div className="admiral-report-quoted">↳ {titleFor(delegationId, seq)}</div> };
      }
      const answer = id === LIVE_TEXT_ID ? snap.live.answer : entry?.kind === "text" ? entry.answer : undefined;
      const seq = entry?.seq ?? -1;
      const lines = flow.lines.get(seq);
      const lead = flow.leadOf.get(seq);
      if (answer || lines || lead !== undefined) {
        const replaced = lead === undefined ? undefined : earlier.folded.has(seq) ? "folded" as const : earlier.opened.has(seq) ? "quiet" as const : undefined;
        const group = lead === undefined ? [] : [...flow.leadOf].flatMap(([member, at]) => at === lead ? [member] : []);
        // 받은 답이 하나도 없고 물은 곳도 하나면 말풍선 안의 단추로 충분하다.
        const failed = lines?.filter((line) => line.state === "failed") ?? [];
        const inBubble = flow.unanswered.has(seq) && lead === undefined && lines?.length === 1 && failed.length === 1;
        return {
          ...(answer ? { header: <AdmiralAnswerQuotes asked={answer.asked} onOpen={goTo} /> } : {}),
          ...(answer?.fixes?.length ? { lead: <AdmiralAnswerFixes fixes={answer.fixes} language={language} /> } : {}),
          ...(inBubble ? { footer: <AdmiralRetryButton questionId={failed[0]!.questionId} language={language} /> } : {}),
          ...(lines && !inBubble ? { after: (
            <AdmiralAskLines
              lines={lines}
              earlier={replaced ? { open: replaced === "quiet", toggle: () => earlier.toggle(group) } : undefined}
              retry={answer !== undefined && lead === undefined}
              onOpen={goTo}
              language={language}
            />
          ) } : {}),
          replaced,
        };
      }
      if (entry?.kind !== "text" || entry.planId || !entry.reportDelegationIds?.length) return undefined;
      const targets = new Map<string, string>();
      for (const key of entry.reportDelegationIds) {
        const taskId = delegationsById.get(key)?.taskId ?? key;
        if (!targets.has(taskId)) targets.set(taskId, key);
      }
      return { footer: (
        <div className="admiral-report-targets">
          {[...targets.values()].map((delegationId) => (
            <AdmiralReportReplyButton
              key={delegationId}
              seq={entry.seq}
              delegationId={delegationId}
              title={titleFor(delegationId, entry.seq)}
              showTitle={targets.size > 1}
              language={language}
            />
          ))}
        </div>
      ) };
    };
  }, [transcript, state?.tasks, delegationsById, language, flow, earlier, goTo, snap.live.answer]);

  const entries = useMemo(() => {
    const out: AgentConversationEntry[] = [];
    let chromeNoteTurn: string | undefined;
    const skipped = new Set(transcript.flatMap((entry) =>
      entry.kind === "result" && entry.undelivered && !entry.undelivered.retrying ? [entry.undelivered.messageSeq] : []));
    const cancellations = new Map<string, { seq: number; sent: boolean }>();
    const bubbles = new Map<number, string>();
    for (const entry of transcript) {
      if (entry.kind !== "message" || entry.planId || entry.reportRef || entry.references?.length || entry.images) continue;
      const target = cancellationTarget(entry.text);
      if (!target) continue;
      const live = delegationsById.get(target.delegationId);
      const title = live && taskTitles.get(live.taskId);
      bubbles.set(entry.seq, t("admiral.conversation.cancelBubble", { title: title || target.alias }));
      cancellations.set(target.delegationId, { seq: entry.seq, sent: !skipped.has(entry.seq) });
    }
    for (const entry of transcript) {
      switch (entry.kind) {
        case "message": {
          const references = toConversationReferences(entry.references);
          const images = entry.images;
          const attachments = images?.attachmentIds.map((id) => images.preview
            ? { preview: { id, url: `${ADMIRAL_API_PATHS.attachment}?${new URLSearchParams({ messageId: images.messageId, attachmentId: id })}` } }
            : { reference: id });
          out.push({
            kind: "message",
            id: `a${entry.seq}`,
            at: entry.at,
            objectiveId: "",
            speaker: humanSpeaker,
            text: bubbles.get(entry.seq) ?? entry.text,
            ...(references ? { references } : {}),
            ...(attachments?.length ? { attachments } : {}),
            ...(skipped.has(entry.seq) ? { deliveryNote: getCommodoreT(language)("commodore.message.skipped") } : {}),
            streaming: false,
          });
          break;
        }
        case "question":
          // 글 없이 묻기만 한 턴은 질문 줄이 그 자리에 홀로 선다.
          if (flow.lines.has(entry.seq)) out.push({
            kind: "note", id: `a${entry.seq}`, at: entry.at, text: entry.question,
            render: <AdmiralAskLines lines={flow.lines.get(entry.seq)!} onOpen={goTo} language={language} />,
          });
          break;
        case "text":
          if (flow.hidden.has(entry.seq) || flow.spent.has(entry.seq) && earlier.folded.has(entry.seq)) break;
          if (entry.text.trim() && !(entry.planId && entry.reportDelegationIds?.length)) {
            const id = `a${entry.seq}`;
            out.push({
              kind: "message",
              id,
              at: entry.at,
              objectiveId: "",
              speaker: admiralSpeaker,
              text: earlier.opened.has(entry.seq) ? strikeFixes(entry.text, flow.replacedBy.get(entry.seq)?.answer?.fixes) : entry.text,
              format: "markdown",
              streaming: false,
            });
          }
          break;
        // 사령관 대화와 같이 일반 도구 호출 행은 숨기고, 플릿 크롬 단절 거절만 턴당 1회 복구 줄로 표시한다.
        case "tool":
          if (entry.ok === false && isChromeContention(entry.error)) {
            out.push({ kind: "note", id: "chrome:" + entry.seq, at: entry.at, text: "",
              render: <ChromeContention code={entry.error} scope="admiral" at={entry.at} language={language} />,
            });
            break;
          }
          if (entry.ok === false && entry.error === CHROME_DISCONNECTED_CODE && chromeNoteTurn !== (entry.turnId ?? `seq:${entry.seq}`)) {
            chromeNoteTurn = entry.turnId ?? `seq:${entry.seq}`;
            out.push({
              kind: "note",
              id: `a${entry.seq}`,
              at: entry.at,
              text: getCommodoreT(language)("commodore.log.chromeDisconnected"),
              render: <FleetChromeRecoveryNote language={language} />,
            });
          }
          break;
        case "delegation": {
          const entryId = `a${entry.seq}`;
          const live = delegationsById.get(entry.delegationId);
          const formattedSummary = formatAdmiralAttentionReason(entry.summary, language) ?? entry.summary;
          out.push({
            kind: "note",
            id: entryId,
            at: entry.at,
            text: `${entry.commodoreAlias} · ${formattedSummary}`,
            render: (
              <AdmiralDelegationEntry
                compact={compact}
                entry={entry}
                sending={sending}
                cancellation={cancellations.get(entry.delegationId)}
                taskTitle={live ? taskTitles.get(live.taskId) : undefined}
                liveDelegation={live}
                recovery={delegationRecoveryStatus(live ?? { id: entry.delegationId }, (id) => delegationsById.get(id))}
                taskforces={state?.taskforces}
                receivedAt={getAdmiralEntryReceivedAt(entryId)}
                language={language}
              />
            ),
          });
          break;
        }
        case "result":
          if (entry.outcome === "error") {
            const reason = formatAdmiralTurnFailure(entry.error, entry.detail, language);
            out.push({
              kind: "note",
              id: `a${entry.seq}`,
              at: entry.at,
              tone: "warn",
              text: entry.undelivered
                ? t(entry.undelivered.retrying ? "admiral.conversation.turnRetrying" : "admiral.conversation.turnSkipped", { reason: reason.replace(/\.$/u, "") })
                : reason,
            });
          } else if (entry.outcome === "cancelled") {
            out.push({
              kind: "note",
              id: `a${entry.seq}`,
              at: entry.at,
              text: t("admiral.conversation.turnCancelled"),
            });
          }
          break;
        case "thinking":
        case "clear":
          break;
      }
    }

    // 새로 읽은 원장에 이미 도착한 보고와 같은 턴의 실시간 글이 겹칠 수 있다.
    const recordedReport = snap.live.reportDelegationIds?.length && snap.live.turnId
      && transcript.some((row) => row.kind === "text" && row.reportDelegationIds?.length && row.turnId === snap.live.turnId);
    // 앞 답의 자리를 이어받을 답은 다 쓴 뒤에 한 번에 바꾼다. 쓰는 동안에는 앞 답을 읽을 수 있다.
    const takesOver = snap.live.answer?.replaces !== undefined && continuesAnswer(transcript, snap.live.answer.replaces);
    if (snap.live.text && !snap.live.planId && !recordedReport && !takesOver) {
      const liveId = LIVE_TEXT_ID;
      out.push({
        kind: "message",
        id: liveId,
        at: null,
        objectiveId: "",
        speaker: admiralSpeaker,
        text: snap.live.text,
        format: "markdown",
        streaming: true,
      });
    }

    return out;
  }, [compact, sending, taskTitles, transcript, snap.live.turnId, snap.live.text, snap.live.planId, snap.live.reportDelegationIds, snap.live.answer, delegationsById, state?.taskforces, humanSpeaker, admiralSpeaker, language, t, flow, earlier.opened, earlier.folded, goTo]);

  const serverPlan = state?.planning ?? null;
  // 입안은 대화 안에서 열지 않는다. 제독이 선 자리의 갑판에서 잇는다.
  const openPlanning = nav?.openPlanning ?? openAdmiralPlanning;
  const handlePlanPick = useCallback(() => {
    void enterAdmiralPlanning().then((entered) => { if (entered && serverPlan) openPlanning(); });
    if (!serverPlan) inputRef.current?.focus({ preventScroll: true });
  }, [inputRef, openPlanning, serverPlan]);

  const referenceHost = useMemo<AgentChatReferenceHost>(() => ({
    open: (id: string) => {
      if (id.startsWith("plugin:") || id.startsWith("file:")) return;
      if (id.startsWith("commodore:")) {
        const commodoreId = id.slice("commodore:".length);
        if (nav?.openCommodore) nav.openCommodore(commodoreId);
        else openCommodoreConversation(commodoreId);
        return;
      }
      if (id.startsWith("taskforce:")) {
        const taskforceId = id.slice("taskforce:".length);
        if (nav?.openTaskforce) nav.openTaskforce(taskforceId);
        else openTaskforce(taskforceId);
        return;
      }
      if (id.startsWith("operation:")) {
        openAdmiralRailOverview(undefined, id.slice("operation:".length));
        nav?.activityPanel?.setOpen(true);
        return;
      }
      if (nav?.openObjective) nav.openObjective(id);
      else openObjectiveDetail({ objectiveId: id });
    },
    mark: (id: string, owner = "") => <ReferenceMark theaterId={owner} objectiveId={id} size={16} />,
    describe: (reference) => ct("commodore.reference.open", { title: reference.label }),
  }), [ct, nav]);

  const slashCommands = useMemo<AdmiralComposerSlashCommands>(() => ({
    chatWidth: true,
    panelOpen: nav?.activityPanel ? nav.activityPanel.open : railVisible,
    onSetPanelOpen: (open) => {
      if (nav?.activityPanel) {
        nav.activityPanel.setOpen(open);
        return;
      }
      setAdmiralRailOpen(open, isDrawerViewport);
    },
    panelCopy: {
      desc: t("admiral.rail.tabsAria"),
      openAction: t("admiral.rail.openToggle"),
      closeAction: t("admiral.rail.closeToggle"),
    },
    // 보내는 동안에는 지우기 단추처럼 막는다.
    ...(sending ? {} : { onSelectClear: () => void clearAdmiralTranscript() }),
  }), [sending, nav?.activityPanel, railVisible, isDrawerViewport, t]);

  const sendOpenUI = useCallback((text: string) => {
    void sendAdmiralMessage(text, language);
  }, [language]);

  const draftOpenUI = useCallback((text: string) => {
    fillAdmiralComposerDraft(text);
  }, []);

  const promptDialog = useRef<HTMLDialogElement>(null);
  const [choice, setChoice] = useState<{ draft: typeof draft; prompt: string } | null>(null);
  const pendingPrompt = choice?.draft === draft ? choice.prompt : null;
  useEffect(() => {
    if (pendingPrompt && !sending) promptDialog.current?.showModal();
    else setChoice(null);
  }, [pendingPrompt, sending]);

  const applyPrompt = useCallback((prompt: string, prepend: boolean) => {
    const current = draft.read();
    if (current.sending || draft !== readAdmiralDraft()) return;
    promptDialog.current?.close();
    draft.set(prepend
      ? { text: prompt.trimEnd() + "\n" + current.text, references: current.references }
      : { text: prompt, references: [] });
    draft.attachments.clearNotice();
    inputRef.current?.focus({ preventScroll: true });
  }, [draft, inputRef]);

  const handleSelectWelcomePrompt = useCallback(async (prompt: string) => {
    if (sending) return;
    // 조합 중에는 화면의 마지막 글자가 아직 초안에 없을 수 있다.
    await draft.compositionSettled();
    if (!inputRef.current || draft !== readAdmiralDraft() || draft.read().sending) return;
    inputRef.current.flush();
    const safeText = prompt.replaceAll(CONVERSATION_REFERENCE_MARK, "");
    if (draft.read().text.length > 0) setChoice({ draft, prompt: safeText });
    else applyPrompt(safeText, false);
  }, [applyPrompt, draft, inputRef, sending]);

  let referenceIndex = 0;
  const preview = pendingPrompt ? draftValue.text.replaceAll(CONVERSATION_REFERENCE_MARK,
    () => draftValue.references[referenceIndex++]?.title ?? "") : "";

  const starState = state?.star.state ?? "idle";
  const starAttentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";

  const handleOpenRecallObjective = useCallback((objectiveId: string, commodoreId?: string) => {
    if (nav?.openObjective) {
      nav.openObjective(objectiveId, commodoreId ?? null);
    } else {
      openObjectiveDetail({ objectiveId, ...(commodoreId ? { commodoreId } : {}) });
    }
  }, [nav]);

  const pendingApprovals = state?.approvals ?? [];

  const planResumeNode = serverPlan !== null ? (
    <button
      type="button"
      className="admiral-plan-resume"
      data-testid="admiral-plan-resume-btn"
      onClick={handlePlanPick}
    >
      {serverPlan.name ? <strong>〈{serverPlan.name}〉</strong> : null}
      <span>{t(compact && serverPlan.proposal?.options.length ? "admiral.plan.answer" : "admiral.plan.resume")}</span>
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  ) : null;

  const composerNode = (
    <footer ref={dockRef} className="objectives-commodore-foot">
      <AdmiralComposerNotices language={language} />
      {snap.lastRecall ? (
        <AdmiralRecallResultBanner
          notice={snap.lastRecall}
          language={language}
          onOpenObjective={handleOpenRecallObjective}
        />
      ) : null}
      {pendingApprovals.length > 0 ? (
        compact ? <MobileApprovalBar approvals={pendingApprovals} language={language} cardsRef={approvalCardsRef} dockRef={dockRef} />
          : <AdmiralApprovalDeck approvals={pendingApprovals} language={language} />
      ) : null}
      {/* 선택지는 입력창과 한 몸으로 붙으므로 표시는 그 위에 둔다. */}
      {planResumeNode}
      {decisionShell && decisionDock ? (
        <div
          className="commodore-decision-shell"
          role="region"
          aria-label={ct("commodore.decision.region")}
          data-testid="admiral-decision-shell"
        >
          {decisionDock.card}
          {decisionDock.line}
        </div>
      ) : null}
      <AdmiralComposer
        hidden={composerOnly && decisionShell && decisionDock?.expandedAskKey != null}
        compact={compact}
        composer={composer}
        language={language}
        slashCommands={composerOnly ? undefined : slashCommands}
        onSent={onSent}
        actions={composerOnly || compact ? undefined : (
          <>
            <AdmiralClearButton
              language={language}
              disabled={snap.transcript.length === 0 || sending}
              onClear={clearAdmiralTranscript}
            />
            <CommodoreChatWidthButton t={ct} variant="composer" />
          </>
        )}
        onPlanPick={handlePlanPick}
        onPlanSend={openPlanning}
        ringHost={composerOnly ? ringHost : null}
      />
    </footer>
  );

  return (
    <div
      className="objectives-commodore-conversation admiral-conversation-shell"
      style={admiralAccent}
      data-chat-width={chatWidth}
      data-compact={compact || undefined}
      data-testid="admiral-shell"
    >
      {pendingPrompt && !sending ? (
        <dialog className="admiral-prompt-dialog" ref={promptDialog} aria-label={t("admiral.welcome.choose")} onClose={() => setChoice(null)}>
          <header>
            <strong>{t("admiral.welcome.choose")}</strong>
            <button type="button" onClick={() => promptDialog.current?.close()}>{t("admiral.welcome.cancel")}</button>
          </header>
          <div>{t("admiral.welcome.draft")}</div>
          <p>{preview}</p>
          <div>{t("admiral.welcome.example")}</div>
          <p>{pendingPrompt}</p>
          <button type="button" className="admiral-prompt-insert" onClick={() => applyPrompt(pendingPrompt, true)}>{t("admiral.welcome.prepend")}</button>
          <button type="button" onClick={() => applyPrompt(pendingPrompt, false)}>{t("admiral.welcome.replace")}</button>
        </dialog>
      ) : null}
      <div className="objectives-commodore-conversation-stage" data-testid="admiral-conversation">
        <div className="objectives-commodore-conversation-chat">
          <div ref={logRef} className="objectives-commodore-conversation-log" onClick={onLinkClick}>
            <OpenUIEntityAvatarContext.Provider value={renderAdmiralOpenUIEntityAvatar}>
            {Conversation ? (
              <Conversation
                inheritAccent
                entries={entries}
                messageContent={reportContent}
                reveal={reveal}
                participants={participants}
                speakerMarks={false}
                speakerNames={false}
                working={working}
                language={language}
                loading={!snap.transcriptLoaded}
                empty={(
                  <AdmiralWelcomeHero
                    language={language}
                    starState={starState}
                    attentionTone={starAttentionTone}
                    onSelectPrompt={handleSelectWelcomePrompt}
                  />
                )}
                older={snap.hasMoreTranscript ? {
                  label: t("admiral.conversation.loadOlder"),
                  loading: snap.loadingOlder,
                  load: () => { void loadOlderAdmiralTranscript(); },
                } : null}
                onOpenReportObjective={(objectiveId, commodoreId) => {
                  if (nav?.openObjective) {
                    nav.openObjective(objectiveId, commodoreId ?? null);
                  } else {
                    openObjectiveDetail({ objectiveId, ...(commodoreId ? { commodoreId } : {}) });
                  }
                }}
                openUIOpen={openUIOpen}
                references={referenceHost}
                cards={compact && pendingApprovals.length > 0 ? (
                  <div ref={approvalCardsRef} className="admiral-mobile-approval-flow">
                    <AdmiralApprovalDeck approvals={pendingApprovals} language={language} />
                  </div>
                ) : null}
                onOpenUISend={sendOpenUI}
                onOpenUIDraft={draftOpenUI}
                decision={decisionDock}
                decisionInComposer={decisionShell}
                composer={composerNode}
                inlineWorking="persistent"
                workingCapsule="commodore"
                composerTopEntries={!compact}
              />
            ) : (
              composerNode
            )}
            </OpenUIEntityAvatarContext.Provider>
          </div>
          {linkOpen.card}
        </div>
      </div>
    </div>
  );
}
