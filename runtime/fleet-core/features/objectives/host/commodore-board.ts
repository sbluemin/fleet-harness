import { objectiveDelegation } from "../shared/commodore-board.js";
import type { CommodoreBoardWakeCode, CommodoreBoardWatch, CommodoreTurnBindings, CommodoreWakeSink } from "../shared/commodore-board.js";
import type { ObjectiveStore } from "./store.js";
import { prepareWakeChanges } from "./wake-changes.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { groupIdle, groupState, holdTargetOf, inboxReasons, livePersonHold, objectiveStatus, STALL_MS, stallDiagnosis, stallEpisode, stallGate, type BoardObserver, type InboxReason, type ObjectiveStatus, type StallDiagnosis } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { criterionSealed, missionTitle, objectiveProgress, runsWithoutMissions, type Objective, type ObjectiveEvent, type PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";

export const STALL_CHECK_MS = 5 * 60_000;
/** 그룹 대화의 대기 중을 보는 주기. */
export const SETTLE_CHECK_MS = 2_000;
/** 일반 그룹의 대기 확인 시간 — 구성원 보고와 지휘관 턴 시작 사이의 짧은 틈은 대기 중이 아니다. */
export const SETTLE_MS = 10_000;
/** 그룹이 아직 일하는데 지휘관이 이만큼 쉬면, 사령관 몫으로 막힌 항목(`BLOCKING_REASONS`)이 그룹의 대기 중을 기다리지 않고 깨운다. */
export const BLOCK_MS = 60_000;
type WakeCode = CommodoreBoardWakeCode;
/** 사령관 자신의 보드 쓰기가 끝난 뒤에도 그 목표의 상태 변화를 제 것으로 보는 시간 — 기동처럼 쓰기 뒤에 이어지는 사건까지. */
const SELF_WRITE_GRACE_MS = 5_000;
const STATUS_WORDS: Record<ObjectiveStatus | "new", string> = {
  new: "new", pending: "not started", planning: "planning", planned: "lineup ready", running: "in progress",
  "missions-done": "missions done, awaiting hand-off", review: "awaiting review", done: "done", removed: "removed",
};
/** 감독자가 아는 목표 한 자리 — 상태. */
interface TrackedStatus {
  readonly status: ObjectiveStatus;
}

/** 사령관이 사람에게 넘긴 항목의 대기 키 머리 */
const PERSON_KEY = "person";
/** 넘김이 끝난 사건(사람이 답함·돌려줌) — 대기가 아니라 한 번 깨우는 항목이다. 상세는 목표 제목과 대상. */
const SETTLED_CODES: ReadonlySet<WakeCode> = new Set<WakeCode>(["answered", "returned"]);

const settlementKey = (outcome: "returned" | "answered", id: string, target: PersonHoldTarget, at: number) => `${outcome}:${id}:${target}:${at}`;

/** 보드 요약이 대기 이유를 부르는 말. */
const REASON_WORDS: Record<InboxReason, string> = {
  criteria: "criteria proposal", review: "awaiting review", followup: "open follow-up candidates",
  "followup-failed": "failed follow-up creation", pending: "not commenced", planned: "lineup ready to commence", stalled: "stalled", "member-failed": "failed member turn",
};
/** 보드 요약에 싣는 목표 수의 상한 — 넘으면 수만 적는다. */
const BRIEF_OBJECTIVES = 8;
/** 여러 목표가 한 턴에 묶여도 인용으로 늘어나는 분량은 함께 제한한다. */
const BRIEF_QUOTES = 3_000;

/** 원문은 JSON 문자열로 인용한다. 일부만 실었으면 판단 전에 전체를 읽도록 안내한다. */
function wakeQuotes(lines: string[]) {
  let room = BRIEF_QUOTES;
  const add = (line: string) => {
    const size = Array.from(line).length + 3;
    if (size > room) return false;
    lines.push(`  ${line}`);
    room -= size;
    return true;
  };
  const quote = (label: string, value: string, limit: number, preview = limit) => {
    const chars = Array.from(value);
    const clipped = chars.length > limit;
    const text = clipped ? chars.slice(0, preview).join("") + "…" : value;
    return add(`${label}: ${JSON.stringify(text)}`) && !clipped;
  };
  return { add, quote };
}

function appendPlan(objective: Objective, lines: string[], quotes: ReturnType<typeof wakeQuotes>) {
  const previous = objective.extensionActive ? objective.extensions.at(-1)?.missionIds : undefined;
  const titles = objective.missions.filter((m) => !m.done && !previous?.includes(m.id))
    .map((m) => m.by && m.by !== "commander" ? { title: missionTitle(m), by: m.by } : missionTitle(m));
  if (titles.length) {
    const shown = quotes.add(`Commander plan, open missions this round: ${JSON.stringify(titles.slice(0, 6))}`);
    if (!shown || titles.length > 6) lines.push("  Read section missions for the full plan.");
  }
  if (heldForPerson(objective, "criteria")) return;
  let readProposals = false;
  for (const proposal of objective.criteriaProposals) {
    const target = proposal.target ? ` ${proposal.target}` : "";
    const label = `Commander proposal ${proposal.id} ${proposal.kind}${target}`;
    if (!quotes.quote(label, proposal.text ?? proposal.reason ?? "", 160) || proposal.annotation) readProposals = true;
  }
  if (readProposals) lines.push("  Read section criteriaProposals before judging the full proposals.");
}

/** 보드 대기 상태의 코드 — 수는 턴 직전의 보드에서 다시 센다. */
const BOARD_CODES: ReadonlySet<WakeCode> = new Set<WakeCode>(["criteria", "review", "followup", "followup-failed", "member-failed", "pending", "planned"]);
/** 구성원이 일해도 사령관이 풀어야 나아가는 항목 — 열린 목표의 후속 후보는 검토와 함께 선다. 구성원 실패는 지휘관이 먼저 받는다. */
const BLOCKING_REASONS: ReadonlySet<InboxReason> = new Set<InboxReason>(["criteria", "planned", "review", "followup"]);

interface Runner {
  readonly commodoreId: string;
  seen: Set<string>;
  stalledReported: Set<string>;
  notifiedStall: Map<string, string>;
  emptyReported: boolean;
  statuses: Map<string, TrackedStatus>;
  selfWrites: Map<string, number>;
  /** 깨우지 않고 모은 단계 이동 — 다음 턴의 보드 요약에 실리고 비워진다. */
  moves: Map<string, string[]>;
  /** 그룹 대화가 대기 중이 된 시각. */
  idleSince: Map<string, number>;
  /** 이미 전한 실패 — 그 턴이 끝나 쉬기 시작한 시각. 지금의 값과 다르면 사령관이 아직 모르는 실패다. */
  failureHeard: Map<string, number>;
  /** 대기 중으로 깨운(또는 할 일이 없어 넘긴) 보드 서명과 그때의 대기 시작 — 같은 대기가 계속되면 다시 깨우지 않는다. */
  settled: Map<string, { signature: string; idleSince: number | undefined }>;
  /** 지휘관이 쉬기 시작한 시각 — 관측이 `restingSince` 를 싣지 않을 때(끝난 세션 등) 점검이 처음 본 휴식부터 센다. */
  restSince: Map<string, number>;
  /** 목표마다 이미 깨운(또는 다른 깨움의 보드 요약에 실린) 막힌 항목 — 항목이 보드에서 사라지면 거둬, 다시 서면 새로 깨운다. */
  blockedHeard: Map<string, Set<InboxReason>>;
}
/** 정체 깨움을 적재한 시점의 사실 스냅샷 — 전달 시점의 현재 관측과 비교해 정체 유지·재개 여부를 가른다. */
export interface StallNoticeSnapshot {
  readonly at: number;
  readonly diagnosis: StallDiagnosis;
  readonly episode: string | null;
  commanderRestNotice: "pending" | "sent" | "not_sent";
}

/** `objective_view` (`read` / `inbox`)가 싣는 정체 상태 요약 — 현재 정체 중이거나 방금 정체 알림 뒤 재개·해소된 경우만. */
export type ObjectiveStallView =
  | {
    readonly status: "stalled" | "resumed" | "cleared";
    readonly kind: "commander-rest";
    readonly commanderRestMinutes: number;
    readonly workingRoles: readonly string[];
    readonly alertedAt?: string;
    readonly commanderRestNotice?: "pending" | "sent" | "not_sent";
  }
  | {
    readonly status: "stalled" | "resumed" | "cleared";
    readonly kind: "all-idle";
    readonly boardUnchangedMinutes: number;
    readonly alertedAt?: string;
  };

export function objectiveStallView(
  objective: Objective,
  observe: BoardObserver | undefined,
  snapshot: StallNoticeSnapshot | undefined,
  at = Date.now(),
): ObjectiveStallView | null {
  const current = observe ? stallDiagnosis(objective, observe, at) : null;
  if (current) {
    const alertedAt = snapshot ? { alertedAt: new Date(snapshot.at).toISOString() } : {};
    if (current.kind === "commander-rest") {
      const restNotice = snapshot?.diagnosis.kind === "commander-rest"
        ? { commanderRestNotice: snapshot.commanderRestNotice }
        : {};
      return {
        status: "stalled",
        kind: "commander-rest",
        commanderRestMinutes: current.commanderRestMinutes,
        workingRoles: current.workingRoles,
        ...alertedAt,
        ...restNotice,
      };
    }
    return {
      status: "stalled",
      kind: "all-idle",
      boardUnchangedMinutes: current.boardUnchangedMinutes,
      ...alertedAt,
    };
  }
  if (!snapshot) return null;
  if (!stallGate(objective) || (objective.boardUpdatedAt ?? objective.createdAt) > snapshot.at || at - snapshot.at >= STALL_MS) {
    return null;
  }
  const status = observe && groupState(objective, observe) === "working" ? "resumed" : "cleared";
  const alertedAt = new Date(snapshot.at).toISOString();
  if (snapshot.diagnosis.kind === "commander-rest") {
    return {
      status,
      kind: "commander-rest",
      commanderRestMinutes: snapshot.diagnosis.commanderRestMinutes,
      workingRoles: snapshot.diagnosis.workingRoles,
      commanderRestNotice: snapshot.commanderRestNotice,
      alertedAt,
    };
  }
  return {
    status,
    kind: "all-idle",
    boardUnchangedMinutes: snapshot.diagnosis.boardUnchangedMinutes,
    alertedAt,
  };
}

export interface CommodoreBoardWatchDeps {
  readonly reads?: Pick<ObjectiveStore, "wakeReads" | "saveWakeReads" | "find">;
  readonly objectives: (commodoreId: string) => readonly Objective[];
  readonly subscribeObjectives: (listener: (event: ObjectiveEvent) => void) => () => void;
  readonly observe?: BoardObserver;
  readonly notifyCommanderRest?: (objectiveId: string) => Promise<boolean>;
  /** 최근 정체 알림 스냅샷 저장소 — 깨움 요약과 `objective_view` 가 같은 기록을 읽는다. */
  readonly stallNotices?: Map<string, StallNoticeSnapshot>;
  /** 재시작 뒤 잇지 못한 목표 — 꺼낸 것은 다시 오지 않는다. */
  readonly resumeFailures?: {
    readonly take: (commodoreId: string) => readonly { readonly objectiveId: string; readonly title: string; readonly error: string }[];
    readonly subscribe: (listener: (commodoreId: string) => void) => () => void;
  };
  readonly now?: () => number;
}

/** 보드와 같은 대기·운영·정체 규칙. 사령관 feature에는 정규화한 깨움만 보낸다. */
export function createCommodoreBoardWatch(deps: CommodoreBoardWatchDeps, commodoreId: string, sink: CommodoreWakeSink): CommodoreBoardWatch {
  const now = deps.now ?? Date.now;
  const stallNotices = deps.stallNotices ?? new Map<string, StallNoticeSnapshot>();
  const cleanups: (() => void)[] = [];
  let disposed = false;
  // 자문 키는 기동 때 들은 것으로 심지 않는다. 미응답 질문은 아래 첫 점검에서 id마다 한 번만 깨운다.
  const seen = waitingKeys(deps.objectives(commodoreId), deps.observe);
  for (const key of seen) if (key.startsWith("consultation:")) seen.delete(key);
  // 종료로 검토가 끊긴 사이 완료된 목표는 유휴 점검 대상에서 빠진다.
  for (const id of sink.unheard?.objectiveIds ?? []) seen.delete(`followup:${id}`);
  const runner: Runner = { commodoreId, seen, statuses: statusMap(deps.objectives(commodoreId)), stalledReported: new Set(), notifiedStall: new Map(), emptyReported: !hasOpen(deps.objectives(commodoreId)), selfWrites: new Map(), moves: new Map(), idleSince: new Map(), failureHeard: new Map(), settled: new Map(), restSince: new Map(), blockedHeard: new Map() };
  // 감시 이전부터 멈춘 보드는 첫 점검(`settle(…, true)`)이 서명을 채우고, 지난 종료가 듣지 못했다고 남긴 목표(`sink.unheard`)가
  // 아니면 기동으로는 깨우지 않는다. 그 뒤 같은 대기가 계속되면 서명·대기 시작이 모두 같아 다시 깨우지 않는다.
  const wake = (_runner: Runner, code: WakeCode, input?: Parameters<CommodoreWakeSink["wake"]>[1]) => sink.wake(code, input);
  const forgetStatus = (_runner: Runner, objectiveId: string) => sink.forget(objectiveId);
  const publish = (runner: Runner) => sink.stalledChanged([...runner.stalledReported]);
  /** 이번 턴의 보드 범위 — 보드 대기 코드는 지금 그 이유를 가진 목표, 상태·정체는 모인 목표. */
  const ownerOf = (row?: Objective) => row && sink.delegationFor?.(row.id, objectiveDelegation(row));
  const forOwner = (objectives: readonly Objective[], owner?: string) => objectives.filter((row) => ownerOf(row) === owner);
  const scopeOf = (runner: Runner, pending: ReadonlyMap<string, readonly string[]>, delegationId?: string) => {
    const objectives = forOwner(deps.objectives(runner.commodoreId), delegationId);
    const woke = new Map<string, Set<string>>();
    const add = (id: string, code: string) => { let codes = woke.get(id); if (!codes) woke.set(id, codes = new Set()); codes.add(code); };
    for (const [code, ids] of pending) {
      if (BOARD_CODES.has(code as WakeCode)) { for (const objective of objectives) if (waitingReasons(objective, deps.observe).some((reason) => reason === code && !heldForPerson(objective, reason))) add(objective.id, code); }
      else for (const id of ids) add(id, code);
    }
    if (!woke.size) return null;
    return {
      woke: [...woke].map(([id, codes]) => ({ id, codes: [...codes] })),
    };
  };

  /** 지난 상태에서 열려 있던 목표 중 지금 닫힌 것이 있고, 그것이 모두 사령관의 (아직 유예 안의) 쓰기 대상인가. */
  const closedBySelf = (runner: Runner, objectives: readonly Objective[]): boolean => {
    const at = now();
    const open = new Set(objectives.filter((objective) => !objective.done && !objective.removed).map((objective) => objective.id));
    const closed = [...runner.statuses].filter(([id, tracked]) => tracked.status !== "done" && tracked.status !== "removed" && !open.has(id)).map(([id]) => id);
    return closed.length > 0 && closed.every((id) => (runner.selfWrites.get(id) ?? 0) >= at);
  };

  // 보드 사건 — 결정 요청은 그룹이 일하는 중에도 바로 깨운다. 다른 대기 상태는 그 목표에 그룹 대화가 있으면 혼자 깨우지 않고,
  // 그룹이 대기 중이 될 때 그 목표의 보드 요약으로 실린다(막힌 항목은 지휘관이 쉰 채 그룹이 일하면 `blocked` 가 먼저 깨운다).
  // 그룹이 없는 사건(후속 생성 실패, 끝난 목표의 후속 후보)과 사람이 넘겨받은 항목의 마무리도 바로 깨운다.
  // 착수 전 목표(pending)는 깨우지 않는다. 관측이 없는 호스트는 대기 항목마다 바로 깨운다.
  // 줄어든 항목은 조용히 잊어 같은 상태가 돌아오면 다시 본다.
  /** 대기 상태를 다시 보고 아직 듣지 못한 항목으로 깨운다. */
  const waitingChanged = (runner: Runner, objectives: readonly Objective[]) => {
    const current = waitingKeys(objectives, deps.observe);
    const fresh = [...current].filter((key) => !runner.seen.has(key));
    runner.seen = current;
    const digests = new Map<string | undefined, Map<WakeCode, number>>();
    const settled: { code: WakeCode; id: string; detail: string; key: string }[] = [];
    for (const key of fresh) {
      const [head, ...rest] = key.split(":");
      if (head === PERSON_KEY) continue;
      else if (SETTLED_CODES.has(head as WakeCode)) settled.push({ key, code: head as WakeCode, id: rest[0]!, detail: `"${objectives.find((objective) => objective.id === rest[0])?.title ?? rest[0]}" ${rest[1]}` });
      else if (head === "consultation") {
        const id = rest[0]!;
        wake(runner, "consultation", { objectiveId: id, detail: rest[1] ?? id });
        heard(runner, objectives, id);
      } else {
        const objective = objectives.find((row) => row.id === rest[0]);
        if (!objective || !immediate(head as WakeCode, objective)) continue;
        const owner = ownerOf(objective);
        // 지금은 같은 출처여도 턴이 열리기 전에 한 목표만 다시 맡길 수 있다.
        let digest = digests.get(owner);
        if (!digest) digests.set(owner, digest = new Map(inboxDigest(forOwner(objectives, owner), deps.observe)));
        const code = head as WakeCode;
        wake(runner, code, { objectiveId: objective.id, count: digest.get(code) ?? 1 });
      }
    }
    // 사람이 넘겨받은 항목을 끝냈다 — 그 목표와 대상을 깨움 문장과 범위 줄에 남긴다.
    for (const entry of settled) { wake(runner, entry.code, { bump: true, detail: entry.detail, detailId: entry.key, objectiveId: entry.id }); heard(runner, objectives, entry.id); }
  };
  /** 그룹 대화가 대기 중이 되기를 기다리지 않고 바로 깨울 대기 항목인가. */
  const immediate = (code: WakeCode, objective: Objective | undefined): boolean => {
    const observe = deps.observe;
    if (!observe) return true;
    if (code === "followup-failed") return true;
    if (code === "pending") return false;
    return !objective || !!objective.done || !observe(objective.id);
  };
  /**
   * 이 목표로 이미 깨웠다 — 지금 보드 서명과 대기 시작을 대기 중 깨움이 들은 것으로 둔다(같은 대기가 계속되면 두 번 깨우지
   * 않는다). 중간에 일하고 다시 대기 중이 되면 대기 시작이 달라져 새 사건으로 깨운다. 그 턴의 보드 요약에 실린 막힌 항목도
   * 들은 것으로 둔다.
   */
  const heard = (runner: Runner, objectives: readonly Objective[], objectiveId: string) => {
    const objective = objectives.find((candidate) => candidate.id === objectiveId);
    if (!objective) return;
    runner.settled.set(objectiveId, { signature: boardSignature(objective), idleSince: runner.idleSince.get(objectiveId) });
    hearBlocked(runner, objective);
  };
  /** 지금 선 사령관 몫의 막힌 항목을 들은 것으로 둔다 — 지휘관 턴이 끝나기를 기다리는 검토는 아직 서지 않았다. */
  const hearBlocked = (runner: Runner, objective: Objective) => {
    const reasons = blockingReasons(objective, waitingReasons(objective, deps.observe));
    if (!reasons.length) return;
    let heardReasons = runner.blockedHeard.get(objective.id);
    if (!heardReasons) runner.blockedHeard.set(objective.id, heardReasons = new Set());
    for (const reason of reasons) heardReasons.add(reason);
  };
  /** 보드를 다시 본다 — 대기 상태, 빈 보드, 상태 변화. */
  const boardChanged = (runner: Runner) => {
    const objectives = deps.objectives(runner.commodoreId);
    // 점검 사이에 사라졌다 다시 선 막힌 항목도 새 항목이다 — 사건마다 거둔다.
    for (const objective of objectives) forgetBlocked(runner, objective);
    waitingChanged(runner, objectives);
    const empty = !hasOpen(objectives);
    // 사령관 자신의 완료·정리로 보드가 비었으면 깨우지 않는다 — 방금 닫힌 목표가 모두 그의 쓰기 대상이면 그것은 제가 한 일이다.
    if (empty && !runner.emptyReported && !closedBySelf(runner, objectives)) wake(runner, "empty");
    runner.emptyReported = empty;
    // 상태 변화 — 목표가 한 단계 옮겨 갈 때마다(새 목표·지워짐 포함). 사령관 자신의 쓰기와 그 쓰기로
    // 생긴 목표는 뺀다. 관측이 없으면 모두 깨우고, 나머지는 다음 턴의 보드 요약에 싣는다.
    // 기동 뒤에 live로 나타난 목표는 한 번 깨운다 — 단, 지휘관이 일하는 중이면 moves·settle로
    // 이어지므로 일하는 이가 없는(미착수·대기) 새 목표만 깨운다. 재시작은 statuses를 미리 심어
    // 두어 이 갈래로 오지 않으므로 폭풍이 없고, 끝난·지워진 채로 나타난 것은 moves에만 싣는다.
    for (const change of statusChanges(runner, objectives)) {
      if (!deps.observe) wake(runner, "status", { bump: true, detail: change.text, objectiveId: change.id });
      else {
        runner.moves.set(change.id, [...(runner.moves.get(change.id) ?? []), change.move]);
        if (change.fresh && change.status !== "done" && change.status !== "removed" && !commanderWorking(deps.observe, change.id)) wake(runner, "status", { bump: true, detail: change.text, objectiveId: change.id });
      }
    }
  };
  const warnBoard = (phase: string, error: unknown) => {
    console.warn(`[objectives] commodore board ${phase} skipped: ${error instanceof Error ? error.message : String(error)}`);
  };
  cleanups.push(deps.subscribeObjectives((event) => {
    if (!disposed && sink.automatic() && event.commodoreId === commodoreId) {
      try { boardChanged(runner); } catch (error) { warnBoard("changed", error); }
    }
  }));

  // 그룹 대화의 대기 중 — 열린 목표에서 지휘관과 띄운 구성원이 모두 멈춘 상태가 이어지면 들어선 것이다.
  // 들어설 때 한 번 깨운다: 같은 대기가 계속되는 동안은(서명과 대기 시작이 모두 같으면) 다시 깨우지 않고(그 뒤는 정체 판정이
  // 맡는다), 남은 일이 모두 사람 몫이면 깨우지 않는다. 중간에 일하고 다시 대기 중이 되면 서명이 같아도 새 사건으로 깨운다.
  // 대기 항목(기준·개시·결정·검토·후속·구성원 실패)과 단계 이동은 이 깨움의 보드 요약으로 실린다.
  // 감시가 막 섰을 때(Console 재시작·자동 운영 시작) 이미 대기 중인 그룹은 지난 종료가 듣지 못했다고 남긴 목표(`sink.unheard`)의
  // 미처리 대기 항목으로만 깨운다. 기동 자체나 진행 상태만으로는 깨우지 않는다.
  // 그룹이 아직 일하는 목표는 `blocked` 가 맡는다.
  const settle = (runner: Runner, seeded: boolean) => {
    if (disposed || !sink.automatic() || !deps.observe) return;
    const observe = deps.observe;
    const objectives = deps.objectives(runner.commodoreId);
    const at = now();
    const pending: { objective: Objective; since: number; signature: string; failedRest: number | undefined; unheard: boolean }[] = [];
    let waitForReports = false;
    const open = new Set<string>();
    for (const objective of objectives) {
      if (objective.done || objective.removed) continue;
      open.add(objective.id);
      forgetBlocked(runner, objective);
      const commander = observe(objective.id);
      if (commander && commanderResting(commander)) { if (!runner.restSince.has(objective.id)) runner.restSince.set(objective.id, at); }
      else runner.restSince.delete(objective.id);
      if (!groupIdle(objective, observe)) { runner.idleSince.delete(objective.id); blocked(runner, objective, observe, at); continue; }
      // 뜨지도 못하고 실패한 턴은 점검 사이에 지나가 계속 쉰 것처럼 보인다. 임무가 없는 목표에는 달리 알릴 길이 없으니 새 대기로 센다.
      // 기동 때 이미 서 있던 실패는 새 사건이 아니다.
      const failedRest = runsWithoutMissions(objective.executionMode) && commander?.output?.outcome === "failed" ? commander.restingSince : undefined;
      const idle = runner.idleSince.get(objective.id);
      if (failedRest === undefined) runner.failureHeard.delete(objective.id);
      else if (seeded) runner.failureHeard.set(objective.id, failedRest);
      const unheard = failedRest !== undefined && failedRest !== runner.failureHeard.get(objective.id);
      const since = unheard && idle !== undefined && idle < failedRest ? failedRest : idle ?? (seeded ? at - SETTLE_MS : at);
      runner.idleSince.set(objective.id, since);
      const signature = boardSignature(objective);
      const last = runner.settled.get(objective.id);
      const hear = () => { if (failedRest !== undefined) runner.failureHeard.set(objective.id, failedRest); };
      if (last?.signature === signature && last?.idleSince === since) { hear(); continue; }
      // 검토 대기로 둔 Swarm과 항해는 사람과 지휘관이 말을 주고받을 때마다 쉰다. 이미 들은 보고 그대로면 다시 깨우지 않는다.
      if (last?.signature === signature && runsWithoutMissions(objective.executionMode) && objective.awaitingReview) { runner.settled.set(objective.id, { signature, idleSince: since }); hear(); continue; }
      // 구성원 보고가 끼지 않는 구상 결과·인계는 연속 두 번의 유휴 관측으로 확인한다. 이미 멈춰 확인 중인
      // 다른 그룹의 보고는 함께 묶되, 일하는 중이거나 이미 들은 그룹 때문에 늦추지 않는다.
      const planned = objective.planning && (objective.missions.length > 0 || objective.criteriaProposals.length > 0);
      const quick = (objective.awaitingReview || planned)
        && !objective.members.some((member) => member.sessionName !== null)
        && !objective.consultations?.some((entry) => !entry.reply)
        && (runner.selfWrites.get(objective.id) ?? 0) < at;
      if (!quick && at - since < SETTLE_MS) waitForReports = true;
      pending.push({ objective, since, signature, failedRest, unheard });
    }
    for (const { objective, since, signature, failedRest, unheard } of pending) {
      if (at - since < (waitForReports ? SETTLE_MS : SETTLE_CHECK_MS)) continue;
      runner.settled.set(objective.id, { signature, idleSince: since });
      if (failedRest !== undefined) runner.failureHeard.set(objective.id, failedRest);
      hearBlocked(runner, objective);
      // 사령관 자신이 막 쓴 보드는 제가 한 일이다 — 그 서명으로는 깨우지 않는다. 그 뒤 실패한 턴은 사령관이 아직 모른다.
      if (!unheard && (runner.selfWrites.get(objective.id) ?? 0) >= at) continue;
      // 기동 때 이미 선 대기는 지난 종료가 듣지 못한 목표의 것만 새 사건이다.
      if (seeded && !sink.unheard?.all && !sink.unheard?.objectiveIds.includes(objective.id)) continue;
      if (awaitsCommodore(objective, observe)) wake(runner, "settled", { bump: true, detail: `"${objective.title}"`, objectiveId: objective.id });
    }
    for (const map of [runner.idleSince, runner.failureHeard, runner.settled, runner.restSince, runner.blockedHeard]) for (const id of [...map.keys()]) if (!open.has(id)) map.delete(id);
  };
  // 막힌 항목 — 구성원이 일해 그룹이 대기 중이 되지 않는데 지휘관이 `BLOCK_MS` 쉬었고, 사령관이 풀어야 나아가는 항목(기준 제안·개시
  // 대기·검토와 그 후속 후보)이 서 있으면 항목마다 한 번 깨운다. 같은 점검에서 선 항목은 한 턴으로 모인다. 그때의 보드 서명과
  // 대기 시작을 들은 것으로 두어, 같은 대기가 계속되면 다시 깨우지 않는다. 중간에 일하고 다시 대기 중이 되면 새 사건으로 깨운다.
  // 지휘관이 일하는 동안은 쉼 시계가 가지 않는다.
  const blocked = (runner: Runner, objective: Objective, observe: BoardObserver, at: number) => {
    if ((runner.selfWrites.get(objective.id) ?? 0) >= at) return;
    const commander = observe(objective.id);
    const since = commander?.restingSince ?? runner.restSince.get(objective.id);
    if (!commander || !commanderResting(commander) || since === undefined || at - since < BLOCK_MS) return;
    const heardReasons = runner.blockedHeard.get(objective.id);
    const fresh = blockingReasons(objective, waitingReasons(objective, observe)).filter((reason) => !heardReasons?.has(reason));
    if (!fresh.length) return;
    for (const code of fresh) wake(runner, code, { detail: `"${objective.title}"`, objectiveId: objective.id });
    heard(runner, [objective], objective.id);
  };
  /** 보드에서 사라진 막힌 항목을 들은 목록에서 거둔다 — 그 항목이 다시 서면 새 항목이다. 지휘관의 활동과 상관없는 항목의 존재로 본다. */
  const forgetBlocked = (runner: Runner, objective: Objective) => {
    const heardReasons = runner.blockedHeard.get(objective.id);
    if (!heardReasons) return;
    const standing = new Set(inboxReasons(objective));
    for (const reason of [...heardReasons]) if (!standing.has(reason)) heardReasons.delete(reason);
    if (!heardReasons.size) runner.blockedHeard.delete(objective.id);
  };
  const settleTimer = setInterval(() => {
    try { settle(runner, false); } catch (error) { warnBoard("settle", error); }
  }, SETTLE_CHECK_MS);
  settleTimer.unref?.();
  cleanups.push(() => clearInterval(settleTimer));
  queueMicrotask(() => {
    if (disposed || !sink.automatic()) return;
    try {
      waitingChanged(runner, deps.objectives(runner.commodoreId));
      settle(runner, true);
    } catch (error) { warnBoard("init", error); }
  });

  /** 이번 턴의 보드 요약 — 깨운 목표의 지금 자리와 지난 턴 뒤 이동, 그리고 깨우지 않은 목표의 이동. 이동 기록은 여기서 비운다. */
  const briefOf: CommodoreBoardWatch["brief"] = (ids, scope, delegationId, consultationIds, returnIds) => {
    const objectives = deps.objectives(runner.commodoreId);
    const byId = new Map(objectives.map((objective) => [objective.id, objective]));
    const at = now();
    const woke = [...new Set(delegationId && scope ? scope.woke.map((item) => item.id) : ids)].filter((id) => byId.has(id));
    const wokeForStall = new Set(scope
      ? scope.woke.filter((item) => item.codes.includes("stalled")).map((item) => item.id)
      : woke.filter((id) => stallNotices.has(id)));
    const lines: string[] = [];
    const quotes = wakeQuotes(lines);
    const provisionalFollowups: string[] = [];
    for (const id of woke.slice(0, BRIEF_OBJECTIVES)) {
      const objective = byId.get(id)!;
      const done = objective.missions.filter((mission) => mission.done).length;
      const progress = objectiveProgress(objective);
      const reasons = inboxReasons(objective, deps.observe ? { observe: deps.observe, now: at } : {});
      const mine = reasons.filter((reason) => !heldForPerson(objective, reason)).map((reason) => REASON_WORDS[reason]);
      const theirs = reasons.filter((reason) => heldForPerson(objective, reason)).map((reason) => REASON_WORDS[reason]);
      lines.push(`- ${objective.id} "${objective.title}"`);
      lines.push(`  requestSource: ${JSON.stringify(objective.requestSource ?? null)}`);
      lines.push(`  status: ${STATUS_WORDS[objectiveStatus(objective)]}${objective.executionMode === "swarm" ? " · swarm" : objective.executionMode === "voyage" ? ` · voyage, criteria sealed ${progress.done}/${progress.total}` : objective.missions.length ? ` · missions ${done}/${objective.missions.length} done` : " · no missions"}`);
      if (objective.executionMode === "voyage" && !objective.done && !objective.removed) {
        if (objective.awaitingReview) lines.push("  All Voyage criteria sealed. Review each against its evidence.");
        else if (objective.commenced && deps.observe && groupIdle(objective, deps.observe)) lines.push(`  ${stoppedWords(deps.observe(objective.id))} Check unsealed criteria ${objective.criteria.flatMap((criterion, index) => criterionSealed(criterion) ? [] : [index + 1]).join(", ")} for blockers.`);
      } else if (objective.swarmReport) {
        const rec = objective.swarmReport.recommendation ? `, recommendation: ${objective.swarmReport.recommendation}` : "";
        lines.push(`  swarmReport: ${JSON.stringify(objective.swarmReport.summary)} (files: ${objective.swarmReport.files.length}${rec})`);
      }
      if (mine.length) lines.push(`  waits on you: ${mine.join(", ")}`);
      if (theirs.length) lines.push(`  waits on the person: ${theirs.join(", ")}`);
      const stall = stallLine(objective, deps.observe, stallNotices.get(id), wokeForStall.has(id), at);
      if (stall) lines.push(`  stall: ${stall}`);
      const group = groupLine(objective, deps.observe, runner.idleSince.get(id), at);
      if (group) lines.push(`  group: ${group}`);
      const moves = runner.moves.get(id);
      if (moves?.length) lines.push(`  since your last turn: ${moves.join("; ")}`);
      runner.moves.delete(id);
      if (objective.removed) continue;

      // 같은 목표의 다른 대상이나 이전 넘김에 달린 글을 이번 답으로 싣지 않는다.
      const returns = returnIds?.get(id);
      if (returns) {
        for (const { target, settled } of objective.personHolds) {
          if (!settled?.annotation || !returns.includes(settlementKey("returned", id, target, settled.at))) continue;
          if (!quotes.quote(`Person's ${target} annotation`, settled.annotation, 160)) lines.push("  Read section objective for the full annotation.");
        }
      }
      const asks = consultationIds?.get(id);
      if (asks) {
        let readQuestions = false;
        for (const ask of objective.consultations) {
          if (ask.reply || !asks.includes(ask.id)) continue;
          if (!quotes.quote(`Commander question ${ask.id}`, ask.question, 1_500, 200)) readQuestions = true;
        }
        if (readQuestions) lines.push("  Read section consultations for the full questions.");
      }
      if (!scope?.woke.some((item) => item.id === id && item.codes.includes("settled"))) continue;
      if (objective.planning) appendPlan(objective, lines, quotes);
      if (reasons.includes("followup") && !heldForPerson(objective, "followup")) {
        const open = objective.followups.filter((f) => f.state === "open").map(({ id, rev, title }) => ({ id, rev, title }));
        // 인계 사건 때 지휘관이 일하고 있었다면 대기 키가 아직 없다. 이번 검토에 함께 실은 후보는
        // 같은 턴의 완료 사건이 새 대기로 보지 않게 한다. 판단이나 후보 상태는 바꾸지 않는다.
        if (!quotes.add(`Commander follow-ups (decide at this review, no separate wake): ${JSON.stringify(open)}`)) {
          lines.push("  Read section followups for open candidates.");
        } else if (!runner.seen.has(`followup:${id}`)) {
          provisionalFollowups.push(id);
        }
      }
    }
    if (woke.length > BRIEF_OBJECTIVES) { lines.push(`- and ${woke.length - BRIEF_OBJECTIVES} more (read the board)`); for (const id of woke.slice(BRIEF_OBJECTIVES)) runner.moves.delete(id); }
    const others = [...runner.moves].filter(([id, moves]) => moves.length && ownerOf(byId.get(id)) === delegationId);
    for (const [id] of others) runner.moves.delete(id);
    const otherLines = others.slice(0, BRIEF_OBJECTIVES).map(([id, moves]) => `- ${id}${byId.has(id) ? ` "${byId.get(id)!.title}"` : ""}: ${moves.join("; ")}\n  requestSource: ${JSON.stringify(byId.get(id)?.requestSource ?? null)}`);
    if (others.length > BRIEF_OBJECTIVES) otherLines.push(`- and ${others.length - BRIEF_OBJECTIVES} more`);
    // 대기 수만 온 경우에도 해당 목표의 변경분은 싣되 기존 상태 요약은 늘리지 않는다.
    const targets = scope ? scope.woke.map(({ id }) => id) : woke;
    const changes = deps.reads && targets.length ? prepareWakeChanges(deps.reads, runner.commodoreId,
      [...new Set(targets)].flatMap((id) => byId.get(id) ?? [])) : null;
    if (!lines.length && !otherLines.length && !changes?.text) return null;
    const text = [...(lines.length ? ["Board at wake:", ...lines] : []), ...(otherLines.length ? ["Other objectives moved since your last turn:", ...otherLines] : []),
      ...(changes?.text ? [changes.text] : [])].join("\n");
    for (const id of provisionalFollowups) runner.seen.add(`followup:${id}`);
    const rollback = () => {
      for (const id of provisionalFollowups) {
        const key = `followup:${id}`;
        // 이미 완료 사건이 지나갔으면 유휴 재시도는 거둬진다. 그때 막은 후속을 지금 다시 줄에 넣는다.
        if (runner.statuses.get(id)?.status === "done" && runner.seen.has(key)) wake(runner, "followup", { objectiveId: id });
        else runner.seen.delete(key);
      }
    };
    return { text, acknowledge: () => changes?.acknowledge(), rollback };
  };

  /** 보드 도구를 감싸 사령관이 쓰는 목표를 표시한다 — 쓰는 동안과 끝난 뒤 잠깐, 그 목표의 상태 변화는 사령관 자신의 것이다. */
  const selfAttributed = (runner: Runner, tool: ConsoleMcpTool, turn: CommodoreTurnBindings): ConsoleMcpTool => ({
    ...tool,
    execute: async (args, context) => {
      // 종료 알림은 보드를 변경하는 마지막 기회가 아니다. 이미 실행 중인 쓰기를 되돌리지는 않는다.
      if (disposed || turn.stopping()) return { content: [{ type: "text", text: JSON.stringify({ error: "commodore_stopping" }) }], isError: true };
      const targets = writeTargets(args);
      for (const id of targets) runner.selfWrites.set(id, Number.POSITIVE_INFINITY);
      let busy: string | null = null;
      try {
        const result = await tool.execute(args, context);
        // 지휘관이 일하는 중이라 개시가 거절됐다 — 그 목표의 개시 대기는 들은 항목에서 내리고 대기 중 깨움도 다시 세워, 그 일이 끝나
        // 그룹이 대기 중이 되면 보드가 그대로여도 다시 깨운다. 점검 주기보다 짧은 턴이어도 이 거절이 일하던 때를 증언한다.
        const call = (args ?? {}) as { action?: unknown; objectiveId?: unknown };
        if (call.action === "commence" && typeof call.objectiveId === "string" && (result as { structuredContent?: { error?: unknown } }).structuredContent?.error === "objective_busy") busy = call.objectiveId;
        return result;
      } finally {
        const until = now() + SELF_WRITE_GRACE_MS;
        // 이 목표에 쓴 손은 그 목표의 지금 상태를 보고 행동했다 — 턴 도중 쌓인 그 목표의 상태·정체 사유는 처리된 것이라 다음 턴을 열지 않는다.
        for (const id of targets) { runner.selfWrites.set(id, until); forgetStatus(runner, id); }
        if (busy) { runner.seen.delete(`planned:${busy}`); runner.settled.delete(busy); runner.idleSince.delete(busy); runner.selfWrites.delete(busy); runner.blockedHeard.get(busy)?.delete("planned"); }
      }
    },
  });

  const statusChanges = (runner: Runner, objectives: readonly Objective[]): { readonly id: string; readonly text: string; readonly move: string; readonly fresh: boolean; readonly status: ObjectiveStatus }[] => {
    const at = now();
    for (const [id, until] of runner.selfWrites) if (until < at) runner.selfWrites.delete(id);
    const tracked = statusMap(objectives);
    const byId = new Map(objectives.map((objective) => [objective.id, objective]));
    // 사령관이 직접 만든 목표(사령관이 고른 후속 포함)는 새로 나타나도 깨우지 않는다 — 제가 한 일이다.
    const createdHere = (objective: Objective): boolean => {
      const added = objective.addedBy;
      if (typeof added === "object" && added !== null && "kind" in added && added.kind === "commodore") return true;
      const origin = objective.origin;
      if (!origin) return false;
      return !!byId.get(origin.objectiveId)?.followupBatches?.some((batch) =>
        typeof batch.by === "object" && batch.by !== null && "kind" in batch.by && batch.by.kind === "commodore" &&
        batch.items.some((item) => item.candidateId === origin.candidateId));
    };
    const changes: { id: string; text: string; move: string; fresh: boolean; status: ObjectiveStatus }[] = [];
    for (const objective of objectives) {
      const next = tracked.get(objective.id)!;
      const previous = runner.statuses.get(objective.id);
      if (previous?.status === next.status) continue;
      // 검토 대기로 옮긴 목표도 지휘관이 그 턴을 마칠 때까지 미룬다 — 옛 상태를 남겨 두어 다시 볼 때 이 전환으로 깨운다.
      if (next.status === "review" && commanderWorking(deps.observe, objective.id)) continue;
      runner.statuses.set(objective.id, next);
      if (runner.selfWrites.has(objective.id)) continue;
      // 임무가 끝나 인계를 기다리는 단계는 지휘관의 몫이다(후속 정리 뒤 인계한다) — 사령관은 검토 대기나 정체로 깨운다.
      if (next.status === "missions-done") continue;
      if (previous === undefined && createdHere(objective)) continue;
      const move = `${STATUS_WORDS[previous?.status ?? "new"]} → ${STATUS_WORDS[next.status]}`;
      changes.push({ id: objective.id, text: `"${objective.title}" ${move}`, move, fresh: previous === undefined, status: next.status });
    }
    // 보드에서 영영 사라진 목표(영구 삭제)도 지워짐이다.
    for (const [id, previous] of [...runner.statuses]) {
      if (byId.has(id)) continue;
      runner.statuses.delete(id);
      if (previous.status === "removed" || runner.selfWrites.has(id)) continue;
      const move = `${STATUS_WORDS[previous.status]} → ${STATUS_WORDS.removed}`;
      changes.push({ id, text: `${id} ${move}`, move, fresh: false, status: previous.status });
    }
    return changes;
  };


  // 재시작이나 턴 재기상으로 잇지 못한 목표가 있을 때만 사령관을 깨운다. 감시를 세운 직후의 것도 한 번 본다.
  if (deps.resumeFailures) {
    const failures = deps.resumeFailures;
    const report = () => {
      if (disposed) return;
      for (const failure of failures.take(runner.commodoreId)) {
        const reason = failure.error === "commander_retry_failed" ? "the Commander's one automatic retry did not recover" : `after a Console restart: ${failure.error}`;
        wake(runner, "resume-failed", { bump: true, detail: `"${failure.title}" (${reason})`, objectiveId: failure.objectiveId });
      }
    };
    cleanups.push(failures.subscribe((commodoreId) => { if (commodoreId === runner.commodoreId) report(); }));
    const first = setTimeout(report, 0);
    first.unref?.();
    cleanups.push(() => clearTimeout(first));
  }

  // 정체 — 보드와 같은 판정(`stallDiagnosis`): 임무가 남았는데 구성원이 일하는 동안 지휘관이 오래 쉬거나, 보드가 오래 그대로인데
  // 모두 쉰다. 새로 정체된 목표만 한 번 깨우고, 움직이거나 보드에서 사라지면 표시를 거둔다.
  const stallTimer = setInterval(() => {
    if (disposed || !sink.automatic() || !deps.observe) return;
    try {
      const at = now();
      const objectives = deps.objectives(runner.commodoreId);
      const diagnosed = new Map<string, StallDiagnosis>();
      for (const objective of objectives) {
        const diagnosis = stallDiagnosis(objective, deps.observe, at);
        if (diagnosis) diagnosed.set(objective.id, diagnosis);
      }
      const stalled = new Set(diagnosed.keys());
      let changed = false;
      for (const id of [...runner.stalledReported]) if (!stalled.has(id)) { runner.stalledReported.delete(id); changed = true; }
      // 끝난 에피소드의 통지 기록은 거둔다 — 보드가 앞으로 가거나 일하는 명단이 바뀌거나 관문을 못 넘으면 다음 정체는 새 에피소드다.
      // 통지 때문에 생긴 지휘관 턴은 서명을 바꾸지 않으므로 기록이 남아 되울림을 막는다.
      for (const [id, episode] of [...runner.notifiedStall]) {
        const current = objectives.find((objective) => objective.id === id);
        if (!current || stallEpisode(current, deps.observe) !== episode) runner.notifiedStall.delete(id);
      }
      // 닫히거나 제거된 목표 또는 오래된 정체 스냅샷은 거둔다.
      for (const [id, snapshot] of [...stallNotices]) {
        const current = objectives.find((objective) => objective.id === id);
        if (!current || current.done || current.removed || at - snapshot.at >= STALL_MS) stallNotices.delete(id);
      }
      for (const id of stalled) {
        if (runner.stalledReported.has(id)) continue;
        runner.stalledReported.add(id); changed = true;
        const current = objectives.find((objective) => objective.id === id);
        const episode = current ? stallEpisode(current, deps.observe) : null;
        if (episode !== null && runner.notifiedStall.get(id) === episode) continue;
        const title = current?.title ?? id;
        const diagnosis = diagnosed.get(id)!;
        const shouldNotifyRest = diagnosis.kind === "commander-rest" && !!deps.notifyCommanderRest;
        const snapshot: StallNoticeSnapshot = {
          at,
          diagnosis,
          episode,
          commanderRestNotice: shouldNotifyRest ? "pending" : "not_sent",
        };
        stallNotices.set(id, snapshot);
        wake(runner, "stalled", { bump: true, detail: title, objectiveId: id });
        if (shouldNotifyRest) {
          void deps.notifyCommanderRest!(id)
            .then((sent) => { snapshot.commanderRestNotice = sent ? "sent" : "not_sent"; })
            .catch(() => { snapshot.commanderRestNotice = "not_sent"; });
        }
        if (episode !== null) runner.notifiedStall.set(id, episode);
      }
      if (changed) publish(runner);
    } catch (error) { warnBoard("stall", error); }
  }, STALL_CHECK_MS);
  stallTimer.unref?.();
  cleanups.push(() => clearInterval(stallTimer));

  return {
    stillIdle: (id) => {
      const since = runner.idleSince.get(id);
      if (since === undefined || since !== runner.settled.get(id)?.idleSince || !deps.observe) {
        // 전하지 못하고 거두는 깨움이다 — 다시 쉬면 같은 보고라도 깨우게 들은 기록을 지운다.
        runner.settled.delete(id); runner.failureHeard.delete(id);
        return false;
      }
      const objective = deps.reads ? deps.reads.find(id) : deps.objectives(commodoreId).find((row) => row.id === id);
      if (objective && !objective.done && !objective.removed && groupIdle(objective, deps.observe)) return awaitsCommodore(objective, deps.observe);
      // 다음 점검 전에 끝나는 짧은 재개도 새 대기 구간으로 센다.
      runner.idleSince.delete(id);
      runner.settled.delete(id);
      return false;
    },
    recount: (delegationId) => new Map(inboxDigest(forOwner(deps.objectives(commodoreId), delegationId), deps.observe)),
    scope: (pending, owner) => scopeOf(runner, pending, owner),
    empty: () => !hasOpen(deps.objectives(commodoreId)),
    brief: briefOf,
    attribute: (tool, turn) => selfAttributed(runner, tool, turn),
    dispose: () => { disposed = true; for (const cleanup of cleanups.splice(0)) cleanup(); },
  };
}

function statusMap(objectives: readonly Objective[]): Map<string, TrackedStatus> {
  return new Map(objectives.map((objective) => [objective.id, { status: objectiveStatus(objective) }]));
}

/** 열린 목표가 하나라도 있다 — 없으면 「빈 보드」로 한 번 깨운다. */
function hasOpen(objectives: readonly Objective[]): boolean {
  return objectives.some((objective) => !objective.done && !objective.removed);
}

/** 구역을 읽는 동안 생긴 새 변경은 사령관의 쓰기가 아니다. */
function writeTargets(args: unknown): readonly string[] {
  if (!args || typeof args !== "object") return [];
  const input = args as { action?: unknown; objectiveId?: unknown; objectiveIds?: unknown; into?: unknown; from?: unknown };
  if (input.action === "read") return [];
  const ids = [input.objectiveId, ...(Array.isArray(input.objectiveIds) ? input.objectiveIds : []), input.into, ...(Array.isArray(input.from) ? input.from : [])];
  return ids.filter((id): id is string => typeof id === "string");
}

/**
 * 감독자가 듣는 대기 이유 — inbox 보기와 같은 관측으로, 지휘관 턴이 도는 동안의 목표는 개시 대기가 아니다. 정체는 정체 타이머가
 * 따로 깨우므로 뺀다.
 */
function waitingReasons(objective: Objective, observe: BoardObserver | undefined): readonly InboxReason[] {
  // 검토 대기도 지휘관이 그 턴을 마친 뒤에 — 인계는 턴 도중에 기록되고, 그 턴이 끝나기 전의 완료는 objective_busy 다.
  // 인계와 함께 선 후속 후보도 같은 때에 — 검토와 한 번에 깨워 모인 후보 전체를 판단하게 한다.
  const atReview = (reason: InboxReason) => reason === "review" || (reason === "followup" && !objective.done);
  return inboxReasons(objective, observe ? { observe } : {}).filter((reason) => reason !== "stalled" && !(atReview(reason) && commanderWorking(observe, objective.id)));
}

/** 사령관 몫으로 남은 막힌 항목 — 사람에게 넘긴 것은 뺀다. */
function blockingReasons(objective: Objective, reasons: readonly InboxReason[]): readonly InboxReason[] {
  return reasons.filter((reason) => BLOCKING_REASONS.has(reason) && !heldForPerson(objective, reason));
}

/** 지휘관이 쉬는가 — 그룹 대기 중(`groupIdle`)의 지휘관 조건과 같다: 휴면·대기·끝남. */
function commanderResting(observation: NonNullable<ReturnType<BoardObserver>>): boolean {
  return observation.lifecycle === "dormant" || (observation.lifecycle === "live" && (observation.activity === "idle" || observation.activity === "ended"));
}

/** 지휘관이 일하는 중인가(턴 또는 백그라운드 작업) — 관측이 없으면 아니다. */
function commanderWorking(observe: BoardObserver | undefined, objectiveId: string): boolean {
  const observation = observe?.(objectiveId);
  return !!observation && observation.lifecycle === "live" && (observation.activity === "running" || observation.activity === "background");
}

/**
 * 보드의 대기 상태 항목 — `code:objectiveId`, 결정 요청은 개정까지(같은 목표의 새 요청도 새 항목). 이유는 inbox 보기와 같다.
 * 사람에게 넘긴 항목은 `person:` 머리를 단다 — 깨우지 않는다. 돌려받으면 머리 없는 새 항목이 되어 그때 깨운다.
 */
function waitingKeys(objectives: readonly Objective[], observe?: BoardObserver): Set<string> {
  const keys = new Set<string>();
  for (const objective of objectives) {
    for (const reason of waitingReasons(objective, observe)) {
      const head = heldForPerson(objective, reason) ? `${PERSON_KEY}:` : "";
      keys.add(head + `${reason}:${objective.id}`);
    }
    // 넘김이 끝난 사건 — 끝난 시각까지 키에 실어 같은 대상의 다음 넘김이 끝나도 새 항목이 된다.
    for (const hold of objective.personHolds ?? []) if (hold.settled) keys.add(settlementKey(hold.settled.outcome, objective.id, hold.target, hold.settled.at));
    for (const consult of objective.consultations ?? []) if (!consult.reply) keys.add(`consultation:${objective.id}:${consult.id}`);
  }
  return keys;
}

/** 사령관이 사람에게 넘겨 지금 사람이 답할 차례인 대기 이유. */
function heldForPerson(objective: Objective, reason: InboxReason): boolean {
  const target = holdTargetOf(reason);
  return !!target && !!livePersonHold(objective, target);
}

/** 남은 대기 상태의 수 — 지금 그 이유를 가진 목표 수(절대값). 없으면 빈 목록이다. */
function inboxDigest(objectives: readonly Objective[], observe?: BoardObserver): readonly [WakeCode, number][] {
  // 보드가 아는 이유 코드는 깨움 코드와 이름이 같다 — 보드가 새 이유를 더하면 여기 순서에 넣는다.
  const counts = new Map<string, number>();
  for (const objective of objectives) for (const reason of waitingReasons(objective, observe)) if (!heldForPerson(objective, reason)) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return (["criteria", "review", "followup", "followup-failed", "member-failed", "pending", "planned"] as const).flatMap((code) => (counts.get(code) ? [[code, counts.get(code)!] as [WakeCode, number]] : []));
}

/**
 * 대기 중인 그룹에 사령관이 할 일이 있나 — 사령관 몫의 대기 항목이 있거나, 사람에게 넘긴 항목 없이 일이 멈췄다(구상 중·개시됨).
 * 사람에게 넘긴 항목을 기다리며 멈춘 그룹은 사람의 몫이다.
 */
function awaitsCommodore(objective: Objective, observe: BoardObserver): boolean {
  if (runsWithoutMissions(objective.executionMode) && objective.stoppedAt !== null) return false;
  if (waitingReasons(objective, observe).some((reason) => !heldForPerson(objective, reason))) return true;
  if ((objective.personHolds ?? []).some((hold) => livePersonHold(objective, hold.target))) return false;
  return objective.planning || objective.commenced;
}

/** 정체 사유를 측정 기간과 알림 시점 상태로 분리해 한 구절로 옮긴다. */
function formatStallDiagnosis(diagnosis: StallDiagnosis): string {
  if (diagnosis.kind === "commander-rest") {
    return `commander rested ${diagnosis.commanderRestMinutes} min; ${diagnosis.workingRoles.join(", ")} active at alert`;
  }
  return `board unchanged for ${diagnosis.boardUnchangedMinutes} min; all sessions idle at alert`;
}

function restNoticeSuffix(notice: StallNoticeSnapshot["commanderRestNotice"]): string {
  if (notice === "sent") return "; commander rest notice sent";
  if (notice === "pending") return "; commander rest notice sending";
  return "; commander rest notice not sent";
}

/** 보드 요약의 정체 줄 — 지금도 정체인지, 알림 뒤 이미 재개·해소됐는지와 정체 사유를 비교해 적는다. */
function stallLine(
  objective: Objective,
  observe: BoardObserver | undefined,
  snapshot: StallNoticeSnapshot | undefined,
  wokeForStall: boolean,
  at: number,
): string | null {
  const current = observe ? stallDiagnosis(objective, observe, at) : null;
  if (current) {
    const suffix = current.kind === "commander-rest" && snapshot?.diagnosis.kind === "commander-rest"
      ? restNoticeSuffix(snapshot.commanderRestNotice)
      : "";
    return `still stalled (${formatStallDiagnosis(current)}${suffix})`;
  }
  if (!wokeForStall) return null;
  const trigger = snapshot
    ? `${formatStallDiagnosis(snapshot.diagnosis)}${snapshot.diagnosis.kind === "commander-rest" ? restNoticeSuffix(snapshot.commanderRestNotice) : ""}`
    : "unknown trigger";
  if (observe && groupState(objective, observe) === "working") {
    return `resumed — no longer stalled (alert trigger: ${trigger}; sessions are now running)`;
  }
  return `cleared — no longer stalled (alert trigger: ${trigger})`;
}

/** 보드 요약의 그룹 줄 — 대기 중이면 그 분, 지휘관과 띄운 구성원의 활동. 지휘관을 관측할 수 없으면 null. */
function groupLine(objective: Objective, observe: BoardObserver | undefined, idleSince: number | undefined, at: number): string | null {
  const commander = observe?.(objective.id);
  if (!observe || !commander) return null;
  const word = (observation: ReturnType<BoardObserver>) => !observation ? "unknown" : observation.lifecycle === "live" ? observation.activity : observation.lifecycle;
  const members = objective.members.filter((member) => member.sessionName !== null).map((member) => `${member.role} ${word(observe(member.id))}`);
  const idle = groupIdle(objective, observe) && idleSince !== undefined ? `idle ${Math.floor((at - idleSince) / 60_000)} min · ` : "";
  return `${idle}commander ${word(commander)}${members.length ? ` · members: ${members.join(", ")}` : " · no members"}`;
}

/** 실패로 멈춘 항해는 같은 지시를 되풀이해도 풀리지 않을 수 있어 이유를 함께 싣는다. */
function stoppedWords(commander: ReturnType<BoardObserver>): string {
  if (commander?.output?.outcome !== "failed") return "Voyage Commander stopped.";
  const error = commander.output.failure?.error;
  return `Voyage Commander's last turn failed${error ? ` (${error})` : ""}.`;
}

/** 대기 중 깨움의 보드 서명 — 보드가 앞으로 가면 바뀐다. */
const boardSignature = (objective: Objective): string => {
  // 구성원 실패 기록은 보드 시계를 옮기지 않는다 — 확인하지 않은 실패와 그 연속 횟수를 서명에 넣어 새 실패가 다시 깨우게 한다.
  const failures = objective.members.flatMap((member) => (member.failure && !member.failure.acknowledged ? [`${member.id}:${member.failure.consecutiveFailures}`] : []));
  return `${objective.executionMode ?? "members"}|${objective.swarmReport?.at ?? ""}|${objective.boardUpdatedAt ?? objective.createdAt}${failures.length ? `|${failures.join(",")}` : ""}`;
};
