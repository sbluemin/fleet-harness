import { createHash, randomUUID } from "node:crypto";
import {
  ADMIRAL_REPORT_LEVELS,
  type AdmiralAskAnswer, type AdmiralCommodoreObjectiveSummary, type AdmiralDelegation, type AdmiralDelegationEvidence,
  type AdmiralDelegationStatus, type AdmiralOpenAsk, type AdmiralReportLevel,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AdmiralCommodorePort, AdmiralObjectiveDetail, AdmiralObjectivesPort } from "./ports.js";
import { maskSensitiveText } from "./reports.js";
import type { AdmiralStore, DelegationTracking } from "./store.js";

export function linkedIds(item: AdmiralDelegation): string[] {
  return item.objectives?.map((row) => row.objectiveId) ?? [];
}

export function objectiveSummary(row: AdmiralObjectiveDetail): AdmiralCommodoreObjectiveSummary {
  const { objectiveId, title, status, commenced, missionsDone, missionsTotal, updatedAt } = row;
  return { objectiveId, title, status, commenced, missionsDone, missionsTotal, updatedAt };
}

function visibleAsk(ask: AdmiralOpenAsk): AdmiralOpenAsk {
  const { id, reason, objectiveId, questions } = ask;
  return { id, reason, objectiveId, questions };
}

// 시각이나 방송 횟수만으로 보고를 다시 열지 않는다.
function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function progressFingerprint(rows: readonly AdmiralCommodoreObjectiveSummary[]): string {
  return fingerprint(rows.map((row) => [row.objectiveId, row.commenced, row.missionsDone, row.missionsTotal]));
}

export function createDelegationMonitor(deps: {
  store: AdmiralStore;
  commodores: AdmiralCommodorePort;
  objectives: AdmiralObjectivesPort;
  changed: (item: AdmiralDelegation) => void;
}) {
  const { store } = deps;
  const details = (item: AdmiralDelegation) => {
    if (!linkedIds(item).length) return [];
    const owned = deps.objectives.listObjectives(item.commodoreId);
    return linkedIds(item).flatMap((id) => owned.filter((row) => row.objectiveId === id && row.commodoreId === item.commodoreId));
  };

  // 사건은 새로 읽으라는 힌트다. 지연·역전된 payload로 현재 원장을 덮어쓰지 않는다.
  const refresh = (item: AdmiralDelegation, stateOnly = false) => {
    // 같은 동기화 순회에서 앞선 재시도 성공이 이전 실패의 주의를 해제할 수 있다.
    item = store.getDelegation(item.id) ?? item;
    const saved = store.tracking(item.id);
    if (item.excludedAt !== undefined || item.recoveredBy || item.status === "completed" || (item.status === "cancelled" && saved.outcome !== "cancelled")) {
      return { delegation: item, commodorePhase: "idle", openAsks: [], replies: [], objectives: details(item) };
    }
    const read = deps.commodores.readCommodore(item.commodoreId, {
      stateOnly, delegationId: item.id, afterSeq: item.commodoreMessageSeq ?? 0,
    });
    const entries = (read?.entries ?? []).filter((entry) => entry.seq > (item.commodoreMessageSeq ?? 0) && (
      ("admiralDelegationId" in entry && entry.admiralDelegationId === item.id)
      || ((entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued") && entry.seqs.includes(item.commodoreMessageSeq ?? -1))
    )).sort((a, b) => a.seq - b.seq);
    const replies = entries.flatMap((entry) => entry.kind === "text" ? [{ seq: entry.seq, at: entry.at, text: entry.text }] : []);
    const owned = new Map(deps.objectives.listObjectives(item.commodoreId)
      .filter((row) => row.commodoreId === item.commodoreId).map((row) => [row.objectiveId, row]));
    const ids = new Set(linkedIds(item));
    let { outcome, issue, resultSeq = 0 } = saved;
    let pendingTurn = saved.pendingTurn ?? false;
    let answeredDuringTurn = saved.answeredDuringTurn ?? false;
    let latestReply = item.latestReply;
    let latestReplyAt = item.latestReplyAt;
    let summary = item.summary;
    for (const entry of entries) {
      if (entry.kind === "tool" && entry.action === "add" && entry.ok === true && entry.objectiveId && owned.has(entry.objectiveId)) {
        ids.add(entry.objectiveId);
      }
      if (entry.seq <= resultSeq) continue;
      if (entry.kind === "wake" && entry.seq > (item.lastCheckedSeq ?? 0)) {
        pendingTurn = true;
        answeredDuringTurn = false;
      }
      if (entry.kind === "result") {
        pendingTurn = false;
        const report = entry.outcome === "ok" ? entry.delegationReport : undefined;
        for (const id of report?.objectiveIds ?? []) if (owned.has(id)) ids.add(id);
        const reply = entries.findLast((candidate) => candidate.kind === "text" && candidate.turnId === entry.turnId && candidate.seq < entry.seq);
        outcome = entry.outcome === "error" ? "failed" : entry.outcome === "cancelled" ? "cancelled" : report?.status ?? "reply";
        if (answeredDuringTurn && outcome === "blocked") outcome = "working";
        const message = report?.summary ?? (reply?.kind === "text" ? reply.text : undefined);
        if (message) {
          latestReply = message;
          latestReplyAt = entry.at;
        }
        issue = outcome === "failed" || outcome === "blocked" ? report?.summary ?? entry.error ?? "commodore_turn_failed" : undefined;
        summary = issue ?? latestReply ?? summary;
        resultSeq = entry.seq;
      } else if (entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued") {
        pendingTurn = false;
        outcome = entry.kind === "requeued" ? "working" : "failed";
        issue = entry.kind === "requeued" ? undefined : entry.kind === "skipped" ? entry.code : "commodore_undelivered";
        resultSeq = entry.seq;
      }
    }

    if (latestReply) latestReply = maskSensitiveText(latestReply).slice(0, 2000);
    if (issue) issue = maskSensitiveText(issue);
    const objectives = [...ids].flatMap((id) => owned.get(id) ?? []);
    const openAsks = (read?.openAsks ?? []).filter((ask) => ask.admiralDelegationId
      ? ask.admiralDelegationId === item.id
      : !!ask.objectiveId && ids.has(ask.objectiveId)
        && !store.listDelegations().some((other) => other.id !== item.id && other.commodoreId === item.commodoreId
          && other.status !== "completed" && other.status !== "cancelled" && linkedIds(other).includes(ask.objectiveId!))
    ).map(visibleAsk);
    const snapshot = (delegation: AdmiralDelegation) => ({
      delegation, commodorePhase: read?.phase ?? "off", openAsks, replies, objectives,
    });
    const missing = ids.size !== objectives.length;
    const archived = objectives.some((row) => row.status === "archived");
    const failed = objectives.find((row) => row.attention === "failed" || row.attention === "stopped");
    const review = objectives.find((row) => row.attention === "review");
    const allDone = ids.size > 0 && !missing && objectives.every((row) => row.status === "done");
    const asking = openAsks[0];
    const settledAsk = !!item.openAsks?.length && !openAsks.length;
    if (settledAsk && pendingTurn) answeredDuringTurn = true;
    const objectiveFinished = allDone && (!!outcome || item.status !== "queued");
    const status: AdmiralDelegationStatus = asking ? "waiting_input"
      : !read || missing || archived || failed ? "failed"
      : review ? "waiting_input"
      : outcome === "cancelled" ? "cancelled"
      : outcome === "failed" ? "failed"
      : outcome === "blocked" && !allDone && !item.openAsks?.length ? "waiting_input"
      : !pendingTurn && (ids.size ? objectiveFinished : outcome === "completed") ? "completed"
      : !outcome && !pendingTurn && item.status === "queued" ? "queued" : "working";
    const needsAttention = status === "failed" || status === "waiting_input";
    const attentionReason = !needsAttention ? null : asking?.reason ?? (!read ? "commodore_unavailable"
      : missing ? "objective_unavailable" : archived ? "objective_archived"
      : failed ? failed.title + " · " + failed.attention : review ? review.latestRecord?.[0] ?? review.title : issue ?? "commodore_turn_failed");
    const objectiveRows = [...ids].flatMap((id) => {
      const row = owned.get(id);
      if (row) return [objectiveSummary(row)];
      return item.objectives?.filter((old) => old.objectiveId === id) ?? [];
    });
    const done = objectives.filter((row) => row.status === "done");
    const previouslyDone = new Set(item.objectives?.filter((row) => row.status === "done").map((row) => row.objectiveId));
    const newlyDone = done.some((row) => !previouslyDone.has(row.objectiveId));
    const evidence: AdmiralDelegationEvidence[] = [
      ...objectives.map((row) => ({
        kind: "objective" as const, label: row.title, objectiveId: row.objectiveId, commodoreId: item.commodoreId,
        detail: maskSensitiveText([row.status, row.results?.[0]?.label, row.latestRecord?.[0]].filter(Boolean).join(" · ")).slice(0, 400),
      })),
      ...(latestReply ? [{ kind: "commodore_reply" as const, label: item.commodoreAlias, detail: latestReply.slice(0, 400) }] : []),
      ...(item.evidence ?? []).filter((entry) => entry.kind === "note"),
    ];
    // 실제로 모두 끝난 뒤 도착한 사령관의 완료 보고에는 제목만으로 알 수 없는 선택과 결과가 담긴다.
    if (status === "completed" && outcome === "completed" && latestReply) {
      summary = latestReply;
    } else if (done.length && (allDone || newlyDone)) {
      summary = done.map((row) => [row.title, row.latestRecord?.[0], row.results?.[0]?.label].filter(Boolean).join(" · ")).join("\n");
    }
    // 원장은 보고 수준과 무관하게 갱신한다. 각 단계의 변화는 따로 비교해 설정 변경이나
    // 기존 질문·결과물이 무관한 진행 방송을 새 보고로 만들지 않게 한다.
    const attentionSignature = fingerprint([status, attentionReason, openAsks.map((ask) => ask.id),
      objectives.filter((row) => row.attention).map((row) => [row.objectiveId, row.attention])]);
    const milestones = objectives.flatMap((row) => {
      const finished = row.missionsTotal > 0 && row.missionsDone === row.missionsTotal;
      return row.results?.length || row.criteriaMet || finished
        ? [[row.objectiveId, row.results, row.criteriaMet, finished]] : [];
    });
    const milestoneSignature = fingerprint(milestones);
    const changed = attentionSignature !== saved.attentionSignature || milestoneSignature !== saved.milestoneSignature
      || latestReply !== item.latestReply;
    const lastCheckedSeq = Math.max(item.lastCheckedSeq ?? 0, entries.at(-1)?.seq ?? 0);
    const level = store.readState().reportLevel;
    const detailed = level === "detailed" && ((item.status === "queued" && status === "working")
      || progressFingerprint(objectiveRows) !== progressFingerprint(item.objectives ?? []));
    const replyChanged = !asking && !answeredDuringTurn && !!latestReply && latestReply !== item.latestReply
      && (outcome === "reply" || outcome === "working" || outcome === "completed");
    const milestoneChanged = milestones.length > 0 && saved.milestoneSignature !== undefined
      && saved.milestoneSignature !== milestoneSignature;
    const attentionChanged = saved.attentionSignature !== undefined
      ? saved.attentionSignature !== attentionSignature : !item.needsAttention || item.status !== status || item.attentionReason !== attentionReason
        || JSON.stringify(item.openAsks ?? []) !== JSON.stringify(openAsks);
    const terminal = (status === "completed" || status === "cancelled") && item.status !== status;
    const recovered = item.needsAttention && !needsAttention;
    const trigger: AdmiralReportLevel | undefined = needsAttention && attentionChanged ? "attention_only"
      : terminal || newlyDone ? "outcomes"
      : settledAsk ? undefined
      : replyChanged || milestoneChanged || recovered ? "milestones"
      : detailed ? "detailed" : undefined;
    const important = trigger && ADMIRAL_REPORT_LEVELS.indexOf(trigger) <= ADMIRAL_REPORT_LEVELS.indexOf(level);
    const clearPending = settledAsk || recovered || terminal;
    // 여러 변화가 한 보고로 합쳐지면 가장 낮은 수준에서도 필요한 사건을 보존한다.
    const previous = clearPending ? undefined : saved.pendingLevel;
    const pendingLevel = important && (!previous || ADMIRAL_REPORT_LEVELS.indexOf(trigger) < ADMIRAL_REPORT_LEVELS.indexOf(previous))
      ? trigger : previous;
    const tracking: DelegationTracking = {
      attentionSignature, milestoneSignature, pendingLevel,
      pendingTurn, answeredDuringTurn, outcome: settledAsk && outcome === "blocked" ? "working" : outcome, resultSeq,
      ...(issue && !settledAsk ? { issue } : {}),
      ...(important ? { pending: randomUUID() } : clearPending ? {} : { pending: saved.pending, reportingTurn: saved.reportingTurn }),
    };
    const objectivesChanged = JSON.stringify(item.objectives ?? []) !== JSON.stringify(objectiveRows);
    if (!important && !changed && lastCheckedSeq === item.lastCheckedSeq
      && !objectivesChanged && resultSeq === saved.resultSeq) return snapshot(item);
    const next = store.updateDelegation(item.id, {
      tracking, status, needsAttention, attentionReason: attentionReason ? maskSensitiveText(attentionReason) : null,
      openAsks, latestReply, latestReplyAt, lastCheckedSeq, objectives: objectiveRows,
      objectiveId: objectiveRows[0]?.objectiveId, objectiveTitle: objectiveRows[0]?.title, evidence, summary: summary && maskSensitiveText(summary),
    })!;
    if (changed || objectivesChanged) deps.changed(next);
    return snapshot(next);
  };

  const answer = (input: AdmiralAskAnswer) => {
    const item = store.getDelegation(input.delegationId);
    if (!item) throw new Error("unknown_delegation");
    const ask = refresh(item).openAsks.find((row) => row.id === input.askId);
    if (!ask) throw new Error("unknown_ask");
    const result = deps.commodores.answerCommodoreAsk(item.commodoreId, ask.id, input.answers);
    refresh(store.getDelegation(item.id)!);
    return result;
  };
  return { refresh, details, answer };
}

export type DelegationMonitor = ReturnType<typeof createDelegationMonitor>;
