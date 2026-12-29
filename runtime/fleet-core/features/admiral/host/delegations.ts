import { createHash, randomUUID } from "node:crypto";
import {
  ADMIRAL_REPORT_LEVELS,
  type AdmiralAskAnswer, type AdmiralCommodoreObjectiveSummary, type AdmiralDelegation, type AdmiralDelegationEvidence,
  type AdmiralDelegationStatus, type AdmiralOpenAsk, type AdmiralReportLevel,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreCliCause } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { pairedCliFailureError } from "@fleet-console/protocol/features/commodore/shared/contracts/delivery";
import { machineDisconnected } from "./fleet/mark.js";
import type { AdmiralCommodorePort, AdmiralObjectiveDetail, AdmiralObjectivesPort } from "./ports.js";
import { maskAttentionReason, maskSensitiveText } from "./reports.js";
import type { AdmiralStore, DelegationTracking } from "./store.js";

export function linkedIds(item: AdmiralDelegation): string[] {
  return item.objectives?.map((row) => row.objectiveId) ?? [];
}

export function objectiveSummary(row: AdmiralObjectiveDetail): AdmiralCommodoreObjectiveSummary {
  const { objectiveId, commodoreId, title, status, archived, commenced, attention, executionMode, missionsDone, missionsTotal, updatedAt } = row;
  return { objectiveId, commodoreId, title, status, ...(archived ? { archived: true } : {}), commenced, ...(attention ? { attention } : {}), ...(executionMode ? { executionMode } : {}), missionsDone, missionsTotal, updatedAt };
}

/**
 * 끝나지 않은 채 보관된 목표 — 완료로 보고한 답이 없으면 위임이 더는 진행할 수 없으므로 `objective_archived` 로 실패한다.
 * 완료 후 보관한 목표(`done` + `archived`)는 완료 근거가 남아 있으므로 여기에 들지 않는다.
 */
export function abandonedByArchive(row: Pick<AdmiralCommodoreObjectiveSummary, "status" | "archived">): boolean {
  return row.status !== "done" && (row.archived === true || row.status === "archived");
}

/**
 * 위임을 막는 목표. 실패한 목표가 먼저다. 사람이 멈춘 목표는 실패가 아니므로 다른 목표가 나아가는 동안에는 막지 않고,
 * 남은 목표를 모두 멈췄을 때만 사람이 다시 진행할 때까지 막는다.
 */
function blockingObjective(rows: readonly AdmiralObjectiveDetail[]): AdmiralObjectiveDetail | undefined {
  const halted = (row: AdmiralObjectiveDetail) => row.attention === "failed" || row.attention === "stopped";
  return rows.find((row) => row.attention === "failed")
    ?? (rows.some((row) => row.status === "open" && !halted(row)) ? undefined : rows.find((row) => row.attention === "stopped"));
}

/** 방금 멈춘 목표가 있는가. 위임을 막지 않아도 알리고, 이미 멈춰 있던 목표 때문에 다른 변화를 다시 알리지는 않는다. */
function newlyStopped(before: readonly AdmiralCommodoreObjectiveSummary[], rows: readonly AdmiralObjectiveDetail[]): boolean {
  return rows.some((row) => row.attention === "stopped" && !before.some((old) => old.objectiveId === row.objectiveId && old.attention === "stopped"));
}

/** 앞서 본 것과 멈춤·실패·보관이 달라진 목표. 검토처럼 사람이 정할 일이 섞였으면 비운다. */
function shiftedObjectives(before: readonly AdmiralCommodoreObjectiveSummary[], rows: readonly AdmiralObjectiveDetail[]): readonly string[] {
  const standing = (row: AdmiralCommodoreObjectiveSummary) => abandonedByArchive(row) ? "archived" : row.attention;
  const seen = new Map(before.map((row) => [row.objectiveId, standing(row)]));
  if (rows.some((row) => row.attention === "review" || seen.get(row.objectiveId) === "review")) return [];
  return rows.filter((row) => standing(row) !== seen.get(row.objectiveId)).map((row) => row.objectiveId);
}

/** 이번 변화가 목표의 멈춤·실패·보관·재개뿐인지 적는다. 아직 전하지 않은 다른 변화가 있으면 그 보고에 함께 싣는다. */
function pendingShift(saved: DelegationTracking, shifted: readonly string[]): Pick<DelegationTracking, "pendingShift"> {
  if (!shifted.length || (saved.pending && !saved.pendingShift)) return {};
  return { pendingShift: [...new Set([...(saved.pendingShift ?? []), ...shifted])] };
}

function visibleAsk(ask: AdmiralOpenAsk): AdmiralOpenAsk {
  const { id, reason, objectiveId, commodoreId, commodoreAlias, taskforceId, questions } = ask;
  return {
    id,
    reason,
    objectiveId,
    ...(commodoreId ? { commodoreId } : {}),
    ...(commodoreAlias ? { commodoreAlias } : {}),
    ...(taskforceId ? { taskforceId } : {}),
    questions,
  };
}

// 시각이나 방송 횟수만으로 보고를 다시 열지 않는다.
function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// 보관·복원은 진행이 아니다 — `archived` 는 일부러 빼서 보관 전이가 자세한 보고 턴을 다시 깨우지 않게 한다.
function progressFingerprint(rows: readonly AdmiralCommodoreObjectiveSummary[]): string {
  return fingerprint(rows.map((row) => [row.objectiveId, row.commenced, row.missionsDone, row.missionsTotal]));
}

/** 목표를 완료한 사령관 턴의 마무리 글을 기다리는 최대 시간. 턴이 끝나거나 실패하거나 이 시간이 지나면 바로 진행한다. */
export const CLOSING_TURN_GRACE_MS = 30_000;

export function createDelegationMonitor(deps: {
  store: AdmiralStore;
  commodores: AdmiralCommodorePort;
  objectives: AdmiralObjectivesPort;
  changed: (item: AdmiralDelegation) => void;
  onClosingWait?: (delegationId: string, until: number | undefined) => void;
  now?: () => number;
}) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const details = (item: AdmiralDelegation) => {
    if (!linkedIds(item).length) return [];
    const owned = item.targetKind === "taskforce"
      ? deps.objectives.listObjectives()
      : deps.objectives.listObjectives(item.commodoreId);
    return linkedIds(item).flatMap((id) => owned.filter((row) =>
      row.objectiveId === id && (item.targetKind === "taskforce" || row.commodoreId === item.commodoreId)));
  };

  /** 이 위임의 결과 없이 먼저 떠난 배가 멈춰 있다. 저절로 이어지지 않으므로 사람이 정해야 한다. */
  const freesStranded = (item: AdmiralDelegation) =>
    store.strandedShips(item.taskId, item.id).some(({ results }) => results.some((row) => row.id === item.id));

  const refreshTaskforce = (item: AdmiralDelegation) => {
    const saved = store.tracking(item.id);
    const tfId = item.taskforceId!;
    const read = deps.commodores.readTaskforce?.(tfId, {
      afterSeq: item.taskforceMessageSeq ?? 0,
      limit: 200,
    }) ?? null;

    const allObjectives = new Map(deps.objectives.listObjectives().map((row) => [row.objectiveId, row]));
    const ids = new Set(linkedIds(item));

    if (!read) {
      const objectives = [...ids].flatMap((id) => allObjectives.get(id) ?? []);
      const status: AdmiralDelegationStatus = "failed";
      const attentionReason = "taskforce_unavailable";
      const attentionSignature = fingerprint([status, attentionReason]);
      const changed = attentionSignature !== saved.attentionSignature;
      const tracking: DelegationTracking = {
        attentionSignature,
        milestoneSignature: saved.milestoneSignature,
        pendingLevel: changed ? "attention_only" : saved.pendingLevel,
        outcome: "failed",
        issue: attentionReason,
        ...(changed ? { pending: randomUUID() } : { pending: saved.pending, reportingTurn: saved.reportingTurn }),
      };
      if (!changed && item.status === status) {
        return { delegation: item, commodorePhase: "off", openAsks: [], replies: [], objectives };
      }
      const next = store.updateDelegation(item.id, {
        tracking,
        status,
        needsAttention: true,
        attentionReason,
        openAsks: [],
      })!;
      deps.changed(next);
      return { delegation: next, commodorePhase: "off", openAsks: [], replies: [], objectives };
    }

    const startSeq = item.taskforceMessageSeq ?? 0;
    const nextDelegationSeq = store.listDelegations()
      .filter((other) => other.id !== item.id && other.targetKind === "taskforce" && other.taskforceId === tfId
        && (other.taskforceMessageSeq ?? 0) > startSeq)
      .reduce((min, other) => Math.min(min, other.taskforceMessageSeq ?? Infinity), Infinity);
    const scopedEntries = read.entries
      .filter((entry) => entry.seq > startSeq && entry.seq < nextDelegationSeq)
      .sort((a, b) => a.seq - b.seq);

    const replies = scopedEntries.flatMap((entry) =>
      entry.speaker.kind === "commodore" && entry.text.trim()
        ? [{ seq: entry.seq, at: entry.at, commodoreId: entry.speaker.commodoreId, alias: entry.speaker.alias, rawText: entry.text, text: `[${entry.speaker.alias}] ${entry.text}` }]
        : [],
    );

    for (const entry of scopedEntries) {
      if (entry.speaker.kind !== "commodore" || !entry.actions?.length) continue;
      for (const action of entry.actions) {
        const obj = allObjectives.get(action.objectiveId);
        if (obj && obj.commodoreId === entry.speaker.commodoreId) ids.add(action.objectiveId);
      }
    }

    const objectives = [...ids].flatMap((id) => allObjectives.get(id) ?? []);
    const activeSameRoomNewer = store.listDelegations().some((other) =>
      other.id !== item.id && other.targetKind === "taskforce" && other.taskforceId === tfId
      && other.excludedAt === undefined && !other.recoveredBy
      && other.status !== "completed" && other.status !== "cancelled"
      && (other.taskforceMessageSeq ?? 0) > startSeq,
    );

    const openAsks = read.members.flatMap((member) =>
      member.openAsks.filter((ask) => {
        if (ask.admiralDelegationId) return ask.admiralDelegationId === item.id;
        if (ask.objectiveId && ids.has(ask.objectiveId)) return true;
        return ask.taskforceId === tfId && !activeSameRoomNewer;
      }),
    ).map(visibleAsk);

    const latestByMember = new Map<string, (typeof replies)[number]>();
    for (const reply of replies) latestByMember.set(reply.commodoreId, reply);
    const formattedReplies = [...latestByMember.values()]
      .sort((a, b) => a.seq - b.seq)
      .map((reply) => `[${reply.alias}] ${reply.rawText}`);
    let latestReply = formattedReplies.length
      ? maskSensitiveText(formattedReplies.join("\n\n")).slice(0, 2000)
      : item.latestReply;
    const latestReplyAt = replies.at(-1)?.at ?? item.latestReplyAt;

    const memberById = new Map(read.members.map((m) => [m.commodoreId, m]));
    const isTerminallyFailed = (commodoreId: string): boolean => {
      const outcome = read.outcomes[commodoreId];
      if (outcome?.outcome !== "failed" || outcome.at < item.createdAt) return false;
      const phase = memberById.get(commodoreId)?.phase;
      return phase !== "turn" && phase !== "retrying";
    };

    const targeted = item.taskforceMentions?.length
      ? read.members.filter((m) => m.inRoom && item.taskforceMentions!.includes(m.commodoreId))
      : read.members.filter((m) => m.inRoom);
    const hasUnreadTarget = !read.chain.paused && targeted.some((m) =>
      !isTerminallyFailed(m.commodoreId)
      && m.readSeq < startSeq && (read.outcomes[m.commodoreId]?.at ?? 0) < item.createdAt,
    );
    const hasJudging = read.judging.some((id) => !isTerminallyFailed(id));
    const hasPendingJudgment = read.pendingJudgmentMembers.some((id) => !isTerminallyFailed(id));
    const speakingMembersInTurn = read.members.some((m) => latestByMember.has(m.commodoreId) && m.phase === "turn");
    const hasUnreadAnsweredAsk = read.members.some((m) => m.unreadAnsweredTfAsks > 0);
    const settledAsk = !!item.openAsks?.length && !openAsks.length;
    const hadAskedMemberIds = new Set((item.openAsks ?? []).flatMap((ask) => ask.commodoreId ? [ask.commodoreId] : []));
    const awaitingPostAsk = settledAsk || (saved.answeredDuringTurn === true);
    const postAskMemberWorking = awaitingPostAsk && read.members.some((m) =>
      (hadAskedMemberIds.size === 0 || hadAskedMemberIds.has(m.commodoreId))
      && (m.phase === "turn" || m.phase === "retrying" || m.unreadAnsweredTfAsks > 0),
    );
    const hasActiveWork = hasJudging || hasPendingJudgment || hasUnreadTarget || speakingMembersInTurn || hasUnreadAnsweredAsk || postAskMemberWorking;

    const allTargetsFailed = targeted.length > 0 && !replies.length && !ids.size && !hasActiveWork
      && targeted.every((m) => isTerminallyFailed(m.commodoreId));

    const missing = ids.size !== objectives.length;
    const archived = objectives.some(abandonedByArchive);
    const failedObj = blockingObjective(objectives);
    const reviewObj = objectives.find((row) => row.attention === "review");
    const allDone = ids.size > 0 && !missing && objectives.every((row) => row.status === "done");
    const asking = openAsks[0];

    const status: AdmiralDelegationStatus = asking ? "waiting_input"
      : missing || archived || failedObj ? "failed"
      : reviewObj ? "waiting_input"
      : read.chain.paused ? "waiting_input"
      : allTargetsFailed ? "failed"
      : hasActiveWork ? (replies.length > 0 || read.reviewing.length > 0 || item.status !== "queued" ? "working" : "queued")
      : ids.size > 0 ? (allDone ? "completed" : "working")
      : "completed";

    const taskforceCliCause = (() => {
      if (!allTargetsFailed || !targeted.length) return null;
      const codes = new Set(
        targeted.map((member) => (member.phase === "error" && member.phaseReason && commodoreCliCause(member.phaseReason) ? member.phaseReason : null)),
      );
      return codes.size === 1 ? [...codes][0] : null;
    })();
    const needsAttention = status === "failed" || status === "waiting_input";
    const attentionReason = !needsAttention ? null
      : asking?.reason
        ?? (missing ? "objective_unavailable"
          : archived ? "objective_archived"
          : failedObj ? failedObj.title + " · " + failedObj.attention
          : reviewObj ? reviewObj.latestRecord?.[0] ?? reviewObj.title
          : read.chain.paused ? "taskforce_chain_paused"
          : taskforceCliCause ?? "taskforce_delivery_failed");

    const objectiveRows = [...ids].flatMap((id) => {
      const row = allObjectives.get(id);
      if (row) return [objectiveSummary(row)];
      return item.objectives?.filter((old) => old.objectiveId === id) ?? [];
    });
    const done = objectives.filter((row) => row.status === "done");
    const previouslyDone = new Set(item.objectives?.filter((row) => row.status === "done").map((row) => row.objectiveId));
    const newlyDone = done.some((row) => !previouslyDone.has(row.objectiveId));

    let summary = item.summary;
    if (status === "completed") {
      const doneText = done.length
        ? done.map((row) => [row.title, row.latestRecord?.[0], row.results?.[0]?.label].filter(Boolean).join(" · ")).join("\n")
        : "";
      summary = [doneText, latestReply].filter(Boolean).join("\n\n") || summary;
    } else if (latestReply) {
      summary = latestReply;
    } else if (attentionReason) {
      summary = maskAttentionReason(attentionReason);
    }

    const evidence: AdmiralDelegationEvidence[] = [
      ...objectives.map((row) => ({
        kind: "objective" as const,
        label: row.title,
        objectiveId: row.objectiveId,
        commodoreId: row.commodoreId,
        taskforceId: tfId,
        detail: maskSensitiveText([row.status, row.results?.[0]?.label, row.latestRecord?.[0]].filter(Boolean).join(" · ")).slice(0, 400),
      })),
      ...[...latestByMember.values()].map((reply) => ({
        kind: "commodore_reply" as const,
        label: reply.alias,
        commodoreId: reply.commodoreId,
        taskforceId: tfId,
        detail: maskSensitiveText(reply.rawText).slice(0, 400),
      })),
      ...(item.evidence ?? []).filter((entry) => entry.kind === "note"),
    ];

    const attentionSignature = fingerprint([
      status,
      attentionReason,
      openAsks.map((ask) => ask.id),
      objectives.filter((row) => row.attention).map((row) => [row.objectiveId, row.attention]),
    ]);
    const milestones = objectives.flatMap((row) => {
      const finished = row.missionsTotal > 0 && row.missionsDone === row.missionsTotal;
      return row.results?.length || row.criteriaMet || finished
        ? [[row.objectiveId, row.results, row.criteriaMet, finished]] : [];
    });
    const milestoneSignature = fingerprint(milestones);
    const changed = attentionSignature !== saved.attentionSignature
      || milestoneSignature !== saved.milestoneSignature
      || latestReply !== item.latestReply;
    const lastCheckedSeq = Math.max(item.lastCheckedSeq ?? 0, scopedEntries.at(-1)?.seq ?? 0);
    const level = store.readState().reportLevel;
    const detailed = level === "detailed" && ((item.status === "queued" && status === "working")
      || progressFingerprint(objectiveRows) !== progressFingerprint(item.objectives ?? []));
    const replyChanged = !asking && !postAskMemberWorking && !!latestReply && latestReply !== item.latestReply;
    const milestoneChanged = milestones.length > 0 && saved.milestoneSignature !== undefined
      && saved.milestoneSignature !== milestoneSignature;
    const attentionChanged = saved.attentionSignature !== undefined
      ? saved.attentionSignature !== attentionSignature
      : !item.needsAttention || item.status !== status || item.attentionReason !== attentionReason
        || JSON.stringify(item.openAsks ?? []) !== JSON.stringify(openAsks);
    const terminal = status === "completed" && item.status !== status;
    const recovered = item.needsAttention && !needsAttention;
    const trigger: AdmiralReportLevel | undefined = ((needsAttention || newlyStopped(item.objectives ?? [], objectives)) && attentionChanged) || (terminal && freesStranded(item)) ? "attention_only"
      : terminal || newlyDone ? "outcomes"
      : settledAsk ? undefined
      : replyChanged || milestoneChanged || recovered ? "milestones"
      : detailed ? "detailed" : undefined;
    const important = trigger && ADMIRAL_REPORT_LEVELS.indexOf(trigger) <= ADMIRAL_REPORT_LEVELS.indexOf(level);
    const clearPending = settledAsk || recovered || terminal;
    const previous = clearPending ? undefined : saved.pendingLevel;
    const pendingLevel = important && (!previous || ADMIRAL_REPORT_LEVELS.indexOf(trigger) < ADMIRAL_REPORT_LEVELS.indexOf(previous))
      ? trigger : previous;
    const stillAwaitingPostAsk = hasUnreadAnsweredAsk || postAskMemberWorking;
    const shifted = asking || settledAsk || missing || terminal || newlyDone || replyChanged || milestoneChanged || latestReply !== item.latestReply
      ? [] : shiftedObjectives(item.objectives ?? [], objectives);
    const tracking: DelegationTracking = {
      attentionSignature,
      milestoneSignature,
      pendingLevel,
      pendingTurn: hasActiveWork,
      answeredDuringTurn: stillAwaitingPostAsk,
      outcome: status === "completed" ? "completed" : status === "failed" ? "failed" : status === "waiting_input" ? "blocked" : "working",
      resultSeq: lastCheckedSeq,
      ...(attentionReason && !settledAsk ? { issue: attentionReason } : {}),
      ...(important ? { pending: randomUUID(), ...pendingShift(saved, shifted) } : clearPending ? {} : { pending: saved.pending, ...(saved.pendingShift ? { pendingShift: saved.pendingShift } : {}), reportingTurn: saved.reportingTurn }),
    };

    const inRoomIds = read.members.filter((m) => m.inRoom).map((m) => m.commodoreId);
    const membersChanged = JSON.stringify(item.taskforceMemberIds ?? []) !== JSON.stringify(inRoomIds) || item.taskforceName !== read.name;
    const objectivesChanged = JSON.stringify(item.objectives ?? []) !== JSON.stringify(objectiveRows);
    const commodorePhase = hasActiveWork ? "turn" : read.chain.paused ? "idle" : "idle";
    const replyList = replies.map(({ seq, at, text }) => ({ seq, at, text }));

    if (!important && !changed && lastCheckedSeq === item.lastCheckedSeq
      && !objectivesChanged && !membersChanged && lastCheckedSeq === saved.resultSeq) {
      return { delegation: item, commodorePhase, openAsks, replies: replyList, objectives };
    }
    const next = store.updateDelegation(item.id, {
      tracking,
      status,
      needsAttention,
      attentionReason: attentionReason ? maskAttentionReason(attentionReason) : null,
      openAsks,
      latestReply,
      latestReplyAt,
      lastCheckedSeq,
      objectives: objectiveRows,
      objectiveId: objectiveRows[0]?.objectiveId,
      objectiveTitle: objectiveRows[0]?.title,
      taskforceName: read.name,
      taskforceMemberIds: inRoomIds,
      evidence,
      summary: summary && maskSensitiveText(summary),
    })!;
    if (changed || objectivesChanged || membersChanged) deps.changed(next);
    return { delegation: next, commodorePhase, openAsks, replies: replyList, objectives };
  };

  // 사건은 새로 읽으라는 힌트다. 지연·역전된 payload로 현재 원장을 덮어쓰지 않는다.
  const refresh = (item: AdmiralDelegation, stateOnly = false) => {
    // 같은 동기화 순회에서 앞선 재시도 성공이 이전 실패의 주의를 해제할 수 있다.
    item = store.getDelegation(item.id) ?? item;
    const saved = store.tracking(item.id);
    // 끊긴 머신의 일은 그 머신에서 계속된다. 읽지 못하는 동안에는 아무 결론도 내리지 않고, 이어지면 그때의 기록을 한 번에 읽는다.
    const held = deps.commodores.fleet?.isReadable(item) === false;
    if (held || saved.delivery || item.excludedAt !== undefined || item.recoveredBy || item.status === "completed" || (item.status === "cancelled" && saved.outcome !== "cancelled")) {
      deps.onClosingWait?.(item.id, undefined);
      return { delegation: item, commodorePhase: held ? "off" : "idle", openAsks: held ? item.openAsks ?? [] : [], replies: [], objectives: details(item) };
    }
    if (item.targetKind === "taskforce" && item.taskforceId) {
      deps.onClosingWait?.(item.id, undefined);
      return refreshTaskforce(item);
    }
    const read = deps.commodores.readCommodore(item.commodoreId, {
      stateOnly, delegationId: item.id, afterSeq: item.commodoreMessageSeq ?? 0,
    });
    const entries = (read?.entries ?? []).filter((entry) => entry.seq > (item.commodoreMessageSeq ?? 0) && (
      ("admiralDelegationId" in entry && entry.admiralDelegationId === item.id)
      || ((entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued") && entry.seqs.includes(item.commodoreMessageSeq ?? -1))
      || entry.kind === "error"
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
    let lastUndeliveredIndex = -1;
    let errandsClosed = false;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if (entry.kind === "undelivered") lastUndeliveredIndex = index;
      if (entry.kind === "tool" && entry.action === "add" && entry.ok === true && entry.objectiveId && owned.has(entry.objectiveId)) {
        ids.add(entry.objectiveId);
      }
      if (entry.kind === "delegation-report") errandsClosed = true;
      else if (entry.kind === "result" && entry.delegationReport) errandsClosed = false;
      if (entry.seq <= resultSeq) continue;
      if (entry.kind === "delegation-report") {
        outcome = "completed";
        issue = undefined;
        latestReply = entry.delegationReport.summary;
        latestReplyAt = entry.at;
        summary = latestReply;
        resultSeq = entry.seq;
        continue;
      }
      if (entry.kind === "wake" && entry.seq > (item.lastCheckedSeq ?? 0)) {
        pendingTurn = true;
        answeredDuringTurn = false;
      }
      if (entry.kind === "result") {
        pendingTurn = false;
        const report = entry.outcome === "ok" ? entry.delegationReport : undefined;
        for (const id of report?.objectiveIds ?? []) if (owned.has(id)) ids.add(id);
        const reply = entries.findLast((candidate) => candidate.kind === "text" && candidate.turnId === entry.turnId && candidate.seq < entry.seq);
        outcome = entry.outcome === "error" ? "failed" : entry.outcome === "cancelled" ? "cancelled" : report?.status ?? (errandsClosed && !read?.errandOpen ? "completed" : "reply");
        if (answeredDuringTurn && outcome === "blocked") outcome = "working";
        const message = report?.summary ?? (reply?.kind === "text" ? reply.text : undefined);
        if (message) {
          latestReply = message;
          latestReplyAt = entry.at;
        }
        const errorReason = entry.error && entry.error !== "turn_failed" ? entry.error : undefined;
        issue = outcome === "failed" || outcome === "blocked" ? maskAttentionReason(report?.summary ?? errorReason ?? "commodore_turn_failed") : undefined;
        summary = issue ?? latestReply ?? summary;
        resultSeq = entry.seq;
      } else if (entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued") {
        pendingTurn = false;
        outcome = entry.kind === "requeued" ? "working" : "failed";
        if (entry.kind === "requeued") {
          issue = undefined;
          resultSeq = entry.seq;
        } else if (entry.kind === "skipped") {
          issue = entry.code;
          resultSeq = entry.seq;
        } else {
          const cliError = pairedCliFailureError(entries, index);
          issue = cliError ? cliError.code : "commodore_undelivered";
          resultSeq = cliError ? Math.max(entry.seq, cliError.seq) : entry.seq;
        }
      } else if (
        entry.kind === "error"
        && outcome === "failed"
        && issue === "commodore_undelivered"
        && lastUndeliveredIndex >= 0
        && pairedCliFailureError(entries, lastUndeliveredIndex)?.seq === entry.seq
      ) {
        issue = entry.code;
        resultSeq = entry.seq;
      }
    }

    if (latestReply) latestReply = maskSensitiveText(latestReply).slice(0, 2000);
    if (issue) issue = maskAttentionReason(issue);
    const objectives = [...ids].flatMap((id) => owned.get(id) ?? []);
    const openAsks = (read?.openAsks ?? []).filter((ask) => ask.admiralDelegationId === item.id).map(visibleAsk);
    const snapshot = (delegation: AdmiralDelegation) => ({
      delegation, commodorePhase: read?.phase ?? "off", openAsks, replies, objectives,
    });
    const missing = ids.size !== objectives.length;
    const abandoned = objectives.some(abandonedByArchive);
    // 목표를 접었어도 답을 완료로 보고했으면 그 답이 결과다. 그 위임의 턴이 아직 돌면 답을 보고 나서 정한다.
    const folded = abandoned && (pendingTurn || outcome === "completed");
    const archived = abandoned && !folded;
    const standing = folded ? objectives.filter((row) => !abandonedByArchive(row)) : objectives;
    const failed = blockingObjective(objectives);
    const review = objectives.find((row) => row.attention === "review");
    const allDone = ids.size > 0 && !missing && standing.every((row) => row.status === "done");
    const asking = openAsks[0];
    const settledAsk = !!item.openAsks?.length && !openAsks.length;
    if (settledAsk && pendingTurn) answeredDuringTurn = true;
    const objectiveFinished = allDone && (!!outcome || item.status !== "queued");
    const doneIds = standing.filter((row) => row.status === "done").map((row) => row.objectiveId);
    const readClosing = () => {
      if (!doneIds.length || !deps.commodores.readObjectiveClosing) return { replies: {} as Readonly<Record<string, string>>, settled: [] as readonly string[] };
      try {
        return deps.commodores.readObjectiveClosing(item.commodoreId, doneIds, {
          afterSeq: item.commodoreMessageSeq ?? 0,
          afterAt: item.createdAt,
          delegationId: item.id,
        });
      } catch {
        return { replies: {} as Readonly<Record<string, string>>, settled: [] as readonly string[] };
      }
    };
    let closing: ReturnType<typeof readClosing> | undefined;
    let awaitingClosingUntil: number | undefined;
    if (!asking && read && !missing && !archived && !failed && !review && outcome !== "cancelled" && outcome !== "failed"
      && !(outcome === "blocked" && !allDone && !item.openAsks?.length)
      && !pendingTurn && ids.size > 0 && objectiveFinished && read.phase === "turn") {
      const currentAt = now();
      const recentByCommodore = standing.filter((row) =>
        row.status === "done" && row.completion?.by === "commodore" && row.completion.at + CLOSING_TURN_GRACE_MS > currentAt);
      if (recentByCommodore.length) {
        closing = readClosing();
        const settledIds = new Set(closing.settled);
        const unsettled = recentByCommodore.filter((row) => !settledIds.has(row.objectiveId));
        if (unsettled.length) {
          awaitingClosingUntil = Math.max(...unsettled.map((row) => row.completion!.at)) + CLOSING_TURN_GRACE_MS;
        }
      }
    }
    deps.onClosingWait?.(item.id, awaitingClosingUntil);

    const status: AdmiralDelegationStatus = asking ? "waiting_input"
      : !read || missing || archived || failed ? "failed"
      : review ? "waiting_input"
      : outcome === "cancelled" ? "cancelled"
      : outcome === "failed" ? "failed"
      : outcome === "blocked" && !allDone && !item.openAsks?.length ? "waiting_input"
      : awaitingClosingUntil !== undefined ? "working"
      : !pendingTurn && !read.answerPending && (outcome === "completed" ? !ids.size || objectiveFinished : objectiveFinished && !read.errandOpen) ? "completed"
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
    // 목표 완료 사령관 턴의 마무리 글이 있으면 진행 중 안내 대신 완료 요약에 싣는다.
    let closingReply: string | undefined;
    if (status === "completed" && doneIds.length && outcome !== "completed") {
      closing ??= readClosing();
      const parts = doneIds.flatMap((id) => closing!.replies[id] ? [closing!.replies[id]!] : []);
      if (parts.length) {
        closingReply = maskSensitiveText(parts.join("\n\n")).slice(0, 2000);
        latestReply = closingReply;
        latestReplyAt = Math.max(latestReplyAt ?? 0, ...done.map((row) => row.completion?.at ?? row.updatedAt));
      }
    }
    const evidence: AdmiralDelegationEvidence[] = [
      ...objectives.map((row) => ({
        kind: "objective" as const, label: row.title, objectiveId: row.objectiveId, commodoreId: item.commodoreId,
        detail: maskSensitiveText([row.status, row.results?.[0]?.label, row.latestRecord?.[0]].filter(Boolean).join(" · ")).slice(0, 400),
      })),
      ...(latestReply ? [{ kind: "commodore_reply" as const, label: item.commodoreAlias, detail: latestReply.slice(0, 400) }] : []),
      ...(item.evidence ?? []).filter((entry) => entry.kind === "note"),
    ];
    // 실제로 모두 끝난 뒤 도착한 사령관의 완료 보고(또는 목표 마무리 글)에는 제목만으로 알 수 없는 선택과 결과가 담긴다.
    if (status === "completed" && (outcome === "completed" || closingReply) && latestReply) {
      summary = latestReply;
    } else if (done.length && (allDone || newlyDone) && awaitingClosingUntil === undefined) {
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
    // 취소로 다음 진이 멈추거나, 멈춘 배가 기다리던 결과가 나오면 사람이 정해야 하는 일이다. 결과 보고를 끈 수준에서도 알린다.
    const needsPerson = terminal && (status === "cancelled" ? !!store.waves(item.taskId) : freesStranded(item));
    const trigger: AdmiralReportLevel | undefined = ((needsAttention || newlyStopped(item.objectives ?? [], objectives)) && attentionChanged) || needsPerson ? "attention_only"
      : terminal || (newlyDone && !allDone && awaitingClosingUntil === undefined) ? "outcomes"
      : settledAsk || allDone ? undefined
      : replyChanged || milestoneChanged || recovered ? "milestones"
      : detailed ? "detailed" : undefined;
    const important = trigger && ADMIRAL_REPORT_LEVELS.indexOf(trigger) <= ADMIRAL_REPORT_LEVELS.indexOf(level);
    const clearPending = settledAsk || recovered || terminal;
    // 여러 변화가 한 보고로 합쳐지면 가장 낮은 수준에서도 필요한 사건을 보존한다.
    const previous = clearPending ? undefined : saved.pendingLevel;
    const pendingLevel = important && (!previous || ADMIRAL_REPORT_LEVELS.indexOf(trigger) < ADMIRAL_REPORT_LEVELS.indexOf(previous))
      ? trigger : previous;
    const shifted = asking || settledAsk || !read || missing || terminal || newlyDone || milestoneChanged || latestReply !== item.latestReply
      || outcome !== saved.outcome || issue !== saved.issue ? [] : shiftedObjectives(item.objectives ?? [], objectives);
    const tracking: DelegationTracking = {
      attentionSignature, milestoneSignature, pendingLevel,
      pendingTurn, answeredDuringTurn, outcome: settledAsk && outcome === "blocked" ? "working" : outcome, resultSeq,
      ...(issue && !settledAsk ? { issue } : {}),
      ...(important ? { pending: randomUUID(), ...pendingShift(saved, shifted) } : clearPending ? {} : { pending: saved.pending, ...(saved.pendingShift ? { pendingShift: saved.pendingShift } : {}), reportingTurn: saved.reportingTurn }),
    };
    const objectivesChanged = JSON.stringify(item.objectives ?? []) !== JSON.stringify(objectiveRows);
    if (!important && !changed && lastCheckedSeq === item.lastCheckedSeq
      && !objectivesChanged && resultSeq === saved.resultSeq) return snapshot(item);
    const next = store.updateDelegation(item.id, {
      tracking, status, needsAttention, attentionReason: attentionReason ? maskAttentionReason(attentionReason) : null,
      openAsks, latestReply, latestReplyAt, lastCheckedSeq, objectives: objectiveRows,
      objectiveId: objectiveRows[0]?.objectiveId, objectiveTitle: objectiveRows[0]?.title, evidence, summary: summary && maskSensitiveText(summary),
    })!;
    if (changed || objectivesChanged) deps.changed(next);
    return snapshot(next);
  };

  const answer = (input: AdmiralAskAnswer) => {
    const item = store.getDelegation(input.delegationId);
    if (!item) throw new Error("unknown_delegation");
    if (item.machine && !deps.commodores.fleet?.isLive(item.machine.id)) throw machineDisconnected(item.machine);
    const ask = refresh(item).openAsks.find((row) => row.id === input.askId);
    if (!ask) throw new Error("unknown_ask");
    const targetCommodoreId = item.targetKind === "taskforce" ? ask.commodoreId : item.commodoreId;
    if (!targetCommodoreId) throw new Error("unknown_commodore");
    const settle = <T>(result: T): T => { refresh(store.getDelegation(item.id)!); return result; };
    const result = deps.commodores.answerCommodoreAsk(targetCommodoreId, ask.id, input.answers);
    return result instanceof Promise ? result.then(settle) : settle(result);
  };
  /**
   * 목표의 보관·복원을 위임 원장의 목표 줄에 옮긴다. `refresh` 가 다시 읽지 않는 끝난 위임(완료·제외·복구됨)도 포함한다.
   * 추적·상태·보고 대기는 건드리지 않으므로 보고 턴을 깨우지 않고, 바뀐 위임만 돌려준다.
   */
  const syncArchived = (objectiveId: string): AdmiralDelegation[] => {
    const changedItems: AdmiralDelegation[] = [];
    let current: AdmiralObjectiveDetail | null | undefined;
    for (const item of store.listDelegations()) {
      const rows = item.objectives;
      if (!rows?.some((row) => row.objectiveId === objectiveId)) continue;
      current ??= deps.objectives.listObjectives().find((row) => row.objectiveId === objectiveId) ?? null;
      if (!current) return changedItems;
      const archived = current.archived === true;
      if (rows.every((row) => row.objectiveId !== objectiveId || (row.archived === true) === archived)) continue;
      const objectives = rows.map((row) => {
        if (row.objectiveId !== objectiveId) return row;
        const { archived: _drop, ...rest } = row;
        return archived ? { ...rest, archived: true } : rest;
      });
      const next = store.updateDelegation(item.id, { objectives, needsAttention: item.needsAttention });
      if (next) changedItems.push(next);
    }
    return changedItems;
  };
  /** 원장에 먼저 적었지만 받는 쪽에 닿지 못한 위임. 사람이 볼 실패로 남기고 보고를 건다. */
  const undelivered = (id: string, code: string): AdmiralDelegation | null => {
    const next = store.updateDelegation(id, {
      status: "failed", needsAttention: true, attentionReason: maskAttentionReason(code), summary: maskAttentionReason(code),
      tracking: {
        delivery: "failed", outcome: "failed", issue: code,
        ...(code === "admiral_delivery_paused" ? {} : { pendingLevel: "attention_only", pending: randomUUID() }),
      },
    });
    if (next) deps.changed(next);
    return next;
  };
  return { refresh, details, answer, syncArchived, undelivered };
}

export type DelegationMonitor = ReturnType<typeof createDelegationMonitor>;
