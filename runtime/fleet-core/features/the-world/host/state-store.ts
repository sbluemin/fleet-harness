import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import { afterWardrobeChange, changeCollection, collectionSchema, initialCollection } from "./collection.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  applyWorldActivityMutation,
  createDefaultTheWorldPersistedState,
  isWorldWeatherMode,
  sanitizeWorldActivityItems,
  sanitizeWorldWardrobe,
  sanitizeWorldActivityNotes,
  sanitizeWorldActivityRecords,
  sanitizeWorldCaughtFishCounts,
  sanitizeWorldFocusDailySessions,
  sanitizeWorldMailboxReadKeys,
  sanitizeWorldOperationFlag,
  sanitizeWorldPinnedDestinations,
  sanitizeWorldReleasedFishIds,
  sanitizeWorldUnlockedStamps,
  THE_WORLD_PERSISTED_FIELDS,
  THE_WORLD_STATE_VERSION,
  type TheWorldPersistedField,
  type TheWorldPersistedState,
  type TheWorldStatePatch,
  type TheWorldStateResponse,
  type WorldActivityMutationResult,
  type WorldFocusDailySessions,
  type WorldOperationFlag,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

/**
 * 「더 월드 (The World)」 전역 영속 상태 저장소 — `<consoleDataDir>/the-world/state.json`.
 *
 * - 단일 원자 쓰기(tmp -> rename, 0600)로 기존 미지 최상위 필드를 보존한다.
 * - 파일 누락·심볼릭 링크·경로 이탈·손상 JSON·잘못된 값 시 예외를 던지지 않고 필드별 기본값으로 안전 폴백한다.
 * - `persistedFields`를 필드 단위로 추적해 1차 PR(`weatherMode`) 이후 2차 PR 필드도 `ifUnset` 1회 이관을 지원한다.
 */

export interface TheWorldStateStoreOptions {
  readonly consoleDataDir: string;
  readonly now?: () => number;
}

const KNOWN_FIELD_SET: ReadonlySet<string> = new Set(THE_WORLD_PERSISTED_FIELDS);

export function assertContainedDir(consoleDataDir: string, dir: string, filePath: string): string {
  const rootStat = fs.lstatSync(consoleDataDir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("world_state_path_invalid");
  }
  const realRoot = fs.realpathSync(consoleDataDir);
  let dirExists = false;
  try {
    const dirStat = fs.lstatSync(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      throw new Error("world_state_path_invalid");
    }
    dirExists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error instanceof Error && error.message === "world_state_path_invalid"
        ? error
        : new Error("world_state_path_invalid");
    }
  }
  if (!dirExists) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const createdStat = fs.lstatSync(dir);
    if (!createdStat.isDirectory() || createdStat.isSymbolicLink()) {
      throw new Error("world_state_path_invalid");
    }
  }
  const realDir = fs.realpathSync(dir);
  const relDir = path.relative(realRoot, realDir);
  if (!relDir || relDir.startsWith("..") || path.isAbsolute(relDir)) {
    throw new Error("world_state_path_invalid");
  }
  try {
    const fileStat = fs.lstatSync(filePath);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw new Error("world_state_path_invalid");
    }
    const realFile = fs.realpathSync(filePath);
    const relFile = path.relative(realDir, realFile);
    if (!relFile || relFile.startsWith("..") || path.isAbsolute(relFile)) {
      throw new Error("world_state_path_invalid");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error instanceof Error && error.message === "world_state_path_invalid"
        ? error
        : new Error("world_state_path_invalid");
    }
  }
  return realDir;
}

export function writeFileAtomicContained(consoleDataDir: string, filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  const realDir = assertContainedDir(consoleDataDir, dir, filePath);
  const target = path.join(realDir, path.basename(filePath));
  const tmp = path.join(realDir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, target);
}

export function readContainedJsonRecord(consoleDataDir: string, dir: string, filePath: string): Record<string, unknown> | null {
  try {
    const rootStat = fs.lstatSync(consoleDataDir);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return null;
    const realRoot = fs.realpathSync(consoleDataDir);
    const dirStat = fs.lstatSync(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
    const realDir = fs.realpathSync(dir);
    const relDir = path.relative(realRoot, realDir);
    if (!relDir || relDir.startsWith("..") || path.isAbsolute(relDir)) return null;
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const realFile = fs.realpathSync(filePath);
    const rel = path.relative(realDir, realFile);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(realFile, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areNumberRecordsEqual(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function areStringRecordsEqual(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function areOperationFlagsEqual(a: WorldOperationFlag | null, b: WorldOperationFlag | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id
    && a.villageId === b.villageId
    && a.districtId === b.districtId
    && a.commodoreId === b.commodoreId
    && a.commodoreName === b.commodoreName
    && a.label === b.label
    && a.directive === b.directive
    && a.x === b.x
    && a.z === b.z
    && a.createdAt === b.createdAt
  );
}

function areFocusSessionsEqual(a: WorldFocusDailySessions | null, b: WorldFocusDailySessions | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.date === b.date && a.count === b.count;
}

function parseKnownField<K extends TheWorldPersistedField>(
  field: K,
  rawValue: unknown,
): { readonly ok: true; readonly value: TheWorldPersistedState[K] } | { readonly ok: false } {
  // operationFlag와 focusDailySessions는 null도 저장한다. 실패한 값만 undefined로 맞춘다.
  function parsed(value: TheWorldPersistedState[TheWorldPersistedField] | undefined) {
    return value === undefined
      ? { ok: false } as const
      : { ok: true, value: value as TheWorldPersistedState[K] } as const;
  }

  switch (field) {
    case "weatherMode":
      return parsed(isWorldWeatherMode(rawValue) ? rawValue : undefined);
    case "auroraEnabled":
      return parsed(typeof rawValue === "boolean" ? rawValue : undefined);
    case "unlockedStamps":
      return parsed(sanitizeWorldUnlockedStamps(rawValue) ?? undefined);
    case "caughtFishCounts":
      return parsed(sanitizeWorldCaughtFishCounts(rawValue) ?? undefined);
    case "releasedFishIds":
      return parsed(sanitizeWorldReleasedFishIds(rawValue) ?? undefined);
    case "operationFlag":
      return parsed(sanitizeWorldOperationFlag(rawValue));
    case "pinnedDestinations":
      return parsed(sanitizeWorldPinnedDestinations(rawValue) ?? undefined);
    case "mailboxReadKeys":
      return parsed(sanitizeWorldMailboxReadKeys(rawValue) ?? undefined);
    case "focusDailySessions":
      return parsed(sanitizeWorldFocusDailySessions(rawValue));
    case "collection":
      return parsed(collectionSchema.safeParse(rawValue).data);
    case "wardrobe":
      return parsed(sanitizeWorldWardrobe(rawValue));
    case "activityItems":
      return parsed(sanitizeWorldActivityItems(rawValue) ?? undefined);
    case "activityRecords":
      return parsed(sanitizeWorldActivityRecords(rawValue) ?? undefined);
    case "activityNotes":
      return parsed(sanitizeWorldActivityNotes(rawValue) ?? undefined);
  }
}

function areWorldFieldValuesEqual<K extends TheWorldPersistedField>(
  field: K,
  a: TheWorldPersistedState[K],
  b: TheWorldPersistedState[K],
): boolean {
  switch (field) {
    case "collection":
    case "wardrobe":
    case "weatherMode":
    case "auroraEnabled":
      return a === b;
    case "unlockedStamps":
    case "releasedFishIds":
    case "pinnedDestinations":
    case "mailboxReadKeys":
      return areStringArraysEqual(a as readonly string[], b as readonly string[]);
    case "caughtFishCounts":
    case "activityItems":
    case "activityRecords":
      return areNumberRecordsEqual(
        a as Readonly<Record<string, number>>,
        b as Readonly<Record<string, number>>,
      );
    case "activityNotes":
      return areStringRecordsEqual(
        a as Readonly<Record<string, string>>,
        b as Readonly<Record<string, string>>,
      );
    case "operationFlag":
      return areOperationFlagsEqual(a as WorldOperationFlag | null, b as WorldOperationFlag | null);
    case "focusDailySessions":
      return areFocusSessionsEqual(a as WorldFocusDailySessions | null, b as WorldFocusDailySessions | null);
  }
}

interface InternalSnapshot {
  readonly state: TheWorldPersistedState;
  readonly persistedFields: ReadonlySet<TheWorldPersistedField>;
}

function buildResponse(
  snapshot: InternalSnapshot,
  activityMutationResult?: WorldActivityMutationResult,
): TheWorldStateResponse {
  const persistedFields = THE_WORLD_PERSISTED_FIELDS.filter((field) => snapshot.persistedFields.has(field));
  return {
    state: snapshot.state,
    persisted: persistedFields.length > 0,
    persistedFields,
    updatedAt: snapshot.state.updatedAt,
    ...(activityMutationResult ? { activityMutationResult } : {}),
  };
}

export function createTheWorldStateStore(options: TheWorldStateStoreOptions) {
  const now = options.now ?? Date.now;
  const consoleDataDir = options.consoleDataDir;
  const dir = path.join(consoleDataDir, CONSOLE_DATA_DIRECTORIES.theWorld);
  const stateFile = path.join(dir, "state.json");
  const pendingFile = path.join(dir, "pending-boxes.json");

  // 지급 이력은 같은 원자 쓰기에 넣되 GET과 실시간 이벤트에는 싣지 않는다.
  const receipts = new Set<string>();
  const loadSnapshot = (): InternalSnapshot => {
    const raw = readContainedJsonRecord(consoleDataDir, dir, stateFile);
    if (!raw || raw.version !== THE_WORLD_STATE_VERSION) {
      return {
        state: { ...createDefaultTheWorldPersistedState(now()), collection: initialCollection(0) },
        persistedFields: new Set(),
      };
    }
    if (Array.isArray(raw.collectionReceipts)) {
      for (const id of raw.collectionReceipts) if (typeof id === "string") receipts.add(id);
    }
    const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? raw.updatedAt
      : now();
    const state: Record<string, unknown> = { ...createDefaultTheWorldPersistedState(updatedAt) };
    const persistedFields = new Set<TheWorldPersistedField>();
    for (const field of THE_WORLD_PERSISTED_FIELDS) {
      if (!Object.hasOwn(raw, field)) continue;
      const parsed = parseKnownField(field, raw[field]);
      if (parsed.ok) {
        state[field] = parsed.value;
        persistedFields.add(field);
      }
    }
    const saved = state as unknown as TheWorldPersistedState;
    const collected = saved.wardrobe.owned.length;
    state.collection = saved.collection ? { ...saved.collection, collected }
      : initialCollection(collected, Object.hasOwn(raw, "collection") ? 0 : 3);
    return {
      state: state as unknown as TheWorldPersistedState,
      persistedFields,
    };
  };

  let snapshot: InternalSnapshot = loadSnapshot();

  const persistState = (next: TheWorldPersistedState, nextPersistedFields: ReadonlySet<TheWorldPersistedField>): void => {
    const rawDisk = readContainedJsonRecord(consoleDataDir, dir, stateFile);
    const merged: Record<string, unknown> = {};
    if (rawDisk !== null && rawDisk.version === THE_WORLD_STATE_VERSION) {
      for (const [key, value] of Object.entries(rawDisk)) {
        if (!KNOWN_FIELD_SET.has(key) && key !== "version" && key !== "updatedAt") {
          merged[key] = value;
        }
      }
    }
    merged.version = THE_WORLD_STATE_VERSION;
    for (const field of THE_WORLD_PERSISTED_FIELDS) {
      if (nextPersistedFields.has(field)) {
        merged[field] = next[field];
      }
    }
    if (receipts.size) merged.collectionReceipts = [...receipts];
    merged.updatedAt = next.updatedAt;
    writeFileAtomicContained(consoleDataDir, stateFile, JSON.stringify(merged, null, 2));
    snapshot = { state: next, persistedFields: nextPersistedFields };
  };

  return {
    stateFile,
    readState(): TheWorldStateResponse {
      return buildResponse(snapshot);
    },
    readPendingAwards(): string[] {
      const ids = readContainedJsonRecord(consoleDataDir, dir, pendingFile)?.ids;
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && !receipts.has(id)) : [];
    },
    savePendingAwards(ids: ReadonlySet<string>) {
      writeFileAtomicContained(consoleDataDir, pendingFile, JSON.stringify({ ids: [...ids] }));
    },
    awardObjective(id: string): TheWorldStateResponse | null {
      if (receipts.has(id)) return null;
      const collection = snapshot.state.collection!;
      const next = {
        ...snapshot.state, updatedAt: Math.max(now(), snapshot.state.updatedAt + 1),
        collection: { ...collection, boxes: collection.boxes + 1 },
      };
      receipts.add(id);
      try {
        persistState(next, new Set(snapshot.persistedFields).add("collection"));
      } catch (error) {
        receipts.delete(id);
        throw error;
      }
      return buildResponse(snapshot);
    },
    setState(
      patch: TheWorldStatePatch,
      setOptions?: { readonly ifUnset?: boolean },
    ): { readonly response: TheWorldStateResponse; readonly changed: boolean } {
      const nextState: Record<string, unknown> = { ...snapshot.state };
      const nextPersistedFields = new Set<TheWorldPersistedField>(snapshot.persistedFields);
      let changed = false;
      let activityMutationResult: WorldActivityMutationResult | undefined;

      const directPatchFields = patch as Partial<Record<TheWorldPersistedField, unknown>>;
      for (const field of THE_WORLD_PERSISTED_FIELDS) {
        if (field === "collection" || field === "wardrobe" || field === "activityItems" || field === "activityRecords" || field === "activityNotes") continue;
        if (!Object.hasOwn(directPatchFields, field) || directPatchFields[field] === undefined) continue;
        if (setOptions?.ifUnset && snapshot.persistedFields.has(field)) continue;
        const parsed = parseKnownField(field, directPatchFields[field]);
        if (!parsed.ok) continue;
        const wasPersisted = snapshot.persistedFields.has(field);
        const sameValue = areWorldFieldValuesEqual(field, snapshot.state[field], parsed.value);
        if (!wasPersisted || !sameValue) {
          nextState[field] = parsed.value;
          nextPersistedFields.add(field);
          changed = true;
        }
      }

      const collection = snapshot.state.collection!;
      if (patch.activityMutation?.collection) {
        const outcome = changeCollection({ ...snapshot.state, collection }, patch.activityMutation.collection);
        if ("reason" in outcome) {
          activityMutationResult = { applied: false, reason: outcome.reason };
        } else {
          nextState.collection = outcome.collection;
          nextPersistedFields.add("collection");
          if (outcome.items) {
            nextState.activityItems = outcome.items;
            nextPersistedFields.add("activityItems");
          }
          if (outcome.wardrobe) {
            nextState.wardrobe = outcome.wardrobe;
            nextPersistedFields.add("wardrobe");
          }
          activityMutationResult = {
            applied: true,
            ...(outcome.drops ? { drops: outcome.drops } : {}),
            ...(outcome.receipt ? { receipt: outcome.receipt } : {}),
          };
          changed = true;
        }
      } else if (patch.activityMutation) {
        const outcome = applyWorldActivityMutation(
          snapshot.state.activityItems,
          snapshot.state.activityRecords,
          snapshot.state.activityNotes,
          patch.activityMutation,
          snapshot.state.wardrobe,
          snapshot.state.unlockedStamps.length,
        );
        if (!outcome.ok) {
          activityMutationResult = { applied: false, reason: outcome.reason };
        } else {
          activityMutationResult = { applied: true };
          if (outcome.wardrobe !== snapshot.state.wardrobe) {
            nextState.collection = afterWardrobeChange(collection, outcome.wardrobe, patch.activityMutation.wardrobe!);
            nextPersistedFields.add("collection");
            nextState.wardrobe = outcome.wardrobe;
            nextPersistedFields.add("wardrobe");
            changed = true;
          }
          if (outcome.itemsChanged) {
            nextState.activityItems = outcome.items;
            nextPersistedFields.add("activityItems");
            changed = true;
          }
          if (outcome.recordsChanged) {
            nextState.activityRecords = outcome.records;
            nextPersistedFields.add("activityRecords");
            changed = true;
          }
          if (outcome.notesChanged) {
            nextState.activityNotes = outcome.notes;
            nextPersistedFields.add("activityNotes");
            changed = true;
          }
        }
      }

      if (patch.clearActivityState === true) {
        if (patch.clearWardrobe) {
          nextState.collection = initialCollection(0, 0);
          nextPersistedFields.add("collection");
          nextState.wardrobe = { owned: [], outfits: {} };
          nextPersistedFields.add("wardrobe");
          changed = true;
        }
        const hadItems = Object.keys(snapshot.state.activityItems).length > 0;
        const hadRecords = Object.keys(snapshot.state.activityRecords).length > 0;
        const hadNotes = Object.keys(snapshot.state.activityNotes).length > 0;
        if (hadItems) {
          nextState.activityItems = {};
          nextPersistedFields.add("activityItems");
          changed = true;
        }
        if (hadRecords) {
          nextState.activityRecords = {};
          nextPersistedFields.add("activityRecords");
          changed = true;
        }
        if (hadNotes) {
          nextState.activityNotes = {};
          nextPersistedFields.add("activityNotes");
          changed = true;
        }
      }

      if (!changed) {
        return {
          response: buildResponse(snapshot, activityMutationResult),
          changed: false,
        };
      }

      const at = Math.max(now(), snapshot.state.updatedAt + 1);
      nextState.version = THE_WORLD_STATE_VERSION;
      nextState.updatedAt = at;
      const finalized = nextState as unknown as TheWorldPersistedState;
      persistState(finalized, nextPersistedFields);
      return {
        response: buildResponse(snapshot, activityMutationResult),
        changed: true,
      };
    },
  };
}

export type TheWorldStateStore = ReturnType<typeof createTheWorldStateStore>;
