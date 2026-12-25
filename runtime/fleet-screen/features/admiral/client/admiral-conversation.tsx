import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_DEFAULT_COORDINATES,
  DELEGATION_FIELD_KEYS,
  delegationFieldTitle,
  type AdmiralApproval,
  type AdmiralCommandMode,
  type AdmiralDelegation,
  type AdmiralDelegationStatus,
  type AdmiralPlan,
  type AdmiralPlanEdit,
  type AdmiralPlanOption,
  type AdmiralPlanShip,
  type AdmiralTask,
  type AdmiralTaskforceSummary,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey, mongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type { AgentEffort } from "@fleet-console/protocol/features/models/shared/models";
import type { CommodoreMessageReference } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CONVERSATION_REFERENCE_MARK, referencePlainText, type ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { AgentChatReferenceHost, AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { createChatLinkInterceptor, useLinkOpenChoice } from "../../execution/client/agent/link-open.js";
import { OpenUIEntityAvatarContext } from "../../execution/client/agent/openui-boundary.js";
import { ComposerAttachmentMenu } from "../../commodore/client/composer-attachment-menu.js";
import { useComposerAttachmentSnapshot } from "../../execution/client/composer-primitives/attachment-input.js";
import { isComposerAttachmentCandidate } from "../../execution/client/composer-primitives/attachments.js";
import { ComposerAttachmentTray, ComposerNotice, ComposerSendButton } from "../../execution/client/composer-primitives/attachment-surface.js";
import { composerAttachmentNoticeText, composerT } from "../../execution/client/composer-primitives/messages.js";
import { CaptionTipHost } from "../../workspace/client/components/caption-actions.js";
import { focusComposerDomElement, useRegisterStageComposer } from "../../workspace/client/conversation/conversation-composer-focus.js";
import { ConversationDockHost, useConversationDockHeight } from "../../workspace/client/conversation/conversation-dock-height.js";
import { useAvatarToneOf } from "../../workspace/client/avatar-accent.js";
import { admiralSummaryLine } from "./admiral-summary-line.js";
import { resolveMongleLook, useAvatarBook } from "../../workspace/client/avatar-events.js";
import { useCommodoreEffectiveHats } from "../../the-world/client/world-store.js";
import { ChatInlineHeaderItem, ChatInlineHeaderRow, type ChatInlineHeaderStateTone } from "../../execution/client/agent/chat/group/chat-inline-header.js";
import { CHROME_DISCONNECTED_CODE } from "../../browser/client/fleet-chrome-recovery.js";
import { FleetChromeRecoveryNote } from "../../browser/client/fleet-chrome-recovery-note.js";
import { CommodoreChatWidthButton, useCommodoreChatWidth } from "../../commodore/client/commodore-chat-width.js";
import {
  CommodoreReferenceInput,
  canAppendReferences,
  EMPTY_REFERENCE_VALUE,
  outgoingReference,
  ReferenceMark,
  type CommodoreReferenceInputHandle,
  type CommodoreReferenceValue,
  type SlashCommandOverrides,
} from "../../commodore/client/commodore-reference-input.js";
import { commodoreConversationRenderer } from "../../commodore/client/commodore-state.js";
import { useAdmiralDrawerMode } from "./admiral-panel-layout.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { requestCommodoreCreate } from "../../commodore/client/commodore-create-modal.js";
import { openTaskforce } from "../../commodore/client/taskforce/taskforce.js";
import { openCommandBoard, setCommandBoardSelectedCardId } from "../../workspace/client/command-board/command-board-store.js";
import { findAnyObjective } from "../../objectives/client/objectives-state.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { admiralAccent } from "./admiral-accent.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import { useAdmiralModelRoster } from "./admiral-context-rail.js";
import { useAdmiralDraft } from "./admiral-draft.js";
import { useAdmiralOperationMentions } from "./admiral-operation-mentions.js";
import { useAdmiralDecisionDock, type AdmiralDirectAsks } from "./admiral-decision-dock.js";
import { AdmiralWelcomeHero } from "./admiral-welcome.js";
import { admiralStageComponent, LazyAdmiralComposerRing } from "./admiral-stage-lazy.js";
import type { AdmiralComposerRingHandle, StageCrewInfo, StageSpeechBubble, StageWaitingStatus } from "./stage/index.js";
import {
  ADMIRAL_CONNECTION_CHANGED,
  clearAdmiralLastRecall,
  clearAdmiralPendingDraft,
  clearAdmiralPlanStageError,
  clearAdmiralTranscript,
  closeAdmiralPlan,
  decideAdmiralApproval,
  editAdmiralPlan,
  enterAdmiralPlanning,
  fillAdmiralComposerDraft,
  focusAdmiralAsk,
  focusAdmiralComposer,
  getAdmiralEntryReceivedAt,
  isAdmiralRailVisible,
  launchAdmiralPlan,
  leaveAdmiralPlanStage,
  loadAdmiralState,
  loadAdmiralTranscript,
  loadOlderAdmiralTranscript,
  openAdmiralDelegationInRail,
  openAdmiralRailOverview,
  sendAdmiralMessage,
  setAdmiralCommandMode,
  setAdmiralComposing,
  setAdmiralCoordinates,
  setAdmiralError,
  setAdmiralRailOpen,
  stopAdmiralTurn,
  undoAdmiralPlan,
  useAdmiralSnapshot,
  type AdmiralRecallNotice,
} from "./admiral-state.js";
import { formatAdmiralAttentionReason, formatAdmiralTurnFailure, getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import { delegationObjectives, delegationRecoveryStatus, renderAdmiralOpenUIEntityAvatar, useAdmiralOpenUIPort, type NormalizedDelegationObjective } from "./openui-ports.js";

export interface AdmiralConversationBodyProps {
  readonly quickAnswersWhenExpanded?: boolean;
  /** 사람이 직접 시킨 일의 질문도 같은 자리에서 답하게 할 때만 넘긴다. */
  readonly directAsks?: AdmiralDirectAsks | undefined;
  readonly language: AdmiralLanguage;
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

function AdmiralDelegationEntry({
  entry,
  liveDelegation,
  recovery,
  taskforces,
  receivedAt,
  language,
}: {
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
  const rawSummary = excluded
    ? ""
    : recovery
      ? ""
      : admiralSummaryLine(liveDelegation?.attentionReason, language)
        || admiralSummaryLine(liveDelegation?.summary, language)
        || admiralSummaryLine(entry.summary, language);
  const summaryText = rawSummary && rawSummary !== stateInfo.label ? rawSummary : "";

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
        {summaryText ? (
          <span className="admiral-delegation-strip-summary">{summaryText}</span>
        ) : null}
      </div>
      <div className="admiral-delegation-actions">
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
                : t("admiral.rail.action.openCommodore")}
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

/** 보내지 못한 글을 그사이 쓴 글 앞에 되돌린다. 겹치거나 한도를 넘는 멘션은 이름만 글로 남긴다. */
function prependUnsent(unsent: CommodoreReferenceValue, rest: CommodoreReferenceValue): CommodoreReferenceValue {
  if (!rest.text.trim()) return { text: unsent.text, references: unsent.references };
  const references = [...unsent.references];
  let index = 0;
  const text = rest.text.replaceAll(CONVERSATION_REFERENCE_MARK, () => {
    const reference = rest.references[index++];
    if (!reference) return "";
    if (!canAppendReferences([...references, reference])) return reference.title;
    references.push(reference);
    return CONVERSATION_REFERENCE_MARK;
  });
  return { text: `${unsent.text}\n${text}`, references };
}

/** 등장 연출은 무대가 뜰 때 정하고, 떠 있는 동안에는 바꾸지 않는다. 도중에 바뀌면 연출이 끊긴 채 멈춘다. */
function PlanStage({ fresh, ...stage }: Omit<ComponentProps<ReturnType<typeof admiralStageComponent>>, "skipEntry"> & { readonly fresh: boolean }) {
  const [skipEntry] = useState(!fresh);
  const [Stage] = useState(admiralStageComponent);
  return (
    <Suspense fallback={null}>
      <Stage {...stage} skipEntry={skipEntry} />
    </Suspense>
  );
}

/**
 * 제독 대화 본문 — 사령관 `CommodoreChatPane`과 동일한 `AgentConversation`(`commodoreConversationRenderer()`)·
 * `.objectives-commodore-conversation`·`useCommodoreChatWidth()`·`CommodoreChatWidthButton`·
 * 공용 슬래시 덱 입력(`CommodoreReferenceInput`)·컴포저 프리미티브(`ComposerSendButton`, `useConversationDockHeight`)를 공유한다.
 */
export function AdmiralConversationBody({ language, quickAnswersWhenExpanded, directAsks }: AdmiralConversationBodyProps) {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const compT = composerT(language);
  const snap = useAdmiralSnapshot();
  const roster = useAdmiralModelRoster();
  const { isDrawer: isDrawerViewport } = useAdmiralDrawerMode();
  const railVisible = isAdmiralRailVisible(snap, isDrawerViewport);
  const chatWidth = useCommodoreChatWidth();
  const Conversation = commodoreConversationRenderer();
  const { draft, value: draftValue } = useAdmiralDraft();
  const sending = snap.sending || draftValue.sending;
  const attachments = useComposerAttachmentSnapshot(draft.attachments);
  const notice = composerAttachmentNoticeText(attachments.notice, compT);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const addFiles = (files: readonly File[]) => {
    // 보내는 동안 붙인 파일은 다음 말의 첨부로 남는다.
    draft.attachments.add(files, (file) => file.name.trim() ? file.name : compT("composer.attach.pasted"));
  };
  const operations = useAdmiralOperationMentions(language);
  const inputRef = useRef<CommodoreReferenceInputHandle | null>(null);
  // 입력칸은 대화와 무대 사이를 옮길 때 새로 만들어진다. 쓰던 중이었으면 초점도 옮겨, 그때 친 글자를 잃지 않는다.
  const inputElementRef = useRef<HTMLElement | null>(null);
  const carryInputFocusRef = useRef(false);
  const composingRef = useRef(false);
  const compositionWaitersRef = useRef(new Set<() => void>());
  const endComposition = useCallback(() => {
    composingRef.current = false;
    for (const resolve of compositionWaitersRef.current) resolve();
    compositionWaitersRef.current.clear();
  }, []);
  /** 한글을 조합하는 중에 입력칸의 글을 바꾸면 조합하던 글자가 빠지거나 겹친다. 이어지는 조합까지 끝나기를 기다린다. */
  const compositionSettled = useCallback(async () => {
    while (composingRef.current) {
      await new Promise<void>((resolve) => { compositionWaitersRef.current.add(resolve); });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }, []);
  const attachInput = useCallback((handle: CommodoreReferenceInputHandle | null) => {
    inputRef.current = handle;
    if (!handle) {
      // 조합하던 입력칸이 사라지면 끝났다는 알림이 오지 않는다.
      endComposition();
      carryInputFocusRef.current = inputElementRef.current !== null && inputElementRef.current === document.activeElement;
      inputElementRef.current = null;
      return;
    }
    inputElementRef.current = handle.getElement();
    const free = document.activeElement === null || document.activeElement === document.body;
    if (carryInputFocusRef.current && free) handle.focus({ preventScroll: true });
    carryInputFocusRef.current = false;
  }, [endComposition]);
  const dockRef = useRef<HTMLElement | null>(null);
  const chatCapsuleRef = useRef<HTMLDivElement | null>(null);
  const chatRingRef = useRef<AdmiralComposerRingHandle | null>(null);
  const modeBarRef = useRef<HTMLDivElement | null>(null);
  const [launchingPlan, setLaunchingPlan] = useState<AdmiralPlan | null>(null);
  const [previewShips, setPreviewShips] = useState<readonly AdmiralPlanShip[] | null>(null);
  const [ringPulseKey, setRingPulseKey] = useState(0);
  const [ringPulseSend, setRingPulseSend] = useState(0);
  const [waitingClock, setWaitingClock] = useState(0);
  const prevDelegationCountRef = useRef(0);
  useConversationDockHeight(dockRef);

  useEffect(() => {
    if (!snap.installed) return;
    void loadAdmiralState(language);
    void loadAdmiralTranscript();
  }, [language, snap.installed]);

  useEffect(() => {
    if (snap.focusComposerNonce > 0) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [snap.focusComposerNonce]);

  useEffect(() => {
    const pending = snap.pendingDraft;
    if (!pending) return;
    const safeText = pending.text.replaceAll(CONVERSATION_REFERENCE_MARK, "");
    const prev = draft.read();
    draft.set({
      text: prev.text.trim() ? `${prev.text}\n${safeText}` : safeText,
      references: prev.references,
    });
    clearAdmiralPendingDraft(pending.nonce);
    inputRef.current?.focus({ preventScroll: true });
  }, [draft, snap.pendingDraft]);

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
  const linkOpen = useLinkOpenChoice({ commodoreId: "", language });
  const onLinkClick = useMemo(
    () => createChatLinkInterceptor(linkOpen.choose, () => false),
    [linkOpen.choose],
  );
  const nav = useAdmiralNavigation();
  const stageHost = useContext(ConversationDockHost);
  const avatarBook = useAvatarBook();
  const stageCommodoreIds = useMemo(
    () => (state?.commodores ?? []).map((c) => c.commodoreId),
    [state?.commodores],
  );
  const stageCommodoreHats = useCommodoreEffectiveHats(stageCommodoreIds);
  const stageCrew = useMemo(() => {
    const list: StageCrewInfo[] = [];
    for (const c of state?.commodores ?? []) {
      const look = resolveMongleLook(avatarBook, commodoreAvatarKey(c.commodoreId));
      list.push({
        id: c.commodoreId,
        kind: "commodore",
        name: c.alias || c.label,
        base: look.base,
        tone: look.tone ?? mongleBase(look.base).tone,
        hat: stageCommodoreHats[c.commodoreId] ?? null,
      });
    }
    for (const tf of state?.taskforces ?? []) {
      const leadId = tf.members[0]?.commodoreId;
      const key = leadId ? commodoreAvatarKey(leadId) : `theater:taskforce:${tf.taskforceId}`;
      const look = resolveMongleLook(avatarBook, key);
      list.push({
        id: tf.taskforceId,
        kind: "taskforce",
        name: tf.name,
        base: look.base,
        tone: look.tone ?? mongleBase(look.base).tone,
      });
    }
    return { list, byId: new Map(list.map((c) => [c.id, c] as const)) };
  }, [avatarBook, stageCommodoreHats, state?.commodores, state?.taskforces]);
  const openUIOpen = useAdmiralOpenUIPort(language, nav);
  const decisionDock = useAdmiralDecisionDock({
    delegations,
    loaded: snap.loaded,
    directAsks,
    language,
    requestedAsk: snap.requestedAsk,
    quickAnswersWhenExpanded,
    onEnded: (message) => setAdmiralError(message),
  });
  const decisionShell = Conversation !== undefined && Conversation !== null;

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

  const entries = useMemo(() => {
    const out: AgentConversationEntry[] = [];
    let chromeNoteTurn: string | undefined;
    const skipped = new Set(snap.transcript.flatMap((entry) =>
      entry.kind === "result" && entry.undelivered && !entry.undelivered.retrying ? [entry.undelivered.messageSeq] : []));
    for (const entry of snap.transcript) {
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
            text: entry.text,
            ...(references ? { references } : {}),
            ...(attachments?.length ? { attachments } : {}),
            ...(skipped.has(entry.seq) ? { deliveryNote: getCommodoreT(language)("commodore.message.skipped") } : {}),
            streaming: false,
          });
          break;
        }
        case "text":
          if (entry.text.trim() && !entry.reportDelegationIds?.length) {
            const id = `a${entry.seq}`;
            out.push({
              kind: "message",
              id,
              at: entry.at,
              objectiveId: "",
              speaker: admiralSpeaker,
              text: entry.text,
              format: "markdown",
              streaming: false,
            });
          }
          break;
        // 사령관 대화와 같이 일반 도구 호출 행은 숨기고, 플릿 크롬 단절 거절만 턴당 1회 복구 줄로 표시한다.
        case "tool":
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
          const formattedSummary = formatAdmiralAttentionReason(entry.summary, language) ?? entry.summary;
          out.push({
            kind: "note",
            id: entryId,
            at: entry.at,
            text: `${entry.commodoreAlias} · ${formattedSummary}`,
            render: (
              <AdmiralDelegationEntry
                entry={entry}
                liveDelegation={delegationsById.get(entry.delegationId)}
                recovery={delegationRecoveryStatus(delegationsById.get(entry.delegationId) ?? { id: entry.delegationId }, (id) => delegationsById.get(id))}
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

    if (snap.live.text && !snap.live.reportDelegationIds?.length && !snap.live.planId) {
      const liveId = "admiral:live:text";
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
  }, [snap.transcript, snap.live.text, snap.live.planId, snap.live.reportDelegationIds, delegationsById, state?.taskforces, humanSpeaker, admiralSpeaker, language, t]);

  const canOpenInlineStage = !nav?.openPlanning;
  const serverPlan = state?.planning ?? null;
  const activePlan = canOpenInlineStage ? (launchingPlan ?? (snap.planStage !== null ? serverPlan : null)) : null;

  const planStageShown = activePlan !== null;
  const onPlanStage = nav?.onPlanStage;
  useLayoutEffect(() => {
    onPlanStage?.(planStageShown);
    return () => { if (planStageShown) onPlanStage?.(false); };
  }, [onPlanStage, planStageShown]);

  // 대화창을 닫으면 무대에서도 나온다. 다시 열었을 때 대화부터 보인다.
  useEffect(() => canOpenInlineStage ? leaveAdmiralPlanStage : undefined, [canOpenInlineStage]);

  // 전권 위임이 켜져 있는 동안에는 입안을 골랐어도 전권 위임으로 보인다.
  const uiMode: "ask" | "full" | "plan" = useMemo(() => {
    if (activePlan !== null) return "plan";
    if (state?.command === "full") return "full";
    return canOpenInlineStage && snap.composing === "plan" ? "plan" : "ask";
  }, [activePlan, canOpenInlineStage, snap.composing, state?.command]);

  const handleSelectMode = useCallback((nextMode: "ask" | "full" | "plan") => {
    if (nextMode === "plan") {
      if (nav?.openPlanning) {
        nav.openPlanning();
        return;
      }
      void enterAdmiralPlanning();
      if (!serverPlan) inputRef.current?.focus({ preventScroll: true });
      return;
    }
    setAdmiralComposing("chat");
    const targetCommand: AdmiralCommandMode = nextMode;
    if ((state?.command ?? "ask") !== targetCommand) {
      void setAdmiralCommandMode(targetCommand);
    }
    inputRef.current?.focus({ preventScroll: true });
  }, [nav, serverPlan, state?.command]);

  const handleModeKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const modes: readonly ("ask" | "full" | "plan")[] = ["ask", "full", "plan"];
    const buttons = [...(modeBarRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    const focused = buttons.indexOf(event.target as HTMLButtonElement);
    const from = focused < 0 ? modes.indexOf(uiMode) : focused;
    // 화살표는 초점만 옮긴다. 지나가기만 해도 전권 위임이 켜지면 승인 없이 일이 나간다. 고르는 것은 Enter나 스페이스다.
    buttons[(from + delta + modes.length) % modes.length]?.focus();
  }, [uiMode]);

  const handleSend = useCallback(async () => {
    const value = draft.read();
    const text = value.text.trim();
    const sent = draft.attachments.read();
    if (!text || sending || value.sending || sent.uploading) return;
    // 화면 표시(uiMode)로 정하지 않는다. 전권 위임을 끄는 요청이 도는 동안에는 입안을 골랐어도 전권 위임으로 보이고, 그때 보통 말로 나가면 승인 없이 일이 시작된다.
    const sendAsPlan = canOpenInlineStage && (activePlan !== null || snap.composing === "plan");
    if (sendAsPlan) {
      setRingPulseSend((n) => n + 1);
      setPreviewShips(null);
    } else {
      chatRingRef.current?.pulseSend();
    }
    // 보내는 동안에도 이어서 쓸 수 있게 먼저 비운다. 못 보내면 그사이 쓴 글 앞에 되돌린다.
    draft.set(EMPTY_REFERENCE_VALUE);
    // 초점은 지금만 돌려놓는다. 답을 기다리는 동안 월드나 카드를 눌렀으면 뺏지 않는다.
    inputRef.current?.focus({ preventScroll: true });
    const ok = await sendAdmiralMessage(text, language, {
      references: value.references.map(outgoingReference),
      attachmentIds: sent.items.flatMap((item) => item.id === null ? [] : [item.id]),
      ...(sendAsPlan ? { plan: true } : {}),
    });
    if (ok) {
      draft.attachments.releaseSent(sent.items.map((item) => item.key));
    } else {
      await compositionSettled();
      draft.set(prependUnsent(value, draft.read()));
    }
  }, [activePlan, canOpenInlineStage, compositionSettled, draft, language, sending, snap.composing]);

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

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !composingRef.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) void handleSend();
    }
  }, [handleSend]);

  const coords = state?.coordinates ?? state?.defaults ?? ADMIRAL_DEFAULT_COORDINATES;
  const slashOverrides = useMemo<SlashCommandOverrides>(() => ({
    roster,
    currentModelId: coords.model,
    currentEffort: coords.effort,
    onSelectModel: (model) => {
      void setAdmiralCoordinates({
        model,
        effort: coords.effort,
        ...(coords.speed ? { speed: coords.speed } : {}),
      });
    },
    onSelectEffort: (effort) => {
      void setAdmiralCoordinates({
        model: coords.model,
        effort: effort as AgentEffort,
        ...(coords.speed ? { speed: coords.speed } : {}),
      });
    },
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
  }), [sending, roster, coords.model, coords.effort, coords.speed, nav?.activityPanel, railVisible, isDrawerViewport, t]);

  const sendOpenUI = useCallback((text: string) => {
    void sendAdmiralMessage(text, language);
  }, [language]);

  const draftOpenUI = useCallback((text: string) => {
    fillAdmiralComposerDraft(text);
  }, []);

  const handleSelectWelcomePrompt = useCallback((prompt: string) => {
    if (sending) return;
    const safeText = prompt.replaceAll(CONVERSATION_REFERENCE_MARK, "");
    draft.set({ text: safeText, references: [] });
    if (attachments.notice) draft.attachments.clearNotice();
    inputRef.current?.focus({ preventScroll: true });
  }, [attachments.notice, draft, sending]);

  const starState = state?.star.state ?? "idle";
  const starAttentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";

  const armed = draftValue.text.trim().length > 0 && !sending && !attachments.uploading;
  const stopMode = isTurning && !draftValue.text.trim() && !attachments.items.length && !sending;

  // 입안 무대의 응답 대기 경과 시간(1분 넘게 늦어지면 안내 문구를 바꾼다).
  const activePlanId = activePlan?.id ?? null;
  const pendingConsults = useMemo(
    () => (activePlan ? activePlan.consults.filter((c) => c.status === "pending") : []),
    [activePlan],
  );
  const stageNeedsWaitClock = Boolean(
    activePlan
    && !launchingPlan
    && (snap.planWaitingSince !== null || isTurning || pendingConsults.length > 0),
  );
  const stageWaitStartRef = useRef<number | null>(null);
  useEffect(() => {
    if (!stageNeedsWaitClock) {
      stageWaitStartRef.current = null;
      return;
    }
    if (snap.planWaitingSince !== null) {
      stageWaitStartRef.current = snap.planWaitingSince;
    } else if (stageWaitStartRef.current === null) {
      stageWaitStartRef.current = Date.now();
    }
    setWaitingClock(Date.now());
    const id = window.setInterval(() => setWaitingClock(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, [snap.planWaitingSince, stageNeedsWaitClock]);

  // 입안 무대의 대화·실시간 말·오류·기다림 상태 계산
  const stageDialog = useMemo(() => {
    if (!activePlan) {
      return {
        lastUserText: null as string | null,
        talkCount: 0,
        admiralSpeech: null as StageSpeechBubble | null,
        errorMessage: null as string | null,
        waiting: null as StageWaitingStatus | null,
      };
    }
    let lastMsg: Extract<AdmiralTranscriptEntry, { readonly kind: "message" }> | null = null;
    let lastText: Extract<AdmiralTranscriptEntry, { readonly kind: "text" }> | null = null;
    let lastErr: Extract<AdmiralTranscriptEntry, { readonly kind: "result" }> | null = null;
    let planMsgCount = 0;
    for (const entry of snap.transcript) {
      if (entry.kind === "message" && entry.planId === activePlan.id) {
        lastMsg = entry;
        planMsgCount += 1;
      } else if (entry.kind === "text" && entry.planId === activePlan.id && !entry.reportDelegationIds?.length && entry.text.trim()) {
        lastText = entry;
      } else if (entry.kind === "result" && entry.outcome === "error") {
        lastErr = entry;
      }
    }

    const liveForPlan = snap.live.text && snap.live.planId === activePlan.id && !snap.live.reportDelegationIds?.length;
    let admiralSpeech: StageSpeechBubble | null = null;
    if (liveForPlan) {
      admiralSpeech = { text: snap.live.text, streaming: true };
    } else if (lastText && (!lastMsg || lastText.seq > lastMsg.seq || (!isTurning && !sending && snap.planWaitingSince === null))) {
      admiralSpeech = { text: lastText.text, streaming: false };
    }

    let errorMessage: string | null = null;
    if (snap.planStageError) {
      if (snap.planStageError === "plan_changed") errorMessage = t("admiral.plan.error.plan_changed");
      else if (snap.planStageError === "proposal_expired") errorMessage = t("admiral.plan.error.proposal_expired");
      else if (snap.planStageError === "plan_empty") errorMessage = t("admiral.plan.error.plan_empty");
      else if (snap.planStageError === "nothing_to_undo") errorMessage = t("admiral.plan.error.nothing_to_undo");
      else errorMessage = formatAdmiralTurnFailure(snap.planStageError, undefined, language);
    } else if (
      !liveForPlan
      && !isTurning
      && lastErr
      && lastMsg
      && lastErr.seq > lastMsg.seq
      && (!lastText || lastErr.seq > lastText.seq)
    ) {
      errorMessage = formatAdmiralTurnFailure(lastErr.error, lastErr.detail, language);
    }

    let waiting: StageWaitingStatus | null = null;
    if (!launchingPlan && !errorMessage) {
      const waitSince = snap.planWaitingSince ?? stageWaitStartRef.current ?? waitingClock;
      const slow = waitSince > 0 && waitingClock - waitSince >= 60_000;
      if (pendingConsults.length > 0) {
        const consultingIds = pendingConsults.map((c) => c.commodoreId);
        const names = consultingIds
          .map((id) => stageCrew.byId.get(id)?.name ?? id)
          .join(", ");
        waiting = {
          kind: slow ? "slow" : "consulting",
          detail: language === "ko"
            ? `${names} 사령관에게 방법과 확인 시점을 묻고 있어요`
            : `Checking approach and milestones with ${names}`,
          consultingIds,
        };
      } else if (
        !liveForPlan
        && (isTurning || sending || snap.planWaitingSince !== null)
      ) {
        waiting = { kind: slow ? "slow" : "thinking" };
      }
    }

    // 턴이 끝났는데 말도 배도 없으면 무한 기다림 대신 다시 이어 갈 안내를 띄운다.
    if (!admiralSpeech && !waiting && !errorMessage && activePlan.ships.length === 0 && stageCrew.list.length > 0) {
      admiralSpeech = { text: t("admiral.plan.emptyTurnRetry"), streaming: false };
    }

    const formattedLastMsg = lastMsg
      ? referencePlainText(lastMsg.text, toConversationReferences(lastMsg.references))
      : null;

    return {
      // 시안처럼 제독·사령관 응답이 나오면 방금 한 말 칩은 내려 사령관 말풍선을 가리지 않는다.
      lastUserText: waiting ? formattedLastMsg : null,
      talkCount: Math.max(0, planMsgCount - 1),
      admiralSpeech,
      errorMessage,
      waiting,
    };
  }, [
    activePlan,
    isTurning,
    language,
    launchingPlan,
    pendingConsults,
    snap.live.planId,
    snap.live.reportDelegationIds,
    snap.live.text,
    snap.planStageError,
    snap.planWaitingSince,
    sending,
    snap.transcript,
    stageCrew.byId,
    stageCrew.list.length,
    t,
    waitingClock,
  ]);

  // 입안이 바뀌면 고스트 미리보기 초기화
  useEffect(() => {
    setPreviewShips(null);
  }, [activePlanId, activePlan?.rev]);

  const handleStageSelectOption = useCallback((proposalId: string, option: AdmiralPlanOption) => {
    if (!activePlan) return;
    setPreviewShips(null);
    setRingPulseSend((n) => n + 1);
    void editAdmiralPlan(activePlan.id, activePlan.rev, {
      op: "option",
      proposalId,
      optionId: option.id,
    });
    // 키보드로 답 단추를 고른 뒤 제안이 사라져 초점이 body로 빠지지 않도록 입력창으로 옮긴다.
    inputRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
  }, [activePlan]);

  const handleStageEdit = useCallback((edit: AdmiralPlanEdit) => {
    if (!activePlan) return;
    setPreviewShips(null);
    void editAdmiralPlan(activePlan.id, activePlan.rev, edit);
  }, [activePlan]);

  const handleStageUndo = useCallback((moveId?: string) => {
    if (!activePlan) return;
    setPreviewShips(null);
    void undoAdmiralPlan(activePlan.id, moveId);
  }, [activePlan]);

  const handleStageLaunch = useCallback(async (): Promise<boolean> => {
    if (!activePlan || activePlan.ships.length === 0) return false;
    const planSnapshot = activePlan;
    // 서버가 응답 전에 op:"plan", plan:null 을 먼저 방송하므로 요청 직전에 편성을 잡아 깜빡임을 막는다.
    setLaunchingPlan(planSnapshot);
    const res = await launchAdmiralPlan(planSnapshot.id, planSnapshot.rev);
    if (!res.ok) {
      setLaunchingPlan(null);
      return false;
    }
    return true;
  }, [activePlan]);

  const handleStageLaunchComplete = useCallback(() => {
    setLaunchingPlan(null);
    setPreviewShips(null);
    focusAdmiralComposer();
  }, []);

  const handleStageClosePlan = useCallback(() => {
    if (!activePlan) return;
    setPreviewShips(null);
    void closeAdmiralPlan(activePlan.id).then((closed) => { if (closed) focusAdmiralComposer(); });
  }, [activePlan]);

  const handleDraftChange = useCallback((next: CommodoreReferenceValue) => {
    draft.set(next);
    if (attachments.notice) draft.attachments.clearNotice();
    if (snap.planStageError) clearAdmiralPlanStageError();
    if (activePlan) setRingPulseKey((n) => n + 1);
    else chatRingRef.current?.pulseKey();
  }, [activePlan, attachments.notice, draft, snap.planStageError]);

  const sharedInputPlaceholder = activePlan
    ? t("admiral.composer.placeholderStage")
    : uiMode === "full"
      ? t("admiral.composer.placeholderFull")
      : uiMode === "plan"
        ? t("admiral.composer.placeholderPlan")
        : t("admiral.composer.placeholder");

  const modeNoteText = uiMode === "full"
    ? t("admiral.composer.modeNoteFull")
    : uiMode === "plan"
      ? t("admiral.composer.modeNotePlan")
      : t("admiral.composer.modeNoteAsk");

  const composerCoreControls = (inStage: boolean) => (
    <>
      <ComposerAttachmentTray store={draft.attachments} t={compT} disabled={sending} />
      <ComposerAttachmentMenu t={ct} ct={compT} referenceLabel={t("admiral.composer.mention")} disabled={false} fileRef={fileRef} inputRef={inputRef} addFiles={addFiles} />
      <CommodoreReferenceInput
        ref={attachInput}
        selectionMemory={draft.selectionMemory}
        onFiles={addFiles}
        isFile={isComposerAttachmentCandidate}
        onAttachImage={() => fileRef.current?.click()}
        t={ct}
        theaterId="admiral"
        surface="admiral"
        operations={operations}
        slashOverrides={slashOverrides}
        className="fc-composer-input objectives-commodore-composer-input"
        value={draftValue}
        placeholder={sharedInputPlaceholder}
        ariaLabel={t("admiral.composer.aria")}
        testId="admiral-composer-input"
        onChange={handleDraftChange}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={endComposition}
        onKeyDown={handleKeyDown}
      />
      {!inStage ? (
        <div className="objectives-commodore-composer-actions">
          <AdmiralClearButton
            language={language}
            disabled={snap.transcript.length === 0 || sending}
            onClear={clearAdmiralTranscript}
          />
          <CommodoreChatWidthButton t={ct} variant="composer" />
        </div>
      ) : null}
      {stopMode ? (
        <ComposerSendButton
          className="is-stop"
          aria-label={t("admiral.composer.stop")}
          title={t("admiral.composer.stop")}
          data-testid="admiral-stop-button"
          onClick={() => void stopAdmiralTurn()}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" /></svg>
        </ComposerSendButton>
      ) : (
        <ComposerSendButton
          className={armed ? undefined : "is-idle"}
          aria-busy={sending || undefined}
          aria-label={t("admiral.composer.send")}
          title={t("admiral.composer.send")}
          disabled={!armed}
          data-testid="admiral-send-button"
          onClick={() => void handleSend()}
        />
      )}
    </>
  );

  const showChatRing = canOpenInlineStage && activePlan === null && (uiMode === "full" || uiMode === "plan");

  // 전권 위임 중 새 위임이 나가면 입력창 금줄에 도장 파동을 보낸다.
  useEffect(() => {
    const count = delegations.length;
    const prev = prevDelegationCountRef.current;
    prevDelegationCountRef.current = count;
    if (prev > 0 && count > prev && state?.command === "full") {
      chatRingRef.current?.pulseDeed();
    }
  }, [delegations.length, state?.command]);

  const handleOpenRecallObjective = useCallback((objectiveId: string, commodoreId?: string) => {
    if (nav?.openObjective) {
      nav.openObjective(objectiveId, commodoreId ?? null);
    } else {
      openObjectiveDetail({ objectiveId, ...(commodoreId ? { commodoreId } : {}) });
    }
  }, [nav]);

  const pendingApprovals = state?.approvals ?? [];

  const planResumeNode = serverPlan !== null && activePlan === null ? (
    <button
      type="button"
      className="admiral-plan-resume"
      data-testid="admiral-plan-resume-btn"
      onClick={() => nav?.openPlanning ? nav.openPlanning() : void enterAdmiralPlanning()}
    >
      {serverPlan.name ? <strong>〈{serverPlan.name}〉</strong> : null}
      <span>{t(nav?.openPlanning ? "admiral.plan.resumeInConsole" : "admiral.plan.resume")}</span>
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  ) : null;

  const composerNode = activePlan !== null ? null : (
    <footer ref={dockRef} className="objectives-commodore-foot">
      {snap.error ? (
        <p className="objectives-commodore-failure" role="alert">
          {snap.error === "attachment_budget_exceeded"
            ? compT("composer.attach.commodoreBudget")
            : snap.error === "unknown_operation"
              ? compT("composer.deck.invalidReference")
            : snap.error === "approval_limit"
              ? t("admiral.approval.error.approval_limit")
              // 코드는 안내 문구로 바꾸고, 이미 문장인 오류는 그대로 둔다.
              : /^[\w-]+$/u.test(snap.error)
                ? formatAdmiralTurnFailure(snap.error, undefined, language)
                : `${t("admiral.conversation.errorPrefix")} ${snap.error}`}
        </p>
      ) : null}
      {notice ? <ComposerNotice tone="warn" text={notice} dismissLabel={compT("composer.notice.dismiss")} onDismiss={() => draft.attachments.clearNotice()} /> : null}
      {snap.lastRecall ? (
        <AdmiralRecallResultBanner
          notice={snap.lastRecall}
          language={language}
          onOpenObjective={handleOpenRecallObjective}
        />
      ) : null}
      {pendingApprovals.length > 0 ? (
        <AdmiralApprovalDeck approvals={pendingApprovals} language={language} />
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
      <div
        ref={chatCapsuleRef}
        className={`fc-composer-capsule objectives-commodore-composer admiral-composer-with-modes${attachments.items.length ? " has-attachments" : ""}${uiMode === "full" ? " is-admiral-mode-full" : uiMode === "plan" ? " is-admiral-mode-plan" : ""}`}
        data-admiral-mode={uiMode}
        onClick={(event) => {
          if (event.target === event.currentTarget) inputRef.current?.focus();
        }}
      >
        {showChatRing ? (
          <Suspense fallback={null}>
            <LazyAdmiralComposerRing
              hostRef={chatCapsuleRef}
              mode={uiMode === "full" ? "auto" : "plan"}
              working={isTurning || sending}
              ringRef={chatRingRef}
            />
          </Suspense>
        ) : null}
        <div className="admiral-composer-modebar">
          <div
            ref={modeBarRef}
            className="admiral-composer-modes"
            role="radiogroup"
            aria-label={t("admiral.composer.modesAria")}
            onKeyDown={handleModeKeyDown}
          >
            {(["ask", "full", "plan"] as const).map((modeKey) => {
              const checked = uiMode === modeKey;
              const label = modeKey === "ask"
                ? t("admiral.composer.modeAsk")
                : modeKey === "full"
                  ? t("admiral.composer.modeFull")
                  : t("admiral.composer.modePlan");
              return (
                <button
                  key={modeKey}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  disabled={snap.commandPending}
                  className="admiral-composer-mode-btn"
                  data-mode={modeKey}
                  data-label={label}
                  data-testid={`admiral-mode-${modeKey}`}
                  onClick={() => handleSelectMode(modeKey)}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <span className="admiral-composer-mode-note">{modeNoteText}</span>
        </div>
        <div className="admiral-composer-input-row">
          {composerCoreControls(false)}
        </div>
      </div>
    </footer>
  );

  const stageOverlayNode = activePlan ? (
    <PlanStage
      plan={activePlan}
      language={language}
      crewById={stageCrew.byId}
      crewList={stageCrew.list}
      admiralSpeech={stageDialog.admiralSpeech}
      waiting={stageDialog.waiting}
      lastUserText={stageDialog.lastUserText}
      talkCount={stageDialog.talkCount}
      errorMessage={stageDialog.errorMessage}
      previewShips={previewShips}
      typing={draftValue.text.trim().length > 0}
      ringPulseKey={ringPulseKey}
      ringPulseSend={ringPulseSend}
      composerSlot={composerCoreControls(true)}
      onHoverOption={(opt) => setPreviewShips(opt?.ships ?? null)}
      onSelectOption={handleStageSelectOption}
      onEdit={handleStageEdit}
      onUndo={handleStageUndo}
      onLaunch={handleStageLaunch}
      onLeave={leaveAdmiralPlanStage}
      onClosePlan={handleStageClosePlan}
      onLaunchComplete={handleStageLaunchComplete}
      onCreateCommodore={requestCommodoreCreate}
      fresh={snap.planStage === "fresh"}
    />
  ) : null;

  return (
    <div
      className="objectives-commodore-conversation admiral-conversation-shell"
      style={admiralAccent}
      data-chat-width={chatWidth}
      data-testid="admiral-shell"
    >
      <div className="objectives-commodore-conversation-stage" data-testid="admiral-conversation">
        <div className="objectives-commodore-conversation-chat">
          <div className="objectives-commodore-conversation-log" onClick={onLinkClick}>
            <OpenUIEntityAvatarContext.Provider value={renderAdmiralOpenUIEntityAvatar}>
            {Conversation ? (
              <Conversation
                inheritAccent
                entries={entries}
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
                onOpenUISend={sendOpenUI}
                onOpenUIDraft={draftOpenUI}
                decision={decisionDock}
                decisionInComposer={decisionShell}
                composer={composerNode}
                inlineWorking="persistent"
                workingCapsule="commodore"
                composerTopEntries
              />
            ) : (
              composerNode
            )}
            </OpenUIEntityAvatarContext.Provider>
          </div>
          {linkOpen.card}
        </div>
      </div>
      {stageOverlayNode ? (stageHost ? createPortal(stageOverlayNode, stageHost) : stageOverlayNode) : null}
    </div>
  );
}
