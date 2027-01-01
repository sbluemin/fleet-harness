import type { WorldBoxDrop, WorldBoxReceipt, WorldCollection, WorldCollectionAction } from "./world-collection.js";
import {
  isWorldAdmiralHat,
  type WorldAdmiralHat,
} from "../../commodore/shared/avatars.js";

/**
 * 「더 월드 (The World)」 전역 영속 상태·사령관 마을 꾸미기 계약 및 방향 1 모자 우선순위 공유 계약.
 *
 * 호스트(Node), 콘솔 브라우저, 데스크톱 컴패니언이 함께 소비하는 순수 TypeScript 계층이다.
 * Node 전용 API·DOM 전역·원시 파일시스템 경로는 절대 포함하지 않는다.
 */

export const THE_WORLD_CHANNEL = "the-world" as const;

export const THE_WORLD_STATE_PATH = "/api/v1/the-world/state" as const;

export const THE_WORLD_STATE_VERSION = 1 as const;

export const WORLD_WEATHER_MODES = ["clear", "sakura", "rain", "snow"] as const;
export type WorldWeatherMode = (typeof WORLD_WEATHER_MODES)[number];

/** 파일 누락·손상·잘못된 값 시 기본 외형(산타모자 미착용)으로 안전 폴백하는 기본 날씨. */
export const DEFAULT_WORLD_WEATHER_MODE: WorldWeatherMode = "clear";

export const DEFAULT_WORLD_AURORA_ENABLED = true as const;

export const WORLD_WEATHER_LEGACY_STORAGE_KEY = "fleet.theWorld.weatherMode.v2" as const;
export const WORLD_AURORA_LEGACY_STORAGE_KEY = "fleet.theWorld.auroraEnabled.v1" as const;

export const WORLD_STAMP_IDS = [
  "first_dive",
  "squadron_flight",
  "campfire_party",
  "rain_umbrella_walk",
  "photo_snap",
  "sky_ring_combo",
  "tier5_citadel",
  "objective_celebration",
] as const;

export type WorldStampId = (typeof WORLD_STAMP_IDS)[number];

const WORLD_STAMP_ID_SET: ReadonlySet<string> = new Set(WORLD_STAMP_IDS);

export const WORLD_FISH_IDS = [
  "meadow_minnow",
  "cherry_loach",
  "star_shell",
  "golden_koi",
  "starlight_trout",
  "moon_jelly",
  "rainbow_carp",
  "message_bottle",
  "lotus_bream",
  "jade_dace",
  "lantern_catfish",
  "firefly_perch",
  "sand_goby",
  "copper_dace",
  "mesa_perch",
  "echo_eel",
  "ice_minnow",
  "frost_char",
  "snow_trout",
  "glacier_salmon",
  "sail_damsel",
  "foam_snapper",
  "anchor_tuna",
  "sailfish",
] as const;

export type WorldFishId = (typeof WORLD_FISH_IDS)[number];

const WORLD_FISH_ID_SET: ReadonlySet<string> = new Set(WORLD_FISH_IDS);

export const MAX_RELEASED_FISH_COUNT = 8 as const;
export const MAX_CAUGHT_FISH_COUNT = 999_999 as const;
export const MAX_MAILBOX_READ_KEYS = 200 as const;
export const MAX_MAILBOX_READ_KEY_LEN = 200 as const;
export const MAX_PINNED_DESTINATIONS = 24 as const;
export const MAX_PINNED_DESTINATION_LEN = 160 as const;
export const MAX_FOCUS_DAILY_SESSIONS = 99 as const;

export const MAX_ACTIVITY_ITEM_TYPES = 64 as const;
export const MAX_ACTIVITY_ITEM_STACK = 99 as const;
export const MAX_ACTIVITY_RECORD_ENTRIES = 256 as const;
export const MAX_ACTIVITY_RECORD_VALUE = 999_999 as const;
export const MAX_ACTIVITY_NOTE_ENTRIES = 64 as const;
export const MAX_ACTIVITY_NOTE_LEN = 240 as const;
export const MAX_ACTIVITY_ID_LEN = 64 as const;
export const MAX_ACTIVITY_MUTATION_OPS = 16 as const;
/** `접두사:이름` 형식만 허용(최대 64자, `constructor` 등 단일 예약어 원천 차단). */
export const WORLD_ACTIVITY_ID_PATTERN = /^[a-z][a-z0-9_-]{0,23}:[a-z0-9][a-z0-9:_-]{0,39}$/;

/** 사령관 마을 분위기(바이옴) 테마. */
export const WORLD_VILLAGE_BIOMES = ["meadow", "sakura", "citadel", "autumn", "snow"] as const;
export type WorldVillageBiome = (typeof WORLD_VILLAGE_BIOMES)[number];

/** 사령관 마을 중앙 랜드마크 커스터마이징 종류. */
export const WORLD_VILLAGE_LANDMARKS = [
  "default",
  "fountain",
  "pavilion",
  "clocktower",
  "campfire-lounge",
  "trophy",
] as const;
export type WorldVillageLandmark = (typeof WORLD_VILLAGE_LANDMARKS)[number];

/** 사령관 마을 문장(Emblem) 아이콘 종류. */
export const WORLD_VILLAGE_EMBLEMS = [
  "star",
  "compass",
  "sword",
  "book",
  "gear",
  "crown",
] as const;
export type WorldVillageEmblem = (typeof WORLD_VILLAGE_EMBLEMS)[number];

export const WORLD_DISTRICT_STYLE_VARIANTS = [0, 1, 2] as const;
export type WorldDistrictStyleVariant = (typeof WORLD_DISTRICT_STYLE_VARIANTS)[number];

export const MAX_DISTRICT_NOTE_LEN = 240 as const;
export const MAX_COMMODORE_WORLD_DISTRICTS = 64 as const;
export const MAX_WORLD_DISTRICT_KEY_LEN = 160 as const;
export const MAX_WORLD_VILLAGE_SEAT = 9_999 as const;

export interface WorldOperationFlagDeployInput {
  readonly villageId: string;
  readonly districtId?: string | undefined;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly label: string;
  readonly directive: string;
  readonly x: number;
  readonly z: number;
}

export interface WorldOperationFlag extends WorldOperationFlagDeployInput {
  readonly id: string;
  readonly createdAt: number;
}

export interface WorldFocusDailySessions {
  readonly date: string;
  readonly count: number;
}

export interface WorldActivityItemDelta {
  readonly id: string;
  /** 양수: 획득(더하기), 음수: 소비(쓰기). 0은 무시. */
  readonly delta: number;
}

export type WorldActivityRecordMode = "set" | "max" | "add";

export interface WorldActivityRecordOp {
  readonly id: string;
  /** 다른 화면에서 바뀐 기록으로 재료를 두 번 쓰지 않도록 한다. 미기록은 0. */
  readonly expected?: number | undefined;
  readonly mode: WorldActivityRecordMode;
  readonly value: number;
}

export interface WorldActivityNoteOp {
  readonly id: string;
  /** 저장된 글과 같을 때만 변경한다. 빈 자리는 null. */
  readonly expected?: string | null | undefined;
  /** null 또는 빈 문자열이면 삭제, 아니면 트림 후 최대 MAX_ACTIVITY_NOTE_LEN 저장. */
  readonly value: string | null;
}

export const WORLD_PROP_SLOTS = ["head", "face", "neck", "back", "hand", "buddy", "halo", "trail"] as const;
export type WorldPropSlot = typeof WORLD_PROP_SLOTS[number];
export type WorldOutfitSlots = Readonly<Partial<Record<WorldPropSlot, string>>>;
/** 전체 차림은 빈자리도 지정한다. 이전 차림만 style과 giftHat 위에 겹쳐 입는다. */
export type WorldOutfit = WorldOutfitSlots & { readonly full?: true };
export interface WorldWardrobe {
  readonly owned: readonly string[];
  readonly outfits: Readonly<Record<string, WorldOutfit>>;
}

// 기본 소품은 수집·제작 수량과 무관하다.
export const WORLD_BASIC_PROPS = [
  { id: "basic-hat-admiral", slot: "head", value: "admiral" },
  { id: "basic-hat-crown", slot: "head", value: "crown" },
  { id: "basic-hat-explorer", slot: "head", value: "explorer" },
  { id: "basic-hat-flower-crown", slot: "head", value: "flower_crown" },
  { id: "basic-cape-starlight", slot: "back", value: "starlight" },
  { id: "basic-cape-hero", slot: "back", value: "hero" },
  { id: "basic-cape-forest", slot: "back", value: "forest" },
  { id: "basic-cape-aurora", slot: "back", value: "aurora" },
  { id: "basic-trail-stardust", slot: "trail", value: "stardust" },
  { id: "basic-trail-sakura", slot: "trail", value: "sakura" },
  { id: "basic-trail-rainbow", slot: "trail", value: "rainbow" },
] as const;
export type WorldBasicProp = typeof WORLD_BASIC_PROPS[number];
export const COSMETIC_UNLOCK_THRESHOLDS = { flower_crown: 2, aurora: 4, rainbow: 6 } as const;

export function requiredWorldStamps(value: string): number {
  return Object.hasOwn(COSMETIC_UNLOCK_THRESHOLDS, value)
    ? COSMETIC_UNLOCK_THRESHOLDS[value as keyof typeof COSMETIC_UNLOCK_THRESHOLDS] : 0;
}

const basics = new Map<string, WorldBasicProp>(WORLD_BASIC_PROPS.map(item => [item.id, item]));
export function worldBasicProp(id: string | undefined | null): WorldBasicProp | undefined {
  return id ? basics.get(id) : undefined;
}

function storesBasic(target: string, slot: WorldPropSlot, item: WorldBasicProp, full: boolean): boolean {
  return item.slot === slot && (full || target.startsWith("commanders:") || (target.startsWith("commodore:") && slot !== "head"));
}

export const WORLD_PROP_ID = /^[a-z][a-z0-9-]{0,63}$/;
export const WORLD_OUTFIT_TARGET = /^(admiral|(?:commodore|commanders):[a-zA-Z0-9_-]{1,128})$/;
const MAX_OWNED_PROPS = 1024;
const MAX_OUTFITS = 2048;

export function sanitizeWorldWardrobe(raw: unknown): WorldWardrobe {
  const owned = new Set<string>();
  const outfits: Record<string, WorldOutfit> = {};
  if (raw && typeof raw === "object" && "owned" in raw && Array.isArray(raw.owned)) {
    for (const id of raw.owned) {
      if (typeof id === "string" && WORLD_PROP_ID.test(id) && !worldBasicProp(id)) owned.add(id);
      if (owned.size >= MAX_OWNED_PROPS) break;
    }
    if ("outfits" in raw && raw.outfits && typeof raw.outfits === "object") {
      for (const [target, value] of Object.entries(raw.outfits)) {
        if (!WORLD_OUTFIT_TARGET.test(target) || !value || typeof value !== "object") continue;
        const full = "full" in value && value.full === true;
        const outfit: Partial<Record<WorldPropSlot, string>> = {};
        for (const slot of WORLD_PROP_SLOTS) {
          const id = value[slot];
          const item = worldBasicProp(id);
          if (item ? storesBasic(target, slot, item, full) : owned.has(id)) outfit[slot] = id;
        }
        if (full) outfits[target] = { full: true, ...outfit };
        else if (Object.keys(outfit).length) outfits[target] = outfit;
        if (Object.keys(outfits).length >= MAX_OUTFITS) break;
      }
    }
  }
  return { owned: [...owned], outfits };
}

export interface WorldActivityMutation {
  readonly collection?: WorldCollectionAction | undefined;
  readonly wardrobe?: { readonly acquire: readonly string[] }
    | { readonly target: string; readonly replace: WorldOutfitSlots; readonly undo?: true }
    | { readonly target: string; readonly slot: WorldPropSlot; readonly id: string | null } | undefined;
  readonly itemDeltas?: readonly WorldActivityItemDelta[] | undefined;
  readonly recordOps?: readonly WorldActivityRecordOp[] | undefined;
  readonly noteOps?: readonly WorldActivityNoteOp[] | undefined;
}

export type WorldActivityMutationRejectionReason =
  | "already_owned"
  | "not_owned"
  | "wardrobe_full"
  | "item_type_cap"
  | "item_stack_cap"
  | "record_entry_cap"
  | "record_value_cap"
  | "note_entry_cap"
  | "note_too_long"
  | "insufficient_items"
  | "stale_collection"
  | "stale_activity"
  | "collection_locked"
  | "unsupported_host"
  | "request_failed";

export type WorldActivityMutationResult =
  | { readonly applied: true; readonly drops?: readonly WorldBoxDrop[]; readonly receipt?: WorldBoxReceipt }
  | { readonly applied: false; readonly reason: WorldActivityMutationRejectionReason };

export const THE_WORLD_PERSISTED_FIELDS = [
  "weatherMode",
  "auroraEnabled",
  "unlockedStamps",
  "caughtFishCounts",
  "releasedFishIds",
  "operationFlag",
  "pinnedDestinations",
  "mailboxReadKeys",
  "focusDailySessions",
  "activityItems",
  "activityRecords",
  "activityNotes",
  "wardrobe",
  "collection",
] as const;

export type TheWorldPersistedField = (typeof THE_WORLD_PERSISTED_FIELDS)[number];

export function isWorldWeatherMode(value: unknown): value is WorldWeatherMode {
  return value === "clear" || value === "sakura" || value === "rain" || value === "snow";
}

export function sanitizeWorldWeatherMode(
  raw: unknown,
  fallback: WorldWeatherMode = DEFAULT_WORLD_WEATHER_MODE,
): WorldWeatherMode {
  return isWorldWeatherMode(raw) ? raw : fallback;
}

export function isWorldStampId(value: unknown): value is WorldStampId {
  return typeof value === "string" && WORLD_STAMP_ID_SET.has(value);
}

export function isWorldFishId(value: unknown): value is WorldFishId {
  return typeof value === "string" && WORLD_FISH_ID_SET.has(value);
}

export function isWorldVillageBiome(value: unknown): value is WorldVillageBiome {
  return (
    value === "meadow"
    || value === "sakura"
    || value === "citadel"
    || value === "autumn"
    || value === "snow"
  );
}

export function isWorldVillageLandmark(value: unknown): value is WorldVillageLandmark {
  return (
    value === "default"
    || value === "fountain"
    || value === "pavilion"
    || value === "clocktower"
    || value === "campfire-lounge"
    || value === "trophy"
  );
}

export function isWorldVillageEmblem(value: unknown): value is WorldVillageEmblem {
  return (
    value === "star"
    || value === "compass"
    || value === "sword"
    || value === "book"
    || value === "gear"
    || value === "crown"
  );
}

export function isWorldDistrictStyleVariant(value: unknown): value is WorldDistrictStyleVariant {
  return value === 0 || value === 1 || value === 2;
}

export function isWorldVillageSeat(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_WORLD_VILLAGE_SEAT;
}

/**
 * 목록 순서대로 마을 자리 번호를 정한다. 저장된 번호는 그대로 두고, 번호가 없거나 앞 사령관과 겹치면 가장 작은 빈 번호를 준다.
 * 호스트의 첫 배정과, 번호를 싣지 않는 옛 호스트에 붙은 화면이 같은 결과를 내도록 함께 쓴다.
 */
export function assignWorldVillageSeats(stored: readonly (number | undefined)[]): readonly number[] {
  const taken = new Set<number>();
  const kept = stored.map((seat) => {
    if (!isWorldVillageSeat(seat) || taken.has(seat)) return null;
    taken.add(seat);
    return seat;
  });
  let next = 0;
  return kept.map((seat) => {
    if (seat !== null) return seat;
    while (taken.has(next)) next += 1;
    taken.add(next);
    return next;
  });
}

export function isWorldFocusDateKey(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function sanitizeUniqueIds<T extends string>(raw: unknown, isId: (value: unknown) => value is T, limit = Infinity): readonly T[] | null {
  if (!Array.isArray(raw)) return null;
  const result: T[] = [];
  const seen = new Set<T>();
  for (const item of raw) {
    if (isId(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item);
      if (result.length >= limit) break;
    }
  }
  return result;
}

export function sanitizeWorldUnlockedStamps(raw: unknown): readonly WorldStampId[] | null {
  return sanitizeUniqueIds(raw, isWorldStampId);
}

export function sanitizeWorldCaughtFishCounts(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (isWorldFishId(key) && typeof val === "number" && Number.isFinite(val) && val >= 1) {
      out[key] = Math.min(MAX_CAUGHT_FISH_COUNT, Math.floor(val));
    }
  }
  return out;
}

export function sanitizeWorldReleasedFishIds(raw: unknown): readonly WorldFishId[] | null {
  return sanitizeUniqueIds(raw, isWorldFishId, MAX_RELEASED_FISH_COUNT);
}

export function sanitizeWorldOperationFlag(raw: unknown): WorldOperationFlag | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const parsed = raw as Record<string, unknown>;
  if (
    typeof parsed.id !== "string"
    || typeof parsed.villageId !== "string"
    || typeof parsed.commodoreId !== "string"
    || typeof parsed.commodoreName !== "string"
    || typeof parsed.label !== "string"
    || typeof parsed.directive !== "string"
    || typeof parsed.x !== "number"
    || typeof parsed.z !== "number"
    || typeof parsed.createdAt !== "number"
    || !Number.isFinite(parsed.x)
    || !Number.isFinite(parsed.z)
    || !Number.isFinite(parsed.createdAt)
    || parsed.createdAt < 0
  ) {
    return undefined;
  }
  const id = parsed.id.trim().slice(0, 80);
  const villageId = parsed.villageId.trim().slice(0, 160);
  const commodoreId = parsed.commodoreId.trim().slice(0, 128);
  const commodoreName = parsed.commodoreName.trim().slice(0, 120);
  const label = parsed.label.trim().slice(0, 80);
  if (!id || !villageId || !commodoreId || !commodoreName) return undefined;
  const districtId =
    typeof parsed.districtId === "string" && parsed.districtId.trim().length > 0
      ? parsed.districtId.trim().slice(0, 200)
      : undefined;
  return {
    id,
    villageId,
    ...(districtId ? { districtId } : {}),
    commodoreId,
    commodoreName,
    label: label || commodoreName,
    directive: parsed.directive.trim().slice(0, 240),
    x: parsed.x,
    z: parsed.z,
    createdAt: Math.floor(parsed.createdAt),
  };
}

export function sanitizeWorldPinnedDestinations(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw)) return null;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length > 0 && trimmed.length <= MAX_PINNED_DESTINATION_LEN && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
      if (result.length >= MAX_PINNED_DESTINATIONS) break;
    }
  }
  return result;
}

export function sanitizeWorldMailboxReadKeys(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw)) return null;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string" && item.length > 0 && item.length <= MAX_MAILBOX_READ_KEY_LEN && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result.slice(-MAX_MAILBOX_READ_KEYS);
}

export function sanitizeWorldFocusDailySessions(raw: unknown): WorldFocusDailySessions | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const parsed = raw as Record<string, unknown>;
  if (!isWorldFocusDateKey(parsed.date)) return undefined;
  if (typeof parsed.count !== "number" || !Number.isFinite(parsed.count) || parsed.count < 0) return undefined;
  return {
    date: parsed.date,
    count: Math.min(MAX_FOCUS_DAILY_SESSIONS, Math.floor(parsed.count)),
  };
}

export function isValidWorldActivityId(value: unknown): value is string {
  return (
    typeof value === "string"
    && value.length > 0
    && value.length <= MAX_ACTIVITY_ID_LEN
    && WORLD_ACTIVITY_ID_PATTERN.test(value)
  );
}

export function normalizeWorldActivityNoteText(raw: string): string {
  // 제어 문자(CR/LF/NUL 등)를 공백으로 정규화하고 앞뒤 공백만 정리한다(길이 초과 시 자르지 않는다).
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      cleaned += " ";
    } else {
      cleaned += raw[i]!;
    }
  }
  return cleaned.trim();
}

/**
 * 모르는 활동 물건 ID는 지우지 않고, 읽을 때는 기존에 저장된 개수·수량 상한 초과값도 자르지 않고 보존한다.
 */
export function sanitizeWorldActivityItems(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (isValidWorldActivityId(key) && typeof val === "number" && Number.isFinite(val) && val >= 1) {
      out[key] = Math.floor(val);
    }
  }
  return out;
}

/**
 * 모르는 활동 숫자 기록 ID는 지우지 않고, 읽을 때는 기존에 저장된 개수·값 상한 초과값도 자르지 않고 보존한다.
 */
export function sanitizeWorldActivityRecords(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (isValidWorldActivityId(key) && typeof val === "number" && Number.isFinite(val) && val >= 1) {
      out[key] = Math.floor(val);
    }
  }
  return out;
}

/**
 * 모르는 활동 짧은 글 ID는 지우지 않고, 읽을 때는 기존에 저장된 개수·길이 초과값도 자르지 않고 보존한다.
 */
export function sanitizeWorldActivityNotes(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (isValidWorldActivityId(key) && typeof val === "string") {
      const cleaned = normalizeWorldActivityNoteText(val);
      if (cleaned.length > 0) {
        out[key] = cleaned;
      }
    }
  }
  return out;
}

export type WorldActivityMutationOutcome =
  | {
      readonly ok: true;
      readonly items: Record<string, number>;
      readonly records: Record<string, number>;
      readonly notes: Record<string, string>;
      readonly wardrobe: WorldWardrobe;
      readonly itemsChanged: boolean;
      readonly recordsChanged: boolean;
      readonly notesChanged: boolean;
      readonly changed: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: WorldActivityMutationRejectionReason;
    };

/**
 * 활동 물건·기록·글 델타 요청을 현재 상태와 원자적으로 합친다.
 * - 상한은 새로 더할 때만 적용하며 기존 보유값(상한을 이미 넘긴 옛/외부 값 포함)은 자르지 않고 보존한다.
 * - 음수 소비가 보유량보다 많거나, 상한·글 길이 초과 시 기존 상태를 유지한 채 전체 요청을 거부한다.
 */
export function applyWorldActivityMutation(
  currentItems: Readonly<Record<string, number>>,
  currentRecords: Readonly<Record<string, number>>,
  currentNotes: Readonly<Record<string, string>>,
  mutation: WorldActivityMutation,
  currentWardrobe: WorldWardrobe = { owned: [], outfits: {} },
  stampCount = 0,
): WorldActivityMutationOutcome {
  let wardrobe = currentWardrobe;
  const op = mutation.wardrobe;
  if (op && "acquire" in op) {
    // 소유권 확인과 재료 차감은 반드시 같은 디스크 쓰기에 포함한다.
    const owned = new Set(currentWardrobe.owned);
    for (const id of op.acquire) {
      if (worldBasicProp(id) || owned.has(id)) return { ok: false, reason: "already_owned" };
      owned.add(id);
    }
    if (owned.size > MAX_OWNED_PROPS) return { ok: false, reason: "wardrobe_full" };
    wardrobe = { ...wardrobe, owned: [...owned] };
  } else if (op) {
    const outfits = { ...wardrobe.outfits };
    const outfit = "replace" in op ? { full: true as const, ...op.replace } : { ...outfits[op.target] };
    if ("slot" in op) {
      if (op.id === null) delete outfit[op.slot];
      else outfit[op.slot] = op.id;
    }
    for (const slot of "slot" in op ? [op.slot] : WORLD_PROP_SLOTS) {
      const id = outfit[slot];
      if (id === undefined) continue;
      const basic = worldBasicProp(id);
      if (basic) {
        if (!storesBasic(op.target, slot, basic, !!outfit.full) || stampCount < requiredWorldStamps(basic.value)) {
          return { ok: false, reason: "collection_locked" };
        }
      } else if (!wardrobe.owned.includes(id)) return { ok: false, reason: "not_owned" };
    }
    if (Object.keys(outfit).length) outfits[op.target] = outfit;
    else delete outfits[op.target];
    if (Object.keys(outfits).length > MAX_OUTFITS) return { ok: false, reason: "wardrobe_full" };
    wardrobe = { ...wardrobe, outfits };
  }
  const nextItems: Record<string, number> = { ...currentItems };
  const nextRecords: Record<string, number> = { ...currentRecords };
  const nextNotes: Record<string, string> = { ...currentNotes };
  let itemsChanged = false;
  let recordsChanged = false;
  let notesChanged = false;

  if (mutation.itemDeltas) {
    for (const op of mutation.itemDeltas) {
      if (!isValidWorldActivityId(op.id) || !Number.isInteger(op.delta) || op.delta === 0) continue;
      const hasCur = Object.hasOwn(nextItems, op.id);
      const cur = hasCur ? nextItems[op.id]! : 0;
      const nextVal = cur + op.delta;
      if (nextVal < 0) {
        return { ok: false, reason: "insufficient_items" };
      }
      if (nextVal === 0) {
        if (hasCur) {
          delete nextItems[op.id];
          itemsChanged = true;
        }
        continue;
      }
      if (op.delta > 0) {
        if (!hasCur && Object.keys(nextItems).length >= MAX_ACTIVITY_ITEM_TYPES) {
          return { ok: false, reason: "item_type_cap" };
        }
        if (nextVal > MAX_ACTIVITY_ITEM_STACK) {
          return { ok: false, reason: "item_stack_cap" };
        }
      }
      if (nextVal !== cur) {
        nextItems[op.id] = nextVal;
        itemsChanged = true;
      }
    }
  }

  if (mutation.recordOps) {
    for (const op of mutation.recordOps) {
      if (!isValidWorldActivityId(op.id) || !Number.isFinite(op.value) || op.value < 0) continue;
      const val = Math.floor(op.value);
      const hasCur = Object.hasOwn(nextRecords, op.id);
      const cur = hasCur ? nextRecords[op.id]! : 0;
      if (op.expected !== undefined && op.expected !== cur) return { ok: false, reason: "stale_activity" };
      if (op.mode === "set") {
        if (val === 0) {
          if (hasCur) {
            delete nextRecords[op.id];
            recordsChanged = true;
          }
          continue;
        }
        if (!hasCur && Object.keys(nextRecords).length >= MAX_ACTIVITY_RECORD_ENTRIES) {
          return { ok: false, reason: "record_entry_cap" };
        }
        if (val > MAX_ACTIVITY_RECORD_VALUE) {
          return { ok: false, reason: "record_value_cap" };
        }
        if (val !== cur) {
          nextRecords[op.id] = val;
          recordsChanged = true;
        }
      } else if (op.mode === "max") {
        if (val <= 0) continue;
        if (!hasCur && Object.keys(nextRecords).length >= MAX_ACTIVITY_RECORD_ENTRIES) {
          return { ok: false, reason: "record_entry_cap" };
        }
        if (val > MAX_ACTIVITY_RECORD_VALUE) {
          return { ok: false, reason: "record_value_cap" };
        }
        if (val > cur) {
          nextRecords[op.id] = val;
          recordsChanged = true;
        }
      } else if (op.mode === "add") {
        if (val <= 0) continue;
        if (!hasCur && Object.keys(nextRecords).length >= MAX_ACTIVITY_RECORD_ENTRIES) {
          return { ok: false, reason: "record_entry_cap" };
        }
        const nextVal = cur + val;
        if (nextVal > MAX_ACTIVITY_RECORD_VALUE) {
          return { ok: false, reason: "record_value_cap" };
        }
        if (nextVal !== cur) {
          nextRecords[op.id] = nextVal;
          recordsChanged = true;
        }
      }
    }
  }

  if (mutation.noteOps) {
    for (const op of mutation.noteOps) {
      if (!isValidWorldActivityId(op.id)) continue;
      const hasCur = Object.hasOwn(nextNotes, op.id);
      if (op.expected !== undefined && op.expected !== (hasCur ? nextNotes[op.id] : null)) {
        return { ok: false, reason: "stale_activity" };
      }
      const cleaned = op.value === null ? "" : normalizeWorldActivityNoteText(op.value);
      if (cleaned.length === 0) {
        if (hasCur) {
          delete nextNotes[op.id];
          notesChanged = true;
        }
        continue;
      }
      if (cleaned.length > MAX_ACTIVITY_NOTE_LEN) {
        return { ok: false, reason: "note_too_long" };
      }
      if (!hasCur && Object.keys(nextNotes).length >= MAX_ACTIVITY_NOTE_ENTRIES) {
        return { ok: false, reason: "note_entry_cap" };
      }
      if (!hasCur || nextNotes[op.id] !== cleaned) {
        nextNotes[op.id] = cleaned;
        notesChanged = true;
      }
    }
  }

  return {
    ok: true,
    items: nextItems,
    records: nextRecords,
    notes: nextNotes,
    itemsChanged,
    recordsChanged,
    notesChanged,
    wardrobe,
    changed: itemsChanged || recordsChanged || notesChanged || wardrobe !== currentWardrobe,
  };
}

export function sanitizeCommodoreDistrictStyles(
  raw: unknown,
): Record<string, WorldDistrictStyleVariant> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, WorldDistrictStyleVariant> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_COMMODORE_WORLD_DISTRICTS) break;
    if (key.length > 0 && key.length <= MAX_WORLD_DISTRICT_KEY_LEN && isWorldDistrictStyleVariant(val)) {
      out[key] = val;
      count += 1;
    }
  }
  return out;
}

export function sanitizeCommodoreDistrictNotes(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_COMMODORE_WORLD_DISTRICTS) break;
    if (key.length > 0 && key.length <= MAX_WORLD_DISTRICT_KEY_LEN && typeof val === "string") {
      const trimmed = val.trim().slice(0, MAX_DISTRICT_NOTE_LEN);
      if (trimmed) {
        out[key] = trimmed;
        count += 1;
      }
    }
  }
  return out;
}

/** `district:<commodoreId>:<theaterId>` 식별자를 사령관·Theater 좌표로 분해한다. */
export function parseWorldDistrictId(
  districtId: string,
): { readonly commodoreId: string; readonly theaterId: string } | null {
  if (!districtId.startsWith("district:")) return null;
  const rest = districtId.slice("district:".length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  const commodoreId = rest.slice(0, sep);
  const theaterId = rest.slice(sep + 1);
  if (!commodoreId || !theaterId || theaterId.length > MAX_WORLD_DISTRICT_KEY_LEN) return null;
  return { commodoreId, theaterId };
}

export function formatWorldDistrictId(commodoreId: string, theaterId: string): string {
  return `district:${commodoreId}:${theaterId}`;
}

/**
 * `~/.fleet/console/the-world/state.json` 영속 스키마(v1).
 * 1차 PR의 `weatherMode`에 이어 2차 PR 공유 상태(오로라·스탬프·낚시·깃발·고정 목적지·우편함·집중)를 확장하며,
 * 원자 병합 시 미지 최상위 필드를 그대로 보존한다.
 */
export interface TheWorldPersistedState {
  readonly collection?: WorldCollection | undefined;
  readonly version: typeof THE_WORLD_STATE_VERSION;
  readonly weatherMode: WorldWeatherMode;
  readonly auroraEnabled: boolean;
  readonly unlockedStamps: readonly WorldStampId[];
  readonly caughtFishCounts: Readonly<Record<string, number>>;
  readonly releasedFishIds: readonly WorldFishId[];
  readonly operationFlag: WorldOperationFlag | null;
  readonly pinnedDestinations: readonly string[];
  readonly mailboxReadKeys: readonly string[];
  readonly focusDailySessions: WorldFocusDailySessions | null;
  readonly wardrobe: WorldWardrobe;
  readonly activityItems: Readonly<Record<string, number>>;
  readonly activityRecords: Readonly<Record<string, number>>;
  readonly activityNotes: Readonly<Record<string, string>>;
  readonly updatedAt: number;
}

export function createDefaultTheWorldPersistedState(updatedAt: number): TheWorldPersistedState {
  return {
    version: THE_WORLD_STATE_VERSION,
    weatherMode: DEFAULT_WORLD_WEATHER_MODE,
    auroraEnabled: DEFAULT_WORLD_AURORA_ENABLED,
    unlockedStamps: [],
    caughtFishCounts: {},
    releasedFishIds: [],
    operationFlag: null,
    pinnedDestinations: [],
    mailboxReadKeys: [],
    focusDailySessions: null,
    wardrobe: { owned: [], outfits: {} },
    activityItems: {},
    activityRecords: {},
    activityNotes: {},
    updatedAt,
  };
}

export interface TheWorldStatePatch {
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly auroraEnabled?: boolean | undefined;
  readonly unlockedStamps?: readonly WorldStampId[] | undefined;
  readonly caughtFishCounts?: Readonly<Record<string, number>> | undefined;
  readonly releasedFishIds?: readonly WorldFishId[] | undefined;
  readonly operationFlag?: WorldOperationFlag | null | undefined;
  readonly pinnedDestinations?: readonly string[] | undefined;
  readonly mailboxReadKeys?: readonly string[] | undefined;
  readonly focusDailySessions?: WorldFocusDailySessions | null | undefined;
  /** 활동 물건·기록·글은 통째 덮어쓰기 대신 호스트가 합치는 델타 요청으로만 갱신한다. */
  readonly activityMutation?: WorldActivityMutation | undefined;
  /** 초원 기록 초기화 시 활동 물건·기록·글을 비운다. */
  readonly clearActivityState?: true | undefined;
  /** 전체 초기화에서만 활동 기록과 함께 소유한 소품과 복장을 지운다. */
  readonly clearWardrobe?: true | undefined;
}

export interface TheWorldStateResponse {
  readonly state: TheWorldPersistedState;
  /** `the-world/state.json`에 명시적으로 저장된 알려진 필드가 하나 이상 있는지 여부. */
  readonly persisted: boolean;
  /** `the-world/state.json`에 명시적으로 저장된 필드 목록(필드별 1회 `ifUnset` 이관 판별용). */
  readonly persistedFields: readonly TheWorldPersistedField[];
  readonly updatedAt: number;
  /** `activityMutation` 요청 시 원자 적용 결과(상한·부족 거부 사유 포함). */
  readonly activityMutationResult?: WorldActivityMutationResult | undefined;
}

export type TheWorldEvent = {
  readonly op: "state";
  readonly state: TheWorldPersistedState;
  readonly persisted: boolean;
  readonly persistedFields: readonly TheWorldPersistedField[];
  readonly updatedAt: number;
};

/** 3표면(더 월드·콘솔·데스크톱 컴패니언)에서 실제로 그리는 사령관 모자. `"santa"`는 파생 값이며 디스크에 저장하지 않는다. */
export type EffectiveCommodoreHat = WorldAdmiralHat | "santa" | null;

/**
 * 방향 1 사령관 모자 우선순위 단일 원천 (`선물 모자 > 날씨 산타 > 기본 외형`):
 * - 착용 가능한 선물 모자(`admiral` | `crown` | `explorer` | `flower_crown`)가 있으면 눈 날씨에도 선물 모자를 유지한다.
 * - 명시적 모자 벗김(`"none"`)은 유지한다.
 * - 선물 모자가 없는 사령관(`null` | `undefined`)은 `weatherMode === "snow"`일 때 `"santa"`를 착용하고,
 *   눈이 그치면 `null`(기본 외형: 일반 몽글 별 배지 / 진급 퀘이커 약모 `uHat == 5`)로 복귀한다.
 */
export function resolveEffectiveCommodoreHat(
  giftHat: WorldAdmiralHat | null | undefined,
  weatherMode: WorldWeatherMode | null | undefined,
): EffectiveCommodoreHat {
  if (isWorldAdmiralHat(giftHat)) {
    return giftHat;
  }
  return weatherMode === "snow" ? "santa" : null;
}

/** 사진 원본은 내려받고 보관용 JPEG만 요청할 때 읽는다. */
export const WORLD_ALBUM_PATH = "/api/v1/the-world/photos" as const;
export const WORLD_ALBUM_LIMIT = 24;
export const WORLD_PHOTO_MISSIONS = ["maple", "harbor", "campfire"] as const;
export type WorldPhotoMission = (typeof WORLD_PHOTO_MISSIONS)[number];
export interface WorldPhoto {
  readonly id: string;
  readonly at: number;
  readonly place: string;
  readonly missions: readonly WorldPhotoMission[];
}
export interface WorldAlbum {
  readonly photos: readonly WorldPhoto[];
  readonly exhibited: string | null;
  readonly completed: readonly WorldPhotoMission[];
}
export type WorldAlbumAction =
  | { readonly kind: "save"; readonly jpeg: string; readonly place: string; readonly missions: readonly WorldPhotoMission[] }
  | { readonly kind: "hang"; readonly id: string | null }
  | { readonly kind: "remove"; readonly id: string };
