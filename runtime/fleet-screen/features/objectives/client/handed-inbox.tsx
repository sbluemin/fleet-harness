/**
 * 사령관 대기함에서 펼친 기준·검토 — 지휘관 채팅 카드가 하던 제자리 처리. 후속은 `HandedFollowupCard`가 그대로 그린다.
 * 넘긴 이유와 목표 이름은 대기함 줄이 보이므로 여기에는 답하는 단추만 둔다.
 */

import { useEffect, useState, useSyncExternalStore } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";

import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import type { Objective, PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { bandReason } from "./board-action-reasons.js";
import { FollowupCandidateList, FollowupDiscardedTrace } from "./followups-view.js";
import { discardedFollowups, isFollowupSelectable, newBatchId, openFollowups, reviewSubKey, steeredEdits } from "./followups.js";
import { HandedActions } from "./handed-actions.js";
import { getT } from "./i18n/index.js";
import { ReviewSummary, reviewInfo } from "./swarm-review.js";
import { LinkText } from "./link-text.js";
import { ENDED_HOLD_CODE, findAnyObjective, personHoldEnded, subscribeObjectiveOrFinished, writeObjective } from "./objectives-state.js";

export function HandedInboxDetail({ objectiveId, kind, language, onEnded, summaryShown = false }: {
  readonly summaryShown?: boolean;
  readonly objectiveId: string;
  readonly kind: Exclude<PersonHoldTarget, "followup">;
  readonly language: ConsoleLocale;
  /** 다른 곳에서 먼저 끝난 항목을 처리했다 — 카드는 곧 걷히므로 부르는 표면이 말한다. */
  readonly onEnded?: (() => void) | undefined;
}) {
  const server = useOptionalActiveServerStore() ?? undefined;
  const read = () => findAnyObjective(objectiveId, server);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, read, read);
  if (!objective || objective.removed || !livePersonHold(objective, kind)) return null;
  return kind === "criteria"
    ? <CriteriaDetail objective={objective} language={language} onEnded={onEnded} />
    : <ReviewDetail summaryShown={summaryShown} objective={objective} language={language} onEnded={onEnded} />;
}

async function holdPost(objectiveId: string, language: ConsoleLocale, path: string, body: Record<string, unknown>, server: ServerStore | undefined): Promise<void> {
  const result = await writeObjective<{ objective?: Objective; repeated?: boolean }>(path, { objectiveId, language, ...body }, server);
  if (result?.repeated) throw new Error(ENDED_HOLD_CODE);
}

/**
 * 한 줄 결정의 빠른 답 — 한 번에 끝나는 경우만 단추를 세운다. 기준은 모두 승인(제안이 하나면 그 승인), 검토는 후속 후보가 없고
 * 막힘이 없을 때의 완료다. 개별 승인·거절·메모·돌려주기와 후속 고르기는 펼친 카드(`HandedInboxDetail`)가 맡는다.
 * 좁은 폭에서는 제목이 읽히도록 체크 아이콘만 남는다(이름은 `aria-label`·`title`).
 */
export function HandedInboxQuick({ objectiveId, kind, language, onFailed }: {
  readonly objectiveId: string;
  readonly kind: Exclude<PersonHoldTarget, "followup">;
  readonly language: ConsoleLocale;
  readonly onFailed: (error: unknown) => void;
}) {
  const server = useOptionalActiveServerStore() ?? undefined;
  const read = () => findAnyObjective(objectiveId, server);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, read, read);
  const t = getT(language);
  const [busy, setBusy] = useState(false);
  if (!objective || objective.removed || !livePersonHold(objective, kind)) return null;
  let label: string;
  let path: string;
  let body: Record<string, unknown> = {};
  if (kind === "criteria") {
    const proposals = objective.criteriaProposals;
    if (objective.done || proposals.length === 0) return null;
    if (proposals.length === 1) { label = t("objectives.proposal.approve"); path = "/criterion/approve"; body = { proposalId: proposals[0]!.id }; }
    else { label = t("objectives.criteria.approveAll"); path = "/criterion/approve-all"; }
  } else {
    const hasCandidates = isFollowupSelectable(objective) && openFollowups(objective).length > 0;
    if (hasCandidates || objective.criteriaProposals.length > 0 || steeredEdits(objective)) return null;
    label = t("objectives.review.complete");
    path = "/objective/complete";
  }
  const run = () => {
    if (busy) return;
    setBusy(true);
    void holdPost(objectiveId, language, path, body, server)
      .catch(async (failure: unknown) => onFailed(await personHoldEnded(objectiveId, kind, server) ? new Error(ENDED_HOLD_CODE) : failure))
      .finally(() => setBusy(false));
  };
  return (
    <button type="button" className="commodore-decision-quick is-primary has-icon" disabled={busy} aria-busy={busy || undefined} aria-label={label} title={label} onClick={run}>
      <svg className="commodore-decision-quick-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
      <span className="commodore-decision-quick-label">{label}</span>
    </button>
  );
}

function useHoldActions(objectiveId: string, language: ConsoleLocale, target: Exclude<PersonHoldTarget, "followup">, onEnded: (() => void) | undefined) {
  const t = getT(language);
  const server = useOptionalActiveServerStore() ?? undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setError(null); }, [objectiveId, target]);
  const run = async (path: string, body: Record<string, unknown>) => {
    await holdPost(objectiveId, language, path, body, server);
  };
  const guarded = (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void work()
      .catch(async (failure: unknown) => {
        if (onEnded && await personHoldEnded(objectiveId, target, server)) onEnded();
        else setError(t("objectives.band.failedAction", { reason: bandReason(t, failure) }));
      })
      .finally(() => setBusy(false));
  };
  return { t, busy, error, run, guarded };
}

function CriteriaDetail({ objective, language, onEnded }: { readonly objective: Objective; readonly language: ConsoleLocale; readonly onEnded: (() => void) | undefined }) {
  const { t, busy, error, run, guarded } = useHoldActions(objective.id, language, "criteria", onEnded);
  const [noteId, setNoteId] = useState<string | null>(null);
  const proposals = objective.criteriaProposals;
  const touchable = !objective.done;
  return (
    <div className="commodore-person-inbox-detail">
      {proposals.map((proposal) => {
        const index = proposal.target ? objective.criteria.findIndex((criterion) => criterion.id === proposal.target) : -1;
        const target = index >= 0 ? objective.criteria[index]! : null;
        const n = index + 1;
        const label = proposal.kind === "add" ? t("objectives.proposal.add") : t(proposal.kind === "revise" ? "objectives.proposal.revise" : proposal.kind === "recheck" ? "objectives.proposal.recheck" : "objectives.proposal.retire", { n });
        return (
          <div key={proposal.id} className="commodore-person-inbox-proposal" role="group" aria-label={label}>
            <p className="commodore-person-inbox-kindline">{label}</p>
            {proposal.kind === "revise" && target ? <del><LinkText text={target.text} /></del> : null}
            {proposal.kind === "retire" ? <del><LinkText text={target?.text ?? ""} /></del>
              : proposal.kind === "recheck" ? <p><LinkText text={target?.text ?? ""} /></p>
                : <p><LinkText text={proposal.text ?? ""} /></p>}
            {proposal.reason && (proposal.kind === "retire" || proposal.kind === "recheck") ? <p className="commodore-person-inbox-sub"><LinkText text={t("objectives.proposal.reason", { reason: proposal.reason })} /></p> : null}
            {touchable ? (
              <div className="commodore-person-inbox-acts">
                <button type="button" className="group-card-send is-quiet" disabled={busy} onClick={() => guarded(() => run("/criterion/reject", { proposalId: proposal.id }))}>{t("objectives.proposal.reject")}</button>
                <button type="button" className="group-card-send" disabled={busy} onClick={() => guarded(() => run("/criterion/approve", { proposalId: proposal.id }))}>{t("objectives.proposal.approve")}</button>
                <button type="button" className="group-card-send is-quiet" disabled={busy} aria-expanded={noteId === proposal.id} onClick={() => setNoteId((current) => current === proposal.id ? null : proposal.id)}>{t(proposal.annotation ? "objectives.proposal.annotateEdit" : "objectives.proposal.annotate")}</button>
              </div>
            ) : null}
            {noteId === proposal.id ? (
              <textarea
                className="commodore-person-inbox-note"
                rows={2}
                maxLength={300}
                defaultValue={proposal.annotation ?? ""}
                aria-label={t("objectives.proposal.annotationAria")}
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (value !== (proposal.annotation ?? "")) guarded(() => run("/criterion/annotate", { proposalId: proposal.id, annotation: value }));
                }}
              />
            ) : null}
          </div>
        );
      })}
      <HandedActions key={objective.id} objectiveId={objective.id} target="criteria" busy={busy} error={error} t={t} onRun={guarded}>
        {touchable && proposals.length > 1 ? <button type="button" className="group-card-send" disabled={busy} onClick={() => guarded(() => run("/criterion/approve-all", {}))}>{t("objectives.criteria.approveAll")}</button> : null}
      </HandedActions>
    </div>
  );
}

function ReviewDetail({ objective, language, onEnded, summaryShown }: { readonly summaryShown: boolean; readonly objective: Objective; readonly language: ConsoleLocale; readonly onEnded: (() => void) | undefined }) {
  const { t, busy, error, run, guarded } = useHoldActions(objective.id, language, "review", onEnded);
  const review = reviewInfo(objective);
  const candidates = openFollowups(objective);
  const selectable = isFollowupSelectable(objective);
  const [picks, setPicks] = useState<ReadonlyMap<string, number>>(new Map());
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => { setPicks(new Map()); setOpenId(null); }, [objective.id]);
  const chosen = candidates.filter((candidate) => picks.get(candidate.id) === candidate.rev);
  const blocked = objective.criteriaProposals.length > 0 || steeredEdits(objective);
  const complete = () => {
    if (blocked) return;
    guarded(async () => {
      if (!selectable || chosen.length === 0) await run("/objective/complete", {});
      else await run("/objective/complete", { batchId: newBatchId(), followups: chosen.map(({ id, rev }) => ({ id, rev })) });
      setPicks(new Map());
    });
  };
  return (
    <div className="commodore-person-inbox-detail">
      {!summaryShown && review.compact && <ReviewSummary objective={objective} t={t} />}
      {selectable && candidates.length > 0 ? (
        <>
          <FollowupCandidateList
            candidates={candidates}
            selectable
            rowDiscard={false}
            selection={new Set(chosen.map((candidate) => candidate.id))}
            t={t}
            idPrefix={`inbox-review-${objective.id}`}
            openId={openId}
            onOpenChange={setOpenId}
            onToggleCheck={(candidateId, checked) => {
              const rev = candidates.find((candidate) => candidate.id === candidateId)?.rev ?? 1;
              setPicks((current) => { const next = new Map(current); if (checked) next.set(candidateId, rev); else next.delete(candidateId); return next; });
            }}
          />
          <FollowupDiscardedTrace discarded={discardedFollowups(objective)} t={t} />
        </>
      ) : null}
      <HandedActions key={objective.id} objectiveId={objective.id} target="review" busy={busy} error={error} t={t} onRun={guarded}
        hint={blocked
          ? t(objective.criteriaProposals.length > 0 ? "objectives.followup.bodyGated" : "objectives.followup.bodyEdited")
          : selectable && chosen.length > 0 ? t("objectives.followup.sendSome", { k: chosen.length }) : review.compact ? "" : t(reviewSubKey(objective.executionMode, "objectives.review.sub"))}
      >
        <button type="button" className="group-card-send" disabled={busy || blocked} aria-busy={busy || undefined} onClick={complete}>{t(review.label)}</button>
      </HandedActions>
    </div>
  );
}
