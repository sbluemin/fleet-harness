import { TASKFORCE_ID, type TaskforceEvent, type TaskforceLedgerEntry, type TaskforceState } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { TaskforceStoreError } from "./errors.js";
import type { MemorySearchTaskforce } from "./memory-search.js";
import type { CommodoreStore } from "./store.js";

/**
 * 세션 단위 TaskForce·성원 짧은 참조 레지스트리.
 *
 * 깨움 문구와 도구 입력에서 36자 UUID 대신 세션 내부의 짧은 참조(`T1`, `M1`)를 쓰되,
 * 세션·방·성원 버전(방 이름·성원 목록·별칭 스냅샷 + 가입/탈퇴 상태 사건 무효화)에 묶어
 * 세션 교체·다른 방·개명·동명이인·재가입·권한 변경 시 오지목을 막는다.
 *
 * 원장·상태·목표 저장에는 절대 짧은 참조를 쓰지 않고 호스트 경계에서 원 UUID로 해석한다.
 */

export const TASKFORCE_SHORT_REF = /^T[1-9]\d*$/;
export const TASKFORCE_MEMBER_SHORT_REF = /^M[1-9]\d*$/;

export interface TaskforceRefCounters {
  room: number;
  member: number;
}

export interface TaskforceRefMemberView {
  readonly ref: string;
  readonly commodoreId: string;
  readonly alias?: string;
  readonly self?: true;
  /** 같은 방 안에 정규화 별칭이 같은 다른 성원이 있을 때만 true. */
  readonly duplicateAlias?: true;
}

export interface TaskforceRefRoomView {
  readonly ref: string;
  readonly taskforceId: string;
  readonly name: string;
  readonly members: readonly TaskforceRefMemberView[];
}

export interface TaskforceToolMemberView {
  readonly commodoreId: string;
  readonly alias?: string;
  readonly self?: true;
  /** 동명이인이 있는 방에서만 구별용 짧은 ID 머리를 싣는다. */
  readonly idPrefix?: string;
}

export interface TaskforceToolRoomView {
  readonly taskforceId: string;
  readonly name: string;
  readonly members: readonly TaskforceToolMemberView[];
}

export type ResolveTaskforceRoomResult =
  | { readonly ok: true; readonly kind: "uuid"; readonly taskforceId: string }
  | { readonly ok: true; readonly kind: "ref"; readonly ref: string; readonly taskforceId: string; readonly state: TaskforceState }
  | { readonly ok: false; readonly error: "stale_taskforce_ref" | "unknown_taskforce"; readonly taskforces: readonly TaskforceToolRoomView[] };

export type ResolveTaskforceMemberResult =
  | { readonly ok: true; readonly kind: "uuid"; readonly commodoreId: string }
  | { readonly ok: true; readonly kind: "ref"; readonly ref: string; readonly commodoreId: string }
  | { readonly ok: false; readonly error: "stale_member_ref"; readonly ref: string; readonly taskforce: TaskforceToolRoomView };

export interface TaskforceRefRoomInput {
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
}

export interface TaskforceRefRegistry {
  /** 방과 현재 성원의 짧은 참조를 발급하거나(변동 없으면 재사용) 갱신한다. */
  bindRoom(state: TaskforceRefRoomInput): TaskforceRefRoomView;
  /** 이 방에 지금 활성인 짧은 참조가 있으면 돌려준다(새로 발급하지 않는다). */
  activeRoomRef(taskforceId: string): string | null;
  /** 짧은 방 참조(`T1`) 또는 원 UUID를 해석한다. 짧은 참조는 현재 권한·방·성원 스냅샷을 재검증한다. */
  resolveRoom(refOrId: string): ResolveTaskforceRoomResult;
  /** 짧은 방 참조 또는 원 UUID를 해석하고, 낡거나 권한이 없으면 최신 목록을 담은 TaskforceStoreError를 던진다. */
  resolveRoomOrThrow(refOrId: string): string;
  /** 특정 방에 묶인 짧은 성원 참조(`M1`) 또는 원 UUID를 해석한다. */
  resolveMember(taskforceId: string, refOrId: string, state: TaskforceState): ResolveTaskforceMemberResult;
  /** 호출자가 현재 속한 방 목록을 최신 짧은 참조로 갱신해 돌려준다. */
  refreshJoinedRooms(): readonly TaskforceToolRoomView[];
  /** 가입·탈퇴·삭제 등으로 방 매핑 전체를 즉시 무효화한다(은퇴한 번호는 재사용하지 않는다). */
  invalidateRoom(taskforceId: string): void;
  /** 구독 정리를 해제한다(세션 종료 시 호출). */
  dispose(): void;
}

interface RoomMapping {
  readonly ref: string;
  readonly taskforceId: string;
  readonly name: string;
  readonly members: readonly string[];
  readonly aliases: ReadonlyMap<string, string | null>;
  readonly memberRefToId: ReadonlyMap<string, string>;
  readonly memberIdToRef: ReadonlyMap<string, string>;
  retired: boolean;
}

export interface TaskforceRefRegistryOptions {
  readonly commodoreId: string;
  readonly store: Pick<CommodoreStore, "read">;
  readonly taskforce?: Pick<MemorySearchTaskforce, "list" | "read"> & {
    readonly subscribe?: (listener: (event: TaskforceEvent) => void) => () => void;
  };
  /**
   * 사령관 단위 단조 카운터 — 세션 교체 뒤에도 이전 세션의 `T1`/`M1` 번호를
   * 다른 방·성원에 재사용하지 않도록 세션을 넘어 이어간다.
   */
  readonly counters?: TaskforceRefCounters;
}

const normalizeAliasKey = (alias: string): string => alias.normalize("NFKC").toLowerCase();

const sameSorted = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export function toTaskforceToolMemberView(member: TaskforceRefMemberView): TaskforceToolMemberView {
  return {
    commodoreId: member.ref,
    ...(member.alias ? { alias: member.alias } : {}),
    ...(member.self ? { self: true as const } : {}),
    ...(member.duplicateAlias ? { idPrefix: member.commodoreId.slice(0, 8) } : {}),
  };
}

export function toTaskforceToolRoomView(room: TaskforceRefRoomView): TaskforceToolRoomView {
  return {
    taskforceId: room.ref,
    name: room.name,
    members: room.members.map(toTaskforceToolMemberView),
  };
}

export function createTaskforceRefRegistry(options: TaskforceRefRegistryOptions): TaskforceRefRegistry {
  const { commodoreId: callerId, store, taskforce } = options;
  const counters: TaskforceRefCounters = options.counters ?? { room: 1, member: 1 };

  const roomByRef = new Map<string, RoomMapping>();
  const activeRoomById = new Map<string, RoomMapping>();
  const roomByMemberRef = new Map<string, RoomMapping>();

  const currentAlias = (id: string): string | null => {
    try {
      const alias = store.read(id)?.alias?.trim();
      return alias ? alias : null;
    } catch {
      return null;
    }
  };

  const aliasMapFor = (members: readonly string[]): Map<string, string | null> =>
    new Map(members.map((id) => [id, currentAlias(id)]));

  const duplicateAliasKeys = (members: readonly string[], aliases: ReadonlyMap<string, string | null>): Set<string> => {
    const counts = new Map<string, number>();
    for (const id of members) {
      const alias = aliases.get(id) ?? null;
      if (alias === null) continue;
      const key = normalizeAliasKey(alias);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const duplicates = new Set<string>();
    for (const [key, count] of counts) if (count > 1) duplicates.add(key);
    return duplicates;
  };

  const retireMapping = (mapping: RoomMapping) => {
    mapping.retired = true;
    if (activeRoomById.get(mapping.taskforceId) === mapping) {
      activeRoomById.delete(mapping.taskforceId);
    }
    if (roomByRef.get(mapping.ref) === mapping) {
      roomByRef.delete(mapping.ref);
    }
    for (const memberRef of mapping.memberRefToId.keys()) {
      if (roomByMemberRef.get(memberRef) === mapping) {
        roomByMemberRef.delete(memberRef);
      }
    }
  };

  const invalidateRoom = (taskforceId: string) => {
    const active = activeRoomById.get(taskforceId);
    if (active) retireMapping(active);
  };

  // 가입·탈퇴·삭제 사건에서 방 매핑을 즉시 폐기해 재가입(탈퇴→재합류)과 권한 변경을 원장 스캔 없이 차단한다.
  const unsubscribe = typeof taskforce?.subscribe === "function"
    ? taskforce.subscribe((event) => {
      if (event.op === "taskforce-removed") {
        invalidateRoom(event.taskforceId);
        return;
      }
      if (event.op === "taskforce-state" && (event.change === "member-added" || event.change === "member-removed")) {
        invalidateRoom(event.taskforceId);
      }
    })
    : undefined;

  const isMappingCurrent = (
    mapping: RoomMapping,
    state: TaskforceRefRoomInput,
    aliases: ReadonlyMap<string, string | null>,
  ): boolean => {
    if (mapping.retired) return false;
    if (!state.members.includes(callerId)) return false;
    if (state.name !== mapping.name) return false;
    if (!sameSorted([...state.members].sort(), mapping.members)) return false;
    for (const id of state.members) {
      if ((aliases.get(id) ?? null) !== (mapping.aliases.get(id) ?? null)) return false;
    }
    return true;
  };

  const viewOf = (
    mapping: RoomMapping,
    orderedMembers: readonly string[],
    aliases: ReadonlyMap<string, string | null>,
  ): TaskforceRefRoomView => {
    const duplicates = duplicateAliasKeys(orderedMembers, aliases);
    return {
      ref: mapping.ref,
      taskforceId: mapping.taskforceId,
      name: mapping.name,
      members: orderedMembers.map((memberId) => {
        const alias = aliases.get(memberId) ?? null;
        const duplicateAlias = alias !== null && duplicates.has(normalizeAliasKey(alias));
        return {
          ref: mapping.memberIdToRef.get(memberId)!,
          commodoreId: memberId,
          ...(alias ? { alias } : {}),
          ...(memberId === callerId ? { self: true as const } : {}),
          ...(duplicateAlias ? { duplicateAlias: true as const } : {}),
        };
      }),
    };
  };

  const bindRoom = (state: TaskforceRefRoomInput): TaskforceRefRoomView => {
    const aliases = aliasMapFor(state.members);
    const existing = activeRoomById.get(state.id);
    if (existing && isMappingCurrent(existing, state, aliases)) {
      return viewOf(existing, state.members, aliases);
    }
    if (existing) retireMapping(existing);

    const roomRef = `T${counters.room++}`;
    const memberRefToId = new Map<string, string>();
    const memberIdToRef = new Map<string, string>();
    for (const memberId of state.members) {
      const memberRef = `M${counters.member++}`;
      memberRefToId.set(memberRef, memberId);
      memberIdToRef.set(memberId, memberRef);
    }
    const mapping: RoomMapping = {
      ref: roomRef,
      taskforceId: state.id,
      name: state.name,
      members: [...state.members].sort(),
      aliases,
      memberRefToId,
      memberIdToRef,
      retired: false,
    };
    roomByRef.set(roomRef, mapping);
    activeRoomById.set(state.id, mapping);
    for (const memberRef of memberRefToId.keys()) {
      roomByMemberRef.set(memberRef, mapping);
    }
    return viewOf(mapping, state.members, aliases);
  };

  const refreshJoinedRooms = (): readonly TaskforceToolRoomView[] => {
    if (!taskforce || typeof taskforce.list !== "function") return [];
    let joined;
    try {
      joined = taskforce.list().filter((entry) => entry.members.includes(callerId));
    } catch {
      return [];
    }
    const joinedIds = new Set(joined.map((entry) => entry.id));
    for (const [taskforceId, mapping] of [...activeRoomById.entries()]) {
      if (!joinedIds.has(taskforceId)) retireMapping(mapping);
    }
    return joined.map((entry) => {
      let current: TaskforceState | null = null;
      try { current = typeof taskforce.read === "function" ? taskforce.read(entry.id) : null; } catch { /* summary로 대체 */ }
      return toTaskforceToolRoomView(bindRoom(current ?? { id: entry.id, name: entry.name, members: entry.members }));
    });
  };

  const resolveRoom = (refOrId: string): ResolveTaskforceRoomResult => {
    if (TASKFORCE_ID.test(refOrId)) {
      return { ok: true, kind: "uuid", taskforceId: refOrId };
    }
    const mapping = roomByRef.get(refOrId);
    if (!mapping) {
      return { ok: false, error: "stale_taskforce_ref", taskforces: refreshJoinedRooms() };
    }
    let state: TaskforceState | null = null;
    try {
      state = taskforce && typeof taskforce.read === "function" ? taskforce.read(mapping.taskforceId) : null;
    } catch {
      state = null;
    }
    if (!state || !state.members.includes(callerId)) {
      retireMapping(mapping);
      return { ok: false, error: "unknown_taskforce", taskforces: refreshJoinedRooms() };
    }
    const aliases = aliasMapFor(state.members);
    if (!isMappingCurrent(mapping, state, aliases)) {
      retireMapping(mapping);
      return { ok: false, error: "stale_taskforce_ref", taskforces: refreshJoinedRooms() };
    }
    return { ok: true, kind: "ref", ref: mapping.ref, taskforceId: mapping.taskforceId, state };
  };

  const resolveRoomOrThrow = (refOrId: string): string => {
    const resolved = resolveRoom(refOrId);
    if (resolved.ok) return resolved.taskforceId;
    const hint = resolved.error === "stale_taskforce_ref"
      ? "TaskForce ref expired or changed; use a current ref from taskforces."
      : "Unknown or inaccessible TaskForce; use a current ref from taskforces.";
    throw new TaskforceStoreError(resolved.error, undefined, { hint, taskforces: resolved.taskforces });
  };

  const resolveMember = (taskforceId: string, refOrId: string, state: TaskforceState): ResolveTaskforceMemberResult => {
    if (TASKFORCE_ID.test(refOrId)) {
      return { ok: true, kind: "uuid", commodoreId: refOrId };
    }
    const mapping = roomByMemberRef.get(refOrId);
    const aliases = aliasMapFor(state.members);
    if (mapping && mapping.taskforceId === taskforceId && isMappingCurrent(mapping, state, aliases)) {
      const commodoreId = mapping.memberRefToId.get(refOrId);
      if (commodoreId && state.members.includes(commodoreId)) {
        return { ok: true, kind: "ref", ref: refOrId, commodoreId };
      }
    }
    // 다른 방의 유효한 매핑은 건드리지 않고, 같은 방의 낡은 매핑만 폐기한다.
    if (mapping && mapping.taskforceId === taskforceId) {
      retireMapping(mapping);
    }
    const refreshed = toTaskforceToolRoomView(bindRoom(state));
    return { ok: false, error: "stale_member_ref", ref: refOrId, taskforce: refreshed };
  };

  const activeRoomRef = (taskforceId: string): string | null => {
    const active = activeRoomById.get(taskforceId);
    return active && !active.retired ? active.ref : null;
  };

  return {
    bindRoom,
    activeRoomRef,
    resolveRoom,
    resolveRoomOrThrow,
    resolveMember,
    refreshJoinedRooms,
    invalidateRoom,
    dispose: () => {
      unsubscribe?.();
      roomByRef.clear();
      activeRoomById.clear();
      roomByMemberRef.clear();
    },
  };
}

/** 판단 블록 머리 — 방과 성원을 세션 짧은 참조(`T1`, `M1`)로 싣는다. 동명이인만 짧은 ID 머리로 구별한다. */
export function formatTaskforceHeadLine(room: TaskforceRefRoomView, topic: string, note?: string): string {
  const memberLabel = (member: TaskforceRefMemberView): string => {
    const name = member.alias ?? `#${member.commodoreId.slice(0, 8)}`;
    if (member.duplicateAlias) {
      return `${name} (${member.ref}${member.self ? ", self" : ""}, #${member.commodoreId.slice(0, 8)})`;
    }
    return `${name} (${member.ref})`;
  };
  return [
    `TaskForce ${JSON.stringify(room.name)} (id: ${room.ref}) — topic: ${topic}${note ? ` (${note})` : ""}`,
    `Members: ${room.members.map(memberLabel).join(", ")}`,
  ].join("\n");
}

/** 원장 한 줄 — 일반 상황은 별칭만 싣고, 동명이인이 있는 방에서만 짧은 참조로 화자·수신자를 구별한다. */
export function formatTaskforceEntryLine(
  entry: TaskforceLedgerEntry,
  aliasOf: (id: string) => string,
  room?: TaskforceRefRoomView,
): string {
  const byId = room ? new Map(room.members.map((member) => [member.commodoreId, member])) : null;
  const labelOf = (id: string): string => {
    const member = byId?.get(id);
    if (member?.duplicateAlias) return `${member.alias ?? `#${id.slice(0, 8)}`} (${member.ref})`;
    if (member) return member.alias ?? `#${id.slice(0, 8)}`;
    return aliasOf(id);
  };
  const speaker = entry.speaker.kind === "person" ? "person"
    : entry.speaker.kind === "system" ? `system(${entry.speaker.code})` : labelOf(entry.speaker.commodoreId);
  const parts = [`[seq ${entry.seq}] ${entry.images?.length ? `(image ×${entry.images.length}) ` : ""}${speaker}: ${entry.text}`];
  if (entry.speaker.kind === "commodore") parts.push(entry.mentions.length ? `(to ${entry.mentions.map(labelOf).join(", ")})` : "(to none)");
  else if (entry.mentions.length) parts.push(`(to ${entry.mentions.map(labelOf).join(", ")})`);
  if (entry.contextReferences?.length) parts.push(`(plugins: ${entry.contextReferences.map((ref) => `${ref.label} (${ref.id})`).join(", ")})`);
  if (entry.replyTo !== undefined) parts.push(`(reply to seq ${entry.replyTo})`);
  for (const action of entry.actions ?? []) parts.push(`(action ${action.kind} ${action.objectiveId} ${JSON.stringify(action.title)})`);
  return parts.join(" ");
}
