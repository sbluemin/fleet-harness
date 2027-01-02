import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { TheWorldClientDeps } from "../deps.js";
import {
  createFrozenMusterNoteBatch,
  executeMusterNoteBatch,
  resolveMusterNoteRecipients,
  type MusterNoteDeliveryEntry,
  type MusterNoteDeliveryMode,
  type MusterNoteFrozenBatch,
} from "../standup/muster-note-delivery.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import { useCommodoreGifts } from "../world-store.js";
import { StandupFace } from "./decide/standup-face.js";
import { KitButton, KitStatus, type KitStatusKind } from "./kit/world-kit.js";
import { getMusterNoteT } from "./world-muster-note-i18n.js";
import "./decide/standup.css";

type MusterNotePhase = "compose" | "sending" | "result";

const STATUS_KIND: Readonly<Record<MusterNoteDeliveryEntry["status"], KitStatusKind>> = {
  pending: "idle",
  sending: "work",
  sent: "done",
  failed: "err",
  uncertain: "ask",
};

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

/**
 * 오늘의 한마디. 할 말을 먼저 적고 아래에서 받는 사람을 고른다. 받는 수를 보고 바로 보낸다.
 *
 * - 정할 것이 없는 사람까지 모두(`deps.readCommodores()`) 고를 수 있다.
 * - 보내는 순간 대상과 글을 고정하고 사령관마다 기존 대화에 한 번씩 보낸다.
 * - 누르는 즉시 잠근다. 다시 보낼 때는 확실히 실패한 사람에게만 보내고, 이미 갔을 수 있는 사람(`uncertain`)은 뺀다.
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
  const commodoreGifts = useCommodoreGifts();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);
  const dispatchLockRef = useRef(false);
  const [draftText, setDraftText] = useState("");
  const [phase, setPhase] = useState<MusterNotePhase>(() => (initialResultBatch ? "result" : "compose"));
  const [frozenBatch, setFrozenBatch] = useState<MusterNoteFrozenBatch | null>(() => initialResultBatch ?? null);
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

  // Esc는 점호를 닫지 않고 한마디만 닫는다. 쓰던 글이 있으면 입력칸에서 먼저 나온다. 보내는 중에는 잠근다.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (dispatchLockRef.current) return;
      const field = textareaRef.current;
      if (field && event.target === field && field.value.trim().length > 0) {
        field.blur();
        return;
      }
      handleCloseExplicit();
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  }, [handleCloseExplicit]);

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
  const canSend = selectedRecipients.length > 0 && trimmedDraft.length > 0;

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

  const handleSend = useCallback(() => {
    if (!canSend || dispatchLockRef.current) return;
    setFrozenBatchSynced(createFrozenMusterNoteBatch(trimmedDraft, selectedRecipients));
    void runDispatch("initial");
  }, [canSend, runDispatch, selectedRecipients, setFrozenBatchSynced, trimmedDraft]);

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

  const withGift = (recipient: MusterNoteDeliveryEntry["recipient"]) =>
    ({ ...recipient, avatarHat: recipient.avatarHat !== undefined ? recipient.avatarHat : (commodoreGifts[recipient.commodoreId] ?? null) });
  const reasonOf = (code: string | undefined): string => {
    switch (code) {
      case "commodore_disabled": return t("reasonCommodoreDisabled");
      case "commodore_inactive": return t("reasonCommodoreInactive");
      case "unknown_commodore":
      case "mention_target_gone": return t("reasonUnknownCommodore");
      case "invalid_request": return t("reasonInvalidRequest");
      case "unavailable": return t("reasonUnavailable");
      default: return t("reasonGenericRejected");
    }
  };
  const sending = phase === "sending";

  return (
    <div
      ref={containerRef}
      style={{ display: "contents" }}
      data-testid="world-muster-note-panel"
      data-muster-note-phase={phase}
      role="region"
      aria-label={t("title")}
    >
      {phase === "compose" ? (
        <>
          <div className="twk-scroll twk-note-body">
            <textarea
              ref={textareaRef}
              className="twk-area"
              data-testid="world-muster-note-textarea"
              autoFocus
              rows={3}
              value={draftText}
              placeholder={t("messagePlaceholder")}
              aria-label={t("messagePlaceholder")}
              onChange={(event) => setDraftText(event.target.value)}
            />
            <div className="twk-note-to">
              <b className="twk-sp" data-testid="world-muster-note-selected-count">{t("selectedCount", { selected: selectedRecipients.length })}</b>
              {recipients.length > 0 ? (
                <>
                  <KitButton size="sm" data-testid="world-muster-note-select-all" disabled={selectedRecipients.length === recipients.length} onClick={handleSelectAll}>{t("selectAllBtn")}</KitButton>
                  {agendaRecipientIds.length > 0 && agendaRecipientIds.length < recipients.length ? (
                    <KitButton size="sm" data-testid="world-muster-note-select-agenda" onClick={handleSelectAgendaOnly}>{t("selectAgendaBtn")}</KitButton>
                  ) : null}
                  <KitButton size="sm" data-testid="world-muster-note-clear-all" disabled={selectedRecipients.length === 0} onClick={handleClearAll}>{t("clearAllBtn")}</KitButton>
                </>
              ) : null}
            </div>
            {recipients.length === 0 ? (
              <p className="twk-sub">{t("noRecipients")}</p>
            ) : (
              <div className="twk-note-grid" role="group" aria-label={t("recipientsHeading")}>
                {recipients.map((recipient) => (
                  <button
                    key={recipient.commodoreId}
                    type="button"
                    role="checkbox"
                    aria-checked={selectedIds.has(recipient.commodoreId)}
                    title={recipient.name}
                    data-testid={`world-muster-note-recipient-${recipient.commodoreId}`}
                    onClick={() => handleToggleRecipient(recipient.commodoreId)}
                  >
                    <StandupFace entry={withGift(recipient)} size={22} />
                    <span className="twk-one">{recipient.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <footer className="twk-stand-foot">
            <KitButton data-testid="world-muster-note-cancel" onClick={handleCloseExplicit}>{t("cancelBtn")}</KitButton>
            <span className="twk-sp" />
            <KitButton icon="send" tone="pri" size="lg" data-testid="world-muster-note-send" disabled={!canSend} onClick={handleSend}>
              {t("sendBtn", { count: selectedRecipients.length })}
            </KitButton>
          </footer>
        </>
      ) : frozenBatch && summary ? (
        <>
          <div className="twk-scroll twk-note-body" data-testid="world-muster-note-result-panel">
            <h3 data-testid="world-muster-note-result-title" aria-live="polite">{renderResultHeading()}</h3>
            {sending ? null : <p className="twk-sub">{summary.hasUncertain ? t("resultUncertainHint") : t("resultFollowupHint")}</p>}
            <p className="twk-note-said" style={{ marginTop: 10 }} data-testid="world-muster-note-result-message">{frozenBatch.message}</p>
            <ul>
              {frozenBatch.entries.map((entry) => (
                <li
                  key={entry.recipient.commodoreId}
                  className="twk-row"
                  data-testid={`world-muster-note-result-row-${entry.recipient.commodoreId}`}
                  data-delivery-status={entry.status}
                >
                  <StandupFace entry={withGift(entry.recipient)} size={28} />
                  <b className="twk-one">{entry.recipient.name}</b>
                  <span className="twk-main twk-sub twk-one">{entry.status === "uncertain" ? t("uncertainRowHint") : entry.status === "failed" ? reasonOf(entry.error) : null}</span>
                  <span className="twk-acts">
                    <KitButton
                      size="sm"
                      data-testid={`world-muster-note-open-chat-${entry.recipient.commodoreId}`}
                      aria-label={t("openChatAria", { name: entry.recipient.name })}
                      disabled={sending}
                      onClick={() => onOpenChat(entry.recipient.actorId, frozenBatchRef.current)}
                    >
                      {t("openChatBtn")}
                    </KitButton>
                  </span>
                  <KitStatus kind={STATUS_KIND[entry.status]}>{renderStatusLabel(entry)}</KitStatus>
                </li>
              ))}
            </ul>
          </div>
          <footer className="twk-stand-foot">
            <KitButton data-testid="world-muster-note-new" disabled={sending} onClick={handleStartNewNote}>{t("newNoteBtn")}</KitButton>
            <span className="twk-sp" />
            {summary.hasFailures ? (
              <KitButton icon="retry" tone="soft" data-testid="world-muster-note-retry-failed" disabled={sending} onClick={handleRetryFailed}>
                {sending ? t("retryingBtn") : t("retryFailedBtn", { count: summary.failed })}
              </KitButton>
            ) : null}
            <KitButton tone="pri" size="lg" data-testid="world-muster-note-done" disabled={sending} onClick={handleCloseExplicit}>{t("doneBtn")}</KitButton>
          </footer>
        </>
      ) : null}
    </div>
  );
});
