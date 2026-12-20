import { useCallback, useSyncExternalStore } from "react";

import {
  ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
  DEFAULT_ADMIRAL_STYLE,
  areAdmiralStylesEqual,
  sanitizeAdmiralStyle,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  COMMODORE_ROUTES,
  type CommodoreTheaterResponse,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  DEFAULT_WORLD_WEATHER_MODE,
  THE_WORLD_CHANNEL,
  THE_WORLD_STATE_PATH,
  WORLD_WEATHER_LEGACY_STORAGE_KEY,
  isWorldWeatherMode,
  resolveEffectiveCommodoreHat,
  sanitizeWorldWeatherMode,
  type EffectiveCommodoreHat,
  type TheWorldEvent,
  type TheWorldStateResponse,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { type IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import {
  subscribeServerConsoleChannel,
  subscribeServerConsoleReconnect,
} from "../../../core/client/src/integration/objective-records-sse.js";
import { subscribe as subscribeConsoleStore } from "../../../core/client/src/integration/store.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import type { KeyValueStore, ScreenStorage } from "../../../core/client/src/runtime/screen-storage.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  readAdmiralStyle,
  subscribeAdmiral,
  updateAdmiralStyle,
} from "../../admiral/client/admiral-state.js";
import {
  commodoreListLoaded,
  readCommodoreList,
  subscribeCommodoreList,
  useCommodoreList,
} from "../../commodore/client/commodore-list.js";
import {
  getGlobalSettingsStoreState,
  subscribe as subscribeGlobalSettings,
} from "../../settings/client/global-settings-store.js";
import {
  isWorldAdmiralHat,
  sanitizeWorldCommodoreGifts,
  WORLD_COMMODORE_GIFTS_STORAGE_KEY,
} from "../shared/world-actor-identity.js";
import { WORLD_ADMIRAL_ACTOR_ID } from "../shared/world-types.js";
import type {
  WorldActorEmote,
  WorldActorPanelMode,
  WorldAdmiralDelegationBeamSignal,
  WorldAdmiralHat,
  WorldAdmiralStyle,
  WorldCameraMode,
  WorldChoreographyCommand,
  WorldChoreographyKind,
  WorldDisplayContrast,
  WorldDisplayScale,
  WorldForegroundContext,
  WorldGraphicsQuality,
  WorldInteractionMode,
  WorldLifecycleState,
  WorldPlayerEmote,
  WorldQuestBoardTab,
  WorldTimeMode,
  WorldTrophyHallSection,
  WorldVillageBiome,
  WorldVillageEmblem,
  WorldVillageLandmark,
  WorldWeatherMode,
} from "../shared/world-types.js";
import {
  WORLD_FISH_IDS,
  WORLD_FISH_SPECS,
  type WorldFishId,
  type WorldFishingPhase,
  type WorldFishRarity,
} from "../shared/world-fish-catalog.js";
import {
  getAmbiancePresetById,
  type WorldAmbiancePreset,
  type WorldAmbiancePresetId,
} from "./world-ambiance-presets.js";

export type { WorldFishId, WorldFishingPhase, WorldFishRarity };

export interface WorldFishCatchRecord {
  readonly fishId: WorldFishId;
  readonly rarity: WorldFishRarity;
  readonly isNew: boolean;
  readonly count: number;
  readonly senderName?: string | undefined;
  readonly caughtAt: number;
}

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

/**
 * 「더 월드」 전환 상태 머신 및 UI 선호·상호작용 스토어.
 *
 * 진입(`closed → diving → open`)과 탈출(`open → escaping → closed`) 타이밍을 단일 원천으로 관리하며,
 * 심즈/MMORPG 스타일 방사형 상호작용 메뉴(`radial`) · 하단 시네마틱 RPG 대화창(`dialogue`) · 우측 작전 수첩 드로어(`chat`·`goals`·`info`·`settings`) 흐름을 소유한다.
 */

export const THE_WORLD_RETAIN_KEY = "the-world:state";

const DIVE_DURATION_MS = 1_120;
const RESUME_DIVE_DURATION_MS = 320;
const REVEAL_DURATION_MS = 440;
const COLD_ENTRY_FAILSAFE_MS = 15_000;
const ESCAPE_DURATION_MS = 820;
const REDUCED_TRANSITION_MS = 180;

export type WorldEntryStage =
  | "idle"
  | "loading_module"
  | "building_scene"
  | "compiling_shaders"
  | "loading_buildings"
  | "revealing"
  | "ready";

export interface WorldEntryProgressInput {
  readonly stage: Exclude<WorldEntryStage, "idle" | "revealing" | "ready">;
  readonly progress: number;
  readonly completedCount?: number | undefined;
  readonly totalCount?: number | undefined;
}

export function isWorldLoadedLifecycle(lifecycle: WorldLifecycleState): boolean {
  return lifecycle !== "closed";
}

export function isWorldForegroundLifecycle(lifecycle: WorldLifecycleState): boolean {
  return lifecycle === "diving" || lifecycle === "open" || lifecycle === "escaping";
}

export function resolveWorldForegroundContext(lifecycle: WorldLifecycleState): WorldForegroundContext {
  return isWorldForegroundLifecycle(lifecycle) ? "world" : "console";
}
// 기기 선호 8키 (`storage.device`; 제독 외형은 `admiral/state.json`, 날씨는 `the-world/state.json` 서버 영속)
const SOUND_MUTED_STORAGE_KEY = "fleet.theWorld.soundMuted.v1";
const BGM_ENABLED_STORAGE_KEY = "fleet.theWorld.bgmEnabled.v1";
const AURORA_ENABLED_STORAGE_KEY = "fleet.theWorld.auroraEnabled.v1";
const AMBIENT_CHAT_COLLAPSED_STORAGE_KEY = "fleet.theWorld.ambientChatCollapsed.v1";
const MINIMAP_COLLAPSED_STORAGE_KEY = "fleet.theWorld.minimapCollapsed.v1";
const GRAPHICS_QUALITY_STORAGE_KEY = "fleet.theWorld.graphicsQuality.v1";
const DISPLAY_SCALE_STORAGE_KEY = "fleet.theWorld.displayScale.v1";
const DISPLAY_CONTRAST_STORAGE_KEY = "fleet.theWorld.displayContrast.v1";
// 서버별 영속 13키 (`server.storage`, `LEGACY_SERVER_STORAGE_KEYS` 집 서버 1회 이관 대상)
const VILLAGE_BIOMES_STORAGE_KEY = "fleet.theWorld.villageBiomes.v1";
const VILLAGE_LANDMARKS_STORAGE_KEY = "fleet.theWorld.villageLandmarks.v1";
const VILLAGE_EMBLEMS_STORAGE_KEY = "fleet.theWorld.villageEmblems.v1";
const DISTRICT_STYLES_STORAGE_KEY = "fleet.theWorld.districtStyles.v1";
const COMMODORE_GIFTS_STORAGE_KEY = WORLD_COMMODORE_GIFTS_STORAGE_KEY;
const DISTRICT_NOTES_STORAGE_KEY = "fleet.theWorld.districtNotes.v1";
const UNLOCKED_STAMPS_STORAGE_KEY = "fleet.theWorld.unlockedStamps.v1";
const CAUGHT_FISH_STORAGE_KEY = "fleet.theWorld.caughtFishCounts.v1";
const RELEASED_FISH_STORAGE_KEY = "fleet.theWorld.releasedFishIds.v1";
const MAILBOX_READ_KEYS_STORAGE_KEY = "fleet.theWorld.mailboxReadKeys.v1";
const FOCUS_DAILY_SESSIONS_STORAGE_KEY = "fleet.theWorld.focusDailySessions.v1";
const PINNED_DESTINATIONS_STORAGE_KEY = "fleet.theWorld.pinnedDestinations.v1";
const OPERATION_FLAG_STORAGE_KEY = "fleet.theWorld.operationFlag.v1";

function readDeviceStorage(): KeyValueStore | null {
  return getOptionalScreenStorage()?.device ?? null;
}

function readServerStorage(server?: ServerStore | null): KeyValueStore | null {
  const resolved = server === undefined ? getActiveServer() : server;
  return resolved?.storage ?? null;
}

interface DeviceWorldPrefs {
  soundMuted: boolean;
  bgmEnabled: boolean;
  auroraEnabled: boolean;
  ambientChatCollapsed: boolean;
  minimapCollapsed: boolean;
  graphicsQuality: WorldGraphicsQuality;
  displayScale: WorldDisplayScale;
  displayContrast: WorldDisplayContrast;
}

const DEFAULT_DEVICE_PREFS: DeviceWorldPrefs = {
  soundMuted: false,
  bgmEnabled: false,
  auroraEnabled: true,
  ambientChatCollapsed: false,
  minimapCollapsed: false,
  graphicsQuality: "auto",
  displayScale: "default",
  displayContrast: "default",
};

let hydratedDeviceStorage: ScreenStorage | null | undefined = undefined;
let devicePrefs: DeviceWorldPrefs = { ...DEFAULT_DEVICE_PREFS };
let devicePrefsRevision = 0;

function updateDevicePref<K extends keyof DeviceWorldPrefs>(key: K, value: DeviceWorldPrefs[K]): void {
  devicePrefs = { ...devicePrefs, [key]: value };
  devicePrefsRevision += 1;
}
const MAX_DISTRICT_NOTE_LEN = 240;
const MAX_RELEASED_FISH_COUNT = 8;
const MAX_MAILBOX_READ_KEYS = 200;
const MAX_PINNED_DESTINATIONS = 24;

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

export type WorldUnlockableCosmeticKind = "flower_crown" | "aurora" | "rainbow";

export const COSMETIC_UNLOCK_THRESHOLDS: Readonly<Record<WorldUnlockableCosmeticKind, number>> = {
  flower_crown: 2,
  aurora: 4,
  rainbow: 6,
};

export function isCosmeticUnlocked(
  unlockedCount: number,
  kind: WorldUnlockableCosmeticKind | string,
): boolean {
  if (kind === "flower_crown") return unlockedCount >= COSMETIC_UNLOCK_THRESHOLDS.flower_crown;
  if (kind === "aurora") return unlockedCount >= COSMETIC_UNLOCK_THRESHOLDS.aurora;
  if (kind === "rainbow") return unlockedCount >= COSMETIC_UNLOCK_THRESHOLDS.rainbow;
  return true;
}

const WORLD_STAMP_ID_SET: ReadonlySet<string> = new Set(WORLD_STAMP_IDS);

function isWorldStampId(value: unknown): value is WorldStampId {
  return typeof value === "string" && WORLD_STAMP_ID_SET.has(value);
}

function isVillageBiome(value: unknown): value is WorldVillageBiome {
  return value === "meadow" || value === "sakura" || value === "citadel" || value === "autumn" || value === "snow";
}

function isVillageLandmark(value: unknown): value is WorldVillageLandmark {
  return (
    value === "default"
    || value === "fountain"
    || value === "pavilion"
    || value === "clocktower"
    || value === "campfire-lounge"
    || value === "trophy"
  );
}

function isVillageEmblem(value: unknown): value is WorldVillageEmblem {
  return (
    value === "star"
    || value === "compass"
    || value === "sword"
    || value === "book"
    || value === "gear"
    || value === "crown"
  );
}

function readInitialVillageLandmarks(store: KeyValueStore | null): Readonly<Record<string, WorldVillageLandmark>> {
  try {
    const raw = store?.get(VILLAGE_LANDMARKS_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, WorldVillageLandmark> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isVillageLandmark(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function persistVillageLandmarks(map: Readonly<Record<string, WorldVillageLandmark>>): void {
  try {
    readServerStorage()?.set(VILLAGE_LANDMARKS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialVillageEmblems(store: KeyValueStore | null): Readonly<Record<string, WorldVillageEmblem>> {
  try {
    const raw = store?.get(VILLAGE_EMBLEMS_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, WorldVillageEmblem> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isVillageEmblem(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function persistVillageEmblems(map: Readonly<Record<string, WorldVillageEmblem>>): void {
  try {
    readServerStorage()?.set(VILLAGE_EMBLEMS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function isGraphicsQuality(value: unknown): value is WorldGraphicsQuality {
  return value === "auto" || value === "high" || value === "eco";
}

function readInitialGraphicsQuality(store: KeyValueStore | null): WorldGraphicsQuality {
  try {
    const raw = store?.get(GRAPHICS_QUALITY_STORAGE_KEY) ?? null;
    return isGraphicsQuality(raw) ? raw : "auto";
  } catch {
    return "auto";
  }
}

function persistGraphicsQuality(quality: WorldGraphicsQuality): void {
  updateDevicePref("graphicsQuality", quality);
  try {
    readDeviceStorage()?.set(GRAPHICS_QUALITY_STORAGE_KEY, quality);
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function isWorldDisplayScale(value: unknown): value is WorldDisplayScale {
  return value === "default" || value === "large";
}

function readInitialDisplayScale(store: KeyValueStore | null): WorldDisplayScale {
  try {
    const raw = store?.get(DISPLAY_SCALE_STORAGE_KEY) ?? null;
    return isWorldDisplayScale(raw) ? raw : "default";
  } catch {
    return "default";
  }
}

function persistDisplayScale(scale: WorldDisplayScale): void {
  updateDevicePref("displayScale", scale);
  try {
    readDeviceStorage()?.set(DISPLAY_SCALE_STORAGE_KEY, scale);
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function isWorldDisplayContrast(value: unknown): value is WorldDisplayContrast {
  return value === "default" || value === "high";
}

function readInitialDisplayContrast(store: KeyValueStore | null): WorldDisplayContrast {
  try {
    const raw = store?.get(DISPLAY_CONTRAST_STORAGE_KEY) ?? null;
    return isWorldDisplayContrast(raw) ? raw : "default";
  } catch {
    return "default";
  }
}

function persistDisplayContrast(contrast: WorldDisplayContrast): void {
  updateDevicePref("displayContrast", contrast);
  try {
    readDeviceStorage()?.set(DISPLAY_CONTRAST_STORAGE_KEY, contrast);
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialUnlockedStamps(store: KeyValueStore | null): readonly WorldStampId[] {
  try {
    const raw = store?.get(UNLOCKED_STAMPS_STORAGE_KEY) ?? null;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: WorldStampId[] = [];
    for (const item of parsed) {
      if (isWorldStampId(item) && !result.includes(item)) {
        result.push(item);
      }
    }
    return result;
  } catch {
    return [];
  }
}

function persistUnlockedStamps(stamps: readonly WorldStampId[]): void {
  try {
    readServerStorage()?.set(UNLOCKED_STAMPS_STORAGE_KEY, JSON.stringify(stamps));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialAuroraEnabled(store: KeyValueStore | null): boolean {
  try {
    return (store?.get(AURORA_ENABLED_STORAGE_KEY) ?? null) !== "0";
  } catch {
    return true;
  }
}

function persistAuroraEnabled(enabled: boolean): void {
  updateDevicePref("auroraEnabled", enabled);
  try {
    readDeviceStorage()?.set(AURORA_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

const WORLD_FISH_ID_SET: ReadonlySet<string> = new Set(WORLD_FISH_IDS);

function readInitialDistrictStyles(store: KeyValueStore | null): Readonly<Record<string, 0 | 1 | 2>> {
  try {
    const raw = store?.get(DISTRICT_STYLES_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const sanitized: Record<string, 0 | 1 | 2> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val === 0 || val === 1 || val === 2) {
        sanitized[key] = val;
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

function persistDistrictStyles(styles: Readonly<Record<string, 0 | 1 | 2>>): void {
  try {
    readServerStorage()?.set(DISTRICT_STYLES_STORAGE_KEY, JSON.stringify(styles));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialCaughtFishCounts(store: KeyValueStore | null): Readonly<Record<string, number>> {
  try {
    const raw = store?.get(CAUGHT_FISH_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const sanitized: Record<string, number> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (WORLD_FISH_ID_SET.has(key) && typeof val === "number" && Number.isFinite(val) && val > 0) {
        sanitized[key] = Math.floor(val);
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

function persistCaughtFishCounts(counts: Readonly<Record<string, number>>): void {
  try {
    readServerStorage()?.set(CAUGHT_FISH_STORAGE_KEY, JSON.stringify(counts));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialReleasedFishIds(store: KeyValueStore | null): readonly string[] {
  try {
    const raw = store?.get(RELEASED_FISH_STORAGE_KEY) ?? null;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && WORLD_FISH_ID_SET.has(item) && !result.includes(item)) {
        result.push(item);
        if (result.length >= MAX_RELEASED_FISH_COUNT) break;
      }
    }
    return result;
  } catch {
    return [];
  }
}

function persistReleasedFishIds(ids: readonly string[]): void {
  try {
    readServerStorage()?.set(RELEASED_FISH_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialAmbientChatCollapsed(store: KeyValueStore | null): boolean {
  try {
    return (store?.get(AMBIENT_CHAT_COLLAPSED_STORAGE_KEY) ?? null) === "1";
  } catch {
    return false;
  }
}

function persistAmbientChatCollapsed(collapsed: boolean): void {
  updateDevicePref("ambientChatCollapsed", collapsed);
  try {
    readDeviceStorage()?.set(AMBIENT_CHAT_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialMinimapCollapsed(store: KeyValueStore | null): boolean {
  try {
    return (store?.get(MINIMAP_COLLAPSED_STORAGE_KEY) ?? null) === "1";
  } catch {
    return false;
  }
}

function persistMinimapCollapsed(collapsed: boolean): void {
  updateDevicePref("minimapCollapsed", collapsed);
  try {
    readDeviceStorage()?.set(MINIMAP_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialMailboxReadKeys(store: KeyValueStore | null): readonly string[] {
  try {
    const raw = store?.get(MAILBOX_READ_KEYS_STORAGE_KEY) ?? null;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item === "string" && item.length > 0 && item.length <= 200 && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result.slice(-MAX_MAILBOX_READ_KEYS);
  } catch {
    return [];
  }
}

function persistMailboxReadKeys(keys: readonly string[]): void {
  try {
    readServerStorage()?.set(
      MAILBOX_READ_KEYS_STORAGE_KEY,
      JSON.stringify(keys.slice(-MAX_MAILBOX_READ_KEYS)),
    );
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialBgmEnabled(store: KeyValueStore | null): boolean {
  try {
    return (store?.get(BGM_ENABLED_STORAGE_KEY) ?? null) === "1";
  } catch {
    return false;
  }
}

function persistBgmEnabled(enabled: boolean): void {
  updateDevicePref("bgmEnabled", enabled);
  try {
    readDeviceStorage()?.set(BGM_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialCommodoreGifts(store: KeyValueStore | null): Readonly<Record<string, WorldAdmiralHat>> {
  try {
    const raw = store?.get(COMMODORE_GIFTS_STORAGE_KEY) ?? null;
    if (!raw) return {};
    return sanitizeWorldCommodoreGifts(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

function persistCommodoreGifts(
  gifts: Readonly<Record<string, WorldAdmiralHat>>,
  server?: ServerStore | null,
): void {
  try {
    readServerStorage(server)?.set(COMMODORE_GIFTS_STORAGE_KEY, JSON.stringify(gifts));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialSoundMuted(store: KeyValueStore | null): boolean {
  try {
    return (store?.get(SOUND_MUTED_STORAGE_KEY) ?? null) === "1";
  } catch {
    return false;
  }
}

function persistSoundMuted(muted: boolean): void {
  updateDevicePref("soundMuted", muted);
  try {
    readDeviceStorage()?.set(SOUND_MUTED_STORAGE_KEY, muted ? "1" : "0");
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialVillageBiomes(store: KeyValueStore | null): Readonly<Record<string, WorldVillageBiome>> {
  try {
    const raw = store?.get(VILLAGE_BIOMES_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const sanitized: Record<string, WorldVillageBiome> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (key.length > 0 && key.length <= 128 && isVillageBiome(val)) {
        sanitized[key] = val;
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

function persistVillageBiomes(biomes: Readonly<Record<string, WorldVillageBiome>>): void {
  try {
    readServerStorage()?.set(VILLAGE_BIOMES_STORAGE_KEY, JSON.stringify(biomes));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readLegacyWeatherModeRaw(): WorldWeatherMode | null {
  try {
    const fromDevice = readDeviceStorage()?.get(WORLD_WEATHER_LEGACY_STORAGE_KEY) ?? null;
    if (isWorldWeatherMode(fromDevice)) return fromDevice;
  } catch {
    // ignore storage read error
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const fromLocal = window.localStorage.getItem(WORLD_WEATHER_LEGACY_STORAGE_KEY);
      if (isWorldWeatherMode(fromLocal)) return fromLocal;
    }
  } catch {
    // ignore localStorage read error
  }
  return null;
}

function clearLegacyWeatherMode(): void {
  try {
    readDeviceStorage()?.set(WORLD_WEATHER_LEGACY_STORAGE_KEY, null);
  } catch {
    // ignore storage write error
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(WORLD_WEATHER_LEGACY_STORAGE_KEY);
    }
  } catch {
    // ignore localStorage write error
  }
}

function isTheWorldExperimentEnabled(): boolean {
  try {
    return getGlobalSettingsStoreState().state?.experiments.theWorld === true;
  } catch {
    return false;
  }
}

function readInitialDistrictNotes(store: KeyValueStore | null): Readonly<Record<string, string>> {
  try {
    const raw = store?.get(DISTRICT_NOTES_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const sanitized: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (key.length > 0 && key.length <= 256 && typeof val === "string") {
        const trimmed = val.trim().slice(0, MAX_DISTRICT_NOTE_LEN);
        if (trimmed) sanitized[key] = trimmed;
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

function persistDistrictNotes(notes: Readonly<Record<string, string>>): void {
  try {
    readServerStorage()?.set(DISTRICT_NOTES_STORAGE_KEY, JSON.stringify(notes));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function getLocalDateKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function readInitialFocusTodaySessions(store: KeyValueStore | null): number {
  try {
    const raw = store?.get(FOCUS_DAILY_SESSIONS_STORAGE_KEY) ?? null;
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { date?: unknown; count?: unknown } | null;
    if (!parsed || typeof parsed !== "object") return 0;
    if (parsed.date !== getLocalDateKey()) return 0;
    if (typeof parsed.count !== "number" || !Number.isFinite(parsed.count) || parsed.count < 0) return 0;
    return Math.min(99, Math.floor(parsed.count));
  } catch {
    return 0;
  }
}

function persistFocusTodaySessions(count: number): void {
  try {
    readServerStorage()?.set(
      FOCUS_DAILY_SESSIONS_STORAGE_KEY,
      JSON.stringify({ date: getLocalDateKey(), count: Math.max(0, Math.min(99, Math.floor(count))) }),
    );
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialPinnedDestinations(store: KeyValueStore | null): readonly string[] {
  try {
    const raw = store?.get(PINNED_DESTINATIONS_STORAGE_KEY) ?? null;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item === "string" && item.length > 0 && item.length <= 160 && !seen.has(item)) {
        seen.add(item);
        result.push(item);
        if (result.length >= MAX_PINNED_DESTINATIONS) break;
      }
    }
    return result;
  } catch {
    return [];
  }
}

function persistPinnedDestinations(keys: readonly string[]): void {
  try {
    readServerStorage()?.set(
      PINNED_DESTINATIONS_STORAGE_KEY,
      JSON.stringify(keys.slice(0, MAX_PINNED_DESTINATIONS)),
    );
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialOperationFlag(store: KeyValueStore | null): WorldOperationFlag | null {
  try {
    const raw = store?.get(OPERATION_FLAG_STORAGE_KEY) ?? null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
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
    ) {
      return null;
    }
    const id = parsed.id.trim().slice(0, 80);
    const villageId = parsed.villageId.trim().slice(0, 160);
    const commodoreId = parsed.commodoreId.trim().slice(0, 128);
    const commodoreName = parsed.commodoreName.trim().slice(0, 120);
    const label = parsed.label.trim().slice(0, 80);
    if (!id || !villageId || !commodoreId || !commodoreName) return null;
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
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

function persistOperationFlag(flag: WorldOperationFlag | null): void {
  try {
    readServerStorage()?.set(OPERATION_FLAG_STORAGE_KEY, flag === null ? null : JSON.stringify(flag));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

export interface WorldDistrictContextMenu {
  readonly districtId: string;
  readonly clientX: number;
  readonly clientY: number;
}

export interface WorldSkyQuickMenu {
  readonly districtId: string;
  readonly commodoreId: string;
  readonly actorId: string;
  readonly x: number;
  readonly y: number;
}

export interface WorldPhotoSnapshotPreview {
  readonly dataUrl: string;
  readonly savedAt: number;
}

export interface WorldCurrentZoneInfo {
  readonly id: string;
  readonly kind: "plaza" | "village" | "meadow";
  readonly label: string;
  readonly subtitle?: string | undefined;
  readonly tone?: IdentityTone | undefined;
  readonly villageId?: string | undefined;
}

export interface WorldSidebarFocusRequest {
  readonly nonce: number;
  readonly kind: "commodore" | "objective" | "taskforce";
  readonly commodoreId?: string | null | undefined;
  readonly objectiveId?: string | null | undefined;
  readonly taskforceId?: string | null | undefined;
}

export type WorldMinimapMode = "compact" | "expanded" | "collapsed";

export type WorldCinemaStopStatus = "attention" | "working" | "idle" | "landmark";

export interface WorldCinemaStopItem {
  readonly key: string;
  readonly label: string;
  readonly actorId: string | null;
  readonly commodoreId: string | null;
  readonly status: WorldCinemaStopStatus;
}

export interface WorldDetailReturnFocus {
  readonly openerKey: string;
  readonly fallbackSelector?: string | undefined;
}

export interface WorldStoreSnapshot {
  readonly lifecycle: WorldLifecycleState;
  /** 백그라운드 절전 상주(`suspended`)에서 재진입 중일 때 짧은 진입 애니메이션을 구동한다. */
  readonly resumeDive: boolean;
  /** 실제 진입 준비 단계(모듈→씬→셰이더→가까운 건물→단일 열림). */
  readonly entryStage: WorldEntryStage;
  /** 진입 준비 진행률(0..1, 단조 증가). */
  readonly entryProgress: number;
  readonly entryCompletedCount: number;
  readonly entryTotalCount: number;
  readonly selectedActorId: string | null;
  readonly nearActorId: string | null;
  readonly interactionMode: WorldInteractionMode;
  readonly inspectedObjectiveId: string | null;
  /** 좌측 제독 지휘실(`WorldPanelModal`) 내 헤더 `활동` 토글 슬라이드 열림 여부. */
  readonly admiralActivityOpen: boolean;
  /** 제독 지휘실에서 위임 사령관·목표로 드릴다운했을 때 `← 제독 지휘실로 돌아가기` 서브바 표시 여부. */
  readonly admiralReturnAvailable: boolean;
  /** 내 캐릭터(`playerRig`)에서 대상 사령관 마을로 발사할 위임 빛줄기 신호. */
  readonly admiralDelegationBeam: WorldAdmiralDelegationBeamSignal | null;
  /** 대화 서랍(사령관·지휘관·단체방) 열림/전환/재선택마다 증가하는 입력 포커스 시퀀스. */
  readonly drawerFocusSeq: number;
  readonly sidebarFocusRequest: WorldSidebarFocusRequest | null;
  readonly selectedDistrictId: string | null;
  readonly hoveredDistrictId: string | null;
  /** 현재 3D 하늘 아크 연결선을 표시 중인 공유 극장 `theaterId` (비활성 시 `null`). */
  readonly sharedTheaterArcId: string | null;
  readonly districtContextMenu: WorldDistrictContextMenu | null;
  readonly companionActorIds: readonly string[];
  readonly emoteWheelOpen: boolean;
  readonly skyQuickMenu: WorldSkyQuickMenu | null;
  readonly photoSnapshotPreview: WorldPhotoSnapshotPreview | null;
  readonly pendingChatMention: {
    readonly nonce: number;
    readonly actorId: string;
    readonly actorIds?: readonly string[] | undefined;
    readonly prefillText?: string | undefined;
    readonly appendDraft?: boolean | undefined;
  } | null;
  readonly toolsMenuOpen: boolean;
  readonly weatherPopoverOpen: boolean;
  readonly debugPopoverOpen: boolean;
  readonly currentZone: WorldCurrentZoneInfo | null;
  readonly questBoardOpen: boolean;
  readonly questBoardInitialTab: WorldQuestBoardTab | null;
  readonly questBoardInitialCommodoreId: string | null;
  readonly questBoardInitialSection: WorldTrophyHallSection | null;
  /** 콘솔 목표 상세에서 월드로 복귀한 직후 초점을 되돌릴 열기 버튼 식별자. */
  readonly pendingDetailReturnFocus: WorldDetailReturnFocus | null;
  readonly warRoomOpen: boolean;
  readonly admiralCustomizerOpen: boolean;
  readonly admiralCustomizerTab: "self" | "gifts";
  readonly admiralCustomizerFocusCommodoreId: string | null;
  readonly gazetteOpen: boolean;
  readonly stampBookOpen: boolean;
  readonly mailboxOpen: boolean;
  readonly roundtableOpen: boolean;
  readonly activeRoundtableTaskforceId: string | null;
  readonly standupOpen: boolean;
  readonly standupFocusedCommodoreId: string | null;
  readonly focusTimerOpen: boolean;
  readonly focusTodaySessions: number;
  readonly unlockedStamps: readonly WorldStampId[];
  readonly cinemaMode: boolean;
  readonly cinemaPaused: boolean;
  readonly cinemaActiveOnly: boolean;
  readonly cinemaActiveCount: number;
  readonly cinemaPickerOpen: boolean;
  readonly cinemaSpotlight: string;
  readonly cinemaSpotlightActorId: string | null;
  readonly cinemaSpotlightIndex: number;
  readonly cinemaSpotlightTotal: number;
  readonly cinemaStops: readonly WorldCinemaStopItem[];
  readonly bgmEnabled: boolean;
  readonly commodoreGifts: Readonly<Record<string, WorldAdmiralHat>>;
  readonly chatActive: boolean;
  readonly ambientChatCollapsed: boolean;
  readonly minimapCollapsed: boolean;
  readonly minimapMode: WorldMinimapMode;
  readonly photoMode: boolean;
  readonly photoFov: number;
  readonly sittingAtCampfire: boolean;
  readonly weatherMode: WorldWeatherMode;
  readonly admiralStyle: WorldAdmiralStyle;
  readonly villageBiomes: Readonly<Record<string, WorldVillageBiome>>;
  readonly villageLandmarks: Readonly<Record<string, WorldVillageLandmark>>;
  readonly villageEmblems: Readonly<Record<string, WorldVillageEmblem>>;
  readonly districtStyles: Readonly<Record<string, 0 | 1 | 2>>;
  readonly operationFlag: WorldOperationFlag | null;
  readonly districtNotes: Readonly<Record<string, string>>;
  readonly rallyNonce: number;
  readonly skyLanternNonce: number;
  readonly playerEmoteCommand: { readonly nonce: number; readonly emote: WorldPlayerEmote } | null;
  readonly overviewMode: boolean;
  readonly auroraEnabled: boolean;
  readonly fishingPhase: WorldFishingPhase;
  readonly lastFishCatch: WorldFishCatchRecord | null;
  readonly caughtFishCounts: Readonly<Record<string, number>>;
  readonly releasedFishIds: readonly string[];
  readonly mailboxReadKeys: readonly string[];
  readonly pinnedDestinations: readonly string[];
  readonly soundMuted: boolean;
  readonly graphicsQuality: WorldGraphicsQuality;
  readonly displayScale: WorldDisplayScale;
  readonly displayContrast: WorldDisplayContrast;
  readonly timeMode: WorldTimeMode;
  readonly cameraMode: WorldCameraMode;
  readonly choreography: WorldChoreographyCommand | null;
  readonly emoteCommand: { readonly nonce: number; readonly actorId: string; readonly emote: WorldActorEmote } | null;
  readonly approachRequest: { readonly nonce: number; readonly actorId: string } | null;
  readonly teleportRequest: {
    readonly nonce: number;
    readonly x: number;
    readonly z: number;
    readonly lookAtX?: number | undefined;
    readonly lookAtZ?: number | undefined;
    readonly exactLanding?: boolean | undefined;
  } | null;
  readonly localSpeeches: Readonly<Record<string, { readonly text: string; readonly nonce: number }>>;
}

export const DEFAULT_PHOTO_FOV = 44;
export const MIN_PHOTO_FOV = 24;
export const MAX_PHOTO_FOV = 75;

const CLOSED_HUD_POPOVERS = {
  toolsMenuOpen: false,
  weatherPopoverOpen: false,
  debugPopoverOpen: false,
} as const;

const EMPTY_CINEMA_STOPS: readonly WorldCinemaStopItem[] = [];

const CINEMA_RESET = {
  cinemaMode: false,
  cinemaPaused: false,
  cinemaActiveOnly: false,
  cinemaActiveCount: 0,
  cinemaPickerOpen: false,
  cinemaSpotlight: "",
  cinemaSpotlightActorId: null,
  cinemaSpotlightIndex: 0,
  cinemaSpotlightTotal: 0,
  cinemaStops: EMPTY_CINEMA_STOPS,
} as const;

const STANDUP_RESET = {
  standupOpen: false,
  standupFocusedCommodoreId: null,
} as const;

const ROUNDTABLE_MEETING_RESET = {
  activeRoundtableTaskforceId: null,
} as const;

const ENTRY_RESET = {
  entryStage: "idle" as WorldEntryStage,
  entryProgress: 0,
  entryCompletedCount: 0,
  entryTotalCount: 0,
} as const;

function readDeviceWorldPrefs(store: KeyValueStore | null): DeviceWorldPrefs {
  return {
    soundMuted: readInitialSoundMuted(store),
    bgmEnabled: readInitialBgmEnabled(store),
    auroraEnabled: readInitialAuroraEnabled(store),
    ambientChatCollapsed: readInitialAmbientChatCollapsed(store),
    minimapCollapsed: readInitialMinimapCollapsed(store),
    graphicsQuality: readInitialGraphicsQuality(store),
    displayScale: readInitialDisplayScale(store),
    displayContrast: readInitialDisplayContrast(store),
  };
}

function ensureDevicePrefsHydrated(): DeviceWorldPrefs {
  const currentStorage = getOptionalScreenStorage();
  if (hydratedDeviceStorage !== currentStorage) {
    hydratedDeviceStorage = currentStorage;
    devicePrefs = readDeviceWorldPrefs(currentStorage?.device ?? null);
    devicePrefsRevision += 1;
  }
  return devicePrefs;
}

function createInitialWorldState(server: ServerStore | null, prefs: DeviceWorldPrefs): WorldStoreSnapshot {
  const serverStore = readServerStorage(server);
  return {
    lifecycle: "closed",
    resumeDive: false,
    ...ENTRY_RESET,
    selectedActorId: null,
    nearActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    admiralDelegationBeam: null,
    drawerFocusSeq: 0,
    sidebarFocusRequest: null,
    selectedDistrictId: null,
    hoveredDistrictId: null,
    sharedTheaterArcId: null,
    districtContextMenu: null,
    companionActorIds: [],
    emoteWheelOpen: false,
    skyQuickMenu: null,
    photoSnapshotPreview: null,
    pendingChatMention: null,
    ...CLOSED_HUD_POPOVERS,
    currentZone: null,
    questBoardOpen: false,
    questBoardInitialTab: null,
    questBoardInitialCommodoreId: null,
    questBoardInitialSection: null,
    pendingDetailReturnFocus: null,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    admiralCustomizerTab: "self",
    admiralCustomizerFocusCommodoreId: null,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    focusTimerOpen: false,
    focusTodaySessions: readInitialFocusTodaySessions(serverStore),
    unlockedStamps: readInitialUnlockedStamps(serverStore),
    ...CINEMA_RESET,
    bgmEnabled: prefs.bgmEnabled,
    commodoreGifts: readInitialCommodoreGifts(serverStore),
    chatActive: false,
    ambientChatCollapsed: prefs.ambientChatCollapsed,
    minimapCollapsed: prefs.minimapCollapsed,
    minimapMode: prefs.minimapCollapsed ? "collapsed" : "compact",
    photoMode: false,
    photoFov: DEFAULT_PHOTO_FOV,
    sittingAtCampfire: false,
    weatherMode: DEFAULT_WORLD_WEATHER_MODE,
    admiralStyle: readAdmiralStyle(),
    villageBiomes: readInitialVillageBiomes(serverStore),
    villageLandmarks: readInitialVillageLandmarks(serverStore),
    villageEmblems: readInitialVillageEmblems(serverStore),
    districtStyles: readInitialDistrictStyles(serverStore),
    operationFlag: readInitialOperationFlag(serverStore),
    districtNotes: readInitialDistrictNotes(serverStore),
    rallyNonce: 0,
    skyLanternNonce: 0,
    playerEmoteCommand: null,
    overviewMode: false,
    auroraEnabled: prefs.auroraEnabled,
    fishingPhase: "idle",
    lastFishCatch: null,
    caughtFishCounts: readInitialCaughtFishCounts(serverStore),
    releasedFishIds: readInitialReleasedFishIds(serverStore),
    mailboxReadKeys: readInitialMailboxReadKeys(serverStore),
    pinnedDestinations: readInitialPinnedDestinations(serverStore),
    soundMuted: prefs.soundMuted,
    graphicsQuality: prefs.graphicsQuality,
    displayScale: prefs.displayScale,
    displayContrast: prefs.displayContrast,
    timeMode: "day",
    cameraMode: "follow",
    choreography: null,
    emoteCommand: null,
    approachRequest: null,
    teleportRequest: null,
    localSpeeches: {},
  };
}

export type WorldWarRoomViewMode = "villages" | "districts";
export type WorldWarRoomDistrictScope = "all" | "shared" | "dirty";
export type WorldWarRoomCommodoreFilter = "all" | "approval" | "error" | "attention" | "working";
export type WorldWarRoomSortMode = "tier" | "activity";

/** 더 월드 체류 중 함대 통합 상황실을 닫았다 다시 열 때 복원하는 선택 조건·스크롤·보던 행 상태. */
export interface WorldWarRoomViewState {
  readonly viewMode: WorldWarRoomViewMode;
  readonly districtScope: WorldWarRoomDistrictScope;
  readonly atlasQuery: string;
  readonly commodoreQuery: string;
  readonly commodoreStatusFilter: WorldWarRoomCommodoreFilter;
  readonly sortMode: WorldWarRoomSortMode;
  readonly villageScrollTop: number;
  readonly districtScrollTop: number;
  readonly focusedCommodoreId: string | null;
  readonly focusedCommodoreOffset: number | null;
  readonly focusedTheaterId: string | null;
  readonly focusedTheaterOffset: number | null;
}

export const DEFAULT_WAR_ROOM_VIEW_STATE: WorldWarRoomViewState = {
  viewMode: "villages",
  districtScope: "all",
  atlasQuery: "",
  commodoreQuery: "",
  commodoreStatusFilter: "all",
  sortMode: "activity",
  villageScrollTop: 0,
  districtScrollTop: 0,
  focusedCommodoreId: null,
  focusedCommodoreOffset: null,
  focusedTheaterId: null,
  focusedTheaterOffset: null,
};

interface WorldBucket {
  state: WorldStoreSnapshot;
  warRoomViewState: WorldWarRoomViewState;
  transitionTimer: ReturnType<typeof setTimeout> | null;
  nonceCounter: number;
  devicePrefsRevision: number;
  weatherLoaded: boolean;
  weatherPersisted: boolean;
  weatherMutationSeq: number;
  weatherMigrationAttempted: boolean;
  weatherLoadPromise: Promise<WorldWeatherMode | null> | null;
  readonly migratedGiftCommodoreIds: Set<string>;
  readonly syncCleanups: (() => void)[];
  readonly listeners: Set<() => void>;
  disposed: boolean;
}

function clearBucketTransitionTimer(bucket: WorldBucket): void {
  if (bucket.transitionTimer !== null) {
    clearTimeout(bucket.transitionTimer);
    bucket.transitionTimer = null;
  }
}

const COMMODORE_EVENT_CHANNEL = "commodore";

function applyCommodoreGiftToBucket(
  server: ServerStore,
  bucket: WorldBucket,
  commodoreId: string,
  giftHat: WorldAdmiralHat | null | undefined,
): void {
  if (bucket.disposed || !commodoreId || giftHat === undefined) return;
  const normalized = isWorldAdmiralHat(giftHat) ? giftHat : null;
  const current = bucket.state.commodoreGifts[commodoreId] ?? null;
  if (current === normalized) return;
  const next: Record<string, WorldAdmiralHat> = { ...bucket.state.commodoreGifts };
  if (normalized === null) {
    delete next[commodoreId];
  } else {
    next[commodoreId] = normalized;
  }
  bucket.state = { ...bucket.state, commodoreGifts: next };
  persistCommodoreGifts(next, server);
  emitBucket(bucket, server);
}

async function persistWeatherModeToServer(
  server: ServerStore,
  bucket: WorldBucket,
  mode: WorldWeatherMode,
  ifUnset?: boolean,
): Promise<TheWorldStateResponse | null> {
  if (bucket.disposed || !server.isOpen() || server.isReadOnly()) return null;
  try {
    const res = await server.request(THE_WORLD_STATE_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(ifUnset ? { weatherMode: mode, ifUnset: true } : { weatherMode: mode }),
    });
    if (!res.ok || bucket.disposed) return null;
    const data = await res.json() as TheWorldStateResponse;
    bucket.weatherPersisted = data?.persisted === true;
    bucket.weatherLoaded = true;
    return data;
  } catch {
    return null;
  }
}

async function persistCommodoreGiftToServer(
  server: ServerStore,
  bucket: WorldBucket,
  commodoreId: string,
  giftHat: WorldAdmiralHat | null,
  ifUnset?: boolean,
): Promise<void> {
  if (bucket.disposed || !commodoreId || !server.isOpen() || server.isReadOnly()) return;
  if (giftHat !== null && !isWorldAdmiralHat(giftHat)) return;
  try {
    const res = await server.request(COMMODORE_ROUTES.world, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(
        ifUnset
          ? { commodoreId, giftHat, ifUnset: true }
          : { commodoreId, giftHat },
      ),
    });
    if (!res.ok || bucket.disposed) return;
    const data = await res.json() as CommodoreTheaterResponse;
    if (data?.commodore?.world && "giftHat" in data.commodore.world) {
      applyCommodoreGiftToBucket(server, bucket, commodoreId, data.commodore.world.giftHat ?? null);
    }
  } catch {
    // 네트워크·읽기 전용·404 환경에서는 로컬 상태를 유지한다.
  }
}

async function loadWorldServerState(
  server: ServerStore,
  bucket: WorldBucket,
  options?: { readonly force?: boolean },
): Promise<WorldWeatherMode | null> {
  if (bucket.disposed || !server.isOpen()) return null;
  if (bucket.weatherLoadPromise && !options?.force) return bucket.weatherLoadPromise;
  const seqBefore = bucket.weatherMutationSeq;
  let promise: Promise<WorldWeatherMode | null> | null = null;
  promise = (async (): Promise<WorldWeatherMode | null> => {
    try {
      const res = await server.request(THE_WORLD_STATE_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!res.ok || bucket.disposed) return null;
      const data = await res.json() as TheWorldStateResponse;
      if (bucket.disposed) return null;
      const serverWeather = sanitizeWorldWeatherMode(data?.state?.weatherMode, DEFAULT_WORLD_WEATHER_MODE);
      const persisted = data?.persisted === true;

      if (persisted) {
        clearLegacyWeatherMode();
        bucket.weatherPersisted = true;
        bucket.weatherLoaded = true;
        if (seqBefore === bucket.weatherMutationSeq && bucket.state.weatherMode !== serverWeather) {
          bucket.state = { ...bucket.state, weatherMode: serverWeather };
          emitBucket(bucket, server);
        }
        return serverWeather;
      }

      const legacyWeather = readLegacyWeatherModeRaw();
      if (
        legacyWeather !== null
        && isTheWorldExperimentEnabled()
        && !bucket.weatherMigrationAttempted
        && !server.isReadOnly()
      ) {
        bucket.weatherMigrationAttempted = true;
        if (seqBefore === bucket.weatherMutationSeq) {
          const saved = await persistWeatherModeToServer(server, bucket, legacyWeather, true);
          if (bucket.disposed) return null;
          if (saved) {
            clearLegacyWeatherMode();
            const finalWeather = sanitizeWorldWeatherMode(saved.state?.weatherMode, legacyWeather);
            bucket.weatherPersisted = saved.persisted === true;
            bucket.weatherLoaded = true;
            if (seqBefore === bucket.weatherMutationSeq && bucket.state.weatherMode !== finalWeather) {
              bucket.state = { ...bucket.state, weatherMode: finalWeather };
              emitBucket(bucket, server);
            }
            return finalWeather;
          }
        }
      }

      bucket.weatherPersisted = false;
      bucket.weatherLoaded = true;
      if (seqBefore === bucket.weatherMutationSeq && bucket.state.weatherMode !== serverWeather) {
        bucket.state = { ...bucket.state, weatherMode: serverWeather };
        emitBucket(bucket, server);
      }
      return serverWeather;
    } catch {
      return null;
    } finally {
      if (bucket.weatherLoadPromise === promise) {
        bucket.weatherLoadPromise = null;
      }
    }
  })();
  bucket.weatherLoadPromise = promise;
  return promise;
}

function syncCommodoreGiftsFromServerList(server: ServerStore, bucket: WorldBucket): void {
  if (bucket.disposed || !commodoreListLoaded(server)) return;
  const rows = readCommodoreList(server);
  const legacyGifts = readInitialCommodoreGifts(server.storage);
  const nextGifts: Record<string, WorldAdmiralHat> = { ...bucket.state.commodoreGifts };
  let changed = false;

  for (const row of rows) {
    const serverGift = row.world?.giftHat;
    if (serverGift !== undefined) {
      if (isWorldAdmiralHat(serverGift)) {
        if (nextGifts[row.commodoreId] !== serverGift) {
          nextGifts[row.commodoreId] = serverGift;
          changed = true;
        }
      } else if (row.commodoreId in nextGifts) {
        delete nextGifts[row.commodoreId];
        changed = true;
      }
      continue;
    }
    const legacyHat = legacyGifts[row.commodoreId];
    if (
      legacyHat
      && isWorldAdmiralHat(legacyHat)
      && !bucket.migratedGiftCommodoreIds.has(row.commodoreId)
      && server.isOpen()
      && !server.isReadOnly()
    ) {
      bucket.migratedGiftCommodoreIds.add(row.commodoreId);
      void persistCommodoreGiftToServer(server, bucket, row.commodoreId, legacyHat, true);
    }
  }

  if (changed) {
    bucket.state = { ...bucket.state, commodoreGifts: nextGifts };
    persistCommodoreGifts(nextGifts, server);
    emitBucket(bucket, server);
  }
}

function attachWorldBucketSync(server: ServerStore, bucket: WorldBucket): void {
  try {
    bucket.syncCleanups.push(
      subscribeServerConsoleChannel(server, THE_WORLD_CHANNEL, (payload) => {
        if (bucket.disposed || !payload || typeof payload !== "object") return;
        const event = payload as TheWorldEvent;
        if (event.op !== "state") return;
        bucket.weatherMutationSeq += 1;
        const nextWeather = sanitizeWorldWeatherMode(event.state?.weatherMode, DEFAULT_WORLD_WEATHER_MODE);
        if (event.persisted) clearLegacyWeatherMode();
        bucket.weatherLoaded = true;
        bucket.weatherPersisted = event.persisted === true;
        if (bucket.state.weatherMode !== nextWeather) {
          bucket.state = { ...bucket.state, weatherMode: nextWeather };
          emitBucket(bucket, server);
        }
      }),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  try {
    bucket.syncCleanups.push(
      subscribeServerConsoleChannel(server, COMMODORE_EVENT_CHANNEL, (payload) => {
        if (bucket.disposed || !payload || typeof payload !== "object") return;
        const event = payload as CommodoreEvent;
        if (event.op !== "state" || !event.commodoreId) return;
        if (event.state?.world && "giftHat" in event.state.world) {
          applyCommodoreGiftToBucket(server, bucket, event.commodoreId, event.state.world.giftHat ?? null);
        }
      }),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  try {
    bucket.syncCleanups.push(
      subscribeServerConsoleReconnect(server, () => {
        if (!bucket.disposed) void loadWorldServerState(server, bucket, { force: true });
      }),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  try {
    bucket.syncCleanups.push(
      subscribeCommodoreList(() => {
        syncCommodoreGiftsFromServerList(server, bucket);
      }),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  try {
    bucket.syncCleanups.push(
      subscribeGlobalSettings(() => {
        if (
          !bucket.disposed
          && !bucket.weatherPersisted
          && !bucket.weatherMigrationAttempted
          && isTheWorldExperimentEnabled()
          && readLegacyWeatherModeRaw() !== null
        ) {
          void loadWorldServerState(server, bucket, { force: true });
        }
      }),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  try {
    bucket.syncCleanups.push(
      server.subscribeStatus((status) => {
        if (status === "open" && !bucket.disposed && !bucket.weatherLoaded) {
          void loadWorldServerState(server, bucket);
        }
      }),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  if (server.isOpen()) {
    void loadWorldServerState(server, bucket);
  }
  syncCommodoreGiftsFromServerList(server, bucket);
}

function createWorldBucket(server: ServerStore | null): WorldBucket {
  const prefs = ensureDevicePrefsHydrated();
  const bucket: WorldBucket = {
    state: createInitialWorldState(server, prefs),
    warRoomViewState: DEFAULT_WAR_ROOM_VIEW_STATE,
    transitionTimer: null,
    nonceCounter: 1,
    devicePrefsRevision,
    weatherLoaded: false,
    weatherPersisted: false,
    weatherMutationSeq: 0,
    weatherMigrationAttempted: false,
    weatherLoadPromise: null,
    migratedGiftCommodoreIds: new Set(),
    syncCleanups: [],
    listeners: new Set(),
    disposed: false,
  };
  liveWorldBuckets.set(bucket, server);
  if (server) attachWorldBucketSync(server, bucket);
  return bucket;
}

function disposeWorldBucket(bucket: WorldBucket): void {
  liveWorldBuckets.delete(bucket);
  bucket.disposed = true;
  clearBucketTransitionTimer(bucket);
  for (const cleanup of bucket.syncCleanups) {
    try {
      cleanup();
    } catch {
      // ignore cleanup errors on dispose
    }
  }
  bucket.syncCleanups.length = 0;
  bucket.listeners.clear();
}

function syncDevicePrefsIntoBucket(bucket: WorldBucket): void {
  const prefs = ensureDevicePrefsHydrated();
  const sharedAdmiralStyle = readAdmiralStyle();
  const styleChanged = !areAdmiralStylesEqual(bucket.state.admiralStyle, sharedAdmiralStyle);
  if (bucket.devicePrefsRevision === devicePrefsRevision && !styleChanged) return;
  bucket.devicePrefsRevision = devicePrefsRevision;
  const s = bucket.state;
  if (
    !styleChanged
    && s.soundMuted === prefs.soundMuted
    && s.bgmEnabled === prefs.bgmEnabled
    && s.auroraEnabled === prefs.auroraEnabled
    && s.ambientChatCollapsed === prefs.ambientChatCollapsed
    && s.minimapCollapsed === prefs.minimapCollapsed
    && s.graphicsQuality === prefs.graphicsQuality
    && s.displayScale === prefs.displayScale
    && s.displayContrast === prefs.displayContrast
  ) {
    return;
  }
  bucket.state = {
    ...s,
    soundMuted: prefs.soundMuted,
    bgmEnabled: prefs.bgmEnabled,
    admiralStyle: sharedAdmiralStyle,
    auroraEnabled: prefs.auroraEnabled,
    ambientChatCollapsed: prefs.ambientChatCollapsed,
    minimapCollapsed: prefs.minimapCollapsed,
    minimapMode: prefs.minimapCollapsed
      ? "collapsed"
      : s.minimapMode === "expanded"
        ? "expanded"
        : "compact",
    graphicsQuality: prefs.graphicsQuality,
    displayScale: prefs.displayScale,
    displayContrast: prefs.displayContrast,
  };
}

type WorldForegroundExitListener = (server: ServerStore | null) => void;
const activeListeners = new Set<() => void>();
const foregroundExitListeners = new Set<WorldForegroundExitListener>();
const retainedServerBuckets = new WeakMap<ServerStore, WorldBucket>();
const liveWorldBuckets = new Map<WorldBucket, ServerStore | null>();
let unboundBucket: WorldBucket | null = null;
let lastNotifiedServer: ServerStore | null | undefined = undefined;
let consoleWatcherInstalled = false;

function ensureConsoleSwitchWatcher(): void {
  if (consoleWatcherInstalled) return;
  consoleWatcherInstalled = true;
  try {
    subscribeConsoleStore(() => {
      const active = getActiveServer();
      if (active !== lastNotifiedServer) {
        notifyWorldStoreActiveServerChanged();
      }
    });
  } catch {
    /* partial mock of integration/store in isolated tests */
  }
  try {
    subscribeAdmiral(() => {
      const nextStyle = readAdmiralStyle();
      for (const [bucket, server] of [...liveWorldBuckets.entries()]) {
        if (bucket.disposed) continue;
        if (areAdmiralStylesEqual(bucket.state.admiralStyle, nextStyle)) continue;
        bucket.state = { ...bucket.state, admiralStyle: nextStyle };
        emitBucket(bucket, server);
      }
    });
  } catch {
    /* partial mock in isolated tests */
  }
}

function resolveBucket(target?: ServerStore | null): { readonly bucket: WorldBucket; readonly server: ServerStore | null } {
  ensureConsoleSwitchWatcher();
  const server = target === undefined ? getActiveServer() : target;
  if (!server) {
    if (!unboundBucket) unboundBucket = createWorldBucket(null);
    syncDevicePrefsIntoBucket(unboundBucket);
    return { bucket: unboundBucket, server: null };
  }
  const bucket = server.retain(
    THE_WORLD_RETAIN_KEY,
    () => {
      const created = createWorldBucket(server);
      retainedServerBuckets.set(server, created);
      return created;
    },
    (disposing) => {
      retainedServerBuckets.delete(server);
      disposeWorldBucket(disposing);
    },
  );
  retainedServerBuckets.set(server, bucket);
  syncDevicePrefsIntoBucket(bucket);
  return { bucket, server };
}

function emitBucket(bucket: WorldBucket, server: ServerStore | null): void {
  if (bucket.disposed) return;
  const isActive = server === getActiveServer();
  if (isActive) lastNotifiedServer = server;
  const notified = new Set<() => void>();
  for (const listener of [...bucket.listeners]) {
    notified.add(listener);
    listener();
  }
  if (isActive) {
    for (const listener of [...activeListeners]) {
      if (!notified.has(listener)) listener();
    }
  }
}

/** 활성 서버 전환 시 더 월드 구독자를 깨워 새 서버의 보존 상태와 현재 기기 선호를 즉시 읽게 한다. */
export function notifyWorldStoreActiveServerChanged(): void {
  const previousServer = lastNotifiedServer;
  const nextServer = getActiveServer();
  if (previousServer && previousServer !== nextServer) {
    const prevBucket = retainedServerBuckets.get(previousServer);
    if (prevBucket && !prevBucket.disposed && prevBucket.state.lifecycle === "suspended") {
      clearBucketTransitionTimer(prevBucket);
      prevBucket.state = {
        ...prevBucket.state,
        ...CLOSED_HUD_POPOVERS,
        ...ENTRY_RESET,
        lifecycle: "closed",
        resumeDive: false,
      };
    }
  }
  lastNotifiedServer = nextServer;
  resolveBucket();
  for (const listener of [...activeListeners]) listener();
}

const storeRef = {
  get state(): WorldStoreSnapshot {
    return resolveBucket().bucket.state;
  },
  set state(next: WorldStoreSnapshot) {
    resolveBucket().bucket.state = next;
  },
};

function emit(): void {
  const { bucket, server } = resolveBucket();
  emitBucket(bucket, server);
}

function nextNonce(): number {
  const { bucket } = resolveBucket();
  bucket.nonceCounter += 1;
  return bucket.nonceCounter;
}

export function getWorldStoreSnapshot(server?: ServerStore | null): WorldStoreSnapshot {
  return resolveBucket(server).bucket.state;
}

export function subscribeWorldStore(listener: () => void): () => void {
  ensureConsoleSwitchWatcher();
  activeListeners.add(listener);
  return () => {
    activeListeners.delete(listener);
  };
}

function subscribeServerBucket(contextServer: ServerStore | null, listener: () => void): () => void {
  ensureConsoleSwitchWatcher();
  activeListeners.add(listener);
  const bucket = contextServer ? resolveBucket(contextServer).bucket : null;
  bucket?.listeners.add(listener);
  return () => {
    activeListeners.delete(listener);
    bucket?.listeners.delete(listener);
  };
}

function useWorldSelector<T>(select: (snap: WorldStoreSnapshot) => T): T {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => select(resolveBucket(contextServer ?? undefined).bucket.state), [contextServer, select]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const selectSnapshot = (snap: WorldStoreSnapshot): WorldStoreSnapshot => snap;
const selectWorldLifecycle = (snap: WorldStoreSnapshot): WorldLifecycleState => snap.lifecycle;
const selectWorldLoaded = (snap: WorldStoreSnapshot): boolean => isWorldLoadedLifecycle(snap.lifecycle);
const selectWorldForeground = (snap: WorldStoreSnapshot): boolean => isWorldForegroundLifecycle(snap.lifecycle);
const selectVillageBiomes = (snap: WorldStoreSnapshot): Readonly<Record<string, WorldVillageBiome>> => snap.villageBiomes;
const selectVillageLandmarks = (snap: WorldStoreSnapshot): Readonly<Record<string, WorldVillageLandmark>> => snap.villageLandmarks;
const selectVillageEmblems = (snap: WorldStoreSnapshot): Readonly<Record<string, WorldVillageEmblem>> => snap.villageEmblems;
const selectDistrictStyles = (snap: WorldStoreSnapshot): Readonly<Record<string, 0 | 1 | 2>> => snap.districtStyles;
const selectCommodoreGifts = (snap: WorldStoreSnapshot): Readonly<Record<string, WorldAdmiralHat>> => snap.commodoreGifts;
const selectWeatherMode = (snap: WorldStoreSnapshot): WorldWeatherMode => snap.weatherMode;
const selectReleasedFishIds = (snap: WorldStoreSnapshot): readonly string[] => snap.releasedFishIds;
const selectAmbientChatCollapsed = (snap: WorldStoreSnapshot): boolean => snap.ambientChatCollapsed;
const selectMailboxReadKeys = (snap: WorldStoreSnapshot): readonly string[] => snap.mailboxReadKeys;
const selectPinnedDestinations = (snap: WorldStoreSnapshot): readonly string[] => snap.pinnedDestinations;
const selectOperationFlag = (snap: WorldStoreSnapshot): WorldOperationFlag | null => snap.operationFlag;
const selectCurrentZone = (snap: WorldStoreSnapshot): WorldCurrentZoneInfo | null => snap.currentZone;

export function useWorldStore(): WorldStoreSnapshot {
  return useWorldSelector(selectSnapshot);
}

export function useWorldWeatherMode(targetServer?: ServerStore | null): WorldWeatherMode {
  const contextServer = useOptionalActiveServerStore();
  const resolved = targetServer === undefined ? contextServer : targetServer;
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(resolved, listener), [resolved]);
  const getSnapshot = useCallback(
    () => selectWeatherMode(resolveBucket(resolved ?? undefined).bucket.state),
    [resolved],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 콘솔 사령관 아바타용 방향 1 실효 모자(`선물 모자 > 날씨 산타 > 기본 외형`) 구독 훅.
 * 활성(또는 지정) 서버의 `commodore.world?.giftHat` + 공유 `weatherMode`를 읽어 실시간 반영한다.
 */
export function useCommodoreEffectiveHat(
  commodoreId: string | null | undefined,
  targetServer?: ServerStore | null,
): EffectiveCommodoreHat {
  const contextServer = useOptionalActiveServerStore();
  const resolved = targetServer === undefined ? contextServer : targetServer;
  const weatherMode = useWorldWeatherMode(resolved);
  const subscribeGifts = useCallback((listener: () => void) => subscribeServerBucket(resolved, listener), [resolved]);
  const getGiftsSnapshot = useCallback(
    () => selectCommodoreGifts(resolveBucket(resolved ?? undefined).bucket.state),
    [resolved],
  );
  const gifts = useSyncExternalStore(subscribeGifts, getGiftsSnapshot, getGiftsSnapshot);
  const commodores = useCommodoreList();
  if (!commodoreId) return null;
  const isActiveTarget = targetServer === undefined || targetServer === contextServer;
  const listRow = isActiveTarget
    ? commodores.find((row) => row.commodoreId === commodoreId)
    : readCommodoreList(resolved).find((row) => row.commodoreId === commodoreId);
  const giftHat = listRow?.world?.giftHat !== undefined
    ? listRow.world.giftHat
    : (gifts[commodoreId] ?? null);
  return resolveEffectiveCommodoreHat(giftHat, weatherMode);
}

export function useWorldLifecycle(): WorldLifecycleState {
  return useWorldSelector(selectWorldLifecycle);
}

export function useWorldLoaded(): boolean {
  return useWorldSelector(selectWorldLoaded);
}

export function useWorldForeground(): boolean {
  return useWorldSelector(selectWorldForeground);
}

export function useWorldActive(): boolean {
  return useWorldSelector(selectWorldForeground);
}

export function useWorldServerKey(): string {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => (contextServer ?? getActiveServer())?.id ?? "", [contextServer]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useVillageBiomes(): Readonly<Record<string, WorldVillageBiome>> {
  return useWorldSelector(selectVillageBiomes);
}

export function useVillageLandmarks(): Readonly<Record<string, WorldVillageLandmark>> {
  return useWorldSelector(selectVillageLandmarks);
}

export function useVillageEmblems(): Readonly<Record<string, WorldVillageEmblem>> {
  return useWorldSelector(selectVillageEmblems);
}

export function useDistrictStyles(): Readonly<Record<string, 0 | 1 | 2>> {
  return useWorldSelector(selectDistrictStyles);
}

export function useCommodoreGifts(): Readonly<Record<string, WorldAdmiralHat>> {
  return useWorldSelector(selectCommodoreGifts);
}

export function useReleasedFishIds(): readonly string[] {
  return useWorldSelector(selectReleasedFishIds);
}

export function useAmbientChatCollapsed(): boolean {
  return useWorldSelector(selectAmbientChatCollapsed);
}

export function useMailboxReadKeys(): readonly string[] {
  return useWorldSelector(selectMailboxReadKeys);
}

export function usePinnedDestinations(): readonly string[] {
  return useWorldSelector(selectPinnedDestinations);
}

export function useOperationFlag(): WorldOperationFlag | null {
  return useWorldSelector(selectOperationFlag);
}

export function useCurrentZone(): WorldCurrentZoneInfo | null {
  return useWorldSelector(selectCurrentZone);
}

export function setCurrentZone(zone: WorldCurrentZoneInfo | null): void {
  const prev = storeRef.state.currentZone;
  if (
    prev === zone
    || (prev !== null
      && zone !== null
      && prev.id === zone.id
      && prev.label === zone.label
      && prev.subtitle === zone.subtitle
      && prev.tone === zone.tone)
  ) {
    return;
  }
  storeRef.state = { ...storeRef.state, currentZone: zone };
  emit();
}

export function hasOpenHudPopover(snap: WorldStoreSnapshot = storeRef.state): boolean {
  return snap.toolsMenuOpen || snap.weatherPopoverOpen || snap.debugPopoverOpen;
}

export function closeAllHudPopovers(): boolean {
  if (!hasOpenHudPopover(storeRef.state)) return false;
  storeRef.state = { ...storeRef.state, ...CLOSED_HUD_POPOVERS };
  emit();
  return true;
}

export function closeAllWorldModals(): void {
  const s = storeRef.state;
  if (
    !s.questBoardOpen
    && !s.warRoomOpen
    && !s.mailboxOpen
    && !s.gazetteOpen
    && !s.stampBookOpen
    && !s.admiralCustomizerOpen
    && !s.roundtableOpen
    && s.activeRoundtableTaskforceId === null
    && s.selectedActorId === null
    && s.interactionMode === "closed"
    && s.inspectedObjectiveId === null
    && s.selectedDistrictId === null
    && s.districtContextMenu === null
    && !s.emoteWheelOpen
    && s.skyQuickMenu === null
    && !s.chatActive
    && !s.cinemaMode
    && !s.photoMode
  ) {
    return;
  }
  storeRef.state = {
    ...s,
    questBoardOpen: false,
    warRoomOpen: false,
    mailboxOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    admiralCustomizerOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    chatActive: false,
    photoMode: false,
    ...CINEMA_RESET,
  };
  emit();
}

export function hasOpenWorldModal(s: WorldStoreSnapshot = storeRef.state): boolean {
  return (
    s.questBoardOpen
    || s.mailboxOpen
    || s.roundtableOpen
    || s.warRoomOpen
    || s.admiralCustomizerOpen
    || s.gazetteOpen
    || s.stampBookOpen
  );
}

export function setToolsMenuOpen(open: boolean): void {
  if (open && hasOpenWorldModal(storeRef.state)) {
    return;
  }
  if (
    storeRef.state.toolsMenuOpen === open
    && (
      !open
      || (
        !storeRef.state.weatherPopoverOpen
        && !storeRef.state.debugPopoverOpen
        && storeRef.state.minimapMode !== "expanded"
        && storeRef.state.selectedDistrictId === null
        && storeRef.state.districtContextMenu === null
      )
    )
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...(open ? CLOSED_HUD_POPOVERS : {}),
    ...(open && storeRef.state.minimapMode === "expanded" ? { minimapMode: "compact" as const, minimapCollapsed: false } : {}),
    ...(open ? { selectedDistrictId: null, districtContextMenu: null } : {}),
    toolsMenuOpen: open,
  };
  emit();
}

export function setWeatherPopoverOpen(open: boolean): void {
  if (open && hasOpenWorldModal(storeRef.state)) {
    return;
  }
  if (
    storeRef.state.weatherPopoverOpen === open
    && (
      !open
      || (
        !storeRef.state.toolsMenuOpen
        && !storeRef.state.debugPopoverOpen
        && storeRef.state.minimapMode !== "expanded"
        && storeRef.state.selectedDistrictId === null
        && storeRef.state.districtContextMenu === null
      )
    )
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...(open ? CLOSED_HUD_POPOVERS : {}),
    ...(open && storeRef.state.minimapMode === "expanded" ? { minimapMode: "compact" as const, minimapCollapsed: false } : {}),
    ...(open ? { selectedDistrictId: null, districtContextMenu: null } : {}),
    weatherPopoverOpen: open,
  };
  emit();
}

export function setDebugPopoverOpen(open: boolean): void {
  if (open && hasOpenWorldModal(storeRef.state)) {
    return;
  }
  if (
    storeRef.state.debugPopoverOpen === open
    && (
      !open
      || (
        !storeRef.state.toolsMenuOpen
        && !storeRef.state.weatherPopoverOpen
        && storeRef.state.minimapMode !== "expanded"
        && storeRef.state.selectedDistrictId === null
        && storeRef.state.districtContextMenu === null
      )
    )
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...(open ? CLOSED_HUD_POPOVERS : {}),
    ...(open && storeRef.state.minimapMode === "expanded" ? { minimapMode: "compact" as const, minimapCollapsed: false } : {}),
    ...(open ? { selectedDistrictId: null, districtContextMenu: null } : {}),
    debugPopoverOpen: open,
  };
  emit();
}

/**
 * 통합 Esc 스택 최상위 1겹 해제 계약.
 *
 * HUD 팝오버(`debug` → `weather` → `tools`) → 포토/시네마 → 불멍/이모트/퀵메뉴 →
 * 각종 모달 → 채팅 → NPC/구역 상호작용 → 별빛 비행 순으로 최상위 레이어 1개만 닫고 `true`를 반환한다.
 * 열려 있는 레이어가 없으면 `false`를 반환하며 더 월드 전체를 닫지 않는다.
 */
export function dismissTopOverlayLayer(): boolean {
  if (storeRef.state.debugPopoverOpen) {
    setDebugPopoverOpen(false);
    return true;
  }
  if (storeRef.state.weatherPopoverOpen) {
    setWeatherPopoverOpen(false);
    return true;
  }
  if (storeRef.state.toolsMenuOpen) {
    setToolsMenuOpen(false);
    return true;
  }
  if (storeRef.state.minimapMode === "expanded") {
    setMinimapMode("compact");
    return true;
  }
  if (storeRef.state.photoMode) {
    setPhotoMode(false);
    return true;
  }
  if (storeRef.state.cinemaPickerOpen) {
    setCinemaPickerOpen(false);
    return true;
  }
  if (storeRef.state.cinemaMode) {
    setCinemaMode(false);
    return true;
  }
  if (storeRef.state.sittingAtCampfire) {
    setSittingAtCampfire(false);
    return true;
  }
  if (storeRef.state.emoteWheelOpen) {
    setEmoteWheelOpen(false);
    return true;
  }
  if (storeRef.state.skyQuickMenu) {
    closeSkyQuickMenu();
    return true;
  }
  if (storeRef.state.districtContextMenu) {
    closeDistrictContextMenu();
    return true;
  }
  if (storeRef.state.mailboxOpen) {
    closeMailbox();
    return true;
  }
  if (storeRef.state.roundtableOpen) {
    closeRoundtable();
    return true;
  }
  if (storeRef.state.gazetteOpen) {
    closeGazette();
    return true;
  }
  if (storeRef.state.stampBookOpen) {
    setStampBookOpen(false);
    return true;
  }
  if (storeRef.state.warRoomOpen) {
    closeWarRoom();
    return true;
  }
  if (storeRef.state.admiralCustomizerOpen) {
    closeAdmiralCustomizer();
    return true;
  }
  if (storeRef.state.questBoardOpen) {
    closeQuestBoard();
    return true;
  }
  if (storeRef.state.chatActive) {
    deactivateChat();
    return true;
  }
  if (storeRef.state.activeRoundtableTaskforceId !== null) {
    closeRoundtableMeeting();
    return true;
  }
  if (storeRef.state.interactionMode !== "closed" || storeRef.state.selectedDistrictId !== null) {
    closeActorInteraction();
    return true;
  }
  if (storeRef.state.standupOpen) {
    closeStandup();
    return true;
  }
  if (storeRef.state.overviewMode) {
    setOverviewMode(false);
    return true;
  }
  if (storeRef.state.focusTimerOpen) {
    setFocusTimerOpen(false);
    return true;
  }
  return false;
}

export function enterTheWorld(options?: { readonly reducedMotion?: boolean; readonly initialActorId?: string | null }): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed || bucket.state.lifecycle === "open" || bucket.state.lifecycle === "diving") return;
  clearBucketTransitionTimer(bucket);
  const resumingFromSuspend = bucket.state.lifecycle === "suspended";
  const duration = options?.reducedMotion
    ? REDUCED_TRANSITION_MS
    : resumingFromSuspend
      ? RESUME_DIVE_DURATION_MS
      : DIVE_DURATION_MS;
  if (resumingFromSuspend) {
    // 백그라운드 상주 복귀: 3D 씬·카메라·월드 상태를 보존한 채 확대 없이 가장자리만 걷는다.
    bucket.state = {
      ...bucket.state,
      ...CLOSED_HUD_POPOVERS,
      lifecycle: "diving",
      resumeDive: true,
      entryStage: "revealing",
      entryProgress: 1,
      entryCompletedCount: 0,
      entryTotalCount: 0,
      emoteWheelOpen: false,
      skyQuickMenu: null,
      districtContextMenu: null,
    };
  } else {
    bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
    bucket.state = {
      ...bucket.state,
      lifecycle: "diving",
      resumeDive: false,
      entryStage: "loading_module",
      entryProgress: 0.04,
      entryCompletedCount: 0,
      entryTotalCount: 0,
      interactionMode: "closed",
      selectedActorId: null,
      selectedDistrictId: null,
      hoveredDistrictId: null,
      sharedTheaterArcId: null,
      districtContextMenu: null,
      companionActorIds: [],
      localSpeeches: {},
      emoteWheelOpen: false,
      skyQuickMenu: null,
      photoSnapshotPreview: null,
      pendingChatMention: null,
      ...CLOSED_HUD_POPOVERS,
      currentZone: null,
      questBoardOpen: false,
      questBoardInitialTab: null,
      questBoardInitialCommodoreId: null,
      questBoardInitialSection: null,
      warRoomOpen: false,
      admiralCustomizerOpen: false,
      admiralCustomizerTab: "self",
      admiralCustomizerFocusCommodoreId: null,
      gazetteOpen: false,
      stampBookOpen: false,
      mailboxOpen: false,
      roundtableOpen: false,
      ...ROUNDTABLE_MEETING_RESET,
      ...STANDUP_RESET,
      focusTimerOpen: false,
      ...CINEMA_RESET,
      chatActive: false,
      photoMode: false,
      photoFov: DEFAULT_PHOTO_FOV,
      sittingAtCampfire: false,
      overviewMode: false,
      fishingPhase: "idle",
      lastFishCatch: null,
    };
  }
  emitBucket(bucket, server);
  if (typeof window !== "undefined") {
    bucket.transitionTimer = setTimeout(() => {
      bucket.transitionTimer = null;
      if (bucket.disposed || bucket.state.lifecycle !== "diving") return;
      bucket.state = {
        ...bucket.state,
        lifecycle: "open",
        resumeDive: false,
        entryStage: "ready",
        entryProgress: 1,
      };
      emitBucket(bucket, server);
    }, duration);
  }
}

function notifyForegroundExit(server: ServerStore | null): void {
  for (const listener of [...foregroundExitListeners]) listener(server);
}

/** 더 월드가 포그라운드(`diving`/`open`/`escaping`)에서 콘솔(`suspended`/`closed`)로 전환될 때 1회 알린다. */
export function onWorldExitToConsole(listener: WorldForegroundExitListener): () => void {
  foregroundExitListeners.add(listener);
  return () => {
    foregroundExitListeners.delete(listener);
  };
}

/**
 * 최초 진입·월드 재우기 후 재진입의 실제 준비 단계와 진행률을 스토어에 기록한다.
 * 실제 마운트된 스테이지가 호출하면 고정 시간 자동 전환 대신 준비 완료 시점까지 대기한다.
 */
export function reportWorldEntryProgress(input: WorldEntryProgressInput): void {
  const { bucket, server } = resolveBucket();
  if (
    bucket.disposed
    || bucket.state.lifecycle !== "diving"
    || bucket.state.resumeDive
    || bucket.state.entryStage === "revealing"
  ) {
    return;
  }
  clearBucketTransitionTimer(bucket);
  if (typeof window !== "undefined") {
    bucket.transitionTimer = setTimeout(() => {
      bucket.transitionTimer = null;
      if (bucket.disposed || bucket.state.lifecycle !== "diving") return;
      bucket.state = {
        ...bucket.state,
        lifecycle: "open",
        resumeDive: false,
        entryStage: "ready",
        entryProgress: 1,
      };
      emitBucket(bucket, server);
    }, COLD_ENTRY_FAILSAFE_MS);
  }
  const clamped = Math.max(0, Math.min(0.99, Number.isFinite(input.progress) ? input.progress : 0));
  const nextProgress = Math.max(bucket.state.entryProgress, clamped);
  const nextCompleted = input.completedCount ?? 0;
  const nextTotal = input.totalCount ?? 0;
  if (
    bucket.state.entryStage === input.stage
    && Math.abs(bucket.state.entryProgress - nextProgress) < 0.004
    && bucket.state.entryCompletedCount === nextCompleted
    && bucket.state.entryTotalCount === nextTotal
  ) {
    return;
  }
  bucket.state = {
    ...bucket.state,
    entryStage: input.stage,
    entryProgress: nextProgress,
    entryCompletedCount: nextCompleted,
    entryTotalCount: nextTotal,
  };
  emitBucket(bucket, server);
}

/**
 * 셰이더·가까운 건물·첫 선명 프레임 준비가 모두 끝난 시점에 단일 장면 열림 전환을 시작한다.
 */
export function beginWorldEntryReveal(options?: { readonly reducedMotion?: boolean }): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed || bucket.state.lifecycle !== "diving" || bucket.state.resumeDive) return;
  if (bucket.state.entryStage === "revealing") return;
  clearBucketTransitionTimer(bucket);
  const duration = options?.reducedMotion ? REDUCED_TRANSITION_MS : REVEAL_DURATION_MS;
  bucket.state = {
    ...bucket.state,
    entryStage: "revealing",
    entryProgress: 1,
  };
  emitBucket(bucket, server);
  if (typeof window !== "undefined") {
    bucket.transitionTimer = setTimeout(() => {
      bucket.transitionTimer = null;
      if (bucket.disposed || bucket.state.lifecycle !== "diving") return;
      bucket.state = {
        ...bucket.state,
        lifecycle: "open",
        resumeDive: false,
        entryStage: "ready",
        entryProgress: 1,
      };
      emitBucket(bucket, server);
    }, duration);
  }
}

/**
 * WebGL 오류·컨텍스트 유실 시 진입 베일을 즉시 걷어 오류 복구 UI를 가리지 않게 한다.
 */
export function cancelWorldEntryVeil(): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed || bucket.state.lifecycle !== "diving") return;
  clearBucketTransitionTimer(bucket);
  bucket.state = {
    ...bucket.state,
    lifecycle: "open",
    resumeDive: false,
    entryStage: "ready",
    entryProgress: 1,
  };
  emitBucket(bucket, server);
}

/**
 * 더 월드의 3D 씬·WebGL 리소스를 메모리에 유지한 채 포그라운드만 즉시 콘솔(`"console"`)로 전환한다.
 * 백그라운드 동안 rAF·오디오·단축키·구독은 일시 정지된다.
 */
export function suspendTheWorld(): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed) return;
  bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
  if (bucket.state.lifecycle === "closed" || bucket.state.lifecycle === "suspended") return;
  clearBucketTransitionTimer(bucket);
  bucket.state = {
    ...bucket.state,
    ...CLOSED_HUD_POPOVERS,
    ...ENTRY_RESET,
    lifecycle: "suspended",
    resumeDive: false,
    warRoomOpen: false,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    districtContextMenu: null,
    chatActive: false,
    sidebarFocusRequest: null,
  };
  emitBucket(bucket, server);
  notifyForegroundExit(server);
}

function closeWorldBucketImmediate(
  bucket: WorldBucket,
  server: ServerStore | null,
  options?: { readonly notifyExit?: boolean },
): void {
  if (bucket.disposed) return;
  clearBucketTransitionTimer(bucket);
  bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
  if (bucket.state.lifecycle === "closed") return;
  const wasForeground = isWorldForegroundLifecycle(bucket.state.lifecycle);
  bucket.state = {
    ...bucket.state,
    ...CLOSED_HUD_POPOVERS,
    ...ENTRY_RESET,
    lifecycle: "closed",
    resumeDive: false,
    currentZone: null,
    nearActorId: null,
    selectedActorId: null,
    interactionMode: "closed",
    selectedDistrictId: null,
    hoveredDistrictId: null,
    sharedTheaterArcId: null,
    districtContextMenu: null,
    companionActorIds: [],
    localSpeeches: {},
    emoteWheelOpen: false,
    skyQuickMenu: null,
    photoSnapshotPreview: null,
    pendingChatMention: null,
    questBoardOpen: false,
    questBoardInitialTab: null,
    questBoardInitialCommodoreId: null,
    questBoardInitialSection: null,
    pendingDetailReturnFocus: null,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    admiralCustomizerTab: "self",
    admiralCustomizerFocusCommodoreId: null,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    focusTimerOpen: false,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    photoFov: DEFAULT_PHOTO_FOV,
    sittingAtCampfire: false,
    overviewMode: false,
    fishingPhase: "idle",
    lastFishCatch: null,
  };
  emitBucket(bucket, server);
  if (wasForeground && options?.notifyExit !== false) {
    notifyForegroundExit(server);
  }
}

/** 명시적 종료(월드 재우기·실험 OFF·컴패니언 진입 등): 3D 씬과 WebGL 리소스를 즉시 완전 언로드한다. */
export function unloadTheWorld(onUnloaded?: () => void): void {
  exitTheWorld({ immediate: true, ...(onUnloaded ? { onExited: onUnloaded } : {}) });
}

/**
 * 데스크톱 컴패니언 진입(메인 창 닫기·Alt+Shift+M·트레이 등) 시 활성·다중 서버 버킷에
 * 상주(`open`/`suspended` 등) 중인 모든 더 월드 3D 씬을 「월드 재우기」와 동일한 `closed` 경로로 해제한다.
 */
export function unloadAllTheWorlds(): void {
  for (const [bucket, server] of [...liveWorldBuckets.entries()]) {
    if (bucket.disposed || bucket.state.lifecycle === "closed") continue;
    closeWorldBucketImmediate(bucket, server, { notifyExit: false });
  }
}

export function exitTheWorld(options?: { readonly reducedMotion?: boolean; readonly immediate?: boolean; readonly onExited?: () => void }): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed) return;
  if (options?.immediate || bucket.state.lifecycle === "suspended") {
    closeWorldBucketImmediate(bucket, server);
    options?.onExited?.();
    return;
  }
  if (bucket.state.lifecycle === "closed" || bucket.state.lifecycle === "escaping") return;
  clearBucketTransitionTimer(bucket);
  bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
  const duration = options?.reducedMotion ? REDUCED_TRANSITION_MS : ESCAPE_DURATION_MS;
  bucket.state = {
    ...bucket.state,
    ...ENTRY_RESET,
    lifecycle: "escaping",
    resumeDive: false,
    interactionMode: "closed",
    selectedActorId: null,
    selectedDistrictId: null,
    hoveredDistrictId: null,
    sharedTheaterArcId: null,
    districtContextMenu: null,
    companionActorIds: [],
    emoteWheelOpen: false,
    skyQuickMenu: null,
    photoSnapshotPreview: null,
    pendingChatMention: null,
    ...CLOSED_HUD_POPOVERS,
    currentZone: null,
    questBoardOpen: false,
    questBoardInitialTab: null,
    questBoardInitialCommodoreId: null,
    questBoardInitialSection: null,
    pendingDetailReturnFocus: null,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    admiralCustomizerTab: "self",
    admiralCustomizerFocusCommodoreId: null,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    focusTimerOpen: false,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    photoFov: DEFAULT_PHOTO_FOV,
    sittingAtCampfire: false,
    overviewMode: false,
    fishingPhase: "idle",
    lastFishCatch: null,
  };
  emitBucket(bucket, server);
  if (typeof window !== "undefined") {
    bucket.transitionTimer = setTimeout(() => {
      bucket.transitionTimer = null;
      if (bucket.disposed || bucket.state.lifecycle !== "escaping") return;
      bucket.state = {
        ...bucket.state,
        ...CLOSED_HUD_POPOVERS,
        ...ENTRY_RESET,
        lifecycle: "closed",
        resumeDive: false,
        currentZone: null,
        nearActorId: null,
        selectedActorId: null,
        interactionMode: "closed",
        selectedDistrictId: null,
        hoveredDistrictId: null,
        districtContextMenu: null,
        companionActorIds: [],
        localSpeeches: {},
        emoteWheelOpen: false,
        skyQuickMenu: null,
        photoSnapshotPreview: null,
        pendingChatMention: null,
        questBoardOpen: false,
        warRoomOpen: false,
        admiralCustomizerOpen: false,
        gazetteOpen: false,
        stampBookOpen: false,
        mailboxOpen: false,
        roundtableOpen: false,
        ...STANDUP_RESET,
        focusTimerOpen: false,
        ...CINEMA_RESET,
        chatActive: false,
        photoMode: false,
        sittingAtCampfire: false,
        overviewMode: false,
        fishingPhase: "idle",
        lastFishCatch: null,
      };
      emitBucket(bucket, server);
      notifyForegroundExit(server);
      options?.onExited?.();
    }, duration);
  }
}

export function openActorRadialMenu(actorId: string): void {
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    selectedActorId: actorId,
    interactionMode: "radial",
    inspectedObjectiveId: null,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function openActorDialogue(actorId: string): void {
  openActorPanel(actorId, "chat", null);
}

export function isAdmiralActorId(actorId: string | null | undefined): boolean {
  return actorId === WORLD_ADMIRAL_ACTOR_ID;
}

export function openAdmiralCommandRoom(options?: {
  readonly openActivity?: boolean | undefined;
  readonly preserveStandup?: boolean | undefined;
}): void {
  const preserveStandup = options?.preserveStandup === true && storeRef.state.standupOpen;
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    selectedActorId: WORLD_ADMIRAL_ACTOR_ID,
    interactionMode: "chat",
    inspectedObjectiveId: null,
    admiralActivityOpen: options?.openActivity ?? false,
    admiralReturnAvailable: false,
    drawerFocusSeq: storeRef.state.drawerFocusSeq + 1,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    chatActive: false,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...(preserveStandup ? {} : STANDUP_RESET),
    ...CINEMA_RESET,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function setAdmiralActivityOpen(open: boolean): void {
  if (storeRef.state.admiralActivityOpen === open) return;
  storeRef.state = { ...storeRef.state, admiralActivityOpen: open };
  emit();
}

export function toggleAdmiralActivityOpen(): void {
  storeRef.state = { ...storeRef.state, admiralActivityOpen: !storeRef.state.admiralActivityOpen };
  emit();
}

export function openActorPanelFromAdmiral(
  actorId: string,
  mode: WorldActorPanelMode,
  objectiveId?: string | null,
): void {
  openActorPanel(actorId, mode, objectiveId, { returnToAdmiral: true });
}

export function returnToAdmiralCommandRoom(): void {
  openAdmiralCommandRoom({ openActivity: false });
}

export function triggerAdmiralDelegationBeam(
  commodoreId: string,
  kind: "delegate" | "report" | "ask" = "delegate",
  label?: string,
  delegationId?: string,
): void {
  if (!commodoreId) return;
  storeRef.state = {
    ...storeRef.state,
    admiralDelegationBeam: {
      nonce: nextNonce(),
      commodoreId,
      kind,
      ...(label !== undefined ? { label } : {}),
      ...(delegationId !== undefined ? { delegationId } : {}),
    },
  };
  emit();
}

export function openActorPanel(
  actorId: string,
  mode: WorldActorPanelMode,
  objectiveId?: string | null,
  options?: {
    readonly preserveStandup?: boolean | undefined;
    readonly returnToAdmiral?: boolean | undefined;
  },
): void {
  const preserveStandup = options?.preserveStandup === true && storeRef.state.standupOpen;
  const isAdmiral = actorId === WORLD_ADMIRAL_ACTOR_ID;
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    selectedActorId: actorId,
    interactionMode: mode,
    inspectedObjectiveId: isAdmiral ? null : (objectiveId ?? null),
    admiralActivityOpen: isAdmiral ? storeRef.state.admiralActivityOpen : false,
    admiralReturnAvailable: !isAdmiral && options?.returnToAdmiral === true,
    drawerFocusSeq: storeRef.state.drawerFocusSeq + 1,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    chatActive: false,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...(preserveStandup ? {} : STANDUP_RESET),
    ...CINEMA_RESET,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function setInspectedObjectiveId(objectiveId: string | null): void {
  if (storeRef.state.inspectedObjectiveId === objectiveId) return;
  storeRef.state = {
    ...storeRef.state,
    inspectedObjectiveId: objectiveId,
    drawerFocusSeq: storeRef.state.drawerFocusSeq + 1,
  };
  emit();
}

export function setSharedTheaterArcId(theaterId: string | null): void {
  if (storeRef.state.sharedTheaterArcId === theaterId) return;
  storeRef.state = { ...storeRef.state, sharedTheaterArcId: theaterId };
  emit();
}

export function toggleSharedTheaterArcId(theaterId: string): boolean {
  const next = storeRef.state.sharedTheaterArcId === theaterId ? null : theaterId;
  storeRef.state = { ...storeRef.state, sharedTheaterArcId: next };
  emit();
  return next !== null;
}

export function selectDistrict(districtId: string | null): void {
  if (districtId === null) {
    if (storeRef.state.selectedDistrictId === null) return;
    storeRef.state = { ...storeRef.state, selectedDistrictId: null };
    emit();
    return;
  }
  if (
    storeRef.state.selectedDistrictId === districtId
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedActorId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.warRoomOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    selectedDistrictId: districtId,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function setHoveredDistrict(districtId: string | null): void {
  if (storeRef.state.hoveredDistrictId === districtId) return;
  storeRef.state = { ...storeRef.state, hoveredDistrictId: districtId };
  emit();
}

export function openDistrictContextMenu(districtId: string, clientX: number, clientY: number): void {
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    districtContextMenu: { districtId, clientX, clientY },
    photoMode: false,
  };
  emit();
}

export function closeDistrictContextMenu(): void {
  if (storeRef.state.districtContextMenu === null) return;
  storeRef.state = { ...storeRef.state, districtContextMenu: null };
  emit();
}

export function requestChatMention(
  actorId: string,
  prefillText?: string,
  options?: { readonly appendDraft?: boolean | undefined },
): void {
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    chatActive: true,
    photoMode: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    pendingChatMention: {
      nonce: nextNonce(),
      actorId,
      actorIds: [actorId],
      ...(prefillText !== undefined ? { prefillText } : {}),
      ...(options?.appendDraft ? { appendDraft: true } : {}),
    },
  };
  emit();
}

export function requestChatMentions(
  actorIds: readonly string[],
  prefillText?: string,
  options?: { readonly appendDraft?: boolean | undefined },
): void {
  const unique = [...new Set(actorIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (unique.length === 0) return;
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    chatActive: true,
    photoMode: false,
    overviewMode: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    pendingChatMention: {
      nonce: nextNonce(),
      actorId: unique[0]!,
      actorIds: unique,
      ...(prefillText !== undefined ? { prefillText } : {}),
      ...(options?.appendDraft ? { appendDraft: true } : {}),
    },
  };
  emit();
}

export function consumeChatMention(nonce: number): void {
  if (!storeRef.state.pendingChatMention || storeRef.state.pendingChatMention.nonce !== nonce) return;
  storeRef.state = { ...storeRef.state, pendingChatMention: null };
  emit();
}

export function setPhotoMode(enabled: boolean): void {
  if (storeRef.state.photoMode === enabled && (!enabled || !storeRef.state.standupOpen)) return;
  storeRef.state = {
    ...storeRef.state,
    photoMode: enabled,
    photoFov: DEFAULT_PHOTO_FOV,
    ...(enabled
      ? {
          ...CLOSED_HUD_POPOVERS,
          selectedActorId: null,
          interactionMode: "closed" as const,
          inspectedObjectiveId: null,
          selectedDistrictId: null,
          districtContextMenu: null,
          emoteWheelOpen: false,
          skyQuickMenu: null,
          questBoardOpen: false,
          warRoomOpen: false,
          admiralCustomizerOpen: false,
          gazetteOpen: false,
          stampBookOpen: false,
          mailboxOpen: false,
          roundtableOpen: false,
          ...ROUNDTABLE_MEETING_RESET,
          ...STANDUP_RESET,
          ...CINEMA_RESET,
          chatActive: false,
        }
      : {
          photoSnapshotPreview: null,
        }),
  };
  emit();
}

export function togglePhotoMode(): void {
  setPhotoMode(!storeRef.state.photoMode);
}

export function setPhotoFov(fov: number): void {
  if (!Number.isFinite(fov)) return;
  const clamped = Math.round(Math.max(MIN_PHOTO_FOV, Math.min(MAX_PHOTO_FOV, fov)));
  if (storeRef.state.photoFov === clamped) return;
  storeRef.state = { ...storeRef.state, photoFov: clamped };
  emit();
}

export function resetPhotoFov(): void {
  setPhotoFov(DEFAULT_PHOTO_FOV);
}

export function setWeatherMode(mode: WorldWeatherMode): void {
  if (!isWorldWeatherMode(mode)) return;
  const { bucket, server } = resolveBucket();
  if (bucket.state.weatherMode === mode) return;
  bucket.weatherMutationSeq += 1;
  bucket.state = { ...bucket.state, weatherMode: mode };
  emitBucket(bucket, server);
  if (server) {
    void persistWeatherModeToServer(server, bucket, mode);
  }
}

export function openWarRoom(): void {
  if (
    storeRef.state.warRoomOpen
    && storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    warRoomOpen: true,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function closeWarRoom(): void {
  if (!storeRef.state.warRoomOpen) return;
  storeRef.state = { ...storeRef.state, warRoomOpen: false };
  emit();
}

export function getWarRoomViewState(): WorldWarRoomViewState {
  return resolveBucket().bucket.warRoomViewState;
}

export function updateWarRoomViewState(patch: Partial<WorldWarRoomViewState>): void {
  const { bucket } = resolveBucket();
  if (bucket.disposed) return;
  bucket.warRoomViewState = {
    ...bucket.warRoomViewState,
    ...patch,
  };
}

export function resetWarRoomViewState(): void {
  const { bucket } = resolveBucket();
  if (bucket.disposed) return;
  bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
}

export function setAdmiralStyle(patch: Partial<WorldAdmiralStyle>): void {
  const current = readAdmiralStyle();
  const nextStyle: WorldAdmiralStyle = sanitizeAdmiralStyle(
    {
      tone: patch.tone ?? current.tone,
      hat: patch.hat ?? current.hat,
      cape: patch.cape ?? current.cape,
      trail: patch.trail ?? current.trail,
    },
    current,
  );
  if (areAdmiralStylesEqual(current, nextStyle) && areAdmiralStylesEqual(storeRef.state.admiralStyle, nextStyle)) {
    return;
  }
  ensureConsoleSwitchWatcher();
  void updateAdmiralStyle(patch);
  if (!areAdmiralStylesEqual(storeRef.state.admiralStyle, nextStyle)) {
    storeRef.state = { ...storeRef.state, admiralStyle: nextStyle };
    emit();
  }
}

export function openGazette(): void {
  if (
    storeRef.state.gazetteOpen
    && storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.warRoomOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.stampBookOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.cinemaMode
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    gazetteOpen: true,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function closeGazette(): void {
  if (!storeRef.state.gazetteOpen) return;
  storeRef.state = { ...storeRef.state, gazetteOpen: false };
  emit();
}

export function toggleGazette(): void {
  if (storeRef.state.gazetteOpen) closeGazette();
  else openGazette();
}

export function unlockStamp(id: WorldStampId): boolean {
  if (!isWorldStampId(id)) return false;
  if (storeRef.state.unlockedStamps.includes(id)) return false;
  const next: readonly WorldStampId[] = [...storeRef.state.unlockedStamps, id];
  persistUnlockedStamps(next);
  storeRef.state = { ...storeRef.state, unlockedStamps: next };
  emit();
  return true;
}

export function setStampBookOpen(open: boolean): void {
  if (!open) {
    if (!storeRef.state.stampBookOpen) return;
    storeRef.state = { ...storeRef.state, stampBookOpen: false };
    emit();
    return;
  }
  if (
    storeRef.state.stampBookOpen
    && storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.warRoomOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.gazetteOpen
    && !storeRef.state.mailboxOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.cinemaMode
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    stampBookOpen: true,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function toggleStampBook(): void {
  setStampBookOpen(!storeRef.state.stampBookOpen);
}

export function setCinemaMode(enabled: boolean): void {
  if (storeRef.state.cinemaMode === enabled && (!enabled || !storeRef.state.standupOpen)) return;
  storeRef.state = {
    ...storeRef.state,
    ...(enabled
      ? {
          ...CLOSED_HUD_POPOVERS,
          cinemaMode: true,
          cinemaPaused: false,
          cinemaActiveOnly: false,
          cinemaPickerOpen: false,
          selectedActorId: null,
          interactionMode: "closed" as const,
          inspectedObjectiveId: null,
          selectedDistrictId: null,
          districtContextMenu: null,
          emoteWheelOpen: false,
          skyQuickMenu: null,
          questBoardOpen: false,
          warRoomOpen: false,
          admiralCustomizerOpen: false,
          gazetteOpen: false,
          stampBookOpen: false,
          mailboxOpen: false,
          roundtableOpen: false,
          ...ROUNDTABLE_MEETING_RESET,
          ...STANDUP_RESET,
          chatActive: false,
          photoMode: false,
          overviewMode: false,
          sittingAtCampfire: false,
        }
      : {
          ...CINEMA_RESET,
        }),
  };
  emit();
}

export function toggleCinemaMode(): void {
  setCinemaMode(!storeRef.state.cinemaMode);
}

export function setCinemaPaused(paused: boolean): void {
  if (!storeRef.state.cinemaMode || storeRef.state.cinemaPaused === paused) return;
  storeRef.state = { ...storeRef.state, cinemaPaused: paused };
  emit();
}

export function toggleCinemaPaused(): void {
  setCinemaPaused(!storeRef.state.cinemaPaused);
}

export function setCinemaActiveOnly(activeOnly: boolean): void {
  if (!storeRef.state.cinemaMode || storeRef.state.cinemaActiveOnly === activeOnly) return;
  storeRef.state = { ...storeRef.state, cinemaActiveOnly: activeOnly };
  emit();
}

export function toggleCinemaActiveOnly(): void {
  setCinemaActiveOnly(!storeRef.state.cinemaActiveOnly);
}

export function setCinemaPickerOpen(open: boolean): void {
  if (!storeRef.state.cinemaMode && open) return;
  if (storeRef.state.cinemaPickerOpen === open) return;
  storeRef.state = { ...storeRef.state, cinemaPickerOpen: open };
  emit();
}

export function toggleCinemaPickerOpen(): void {
  setCinemaPickerOpen(!storeRef.state.cinemaPickerOpen);
}

export function setCinemaSpotlight(
  info: {
    readonly label: string;
    readonly actorId: string | null;
    readonly index: number;
    readonly total: number;
    readonly activeOnly?: boolean | undefined;
    readonly activeCount?: number | undefined;
    readonly stops?: readonly WorldCinemaStopItem[] | undefined;
  } | null,
): void {
  const nextLabel = info?.label ?? "";
  const nextActorId = info?.actorId ?? null;
  const nextIndex = info?.index ?? 0;
  const nextTotal = info?.total ?? 0;
  const nextActiveOnly = info?.activeOnly ?? false;
  const nextActiveCount = info?.activeCount ?? 0;
  const nextStops = info?.stops ?? EMPTY_CINEMA_STOPS;
  if (
    storeRef.state.cinemaSpotlight === nextLabel
    && storeRef.state.cinemaSpotlightActorId === nextActorId
    && storeRef.state.cinemaSpotlightIndex === nextIndex
    && storeRef.state.cinemaSpotlightTotal === nextTotal
    && storeRef.state.cinemaActiveOnly === nextActiveOnly
    && storeRef.state.cinemaActiveCount === nextActiveCount
    && storeRef.state.cinemaStops === nextStops
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    cinemaSpotlight: nextLabel,
    cinemaSpotlightActorId: nextActorId,
    cinemaSpotlightIndex: nextIndex,
    cinemaSpotlightTotal: nextTotal,
    cinemaActiveOnly: nextActiveOnly,
    cinemaActiveCount: nextActiveCount,
    cinemaStops: nextStops,
  };
  emit();
}

export function setBgmEnabled(enabled: boolean): void {
  if (storeRef.state.bgmEnabled === enabled) return;
  persistBgmEnabled(enabled);
  storeRef.state = { ...storeRef.state, bgmEnabled: enabled };
  emit();
}

export function toggleBgm(): void {
  setBgmEnabled(!storeRef.state.bgmEnabled);
}

export function setCommodoreGift(commodoreId: string, hat: WorldAdmiralHat | null): void {
  if (!commodoreId) return;
  if (hat !== null && !isWorldAdmiralHat(hat)) return;
  const { bucket, server } = resolveBucket();
  const current = bucket.state.commodoreGifts[commodoreId] ?? null;
  if (current === hat) return;
  const next: Record<string, WorldAdmiralHat> = { ...bucket.state.commodoreGifts };
  if (hat === null) {
    delete next[commodoreId];
  } else {
    next[commodoreId] = hat;
  }
  persistCommodoreGifts(next, server);
  bucket.state = { ...bucket.state, commodoreGifts: next };
  emitBucket(bucket, server);
  if (server) {
    void persistCommodoreGiftToServer(server, bucket, commodoreId, hat);
  }
}

export function setAdmiralCustomizerTab(tab: "self" | "gifts"): void {
  if (storeRef.state.admiralCustomizerTab === tab) return;
  storeRef.state = {
    ...storeRef.state,
    admiralCustomizerTab: tab,
    ...(tab === "self" ? { admiralCustomizerFocusCommodoreId: null } : {}),
  };
  emit();
}

export function setAdmiralCustomizerFocusCommodoreId(commodoreId: string | null): void {
  const next = commodoreId && commodoreId.length > 0 ? commodoreId : null;
  if (storeRef.state.admiralCustomizerFocusCommodoreId === next) return;
  storeRef.state = {
    ...storeRef.state,
    admiralCustomizerFocusCommodoreId: next,
  };
  emit();
}

export function openAdmiralCustomizer(options?: {
  readonly tab?: "self" | "gifts";
  readonly focusCommodoreId?: string | null;
}): void {
  const nextTab = options?.tab ?? "self";
  const nextFocusId = options?.focusCommodoreId ?? null;
  if (
    storeRef.state.admiralCustomizerOpen
    && storeRef.state.admiralCustomizerTab === nextTab
    && storeRef.state.admiralCustomizerFocusCommodoreId === nextFocusId
    && !hasOpenHudPopover(storeRef.state)
    && storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.warRoomOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    admiralCustomizerOpen: true,
    admiralCustomizerTab: nextTab,
    admiralCustomizerFocusCommodoreId: nextFocusId,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function closeAdmiralCustomizer(): void {
  if (!storeRef.state.admiralCustomizerOpen) return;
  storeRef.state = {
    ...storeRef.state,
    admiralCustomizerOpen: false,
    admiralCustomizerFocusCommodoreId: null,
  };
  emit();
}

export function setSittingAtCampfire(sitting: boolean): void {
  if (storeRef.state.sittingAtCampfire === sitting) return;
  storeRef.state = {
    ...storeRef.state,
    sittingAtCampfire: sitting,
    ...(sitting ? { overviewMode: false, districtContextMenu: null } : {}),
  };
  emit();
}

export function setDistrictNote(districtId: string, note: string): void {
  if (!districtId) return;
  const trimmed = note.trim().slice(0, MAX_DISTRICT_NOTE_LEN);
  const current = storeRef.state.districtNotes[districtId] ?? "";
  if (current === trimmed) return;
  const next = { ...storeRef.state.districtNotes };
  if (trimmed) next[districtId] = trimmed;
  else delete next[districtId];
  persistDistrictNotes(next);
  storeRef.state = { ...storeRef.state, districtNotes: next };
  emit();
}

export function requestRallyAll(): void {
  storeRef.state = {
    ...storeRef.state,
    rallyNonce: nextNonce(),
    warRoomOpen: false,
    questBoardOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...CINEMA_RESET,
    photoMode: false,
    photoFov: DEFAULT_PHOTO_FOV,
    sittingAtCampfire: false,
  };
  emit();
}

export function openStandup(focusedCommodoreId?: string | null): void {
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    standupOpen: true,
    standupFocusedCommodoreId: focusedCommodoreId ?? storeRef.state.standupFocusedCommodoreId,
    interactionMode: "closed",
    selectedActorId: null,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    chatActive: false,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...CINEMA_RESET,
    photoMode: false,
    sittingAtCampfire: false,
    overviewMode: false,
  };
  emit();
}

export function closeStandup(): void {
  if (!storeRef.state.standupOpen && storeRef.state.standupFocusedCommodoreId === null) return;
  storeRef.state = {
    ...storeRef.state,
    ...STANDUP_RESET,
  };
  emit();
}

export function setStandupFocusedCommodore(commodoreId: string | null): void {
  if (storeRef.state.standupFocusedCommodoreId === commodoreId) return;
  storeRef.state = {
    ...storeRef.state,
    standupFocusedCommodoreId: commodoreId,
  };
  emit();
}

export function requestPlayerEmote(emote: WorldPlayerEmote): void {
  storeRef.state = {
    ...storeRef.state,
    playerEmoteCommand: { nonce: nextNonce(), emote },
  };
  emit();
}

export function setVillageBiome(commodoreId: string, biome: WorldVillageBiome): void {
  if (!commodoreId || !isVillageBiome(biome)) return;
  if (storeRef.state.villageBiomes[commodoreId] === biome) return;
  const nextBiomes: Readonly<Record<string, WorldVillageBiome>> = {
    ...storeRef.state.villageBiomes,
    [commodoreId]: biome,
  };
  persistVillageBiomes(nextBiomes);
  storeRef.state = { ...storeRef.state, villageBiomes: nextBiomes };
  emit();
}

export function setVillageLandmark(commodoreId: string, landmark: WorldVillageLandmark): void {
  if (!commodoreId || !isVillageLandmark(landmark)) return;
  if (storeRef.state.villageLandmarks[commodoreId] === landmark) return;
  const nextLandmarks: Readonly<Record<string, WorldVillageLandmark>> = {
    ...storeRef.state.villageLandmarks,
    [commodoreId]: landmark,
  };
  persistVillageLandmarks(nextLandmarks);
  storeRef.state = { ...storeRef.state, villageLandmarks: nextLandmarks };
  emit();
}

export function setVillageEmblem(commodoreId: string, emblem: WorldVillageEmblem): void {
  if (!commodoreId || !isVillageEmblem(emblem)) return;
  if (storeRef.state.villageEmblems[commodoreId] === emblem) return;
  const nextEmblems: Readonly<Record<string, WorldVillageEmblem>> = {
    ...storeRef.state.villageEmblems,
    [commodoreId]: emblem,
  };
  persistVillageEmblems(nextEmblems);
  storeRef.state = { ...storeRef.state, villageEmblems: nextEmblems };
  emit();
}

export function triggerSkyLanternFestival(): void {
  storeRef.state = {
    ...storeRef.state,
    skyLanternNonce: nextNonce(),
    ...CLOSED_HUD_POPOVERS,
  };
  emit();
}

export function setDistrictStyleVariant(districtId: string, variant: 0 | 1 | 2): void {
  if (!districtId) return;
  if (storeRef.state.districtStyles[districtId] === variant) return;
  const nextStyles: Readonly<Record<string, 0 | 1 | 2>> = {
    ...storeRef.state.districtStyles,
    [districtId]: variant,
  };
  persistDistrictStyles(nextStyles);
  storeRef.state = { ...storeRef.state, districtStyles: nextStyles };
  emit();
}

export function cycleDistrictStyleVariant(districtId: string, currentVariant: 0 | 1 | 2): 0 | 1 | 2 {
  const next = ((currentVariant + 1) % 3) as 0 | 1 | 2;
  setDistrictStyleVariant(districtId, next);
  return next;
}

export interface WorldQuestBoardOpenOptions {
  readonly tab?: WorldQuestBoardTab | null | undefined;
  readonly commodoreId?: string | null | undefined;
  readonly section?: WorldTrophyHallSection | null | undefined;
}

export function openQuestBoard(options?: WorldQuestBoardOpenOptions): void {
  const nextTab = options?.tab ?? null;
  const nextCommodoreId = options?.commodoreId ?? null;
  const nextSection = options?.section ?? null;
  if (
    storeRef.state.questBoardOpen
    && storeRef.state.questBoardInitialTab === nextTab
    && storeRef.state.questBoardInitialCommodoreId === nextCommodoreId
    && storeRef.state.questBoardInitialSection === nextSection
    && storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.warRoomOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    questBoardOpen: true,
    questBoardInitialTab: nextTab,
    questBoardInitialCommodoreId: nextCommodoreId,
    questBoardInitialSection: nextSection,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function openTrophyHall(options?: {
  readonly commodoreId?: string | null | undefined;
  readonly section?: WorldTrophyHallSection | null | undefined;
}): void {
  openQuestBoard({
    tab: "completed",
    commodoreId: options?.commodoreId ?? null,
    section: options?.section ?? null,
  });
}

export function closeQuestBoard(): void {
  if (!storeRef.state.questBoardOpen) return;
  storeRef.state = {
    ...storeRef.state,
    questBoardOpen: false,
    questBoardInitialTab: null,
    questBoardInitialCommodoreId: null,
    questBoardInitialSection: null,
  };
  emit();
}

export function preserveQuestBoardReturnContext(options: {
  readonly tab: WorldQuestBoardTab;
  readonly commodoreId?: string | null | undefined;
  readonly section?: WorldTrophyHallSection | null | undefined;
}): void {
  if (!storeRef.state.questBoardOpen) return;
  storeRef.state = {
    ...storeRef.state,
    questBoardInitialTab: options.tab,
    questBoardInitialCommodoreId: options.commodoreId ?? null,
    questBoardInitialSection: options.section ?? null,
  };
  emit();
}

export function setPendingDetailReturnFocus(target: WorldDetailReturnFocus | null): void {
  storeRef.state = {
    ...storeRef.state,
    pendingDetailReturnFocus: target,
  };
  emit();
}

export function consumePendingDetailReturnFocus(): WorldDetailReturnFocus | null {
  const current = storeRef.state.pendingDetailReturnFocus;
  if (!current) return null;
  storeRef.state = {
    ...storeRef.state,
    pendingDetailReturnFocus: null,
  };
  emit();
  return current;
}

export function setChatActive(active: boolean): void {
  if (storeRef.state.chatActive === active) return;
  storeRef.state = {
    ...storeRef.state,
    chatActive: active,
    ...(active ? { ...CLOSED_HUD_POPOVERS, photoMode: false, selectedDistrictId: null, districtContextMenu: null } : {}),
  };
  emit();
}

export function activateChat(): void {
  setChatActive(true);
}

export function deactivateChat(): void {
  setChatActive(false);
}

export function setOverviewMode(enabled: boolean): void {
  if (storeRef.state.overviewMode === enabled) return;
  storeRef.state = {
    ...storeRef.state,
    overviewMode: enabled,
    ...(enabled
      ? {
          ...CLOSED_HUD_POPOVERS,
          selectedActorId: null,
          interactionMode: "closed" as const,
          inspectedObjectiveId: null,
          selectedDistrictId: null,
          districtContextMenu: null,
          emoteWheelOpen: false,
          skyQuickMenu: null,
          questBoardOpen: false,
          warRoomOpen: false,
          admiralCustomizerOpen: false,
          gazetteOpen: false,
          stampBookOpen: false,
          mailboxOpen: false,
          roundtableOpen: false,
          ...ROUNDTABLE_MEETING_RESET,
          ...STANDUP_RESET,
          ...CINEMA_RESET,
          sittingAtCampfire: false,
        }
      : {
          skyQuickMenu: null,
        }),
  };
  emit();
}

export function toggleOverviewMode(): void {
  setOverviewMode(!storeRef.state.overviewMode);
}

export function setAuroraEnabled(enabled: boolean): void {
  if (storeRef.state.auroraEnabled === enabled) return;
  persistAuroraEnabled(enabled);
  storeRef.state = { ...storeRef.state, auroraEnabled: enabled };
  emit();
}

export function toggleAuroraEnabled(): void {
  setAuroraEnabled(!storeRef.state.auroraEnabled);
}

/**
 * 1클릭 분위기 프리셋 적용: 시간대(`timeMode`) · 날씨(`weatherMode`) · 오로라(`auroraEnabled`)를 일괄 반영한다.
 */
export function applyAmbiancePreset(presetId: WorldAmbiancePresetId): WorldAmbiancePreset | null {
  const preset = getAmbiancePresetById(presetId);
  if (!preset) return null;
  const { bucket, server } = resolveBucket();
  const cur = bucket.state;
  if (
    cur.timeMode === preset.timeMode
    && cur.weatherMode === preset.weatherMode
    && cur.auroraEnabled === preset.auroraEnabled
  ) {
    return preset;
  }
  const weatherChanged = cur.weatherMode !== preset.weatherMode;
  if (weatherChanged) bucket.weatherMutationSeq += 1;
  persistAuroraEnabled(preset.auroraEnabled);
  bucket.state = {
    ...cur,
    timeMode: preset.timeMode,
    weatherMode: preset.weatherMode,
    auroraEnabled: preset.auroraEnabled,
  };
  emitBucket(bucket, server);
  if (weatherChanged && server) {
    void persistWeatherModeToServer(server, bucket, preset.weatherMode);
  }
  return preset;
}

export function setFishingState(
  phase: WorldFishingPhase,
  lastCatch?: WorldFishCatchRecord | null,
): void {
  const nextCatch = lastCatch === undefined ? storeRef.state.lastFishCatch : lastCatch;
  if (storeRef.state.fishingPhase === phase && storeRef.state.lastFishCatch === nextCatch) return;
  storeRef.state = {
    ...storeRef.state,
    fishingPhase: phase,
    lastFishCatch: nextCatch,
  };
  emit();
}

export function recordFishCatch(
  fishId: WorldFishId,
  options?: { readonly rarity?: WorldFishRarity; readonly senderName?: string },
): WorldFishCatchRecord {
  const spec = WORLD_FISH_SPECS.find((s) => s.id === fishId);
  const rarity: WorldFishRarity = options?.rarity ?? spec?.rarity ?? "common";
  const prevCount = storeRef.state.caughtFishCounts[fishId] ?? 0;
  const nextCount = prevCount + 1;
  const nextCounts: Readonly<Record<string, number>> = {
    ...storeRef.state.caughtFishCounts,
    [fishId]: nextCount,
  };
  persistCaughtFishCounts(nextCounts);
  const record: WorldFishCatchRecord = {
    fishId,
    rarity,
    isNew: prevCount === 0,
    count: nextCount,
    ...(options?.senderName ? { senderName: options.senderName } : {}),
    caughtAt: Date.now(),
  };
  // 새로 도감에 등록된 어종은 별빛 연못에 여유 슬롯이 있으면 자동으로 방류해 즉시 헤엄치게 한다.
  let nextReleased = storeRef.state.releasedFishIds;
  if (prevCount === 0 && !nextReleased.includes(fishId) && nextReleased.length < MAX_RELEASED_FISH_COUNT) {
    nextReleased = [...nextReleased, fishId];
    persistReleasedFishIds(nextReleased);
  }
  storeRef.state = {
    ...storeRef.state,
    fishingPhase: "caught",
    lastFishCatch: record,
    caughtFishCounts: nextCounts,
    releasedFishIds: nextReleased,
  };
  emit();
  return record;
}

export function clearLastFishCatch(): void {
  if (storeRef.state.lastFishCatch === null) return;
  storeRef.state = { ...storeRef.state, lastFishCatch: null };
  emit();
}

export function setSoundMuted(muted: boolean): void {
  if (storeRef.state.soundMuted === muted) return;
  persistSoundMuted(muted);
  storeRef.state = { ...storeRef.state, soundMuted: muted };
  emit();
}

export function toggleSoundMuted(): void {
  setSoundMuted(!storeRef.state.soundMuted);
}

export function closeActorInteraction(): void {
  if (
    storeRef.state.interactionMode === "closed"
    && !hasOpenHudPopover(storeRef.state)
    && storeRef.state.selectedActorId === null
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.emoteWheelOpen
    && storeRef.state.skyQuickMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.warRoomOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.gazetteOpen
    && !storeRef.state.stampBookOpen
    && !storeRef.state.mailboxOpen
    && !storeRef.state.roundtableOpen
    && storeRef.state.activeRoundtableTaskforceId === null
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    interactionMode: "closed",
    selectedActorId: null,
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    admiralCustomizerFocusCommodoreId: null,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
  };
  emit();
}

export function addCompanionActorId(id: string): void {
  if (!id) return;
  if (storeRef.state.companionActorIds.includes(id)) return;
  storeRef.state = { ...storeRef.state, companionActorIds: [...storeRef.state.companionActorIds, id] };
  emit();
}

export function removeCompanionActorId(id: string): void {
  if (!id || !storeRef.state.companionActorIds.includes(id)) return;
  storeRef.state = {
    ...storeRef.state,
    companionActorIds: storeRef.state.companionActorIds.filter((existing) => existing !== id),
  };
  emit();
}

export function clearCompanionActorIds(): void {
  if (storeRef.state.companionActorIds.length === 0) return;
  storeRef.state = { ...storeRef.state, companionActorIds: [] };
  emit();
}

export function setEmoteWheelOpen(open: boolean): void {
  if (storeRef.state.emoteWheelOpen === open) return;
  storeRef.state = {
    ...storeRef.state,
    emoteWheelOpen: open,
    ...(open
      ? {
          ...CLOSED_HUD_POPOVERS,
          districtContextMenu: null,
          skyQuickMenu: null,
          interactionMode: "closed" as const,
          selectedActorId: null,
          questBoardOpen: false,
          warRoomOpen: false,
          admiralCustomizerOpen: false,
          gazetteOpen: false,
          stampBookOpen: false,
          mailboxOpen: false,
          roundtableOpen: false,
          ...ROUNDTABLE_MEETING_RESET,
          chatActive: false,
          photoMode: false,
          ...CINEMA_RESET,
        }
      : {}),
  };
  emit();
}

export function toggleEmoteWheel(): void {
  setEmoteWheelOpen(!storeRef.state.emoteWheelOpen);
}

export function setSkyQuickMenu(menu: WorldSkyQuickMenu | null): void {
  if (storeRef.state.skyQuickMenu === null && menu === null) return;
  storeRef.state = {
    ...storeRef.state,
    skyQuickMenu: menu,
    ...(menu ? { ...CLOSED_HUD_POPOVERS, districtContextMenu: null, emoteWheelOpen: false } : {}),
  };
  emit();
}

export function openSkyQuickMenu(menu: WorldSkyQuickMenu): void {
  setSkyQuickMenu(menu);
}

export function closeSkyQuickMenu(): void {
  setSkyQuickMenu(null);
}

export function setPhotoSnapshotPreview(preview: WorldPhotoSnapshotPreview | null): void {
  if (storeRef.state.photoSnapshotPreview === null && preview === null) return;
  storeRef.state = { ...storeRef.state, photoSnapshotPreview: preview };
  emit();
}

export function clearPhotoSnapshotPreview(): void {
  setPhotoSnapshotPreview(null);
}

export function setNearWorldActor(actorId: string | null): void {
  if (storeRef.state.nearActorId === actorId) return;
  storeRef.state = { ...storeRef.state, nearActorId: actorId };
  emit();
}

export function setWorldTimeMode(timeMode: WorldTimeMode): void {
  if (storeRef.state.timeMode === timeMode) return;
  storeRef.state = { ...storeRef.state, timeMode };
  emit();
}

export function setWorldCameraMode(cameraMode: WorldCameraMode): void {
  if (storeRef.state.cameraMode === cameraMode) return;
  storeRef.state = { ...storeRef.state, cameraMode };
  emit();
}

export function triggerWorldChoreography(kind: WorldChoreographyKind, outpostId?: string): void {
  storeRef.state = {
    ...storeRef.state,
    choreography: { nonce: nextNonce(), kind, outpostId },
  };
  emit();
}

export function requestActorEmote(actorId: string, emote: WorldActorEmote): void {
  storeRef.state = {
    ...storeRef.state,
    emoteCommand: { nonce: nextNonce(), actorId, emote },
  };
  emit();
}

export function requestApproachActor(actorId: string): void {
  storeRef.state = {
    ...storeRef.state,
    overviewMode: false,
    sittingAtCampfire: false,
    approachRequest: { nonce: nextNonce(), actorId },
  };
  emit();
}

export function requestWorldTeleport(
  x: number,
  z: number,
  options?: {
    readonly lookAtX?: number | undefined;
    readonly lookAtZ?: number | undefined;
    readonly exactLanding?: boolean | undefined;
  },
): void {
  storeRef.state = {
    ...storeRef.state,
    overviewMode: false,
    sittingAtCampfire: false,
    teleportRequest: {
      nonce: nextNonce(),
      x,
      z,
      ...(options?.lookAtX !== undefined ? { lookAtX: options.lookAtX } : {}),
      ...(options?.lookAtZ !== undefined ? { lookAtZ: options.lookAtZ } : {}),
      ...(options?.exactLanding !== undefined ? { exactLanding: options.exactLanding } : {}),
    },
  };
  emit();
}

export function requestSidebarFocusCommodore(commodoreId: string): void {
  if (!commodoreId || !isWorldForegroundLifecycle(storeRef.state.lifecycle)) return;
  storeRef.state = {
    ...storeRef.state,
    sidebarFocusRequest: {
      nonce: nextNonce(),
      kind: "commodore",
      commodoreId,
    },
  };
  emit();
}

export function requestSidebarFocusObjective(commodoreId: string, objectiveId: string): void {
  if (!objectiveId || !isWorldForegroundLifecycle(storeRef.state.lifecycle)) return;
  storeRef.state = {
    ...storeRef.state,
    sidebarFocusRequest: {
      nonce: nextNonce(),
      kind: "objective",
      commodoreId,
      objectiveId,
    },
  };
  emit();
}

export function requestSidebarOpenTaskforce(taskforceId: string): void {
  if (!taskforceId || !isWorldForegroundLifecycle(storeRef.state.lifecycle)) return;
  storeRef.state = {
    ...storeRef.state,
    sidebarFocusRequest: {
      nonce: nextNonce(),
      kind: "taskforce",
      taskforceId,
    },
  };
  emit();
}

export function clearSidebarFocusRequest(): void {
  if (storeRef.state.sidebarFocusRequest === null) return;
  storeRef.state = { ...storeRef.state, sidebarFocusRequest: null };
  emit();
}

export function pushActorSpeech(actorId: string, text: string): void {
  storeRef.state = {
    ...storeRef.state,
    localSpeeches: {
      ...storeRef.state.localSpeeches,
      [actorId]: { text, nonce: nextNonce() },
    },
  };
  emit();
}

/** 현재 스냅샷에 존재하지 않는 이탈 액터의 `localSpeeches` 항목만 정리한다. */
export function pruneLocalSpeeches(activeActors: readonly { readonly id: string }[]): void {
  const prev = storeRef.state.localSpeeches;
  const prevKeys = Object.keys(prev);
  if (prevKeys.length === 0) return;
  const activeIds = new Set<string>();
  for (let i = 0; i < activeActors.length; i += 1) {
    activeIds.add(activeActors[i]!.id);
  }
  let removed = false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    if (!activeIds.has(prevKeys[i]!)) {
      removed = true;
      break;
    }
  }
  if (!removed) return;
  const next: Record<string, { readonly text: string; readonly nonce: number }> = {};
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i]!;
    if (activeIds.has(key)) {
      next[key] = prev[key]!;
    }
  }
  storeRef.state = {
    ...storeRef.state,
    localSpeeches: next,
  };
  emit();
}

export function releaseFish(fishId: string): boolean {
  if (!WORLD_FISH_ID_SET.has(fishId)) return false;
  if (storeRef.state.releasedFishIds.includes(fishId)) return false;
  if (storeRef.state.releasedFishIds.length >= MAX_RELEASED_FISH_COUNT) return false;
  const next: readonly string[] = [...storeRef.state.releasedFishIds, fishId];
  persistReleasedFishIds(next);
  storeRef.state = { ...storeRef.state, releasedFishIds: next };
  emit();
  return true;
}

export function toggleReleasedFish(fishId: string): boolean {
  if (!WORLD_FISH_ID_SET.has(fishId)) return false;
  if (storeRef.state.releasedFishIds.includes(fishId)) {
    const next = storeRef.state.releasedFishIds.filter((id) => id !== fishId);
    persistReleasedFishIds(next);
    storeRef.state = { ...storeRef.state, releasedFishIds: next };
    emit();
    return false;
  }
  return releaseFish(fishId);
}

export function setAmbientChatCollapsed(collapsed: boolean): void {
  if (storeRef.state.ambientChatCollapsed === collapsed) return;
  persistAmbientChatCollapsed(collapsed);
  storeRef.state = { ...storeRef.state, ambientChatCollapsed: collapsed };
  emit();
}

export function setMinimapMode(mode: WorldMinimapMode): void {
  const collapsed = mode === "collapsed";
  const hasOpenHudPopover =
    storeRef.state.toolsMenuOpen
    || storeRef.state.weatherPopoverOpen
    || storeRef.state.debugPopoverOpen;
  if (
    storeRef.state.minimapMode === mode
    && storeRef.state.minimapCollapsed === collapsed
    && (mode !== "expanded" || !hasOpenHudPopover)
  ) {
    return;
  }
  if (storeRef.state.minimapCollapsed !== collapsed) {
    persistMinimapCollapsed(collapsed);
  }
  storeRef.state = {
    ...storeRef.state,
    ...(mode === "expanded" ? CLOSED_HUD_POPOVERS : {}),
    minimapMode: mode,
    minimapCollapsed: collapsed,
  };
  emit();
}

export function cycleMinimapMode(): void {
  const current = storeRef.state.minimapMode;
  const next: WorldMinimapMode =
    current === "compact"
      ? "expanded"
      : current === "expanded"
        ? "collapsed"
        : "compact";
  setMinimapMode(next);
}

export function setMinimapCollapsed(collapsed: boolean): void {
  setMinimapMode(collapsed ? "collapsed" : "compact");
}

export function markMailboxRead(keys: readonly string[]): void {
  if (keys.length === 0) return;
  const existingSet = new Set(storeRef.state.mailboxReadKeys);
  const additions: string[] = [];
  for (const key of keys) {
    if (typeof key === "string" && key.length > 0 && key.length <= 200 && !existingSet.has(key)) {
      existingSet.add(key);
      additions.push(key);
    }
  }
  if (additions.length === 0) return;
  const next = [...storeRef.state.mailboxReadKeys, ...additions].slice(-MAX_MAILBOX_READ_KEYS);
  persistMailboxReadKeys(next);
  storeRef.state = { ...storeRef.state, mailboxReadKeys: next };
  emit();
}

export function setMailboxOpen(open: boolean): void {
  if (!open) {
    if (!storeRef.state.mailboxOpen) return;
    storeRef.state = { ...storeRef.state, mailboxOpen: false };
    emit();
    return;
  }
  if (
    storeRef.state.mailboxOpen
    && storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.warRoomOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.gazetteOpen
    && !storeRef.state.stampBookOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.cinemaMode
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    mailboxOpen: true,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    roundtableOpen: false,
    ...ROUNDTABLE_MEETING_RESET,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function openMailbox(): void {
  setMailboxOpen(true);
}

export function closeMailbox(): void {
  setMailboxOpen(false);
}

export function setRoundtableOpen(open: boolean): void {
  if (!open) {
    if (!storeRef.state.roundtableOpen) return;
    storeRef.state = { ...storeRef.state, roundtableOpen: false };
    emit();
    return;
  }
  if (
    storeRef.state.roundtableOpen
    && storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null
    && !storeRef.state.questBoardOpen
    && !storeRef.state.warRoomOpen
    && !storeRef.state.admiralCustomizerOpen
    && !storeRef.state.gazetteOpen
    && !storeRef.state.stampBookOpen
    && !storeRef.state.mailboxOpen
    && !storeRef.state.standupOpen
    && !storeRef.state.cinemaMode
    && !storeRef.state.photoMode
    && !storeRef.state.overviewMode
  ) {
    return;
  }
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    roundtableOpen: true,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    ...STANDUP_RESET,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    overviewMode: false,
  };
  emit();
}

export function openRoundtable(): void {
  setRoundtableOpen(true);
}

export function closeRoundtable(): void {
  setRoundtableOpen(false);
}

export function openRoundtableMeeting(taskforceId: string): void {
  if (!taskforceId) return;
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    activeRoundtableTaskforceId: taskforceId,
    drawerFocusSeq: storeRef.state.drawerFocusSeq + 1,
    roundtableOpen: false,
    ...STANDUP_RESET,
    selectedActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    admiralReturnAvailable: false,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    questBoardOpen: false,
    warRoomOpen: false,
    admiralCustomizerOpen: false,
    gazetteOpen: false,
    stampBookOpen: false,
    mailboxOpen: false,
    ...CINEMA_RESET,
    chatActive: false,
    photoMode: false,
    sittingAtCampfire: false,
    overviewMode: false,
  };
  emit();
}

export function closeRoundtableMeeting(): void {
  if (storeRef.state.activeRoundtableTaskforceId === null) return;
  storeRef.state = {
    ...storeRef.state,
    ...ROUNDTABLE_MEETING_RESET,
  };
  emit();
}

export function setFocusTimerOpen(open: boolean): void {
  if (storeRef.state.focusTimerOpen === open) return;
  storeRef.state = {
    ...storeRef.state,
    focusTimerOpen: open,
    ...(open ? CLOSED_HUD_POPOVERS : {}),
  };
  emit();
}

export function toggleFocusTimer(): void {
  setFocusTimerOpen(!storeRef.state.focusTimerOpen);
}

export function recordFocusSessionComplete(): number {
  const { bucket, server } = resolveBucket();
  const baseline = readInitialFocusTodaySessions(readServerStorage(server));
  const next = Math.min(99, Math.max(bucket.state.focusTodaySessions, baseline) + 1);
  persistFocusTodaySessions(next);
  bucket.state = { ...bucket.state, focusTodaySessions: next };
  emitBucket(bucket, server);
  return next;
}

export function setOperationFlag(flag: WorldOperationFlag | null): void {
  if (storeRef.state.operationFlag === null && flag === null) return;
  if (flag === null) {
    persistOperationFlag(null);
    storeRef.state = { ...storeRef.state, operationFlag: null };
    emit();
    return;
  }
  const trimmedDirective = flag.directive.trim().slice(0, 240);
  const trimmedLabel = flag.label.trim().slice(0, 80);
  const nextFlag: WorldOperationFlag = {
    ...flag,
    label: trimmedLabel || flag.commodoreName,
    directive: trimmedDirective,
  };
  persistOperationFlag(nextFlag);
  storeRef.state = {
    ...storeRef.state,
    operationFlag: nextFlag,
  };
  emit();
}

export function setGraphicsQuality(quality: WorldGraphicsQuality): void {
  if (storeRef.state.graphicsQuality === quality) return;
  persistGraphicsQuality(quality);
  storeRef.state = { ...storeRef.state, graphicsQuality: quality };
  emit();
}

export function cycleGraphicsQuality(): WorldGraphicsQuality {
  const next: WorldGraphicsQuality =
    storeRef.state.graphicsQuality === "auto"
      ? "high"
      : storeRef.state.graphicsQuality === "high"
        ? "eco"
        : "auto";
  setGraphicsQuality(next);
  return next;
}

export function setWorldDisplayScale(scale: WorldDisplayScale): void {
  if (storeRef.state.displayScale === scale) return;
  persistDisplayScale(scale);
  storeRef.state = { ...storeRef.state, displayScale: scale };
  emit();
}

export function toggleWorldDisplayScale(): WorldDisplayScale {
  const next: WorldDisplayScale = storeRef.state.displayScale === "large" ? "default" : "large";
  setWorldDisplayScale(next);
  return next;
}

export function setWorldDisplayContrast(contrast: WorldDisplayContrast): void {
  if (storeRef.state.displayContrast === contrast) return;
  persistDisplayContrast(contrast);
  storeRef.state = { ...storeRef.state, displayContrast: contrast };
  emit();
}

export function toggleWorldDisplayContrast(): WorldDisplayContrast {
  const next: WorldDisplayContrast = storeRef.state.displayContrast === "high" ? "default" : "high";
  setWorldDisplayContrast(next);
  return next;
}

export function togglePinnedDestination(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 160) return false;
  const exists = storeRef.state.pinnedDestinations.includes(trimmed);
  const next = exists
    ? storeRef.state.pinnedDestinations.filter((item) => item !== trimmed)
    : [trimmed, ...storeRef.state.pinnedDestinations].slice(0, MAX_PINNED_DESTINATIONS);
  persistPinnedDestinations(next);
  storeRef.state = { ...storeRef.state, pinnedDestinations: next };
  emit();
  return !exists;
}

const PROGRESS_RESET_SERVER_STORAGE_KEYS: readonly string[] = [
  UNLOCKED_STAMPS_STORAGE_KEY,
  CAUGHT_FISH_STORAGE_KEY,
  RELEASED_FISH_STORAGE_KEY,
  MAILBOX_READ_KEYS_STORAGE_KEY,
  PINNED_DESTINATIONS_STORAGE_KEY,
  OPERATION_FLAG_STORAGE_KEY,
  FOCUS_DAILY_SESSIONS_STORAGE_KEY,
  DISTRICT_NOTES_STORAGE_KEY,
  VILLAGE_BIOMES_STORAGE_KEY,
  VILLAGE_LANDMARKS_STORAGE_KEY,
  VILLAGE_EMBLEMS_STORAGE_KEY,
  DISTRICT_STYLES_STORAGE_KEY,
  COMMODORE_GIFTS_STORAGE_KEY,
];

/**
 * 초원 진행 데이터(항해 스탬프 · 포획/방생 어류 · 우체통 읽음 · 즐겨찾기 목적지 · 집중 세션 · 구역 메모 · 바이옴 · 제독 외형 · 사령관 선물)를
 * 기본값으로 복원하고 현재 서버의 영속 키와 기기 제독 외형 키를 안전하게 정리한다.
 * 음소거·BGM 등 오디오 환경 설정과 다른 서버의 진행 데이터는 그대로 유지한다.
 */
export function resetWorldProgressData(): void {
  const { bucket, server } = resolveBucket();
  const serverStore = readServerStorage(server);
  if (serverStore) {
    for (const key of PROGRESS_RESET_SERVER_STORAGE_KEYS) {
      try {
        serverStore.set(key, null);
      } catch {
        // 저장소 접근 불가 환경에서는 메모리 상태만 초기화한다.
      }
    }
  }
  void updateAdmiralStyle(DEFAULT_ADMIRAL_STYLE);
  try {
    readDeviceStorage()?.set(ADMIRAL_STYLE_LEGACY_STORAGE_KEY, null);
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 초기화한다.
  }
  bucket.devicePrefsRevision = devicePrefsRevision;
  bucket.state = {
    ...bucket.state,
    unlockedStamps: [],
    caughtFishCounts: {},
    releasedFishIds: [],
    lastFishCatch: null,
    mailboxReadKeys: [],
    pinnedDestinations: [],
    focusTodaySessions: 0,
    districtNotes: {},
    villageBiomes: {},
    villageLandmarks: {},
    villageEmblems: {},
    districtStyles: {},
    admiralStyle: DEFAULT_ADMIRAL_STYLE,
    commodoreGifts: {},
    operationFlag: null,
  };
  emitBucket(bucket, server);
}
