import type {
  AdmiralDelegation,
  AdmiralTask,
  AdmiralTaskMetadata,
} from "@fleet-console/protocol/features/admiral/shared/contracts";

export const MAX_ADMIRAL_TASK_TITLE = 80;
export const MAX_ADMIRAL_TASK_DESCRIPTION = 240;
export const MAX_ADMIRAL_TASK_EMOJI = 16;

export type AdmiralDelegationTaskInput = AdmiralTaskMetadata | { readonly id: string };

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

export function isExistingTaskRef(input: AdmiralDelegationTaskInput): input is { readonly id: string } {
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

export function isDelegationUnresolved(delegation: Pick<AdmiralDelegation, "status" | "needsAttention" | "recoveredBy">): boolean {
  return (
    delegation.status === "queued"
    || delegation.status === "working"
    || delegation.status === "waiting_input"
    || delegation.needsAttention
    || (delegation.status === "failed" && !delegation.recoveredBy)
  );
}

export function isTaskUnresolved(task: Pick<AdmiralTask, "status">): boolean {
  return task.status === "active" || task.status === "attention";
}

/**
 * 실제 위임 원장에서 태스크의 현재 상태·종료 시각·위임 목록·원문 근거를 집계한다.
 * 우선순위: attention(부분 실패·질문·주의) > active(대기·진행) > completed > cancelled.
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
    ...owned.map((item) => item.sourceMessageSeq),
  ]);

  let status: AdmiralTask["status"];
  let completedAt: number | undefined;

  if (owned.length === 0) {
    status = record.lastStatus === "cancelled" ? "cancelled" : "completed";
    completedAt = record.completedAt ?? record.updatedAt;
  } else {
    const hasAttention = owned.some(
      (item) => item.needsAttention || item.status === "waiting_input" || (item.status === "failed" && !item.recoveredBy),
    );
    const hasActive = owned.some((item) => item.status === "queued" || item.status === "working");
    const completedItems = owned.filter((item) => item.status === "completed");
    const cancelledItems = owned.filter((item) => item.status === "cancelled");

    if (hasAttention) {
      status = "attention";
    } else if (hasActive) {
      status = "active";
    } else if (completedItems.length > 0) {
      status = "completed";
      completedAt = Math.max(...completedItems.map((item) => item.completedAt ?? item.updatedAt));
    } else if (cancelledItems.length > 0) {
      status = "cancelled";
      completedAt = Math.max(...cancelledItems.map((item) => item.completedAt ?? item.updatedAt));
    } else {
      status = "completed";
      completedAt = Math.max(...owned.map((item) => item.completedAt ?? item.updatedAt));
    }
  }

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
        || (item.summary?.toLowerCase().includes(needle) ?? false)
        || (item.latestReply?.toLowerCase().includes(needle) ?? false)
        || (item.objectiveTitle?.toLowerCase().includes(needle) ?? false)
        || (item.objectives?.some((obj) => obj.title.toLowerCase().includes(needle)) ?? false),
      );
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}
