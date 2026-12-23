import { followupGate, isFollowupSelectable, requestFollowupFocus, setFollowupOpen } from "./followups.js";
import { openObjectiveDetail } from "./unified-detail-nav.js";
import type { GroupBoardActions } from "../../execution/shared/conversation/types.js";
import type { LocalizedText } from "@fleet-console/i18n";
import type { ConsoleObjectiveSummary } from "../../execution/shared/client-contract.js";
import type { ObjectiveCluster, ObjectiveClusterMember, ObjectiveClusterProgress, ObjectiveClusterRow, ObjectiveClusterRowNote, ObjectiveClusterRowProvenance, ObjectiveClusterSource } from "../shared/objective-clusters.js";

import { inboxReasons, isObjectiveStarted, livePersonHold, stalledObjectives, type BoardObservation, type BoardObserver, type ObjectiveStartActivity } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { memberFailureReason } from "@fleet-console/protocol/features/objectives/shared/signals";
import { latestRecord, missionReady, missionTitle, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { actorKind, actorName, lastAct } from "./actors.js";
import { objectiveConversation } from "./conversation.js";
import { objectiveConversationActions } from "./conversation-actions.js";
import { openCommodoreConversation } from "./board-commodore.js";
import { freshConversationObjectiveId, openFreshConversation, subscribeFreshConversation } from "./fresh-conversation.js";
import { commodoreAliasOf, commodoreBoardOf, commodoreRevision, livePersonHolds, personTurnAt, subscribeCommodore } from "./board-commodore.js";
import { openFollowups } from "./followups.js";
import { getT } from "./i18n/index.js";
import { isDueDateOverdue, localTodayIso, subscribeLocalToday } from "./local-date.js";
import { viewedCommodoreId, findAnyObjective, finishedObjectivesRevision, focusObjective, listedObjectiveSummaries, objectivesApi, openObjectiveFromCluster, objectiveRecordSummaries, post, readAllTheaters, readBoard, runtimeHydration, subscribeFinishedObjectivesStore, subscribeObjective, subscribeObjectiveView, upsertObjectiveLocally } from "./objectives-state.js";

/**
 * 목표 → 호스트 묶음 서술자.
 *
 * 목표의 지휘관 Objective 이 뿌리, 구성원 Objective 이 묶음의 구성원이다 — 호스트는 구성원 목록에 든 Objective 을 지휘관
 * 아래로 접는다. 구성원은 여전히 임무 단위다: 구성원 Objective 은 자기 **대표 임무**(아직 끝나지 않은 첫 임무, 모두 끝났으면
 * 마지막 임무) 칸에 한 번만 서고, 같은 구성원의 나머지 임무와 지휘관 직접 임무는 자리표시 칸이다(호스트는 Objective id 로
 * 색인하므로 같은 id 를 두 번 내지 않는다). 임무를 맡지 않은 구성원도 역할 이름 칸으로 서서 따로 떠돌지 않는다.
 * 임무도 떠 있는 구성원도 없는 Objective 은 캡션 띠·노드 줄을 세우지 않는다. 완료된 목표도 묶음으로 남는다.
 *
 * 끝나지 않은 목표는 사이드바 그룹 트리의 한 줄(`row`)로도 선다 — 지휘관·구성원 칩은 그 줄로 접히고,
 * Objective 이 아직 없는 시작 전 목표도 뿌리 없는 줄로 선다. 오늘·기한·검토 대기의 판정은 여기서 하고 호스트는 그리기만 한다.
 * 셸처럼 목표가 아닌 Objective 은 여느 칩 그대로다.
 * 호스트가 useSyncExternalStore 로 읽으므로, 내용이 같으면 같은 배열을 돌려준다.
 */

function progressOf(objective: Objective, missionId: string, objectiveId: string, activity: Map<string, string>): ObjectiveClusterProgress {
  const mission = objective.missions.find((candidate) => candidate.id === missionId)!;
  if (mission.done) return "done";
  if (!missionReady(objective.missions, mission)) return "blocked";
  return liveProgress(objectiveId, activity);
}
const liveProgress = (objectiveId: string, activity: Map<string, string>): ObjectiveClusterProgress => {
  const current = activity.get(objectiveId);
  if (current === "awaiting") return "awaiting";
  if (current === "running" || current === "background") return "running";
  return "open";
};

/**
 * 구성원의 정체성 톤 — 명단 순번으로 여덟 톤을 돌려 쓴다. 지휘관 캡션의 「› 이름」과 무리 레일 글리프가 같은 구성원에 같은 색을 쓴다.
 */
const MEMBER_TONE_KEYS = ["teal", "amber", "plum", "moss", "cerulean", "rose", "indigo", "crimson"] as const;
const memberToneOf = (objective: Objective, memberId: string): string => MEMBER_TONE_KEYS[Math.max(0, objective.members.findIndex((member) => member.id === memberId)) % MEMBER_TONE_KEYS.length]!;

/** 아직 Objective 이 없는(또는 대표가 아닌) 임무의 자리표시 id — 띠의 사각 하나가 된다. 호스트는 pending 을 보고 행·패널을 세우지 않는다. */
const placeholderId = (missionId: string) => `mission:${missionId}`;

/**
 * 후속 목표의 원래 목표 제목 — 읽을 때 지금 목록에서 찾는다. 후속이 아니면 undefined, 원래 목표가 영구 삭제돼 없으면 null.
 * 서버가 실어 보낸 origin.title 은 원래 목표가 사라진 뒤에도 옛 값으로 남아 있을 수 있어 쓰지 않는다.
 */
export function originTitleOf(objective: Objective, byId: ReadonlyMap<string, Objective>): string | null | undefined {
  if (!objective.origin) return undefined;
  return byId.get(objective.origin.objectiveId)?.title ?? null;
}

/** 줄 메모 — 자율 운영 중의 검토와 정체를 말한다. 줄 서명은 메모의 종류로 비교한다. */
const NOTE_REVIEWING: ObjectiveClusterRowNote = { kind: "reviewing", text: (locale) => getT(locale)("objectives.autonomy.note.reviewing"), tone: "accent" };
const NOTE_STALLED: ObjectiveClusterRowNote = { kind: "stalled", text: (locale) => getT(locale)("objectives.autonomy.note.stalled"), tone: "warn" };
/** 사령관이 사람에게 넘긴 항목이 선 줄 — 「내 결정」에 선 까닭(`personNote`). 대화 중심 화면에서도 줄의 상태 문구로 보인다. */
const HANDED_NOTE = (locale: "en" | "ko") => getT(locale)("objectives.autonomy.note.handed");
/** 구성원 실패 — 확인하지 않은 실패가 남은 동안만. 자율 운영과 상관없이 사람의 줄에 선다. 사유가 하나로 모이면 그 사유로 말한다. */
const NOTE_MEMBER_FAILED: ObjectiveClusterRowNote = { kind: "member-failed", text: (locale) => getT(locale)("objectives.note.memberFailed"), tone: "warn" };
const NOTE_MEMBER_LIMITED: ObjectiveClusterRowNote = { kind: "member-limited", text: (locale) => getT(locale)("objectives.note.memberLimited"), tone: "warn" };
const NOTE_MEMBER_RATE_LIMITED: ObjectiveClusterRowNote = { kind: "member-rate-limited", text: (locale) => getT(locale)("objectives.note.memberRateLimited"), tone: "warn" };
const FAILURE_NOTE_TEXT = { limit_exhausted: "objectives.note.memberLimited", rate_limited: "objectives.note.memberRateLimited" } as const;
type MemberFailureNoteKey = "objectives.note.memberFailed" | (typeof FAILURE_NOTE_TEXT)[keyof typeof FAILURE_NOTE_TEXT];

/**
 * 목록 줄의 구성원 실패 표식 — 에이전트 inbox 의 `member-failed` 사유와 같은 판정(`inboxReasons`)을 그대로 쓴다. 실패가 풀리거나
 * 확인되면(acknowledged) 사유가 빠지고 표식도 내려간다. 확인하지 않은 실패가 모두 같은 사유(`memberFailureReason`)일 때만 그 사유로
 * 말한다 — 사유가 섞이거나 없는 실패가 하나라도 있으면 한 줄이 다른 실패를 그 사유로 덮지 않게 일반 표식이다. 구성원 행이 각자의 사유를 말한다.
 * 사이드바 줄·전환 목록이 이 하나를 읽는다.
 */
export const memberFailureNote = (objective: Objective): MemberFailureNoteKey | null => {
  if (!inboxReasons(objective).includes("member-failed")) return null;
  const reasons = new Set(objective.members.flatMap((member) => member.failure && !member.failure.acknowledged ? [memberFailureReason(member.failure)] : []));
  const [only] = reasons;
  return reasons.size === 1 && only ? FAILURE_NOTE_TEXT[only] : "objectives.note.memberFailed";
};
/**
 * 줄이 읽는 사령관 — `active` 는 자율 운영이 실제로 도는가(메모의 근거), `enabled` 는 실험 기능(꺼지면 사령관 표식이 서지 않는다),
 * 사령관 표식은 루틴과 무관하게 활성이고, `peek` 는 사람이 Theater 머리의 사령관 글리프에 머무는 중(표식이 함께 밝아진다).
 */
export interface CommodoreBoard { readonly active: boolean; readonly stalled: readonly string[]; readonly enabled?: boolean; readonly peek?: boolean }
const NO_COMMODORE: CommodoreBoard = { active: false, stalled: [] };

/** 경과 시간의 칸 — 5분 단위라 정체 점검과 같은 간격(5분)으로 다시 셀 때 「N분 전」이 그 간격보다 낡지 않는다. */
function ageOf(at: number, now: number): { readonly unit: "now" } | { readonly unit: "minutes" | "hours" | "days"; readonly n: number } {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 5) return { unit: "now" };
  if (minutes < 60) return { unit: "minutes", n: Math.floor(minutes / 5) * 5 };
  if (minutes < 24 * 60) return { unit: "hours", n: Math.floor(minutes / 60) };
  return { unit: "days", n: Math.floor(minutes / (24 * 60)) };
}

const lastActs = new WeakMap<Objective, ReturnType<typeof lastAct>>();
function latestAct(objective: Objective) {
  const cached = lastActs.get(objective);
  if (cached !== undefined) return cached;
  const latest = lastAct(objective);
  lastActs.set(objective, latest);
  return latest;
}

/**
 * 줄 둘째 줄의 출처 — 사람이 아닌 손이 더한 목표면 그 손(사람은 기본 주인이라 적지 않고, 후속은 `followup` 이 원천을 말한다),
 * 그리고 마지막으로 손댄 이와 그 행위·때. 사령관의 손은 brass 글자로만 선다.
 */
function provenanceOf(objective: Objective, now: number, aliasOverride?: string | null): ObjectiveClusterRowProvenance[] {
  const out: ObjectiveClusterRowProvenance[] = [];
  // 출처 줄의 사령관 이름 — 별칭이 있으면 별칭을, 없으면 지금처럼 역할 이름(「사령관」)을 쓴다.
  const alias = aliasOverride === undefined ? commodoreAliasOf(objective.commodoreId) : aliasOverride;
  const added = objective.addedBy;
  if (added && !objective.origin) {
    if (!("kind" in added)) out.push({ objectiveId: added.objectiveId, text: (locale) => { const t = getT(locale); return t("objectives.prov.addedBy", { who: added.title ?? t("objectives.actor.agent") }); } });
    else out.push({ text: (locale) => { const t = getT(locale); return alias ? t("objectives.prov.addedBy", { who: alias }) : t("objectives.prov.addedByCommodore"); }, tone: "accent" });
  }
  const last = latestAct(objective);
  if (last) {
    const lastByCommodore = actorKind(last.by) === "commodore";
    const age = ageOf(last.at, now);
    out.push({
      text: (locale) => {
        const t = getT(locale);
        return t("objectives.prov.recent", { who: lastByCommodore && alias ? alias : actorName(t, last.by), act: t(`objectives.prov.act.${last.act}`), age: age.unit === "now" ? t("objectives.prov.age.now") : t(`objectives.prov.age.${age.unit}`, { n: age.n }) });
      },
      ...(lastByCommodore ? { tone: "accent" as const } : {}),
    });
  }
  return out;
}

function rowNotes(objective: Objective, board: CommodoreBoard, stalled: boolean): Pick<ObjectiveClusterRow, "notes"> {
  const failureNote = memberFailureNote(objective);
  const failed = failureNote === null ? [] : [failureNote === "objectives.note.memberLimited" ? NOTE_MEMBER_LIMITED : failureNote === "objectives.note.memberRateLimited" ? NOTE_MEMBER_RATE_LIMITED : NOTE_MEMBER_FAILED];
  if (!board.active) return stalled || failed.length ? { notes: [...failed, ...(stalled ? [NOTE_STALLED] : [])] } : {};
  // 검토하는 중은 사람에게 넘기지 않은 항목에만 선다.
  const notes: ObjectiveClusterRowNote[] = [...failed];
  if (objective.awaitingReview && !livePersonHold(objective, "review")) notes.push(NOTE_REVIEWING);
  if (board.stalled.includes(objective.id)) notes.push(NOTE_STALLED);
  return notes.length ? { notes } : {};
}

/**
 * 사람 차례 구역 — 사령관이 넘긴 기준·검토·후속은 전환 목록·레일과 같은 시각 판정으로 세운다.
 */
function personZoneOf(objective: Objective): Pick<ObjectiveClusterRow, "personTurnAt" | "personItems" | "personNote"> {
  const holds = livePersonHolds(objective);
  const at = personTurnAt(objective);
  // 사령관이 넘긴 항목은 자율 운영과 상관없이 사람의 차례다 — 줄이 사람 차례에 선 까닭과 건수를 함께 단다.
  return at !== null ? { personTurnAt: at, personItems: holds.length, personNote: HANDED_NOTE } : {};
}

/**
 * 사이드바 줄 — 정리한(removed) 목표만 빼고 선다. 완료는 보관하지 않으므로 완료한 목표도 사람이 보관하기 전까지 「완료」 글리프 줄로
 * 제자리에 남는다(서버가 완료 목표의 이름·그룹 편집을 거절하므로 그 둘은 싣지 않는다). 보관은 아래 archive 규칙 그대로다.
 */
export function objectiveSidebarRow(objective: Objective, order: number, fold: readonly string[], commanderActivity: ObjectiveStartActivity, selected: boolean, originTitle: string | null | undefined, board: CommodoreBoard = NO_COMMODORE, stalled = false, now = Date.now(), alias?: string | null): ObjectiveClusterRow | null {
  if (objective.removed) return null;
  const done = !!objective.done;
  const provenance = provenanceOf(objective, now, alias);
  const overdue = isDueDateOverdue(objective.dueDate, done, localTodayIso(now));
  const doneMissions = objective.missions.filter((mission) => mission.done).length;
  const review = objective.awaitingReview;
  const started = isObjectiveStarted(objective, commanderActivity);
  return {
    order,
    fold,
    // 「시작 전」은 실제 시작 전 목표에 붙인다 — 보관 후 복원돼 휴면 세션만 생긴 목표도 시작 전으로 남는다.
    ...(done ? { glyph: "done" as const } : review ? { glyph: "review" as const } : !started ? { glyph: "fresh" as const } : {}),
    // 완료한 목표는 「오늘」 구역에 올리지 않는다 — 완료 전 Today·기한 표시는 보관 전까지 줄을 긴급 구역으로 승격시켜 끝난 일을 오늘 일로 보인다.
    ...(done ? {} : { ...(objective.today || overdue ? { today: true } : {}), ...(objective.dueDate ? { due: { date: objective.dueDate, overdue } } : {}) }),
    ...(objective.done ? { doneAt: objective.done.at } : {}),
    ...personZoneOf(objective),
    ...(objective.missions.length ? { progress: { done: doneMissions, total: objective.missions.length } } : {}),
    createdAt: objective.createdAt,
    activityAt: objective.boardUpdatedAt ?? objective.createdAt,
    ...(originTitle !== undefined ? { followup: { originTitle, objectiveId: objective.origin?.objectiveId } } : {}),
    ...(provenance.length ? { provenance } : {}),
    ...rowNotes(objective, board, stalled),
    ...(selected ? { selected: true } : {}),
    ...(review ? { review: (language: "en" | "ko") => reviewObjective(objective, language) } : {}),
    ...(done ? {} : { rename: (title: string) => renameObjective(objective, title) }),
    // Objective 이 아직 없는 목표도 우클릭 「보관」으로 보관함에 보낸다 — 뿌리가 선 줄은 호스트가 그 Objective 을 보관한다.
    ...(objective.hasSession ? {} : { archive: () => archiveObjective(objective) }),
  };
}

/**
 * 시작 전 목표의 「보관」 — 지우지 않고(restorable) 휴면 지휘관으로 보관함에 넣는다. 복원하면 휴면 지휘관 줄로 돌아온다. 보관 DTO(archived)는
 * upsert 가 활성 목록에서 거둔다. 영구 삭제는 보관함의 유예 있는 purge 경로만 쓴다.
 */
function archiveObjective(objective: Objective): void {
  const api = objectivesApi();
  if (!api) return;
  void post<{ objective: Objective; deleted: boolean }>(api, "/objective/archive", { objectiveId: objective.id, restorable: true })
    .then((result) => { if (result?.objective) upsertObjectiveLocally(result.objective); })
    .catch(() => undefined);
}

/** 줄 제목을 고쳤을 때 — 상세 머리의 제목과 같은 `/objective/patch` 경로이며, 비었거나 그대로면 보내지 않는다. */
function renameObjective(objective: Objective, title: string): void {
  const next = title.trim();
  const api = objectivesApi();
  if (api && next && next !== objective.title) void post(api, "/objective/patch", { objectiveId: objective.id, patch: { title: next } }).catch(() => undefined);
}

/** 검토 대기 글리프 — 열린 후속 후보가 있으면 표면에서 고르게 하고, 없으면 바로 완료한다(목록 칸의 고리와 같은 동작). */
function reviewObjective(objective: Objective, language: "en" | "ko"): void {
  if (openFollowups(objective).length > 0) {
    // 후보 칸은 그 목표의 구성원 채팅 입력창 위에 선다 — 가운데 칸이 다른 대화여도 그 지휘관 대화부터 연다.
    if (listedObjectiveSummaries().some((summary) => summary.id === objective.id)) focusObjective(objective.id);
    openObjectiveFromCluster(objective.theaterId, objective.id);
    if (isFollowupSelectable(objective)) {
      setFollowupOpen(objective.id, true);
      requestFollowupFocus(objective.id);
    } else if (followupGate(objective) === "criteria") {
      openObjectiveDetail({ objectiveId: objective.id, commodoreId: objective.commodoreId });
    }
    return;
  }
  const api = objectivesApi();
  if (api) void post(api, "/objective/complete", { objectiveId: objective.id, language }).catch(() => undefined);
}

const sameInputs = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, i) => value === b[i]);

// 목표 DTO는 불변이다. 그 밖에서 읽는 값만 따로 견준다. 보드 동작은 describe를 뺀 목록에서
// 지휘관 자신의 활동과 구성원의 공개 활동을 읽으므로 줄의 activity와 구분한다.
const projections = new WeakMap<Objective, { inputs: readonly unknown[]; cluster: ObjectiveCluster | null }>();
function projectObjective(objective: Objective, listed: ReadonlyMap<string, ConsoleObjectiveSummary>, inputs: unknown[], build: () => ObjectiveCluster | null) {
  const commander = listed.get(objective.id);
  inputs.push(commodoreAliasOf(objective.commodoreId), readBoard(objective.commodoreId).launchAvailable, commander?.ownActivity ?? commander?.activity);
  for (const member of objective.members) inputs.push(listed.get(member.id)?.activity);
  const previous = projections.get(objective);
  if (previous && sameInputs(previous.inputs, inputs)) return previous.cluster;
  const cluster = build();
  projections.set(objective, { inputs, cluster });
  return cluster;
}

export function clustersOf(objectives: readonly Objective[], activity: Map<string, string>, selectedOf: (objective: Objective) => boolean = () => false, boardOf: (theaterId: string) => CommodoreBoard = () => NO_COMMODORE, observe: BoardObserver = () => null, now = Date.now(), listed?: ReadonlyMap<string, ConsoleObjectiveSummary>): ObjectiveCluster[] {
  const out: ObjectiveCluster[] = [];
  const stalled = new Set(stalledObjectives(objectives, observe, now));
  const orderIn = new Map<string, number>();
  const today = localTodayIso(now);
  const byId = new Map(objectives.map((objective) => [objective.id, objective]));
  for (const objective of objectives) {
    const order = orderIn.get(objective.theaterId) ?? 0;
    orderIn.set(objective.theaterId, order + 1);
    const selected = selectedOf(objective);
    const origin = originTitleOf(objective, byId);
    const board = boardOf(objective.commodoreId);
    const isStalled = stalled.has(objective.id);
    const build = () => clusterOf(objective, activity, order, selected, origin, board, isStalled, now);
    if (!listed) {
      const cluster = build();
      if (cluster) out.push(cluster);
      continue;
    }
    // 경과 칸은 행위 시각 기준이다. 같은 5분 점검 구간 안에서도 다른 사건으로 칸이 넘어갈 수 있다.
    const last = latestAct(objective);
    const age = last && ageOf(last.at, now);
    const inputs: unknown[] = [
      order, selected, origin, board.active && objective.awaitingReview, board.active ? board.stalled.includes(objective.id) : isStalled,
      isDueDateOverdue(objective.dueDate, !!objective.done, today), age?.unit, age && "n" in age ? age.n : null, activity.has(objective.id),
      isObjectiveStarted(objective, activity.get(objective.id) as ObjectiveStartActivity),
    ];
    for (const member of objective.members) inputs.push(activity.get(member.id));
    for (const mission of objective.missions) inputs.push(mission.objectiveId ? activity.get(mission.objectiveId) : undefined);
    const cluster = projectObjective(objective, listed, inputs, build);
    if (cluster) out.push(cluster);
  }
  return out;
}

function clusterOf(objective: Objective, activity: Map<string, string>, order: number, selected: boolean, origin: string | null | undefined, board: CommodoreBoard, stalled: boolean, now: number): ObjectiveCluster | null {
  const commander = objective.id;
  const live = (objectiveId: string | null | undefined): string | null => (objectiveId && objectiveId !== commander && activity.has(objectiveId) ? objectiveId : null);
  const liveMembers = objective.members.flatMap((member) => { const objectiveId = live(member.id); return objectiveId ? [{ member, objectiveId }] : []; });
  const fold = [...new Set([...(activity.has(commander) ? [commander] : []), ...liveMembers.map((entry) => entry.objectiveId), ...objective.missions.flatMap((mission) => { const objectiveId = live(mission.objectiveId); return objectiveId ? [objectiveId] : []; })])];
  const commanderActivity = activity.get(commander) as ObjectiveStartActivity;
  const started = isObjectiveStarted(objective, commanderActivity);
  const row = objectiveSidebarRow(objective, order, fold, commanderActivity, selected, origin, board, stalled, now);
  // 임무나 떠 있는 구성원이 있는 목표의 지휘관 Objective 이 살아 있으면 묶음이 선다.
  const openDetail = () => {
    openObjectiveFromCluster(objective.theaterId, objective.id);
    // 대화 중심 화면 — 시작 전 목표는 가운데 칸에 시작 화면으로 선다(활성 Objective 이 비고 세 영역이 이 목표를 가리킨다).
    if (row?.glyph === "fresh") openFreshConversation(objective.id);
  };
  const conversation = objectiveConversation(objective, (index) => MEMBER_TONE_KEYS[index % MEMBER_TONE_KEYS.length]!, (at) => { openCommodoreConversation(objective.commodoreId, { revealAt: at, readOnly: true, objectiveId: objective.id }); }, objectiveConversationActions(objective));
  const structured = (objective.missions.length > 0 || liveMembers.length > 0) && activity.has(commander) && started;
  if (!structured) {
    // 완료한 목표도 줄이 있다 — 보관하기 전까지 줄에서 대화(지휘관과의 메시지·범위 넓히기)를 다시 연다. 보관된 완료 목표는 아래 doneStandInCluster 가 맡는다.
    return row ? { id: objective.id, theaterId: objective.theaterId, commodoreId: objective.commodoreId, executionMode: objective.executionMode, title: objective.title, ...(activity.has(commander) ? { root: commander } : { avatarObjectiveId: commander }), members: [], conversation, open: openDetail, row } : null;
  }
  // 구성원 Objective → 대표 임무. 끝나지 않은 첫 임무가 이기고, 모두 끝났으면 마지막 임무.
  const representative = new Map<string, string>();
  for (const mission of objective.missions) {
    const objectiveId = live(mission.objectiveId);
    if (!objectiveId) continue;
    const current = representative.get(objectiveId);
    const currentDone = current ? objective.missions.find((candidate) => candidate.id === current)!.done : true;
    if (!current || currentDone) representative.set(objectiveId, mission.id);
  }
  const byMission = new Map(objective.missions.map((mission, index) => [mission.id, index + 1]));
  const idOf = (missionId: string): string => {
    const objectiveId = live(objective.missions.find((mission) => mission.id === missionId)?.objectiveId);
    return objectiveId && representative.get(objectiveId) === missionId ? objectiveId : placeholderId(missionId);
  };
  const memberOf = (objectiveId: string) => liveMembers.find((entry) => entry.objectiveId === objectiveId)?.member;
  const members: ObjectiveClusterMember[] = objective.missions.map((mission) => {
    const id = idOf(mission.id);
    const pending = id === placeholderId(mission.id);
    const member = pending ? undefined : memberOf(id);
    const memberIndex = member ? objective.members.findIndex((candidate) => candidate.id === member.id) : -1;
    const name = member?.role;
    return {
      objectiveId: id,
      ...(pending ? { pending: true } : {}),
      // 노드 줄에는 구성원 이름으로 선다 — 「N 노드」가 아니라 「조사」.
      ...(name ? { name } : {}),
      ...(member ? { tone: memberToneOf(objective, member.id) } : {}),
      ...(memberIndex >= 0 ? { order: memberIndex } : {}),
      label: `${byMission.get(mission.id)}. ${missionTitle(mission)}`,
      missionNumber: byMission.get(mission.id)!,
      after: mission.prerequisites.map(idOf),
      progress: pending ? (mission.done ? "done" : missionReady(objective.missions, mission) ? "open" : "blocked") : progressOf(objective, mission.id, id, activity),
      ...(!pending ? { awaitingInput: activity.get(id) === "awaiting" } : {}),
      // 캡션 피커의 한 줄 — 가장 최근 기록의 결론.
      ...((latest) => (latest ? { result: latest.lines[0] ?? "" } : {}))(latestRecord(mission)),
    };
  });
  // 임무를 맡지 않은 구성원 — 역할 이름 칸으로 묶음에 든다.
  for (const { member, objectiveId } of liveMembers) {
    if (representative.has(objectiveId)) continue;
    const memberIndex = objective.members.findIndex((candidate) => candidate.id === member.id);
    members.push({
      objectiveId,
      label: member.role,
      name: member.role,
      tone: memberToneOf(objective, member.id),
      ...(memberIndex >= 0 ? { order: memberIndex } : {}),
      after: [],
      progress: liveProgress(objectiveId, activity),
      awaitingInput: activity.get(objectiveId) === "awaiting",
    });
  }
  const open = (objectiveId?: string) => {
    const missionId = objectiveId
      ? objectiveId.startsWith("mission:") ? objectiveId.slice("mission:".length) : representative.get(objectiveId)
      : undefined;
    if (missionId) openObjectiveDetail({ objectiveId: objective.id, commodoreId: objective.commodoreId, section: "missions", missionId });
    else openObjectiveFromCluster(objective.theaterId, objective.id);
  };
  return { id: objective.id, theaterId: objective.theaterId, commodoreId: objective.commodoreId, executionMode: objective.executionMode, title: objective.title, root: commander, members, conversation, open, ...(row ? { row } : {}) };
}

const rowSignature = (row: ObjectiveClusterRow | undefined) => (row ? [row.order, row.fold, row.glyph ?? "", row.today === true, row.due ?? null, row.personTurnAt ?? 0, row.personItems ?? 0, row.personNote ? resolveText(row.personNote) : "", row.commodore === true, row.progress ?? null, row.followup ?? null, row.notes?.map((note) => note.kind ?? "") ?? [], row.selected === true,
  // 출처 글은 영어로 풀어 비교한다 — 손·행위·경과 칸이 바뀌면 글이 바뀐다(로케일 전환은 호스트가 다시 그린다).
  row.provenance?.map((part) => [part.objectiveId, resolveText(part.text), part.tone ?? ""]) ?? [], row.mark ? [row.mark.square, row.mark.emphasized === true, resolveText(row.mark.label), row.mark.toggle?.pressed ?? null, row.mark.toggle ? resolveText(row.mark.toggle.label) : ""] : null] : null);
const resolveText = (text: LocalizedText): string => (typeof text === "string" ? text : text("en"));
// 보드 동작의 글도 함수다 — 칩·안내·자리표시를 영어로 풀어 비교한다(상태 사다리가 바뀌면 글이나 칩이 바뀐다).
const boardSignature = (board: GroupBoardActions | undefined) => (board ? [
  board.suggestions.map((action) => [action.id, resolveText(action.label), action.detail ? resolveText(action.detail) : "", action.context ? resolveText(action.context.placeholder) : "", action.unavailable ? resolveText(action.unavailable) : ""]),
  board.note ? [resolveText(board.note.text), board.note.reveal ? resolveText(board.note.reveal.label) : ""] : null, board.hint ? resolveText(board.hint) : "",
  board.placeholder ? resolveText(board.placeholder) : "",
  board.commanderOnly === true, board.actionsOnly === true,
] : null);
// 배열의 변경 판정에는 예전 서명의 항목과 순서를 그대로 쓴다. 같은 참조는 직렬화하지 않는다.
const signatures = new WeakMap<ObjectiveCluster, string>();
function signatureOf(cluster: ObjectiveCluster): string {
  const cached = signatures.get(cluster);
  if (cached !== undefined) return cached;
  const signature = JSON.stringify([
    cluster.id, cluster.commodoreId ?? null, cluster.root ?? null, cluster.executionMode, cluster.title, cluster.conversation ?? null,
    boardSignature(cluster.conversation?.actions?.board), rowSignature(cluster.row),
    cluster.members.map((member) => [
      member.objectiveId, member.pending ?? false, member.name ?? "", member.tone ?? "", member.order ?? -1,
      member.label, member.missionNumber ?? null, member.after, member.progress, member.awaitingInput ?? null, member.result ?? "",
    ]),
  ]);
  signatures.set(cluster, signature);
  return signature;
}

/**
 * 보드 줄의 관측 — 호스트 런타임 맵에서 온 요약 활동. 휴면(ended)은 수명주기 dormant 로 넘기고, 목록에 없는 Objective 은
 * 보관 describe 요약이 있어도 관측 없음(null)이라 정체로 세지 않는다. 지휘관은 구성원을 끌어올리기 전 자기 활동으로 본다(서버 관측과 같은 축).
 */
const observationOf = (summary: ConsoleObjectiveSummary): BoardObservation => {
  const activity = summary.ownActivity ?? summary.activity;
  return activity === "ended" ? { lifecycle: "dormant", activity } : { lifecycle: "live", activity };
};
/** 정체의 30분 경계는 보드 사건 없이 지나가므로 시계로 다시 센다 — 감독자의 정체 점검과 같은 5분 간격. */
const STALL_TICK_MS = 5 * 60_000;

let cached: readonly ObjectiveCluster[] = [];
/** 마지막 계산의 입력 — 호스트는 렌더마다(끌기·캔버스 이동의 매 프레임) 스냅숏을 읽으므로, 입력이 같으면 다시 셈하지 않는다. */
let cachedInputs: readonly unknown[] = [];

/**
 * 보관된 완료 목표의 대화 서술자 — 줄·뿌리 없이 대화(명부·보드 동작)만 싣는다. 지휘관 Objective 이 보관돼 활동이 없으므로 명부는 모두 닫힌
 * 것으로 센다. 가운데 칸의 완료 화면 입력창이 이 서술자의 보드 동작(지휘관에게만 가는 메시지·범위 넓히기 칩)을 읽는다.
 */
function doneStandInCluster(objective: Objective): ObjectiveCluster {
  const conversation = objectiveConversation(objective, (index) => MEMBER_TONE_KEYS[index % MEMBER_TONE_KEYS.length]!, (at) => { openCommodoreConversation(objective.commodoreId, { revealAt: at, readOnly: true, objectiveId: objective.id }); }, objectiveConversationActions(objective));
  return { id: objective.id, theaterId: objective.theaterId, commodoreId: objective.commodoreId, executionMode: objective.executionMode, title: objective.title, avatarObjectiveId: objective.id, members: [], conversation };
}

export const objectivesClusterSource: ObjectiveClusterSource = {
  subscribe: (listener) => {
    const offObjective = subscribeObjective(listener);
    const offView = subscribeObjectiveView(listener);
    const offCommodore = subscribeCommodore(listener);
    const offFresh = subscribeFreshConversation(listener);
    // 가운데 칸의 완료 화면이 보는 보관된 목표 — 끝난 목표를 읽어 오면 그 입력창의 대화를 세운다.
    const offFinished = subscribeFinishedObjectivesStore(listener);
    const offToday = subscribeLocalToday(listener);
    const stallTick = setInterval(listener, STALL_TICK_MS);
    return () => { offObjective(); offView(); offCommodore(); offFresh(); offFinished(); offToday(); clearInterval(stallTick); };
  },
  get: () => {
    const summaries = objectiveRecordSummaries();
    const theaterStates = readAllTheaters();
    const commodoreId = viewedCommodoreId();
    const selected = freshConversationObjectiveId();
    // 기한 지남은 날짜로, 정체는 시간으로 판정하므로 날·정체 점검 간격이 바뀌면 다시 셈한다.
    const now = Date.now();
    // 런타임 축이 수화되기 전(pending)과 끊긴 동안(degraded)의 요약 활동은 관측이 아니라 폴백(ended·idle)이다 — 「모름」을
    // 휴면·유휴로 접어 정체를 세우지 않도록, 축을 신뢰할 수 있을 때만 보드가 직접 센다. 전이는 호스트 상태 통지로 깨어난다.
    const runtimeReady = runtimeHydration() === "ready";
    const inputs = [summaries, commodoreId, selected, localTodayIso(now), Math.floor(now / STALL_TICK_MS), runtimeReady, commodoreRevision(), finishedObjectivesRevision(), ...theaterStates];
    if (sameInputs(inputs, cachedInputs)) return cached;
    const activity = new Map(summaries.map((summary) => [summary.id, summary.activity]));
    // 보관(describe) 요약은 화면에선 휴면으로 서지만 관측이 아니다 — 서버처럼 관측 없음(null)으로 두어 정체로 세지 않는다.
    const listed = new Map(listedObjectiveSummaries().map((summary) => [summary.id, summary]));
    const observe: BoardObserver = (id) => {
      const summary = listed.get(id);
      return runtimeReady && summary ? observationOf(summary) : null;
    };
    const live = theaterStates.flatMap((state) => state.objectives);
    // 보관된 완료 목표는 살아 있는 목록에 없다 — 완료 화면이 보는 동안만 읽어 둔 보관·끝난 목표로 그 입력창의 대화(지휘관과의 메시지·범위 넓히기)를 세운다.
    const archivedShown = selected && !live.some((objective) => objective.id === selected) ? findAnyObjective(selected) : null;
    const next = clustersOf(live, activity, (objective) => objective.commodoreId === commodoreId && selected === objective.id, commodoreBoardOf, observe, now, listed);
    if (archivedShown?.done) {
      const archived = projectObjective(archivedShown, listed, ["archived"], () => doneStandInCluster(archivedShown));
      if (archived) next.push(archived);
    }
    // activityAt 등 서명 밖의 값은 혼자서는 발행을 일으키지 않지만, 다른 항목이 바뀔 때는 최신 값으로 함께 나가야 한다.
    const changed = next.length !== cached.length || next.some((cluster, i) => cluster !== cached[i] && signatureOf(cluster) !== signatureOf(cached[i]!));
    cachedInputs = inputs;
    if (changed) cached = next;
    return cached;
  },
};
