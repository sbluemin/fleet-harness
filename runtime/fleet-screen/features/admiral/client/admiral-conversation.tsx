import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import {
  ADMIRAL_API_PATHS,
  DELEGATION_FIELD_KEYS,
  delegationFieldTitle,
  type AdmiralApproval,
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
import type { CommodoreMessageReference } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CONVERSATION_REFERENCE_MARK, referencePlainText, type ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { AgentChatReferenceHost, AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { createChatLinkInterceptor, useLinkOpenChoice } from "../../execution/client/agent/link-open.js";
import { OpenUIEntityAvatarContext } from "../../execution/client/agent/openui-boundary.js";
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
import { ReferenceMark } from "../../commodore/client/commodore-reference-input.js";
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
import { AdmiralComposer, AdmiralComposerNotices, AdmiralComposerRow, useAdmiralComposer, type AdmiralComposerSlashCommands } from "./admiral-composer.js";
import { useAdmiralDraft } from "./admiral-draft.js";
import { useAdmiralDecisionDock, type AdmiralDirectAsks } from "./admiral-decision-dock.js";
import { AdmiralWelcomeHero } from "./admiral-welcome.js";
import { admiralStageComponent } from "./admiral-stage-lazy.js";
import type { StageCrewInfo, StageSpeechBubble, StageWaitingStatus } from "./stage/index.js";
import {
  ADMIRAL_CONNECTION_CHANGED,
  clearAdmiralLastRecall,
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
  loadAdmiralTranscript,
  loadOlderAdmiralTranscript,
  openAdmiralDelegationInRail,
  openAdmiralRailOverview,
  sendAdmiralMessage,
  setAdmiralError,
  setAdmiralRailOpen,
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
 * `useConversationDockHeight`를 공유한다. 입력창은 `AdmiralComposer`이고, 지우기·대화 폭·패널과 입안 무대만 여기서 더한다.
 */
export function AdmiralConversationBody({ language, quickAnswersWhenExpanded, directAsks, composerOnly = false, compact = false, onSent }: AdmiralConversationBodyProps) {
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
  const [launchingPlan, setLaunchingPlan] = useState<AdmiralPlan | null>(null);
  const [previewShips, setPreviewShips] = useState<readonly AdmiralPlanShip[] | null>(null);
  const [ringPulseKey, setRingPulseKey] = useState(0);
  const [ringPulseSend, setRingPulseSend] = useState(0);
  const [waitingClock, setWaitingClock] = useState(0);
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

  const handlePlanPick = useCallback(() => {
    if (nav?.openPlanning) {
      nav.openPlanning();
      return;
    }
    void enterAdmiralPlanning();
    if (!serverPlan) inputRef.current?.focus({ preventScroll: true });
  }, [inputRef, nav, serverPlan]);

  const handlePlanSend = useCallback(() => {
    setRingPulseSend((n) => n + 1);
    setPreviewShips(null);
  }, []);

  const handleStageType = useCallback(() => { setRingPulseKey((n) => n + 1); }, []);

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

  const handleSelectWelcomePrompt = useCallback((prompt: string) => {
    if (sending) return;
    const safeText = prompt.replaceAll(CONVERSATION_REFERENCE_MARK, "");
    draft.set({ text: safeText, references: [] });
    draft.attachments.clearNotice();
    inputRef.current?.focus({ preventScroll: true });
  }, [draft, inputRef, sending]);

  const starState = state?.star.state ?? "idle";
  const starAttentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";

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
  }, [activePlan, inputRef]);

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
      <AdmiralComposerNotices language={language} />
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
      <AdmiralComposer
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
        onPlanSend={canOpenInlineStage ? handlePlanSend : undefined}
        ringHost={composerOnly ? stageHost : null}
      />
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
      composerSlot={(
        <AdmiralComposerRow
          composer={composer}
          language={language}
          slashCommands={slashCommands}
          placeholder={t("admiral.composer.placeholderStage")}
          plan
          onType={handleStageType}
          onSend={handlePlanSend}
        />
      )}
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
      {stageOverlayNode ? (stageHost ? createPortal(stageOverlayNode, stageHost) : stageOverlayNode) : null}
    </div>
  );
}
