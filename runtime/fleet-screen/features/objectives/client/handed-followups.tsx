import { SwarmGlyph } from "./swarm-glyph.js";
/**
 * 사령관이 사람에게 넘긴 후속 후보 — 사령관 대화에 서는 카드. 사령관 질문 카드처럼 목표 이름을 머리에 싣고, 후보를 이 자리에서
 * 채택(후속 목표로 만들기)·폐기하거나 사령관에게 돌려준다. 채택은 목표를 완료하지 않으므로 검토 대기와 완료 뒤가 같은 길이다.
 * 열린 후보가 없어지면 넘김이 「사람이 답함」으로 끝나 카드가 내려간다.
 */

import { useEffect, useState, useSyncExternalStore } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";

import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { bandReason } from "./board-action-reasons.js";
import { FollowupCandidateList, FollowupDiscardedTrace } from "./followups-view.js";
import { discardedFollowups, newBatchId, openFollowups } from "./followups.js";
import { getT } from "./i18n/index.js";
import { LinkText } from "./link-text.js";
import { applyObjectiveResponse, findAnyObjective, objectivesApi, personHoldEnded, post, returnPersonHold, subscribeObjectiveOrFinished } from "./objectives-state.js";

export function HandedFollowupCard({ objectiveId, language, open, inline = false, hideReason = false, onEnded }: {
  readonly objectiveId: string;
  readonly language: ConsoleLocale;
  readonly open?: () => void;
  /** 목표 상세·카드 시트 안 인라인 마운트 — 중복 헤더와 대화 카드 여백을 걷는다. */
  readonly inline?: boolean;
  /** 상위 표면(결정 패킷 등)이 사령관 넘김 사유를 이미 머리에 보일 때 중복 띠를 숨긴다. */
  readonly hideReason?: boolean;
  /** 다른 곳에서 먼저 끝난 후속을 처리했다 — 카드는 곧 걷히므로 부르는 표면이 말한다. */
  readonly onEnded?: (() => void) | undefined;
}) {
  const read = () => findAnyObjective(objectiveId);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, read, read);
  const t = getT(language);
  /** 고른 후보와 고른 순간의 rev — 그새 고쳐진 후보는 선택에서 빠져 다시 읽고 고른다. */
  const [picks, setPicks] = useState<ReadonlyMap<string, number>>(new Map());
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setPicks(new Map()); setOpenId(null); setError(null); }, [objectiveId]);
  const hold = objective && !objective.removed ? livePersonHold(objective, "followup") : null;
  if (!objective || !hold) return null;
  const candidates = openFollowups(objective);
  const chosen = candidates.filter((candidate) => picks.get(candidate.id) === candidate.rev);
  const run = async (path: string, body: Record<string, unknown>) => {
    const api = objectivesApi();
    if (!api) throw new Error("objectives_unavailable");
    const result = await post<{ objective?: Objective }>(api, path, { objectiveId, language, ...body });
    if (result?.objective) applyObjectiveResponse(result.objective);
  };
  const guarded = (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void work()
      .catch(async (failure: unknown) => {
        if (onEnded && await personHoldEnded(objectiveId, "followup")) onEnded();
        else setError(t("objectives.band.failedAction", { reason: bandReason(t, failure) }));
      })
      .finally(() => setBusy(false));
  };
  const adopt = () => {
    if (chosen.length === 0) return;
    guarded(async () => {
      await run("/followup/adopt", { batchId: newBatchId(), followups: chosen.map(({ id, rev }) => ({ id, rev })) });
      setPicks(new Map());
    });
  };
  return (
    <section className={`group-card is-decision objectives-handed-followup${inline ? " is-inline" : ""}`} aria-label={`${objective.title} — ${t("objectives.followup.title")}`}>
      {inline ? null : (
        <div className="group-card-head">
          <span className="group-card-who"><SwarmGlyph mode={objective.executionMode} />{`${objective.title} · ${t("objectives.followup.title")}`}</span>
          {open ? <button type="button" className="group-chat-link" onClick={open}>{t("objectives.composer.reveal")}</button> : null}
        </div>
      )}
      {hideReason ? null : (
        <div className="group-card-handed"><span className="group-card-handed-label">{t("objectives.decision.handed")}</span><LinkText text={hold.reason} /></div>
      )}
      <FollowupCandidateList
        candidates={candidates}
        selectable
        rowDiscard
        selection={new Set(chosen.map((candidate) => candidate.id))}
        t={t}
        idPrefix={`handed-${objectiveId}`}
        openId={openId}
        onOpenChange={setOpenId}
        onToggleCheck={(candidateId, checked) => {
          const rev = candidates.find((candidate) => candidate.id === candidateId)?.rev ?? 1;
          setPicks((current) => { const next = new Map(current); if (checked) next.set(candidateId, rev); else next.delete(candidateId); return next; });
          setError(null);
        }}
        onDiscard={(candidateId) => guarded(() => run("/followup/discard", { candidateId }))}
      />
      <FollowupDiscardedTrace discarded={discardedFollowups(objective)} t={t} />
      <div className="group-card-foot">
        {error ? <span className="group-card-error" role="alert">{error}</span>
          : <span className="group-card-route">{t(chosen.length === 0 ? "objectives.followup.adoptEmpty" : "objectives.followup.adoptSome", { k: chosen.length, n: candidates.length })}</span>}
        <button type="button" className="group-card-send is-quiet" disabled={busy} onClick={() => guarded(() => returnPersonHold(objectiveId, "followup"))}>{t("objectives.decision.giveBack")}</button>
        <button type="button" className="group-card-send" disabled={busy || chosen.length === 0} aria-busy={busy || undefined} onClick={adopt}>{t("objectives.followup.adopt")}</button>
      </div>
    </section>
  );
}
