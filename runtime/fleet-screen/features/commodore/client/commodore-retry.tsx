import { useMemo } from "react";
import { commodoreCliCause } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import type { CommodoreRunStatus, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import { clockTime, failureWord } from "./commodore-chat.js";
import { retryCommodore, retryCommodoreNewSession, skipCommodoreFailed, useCommodoreRecovery } from "./commodore-state.js";
import type { getT } from "./i18n/index.js";

type Failure = Extract<CommodoreTranscriptEntry, { kind: "error" }>;

// POST 완료는 턴 성공이 아니다. 같은 재시도 턴의 result가 있어야 실패 자리를 결과로 바꾼다.
function retryHistory(entries: readonly CommodoreTranscriptEntry[]) {
  const completed = new Set<string>();
  let failure: Failure | undefined;
  let turn: string | undefined;
  let newMessage = false;
  for (const entry of entries) {
    if (entry.kind === "error") {
      newMessage = false;
      failure = commodoreCliCause(entry.code) ? undefined : entry;
      turn = undefined;
    } else if (failure && entry.kind === "message") {
      newMessage = true;
    } else if (failure && entry.kind === "wake") {
      const manual = entry.reasons.some(reason => reason.split(":")[0] === "retry");
      const scheduled = !newMessage && failure.retryAt && entry.at >= failure.retryAt
        && (entry.source === "human" || entry.source === "mixed");
      if (!turn && entry.turnId && !entry.admiralDelegationId && !entry.taskforceId && (manual || scheduled)) {
        turn = entry.turnId;
      } else {
        failure = undefined;
        turn = undefined;
      }
    } else if (failure && entry.kind === "result") {
      if (turn && turn === entry.turnId && entry.outcome === "ok") completed.add(`c${failure.seq}`);
      failure = undefined;
      turn = undefined;
    } else if (entry.kind === "skipped" || entry.kind === "undelivered") {
      failure = undefined;
      turn = undefined;
    }
  }
  return { completed, failure, turn };
}

export function useRetryCards(
  id: string,
  t: ReturnType<typeof getT>,
  entries: readonly CommodoreTranscriptEntry[],
  items: readonly AgentConversationEntry[],
  run: CommodoreRunStatus | undefined,
  readOnly: boolean,
  clearFailure: () => void,
  fail: (error: unknown) => void,
) {
  const recovery = useCommodoreRecovery(id);
  const history = useMemo(() => retryHistory(entries), [entries]);
  return useMemo(() => {
    const { failure, turn, completed } = history;
    const waiting = (run?.phase === "error" || run?.phase === "retrying") && !commodoreCliCause(run.reason);
    const running = recovery === "retry" || (!!turn && run?.phase === "turn" && run.turn?.turnId === turn);
    const anchor = failure ? `c${failure.seq}` : null;
    const act = (action: typeof retryCommodore) => {
      clearFailure();
      void action(id).catch(fail);
    };
    const card = !readOnly && (waiting || (running && failure)) ? (
      <div className="objectives-commodore-retry commodore-retry-card" role="status" aria-live="polite">
        <strong>{t(running ? "commodore.retry.running" : "commodore.retry.failed")}</strong>
        <div className="commodore-retry-body">
          <span>{running ? t("commodore.retry.progress") : failureWord(t, run?.reason, failure?.detail)}
            {!running && run?.nextWakeAt ? ` · ${t("commodore.drawer.retryAt", { time: clockTime(run.nextWakeAt) })}` : null}
          </span>
          <button type="button" className="fc-btn fc-btn--secondary" disabled={!!running || !!recovery} onClick={() => act(retryCommodore)}>
            {t(running ? "commodore.retry.running" : "commodore.retry.action")}
          </button>
        </div>
        {!running ? <div className="objectives-commodore-retry-actions">
          <button type="button" className="objectives-commodore-text-button" disabled={!!recovery} onClick={() => act(retryCommodoreNewSession)}>
            {t("commodore.drawer.retryNewSession")}
          </button>
          {run?.failedMessage ? <button type="button" className="objectives-commodore-text-button" disabled={!!recovery} onClick={() => act(skipCommodoreFailed)}>
            {t("commodore.drawer.skipFailed")}
          </button> : null}
        </div> : null}
      </div>
    ) : null;
    let inline = false;
    const rows = completed.size > 0 || (card && failure) ? items.map(item => {
      if (item.kind !== "note" || item.tone !== "warn") return item;
      if (card && item.id === anchor) {
        inline = true;
        return { ...item, render: card };
      }
      if (!completed.has(item.id)) return item;
      const text = t("commodore.retry.done");
      return { ...item, text, render: <div className="commodore-retry-card is-complete" role="status">
        <strong>{t("commodore.retry.result")}</strong>
        <span>{text}</span>
      </div> };
    }) : items;
    return { rows, card, inline };
  }, [id, t, items, history, run, recovery, readOnly, clearFailure, fail]);
}
