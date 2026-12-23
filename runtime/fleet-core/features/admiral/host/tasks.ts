import {
  compareTasksNewestFirst,
  type AdmiralDelegation,
  type AdmiralPlanShip,
  type AdmiralTask,
  type AdmiralTaskMetadata,
} from "@fleet-console/protocol/features/admiral/shared/contracts";

export const MAX_ADMIRAL_TASK_TITLE = 80;
export const MAX_ADMIRAL_TASK_DESCRIPTION = 240;
export const MAX_ADMIRAL_TASK_EMOJI = 16;
export const MAX_ADMIRAL_DELEGATION_REQUEST = 4_000;

type ExistingTaskRef = { readonly id: string } & Partial<AdmiralTaskMetadata>;
export type AdmiralDelegationTaskInput = AdmiralTaskMetadata | ExistingTaskRef;

/**
 * `tasks.json`에 저장하는 태스크 원장 레코드.
 * 실시간 `status`·`delegationIds`·`completedAt`는 위임 원장에서 계산하고,
 * 오래된 완료/취소 태스크의 위임이 상한으로 정리된 뒤에도 검색 기록이 유지되도록 마지막 종결 스냅샷을 함께 보관한다.
 */
export interface PersistedAdmiralTask extends AdmiralTaskMetadata {
  readonly id: string;
  readonly sourceMessageSeqs: readonly number[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archivedAt?: number;
  readonly lastStatus?: AdmiralTask["status"];
  readonly completedAt?: number;
  /** 개시한 작전의 기한·성공 모습. 다음 진의 위임 글에도 싣는다. */
  readonly due?: string;
  readonly win?: string;
  readonly upcoming?: readonly AdmiralPlanShip[];
  readonly wavesPausedAt?: number;
  /** 사람이 막힌 채로 다음 진을 보낸 위임. 뒤의 진은 이 위임을 기다리지 않는다. */
  readonly passed?: readonly string[];
  /** 배로 떠난 위임 번호와 그 진. 앞 진과 먼저 떠난 배를 가리고, 다음 진에 누구의 보고를 실을지 정한다. */
  readonly sailed?: Readonly<Record<string, number>>;
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", { granularity: "grapheme" });
const EMOJI_PATTERN = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]{2}/u;

function clipText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function isSingleEmoji(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ADMIRAL_TASK_EMOJI || /\s/u.test(trimmed)) return false;
  let count = 0;
  for (const _ of GRAPHEME_SEGMENTER.segment(trimmed)) {
    count += 1;
    if (count > 1) return false;
  }
  return count === 1 && EMOJI_PATTERN.test(trimmed);
}

export function isExistingTaskRef(input: AdmiralDelegationTaskInput): input is ExistingTaskRef {
  return "id" in input && typeof input.id === "string";
}

export function normalizeTaskTitleKey(title: string): string {
  return title.trim().replace(/\s+/gu, " ").toLowerCase();
}

export function normalizeTaskMetadata(input: AdmiralTaskMetadata): AdmiralTaskMetadata | null {
  if (typeof input.title !== "string" || typeof input.description !== "string" || typeof input.emoji !== "string") {
    return null;
  }
  const title = input.title.trim();
  const description = input.description.trim();
  const emoji = input.emoji.trim();
  if (!title || !description || !isSingleEmoji(emoji)) return null;
  return {
    title: clipText(title, MAX_ADMIRAL_TASK_TITLE),
    description: clipText(description, MAX_ADMIRAL_TASK_DESCRIPTION),
    emoji,
  };
}

export function normalizeTaskMetadataPatch(patch: Partial<AdmiralTaskMetadata>): Partial<AdmiralTaskMetadata> | null {
  const result: { title?: string; description?: string; emoji?: string } = {};
  let touched = false;
  if (patch.title !== undefined) {
    if (typeof patch.title !== "string") return null;
    const title = patch.title.trim();
    if (!title) return null;
    result.title = clipText(title, MAX_ADMIRAL_TASK_TITLE);
    touched = true;
  }
  if (patch.description !== undefined) {
    if (typeof patch.description !== "string") return null;
    const description = patch.description.trim();
    if (!description) return null;
    result.description = clipText(description, MAX_ADMIRAL_TASK_DESCRIPTION);
    touched = true;
  }
  if (patch.emoji !== undefined) {
    if (typeof patch.emoji !== "string") return null;
    const emoji = patch.emoji.trim();
    if (!isSingleEmoji(emoji)) return null;
    result.emoji = emoji;
    touched = true;
  }
  return touched ? result : null;
}

export function normalizeSourceMessageSeqs(seqs: readonly (number | undefined)[]): readonly number[] {
  const unique = new Set<number>();
  for (const seq of seqs) {
    if (typeof seq === "number" && Number.isInteger(seq) && seq > 0) {
      unique.add(seq);
    }
  }
  return [...unique].sort((a, b) => a - b);
}

type DelegationAttentionFields = Pick<AdmiralDelegation, "status" | "needsAttention" | "recoveredBy" | "excludedAt">;

/** 대체(recoveredBy)·범위 제외(excludedAt)된 위임은 이력으로만 남고 진행·주의 집계에서 빠진다. */
export function isDelegationHistory(delegation: Pick<AdmiralDelegation, "recoveredBy" | "excludedAt">): boolean {
  return !!delegation.recoveredBy || delegation.excludedAt !== undefined;
}

export function delegationNeedsAttention(delegation: DelegationAttentionFields): boolean {
  return !isDelegationHistory(delegation)
    && (delegation.needsAttention || delegation.status === "waiting_input" || delegation.status === "failed");
}

/** 진행 중인 위임. 확인 대기도 대체·제외되지 않았다면 아직 진행 중으로 본다. */
export function isDelegationActive(delegation: DelegationAttentionFields): boolean {
  return !isDelegationHistory(delegation)
    && (delegation.status === "queued" || delegation.status === "working" || delegation.status === "waiting_input");
}

export function isDelegationUnresolved(delegation: DelegationAttentionFields): boolean {
  return isDelegationActive(delegation) || delegationNeedsAttention(delegation);
}

/** 열린 질문 없이 멈춘 실패·확인 대기 위임. 같은 대상의 나중 완료로 자동 대체되는 대상이다. */
export function isDelegationStalled(delegation: Pick<AdmiralDelegation, "status" | "recoveredBy" | "excludedAt" | "openAsks">): boolean {
  return (delegation.status === "failed" || delegation.status === "waiting_input")
    && !isDelegationHistory(delegation) && !delegation.openAsks?.length;
}

const delegationTarget = (item: AdmiralDelegation) =>
  item.targetKind === "taskforce" ? `taskforce:${item.taskforceId ?? ""}` : `commodore:${item.commodoreId}`;

/**
 * 같은 태스크·같은 대상에 나중에 맡긴 위임이 완료되면, 그보다 먼저 맡겨 열린 질문 없이 멈춘 위임을
 * 그 완료 위임으로 대체됨(recoveredBy) 처리한다. 상태·근거·답변 이력은 그대로 둔다.
 * 한 묶음으로 함께 맡긴 일(같은 `sourceTurnId`)은 서로 다른 일이므로 대체하지 않는다.
 * 순수·멱등 함수이며 바뀐 것이 없으면 입력 배열을 그대로 돌려준다.
 */
export function supersedeDelegations(delegations: readonly AdmiralDelegation[]): {
  readonly delegations: readonly AdmiralDelegation[];
  readonly superseded: readonly AdmiralDelegation[];
} {
  const order = delegations
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.createdAt - b.item.createdAt || a.index - b.index);
  const next = [...delegations];
  const superseded: AdmiralDelegation[] = [];
  order.forEach(({ item, index }, position) => {
    if (!isDelegationStalled(item)) return;
    const target = delegationTarget(item);
    const successor = order.slice(position + 1).find(({ item: later }) =>
      later.status === "completed" && later.taskId === item.taskId && delegationTarget(later) === target
      && (!later.sourceTurnId || later.sourceTurnId !== item.sourceTurnId))?.item;
    if (!successor) return;
    const { attentionReason: _reason, ...history } = item;
    const updated: AdmiralDelegation = {
      ...history,
      recoveredBy: successor.id,
      needsAttention: false,
      updatedAt: Math.max(item.updatedAt, successor.completedAt ?? successor.updatedAt),
    };
    next[index] = updated;
    superseded.push(updated);
  });
  return superseded.length ? { delegations: next, superseded } : { delegations, superseded };
}

/**
 * 다시 맡겨 새 위임이 대신하는 앞선 위임. 주의·진행·진의 판정은 새 위임만 본다.
 * 보내지 못한 재시도보다 앞선 위임이 먼저 끝났으면(`recoveredBy`가 그 앞선 위임) 대신한 적이 없다.
 */
export function replacedIds(owned: readonly AdmiralDelegation[]): ReadonlySet<string> {
  return new Set(owned.flatMap((item) => item.retryOf && item.recoveredBy !== item.retryOf ? [item.retryOf] : []));
}

export function isTaskUnresolved(task: Pick<AdmiralTask, "status">): boolean {
  return task.status === "active" || task.status === "attention";
}

export interface WaveStanding {
  readonly state: "ready" | "waiting" | "held";
  readonly blocked: readonly AdmiralDelegation[];
  /** 저절로는 끝나지 않는 앞 진. 사람이 다음 진을 보내면 뒤의 진도 더는 기다리지 않는다. 일하는 중인 위임은 들지 않는다. */
  readonly stuck: readonly AdmiralDelegation[];
}

/**
 * 다음 진이 떠날 수 있는지를 위임 원장만 보고 정한다. 승격 때 보류한 작전은 앞 진이 끝나도 사람을 기다린다.
 * 다시 맡긴 위임이 있으면 앞선 위임은 그 결말을 따른다. `waiting_input`은 답을 기다릴 뿐 막힌 것이 아니다.
 */
export function waveStanding(record: PersistedAdmiralTask, owned: readonly AdmiralDelegation[]): WaveStanding | null {
  if (!record.upcoming?.length) return null;
  const replaced = replacedIds(owned);
  const next = Math.min(...record.upcoming.map((ship) => ship.wave));
  // 사람이 먼저 보낸 같은 진이나 뒤 진의 배는 앞 진이 아니다.
  const front = owned.filter((item) => !isDelegationHistory(item) && !replaced.has(item.id) && !record.passed?.includes(item.id)
    && (record.sailed?.[item.id] ?? 0) < next);
  const blocked = front.filter((item) => item.status === "failed" || item.status === "cancelled");
  const stuck = front.filter((item) => blocked.includes(item) || item.status === "waiting_input");
  if (blocked.length) return { state: "held", blocked, stuck };
  if (!front.every((item) => item.status === "completed")) return { state: "waiting", blocked, stuck };
  return { state: record.wavesPausedAt !== undefined ? "held" : "ready", blocked, stuck };
}

/**
 * 실제 위임 원장에서 태스크의 현재 상태·종료 시각·위임 목록·원문 근거를 집계한다.
 * 우선순위: attention(부분 실패·질문·주의) > active(대기·진행) > cancelled > completed.
 * 완료와 취소 모두 마지막 종료 시각을 `completedAt`으로 기록해 24시간 기본 정리 기준을 통일한다.
 */
export function deriveAdmiralTask(
  record: PersistedAdmiralTask,
  delegations: readonly AdmiralDelegation[],
): AdmiralTask {
  const owned = delegations
    .filter((item) => item.taskId === record.id)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

  const sourceMessageSeqs = normalizeSourceMessageSeqs([
    ...record.sourceMessageSeqs,
    ...owned.flatMap((item) => [item.sourceMessageSeq, item.excludedByMessageSeq]),
  ]);

  let status: AdmiralTask["status"];
  let completedAt: number | undefined;

  if (owned.length === 0) {
    status = record.lastStatus ?? "completed";
    completedAt = record.completedAt ?? record.updatedAt;
  } else {
    const replaced = replacedIds(owned);
    const current = owned.filter((item) => !replaced.has(item.id));
    const hasAttention = current.some(delegationNeedsAttention);
    const hasActive = current.some(isDelegationActive);
    if (hasAttention) {
      status = "attention";
    } else if (hasActive) {
      status = "active";
    } else {
      const terminal = current.filter((item) => !isDelegationHistory(item));
      status = !terminal.length ? "closed" : terminal.some((item) => item.status === "cancelled") ? "cancelled" : "completed";
      completedAt = Math.max(...owned.map((item) => item.excludedAt ?? item.completedAt ?? item.updatedAt));
    }
  }

  // 다음 진이 남았으면 앞 진이 끝나도 완료가 아니고, 앞 진이 막히면 사람을 기다린다.
  const standing = waveStanding(record, owned);
  const stopped = standing?.blocked[0];
  if (standing && status !== "attention") {
    status = standing.state === "held" ? "attention" : "active";
    completedAt = undefined;
  }
  const hold = stopped ? { reason: stopped.attentionReason ?? "delegation_cancelled", at: stopped.updatedAt }
    : standing?.state === "held" && record.wavesPausedAt !== undefined
      ? { reason: "admiral_wave_paused", at: record.wavesPausedAt } : undefined;

  const updatedAt = Math.max(record.updatedAt, ...owned.map((item) => item.updatedAt));

  return {
    id: record.id,
    title: record.title,
    description: record.description,
    emoji: record.emoji,
    delegationIds: owned.map((item) => item.id),
    sourceMessageSeqs,
    status,
    createdAt: record.createdAt,
    updatedAt,
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(record.archivedAt !== undefined ? { archivedAt: record.archivedAt } : {}),
    ...(record.upcoming?.length ? { upcoming: record.upcoming } : {}),
    ...(hold ? { hold } : {}),
  };
}

/**
 * 아카이브·24시간 경과 태스크까지 포함해 키워드로 태스크와 소속 위임을 검색한다.
 */
export function searchAdmiralTasks(
  tasks: readonly AdmiralTask[],
  delegations: readonly AdmiralDelegation[],
  query: string,
): readonly AdmiralTask[] {
  const needle = query.trim().toLowerCase();
  const delegationsByTask = new Map<string, AdmiralDelegation[]>();
  if (needle) {
    for (const item of delegations) {
      const bucket = delegationsByTask.get(item.taskId);
      if (bucket) bucket.push(item);
      else delegationsByTask.set(item.taskId, [item]);
    }
  }

  return tasks
    .filter((task) => {
      if (!needle) return true;
      if (
        task.title.toLowerCase().includes(needle)
        || task.description.toLowerCase().includes(needle)
        || task.emoji.toLowerCase().includes(needle)
        || task.id.toLowerCase().includes(needle)
      ) {
        return true;
      }

      const owned = delegationsByTask.get(task.id) ?? [];
      return owned.some((item) =>
        item.request.toLowerCase().includes(needle)
        || item.commodoreAlias.toLowerCase().includes(needle)
        || (item.taskforceName?.toLowerCase().includes(needle) ?? false)
        || (item.summary?.toLowerCase().includes(needle) ?? false)
        || (item.latestReply?.toLowerCase().includes(needle) ?? false)
        || (item.objectiveTitle?.toLowerCase().includes(needle) ?? false)
        || (item.objectives?.some((obj) => obj.title.toLowerCase().includes(needle)) ?? false),
      );
    })
    .sort(compareTasksNewestFirst);
}
