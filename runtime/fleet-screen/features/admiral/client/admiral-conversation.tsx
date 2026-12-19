import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import {
  ADMIRAL_DEFAULT_COORDINATES,
  type AdmiralSpeedChoice,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AgentEffort, ModelRoster } from "@fleet-console/protocol/features/models/shared/models";
import { BriefMarkdown } from "../../../foundation/markdown/brief.js";
import { ModelCoordinatePicker, type ModelCoordinatePickerLabels } from "../../models/client/components/model-coordinate-picker.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { AdmiralStarMotif } from "./admiral-star-motif.js";
import { resolveStarStatusPhrase } from "./admiral-activity-rail.js";
import {
  acknowledgeAdmiral,
  clearAdmiralTranscript,
  getAdmiralModelsCapability,
  loadAdmiralState,
  loadAdmiralTranscript,
  loadOlderAdmiralTranscript,
  openAdmiralDelegationDetail,
  openAdmiralRailOverview,
  sendAdmiralMessage,
  setAdmiralCoordinates,
  setAdmiralSteerQuote,
  stopAdmiralTurn,
  toggleAdmiralRail,
  useAdmiralSnapshot,
} from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

function useAgentModelRoster(): ModelRoster | null {
  const models = getAdmiralModelsCapability();
  const subscribe = useCallback(
    (listener: () => void) => (models ? models.subscribe(listener) : () => undefined),
    [models],
  );
  const getSnapshot = useCallback(
    () => (models ? models.read("agent") : null),
    [models],
  );
  useEffect(() => {
    if (models && models.read("agent") === null) {
      void models.load("agent").catch(() => undefined);
    }
  }, [models]);
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

export interface AdmiralConversationBodyProps {
  readonly language: AdmiralLanguage;
}

export function AdmiralConversationBody({ language }: AdmiralConversationBodyProps) {
  const t = getAdmiralT(language);
  const snap = useAdmiralSnapshot();
  const roster = useAgentModelRoster();
  const [draft, setDraft] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!snap.installed) return;
    void loadAdmiralState(language);
    void loadAdmiralTranscript();
  }, [language, snap.installed]);

  useEffect(() => {
    if (snap.focusComposerNonce > 0) {
      textareaRef.current?.focus();
    }
  }, [snap.focusComposerNonce]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [snap.transcript.length, snap.live.text]);

  const state = snap.state;
  const starState = state?.star.state ?? "idle";
  const attentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";
  const statusPhrase = resolveStarStatusPhrase(state?.star, state?.run.phase, language);
  const isTurning = state?.run.phase === "turn";

  // 단일 영웅 이동(Shared-Element Continuity):
  // 우측 활동 레일 개요가 열려 있을 때는 레일 영웅이 별을 독점하므로 중앙 상단 별을 숨긴다.
  // 레일이 닫혔거나 상세 타임라인으로 진입하면 중앙 상단 별이 다시 나타난다.
  const showTopStarAnchor = !snap.railOpen || snap.railView.kind === "detail";

  const coords = state?.coordinates ?? state?.defaults ?? ADMIRAL_DEFAULT_COORDINATES;
  const hasCustomCoords = state?.coordinates !== null && state?.coordinates !== undefined;

  const pickerLabels: ModelCoordinatePickerLabels = useMemo(() => ({
    menu: t("admiral.composer.modelMenu"),
    loading: t("admiral.composer.modelLoading"),
    empty: t("admiral.composer.modelEmpty"),
    effort: t("admiral.composer.effortLabel"),
    auto: t("admiral.composer.effortAuto"),
  }), [t]);

  const handleCoordinateChange = useCallback((next: { readonly model?: string; readonly effort?: string; readonly speed?: string }) => {
    const nextModel = next.model ?? coords.model;
    const nextEffort = (next.effort ?? coords.effort) as AgentEffort;
    const nextSpeed = (next.speed ?? coords.speed) as AdmiralSpeedChoice | undefined;
    void setAdmiralCoordinates({
      model: nextModel,
      effort: nextEffort,
      ...(nextSpeed ? { speed: nextSpeed } : {}),
    });
  }, [coords]);

  const handleSend = useCallback(async () => {
    const text = draft.trim();
    if (!text || snap.sending) return;
    setDraft("");
    const ok = await sendAdmiralMessage(text, language);
    if (!ok) setDraft(text);
  }, [draft, language, snap.sending]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleSend();
    }
  }, [handleSend]);

  const handleAnchorClick = useCallback(() => {
    if (starState === "complete") void acknowledgeAdmiral();
    if (snap.railOpen && snap.railView.kind === "detail") {
      openAdmiralRailOverview();
    } else {
      toggleAdmiralRail();
    }
  }, [snap.railOpen, snap.railView.kind, starState]);

  const anchorTooltip = snap.railOpen && snap.railView.kind === "detail"
    ? t("admiral.star.returnOverview")
    : t("admiral.star.openRail");

  return (
    <div className="admiral-shell" data-testid="admiral-shell">
      <div className="admiral-conversation" data-testid="admiral-conversation">
        {/* 상단 별 앵커 — 단일 영웅 이동 규율에 따라 레일 닫힘/상세 뷰에서만 표시 */}
        {showTopStarAnchor ? (
          <div className="admiral-top-anchor">
            <button
              type="button"
              className="admiral-top-star-btn"
              aria-label={anchorTooltip}
              aria-expanded={snap.railOpen && snap.railView.kind === "overview"}
              title={anchorTooltip}
              onClick={handleAnchorClick}
            >
              <AdmiralStarMotif
                state={starState}
                size="anchor"
                attentionTone={attentionTone}
                testId="admiral-star-motif"
              />
            </button>
            <button
              type="button"
              className={`admiral-top-status-pill is-${starState}${attentionTone === "coral" ? " is-coral" : ""}`}
              onClick={handleAnchorClick}
            >
              <span>{statusPhrase}</span>
              <span aria-hidden="true">▾</span>
            </button>
          </div>
        ) : null}

        {/* 대화 본문 */}
        <div className="admiral-log-scroll">
          <div className="admiral-log-inner">
            {snap.hasMoreTranscript ? (
              <div className="admiral-load-older-wrap">
                <button
                  type="button"
                  className="admiral-text-btn"
                  disabled={snap.loadingOlder}
                  onClick={() => void loadOlderAdmiralTranscript()}
                >
                  {snap.loadingOlder ? t("admiral.conversation.loadingOlder") : t("admiral.conversation.loadOlder")}
                </button>
              </div>
            ) : null}

            {snap.transcript.length === 0 && !snap.live.text && !snap.live.thinking ? (
              <div className="admiral-empty-state">
                <h2 className="admiral-empty-title">{t("admiral.conversation.emptyTitle")}</h2>
                <p className="admiral-empty-body">{t("admiral.conversation.emptyBody")}</p>
              </div>
            ) : (
              <div className="admiral-entries">
                {snap.transcript.map((entry) => (
                  <AdmiralEntryView key={entry.seq} entry={entry} language={language} />
                ))}

                {snap.live.thinking ? (
                  <div className="admiral-entry admiral-entry--thinking">
                    <span className="admiral-thinking-label">{t("admiral.conversation.thinking")}</span>
                  </div>
                ) : null}

                {snap.live.activeTool ? (
                  <div className="admiral-entry admiral-entry--tool">
                    <span className="admiral-tool-pill is-running">{snap.live.activeTool}</span>
                  </div>
                ) : null}

                {snap.live.text ? (
                  <div className="admiral-entry admiral-entry--assistant">
                    <BriefMarkdown text={snap.live.text} />
                  </div>
                ) : null}
              </div>
            )}

            {snap.error ? (
              <div className="admiral-error-banner" role="alert">
                <strong>{t("admiral.conversation.errorPrefix")}</strong> {snap.error}
              </div>
            ) : null}

            <div ref={logEndRef} />
          </div>
        </div>

        {/* 하단 단일 입력 영역 */}
        <footer className="admiral-composer-dock">
          <div className="admiral-composer-meta-row">
            <div className="admiral-composer-coords">
              <ModelCoordinatePicker
                roster={roster}
                value={{
                  model: coords.model,
                  effort: coords.effort,
                  ...(coords.speed ? { speed: coords.speed } : {}),
                }}
                fallback={{
                  model: state?.defaults.model ?? ADMIRAL_DEFAULT_COORDINATES.model,
                  effort: state?.defaults.effort ?? ADMIRAL_DEFAULT_COORDINATES.effort,
                }}
                effort="track"
                speed={{
                  fastLabel: t("admiral.composer.speedFast"),
                  ultrafastLabel: t("admiral.composer.speedUltrafast"),
                }}
                labels={pickerLabels}
                reset={hasCustomCoords ? {
                  label: t("admiral.composer.modelReset"),
                  onSelect: () => { void setAdmiralCoordinates(null); },
                } : undefined}
                onChange={handleCoordinateChange}
              />
            </div>
            {snap.transcript.length > 0 ? (
              <button
                type="button"
                className="admiral-text-btn"
                aria-label={t("admiral.composer.clearAria")}
                onClick={() => void clearAdmiralTranscript()}
              >
                {t("admiral.composer.clear")}
              </button>
            ) : null}
          </div>

          {snap.steerQuote ? (
            <div className="admiral-steer-quote-bar" data-testid="admiral-steer-quote-bar">
              <span className="admiral-steer-quote-text">
                <span aria-hidden="true">↳</span> {snap.steerQuote.label}
              </span>
              <button
                type="button"
                className="admiral-steer-quote-remove"
                aria-label={t("admiral.composer.removeQuoteAria")}
                onClick={() => setAdmiralSteerQuote(null)}
              >
                ×
              </button>
            </div>
          ) : null}

          <div className="admiral-composer-capsule">
            <textarea
              ref={textareaRef}
              className="admiral-composer-input"
              rows={1}
              value={draft}
              placeholder={snap.steerQuote ? t("admiral.composer.steerPlaceholder") : t("admiral.composer.placeholder")}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={handleKeyDown}
              data-testid="admiral-composer-input"
            />
            {isTurning ? (
              <button
                type="button"
                className="admiral-composer-btn is-stop"
                onClick={() => void stopAdmiralTurn()}
                data-testid="admiral-stop-button"
              >
                {t("admiral.composer.stop")}
              </button>
            ) : null}
            <button
              type="button"
              className="admiral-composer-btn is-send"
              disabled={!draft.trim() || snap.sending}
              onClick={() => void handleSend()}
              data-testid="admiral-send-button"
            >
              {t("admiral.composer.send")}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function AdmiralEntryView({
  entry,
  language,
}: {
  readonly entry: AdmiralTranscriptEntry;
  readonly language: AdmiralLanguage;
}) {
  const t = getAdmiralT(language);
  switch (entry.kind) {
    case "message":
      return (
        <div className="admiral-entry admiral-entry--human">
          <div className="admiral-human-bubble">{entry.text}</div>
        </div>
      );
    case "text":
      return (
        <div className="admiral-entry admiral-entry--assistant">
          <BriefMarkdown text={entry.text} />
        </div>
      );
    case "tool":
      return (
        <div className="admiral-entry admiral-entry--tool">
          <span className={`admiral-tool-pill${entry.ok === false ? " is-error" : ""}`}>
            {entry.name}
            {entry.detail ? ` · ${entry.detail}` : ""}
          </span>
        </div>
      );
    case "delegation":
      return (
        <div className="admiral-entry admiral-entry--delegation">
          <button
            type="button"
            className="admiral-delegation-strip"
            onClick={() => openAdmiralDelegationDetail(entry.delegationId)}
          >
            <span className={`admiral-rail-status-dot is-${entry.status === "waiting_input" || entry.status === "failed" ? "attention" : entry.status === "completed" ? "complete" : "working"}`} aria-hidden="true" />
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
    case "result":
      if (entry.outcome === "ok") return null;
      return (
        <div className="admiral-entry admiral-entry--result">
          <span className="admiral-result-error">
            {entry.error || entry.detail || entry.outcome}
          </span>
        </div>
      );
    case "clear":
      return null;
  }
}
