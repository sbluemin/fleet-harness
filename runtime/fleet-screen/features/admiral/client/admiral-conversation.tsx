import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ADMIRAL_DEFAULT_COORDINATES,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AgentEffort } from "@fleet-console/protocol/features/models/shared/models";
import { createComposerQuotes, type ComposerQuotes } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import type { AgentConversationEntry, OpenUIOpenPort } from "../../execution/shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { ComposerSendButton } from "../../execution/client/composer-primitives/attachment-surface.js";
import { composerT } from "../../execution/client/composer-primitives/messages.js";
import { ComposerQuoteTray } from "../../execution/client/composer-primitives/quote-tray.js";
import { CaptionTipHost } from "../../workspace/client/components/caption-actions.js";
import { focusComposerDomElement, useRegisterStageComposer } from "../../workspace/client/conversation/conversation-composer-focus.js";
import { useConversationDockHeight } from "../../workspace/client/conversation/conversation-dock-height.js";
import { CHROME_DISCONNECTED_CODE } from "../../browser/client/fleet-chrome-recovery.js";
import { FleetChromeRecoveryNote } from "../../browser/client/fleet-chrome-recovery-note.js";
import { CommodoreChatWidthButton, useCommodoreChatWidth } from "../../commodore/client/commodore-chat-width.js";
import {
  CommodoreReferenceInput,
  type CommodoreReferenceInputHandle,
  type CommodoreReferenceValue,
  type SlashCommandOverrides,
} from "../../commodore/client/commodore-reference-input.js";
import { commodoreConversationRenderer } from "../../commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { useAdmiralModelRoster } from "./admiral-context-rail.js";
import {
  clearAdmiralPendingDraft,
  clearAdmiralTranscript,
  fillAdmiralComposerDraft,
  loadAdmiralState,
  loadAdmiralTranscript,
  loadOlderAdmiralTranscript,
  openAdmiralDelegationDetail,
  sendAdmiralMessage,
  setAdmiralCoordinates,
  setAdmiralRailOpen,
  setAdmiralSteerQuote,
  stopAdmiralTurn,
  useAdmiralSnapshot,
  type AdmiralSteerQuote,
} from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

export interface AdmiralConversationBodyProps {
  readonly language: AdmiralLanguage;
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
  store.add({
    kind: "comment",
    excerpt: quote.label,
    source: {
      label: quote.commodoreAlias ?? fallbackSource,
      ...(quote.delegationId ? { ref: quote.delegationId } : {}),
    },
  });
}

function AdmiralDelegationEntry({
  entry,
  language,
}: {
  readonly entry: Extract<AdmiralTranscriptEntry, { readonly kind: "delegation" }>;
  readonly language: AdmiralLanguage;
}) {
  const t = getAdmiralT(language);
  const dotState = entry.status === "waiting_input" || entry.status === "failed"
    ? "attention"
    : entry.status === "completed"
      ? "complete"
      : "working";
  return (
    <div className="admiral-entry--delegation">
      <button
        type="button"
        className="admiral-delegation-strip"
        onClick={() => openAdmiralDelegationDetail(entry.delegationId)}
      >
        <span className={`admiral-rail-status-dot is-${dotState}`} aria-hidden="true" />
        <span className="admiral-delegation-strip-title">
          {t("admiral.conversation.delegationLabel", { alias: entry.commodoreAlias })}
        </span>
        <span className="admiral-delegation-strip-summary">{entry.summary}</span>
      </button>
      <button
        type="button"
        className="admiral-delegation-drill-btn"
        data-testid="admiral-drilldown-link"
        onClick={() => {
          if (entry.objectiveId) {
            openObjectiveDetail({ objectiveId: entry.objectiveId, commodoreId: entry.commodoreId });
          } else {
            openCommodoreConversation(entry.commodoreId);
          }
        }}
      >
        {entry.objectiveId ? t("admiral.rail.action.openObjective") : t("admiral.rail.action.openCommodore")}
      </button>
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
export function AdmiralConversationBody({ language }: AdmiralConversationBodyProps) {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const compT = composerT(language);
  const snap = useAdmiralSnapshot();
  const roster = useAdmiralModelRoster();
  const chatWidth = useCommodoreChatWidth();
  const Conversation = commodoreConversationRenderer();
  const [draft, setDraft] = useState("");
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
    setDraft((prev) => (prev.trim() ? `${prev}\n${pending.text}` : pending.text));
    clearAdmiralPendingDraft(pending.nonce);
    inputRef.current?.focus({ preventScroll: true });
  }, [snap.pendingDraft]);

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

  const entries = useMemo<readonly AgentConversationEntry[]>(() => {
    const out: AgentConversationEntry[] = [];
    let chromeNoteTurn: string | undefined;
    for (const entry of snap.transcript) {
      switch (entry.kind) {
        case "message":
          out.push({
            kind: "message",
            id: `a${entry.seq}`,
            at: entry.at,
            objectiveId: "",
            speaker: humanSpeaker,
            text: entry.text,
            streaming: false,
          });
          break;
        case "text":
          if (entry.text.trim()) {
            out.push({
              kind: "message",
              id: `a${entry.seq}`,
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
            render: <AdmiralDelegationEntry entry={entry} language={language} />,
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
      out.push({
        kind: "message",
        id: "admiral:live:text",
        at: null,
        objectiveId: "",
        speaker: admiralSpeaker,
        text: snap.live.text,
        format: "markdown",
        streaming: true,
      });
    }

    return out;
  }, [snap.transcript, snap.live.text, humanSpeaker, admiralSpeaker, language, t]);

  const handleSend = useCallback(async () => {
    const text = draft.trim();
    if (!text || snap.sending) return;
    setDraft("");
    const ok = await sendAdmiralMessage(text, language);
    if (!ok) setDraft(text);
  }, [draft, language, snap.sending]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !composingRef.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) void handleSend();
    }
  }, [handleSend]);

  const coords = state?.coordinates ?? state?.defaults ?? ADMIRAL_DEFAULT_COORDINATES;
  const draftValue = useMemo<CommodoreReferenceValue>(() => ({ text: draft, references: [] }), [draft]);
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
    panelOpen: snap.railOpen,
    onSetPanelOpen: setAdmiralRailOpen,
    panelCopy: {
      desc: t("admiral.rail.tabsAria"),
      openAction: t("admiral.rail.openToggle"),
      closeAction: t("admiral.rail.closeToggle"),
    },
    onSelectClear: () => {
      void clearAdmiralTranscript();
    },
  }), [roster, coords.model, coords.effort, coords.speed, snap.railOpen, t]);

  const sendOpenUI = useCallback((text: string) => {
    void sendAdmiralMessage(text, language);
  }, [language]);

  const draftOpenUI = useCallback((text: string) => {
    fillAdmiralComposerDraft(text);
  }, []);

  const openUIOpen = useMemo<OpenUIOpenPort>(() => ({
    accepts: (target) => target.kind === "objective" || target.kind === "commodore",
    open: (target) => {
      if (target.kind === "objective") {
        openObjectiveDetail({ objectiveId: target.id });
        return true;
      }
      if (target.kind === "commodore") {
        openCommodoreConversation(target.id);
        return true;
      }
      return false;
    },
  }), []);

  const armed = draft.trim().length > 0 && !snap.sending;
  const stopMode = isTurning && !armed;

  const composerNode = (
    <footer ref={dockRef} className="objectives-commodore-foot">
      {snap.error ? (
        <p className="objectives-commodore-failure" role="alert">
          {t("admiral.conversation.errorPrefix")} {snap.error}
        </p>
      ) : null}
      <div
        className="fc-composer-capsule objectives-commodore-composer"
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
        <CommodoreReferenceInput
          ref={inputRef}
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
          onChange={(next) => setDraft(next.text)}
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

  return (
    <div
      className="objectives-commodore-conversation admiral-conversation-shell"
      data-chat-width={chatWidth}
      data-testid="admiral-shell"
    >
      <div className="objectives-commodore-conversation-stage" data-testid="admiral-conversation">
        <div className="objectives-commodore-conversation-chat">
          <div className="objectives-commodore-conversation-log">
            {Conversation ? (
              <Conversation
                entries={entries}
                participants={participants}
                speakerMarks={false}
                speakerNames={false}
                working={working}
                language={language}
                loading={!snap.transcriptLoaded}
                empty={t("admiral.conversation.emptyBody")}
                older={snap.hasMoreTranscript ? {
                  label: t("admiral.conversation.loadOlder"),
                  loading: snap.loadingOlder,
                  load: () => { void loadOlderAdmiralTranscript(); },
                } : null}
                onOpenReportObjective={(objectiveId, commodoreId) => {
                  openObjectiveDetail({ objectiveId, ...(commodoreId ? { commodoreId } : {}) });
                }}
                openUIOpen={openUIOpen}
                onOpenUISend={sendOpenUI}
                onOpenUIDraft={draftOpenUI}
                composer={composerNode}
                inlineWorking="persistent"
                workingCapsule="commodore"
                composerTopEntries
              />
            ) : (
              composerNode
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
