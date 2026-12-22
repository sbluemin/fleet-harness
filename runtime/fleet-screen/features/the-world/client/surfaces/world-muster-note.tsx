import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { resolveEffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type { WorldAdmiralHat, WorldWeatherMode } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import {
  createFrozenMusterNoteBatch,
  executeMusterNoteBatch,
  resolveMusterNoteRecipients,
  type MusterNoteDeliveryEntry,
  type MusterNoteDeliveryMode,
  type MusterNoteFrozenBatch,
  type MusterNoteRecipient,
} from "../standup/muster-note-delivery.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import { useCommodoreGifts, useWorldWeatherMode } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import { getMusterNoteT } from "./world-muster-note-i18n.js";
import "./world-muster-note.css";

type MusterNotePhase = "compose" | "confirm" | "sending" | "result";

export interface WorldMusterNoteProps {
  readonly standupEntries: readonly StandupCommodoreEntry[];
  readonly deps: Pick<TheWorldClientDeps, "sendMessageToCommodore"> &
    Partial<Pick<TheWorldClientDeps, "readCommodores" | "subscribeCommodores">>;
  readonly locale: ConsoleLocale | undefined;
  readonly initialResultBatch?: MusterNoteFrozenBatch | null | undefined;
  readonly onOpenChat: (actorId: string, activeBatch: MusterNoteFrozenBatch | null) => void;
  readonly onClearSavedResult?: (() => void) | undefined;
  readonly onSendingChange?: ((sending: boolean) => void) | undefined;
  readonly onClose: () => void;
}

function renderRecipientAvatar(
  recipient: MusterNoteRecipient,
  weatherMode: WorldWeatherMode,
  commodoreGifts: Readonly<Record<string, WorldAdmiralHat>>,
) {
  if (recipient.baseId !== undefined && recipient.tone !== undefined) {
    const giftHat = recipient.avatarHat !== undefined
      ? recipient.avatarHat
      : (commodoreGifts[recipient.commodoreId] ?? null);
    return (
      <MongleAvatar
        base={recipient.baseId}
        tone={recipient.tone}
        role="commodore"
        state={recipient.avatarState ?? "idle"}
        activity={recipient.avatarActivity ?? null}
        hat={resolveEffectiveCommodoreHat(giftHat, weatherMode)}
        size={15}
        label={recipient.name}
        hideBadge
        placement="transcript"
        decorative
      />
    );
  }
  return <span className="the-world-tone-dot" data-tone={recipient.tone ?? "cerulean"} />;
}

/**
 * 아침 점호 '오늘의 한마디' 독립 패널.
 *
 * - `deps.readCommodores()` 기준 전체 사령관(안건 필터 누락 방지) 중 전체 또는 일부를 선택한다.
 * - 대상과 본문을 확인 단계에서 불변 스냅샷으로 고정한 뒤 `deps.sendMessageToCommodore`로
 *   각 사령관의 기존 대화에 한 번씩 전달한다(단체방·새 목표 미생성).
 * - 전송 클릭 즉시 동기 잠금을 걸고, 부분 실패 재시도 시 이미 성공했거나 전달 여부 불명(`uncertain`)인
 *   대상은 절대 재전송하지 않는다.
 */
export const WorldMusterNote = memo(function WorldMusterNote({
  standupEntries,
  deps,
  locale,
  initialResultBatch,
  onOpenChat,
  onClearSavedResult,
  onSendingChange,
  onClose,
}: WorldMusterNoteProps) {
  const t = getMusterNoteT(locale);
  const weatherMode = useWorldWeatherMode();
  const commodoreGifts = useCommodoreGifts();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);
  const dispatchLockRef = useRef(false);
  const [draftText, setDraftText] = useState("");
  const [phase, setPhase] = useState<MusterNotePhase>(() => (initialResultBatch ? "result" : "compose"));
  const [frozenBatch, setFrozenBatch] = useState<MusterNoteFrozenBatch | null>(() => initialResultBatch ?? null);
  const phaseRef = useRef<MusterNotePhase>(phase);
  const frozenBatchRef = useRef<MusterNoteFrozenBatch | null>(frozenBatch);

  const [commodores, setCommodores] = useState<readonly ConsoleCommodoreSummary[]>(
    () => deps.readCommodores?.() ?? [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onSendingChange?.(false);
    };
  }, [onSendingChange]);

  useEffect(() => {
    const sync = () => {
      if (!deps.readCommodores) return;
      setCommodores(deps.readCommodores());
    };
    sync();
    const unsub = deps.subscribeCommodores?.(sync);
    return () => {
      unsub?.();
    };
  }, [deps]);

  const recipients = useMemo(
    () => resolveMusterNoteRecipients({ commodores, standupEntries }),
    [commodores, standupEntries],
  );

  const agendaRecipientIds = useMemo(
    () => recipients.filter((r) => r.hasAgenda).map((r) => r.commodoreId),
    [recipients],
  );

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(recipients.map((r) => r.commodoreId)),
  );
  const userTouchedSelectionRef = useRef(false);

  // 대상 목록이 처음 채워지거나 사령관이 제거되었을 때 선택 집합을 정합하게 유지한다.
  useEffect(() => {
    const validIds = new Set(recipients.map((r) => r.commodoreId));
    setSelectedIds((prev) => {
      if (!userTouchedSelectionRef.current && prev.size === 0 && validIds.size > 0) {
        return validIds;
      }
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [recipients]);

  phaseRef.current = phase;
  frozenBatchRef.current = frozenBatch;

  const setFrozenBatchSynced = useCallback((next: MusterNoteFrozenBatch | null) => {
    frozenBatchRef.current = next;
    setFrozenBatch(next);
  }, []);

  const handleCloseExplicit = useCallback(() => {
    if (dispatchLockRef.current) return;
    onClearSavedResult?.();
    onClose();
  }, [onClearSavedResult, onClose]);

  // Esc는 점호 전체를 닫지 않고 한마디 내부 단계(확인→작성→점호 복귀)만 닫는다. 전송 중에는 잠근다.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (dispatchLockRef.current) return;
      if (phaseRef.current === "confirm") {
        setFrozenBatchSynced(null);
        setPhase("compose");
        return;
      }
      handleCloseExplicit();
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  }, [handleCloseExplicit, setFrozenBatchSynced]);

  // 패널 내부 키 입력이 월드 전역 단축키(C/E/F/M/P/Tab/Enter 등)로 새지 않도록 버블 단계에서 차단한다.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onContainerKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      event.stopPropagation();
    };
    el.addEventListener("keydown", onContainerKeyDown);
    return () => el.removeEventListener("keydown", onContainerKeyDown);
  }, []);

  const selectedRecipients = useMemo(
    () => recipients.filter((r) => selectedIds.has(r.commodoreId)),
    [recipients, selectedIds],
  );

  const handleToggleRecipient = useCallback((commodoreId: string) => {
    userTouchedSelectionRef.current = true;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commodoreId)) {
        next.delete(commodoreId);
      } else {
        next.add(commodoreId);
      }
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    userTouchedSelectionRef.current = true;
    setSelectedIds(new Set(recipients.map((r) => r.commodoreId)));
  }, [recipients]);

  const handleClearAll = useCallback(() => {
    userTouchedSelectionRef.current = true;
    setSelectedIds(new Set());
  }, []);

  const handleSelectAgendaOnly = useCallback(() => {
    userTouchedSelectionRef.current = true;
    setSelectedIds(new Set(agendaRecipientIds));
  }, [agendaRecipientIds]);

  const trimmedDraft = draftText.trim();
  const canProceedToConfirm = selectedRecipients.length > 0 && trimmedDraft.length > 0;

  const handleReview = useCallback(() => {
    if (!canProceedToConfirm || dispatchLockRef.current) return;
    const batch = createFrozenMusterNoteBatch(trimmedDraft, selectedRecipients);
    if (batch.entries.length === 0 || batch.message.length === 0) return;
    setFrozenBatchSynced(batch);
    setPhase("confirm");
  }, [canProceedToConfirm, selectedRecipients, setFrozenBatchSynced, trimmedDraft]);

  const handleBackToCompose = useCallback(() => {
    if (dispatchLockRef.current) return;
    setFrozenBatchSynced(null);
    setPhase("compose");
  }, [setFrozenBatchSynced]);

  const runDispatch = useCallback(
    async (mode: MusterNoteDeliveryMode) => {
      // 클릭 즉시 동기 잠금: React 리렌더 전 중복 클릭을 원천 차단한다.
      if (dispatchLockRef.current) return;
      const currentBatch = frozenBatchRef.current;
      if (!currentBatch) return;
      const expectedStatus = mode === "initial" ? "pending" : "failed";
      if (!currentBatch.entries.some((entry) => entry.status === expectedStatus)) return;

      dispatchLockRef.current = true;
      setPhase("sending");
      onSendingChange?.(true);

      try {
        const finalBatch = await executeMusterNoteBatch({
          batch: currentBatch,
          mode,
          sendMessageToCommodore: deps.sendMessageToCommodore,
          onUpdate: (nextBatch) => {
            frozenBatchRef.current = nextBatch;
            if (mountedRef.current) {
              setFrozenBatch(nextBatch);
            }
          },
        });
        frozenBatchRef.current = finalBatch;
        if (mountedRef.current) {
          setFrozenBatch(finalBatch);
        }
      } finally {
        dispatchLockRef.current = false;
        if (mountedRef.current) {
          setPhase("result");
          onSendingChange?.(false);
        }
      }
    },
    [deps.sendMessageToCommodore, onSendingChange],
  );

  const handleConfirmSend = useCallback(() => {
    void runDispatch("initial");
  }, [runDispatch]);

  const handleRetryFailed = useCallback(() => {
    void runDispatch("retry-failed");
  }, [runDispatch]);

  const handleStartNewNote = useCallback(() => {
    if (dispatchLockRef.current) return;
    onClearSavedResult?.();
    setFrozenBatchSynced(null);
    setDraftText("");
    setPhase("compose");
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [onClearSavedResult, setFrozenBatchSynced]);

  const summary = useMemo(() => {
    if (!frozenBatch) return null;
    let sent = 0;
    let failed = 0;
    let uncertain = 0;
    for (const entry of frozenBatch.entries) {
      if (entry.status === "sent") sent += 1;
      else if (entry.status === "failed") failed += 1;
      else if (entry.status === "uncertain") uncertain += 1;
    }
    const total = frozenBatch.entries.length;
    return {
      total,
      sent,
      failed,
      uncertain,
      allSent: total > 0 && sent === total,
      hasFailures: failed > 0,
      hasUncertain: uncertain > 0,
    };
  }, [frozenBatch]);

  const renderStatusLabel = (entry: MusterNoteDeliveryEntry): string => {
    switch (entry.status) {
      case "sent":
        return t("statusSent");
      case "failed":
        return t("statusFailed");
      case "uncertain":
        return t("statusUncertain");
      case "sending":
        return t("statusSending");
      default:
        return t("statusPending");
    }
  };

  const renderResultHeading = (): string => {
    if (!summary) return t("title");
    if (phase === "sending") {
      const done = summary.sent + summary.failed + summary.uncertain;
      return t("sendingHeading", { done, total: summary.total });
    }
    if (summary.allSent) {
      return t("resultAllSentTitle", { count: summary.total });
    }
    if (summary.hasFailures && summary.hasUncertain) {
      return t("resultMixedTitle", {
        sent: summary.sent,
        failed: summary.failed,
        uncertain: summary.uncertain,
      });
    }
    if (summary.hasUncertain) {
      return t("resultUncertainTitle", {
        sent: summary.sent,
        uncertain: summary.uncertain,
      });
    }
    return t("resultPartialTitle", {
      sent: summary.sent,
      failed: summary.failed,
    });
  };

  const unselectedCount = Math.max(0, recipients.length - (frozenBatch?.entries.length ?? 0));

  return (
    <div
      ref={containerRef}
      className="the-world-muster-note"
      data-testid="world-muster-note-panel"
      data-muster-note-phase={phase}
      role="region"
      aria-label={t("title")}
    >
      {phase === "compose" ? (
        <>
          <div className="the-world-muster-note-body">
            <div className="the-world-muster-note-intro">
              <p className="the-world-muster-note-subtitle">{t("subtitle")}</p>
            </div>

            <div className="the-world-muster-note-section">
              <div className="the-world-muster-note-section-head">
                <div className="the-world-muster-note-label-group">
                  <span className="the-world-muster-note-label">{t("recipientsHeading")}</span>
                  <span className="the-world-muster-note-count" data-testid="world-muster-note-selected-count">
                    {t("selectedCount", {
                      selected: selectedRecipients.length,
                      total: recipients.length,
                    })}
                  </span>
                </div>
                {recipients.length > 0 ? (
                  <div className="the-world-muster-note-quick-actions">
                    <button
                      type="button"
                      className="the-world-muster-note-chip-btn"
                      data-testid="world-muster-note-select-all"
                      disabled={selectedRecipients.length === recipients.length}
                      onClick={handleSelectAll}
                    >
                      {t("selectAllBtn")}
                    </button>
                    {agendaRecipientIds.length > 0 && agendaRecipientIds.length < recipients.length ? (
                      <button
                        type="button"
                        className="the-world-muster-note-chip-btn"
                        data-testid="world-muster-note-select-agenda"
                        onClick={handleSelectAgendaOnly}
                      >
                        {t("selectAgendaBtn", { count: agendaRecipientIds.length })}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="the-world-muster-note-chip-btn"
                      data-testid="world-muster-note-clear-all"
                      disabled={selectedRecipients.length === 0}
                      onClick={handleClearAll}
                    >
                      {t("clearAllBtn")}
                    </button>
                  </div>
                ) : null}
              </div>

              {recipients.length === 0 ? (
                <p className="the-world-muster-note-empty">{t("noRecipients")}</p>
              ) : (
                <div
                  className="the-world-muster-note-grid"
                  role="group"
                  aria-label={t("recipientsHeading")}
                >
                  {recipients.map((recipient) => {
                    const checked = selectedIds.has(recipient.commodoreId);
                    return (
                      <label
                        key={recipient.commodoreId}
                        className={`the-world-muster-note-recipient${checked ? " is-selected" : ""}`}
                        data-testid={`world-muster-note-recipient-${recipient.commodoreId}`}
                      >
                        <input
                          type="checkbox"
                          className="the-world-muster-note-checkbox"
                          checked={checked}
                          onChange={() => handleToggleRecipient(recipient.commodoreId)}
                        />
                        {renderRecipientAvatar(recipient, weatherMode, commodoreGifts)}
                        <span className="the-world-muster-note-recipient-name" title={recipient.name}>
                          {recipient.name}
                        </span>
                        {recipient.hasAgenda ? (
                          <span className="the-world-muster-note-agenda-tag">{t("agendaTag")}</span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="the-world-muster-note-section">
              <label className="the-world-muster-note-label" htmlFor="world-muster-note-input">
                {t("messageLabel")}
              </label>
              <textarea
                id="world-muster-note-input"
                ref={textareaRef}
                className="the-world-muster-note-textarea"
                data-testid="world-muster-note-textarea"
                value={draftText}
                placeholder={t("messagePlaceholder")}
                onChange={(e) => setDraftText(e.target.value)}
                rows={3}
              />
            </div>
          </div>

          <footer className="the-world-muster-note-footer">
            <div className="the-world-muster-note-footer-left">
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                data-testid="world-muster-note-cancel"
                onClick={handleCloseExplicit}
              >
                {t("cancelBtn")}
              </button>
            </div>
            <div className="the-world-muster-note-footer-right">
              <button
                type="button"
                className="the-world-standup-primary-btn"
                data-testid="world-muster-note-review"
                disabled={!canProceedToConfirm}
                onClick={handleReview}
              >
                <WorldIcon name="note" size={13} tone="inherit" />
                <span>{t("reviewBtn")}</span>
              </button>
            </div>
          </footer>
        </>
      ) : phase === "confirm" && frozenBatch ? (
        <>
          <div
            className="the-world-muster-note-body"
            data-testid="world-muster-note-confirm-panel"
          >
            <div className="the-world-muster-note-confirm-banner">
              <strong className="the-world-muster-note-confirm-title">{t("confirmHeading")}</strong>
              <p className="the-world-muster-note-confirm-desc">
                {unselectedCount > 0
                  ? t("confirmNotice", {
                    count: frozenBatch.entries.length,
                    unselected: unselectedCount,
                  })
                  : t("confirmNoticeAll", { count: frozenBatch.entries.length })}
              </p>
            </div>

            <div className="the-world-muster-note-section">
              <span className="the-world-muster-note-label">
                {t("confirmTargetsLabel", { count: frozenBatch.entries.length })}
              </span>
              <div className="the-world-muster-note-target-pills">
                {frozenBatch.entries.map(({ recipient }) => (
                  <span
                    key={recipient.commodoreId}
                    className="the-world-muster-note-target-pill"
                    data-testid={`world-muster-note-confirm-target-${recipient.commodoreId}`}
                  >
                    {renderRecipientAvatar(recipient, weatherMode, commodoreGifts)}
                    <span>{recipient.name}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="the-world-muster-note-section">
              <span className="the-world-muster-note-label">{t("confirmMessageLabel")}</span>
              <pre
                className="the-world-muster-note-preview-box"
                data-testid="world-muster-note-confirm-message"
              >
                {frozenBatch.message}
              </pre>
            </div>
          </div>

          <footer className="the-world-muster-note-footer">
            <div className="the-world-muster-note-footer-left">
              <button
                type="button"
                className="the-world-standup-primary-btn"
                data-testid="world-muster-note-confirm-send"
                onClick={handleConfirmSend}
              >
                <WorldIcon name="mail" size={13} tone="inherit" />
                <span>{t("confirmSendBtn", { count: frozenBatch.entries.length })}</span>
              </button>
            </div>
            <div className="the-world-muster-note-footer-right">
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                data-testid="world-muster-note-confirm-back"
                onClick={handleBackToCompose}
              >
                {t("confirmBackBtn")}
              </button>
            </div>
          </footer>
        </>
      ) : frozenBatch && summary ? (
        <>
          <div
            className="the-world-muster-note-body"
            data-testid="world-muster-note-result-panel"
          >
            <div
              className={`the-world-muster-note-summary-banner${
                phase === "result" && summary.allSent
                  ? " is-success"
                  : phase === "result" && (summary.hasFailures || summary.hasUncertain)
                    ? " is-warn"
                    : ""
              }`}
            >
              <strong className="the-world-muster-note-confirm-title" data-testid="world-muster-note-result-title">
                {renderResultHeading()}
              </strong>
              <p className="the-world-muster-note-confirm-desc">
                {phase === "sending"
                  ? t("sendingNotice")
                  : summary.hasUncertain
                    ? t("resultUncertainHint")
                    : t("resultFollowupHint")}
              </p>
            </div>

            <div className="the-world-muster-note-section">
              <span className="the-world-muster-note-label">{t("frozenMessageLabel")}</span>
              <pre
                className="the-world-muster-note-preview-box"
                data-testid="world-muster-note-result-message"
              >
                {frozenBatch.message}
              </pre>
            </div>

            <ul className="the-world-muster-note-result-list">
              {frozenBatch.entries.map((entry) => {
                const formatFailedReason = (code: string | undefined): string => {
                  switch (code) {
                    case "commodore_disabled":
                      return t("reasonCommodoreDisabled");
                    case "commodore_inactive":
                      return t("reasonCommodoreInactive");
                    case "unknown_commodore":
                    case "mention_target_gone":
                      return t("reasonUnknownCommodore");
                    case "invalid_request":
                      return t("reasonInvalidRequest");
                    case "unavailable":
                      return t("reasonUnavailable");
                    default:
                      return t("reasonGenericRejected");
                  }
                };
                const detailText = entry.status === "uncertain"
                  ? t("uncertainRowHint")
                  : entry.status === "failed"
                    ? formatFailedReason(entry.error)
                    : null;
                return (
                  <li
                    key={entry.recipient.commodoreId}
                    className={`the-world-muster-note-result-row is-${entry.status}`}
                    data-testid={`world-muster-note-result-row-${entry.recipient.commodoreId}`}
                    data-delivery-status={entry.status}
                  >
                    <div className="the-world-muster-note-result-main">
                      {renderRecipientAvatar(entry.recipient, weatherMode, commodoreGifts)}
                      <div className="the-world-muster-note-result-copy">
                        <div className="the-world-muster-note-result-name-line">
                          <span className="the-world-muster-note-result-name">{entry.recipient.name}</span>
                          <span className={`the-world-muster-note-status is-${entry.status}`}>
                            {renderStatusLabel(entry)}
                          </span>
                        </div>
                        {detailText ? (
                          <span className="the-world-muster-note-result-detail">
                            {detailText}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="the-world-muster-note-chat-btn"
                      data-testid={`world-muster-note-open-chat-${entry.recipient.commodoreId}`}
                      aria-label={t("openChatAria", { name: entry.recipient.name })}
                      disabled={phase === "sending"}
                      onClick={() => onOpenChat(entry.recipient.actorId, frozenBatchRef.current)}
                    >
                      <WorldIcon name="chat" size={11} tone="cerulean" />
                      <span>{t("openChatBtn")}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <footer className="the-world-muster-note-footer">
            <div className="the-world-muster-note-footer-left">
              <button
                type="button"
                className="the-world-standup-secondary-btn"
                data-testid="world-muster-note-new"
                disabled={phase === "sending"}
                onClick={handleStartNewNote}
              >
                {t("newNoteBtn")}
              </button>
            </div>
            <div className="the-world-muster-note-footer-right">
              {summary.hasFailures ? (
                <button
                  type="button"
                  className="the-world-standup-secondary-btn"
                  data-testid="world-muster-note-retry-failed"
                  disabled={phase === "sending"}
                  onClick={handleRetryFailed}
                >
                  <WorldIcon name="retry" size={12} tone="inherit" />
                  <span>
                    {phase === "sending"
                      ? t("retryingBtn")
                      : t("retryFailedBtn", { count: summary.failed })}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                className="the-world-standup-primary-btn"
                data-testid="world-muster-note-done"
                disabled={phase === "sending"}
                onClick={handleCloseExplicit}
              >
                {t("doneBtn")}
              </button>
            </div>
          </footer>
        </>
      ) : null}
    </div>
  );
});
