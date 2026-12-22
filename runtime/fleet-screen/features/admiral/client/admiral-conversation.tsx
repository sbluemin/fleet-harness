import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_DEFAULT_COORDINATES,
  type AdmiralDelegation,
  type AdmiralDelegationStatus,
  type AdmiralTaskforceSummary,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey, mongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type { AgentEffort } from "@fleet-console/protocol/features/models/shared/models";
import type { CommodoreMessageReference } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CONVERSATION_REFERENCE_MARK, type ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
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
import { resolveMongleLook, useAvatarBook } from "../../workspace/client/avatar-events.js";
import { ChatInlineHeaderItem, ChatInlineHeaderRow, type ChatInlineHeaderStateTone } from "../../execution/client/agent/chat/group/chat-inline-header.js";
import { CHROME_DISCONNECTED_CODE } from "../../browser/client/fleet-chrome-recovery.js";
import { FleetChromeRecoveryNote } from "../../browser/client/fleet-chrome-recovery-note.js";
import { CommodoreChatWidthButton, useCommodoreChatWidth } from "../../commodore/client/commodore-chat-width.js";
import {
  CommodoreReferenceInput,
  EMPTY_REFERENCE_VALUE,
  outgoingReference,
  ReferenceMark,
  type CommodoreReferenceInputHandle,
  type SlashCommandOverrides,
} from "../../commodore/client/commodore-reference-input.js";
import { commodoreConversationRenderer } from "../../commodore/client/commodore-state.js";
import { useObjectivePanelDrawerMode } from "../../commodore/client/commodore-objective-panel-store.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { openTaskforce } from "../../commodore/client/taskforce/taskforce.js";
import { openCommandBoard, setCommandBoardSelectedCardId } from "../../workspace/client/command-board/command-board-store.js";
import { findAnyObjective } from "../../objectives/client/objectives-state.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { admiralAccent } from "./admiral-accent.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import { useAdmiralModelRoster } from "./admiral-context-rail.js";
import { useAdmiralDecisionDock } from "./admiral-decision-dock.js";
import { AdmiralWelcomeHero } from "./admiral-welcome.js";
import { LazyAdmiralSeaBackdrop, LazyAdmiralStage } from "./admiral-stage-lazy.js";
import type { StageCrewInfo } from "./stage/index.js";
import {
  useAdmiralDraft,
  clearAdmiralPendingDraft,
  clearAdmiralTranscript,
  fillAdmiralComposerDraft,
  focusAdmiralAsk,
  getAdmiralEntryReceivedAt,
  isAdmiralRailVisible,
  loadAdmiralState,
  loadAdmiralTranscript,
  loadOlderAdmiralTranscript,
  openAdmiralDelegationInRail,
  sendAdmiralMessage,
  setAdmiralCoordinates,
  setAdmiralError,
  setAdmiralRailOpen,
  stopAdmiralTurn,
  useAdmiralSnapshot,
} from "./admiral-state.js";
import { formatAdmiralAttentionReason, formatAdmiralTurnFailure, getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import { delegationObjectives, delegationRecoveryStatus, renderAdmiralOpenUIEntityAvatar, useAdmiralOpenUIPort, type NormalizedDelegationObjective } from "./openui-ports.js";

export interface AdmiralConversationBodyProps {
  readonly quickAnswersWhenExpanded?: boolean;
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
      : formatAdmiralAttentionReason(liveDelegation?.attentionReason, language)
        || formatAdmiralAttentionReason(liveDelegation?.summary, language)
        || formatAdmiralAttentionReason(entry.summary, language)
        || "";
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
              ? `${delegation.commodoreAlias} · ${objectives[0].title}`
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

/**
 * 제독 대화 본문 — 사령관 `CommodoreChatPane`과 동일한 `AgentConversation`(`commodoreConversationRenderer()`)·
 * `.objectives-commodore-conversation`·`useCommodoreChatWidth()`·`CommodoreChatWidthButton`·
 * 공용 슬래시 덱 입력(`CommodoreReferenceInput`)·컴포저 프리미티브(`ComposerSendButton`, `useConversationDockHeight`)를 공유한다.
 */
export function AdmiralConversationBody({ language, quickAnswersWhenExpanded }: AdmiralConversationBodyProps) {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const compT = composerT(language);
  const snap = useAdmiralSnapshot();
  const roster = useAdmiralModelRoster();
  const { isDrawer: isDrawerViewport } = useObjectivePanelDrawerMode();
  const railVisible = isAdmiralRailVisible(snap, isDrawerViewport);
  const chatWidth = useCommodoreChatWidth();
  const Conversation = commodoreConversationRenderer();
  const { draft, value: draftValue } = useAdmiralDraft();
  const attachments = useComposerAttachmentSnapshot(draft.attachments);
  const notice = composerAttachmentNoticeText(attachments.notice, compT);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const addFiles = (files: readonly File[]) => {
    if (!snap.sending) draft.attachments.add(files, (file) => file.name.trim() ? file.name : compT("composer.attach.pasted"));
  };
  const inputRef = useRef<CommodoreReferenceInputHandle | null>(null);
  const composingRef = useRef(false);
  const dockRef = useRef<HTMLElement | null>(null);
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
      if (snap.sending) return false;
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
  }, [avatarBook, state?.commodores, state?.taskforces]);
  const openUIOpen = useAdmiralOpenUIPort(language, nav);
  const decisionDock = useAdmiralDecisionDock({
    delegations,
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
            out.push({
              kind: "note",
              id: `a${entry.seq}`,
              at: entry.at,
              tone: "warn",
              text: formatAdmiralTurnFailure(entry.error, entry.detail, language),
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

    if (snap.live.text && !snap.live.reportDelegationIds?.length) {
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
  }, [snap.transcript, snap.live.text, snap.live.reportDelegationIds, delegationsById, state?.taskforces, humanSpeaker, admiralSpeaker, language, t]);

  const handleSend = useCallback(async () => {
    const text = draftValue.text.trim();
    const sent = draft.attachments.read();
    if (!text || snap.sending || sent.uploading) return;
    const ok = await sendAdmiralMessage(text, language, {
      references: draftValue.references.map(outgoingReference),
      attachmentIds: draft.attachments.ids(),
    });
    if (ok) {
      draft.attachments.releaseSent(sent.items.map((item) => item.key));
      if (draft.read() === draftValue) draft.set(EMPTY_REFERENCE_VALUE);
    }
    inputRef.current?.focus({ preventScroll: true });
  }, [draft, draftValue, language, snap.sending]);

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
    onSelectClear: () => {
      void clearAdmiralTranscript();
    },
  }), [roster, coords.model, coords.effort, coords.speed, nav?.activityPanel, railVisible, isDrawerViewport, t]);

  const sendOpenUI = useCallback((text: string) => {
    void sendAdmiralMessage(text, language);
  }, [language]);

  const draftOpenUI = useCallback((text: string) => {
    fillAdmiralComposerDraft(text);
  }, []);

  const handleSelectWelcomePrompt = useCallback((prompt: string) => {
    if (snap.sending) return;
    const safeText = prompt.replaceAll(CONVERSATION_REFERENCE_MARK, "");
    draft.set({ text: safeText, references: [] });
    if (attachments.notice) draft.attachments.clearNotice();
    inputRef.current?.focus({ preventScroll: true });
  }, [attachments.notice, draft, snap.sending]);

  const starState = state?.star.state ?? "idle";
  const starAttentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";

  const armed = draftValue.text.trim().length > 0 && !snap.sending && !attachments.uploading;
  const stopMode = isTurning && !draftValue.text.trim() && !attachments.items.length && !snap.sending;

  const composerNode = (
    <footer ref={dockRef} className="objectives-commodore-foot">
      {snap.error ? (
        <p className="objectives-commodore-failure" role="alert">
          {snap.error === "attachment_budget_exceeded" ? compT("composer.attach.commodoreBudget") : `${t("admiral.conversation.errorPrefix")} ${snap.error}`}
        </p>
      ) : null}
      {notice ? <ComposerNotice tone="warn" text={notice} dismissLabel={compT("composer.notice.dismiss")} onDismiss={() => draft.attachments.clearNotice()} /> : null}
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
        className={`fc-composer-capsule objectives-commodore-composer${attachments.items.length ? " has-attachments" : ""}`}
        onClick={(event) => {
          if (event.target === event.currentTarget) inputRef.current?.focus();
        }}
      >
        <ComposerAttachmentTray store={draft.attachments} t={compT} disabled={snap.sending} />
        <ComposerAttachmentMenu t={ct} ct={compT} disabled={snap.sending} fileRef={fileRef} inputRef={inputRef} addFiles={addFiles} />
        <CommodoreReferenceInput
          ref={inputRef}
          selectionMemory={draft.selectionMemory}
          onFiles={addFiles}
          isFile={isComposerAttachmentCandidate}
          onAttachImage={() => fileRef.current?.click()}
          t={ct}
          theaterId="admiral"
          surface="admiral"
          slashOverrides={slashOverrides}
          className="fc-composer-input objectives-commodore-composer-input"
          value={draftValue}
          disabled={snap.sending}
          placeholder={t("admiral.composer.placeholder")}
          ariaLabel={t("admiral.composer.aria")}
          testId="admiral-composer-input"
          onChange={(next) => { draft.set(next); if (attachments.notice) draft.attachments.clearNotice(); }}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={handleKeyDown}
        />
        <div className="objectives-commodore-composer-actions">
          <AdmiralClearButton
            language={language}
            disabled={snap.transcript.length === 0 || snap.sending}
            onClear={clearAdmiralTranscript}
          />
          <CommodoreChatWidthButton t={ct} variant="composer" />
        </div>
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
            aria-busy={snap.sending || undefined}
            aria-label={t("admiral.composer.send")}
            title={t("admiral.composer.send")}
            disabled={!armed}
            data-testid="admiral-send-button"
            onClick={() => void handleSend()}
          />
        )}
      </div>
    </footer>
  );

  const stagePlan = nav === null ? (state?.planning ?? null) : null;
  const fullCommandBackdrop = nav === null && state?.command === "full" && !stagePlan;
  const stageOverlayNode = stagePlan ? (
    <Suspense fallback={null}>
      <LazyAdmiralStage
        plan={stagePlan}
        language={language}
        crewById={stageCrew.byId}
        crewList={stageCrew.list}
        skipEntry
      />
    </Suspense>
  ) : null;

  return (
    <div
      className="objectives-commodore-conversation admiral-conversation-shell"
      style={admiralAccent}
      data-chat-width={chatWidth}
      data-testid="admiral-shell"
    >
      {fullCommandBackdrop ? (
        <Suspense fallback={null}>
          <LazyAdmiralSeaBackdrop active />
        </Suspense>
      ) : null}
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
