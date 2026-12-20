import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_DEFAULT_COORDINATES,
  type AdmiralDelegation,
  type AdmiralDelegationStatus,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AgentEffort } from "@fleet-console/protocol/features/models/shared/models";
import type { CommodoreMessageReference } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CONVERSATION_REFERENCE_MARK, type ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { createComposerQuotes, type ComposerQuotes } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import type { AgentChatReferenceHost, AgentConversationEntry, AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { createChatLinkInterceptor, useLinkOpenChoice } from "../../execution/client/agent/link-open.js";
import { OpenUIEntityAvatarContext } from "../../execution/client/agent/openui-boundary.js";
import { ComposerAttachmentMenu } from "../../commodore/client/composer-attachment-menu.js";
import { useComposerAttachmentSnapshot } from "../../execution/client/composer-primitives/attachment-input.js";
import { isComposerAttachmentCandidate } from "../../execution/client/composer-primitives/attachments.js";
import { ComposerAttachmentTray, ComposerNotice, ComposerSendButton } from "../../execution/client/composer-primitives/attachment-surface.js";
import { composerAttachmentNoticeText, composerT } from "../../execution/client/composer-primitives/messages.js";
import { ComposerQuoteTray } from "../../execution/client/composer-primitives/quote-tray.js";
import { CaptionTipHost } from "../../workspace/client/components/caption-actions.js";
import { focusComposerDomElement, useRegisterStageComposer } from "../../workspace/client/conversation/conversation-composer-focus.js";
import { captureConversationPosition } from "../../execution/client/agent/chat/group/conversation-position.js";
import { CompanionResumeButton } from "../../workspace/client/components/companion-resume-button.js";
import { useConversationDockHeight } from "../../workspace/client/conversation/conversation-dock-height.js";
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
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { admiralAccent } from "./admiral-accent.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import { useAdmiralModelRoster } from "./admiral-context-rail.js";
import { useAdmiralDecisionDock } from "./admiral-decision-dock.js";
import { AdmiralWelcomeHero } from "./admiral-welcome.js";
import {
  useAdmiralDraft,
  clearAdmiralPendingDraft,
  clearAdmiralTranscript,
  fillAdmiralComposerDraft,
  focusAdmiralAsk,
  isAdmiralRailVisible,
  loadAdmiralState,
  loadAdmiralTranscript,
  loadOlderAdmiralTranscript,
  openAdmiralDelegationDetail,
  sendAdmiralMessage,
  setAdmiralCoordinates,
  setAdmiralError,
  setAdmiralRailOpen,
  setAdmiralSteerQuote,
  stopAdmiralTurn,
  useAdmiralSnapshot,
  type AdmiralSteerQuote,
} from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import { delegationObjectives, renderAdmiralOpenUIEntityAvatar, useAdmiralOpenUIPort } from "./openui-ports.js";

export interface AdmiralConversationBodyProps {
  readonly quickAnswersWhenExpanded?: boolean;
  readonly readingPosition?: AgentConversationProps["readingPosition"];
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

function syncSteerQuoteStore(
  store: ComposerQuotes,
  quote: AdmiralSteerQuote | null,
  fallbackSource: string,
): void {
  const existing = store.read();
  for (const item of existing) {
    store.remove(item.key);
  }
  if (!quote) return;
  const quoteRef = quote.taskId ?? quote.delegationId;
  store.add({
    kind: "comment",
    excerpt: quote.label,
    source: {
      label: quote.commodoreAlias ?? fallbackSource,
      ...(quoteRef ? { ref: quoteRef } : {}),
    },
  });
}

function delegationDotState(
  status: AdmiralDelegationStatus,
  needsAttention: boolean,
  hasOpenAsks: boolean,
  excluded = false,
): "failed" | "attention" | "complete" | "cancelled" | "working" {
  if (excluded) return "cancelled";
  if (status === "failed") return "failed";
  if (needsAttention || status === "waiting_input" || hasOpenAsks) return "attention";
  if (status === "completed") return "complete";
  if (status === "cancelled") return "cancelled";
  return "working";
}

function AdmiralDelegationEntry({
  entry,
  liveDelegation,
  language,
}: {
  readonly entry: Extract<AdmiralTranscriptEntry, { readonly kind: "delegation" }>;
  readonly liveDelegation: AdmiralDelegation | undefined;
  readonly language: AdmiralLanguage;
}) {
  const t = getAdmiralT(language);
  const nav = useAdmiralNavigation();
  const excluded = liveDelegation?.excludedAt !== undefined;
  const status = liveDelegation?.status ?? entry.status;
  const openAsks = excluded ? [] : (liveDelegation?.openAsks ?? []);
  const needsAttention = excluded
    ? false
    : (liveDelegation?.needsAttention ?? (status === "waiting_input" || status === "failed"));
  const dotState = delegationDotState(status, needsAttention, openAsks.length > 0, excluded);
  const taskforceId = liveDelegation?.taskforceId ?? entry.taskforceId;
  const isTaskforce = liveDelegation?.targetKind === "taskforce" || Boolean(taskforceId);
  const objectives = liveDelegation
    ? delegationObjectives(liveDelegation)
    : (entry.objectiveId ? [{ objectiveId: entry.objectiveId, title: null, commodoreId: undefined }] : []);
  const summaryText = excluded
    ? t("admiral.status.excluded")
    : liveDelegation?.recoveredBy
      ? t("admiral.status.recovered")
      : liveDelegation?.attentionReason || liveDelegation?.summary || entry.summary;

  return (
    <div className="admiral-entry--delegation" data-delegation-status={status}>
      <button
        type="button"
        className="admiral-delegation-strip"
        onClick={() => openAdmiralDelegationDetail(entry.delegationId)}
      >
        <span className={`admiral-rail-status-dot is-${dotState}`} aria-hidden="true" />
        <span className="admiral-delegation-strip-title">
          {t("admiral.conversation.delegationLabel", { alias: entry.commodoreAlias })}
        </span>
        <span className="admiral-delegation-strip-summary">{summaryText}</span>
      </button>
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
          onClick={() => {
            if (objectives.length > 1) {
              openAdmiralDelegationDetail(entry.delegationId);
            } else if (objectives.length === 1) {
              const targetCommodoreId = objectives[0]!.commodoreId ?? (!isTaskforce ? entry.commodoreId : undefined);
              if (nav?.openObjective) {
                nav.openObjective(objectives[0]!.objectiveId, targetCommodoreId ?? null);
              } else {
                openObjectiveDetail({
                  objectiveId: objectives[0]!.objectiveId,
                  ...(targetCommodoreId ? { commodoreId: targetCommodoreId } : {}),
                });
              }
            } else if (isTaskforce && taskforceId) {
              if (nav?.openTaskforce) nav.openTaskforce(taskforceId);
              else openTaskforce(taskforceId);
            } else if (nav?.openCommodore) {
              nav.openCommodore(entry.commodoreId);
            } else {
              openCommodoreConversation(entry.commodoreId);
            }
          }}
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

function AdmiralAutoReportHeader({
  delegationIds,
  delegationsById,
  streaming,
  language,
}: {
  readonly delegationIds: readonly string[];
  readonly delegationsById: ReadonlyMap<string, AdmiralDelegation>;
  readonly streaming: boolean;
  readonly language: AdmiralLanguage;
}) {
  const t = getAdmiralT(language);
  const linked = delegationIds
    .map((id) => delegationsById.get(id))
    .filter((item): item is AdmiralDelegation => item !== undefined);

  return (
    <div className="admiral-report-head" data-testid="admiral-auto-report-header">
      <span className="admiral-report-label">
        {streaming ? t("admiral.conversation.reportStreaming") : t("admiral.conversation.reportBadge")}
      </span>
      {linked.length > 0 ? (
        <span className="admiral-report-links" role="group" aria-label={t("admiral.conversation.reportDelegations")}>
          {linked.map((delegation) => {
            const excluded = delegation.excludedAt !== undefined;
            const objectives = delegationObjectives(delegation);
            const openAsks = excluded ? [] : (delegation.openAsks ?? []);
            const dotState = delegationDotState(delegation.status, delegation.needsAttention, openAsks.length > 0, excluded);
            const primaryLabel = objectives.length > 1
              ? `${delegation.commodoreAlias} · ${t("admiral.rail.objectiveCount", { n: objectives.length })}`
              : objectives[0]?.title
                ? `${delegation.commodoreAlias} · ${objectives[0].title}`
                : delegation.commodoreAlias;
            return (
              <span key={delegation.id} className="admiral-report-link-group">
                <button
                  type="button"
                  className="admiral-report-link"
                  data-testid="admiral-report-delegation-link"
                  onClick={() => openAdmiralDelegationDetail(delegation.id)}
                >
                  <span className={`admiral-rail-status-dot is-${dotState}`} aria-hidden="true" />
                  <span className="admiral-report-link-text">{primaryLabel}</span>
                </button>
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
          })}
        </span>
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

/**
 * 제독 대화 본문 — 사령관 `CommodoreChatPane`과 동일한 `AgentConversation`(`commodoreConversationRenderer()`)·
 * `.objectives-commodore-conversation`·`useCommodoreChatWidth()`·`CommodoreChatWidthButton`·
 * 공용 슬래시 덱 입력(`CommodoreReferenceInput`)·컴포저 프리미티브(`ComposerSendButton`, `ComposerQuoteTray`, `useConversationDockHeight`)를 공유한다.
 */
export function AdmiralConversationBody({ language, readingPosition, quickAnswersWhenExpanded }: AdmiralConversationBodyProps) {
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

  const quoteStore = useMemo(() => createComposerQuotes(), []);
  const syncingQuoteRef = useRef(false);

  useEffect(() => {
    syncingQuoteRef.current = true;
    syncSteerQuoteStore(quoteStore, snap.steerQuote, t("admiral.name"));
    syncingQuoteRef.current = false;
  }, [quoteStore, snap.steerQuote, t]);

  useEffect(() => quoteStore.subscribe(() => {
    if (syncingQuoteRef.current) return;
    if (quoteStore.read().length === 0 && snap.steerQuote !== null) {
      setAdmiralSteerQuote(null);
    }
  }), [quoteStore, snap.steerQuote]);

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
  const openUIOpenOverrides = useMemo(
    () => (nav ? {
      ...(nav.openCommodore ? { openCommodore: (commodoreId: string) => nav.openCommodore!(commodoreId) } : {}),
      ...(nav.openObjective ? { openObjective: (objectiveId: string, commodoreId?: string) => nav.openObjective!(objectiveId, commodoreId ?? null) } : {}),
      ...(nav.openTaskforce ? { openTaskforce: (taskforceId: string) => nav.openTaskforce!(taskforceId) } : {}),
    } : undefined),
    [nav],
  );
  const openUIOpen = useAdmiralOpenUIPort(language, openUIOpenOverrides);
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

  const { entries, reportDelegationIdsByEntryId } = useMemo(() => {
    const out: AgentConversationEntry[] = [];
    let chromeNoteTurn: string | undefined;
    const reportMap = new Map<string, readonly string[]>();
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
          if (entry.text.trim()) {
            const id = `a${entry.seq}`;
            if (entry.reportDelegationIds && entry.reportDelegationIds.length > 0) {
              reportMap.set(id, entry.reportDelegationIds);
            }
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
        case "delegation":
          out.push({
            kind: "note",
            id: `a${entry.seq}`,
            at: entry.at,
            text: `${entry.commodoreAlias} · ${entry.summary}`,
            render: (
              <AdmiralDelegationEntry
                entry={entry}
                liveDelegation={delegationsById.get(entry.delegationId)}
                language={language}
              />
            ),
          });
          break;
        case "result":
          if (entry.outcome === "error") {
            out.push({
              kind: "note",
              id: `a${entry.seq}`,
              at: entry.at,
              tone: "warn",
              text: entry.error || entry.detail || t("admiral.conversation.errorPrefix"),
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

    if (snap.live.text) {
      const liveId = "admiral:live:text";
      if (snap.live.reportDelegationIds && snap.live.reportDelegationIds.length > 0) {
        reportMap.set(liveId, snap.live.reportDelegationIds);
      }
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

    return { entries: out, reportDelegationIdsByEntryId: reportMap };
  }, [snap.transcript, snap.live.text, snap.live.reportDelegationIds, delegationsById, humanSpeaker, admiralSpeaker, language, t]);

  const messageContent = useCallback<NonNullable<AgentConversationProps["messageContent"]>>((entry) => {
    if (entry.speaker.kind !== "commodore") return undefined;
    const reportIds = reportDelegationIdsByEntryId.get(entry.id);
    if (!reportIds || reportIds.length === 0) return undefined;
    return {
      header: (
        <AdmiralAutoReportHeader
          delegationIds={reportIds}
          delegationsById={delegationsById}
          streaming={entry.streaming}
          language={language}
        />
      ),
    };
  }, [reportDelegationIdsByEntryId, delegationsById, language]);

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
    panelOpen: railVisible,
    onSetPanelOpen: (open) => setAdmiralRailOpen(open, isDrawerViewport),
    panelCopy: {
      desc: t("admiral.rail.tabsAria"),
      openAction: t("admiral.rail.openToggle"),
      closeAction: t("admiral.rail.closeToggle"),
    },
    onSelectClear: () => {
      void clearAdmiralTranscript();
    },
  }), [roster, coords.model, coords.effort, coords.speed, railVisible, isDrawerViewport, t]);

  const sendOpenUI = useCallback((text: string) => {
    void sendAdmiralMessage(text, language, { includeSteerQuote: false });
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
        {snap.steerQuote ? (
          <div className="admiral-quote-tray-wrap" data-testid="admiral-steer-quote-bar">
            <ComposerQuoteTray
              store={quoteStore}
              t={compT}
              disabled={snap.sending}
              onDone={() => inputRef.current?.focus({ preventScroll: true })}
            />
          </div>
        ) : null}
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
          placeholder={snap.steerQuote ? t("admiral.composer.steerPlaceholder") : t("admiral.composer.placeholder")}
          ariaLabel={t("admiral.composer.aria")}
          testId="admiral-composer-input"
          onChange={(next) => { draft.set(next); if (attachments.notice) draft.attachments.clearNotice(); }}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={handleKeyDown}
        />
        <div className="objectives-commodore-composer-actions">
          <CompanionResumeButton target={(button) => {
            const log = button.closest(".admiral-conversation-shell")?.querySelector<HTMLElement>('[role="log"]');
            const position = log && captureConversationPosition(log);
            return position && /^a\d+$/u.test(position.entryId) ? { kind: "admiral", position } : { kind: "admiral" };
          }} />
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
                readingPosition={readingPosition}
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
                messageContent={messageContent}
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
    </div>
  );
}
