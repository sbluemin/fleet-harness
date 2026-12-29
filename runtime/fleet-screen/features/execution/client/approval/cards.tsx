import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import type { ApprovalDecision } from "@fleet-console/protocol/foundation/approval/contract";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { getActiveServer, selectActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import type { CoreMessageKey } from "../../../../core/client/src/i18n/messages/index.js";

import { wordDiff } from "./diff.js";
import { answerApproval, DECISION_NOTICE } from "./store.js";
import { extendBrowserHandoff, openBrowserHandoffTab, returnBrowserHandoff, type BrowserHandoffItem } from "../../../browser/client/browser-surface.js";

export const HOLD_SECONDS = 240;
export const LOW_SECONDS = 30;

export function ignoreApprovalRepeat(event: KeyboardEvent<HTMLElement>): void {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
}

export function useApprovalAnswer(id: string, onAnswered?: () => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"failed" | "experiment_disabled" | null>(null);
  // 카드가 그려진 자리의 서버로 답한다. 더 월드에는 여러 머신의 카드가 함께 선다.
  const server = useOptionalActiveServerStore();
  const answer = (decision: ApprovalDecision) => () => {
    if (pending) return;
    setPending(true);
    setError(null);
    void answerApproval(id, decision, server)
      .then(() => { onAnswered?.(); })
      .catch((caught: unknown) => setError(caught instanceof Error && caught.message === "experiment_disabled" ? "experiment_disabled" : "failed"))
      .finally(() => setPending(false));
  };
  return { pending, error, answer };
}

export function LifeRing({ seconds, total = HOLD_SECONDS }: { readonly seconds?: number; readonly total?: number }) {
  if (seconds === undefined) return <span className="approval-life is-pin" aria-hidden="true" />;
  const low = seconds <= LOW_SECONDS;
  const portion = Math.max(0, Math.min(1, seconds / Math.max(1, total)));
  return (
    <span className={`approval-life${low ? " is-low" : ""}`} style={{ ["--p" as string]: String(portion) }} aria-hidden="true">
      <svg viewBox="0 0 16 16"><circle className="track" cx="8" cy="8" r="6" fill="none" strokeWidth="2" /><circle className="arc" cx="8" cy="8" r="6" fill="none" strokeWidth="2" /></svg>
    </span>
  );
}

export function formatApprovalTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(Math.max(0, seconds) % 60).padStart(2, "0")}`;
}

export function approvalSecondsLeft(expiresAt: number | undefined, now: number): number | undefined {
  if (expiresAt === undefined) return undefined;
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

function Pieces({ pieces }: { readonly pieces: readonly { readonly text: string; readonly mark: "same" | "del" | "ins" }[] }) {
  return <>{pieces.map((piece, index) => piece.mark === "same" ? <span key={index}>{piece.text}</span> : piece.mark === "del" ? <del key={index}>{piece.text}</del> : <ins key={index}>{piece.text}</ins>)}</>;
}

export function ApprovalDiff({ now, after, nowLabel, afterLabel, none, afterNone }: {
  readonly now: string | null;
  readonly after: string | null;
  readonly nowLabel: string;
  readonly afterLabel: string;
  readonly none: string;
  readonly afterNone?: string;
}) {
  const compared = useMemo(() => (now !== null && after !== null ? wordDiff(now, after) : null), [now, after]);
  return (
    <div className="approval-diff">
      <div className="approval-diff-line">
        <span className="approval-diff-tag">{nowLabel}</span>
        <span className="approval-diff-body">{now === null ? <span className="approval-none">{none}</span> : compared ? <Pieces pieces={compared.before} /> : now}</span>
      </div>
      <div className="approval-diff-line is-after">
        <span className="approval-diff-tag">{afterLabel}</span>
        <span className="approval-diff-body">{after === null ? <span className="approval-none">{afterNone ?? none}</span> : compared ? <Pieces pieces={compared.after} /> : after}</span>
      </div>
    </div>
  );
}

export function ApprovalCardFrame({ titleId, glyph, title, from, life, children, replaced }: {
  readonly titleId: string;
  readonly glyph: ReactNode;
  readonly title: ReactNode;
  readonly from?: ReactNode;
  readonly life?: ReactNode;
  readonly children: ReactNode;
  readonly replaced?: boolean;
}) {
  const t = useT();
  return (
    <article className="approval-card" role="group" aria-labelledby={titleId} onKeyDown={ignoreApprovalRepeat}>
      <div className="approval-card-top">
        <span className="approval-glyph" aria-hidden="true">{glyph}</span>
        <span className="approval-card-head">
          <span className="approval-card-title" id={titleId}>{title}</span>
          {from ? <span className="approval-card-from">{from}</span> : null}
        </span>
        {life ?? null}
      </div>
      {children}
      {replaced ? <p className="approval-replaced">{t("approval.replaced")}</p> : null}
    </article>
  );
}

export function ApprovalActions({ pending, error, primary, primaryLabel, secondaryLabel, onPrimary, onSecondary, effect, extra }: {
  readonly pending: boolean;
  readonly error: "failed" | "experiment_disabled" | null;
  readonly primary: boolean;
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
  readonly onPrimary: () => void;
  readonly onSecondary: () => void;
  readonly effect?: string;
  /** 거절·승인 앞에 놓이는 호스트 주입 액션. 비우면 아무것도 그리지 않는다. */
  readonly extra?: ReactNode;
}) {
  const t = useT();
  return (
    <>
      <div className="approval-actions">
        {effect ? <p className="approval-effect">{effect}</p> : null}
        <span className="approval-action-btns">
          {extra ?? null}
          <button type="button" className="approval-btn" disabled={pending} onClick={onSecondary}>{secondaryLabel}</button>
          <button type="button" className={`approval-btn${primary ? " is-primary" : ""}`} disabled={pending} onClick={onPrimary}>{primaryLabel}</button>
        </span>
      </div>
      {error ? <p className="approval-error" role="alert">{t(error === "experiment_disabled" ? "approval.experimentOff" : "approval.failed")}</p> : null}
    </>
  );
}

export function ApprovalComputerCard({ id, objectiveId, expiresAt, now, lead, actions, onAnswered }: {
  readonly id: string;
  readonly objectiveId: string;
  readonly expiresAt: number;
  readonly now: number;
  readonly lead?: string;
  readonly actions?: ReactNode;
  readonly onAnswered?: () => void;
}) {
  const t = useT();
  const state = useConsoleState();
  const objective = state.objectiveRecords.find((record) => record.id === objectiveId);
  const { pending, error, answer } = useApprovalAnswer(id, onAnswered);
  const left = approvalSecondsLeft(expiresAt, now) ?? 0;
  const low = left <= LOW_SECONDS;
  return (
    <ApprovalCardFrame
      titleId={`approval-computer-${id}`}
      glyph={<ComputerGlyph />}
      title={t("approval.computerTitle")}
      from={objective?.title ? <><SwarmGlyph mode={objective.executionMode} />{t("approval.computerFrom", { title: objective.title })}</> : undefined}
      life={<span className={`approval-card-life${low ? " is-low" : ""}`}><LifeRing seconds={left} /><span className="num">{t("approval.remaining", { time: formatApprovalTime(left) })}</span></span>}
    >
      <p className="approval-lead">{lead ?? t("approval.computerLead")}</p>
      <ApprovalActions
        pending={pending}
        error={error}
        primary
        secondaryLabel={t("approval.deny")}
        primaryLabel={t("approval.always")}
        onSecondary={answer("declined")}
        onPrimary={answer("always")}
        effect={t("approval.computerEffect")}
        extra={actions}
      />
    </ApprovalCardFrame>
  );
}

export function toastText(t: (key: CoreMessageKey) => string, toast: { readonly status: string; readonly reason?: string; readonly type: string }): string {
  if (toast.type === DECISION_NOTICE) return t(toast.status === "withdrawn" ? "approval.toast.decisionWithdrawn" : "approval.toast.decisionEnded");
  if (toast.reason === "item-removed") return t("approval.toast.itemRemoved");
  if (toast.reason === "replaced") return t("approval.toast.replaced");
  if (toast.status === "approved") return t(toast.type === "computer.use" ? "approval.toast.approvedComputer" : "approval.toast.approvedDesc");
  if (toast.status === "rejected") return t("approval.toast.rejected");
  if (toast.status === "expired") return t("approval.toast.expired");
  return t("approval.toast.withdrawn");
}

export function announceText(t: (key: CoreMessageKey) => string, type: string): string {
  if (type === "computer.use") return t("approval.announce.computer");
  return t("approval.announce.desc");
}

function ComputerGlyph() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="2" y="3" width="12" height="8" rx="1.5" /><path d="M6 14h4M8 11v3" /></svg>;
}

export function ApprovalBrowserHandoffCard({ handoff, now, onOpenTab, actions, onReturned }: {
  readonly handoff: BrowserHandoffItem;
  readonly now: number;
  readonly onOpenTab?: () => void;
  readonly actions?: ReactNode;
  readonly onReturned?: () => void;
}) {
  const t = useT();
  const [pending, setPending] = useState(false);
  const server = useOptionalActiveServerStore() ?? undefined;
  const left = approvalSecondsLeft(handoff.expiresAt, now);
  const low = left !== undefined && left <= LOW_SECONDS;
  const tabLabel = handoff.tabTitle
    ? (handoff.tabDisambiguator !== undefined
        ? `${handoff.tabTitle} · ${t("approval.browserTabDisambiguator", { n: String(handoff.tabDisambiguator) })}`
        : handoff.tabTitle)
    : undefined;
  const fromParts = [handoff.actor || handoff.spaceLabel, tabLabel].filter(Boolean);
  return (
    <ApprovalCardFrame
      titleId={`approval-browser-${handoff.spaceId}`}
      glyph={<BrowserGlyph />}
      title={t("approval.browserTitle")}
      from={fromParts.length > 0 ? fromParts.join(" · ") : undefined}
      life={left !== undefined ? (
        <span className={`approval-card-life${low ? " is-low" : ""}`}>
          <LifeRing seconds={left} />
          <span className="num">{t("approval.remaining", { time: formatApprovalTime(left) })}</span>
        </span>
      ) : <span className="approval-card-life"><LifeRing /></span>}
    >
      <p className="approval-lead">{handoff.reason}</p>
      <div className="approval-actions">
        <p className="approval-effect">{t("approval.browserEffect")}</p>
        <span className="approval-action-btns">
          {actions ?? null}
          <button
            type="button"
            className="approval-btn"
            onClick={() => {
              if (server && server !== getActiveServer()) selectActiveServer(server);
              void openBrowserHandoffTab(handoff.spaceId, handoff.tabId);
              onOpenTab?.();
            }}
          >
            {t("approval.browserOpen")}
          </button>
          {handoff.expiresAt !== undefined ? (
            <button
              type="button"
              className="approval-btn"
              disabled={pending}
              onClick={() => {
                setPending(true);
                void extendBrowserHandoff(handoff.spaceId, undefined, server).finally(() => setPending(false));
              }}
            >
              {t("approval.browserExtend")}
            </button>
          ) : null}
          <button
            type="button"
            className="approval-btn"
            disabled={pending}
            onClick={() => {
              setPending(true);
              void returnBrowserHandoff(handoff.spaceId, "incomplete", server)
                .then((ok) => { if (ok) onReturned?.(); })
                .finally(() => setPending(false));
            }}
          >
            {t("approval.browserReturnIncomplete")}
          </button>
          <button
            type="button"
            className="approval-btn is-primary"
            disabled={pending}
            onClick={() => {
              setPending(true);
              void returnBrowserHandoff(handoff.spaceId, "completed", server)
                .then((ok) => { if (ok) onReturned?.(); })
                .finally(() => setPending(false));
            }}
          >
            {t("approval.browserReturnCompleted")}
          </button>
        </span>
      </div>
    </ApprovalCardFrame>
  );
}

function BrowserGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <path d="M2.2 8h11.6M8 2a9.5 9.5 0 0 1 0 12M8 2a9.5 9.5 0 0 0 0 12" />
    </svg>
  );
}

export function DescriptionGlyph() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 4h10M3 8h6M3 12h4" /><path d="m10.5 12.5 3-3-1.5-1.5-3 3V12.5z" /></svg>;
}
