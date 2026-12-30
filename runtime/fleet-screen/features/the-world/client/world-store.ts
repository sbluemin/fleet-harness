import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";

import {
  ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
  DEFAULT_ADMIRAL_STYLE,
  areAdmiralStylesEqual,
  sanitizeAdmiralStyle,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  COMMODORE_ROUTES,
  type CommodoreWorldInput,
  type CommodoreWorldResponse,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type {
  CommodoreEvent,
  CommodoreWorldState,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  COSMETIC_UNLOCK_THRESHOLDS,
  requiredWorldStamps,
  worldBasicProp,
  DEFAULT_WORLD_AURORA_ENABLED,
  DEFAULT_WORLD_WEATHER_MODE,
  MAX_DISTRICT_NOTE_LEN,
  MAX_FOCUS_DAILY_SESSIONS,
  MAX_MAILBOX_READ_KEYS,
  MAX_MAILBOX_READ_KEY_LEN,
  MAX_PINNED_DESTINATIONS,
  MAX_PINNED_DESTINATION_LEN,
  MAX_RELEASED_FISH_COUNT,
  THE_WORLD_CHANNEL,
  THE_WORLD_PERSISTED_FIELDS,
  THE_WORLD_STATE_PATH,
  WORLD_AURORA_LEGACY_STORAGE_KEY,
  WORLD_FISH_IDS,
  WORLD_STAMP_IDS,
  WORLD_WEATHER_LEGACY_STORAGE_KEY,
  formatWorldDistrictId,
  isWorldDistrictStyleVariant,
  isWorldFishId,
  isWorldStampId,
  isWorldVillageBiome,
  isWorldVillageEmblem,
  isWorldVillageLandmark,
  isWorldWeatherMode,
  parseWorldDistrictId,
  resolveEffectiveCommodoreHat,
  sanitizeCommodoreDistrictNotes,
  sanitizeCommodoreDistrictStyles,
  MAX_ACTIVITY_MUTATION_OPS,
  sanitizeWorldWardrobe,
  sanitizeWorldActivityItems,
  sanitizeWorldActivityNotes,
  sanitizeWorldActivityRecords,
  sanitizeWorldCaughtFishCounts,
  sanitizeWorldFocusDailySessions,
  sanitizeWorldMailboxReadKeys,
  sanitizeWorldOperationFlag,
  sanitizeWorldPinnedDestinations,
  sanitizeWorldReleasedFishIds,
  sanitizeWorldUnlockedStamps,
  sanitizeWorldWeatherMode,
  type EffectiveCommodoreHat,
  type TheWorldEvent,
  type TheWorldPersistedField,
  type TheWorldPersistedState,
  type TheWorldStatePatch,
  type TheWorldStateResponse,
  type WorldActivityMutation,
  type WorldActivityMutationResult,
  type WorldDistrictStyleVariant,
  type WorldFishId,
  type WorldFocusDailySessions,
  type WorldOperationFlag,
  type WorldOperationFlagDeployInput,
  type WorldStampId,
  type WorldVillageBiome,
  type WorldVillageEmblem,
  type WorldVillageLandmark,
  type WorldWeatherMode,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { portraitOutfit, type PortraitOutfit } from "../../character/portrait/portrait-outfit.js";
import { renderOutfit, type RenderOutfit } from "../../character/props/prop-outfit.js";
import type { PropSlot, PropTarget, WorldCollection, WorldCollectionAction, WorldWardrobe } from "./props/contract.js";
import { type IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import {
  subscribeServerConsoleChannel,
  subscribeServerConsoleReconnect,
} from "../../../core/client/src/integration/objective-records-sse.js";
import { subscribe as subscribeConsoleStore } from "../../../core/client/src/integration/store.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import type { KeyValueStore, ScreenStorage } from "../../../core/client/src/runtime/screen-storage.js";
import { fleetLeadOf, getFleetLead, getFleetMachines, useFleetLead } from "../../../core/client/src/runtime/fleet-lead.js";
import { subscribeActiveServer, subscribeServers } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { ClientConsoleEventsCapability } from "../../workbench/shared/navigation-ports.js";
import {
  readAdmiralStyle,
  subscribeAdmiral,
  updateAdmiralStyle,
} from "../../admiral/client/admiral-state.js";
import {
  commodoreListLoaded,
  readCommodoreList,
  serverOfCommodore,
  useCommodoreGiftHat,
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
  WorldActorSpec,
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
  WorldVillageSpec,
} from "../shared/world-types.js";
import {
  WORLD_FISH_SPECS,
  type WorldFishingPhase,
  type WorldFishRarity,
} from "../shared/world-fish-catalog.js";
import {
  getAmbiancePresetById,
  type WorldAmbiancePreset,
  type WorldAmbiancePresetId,
} from "./world-ambiance-presets.js";

export {
  WORLD_FISH_IDS,
  WORLD_STAMP_IDS,
  formatWorldDistrictId,
  parseWorldDistrictId,
  type WorldDistrictStyleVariant,
  type WorldFishId,
  type WorldFishingPhase,
  type WorldFishRarity,
  type WorldOperationFlag,
  type WorldOperationFlagDeployInput,
  type WorldStampId,
};

export interface WorldFishCatchRecord {
  readonly fishId: WorldFishId;
  readonly rarity: WorldFishRarity;
  readonly isNew: boolean;
  readonly count: number;
  readonly senderName?: string | undefined;
  readonly caughtAt: number;
}

/**
 * 「더 월드」 전환 상태 머신 및 UI 선호·상호작용 스토어.
 *
 * 진입(`closed → diving → open`)과 탈출(`open → escaping → closed`) 타이밍을 단일 원천으로 관리하며,
 * 심즈/MMORPG 스타일 방사형 상호작용 메뉴(`radial`) · 하단 시네마틱 RPG 대화창(`dialogue`) · 우측 작전 수첩 드로어(`chat`·`goals`·`info`·`settings`) 흐름을 소유한다.
 */

export const THE_WORLD_RETAIN_KEY = "the-world:state";

const DIVE_DURATION_MS = 1_120;
const RESUME_DIVE_DURATION_MS = 360;
const REVEAL_DURATION_MS = 600;
const COLD_ENTRY_FAILSAFE_MS = 15_000;
const ESCAPE_DURATION_MS = 820;
const REDUCED_TRANSITION_MS = 160;
const ENTRY_CANCEL_FADE_MS = 180;
/** 파일을 내려받은 입장에서 내려받기가 차지하는 진행률. 나머지에 장면 준비가 이어진다. */
const ENTRY_DOWNLOAD_SHARE = 0.8;

export type WorldEntryStage =
  | "idle"
  | "downloading"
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
// 기기 선호 7키 (`storage.device`; 제독 외형은 `admiral/state.json`, 날씨·오로라·진행 데이터는 `the-world/state.json` 서버 영속)
const SOUND_MUTED_STORAGE_KEY = "fleet.theWorld.soundMuted.v1";
const BGM_ENABLED_STORAGE_KEY = "fleet.theWorld.bgmEnabled.v1";
const AMBIENT_CHAT_COLLAPSED_STORAGE_KEY = "fleet.theWorld.ambientChatCollapsed.v1";
const MINIMAP_COLLAPSED_STORAGE_KEY = "fleet.theWorld.minimapCollapsed.v1";
const GRAPHICS_QUALITY_STORAGE_KEY = "fleet.theWorld.graphicsQuality.v1";
const DISPLAY_SCALE_STORAGE_KEY = "fleet.theWorld.displayScale.v1";
const DISPLAY_CONTRAST_STORAGE_KEY = "fleet.theWorld.displayContrast.v1";
// 서버별 레거시 폴백 13키 (`server.storage`, 서버 200 영속 확인 시 정리되며 404/오프라인 환경에서만 폴백 유지)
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
  const resolved = server === undefined ? getFleetLead() : server;
  return resolved?.storage ?? null;
}

interface DeviceWorldPrefs {
  soundMuted: boolean;
  bgmEnabled: boolean;
  ambientChatCollapsed: boolean;
  minimapCollapsed: boolean;
  graphicsQuality: WorldGraphicsQuality;
  displayScale: WorldDisplayScale;
  displayContrast: WorldDisplayContrast;
}

const DEFAULT_DEVICE_PREFS: DeviceWorldPrefs = {
  soundMuted: false,
  bgmEnabled: false,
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

export { COSMETIC_UNLOCK_THRESHOLDS };
export type WorldUnlockableCosmeticKind = keyof typeof COSMETIC_UNLOCK_THRESHOLDS;

function readDeviceFlag(store: KeyValueStore | null, key: string): boolean {
  try {
    return store?.get(key) === "1";
  } catch {
    return false;
  }
}

function readStoredJson<T>(
  store: KeyValueStore | null,
  key: string,
  sanitize: (value: unknown) => T | null | undefined,
  fallback: T,
): T {
  try {
    const raw = store?.get(key);
    if (!raw) return fallback;
    return sanitize(JSON.parse(raw) as unknown) ?? fallback;
  } catch {
    return fallback;
  }
}

function readInitialVillageLandmarks(store: KeyValueStore | null): Readonly<Record<string, WorldVillageLandmark>> {
  try {
    const raw = store?.get(VILLAGE_LANDMARKS_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, WorldVillageLandmark> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isWorldVillageLandmark(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function persistVillageLandmarks(
  map: Readonly<Record<string, WorldVillageLandmark>>,
  server?: ServerStore | null,
): void {
  try {
    readServerStorage(server)?.set(VILLAGE_LANDMARKS_STORAGE_KEY, JSON.stringify(map));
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
      if (isWorldVillageEmblem(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function persistVillageEmblems(
  map: Readonly<Record<string, WorldVillageEmblem>>,
  server?: ServerStore | null,
): void {
  try {
    readServerStorage(server)?.set(VILLAGE_EMBLEMS_STORAGE_KEY, JSON.stringify(map));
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
  return readStoredJson(store, UNLOCKED_STAMPS_STORAGE_KEY, sanitizeWorldUnlockedStamps, []);
}

function persistUnlockedStamps(stamps: readonly WorldStampId[], server?: ServerStore | null): void {
  try {
    readServerStorage(server)?.set(UNLOCKED_STAMPS_STORAGE_KEY, JSON.stringify(stamps));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readLegacyAuroraEnabledRaw(): boolean | null {
  try {
    const fromDevice = readDeviceStorage()?.get(WORLD_AURORA_LEGACY_STORAGE_KEY) ?? null;
    if (fromDevice === "0") return false;
    if (fromDevice === "1") return true;
  } catch {
    // ignore storage read error
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const fromLocal = window.localStorage.getItem(WORLD_AURORA_LEGACY_STORAGE_KEY);
      if (fromLocal === "0") return false;
      if (fromLocal === "1") return true;
    }
  } catch {
    // ignore localStorage read error
  }
  return null;
}

function clearLegacyAuroraEnabled(): void {
  try {
    readDeviceStorage()?.set(WORLD_AURORA_LEGACY_STORAGE_KEY, null);
  } catch {
    // ignore storage write error
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(WORLD_AURORA_LEGACY_STORAGE_KEY);
    }
  } catch {
    // ignore localStorage write error
  }
}

function readInitialDistrictStyles(store: KeyValueStore | null): Readonly<Record<string, WorldDistrictStyleVariant>> {
  try {
    const raw = store?.get(DISTRICT_STYLES_STORAGE_KEY) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const sanitized: Record<string, WorldDistrictStyleVariant> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (isWorldDistrictStyleVariant(val)) {
        sanitized[key] = val;
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

function persistDistrictStyles(
  styles: Readonly<Record<string, WorldDistrictStyleVariant>>,
  server?: ServerStore | null,
): void {
  try {
    readServerStorage(server)?.set(DISTRICT_STYLES_STORAGE_KEY, JSON.stringify(styles));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialCaughtFishCounts(store: KeyValueStore | null): Readonly<Record<string, number>> {
  return readStoredJson(store, CAUGHT_FISH_STORAGE_KEY, sanitizeWorldCaughtFishCounts, {});
}

function persistCaughtFishCounts(
  counts: Readonly<Record<string, number>>,
  server?: ServerStore | null,
): void {
  try {
    readServerStorage(server)?.set(CAUGHT_FISH_STORAGE_KEY, JSON.stringify(counts));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialReleasedFishIds(store: KeyValueStore | null): readonly WorldFishId[] {
  return readStoredJson(store, RELEASED_FISH_STORAGE_KEY, sanitizeWorldReleasedFishIds, []);
}

function persistReleasedFishIds(ids: readonly WorldFishId[], server?: ServerStore | null): void {
  try {
    readServerStorage(server)?.set(RELEASED_FISH_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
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

function persistMinimapCollapsed(collapsed: boolean): void {
  updateDevicePref("minimapCollapsed", collapsed);
  try {
    readDeviceStorage()?.set(MINIMAP_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialMailboxReadKeys(store: KeyValueStore | null): readonly string[] {
  return readStoredJson(store, MAILBOX_READ_KEYS_STORAGE_KEY, sanitizeWorldMailboxReadKeys, []);
}

function persistMailboxReadKeys(keys: readonly string[], server?: ServerStore | null): void {
  try {
    readServerStorage(server)?.set(
      MAILBOX_READ_KEYS_STORAGE_KEY,
      JSON.stringify(keys.slice(-MAX_MAILBOX_READ_KEYS)),
    );
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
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
      if (key.length > 0 && key.length <= 128 && isWorldVillageBiome(val)) {
        sanitized[key] = val;
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

function persistVillageBiomes(
  biomes: Readonly<Record<string, WorldVillageBiome>>,
  server?: ServerStore | null,
): void {
  try {
    readServerStorage(server)?.set(VILLAGE_BIOMES_STORAGE_KEY, JSON.stringify(biomes));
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

function persistDistrictNotes(
  notes: Readonly<Record<string, string>>,
  server?: ServerStore | null,
): void {
  try {
    readServerStorage(server)?.set(DISTRICT_NOTES_STORAGE_KEY, JSON.stringify(notes));
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function getLocalDateKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function projectFocusTodaySessions(raw: WorldFocusDailySessions | null | undefined): number {
  const sanitized = sanitizeWorldFocusDailySessions(raw);
  if (!sanitized || sanitized.date !== getLocalDateKey()) return 0;
  return sanitized.count;
}

function readLegacyFocusDailySessions(store: KeyValueStore | null): WorldFocusDailySessions | null {
  try {
    const raw = store?.get(FOCUS_DAILY_SESSIONS_STORAGE_KEY) ?? null;
    if (!raw) return null;
    return sanitizeWorldFocusDailySessions(JSON.parse(raw) as unknown) ?? null;
  } catch {
    return null;
  }
}

function readInitialFocusTodaySessions(store: KeyValueStore | null): number {
  return projectFocusTodaySessions(readLegacyFocusDailySessions(store));
}

function persistFocusTodaySessions(count: number, server?: ServerStore | null): void {
  try {
    readServerStorage(server)?.set(
      FOCUS_DAILY_SESSIONS_STORAGE_KEY,
      JSON.stringify({
        date: getLocalDateKey(),
        count: Math.max(0, Math.min(MAX_FOCUS_DAILY_SESSIONS, Math.floor(count))),
      }),
    );
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialPinnedDestinations(store: KeyValueStore | null): readonly string[] {
  return readStoredJson(store, PINNED_DESTINATIONS_STORAGE_KEY, sanitizeWorldPinnedDestinations, []);
}

function persistPinnedDestinations(keys: readonly string[], server?: ServerStore | null): void {
  try {
    readServerStorage(server)?.set(
      PINNED_DESTINATIONS_STORAGE_KEY,
      JSON.stringify(keys.slice(0, MAX_PINNED_DESTINATIONS)),
    );
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

function readInitialOperationFlag(store: KeyValueStore | null): WorldOperationFlag | null {
  return readStoredJson(store, OPERATION_FLAG_STORAGE_KEY, sanitizeWorldOperationFlag, null);
}

function persistOperationFlag(flag: WorldOperationFlag | null, server?: ServerStore | null): void {
  try {
    readServerStorage(server)?.set(OPERATION_FLAG_STORAGE_KEY, flag === null ? null : JSON.stringify(flag));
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
  readonly kind: "plaza" | "village" | "region" | "meadow";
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

export type WorldDrawerReturnOrigin =
  | { readonly kind: "admiral"; readonly activityOpen: boolean }
  | { readonly kind: "roundtable"; readonly taskforceId: string }
  | { readonly kind: "warRoom" }
  | { readonly kind: "mailbox" };

export interface WorldDetailReturnFocus {
  readonly openerKey: string;
  readonly fallbackSelector?: string | undefined;
  readonly scrollTop?: number | undefined;
  readonly scrollContainerSelector?: string | undefined;
}

export interface WorldStoreSnapshot {
  readonly collection?: WorldCollection | undefined;
  readonly lifecycle: WorldLifecycleState;
  /** 백그라운드 절전 상주(`suspended`)에서 재진입 중일 때 짧은 진입 애니메이션을 구동한다. */
  readonly resumeDive: boolean;
  /** 실제 진입 준비 단계(모듈→씬→셰이더→가까운 건물→단일 열림). */
  readonly entryStage: WorldEntryStage;
  /** 진입 준비 진행률(0..1, 단조 증가). */
  readonly entryProgress: number;
  readonly entryCompletedCount: number;
  readonly entryTotalCount: number;
  /** 로딩 중 '콘솔로 돌아가기'로 하늘 베일이 페이드아웃 중인 상태. */
  readonly entryCanceling: boolean;
  /** 콜드 진입마다 증가해 취소 직후 재진입 시 이전 스테이지 인스턴스를 깨끗이 교체한다. */
  readonly entryGeneration: number;
  readonly selectedActorId: string | null;
  readonly nearActorId: string | null;
  readonly interactionMode: WorldInteractionMode;
  readonly inspectedObjectiveId: string | null;
  /** 좌측 제독 지휘실(`WorldPanelModal`) 내 헤더 `활동` 토글 슬라이드 열림 여부. */
  readonly admiralActivityOpen: boolean;
  /** 제독 지휘실에서 위임 사령관·목표로 드릴다운했을 때 `← 제독 지휘실로 돌아가기` 서브바 표시 여부. */
  readonly admiralReturnAvailable: boolean;
  /** 좌측 서랍(사령관·목표·원탁)에서 직전 출발지(지휘실·원탁·상황실·우체통)로 돌아가는 스택. */
  readonly drawerReturnStack: readonly WorldDrawerReturnOrigin[];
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
  readonly outfitTarget: PropTarget;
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
  readonly releasedFishIds: readonly WorldFishId[];
  readonly mailboxReadKeys: readonly string[];
  readonly pinnedDestinations: readonly string[];
  readonly wardrobeRead?: boolean;
  readonly wardrobe: WorldWardrobe;
  readonly activityItems: Readonly<Record<string, number>>;
  readonly activityRecords: Readonly<Record<string, number>>;
  readonly activityNotes: Readonly<Record<string, string>>;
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

const EMPTY_DRAWER_RETURN_STACK: readonly WorldDrawerReturnOrigin[] = Object.freeze([]);

const DRAWER_RETURN_RESET = {
  admiralReturnAvailable: false,
  drawerReturnStack: EMPTY_DRAWER_RETURN_STACK,
} as const;

const ROUNDTABLE_MEETING_RESET = {
  activeRoundtableTaskforceId: null,
} as const;

const CLOSED_WORLD_MODALS = {
  questBoardOpen: false,
  warRoomOpen: false,
  admiralCustomizerOpen: false,
  gazetteOpen: false,
  stampBookOpen: false,
  mailboxOpen: false,
  roundtableOpen: false,
} as const;

const WORLD_MODAL_RESET = {
  ...CLOSED_WORLD_MODALS,
  selectedActorId: null,
  interactionMode: "closed",
  inspectedObjectiveId: null,
  admiralActivityOpen: false,
  ...DRAWER_RETURN_RESET,
  selectedDistrictId: null,
  districtContextMenu: null,
  emoteWheelOpen: false,
  skyQuickMenu: null,
  photoMode: false,
  ...CINEMA_RESET,
} as const;

const OPEN_MODAL_RESET = {
  ...WORLD_MODAL_RESET,
  ...CLOSED_HUD_POPOVERS,
  ...STANDUP_RESET,
  overviewMode: false,
} as const;

const WORLD_SESSION_RESET = {
  interactionMode: "closed",
  selectedActorId: null,
  selectedDistrictId: null,
  hoveredDistrictId: null,
  sharedTheaterArcId: null,
  districtContextMenu: null,
  emoteWheelOpen: false,
  skyQuickMenu: null,
  photoSnapshotPreview: null,
  pendingChatMention: null,
  ...CLOSED_HUD_POPOVERS,
  currentZone: null,
  ...CLOSED_WORLD_MODALS,
  questBoardInitialTab: null,
  questBoardInitialCommodoreId: null,
  questBoardInitialSection: null,
  outfitTarget: "admiral",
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
} as const;

const ENTRY_RESET = {
  entryStage: "idle" as WorldEntryStage,
  entryProgress: 0,
  entryCompletedCount: 0,
  entryTotalCount: 0,
  entryCanceling: false,
} as const;

function readDeviceWorldPrefs(store: KeyValueStore | null): DeviceWorldPrefs {
  return {
    soundMuted: readDeviceFlag(store, SOUND_MUTED_STORAGE_KEY),
    bgmEnabled: readDeviceFlag(store, BGM_ENABLED_STORAGE_KEY),
    ambientChatCollapsed: readDeviceFlag(store, AMBIENT_CHAT_COLLAPSED_STORAGE_KEY),
    minimapCollapsed: readDeviceFlag(store, MINIMAP_COLLAPSED_STORAGE_KEY),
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
    entryGeneration: 0,
    selectedActorId: null,
    nearActorId: null,
    interactionMode: "closed",
    inspectedObjectiveId: null,
    admiralActivityOpen: false,
    ...DRAWER_RETURN_RESET,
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
    outfitTarget: "admiral",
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
    auroraEnabled: DEFAULT_WORLD_AURORA_ENABLED,
    fishingPhase: "idle",
    lastFishCatch: null,
    caughtFishCounts: readInitialCaughtFishCounts(serverStore),
    releasedFishIds: readInitialReleasedFishIds(serverStore),
    mailboxReadKeys: readInitialMailboxReadKeys(serverStore),
    pinnedDestinations: readInitialPinnedDestinations(serverStore),
    wardrobeRead: !server,
    collection: undefined,
    wardrobe: { owned: [], outfits: {} },
    activityItems: {},
    activityRecords: {},
    activityNotes: {},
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

type CommodoreWorldField =
  | "giftHat"
  | "villageBiome"
  | "villageLandmark"
  | "villageEmblem"
  | "districtStyle"
  | "districtNote";

const COMMODORE_WORLD_FIELDS: readonly CommodoreWorldField[] = [
  "giftHat",
  "villageBiome",
  "villageLandmark",
  "villageEmblem",
  "districtStyle",
  "districtNote",
];

function createZeroWorldFieldRecord(): Record<TheWorldPersistedField, number> {
  return {
    weatherMode: 0,
    auroraEnabled: 0,
    unlockedStamps: 0,
    caughtFishCounts: 0,
    releasedFishIds: 0,
    operationFlag: 0,
    pinnedDestinations: 0,
    mailboxReadKeys: 0,
    focusDailySessions: 0,
    collection: 0,
    wardrobe: 0,
    activityItems: 0,
    activityRecords: 0,
    activityNotes: 0,
  };
}

interface PendingSseWorldState {
  readonly event: TheWorldEvent;
  readonly deferredFields: Set<TheWorldPersistedField>;
  readonly seqAtReceive: Partial<Record<TheWorldPersistedField, number>>;
  readonly activityClearGenAtReceive: number;
}

interface PendingSseCommodoreWorldState {
  readonly world: CommodoreWorldState;
  readonly deferredFields: Set<CommodoreWorldField>;
  readonly seqAtReceive: Partial<Record<CommodoreWorldField, number>>;
}

export interface WorldAdmiralScreenSpot {
  /** 발 가운데 viewport CSS 좌표. */
  readonly x: number;
  readonly y: number;
  /** 발에서 정수리까지의 화면 높이(CSS px). */
  readonly size: number;
}

export interface WorldAdmiralSpotReading {
  readonly spot: WorldAdmiralScreenSpot | null;
  readonly sceneHidden: boolean;
}

export interface WorldAdmiralHandoffBridge {
  readonly readSpot: () => WorldAdmiralSpotReading;
  readonly setHidden: (hidden: boolean) => void;
}

interface WorldBucket {
  state: WorldStoreSnapshot;
  admiralHandoffHidden: boolean;
  admiralHandoffBridge: WorldAdmiralHandoffBridge | null;
  lastAdmiralScreenSpot: WorldAdmiralScreenSpot | null;
  focusDailySessions: WorldFocusDailySessions | null;
  warRoomViewState: WorldWarRoomViewState;
  transitionTimer: ReturnType<typeof setTimeout> | null;
  coldBootReported: boolean;
  coldBootReady: boolean;
  entryDownloaded: boolean;
  suspendedBeforeReady: boolean;
  suspendedEntryStage: Exclude<WorldEntryStage, "idle" | "revealing" | "ready">;
  suspendedEntryProgress: number;
  suspendedEntryCompletedCount: number;
  suspendedEntryTotalCount: number;
  nonceCounter: number;
  devicePrefsRevision: number;
  worldStateLoaded: boolean;
  worldStateServerAvailable: boolean;
  commodoreWorldServerAvailable: boolean;
  readonly persistedWorldFields: Set<TheWorldPersistedField>;
  readonly migratedWorldFields: Set<TheWorldPersistedField>;
  readonly worldFieldSeq: Record<TheWorldPersistedField, number>;
  readonly worldFieldInflight: Record<TheWorldPersistedField, number>;
  activityStateUpdatedAt: number;
  activityClearGen: number;
  supportsWardrobe: boolean;
  propCheckPending: boolean;
  checkedInitialProps: boolean;
  activityWriteChain: Promise<void>;
  pendingSseWorldState: PendingSseWorldState | null;
  worldStateLoadPromise: Promise<TheWorldPersistedState | null> | null;
  readonly migratedCommodoreFields: Set<string>;
  readonly commodoreWorldSeq: Map<string, number>;
  readonly commodoreWorldInflight: Map<string, number>;
  readonly pendingSseCommodoreWorld: Map<string, PendingSseCommodoreWorldState>;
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

function resetColdBootTracking(bucket: WorldBucket): void {
  bucket.coldBootReported = false;
  bucket.coldBootReady = false;
  bucket.entryDownloaded = false;
  bucket.suspendedBeforeReady = false;
  bucket.suspendedEntryStage = "loading_module";
  bucket.suspendedEntryProgress = 0.04;
  bucket.suspendedEntryCompletedCount = 0;
  bucket.suspendedEntryTotalCount = 0;
}

const COMMODORE_EVENT_CHANNEL = "commodore";

function isWorldServerStoragePersisted(bucket: WorldBucket): boolean {
  return bucket.worldStateServerAvailable || bucket.commodoreWorldServerAvailable;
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

function clearLegacyServerKey(server: ServerStore, key: string): void {
  try {
    server.storage.set(key, null);
  } catch {
    // ignore storage write error
  }
  if (server.connection.kind === "home") {
    try {
      readDeviceStorage()?.set(key, null);
    } catch {
      // ignore storage write error
    }
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // ignore localStorage write error
    }
  }
}

function clearLegacyTheWorldField(server: ServerStore, field: TheWorldPersistedField): void {
  switch (field) {
    case "weatherMode":
      clearLegacyWeatherMode();
      break;
    case "auroraEnabled":
      clearLegacyAuroraEnabled();
      break;
    case "unlockedStamps":
      clearLegacyServerKey(server, UNLOCKED_STAMPS_STORAGE_KEY);
      break;
    case "caughtFishCounts":
      clearLegacyServerKey(server, CAUGHT_FISH_STORAGE_KEY);
      break;
    case "releasedFishIds":
      clearLegacyServerKey(server, RELEASED_FISH_STORAGE_KEY);
      break;
    case "operationFlag":
      clearLegacyServerKey(server, OPERATION_FLAG_STORAGE_KEY);
      break;
    case "pinnedDestinations":
      clearLegacyServerKey(server, PINNED_DESTINATIONS_STORAGE_KEY);
      break;
    case "mailboxReadKeys":
      clearLegacyServerKey(server, MAILBOX_READ_KEYS_STORAGE_KEY);
      break;
    case "focusDailySessions":
      clearLegacyServerKey(server, FOCUS_DAILY_SESSIONS_STORAGE_KEY);
      break;
    case "collection":
    case "wardrobe":
    case "activityItems":
    case "activityRecords":
    case "activityNotes":
      break;
  }
}

function pruneJsonRecordInStore(
  store: KeyValueStore | null,
  key: string,
  shouldDelete: (entryKey: string) => boolean,
): void {
  if (!store) return;
  try {
    const raw = store.get(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      store.set(key, null);
      return;
    }
    let mutated = false;
    const next: Record<string, unknown> = {};
    for (const [entryKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (shouldDelete(entryKey)) {
        mutated = true;
      } else {
        next[entryKey] = value;
      }
    }
    if (!mutated) return;
    store.set(key, Object.keys(next).length > 0 ? JSON.stringify(next) : null);
  } catch {
    // ignore storage errors
  }
}

function pruneJsonRecordInWindowLocalStorage(
  key: string,
  shouldDelete: (entryKey: string) => boolean,
): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      window.localStorage.removeItem(key);
      return;
    }
    let mutated = false;
    const next: Record<string, unknown> = {};
    for (const [entryKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (shouldDelete(entryKey)) {
        mutated = true;
      } else {
        next[entryKey] = value;
      }
    }
    if (!mutated) return;
    if (Object.keys(next).length > 0) {
      window.localStorage.setItem(key, JSON.stringify(next));
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore localStorage errors
  }
}

function clearLegacyCommodoreField(
  server: ServerStore,
  commodoreId: string,
  field: CommodoreWorldField,
): void {
  const keyMap: Record<CommodoreWorldField, string> = {
    giftHat: COMMODORE_GIFTS_STORAGE_KEY,
    villageBiome: VILLAGE_BIOMES_STORAGE_KEY,
    villageLandmark: VILLAGE_LANDMARKS_STORAGE_KEY,
    villageEmblem: VILLAGE_EMBLEMS_STORAGE_KEY,
    districtStyle: DISTRICT_STYLES_STORAGE_KEY,
    districtNote: DISTRICT_NOTES_STORAGE_KEY,
  };
  const storageKey = keyMap[field];
  const isDistrictField = field === "districtStyle" || field === "districtNote";
  const shouldDelete = (entryKey: string): boolean =>
    isDistrictField
      ? parseWorldDistrictId(entryKey)?.commodoreId === commodoreId
      : entryKey === commodoreId;
  pruneJsonRecordInStore(server.storage, storageKey, shouldDelete);
  if (server.connection.kind === "home") {
    pruneJsonRecordInStore(readDeviceStorage(), storageKey, shouldDelete);
    pruneJsonRecordInWindowLocalStorage(storageKey, shouldDelete);
  }
}

function resolvePersistedFieldsFromResponse(
  data: { readonly persisted?: boolean; readonly persistedFields?: readonly TheWorldPersistedField[] },
): readonly TheWorldPersistedField[] {
  if (Array.isArray(data.persistedFields)) {
    return data.persistedFields.filter((f): f is TheWorldPersistedField =>
      (THE_WORLD_PERSISTED_FIELDS as readonly string[]).includes(f),
    );
  }
  return data.persisted === true ? ["weatherMode"] : [];
}

function readLegacyTheWorldMigrationPatch(
  server: ServerStore,
  persistedSet: ReadonlySet<TheWorldPersistedField>,
  skipFields: ReadonlySet<TheWorldPersistedField>,
): TheWorldStatePatch {
  const patch: Record<string, unknown> = {};
  const store = server.storage;

  if (!persistedSet.has("weatherMode") && !skipFields.has("weatherMode")) {
    const legacy = readLegacyWeatherModeRaw();
    if (legacy !== null) patch.weatherMode = legacy;
  }
  if (!persistedSet.has("auroraEnabled") && !skipFields.has("auroraEnabled")) {
    const legacy = readLegacyAuroraEnabledRaw();
    if (legacy !== null) patch.auroraEnabled = legacy;
  }
  if (!persistedSet.has("unlockedStamps") && !skipFields.has("unlockedStamps")) {
    const legacy = readInitialUnlockedStamps(store);
    if (legacy.length > 0) patch.unlockedStamps = legacy;
  }
  if (!persistedSet.has("caughtFishCounts") && !skipFields.has("caughtFishCounts")) {
    const legacy = readInitialCaughtFishCounts(store);
    if (Object.keys(legacy).length > 0) patch.caughtFishCounts = legacy;
  }
  if (!persistedSet.has("releasedFishIds") && !skipFields.has("releasedFishIds")) {
    const legacy = readInitialReleasedFishIds(store);
    if (legacy.length > 0) patch.releasedFishIds = legacy;
  }
  if (!persistedSet.has("operationFlag") && !skipFields.has("operationFlag")) {
    const legacy = readInitialOperationFlag(store);
    if (legacy !== null) patch.operationFlag = legacy;
  }
  if (!persistedSet.has("pinnedDestinations") && !skipFields.has("pinnedDestinations")) {
    const legacy = readInitialPinnedDestinations(store);
    if (legacy.length > 0) patch.pinnedDestinations = legacy;
  }
  if (!persistedSet.has("mailboxReadKeys") && !skipFields.has("mailboxReadKeys")) {
    const legacy = readInitialMailboxReadKeys(store);
    if (legacy.length > 0) patch.mailboxReadKeys = legacy;
  }
  if (!persistedSet.has("focusDailySessions") && !skipFields.has("focusDailySessions")) {
    const legacy = readLegacyFocusDailySessions(store);
    if (legacy !== null && legacy.count > 0) patch.focusDailySessions = legacy;
  }

  return patch as TheWorldStatePatch;
}

function hasPendingLegacyWorldMigration(server: ServerStore, bucket: WorldBucket): boolean {
  const patch = readLegacyTheWorldMigrationPatch(
    server,
    bucket.persistedWorldFields,
    bucket.migratedWorldFields,
  );
  return Object.keys(patch).length > 0;
}

function isActivityPersistedField(field: TheWorldPersistedField): boolean {
  return field === "collection" || field === "wardrobe" || field === "activityItems" || field === "activityRecords" || field === "activityNotes";
}

function resolveResponseUpdatedAt(
  responseUpdatedAt: number | undefined,
  serverState: TheWorldPersistedState,
): number {
  if (typeof responseUpdatedAt === "number" && Number.isFinite(responseUpdatedAt) && responseUpdatedAt >= 0) {
    return responseUpdatedAt;
  }
  if (typeof serverState.updatedAt === "number" && Number.isFinite(serverState.updatedAt) && serverState.updatedAt >= 0) {
    return serverState.updatedAt;
  }
  return -1;
}

function applyTheWorldFieldsToBucket(
  server: ServerStore,
  bucket: WorldBucket,
  serverState: TheWorldPersistedState,
  persistedFields: readonly TheWorldPersistedField[],
  options: {
    readonly fieldsToApply: readonly TheWorldPersistedField[];
    readonly expectedSeqs?: Partial<Record<TheWorldPersistedField, number>>;
    readonly fromSse?: boolean;
    readonly responseUpdatedAt?: number;
    readonly expectedActivityClearGen?: number;
  },
): void {
  if (bucket.disposed) return;
  for (const field of persistedFields) {
    bucket.persistedWorldFields.add(field);
    clearLegacyTheWorldField(server, field);
  }
  const cur = bucket.state;
  const next: Record<string, unknown> = { ...cur };
  let changed = false;
  const effectiveUpdatedAt = resolveResponseUpdatedAt(options.responseUpdatedAt, serverState);
  let appliedActivityField = false;

  for (const field of options.fieldsToApply) {
    const isActivityField = isActivityPersistedField(field);
    if (isActivityField) {
      if (
        options.expectedActivityClearGen !== undefined
        && bucket.activityClearGen !== options.expectedActivityClearGen
      ) {
        continue;
      }
      if (
        effectiveUpdatedAt >= 0
        && bucket.activityStateUpdatedAt >= 0
        && effectiveUpdatedAt < bucket.activityStateUpdatedAt
      ) {
        continue;
      }
      if (options.fromSse && bucket.worldFieldInflight[field] > 0) {
        continue;
      }
      appliedActivityField = true;
    } else if (options.fromSse) {
      if (bucket.worldFieldInflight[field] > 0) continue;
      if (
        options.expectedSeqs
        && options.expectedSeqs[field] !== undefined
        && bucket.worldFieldSeq[field] !== options.expectedSeqs[field]
      ) {
        continue;
      }
      bucket.worldFieldSeq[field] += 1;
    } else if (
      options.expectedSeqs
      && options.expectedSeqs[field] !== undefined
      && bucket.worldFieldSeq[field] !== options.expectedSeqs[field]
    ) {
      continue;
    }
    switch (field) {
      case "weatherMode": {
        const val = sanitizeWorldWeatherMode(serverState.weatherMode, DEFAULT_WORLD_WEATHER_MODE);
        if (cur.weatherMode !== val) {
          next.weatherMode = val;
          changed = true;
        }
        break;
      }
      case "auroraEnabled": {
        const val = typeof serverState.auroraEnabled === "boolean"
          ? serverState.auroraEnabled
          : DEFAULT_WORLD_AURORA_ENABLED;
        if (cur.auroraEnabled !== val) {
          next.auroraEnabled = val;
          changed = true;
        }
        break;
      }
      case "unlockedStamps": {
        const val = sanitizeWorldUnlockedStamps(serverState.unlockedStamps) ?? [];
        if (!areStringArraysEqual(cur.unlockedStamps, val)) {
          next.unlockedStamps = val;
          changed = true;
        }
        break;
      }
      case "caughtFishCounts": {
        const val = sanitizeWorldCaughtFishCounts(serverState.caughtFishCounts) ?? {};
        if (!areNumberRecordsEqual(cur.caughtFishCounts, val)) {
          next.caughtFishCounts = val;
          changed = true;
        }
        break;
      }
      case "releasedFishIds": {
        const val = sanitizeWorldReleasedFishIds(serverState.releasedFishIds) ?? [];
        if (!areStringArraysEqual(cur.releasedFishIds, val)) {
          next.releasedFishIds = val;
          changed = true;
        }
        break;
      }
      case "operationFlag": {
        const val = sanitizeWorldOperationFlag(serverState.operationFlag) ?? null;
        if (!areOperationFlagsEqual(cur.operationFlag, val)) {
          next.operationFlag = val;
          changed = true;
        }
        break;
      }
      case "pinnedDestinations": {
        const val = sanitizeWorldPinnedDestinations(serverState.pinnedDestinations) ?? [];
        if (!areStringArraysEqual(cur.pinnedDestinations, val)) {
          next.pinnedDestinations = val;
          changed = true;
        }
        break;
      }
      case "mailboxReadKeys": {
        const val = sanitizeWorldMailboxReadKeys(serverState.mailboxReadKeys) ?? [];
        if (!areStringArraysEqual(cur.mailboxReadKeys, val)) {
          next.mailboxReadKeys = val;
          changed = true;
        }
        break;
      }
      case "focusDailySessions": {
        const sanitized = sanitizeWorldFocusDailySessions(serverState.focusDailySessions) ?? null;
        bucket.focusDailySessions = sanitized;
        const todayCount = projectFocusTodaySessions(sanitized);
        if (cur.focusTodaySessions !== todayCount) {
          next.focusTodaySessions = todayCount;
          changed = true;
        }
        break;
      }
      case "collection": {
        if (JSON.stringify(cur.collection) !== JSON.stringify(serverState.collection)) {
          next.collection = serverState.collection;
          changed = true;
        }
        break;
      }
      case "wardrobe": {
        if (!cur.wardrobeRead) {
          next.wardrobeRead = true;
          changed = true;
        }
        bucket.supportsWardrobe = serverState.wardrobe !== undefined;
        const val = sanitizeWorldWardrobe(serverState.wardrobe);
        if (JSON.stringify(cur.wardrobe) !== JSON.stringify(val)) {
          next.wardrobe = val;
          changed = true;
        }
        break;
      }
      case "activityItems": {
        const val = sanitizeWorldActivityItems(serverState.activityItems) ?? {};
        if (!areNumberRecordsEqual(cur.activityItems, val)) {
          next.activityItems = val;
          changed = true;
        }
        break;
      }
      case "activityRecords": {
        const val = sanitizeWorldActivityRecords(serverState.activityRecords) ?? {};
        if (!areNumberRecordsEqual(cur.activityRecords, val)) {
          next.activityRecords = val;
          changed = true;
        }
        break;
      }
      case "activityNotes": {
        const val = sanitizeWorldActivityNotes(serverState.activityNotes) ?? {};
        if (!areStringRecordsEqual(cur.activityNotes, val)) {
          next.activityNotes = val;
          changed = true;
        }
        break;
      }
    }
  }

  if (appliedActivityField && effectiveUpdatedAt > bucket.activityStateUpdatedAt) {
    bucket.activityStateUpdatedAt = effectiveUpdatedAt;
  }

  if (changed) {
    bucket.state = next as unknown as WorldStoreSnapshot;
    emitBucket(bucket, server);
  }
}

function reconcilePendingSseWorldState(server: ServerStore, bucket: WorldBucket): void {
  if (bucket.disposed || !bucket.pendingSseWorldState) return;
  const pending = bucket.pendingSseWorldState;
  const readyFields: TheWorldPersistedField[] = [];
  for (const field of pending.deferredFields) {
    if (bucket.worldFieldInflight[field] === 0) {
      readyFields.push(field);
    }
  }
  if (readyFields.length === 0) return;
  for (const field of readyFields) {
    pending.deferredFields.delete(field);
  }
  if (pending.deferredFields.size === 0) {
    bucket.pendingSseWorldState = null;
  }
  const persistedFields = resolvePersistedFieldsFromResponse(pending.event);
  applyTheWorldFieldsToBucket(server, bucket, pending.event.state, persistedFields, {
    fieldsToApply: readyFields,
    expectedSeqs: pending.seqAtReceive,
    fromSse: true,
    responseUpdatedAt: pending.event.updatedAt,
    expectedActivityClearGen: pending.activityClearGenAtReceive,
  });
}

function isRetryableMigrationStatus(status: number): boolean {
  return status === 0 || status === 403 || status === 408 || status === 429 || status >= 500;
}

async function persistWorldStatePatchToServer(
  server: ServerStore,
  bucket: WorldBucket,
  patch: TheWorldStatePatch,
  options?: {
    readonly ifUnset?: boolean;
    readonly expectedSeqs?: Partial<Record<TheWorldPersistedField, number>>;
  },
): Promise<{ readonly response: TheWorldStateResponse | null; readonly status: number }> {
  if (bucket.disposed || !server.isOpen() || server.isReadOnly()) {
    return { response: null, status: 0 };
  }
  const patchRecord = patch as Partial<Record<TheWorldPersistedField, unknown>>;
  const touchedFields = THE_WORLD_PERSISTED_FIELDS.filter(
    (field) => Object.hasOwn(patchRecord, field) && patchRecord[field] !== undefined,
  );
  if (touchedFields.length === 0) return { response: null, status: 0 };

  const expectedSeqs: Partial<Record<TheWorldPersistedField, number>> = {};
  for (const field of touchedFields) {
    expectedSeqs[field] = options?.expectedSeqs?.[field] ?? bucket.worldFieldSeq[field];
    bucket.worldFieldInflight[field] += 1;
  }

  try {
    const res = await server.request(THE_WORLD_STATE_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(options?.ifUnset ? { ...patch, ifUnset: true } : patch),
    });
    if (!res.ok || bucket.disposed) {
      return { response: null, status: res.status };
    }
    const data = await res.json() as TheWorldStateResponse;
    if (bucket.disposed || !data?.state) {
      return { response: null, status: res.status };
    }
    bucket.worldStateServerAvailable = true;
    bucket.worldStateLoaded = true;
    const persistedFields = resolvePersistedFieldsFromResponse(data);
    applyTheWorldFieldsToBucket(server, bucket, data.state, persistedFields, {
      fieldsToApply: touchedFields,
      expectedSeqs,
    });
    return { response: data, status: res.status };
  } catch {
    return { response: null, status: 0 };
  } finally {
    for (const field of touchedFields) {
      bucket.worldFieldInflight[field] = Math.max(0, bucket.worldFieldInflight[field] - 1);
    }
    reconcilePendingSseWorldState(server, bucket);
  }
}

function commodoreFieldKey(commodoreId: string, field: CommodoreWorldField): string {
  return `${commodoreId}:${field}`;
}

function getCommodoreWorldSeq(bucket: WorldBucket, commodoreId: string, field: CommodoreWorldField): number {
  return bucket.commodoreWorldSeq.get(commodoreFieldKey(commodoreId, field)) ?? 0;
}

function bumpCommodoreWorldSeq(bucket: WorldBucket, commodoreId: string, field: CommodoreWorldField): number {
  const key = commodoreFieldKey(commodoreId, field);
  const next = (bucket.commodoreWorldSeq.get(key) ?? 0) + 1;
  bucket.commodoreWorldSeq.set(key, next);
  return next;
}

function getCommodoreWorldInflight(bucket: WorldBucket, commodoreId: string, field: CommodoreWorldField): number {
  return bucket.commodoreWorldInflight.get(commodoreFieldKey(commodoreId, field)) ?? 0;
}

function applyCommodoreWorldToBucket(
  server: ServerStore,
  bucket: WorldBucket,
  commodoreId: string,
  world: CommodoreWorldState | undefined,
  options?: {
    readonly fieldsToApply?: readonly CommodoreWorldField[];
    readonly expectedSeqs?: Partial<Record<CommodoreWorldField, number>>;
    readonly fromSse?: boolean;
    readonly clearUnset?: boolean;
  },
): void {
  if (bucket.disposed || !commodoreId) return;
  const fields = options?.fieldsToApply ?? COMMODORE_WORLD_FIELDS;
  const cur = bucket.state;
  let nextGifts = cur.commodoreGifts;
  let nextBiomes = cur.villageBiomes;
  let nextLandmarks = cur.villageLandmarks;
  let nextEmblems = cur.villageEmblems;
  let nextDistrictStyles = cur.districtStyles;
  let nextDistrictNotes = cur.districtNotes;
  let changed = false;

  for (const field of fields) {
    const hasField = Boolean(world && Object.hasOwn(world, field) && world[field] !== undefined);
    if (!hasField && !options?.clearUnset) continue;
    if (options?.fromSse) {
      if (getCommodoreWorldInflight(bucket, commodoreId, field) > 0) continue;
      if (
        options.expectedSeqs
        && options.expectedSeqs[field] !== undefined
        && getCommodoreWorldSeq(bucket, commodoreId, field) !== options.expectedSeqs[field]
      ) {
        continue;
      }
      bumpCommodoreWorldSeq(bucket, commodoreId, field);
    } else if (
      options?.expectedSeqs
      && options.expectedSeqs[field] !== undefined
      && getCommodoreWorldSeq(bucket, commodoreId, field) !== options.expectedSeqs[field]
    ) {
      continue;
    }

    if (hasField) {
      clearLegacyCommodoreField(server, commodoreId, field);
    }

    switch (field) {
      case "giftHat": {
        const normalized = isWorldAdmiralHat(world?.giftHat) ? world.giftHat : null;
        const currentVal = nextGifts[commodoreId] ?? null;
        if (currentVal !== normalized) {
          const copy: Record<string, WorldAdmiralHat> = { ...nextGifts };
          if (normalized === null) delete copy[commodoreId];
          else copy[commodoreId] = normalized;
          nextGifts = copy;
          changed = true;
        }
        break;
      }
      case "villageBiome": {
        const normalized = isWorldVillageBiome(world?.villageBiome) ? world.villageBiome : null;
        const currentVal = nextBiomes[commodoreId] ?? null;
        if (currentVal !== normalized) {
          const copy: Record<string, WorldVillageBiome> = { ...nextBiomes };
          if (normalized === null) delete copy[commodoreId];
          else copy[commodoreId] = normalized;
          nextBiomes = copy;
          changed = true;
        }
        break;
      }
      case "villageLandmark": {
        const normalized = isWorldVillageLandmark(world?.villageLandmark) ? world.villageLandmark : null;
        const currentVal = nextLandmarks[commodoreId] ?? null;
        if (currentVal !== normalized) {
          const copy: Record<string, WorldVillageLandmark> = { ...nextLandmarks };
          if (normalized === null) delete copy[commodoreId];
          else copy[commodoreId] = normalized;
          nextLandmarks = copy;
          changed = true;
        }
        break;
      }
      case "villageEmblem": {
        const normalized = isWorldVillageEmblem(world?.villageEmblem) ? world.villageEmblem : null;
        const currentVal = nextEmblems[commodoreId] ?? null;
        if (currentVal !== normalized) {
          const copy: Record<string, WorldVillageEmblem> = { ...nextEmblems };
          if (normalized === null) delete copy[commodoreId];
          else copy[commodoreId] = normalized;
          nextEmblems = copy;
          changed = true;
        }
        break;
      }
      case "districtStyle": {
        const sanitized = sanitizeCommodoreDistrictStyles(world?.districtStyle) ?? {};
        const rebuilt: Record<string, WorldDistrictStyleVariant> = {};
        for (const [k, v] of Object.entries(nextDistrictStyles)) {
          if (parseWorldDistrictId(k)?.commodoreId !== commodoreId) {
            rebuilt[k] = v;
          }
        }
        for (const [theaterId, variant] of Object.entries(sanitized)) {
          rebuilt[formatWorldDistrictId(commodoreId, theaterId)] = variant;
        }
        if (!areNumberRecordsEqual(nextDistrictStyles, rebuilt)) {
          nextDistrictStyles = rebuilt;
          changed = true;
        }
        break;
      }
      case "districtNote": {
        const sanitized = sanitizeCommodoreDistrictNotes(world?.districtNote) ?? {};
        const rebuilt: Record<string, string> = {};
        for (const [k, v] of Object.entries(nextDistrictNotes)) {
          if (parseWorldDistrictId(k)?.commodoreId !== commodoreId) {
            rebuilt[k] = v;
          }
        }
        for (const [theaterId, note] of Object.entries(sanitized)) {
          rebuilt[formatWorldDistrictId(commodoreId, theaterId)] = note;
        }
        if (!areStringRecordsEqual(nextDistrictNotes, rebuilt)) {
          nextDistrictNotes = rebuilt;
          changed = true;
        }
        break;
      }
    }
  }

  if (changed) {
    bucket.state = {
      ...cur,
      commodoreGifts: nextGifts,
      villageBiomes: nextBiomes,
      villageLandmarks: nextLandmarks,
      villageEmblems: nextEmblems,
      districtStyles: nextDistrictStyles,
      districtNotes: nextDistrictNotes,
    };
    emitBucket(bucket, server);
  }
}

function reconcilePendingSseCommodoreWorld(
  server: ServerStore,
  bucket: WorldBucket,
  commodoreId: string,
): void {
  if (bucket.disposed) return;
  const pending = bucket.pendingSseCommodoreWorld.get(commodoreId);
  if (!pending) return;
  const readyFields: CommodoreWorldField[] = [];
  for (const field of pending.deferredFields) {
    if (getCommodoreWorldInflight(bucket, commodoreId, field) === 0) {
      readyFields.push(field);
    }
  }
  if (readyFields.length === 0) return;
  for (const field of readyFields) {
    pending.deferredFields.delete(field);
  }
  if (pending.deferredFields.size === 0) {
    bucket.pendingSseCommodoreWorld.delete(commodoreId);
  }
  applyCommodoreWorldToBucket(server, bucket, commodoreId, pending.world, {
    fieldsToApply: readyFields,
    expectedSeqs: pending.seqAtReceive,
    fromSse: true,
  });
}

function pruneRemovedCommodoreFromBucket(
  server: ServerStore,
  bucket: WorldBucket,
  commodoreId: string,
): void {
  if (bucket.disposed || !commodoreId) return;
  bucket.pendingSseCommodoreWorld.delete(commodoreId);
  for (const field of COMMODORE_WORLD_FIELDS) {
    bumpCommodoreWorldSeq(bucket, commodoreId, field);
    clearLegacyCommodoreField(server, commodoreId, field);
  }
  applyCommodoreWorldToBucket(server, bucket, commodoreId, undefined, { clearUnset: true });
}

type CommodoreWorldPatchInput = Omit<CommodoreWorldInput, "commodoreId" | "ifUnset">;

async function persistCommodoreWorldPatchToServer(
  server: ServerStore,
  bucket: WorldBucket,
  commodoreId: string,
  patch: CommodoreWorldPatchInput,
  options?: {
    readonly ifUnset?: boolean;
    readonly expectedSeqs?: Partial<Record<CommodoreWorldField, number>>;
  },
): Promise<{ readonly response: CommodoreWorldResponse | null; readonly status: number }> {
  // 마을 모양과 선물은 사령관의 것이라 그 사령관이 사는 머신에 저장한다.
  const home = serverOfCommodore(commodoreId) ?? server;
  if (bucket.disposed || !commodoreId || !home.isOpen() || home.isReadOnly()) {
    return { response: null, status: 0 };
  }
  const touchedFields = COMMODORE_WORLD_FIELDS.filter(
    (field) => Object.hasOwn(patch, field) && patch[field] !== undefined,
  );
  if (touchedFields.length === 0) return { response: null, status: 0 };

  const expectedSeqs: Partial<Record<CommodoreWorldField, number>> = {};
  for (const field of touchedFields) {
    expectedSeqs[field] = options?.expectedSeqs?.[field] ?? getCommodoreWorldSeq(bucket, commodoreId, field);
    const key = commodoreFieldKey(commodoreId, field);
    bucket.commodoreWorldInflight.set(key, (bucket.commodoreWorldInflight.get(key) ?? 0) + 1);
  }

  try {
    // 모자를 여는 스탬프는 대표의 도감에 있어 다른 머신은 그 수를 모른다. 옛 버전은 모르는 칸을 거절하므로 스탬프가 드는 모자에만 싣는다.
    const needsLeadStamps = home !== server && Boolean(patch.giftHat) && requiredWorldStamps(patch.giftHat!) > 0;
    const body: CommodoreWorldInput = {
      commodoreId,
      ...patch,
      ...(options?.ifUnset ? { ifUnset: true } : {}),
      ...(needsLeadStamps ? { leadStamps: bucket.state.unlockedStamps.length } : {}),
    };
    const res = await home.request(COMMODORE_ROUTES.world, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok || bucket.disposed) return { response: null, status: res.status };
    const data = await res.json() as CommodoreWorldResponse;
    if (bucket.disposed) return { response: null, status: res.status };
    bucket.commodoreWorldServerAvailable = true;
    applyCommodoreWorldToBucket(server, bucket, commodoreId, data?.state?.world, {
      fieldsToApply: touchedFields,
      expectedSeqs,
    });
    return { response: data, status: res.status };
  } catch {
    // 네트워크·읽기 전용·404 환경에서는 로컬 상태를 유지한다.
    return { response: null, status: 0 };
  } finally {
    for (const field of touchedFields) {
      const key = commodoreFieldKey(commodoreId, field);
      const next = Math.max(0, (bucket.commodoreWorldInflight.get(key) ?? 1) - 1);
      if (next === 0) bucket.commodoreWorldInflight.delete(key);
      else bucket.commodoreWorldInflight.set(key, next);
    }
    reconcilePendingSseCommodoreWorld(server, bucket, commodoreId);
  }
}

async function loadWorldServerState(
  server: ServerStore,
  bucket: WorldBucket,
  options?: { readonly force?: boolean },
): Promise<TheWorldPersistedState | null> {
  if (bucket.disposed || !server.isOpen()) return null;
  if (bucket.worldStateLoadPromise && !options?.force) return bucket.worldStateLoadPromise;
  const seqBefore: Record<TheWorldPersistedField, number> = { ...bucket.worldFieldSeq };
  const activityClearGenBefore = bucket.activityClearGen;
  let promise: Promise<TheWorldPersistedState | null> | null = null;
  promise = (async (): Promise<TheWorldPersistedState | null> => {
    try {
      const res = await server.request(THE_WORLD_STATE_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!res.ok || bucket.disposed) return null;
      const data = await res.json() as TheWorldStateResponse;
      if (bucket.disposed || !data?.state) return null;
      bucket.worldStateServerAvailable = true;
      bucket.worldStateLoaded = true;

      const persistedFields = resolvePersistedFieldsFromResponse(data);
      const persistedSet = new Set<TheWorldPersistedField>(persistedFields);
      bucket.persistedWorldFields.clear();
      for (const field of persistedSet) {
        bucket.persistedWorldFields.add(field);
      }

      const legacyPatch = readLegacyTheWorldMigrationPatch(
        server,
        persistedSet,
        bucket.migratedWorldFields,
      );
      const legacyRecord = legacyPatch as Partial<Record<TheWorldPersistedField, unknown>>;
      const legacyFields = THE_WORLD_PERSISTED_FIELDS.filter(
        (field) => Object.hasOwn(legacyRecord, field) && legacyRecord[field] !== undefined,
      );
      const legacyFieldSet = new Set<TheWorldPersistedField>(legacyFields);

      // 이미 서버에 영속된 필드와 레거시 대기값이 없는 필드는 즉시 서버 응답으로 반영한다.
      const immediateFields = THE_WORLD_PERSISTED_FIELDS.filter(
        (field) => persistedSet.has(field) || !legacyFieldSet.has(field),
      );
      applyTheWorldFieldsToBucket(server, bucket, data.state, persistedFields, {
        fieldsToApply: immediateFields,
        expectedSeqs: seqBefore,
        responseUpdatedAt: data.updatedAt,
        expectedActivityClearGen: activityClearGenBefore,
      });

      if (legacyFields.length > 0 && isTheWorldExperimentEnabled() && !server.isReadOnly()) {
        const eligiblePatch: Record<string, unknown> = {};
        const eligibleFields: TheWorldPersistedField[] = [];
        for (const field of legacyFields) {
          if (seqBefore[field] !== bucket.worldFieldSeq[field]) continue;
          eligiblePatch[field] = legacyRecord[field];
          eligibleFields.push(field);
          bucket.migratedWorldFields.add(field);
        }
        if (eligibleFields.length > 0) {
          const { response: saved, status } = await persistWorldStatePatchToServer(
            server,
            bucket,
            eligiblePatch as TheWorldStatePatch,
            { ifUnset: true, expectedSeqs: seqBefore },
          );
          if (bucket.disposed) return null;
          if (!saved && isRetryableMigrationStatus(status)) {
            for (const field of eligibleFields) {
              bucket.migratedWorldFields.delete(field);
            }
          }
          if (saved?.state) {
            return saved.state;
          }
        }
      }

      return data.state;
    } catch {
      return null;
    } finally {
      if (bucket.worldStateLoadPromise === promise) {
        bucket.worldStateLoadPromise = null;
      }
    }
  })();
  bucket.worldStateLoadPromise = promise;
  return promise;
}

function syncCommodoreWorldFromServerList(server: ServerStore, bucket: WorldBucket): void {
  if (bucket.disposed || !commodoreListLoaded(server)) return;
  const rows = readCommodoreList(server);
  const legacyGifts = readInitialCommodoreGifts(server.storage);
  const legacyBiomes = readInitialVillageBiomes(server.storage);
  const legacyLandmarks = readInitialVillageLandmarks(server.storage);
  const legacyEmblems = readInitialVillageEmblems(server.storage);
  const legacyDistrictStyles = readInitialDistrictStyles(server.storage);
  const legacyDistrictNotes = readInitialDistrictNotes(server.storage);

  const legacyStylesByCommodore = new Map<string, Record<string, WorldDistrictStyleVariant>>();
  for (const [districtId, variant] of Object.entries(legacyDistrictStyles)) {
    const parsed = parseWorldDistrictId(districtId);
    if (!parsed) continue;
    let map = legacyStylesByCommodore.get(parsed.commodoreId);
    if (!map) {
      map = {};
      legacyStylesByCommodore.set(parsed.commodoreId, map);
    }
    map[parsed.theaterId] = variant;
  }

  const legacyNotesByCommodore = new Map<string, Record<string, string>>();
  for (const [districtId, note] of Object.entries(legacyDistrictNotes)) {
    const parsed = parseWorldDistrictId(districtId);
    if (!parsed) continue;
    let map = legacyNotesByCommodore.get(parsed.commodoreId);
    if (!map) {
      map = {};
      legacyNotesByCommodore.set(parsed.commodoreId, map);
    }
    map[parsed.theaterId] = note;
  }

  for (const row of rows) {
    const world = row.world;
    if (world !== undefined) {
      bucket.commodoreWorldServerAvailable = true;
    }
    const fieldsToApply: CommodoreWorldField[] = [];
    const fieldsToClear: CommodoreWorldField[] = [];
    const migrationPatch: Record<string, unknown> = {};
    const migrationFields: CommodoreWorldField[] = [];
    const expectedSeqs: Partial<Record<CommodoreWorldField, number>> = {};

    for (const field of COMMODORE_WORLD_FIELDS) {
      if (getCommodoreWorldInflight(bucket, row.commodoreId, field) > 0) continue;
      const hasServerField = Boolean(world && Object.hasOwn(world, field) && world[field] !== undefined);
      if (hasServerField) {
        fieldsToApply.push(field);
        continue;
      }

      let legacyVal: unknown = undefined;
      switch (field) {
        case "giftHat":
          if (isWorldAdmiralHat(legacyGifts[row.commodoreId])) legacyVal = legacyGifts[row.commodoreId];
          break;
        case "villageBiome":
          if (isWorldVillageBiome(legacyBiomes[row.commodoreId])) legacyVal = legacyBiomes[row.commodoreId];
          break;
        case "villageLandmark":
          if (isWorldVillageLandmark(legacyLandmarks[row.commodoreId])) legacyVal = legacyLandmarks[row.commodoreId];
          break;
        case "villageEmblem":
          if (isWorldVillageEmblem(legacyEmblems[row.commodoreId])) legacyVal = legacyEmblems[row.commodoreId];
          break;
        case "districtStyle": {
          const map = legacyStylesByCommodore.get(row.commodoreId);
          if (map && Object.keys(map).length > 0) legacyVal = map;
          break;
        }
        case "districtNote": {
          const map = legacyNotesByCommodore.get(row.commodoreId);
          if (map && Object.keys(map).length > 0) legacyVal = map;
          break;
        }
      }

      if (legacyVal !== undefined) {
        const key = commodoreFieldKey(row.commodoreId, field);
        if (!bucket.migratedCommodoreFields.has(key) && server.isOpen() && !server.isReadOnly()) {
          bucket.migratedCommodoreFields.add(key);
          migrationPatch[field] = legacyVal;
          migrationFields.push(field);
          expectedSeqs[field] = getCommodoreWorldSeq(bucket, row.commodoreId, field);
        }
      } else if (isWorldServerStoragePersisted(bucket)) {
        fieldsToClear.push(field);
      }
    }

    if (fieldsToApply.length > 0) {
      applyCommodoreWorldToBucket(server, bucket, row.commodoreId, world, {
        fieldsToApply,
      });
    }
    if (fieldsToClear.length > 0) {
      applyCommodoreWorldToBucket(server, bucket, row.commodoreId, undefined, {
        fieldsToApply: fieldsToClear,
        clearUnset: true,
      });
    }
    if (migrationFields.length > 0) {
      void persistCommodoreWorldPatchToServer(
        server,
        bucket,
        row.commodoreId,
        migrationPatch as CommodoreWorldPatchInput,
        { ifUnset: true, expectedSeqs },
      ).then(({ response, status }) => {
        if (!bucket.disposed && !response && isRetryableMigrationStatus(status)) {
          for (const field of migrationFields) {
            bucket.migratedCommodoreFields.delete(commodoreFieldKey(row.commodoreId, field));
          }
        }
      });
    }
  }
}

function handleTheWorldSseEvent(server: ServerStore, bucket: WorldBucket, payload: unknown): void {
  if (bucket.disposed || !payload || typeof payload !== "object") return;
  const event = payload as TheWorldEvent;
  if (event.op !== "state" || !event.state) return;
  bucket.worldStateServerAvailable = true;
  bucket.worldStateLoaded = true;
  const persistedFields = resolvePersistedFieldsFromResponse(event);
  const persistedSet = new Set<TheWorldPersistedField>(persistedFields);
  const legacyPatch = readLegacyTheWorldMigrationPatch(
    server,
    persistedSet,
    bucket.migratedWorldFields,
  );
  const legacyRecord = legacyPatch as Partial<Record<TheWorldPersistedField, unknown>>;
  const fieldsToApply = THE_WORLD_PERSISTED_FIELDS.filter(
    (field) => persistedSet.has(field) || !(Object.hasOwn(legacyRecord, field) && legacyRecord[field] !== undefined),
  );
  const deferredFields = new Set<TheWorldPersistedField>(bucket.pendingSseWorldState?.deferredFields ?? []);
  const seqAtReceive: Partial<Record<TheWorldPersistedField, number>> = {
    ...(bucket.pendingSseWorldState?.seqAtReceive ?? {}),
  };
  for (const field of fieldsToApply) {
    if (bucket.worldFieldInflight[field] > 0) {
      deferredFields.add(field);
      seqAtReceive[field] = bucket.worldFieldSeq[field];
    } else {
      deferredFields.delete(field);
    }
  }
  bucket.pendingSseWorldState = deferredFields.size > 0
    ? { event, deferredFields, seqAtReceive, activityClearGenAtReceive: bucket.activityClearGen }
    : null;
  applyTheWorldFieldsToBucket(server, bucket, event.state, persistedFields, {
    fieldsToApply,
    fromSse: true,
    responseUpdatedAt: event.updatedAt,
  });
}

function handleCommodoreSseEvent(server: ServerStore, bucket: WorldBucket, payload: unknown): void {
  if (bucket.disposed || !payload || typeof payload !== "object") return;
  const event = payload as CommodoreEvent;
  if (event.op === "removed" && event.commodoreId) {
    pruneRemovedCommodoreFromBucket(server, bucket, event.commodoreId);
    return;
  }
  if (event.op !== "state" || !event.commodoreId) return;
  if (event.state?.world) {
    bucket.commodoreWorldServerAvailable = true;
    const prevPending = bucket.pendingSseCommodoreWorld.get(event.commodoreId);
    const deferredFields = new Set<CommodoreWorldField>(prevPending?.deferredFields ?? []);
    const seqAtReceive: Partial<Record<CommodoreWorldField, number>> = {
      ...(prevPending?.seqAtReceive ?? {}),
    };
    for (const field of COMMODORE_WORLD_FIELDS) {
      if (!Object.hasOwn(event.state.world, field) || event.state.world[field] === undefined) continue;
      if (getCommodoreWorldInflight(bucket, event.commodoreId, field) > 0) {
        deferredFields.add(field);
        seqAtReceive[field] = getCommodoreWorldSeq(bucket, event.commodoreId, field);
      } else {
        deferredFields.delete(field);
      }
    }
    if (deferredFields.size > 0) {
      bucket.pendingSseCommodoreWorld.set(event.commodoreId, {
        world: event.state.world,
        deferredFields,
        seqAtReceive,
      });
    } else {
      bucket.pendingSseCommodoreWorld.delete(event.commodoreId);
    }
    applyCommodoreWorldToBucket(server, bucket, event.commodoreId, event.state.world, {
      fromSse: true,
    });
  }
}

/**
 * 다른 머신 사령관의 마을 모양과 선물을 대표의 월드에 비춘다. 값은 그 사령관의 기록(그 머신)에 있다.
 * 그 머신의 월드 폴더와 이 기기의 옛 저장값은 읽지도 고치지도 않는다.
 */
function followMachines(lead: ServerStore, bucket: WorldBucket): () => void {
  let offs: (() => void)[] = [];
  const project = (machine: ServerStore) => {
    if (bucket.disposed || !commodoreListLoaded(machine)) return;
    for (const row of readCommodoreList(machine)) {
      if (serverOfCommodore(row.commodoreId) !== machine) continue;
      const fieldsToApply = COMMODORE_WORLD_FIELDS.filter((field) => getCommodoreWorldInflight(bucket, row.commodoreId, field) === 0);
      applyCommodoreWorldToBucket(lead, bucket, row.commodoreId, row.world, { fieldsToApply, clearUnset: true });
    }
  };
  const bind = () => {
    for (const off of offs) off();
    offs = getFleetMachines(lead).slice(1).map((machine) => {
      project(machine);
      return subscribeCommodoreList(() => { project(machine); }, machine);
    });
  };
  bind();
  const offServers = subscribeServers(bind);
  return () => { offServers(); for (const off of offs) off(); };
}

function attachWorldBucketSync(server: ServerStore, bucket: WorldBucket): void {
  try {
    bucket.syncCleanups.push(
      subscribeServerConsoleChannel(server, THE_WORLD_CHANNEL, (payload) => {
        handleTheWorldSseEvent(server, bucket, payload);
      }),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  try {
    bucket.syncCleanups.push(
      subscribeServerConsoleChannel(server, COMMODORE_EVENT_CHANNEL, (payload) => {
        handleCommodoreSseEvent(server, bucket, payload);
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
        syncCommodoreWorldFromServerList(server, bucket);
      }, server),
      followMachines(server, bucket),
    );
  } catch {
    /* partial mock in isolated tests */
  }
  try {
    bucket.syncCleanups.push(
      subscribeGlobalSettings(() => {
        if (
          !bucket.disposed
          && isTheWorldExperimentEnabled()
          && hasPendingLegacyWorldMigration(server, bucket)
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
        if (status === "open" && !bucket.disposed && !bucket.worldStateLoaded) {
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
  syncCommodoreWorldFromServerList(server, bucket);
}

function createWorldBucket(server: ServerStore | null): WorldBucket {
  const prefs = ensureDevicePrefsHydrated();
  const initialFocusDaily = readLegacyFocusDailySessions(readServerStorage(server));
  const bucket: WorldBucket = {
    state: createInitialWorldState(server, prefs),
    admiralHandoffHidden: false,
    admiralHandoffBridge: null,
    lastAdmiralScreenSpot: null,
    focusDailySessions: initialFocusDaily,
    warRoomViewState: DEFAULT_WAR_ROOM_VIEW_STATE,
    transitionTimer: null,
    coldBootReported: false,
    coldBootReady: false,
    entryDownloaded: false,
    suspendedBeforeReady: false,
    suspendedEntryStage: "loading_module",
    suspendedEntryProgress: 0.04,
    suspendedEntryCompletedCount: 0,
    suspendedEntryTotalCount: 0,
    nonceCounter: 1,
    devicePrefsRevision,
    worldStateLoaded: false,
    worldStateServerAvailable: false,
    commodoreWorldServerAvailable: false,
    persistedWorldFields: new Set(),
    migratedWorldFields: new Set(),
    worldFieldSeq: createZeroWorldFieldRecord(),
    worldFieldInflight: createZeroWorldFieldRecord(),
    activityStateUpdatedAt: -1,
    activityClearGen: 0,
    supportsWardrobe: false,
    propCheckPending: false,
    checkedInitialProps: false,
    activityWriteChain: Promise.resolve(),
    pendingSseWorldState: null,
    worldStateLoadPromise: null,
    migratedCommodoreFields: new Set(),
    commodoreWorldSeq: new Map(),
    commodoreWorldInflight: new Map(),
    pendingSseCommodoreWorld: new Map(),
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
  resetColdBootTracking(bucket);
  for (const cleanup of bucket.syncCleanups) {
    try {
      cleanup();
    } catch {
      // ignore cleanup errors on dispose
    }
  }
  bucket.admiralHandoffBridge = null;
  bucket.admiralHandoffHidden = false;
  bucket.lastAdmiralScreenSpot = null;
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
      const lead = getFleetLead();
      if (lead !== lastNotifiedServer) {
        notifyWorldStoreActiveServerChanged();
      }
    });
  } catch {
    /* partial mock of integration/store in isolated tests */
  }
  try {
    subscribeActiveServer(() => {
      const lead = getFleetLead();
      if (lead !== lastNotifiedServer) {
        notifyWorldStoreActiveServerChanged();
      }
    }, { immediate: false });
  } catch {
    /* partial mock of server-bucket in isolated tests */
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
  const server = target === undefined ? getFleetLead() : target;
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
  const isActive = server === getFleetLead();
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
  const nextServer = getFleetLead();
  if (previousServer && previousServer !== nextServer) {
    const prevBucket = retainedServerBuckets.get(previousServer);
    if (prevBucket && !prevBucket.disposed && prevBucket.state.lifecycle === "suspended") {
      clearBucketTransitionTimer(prevBucket);
      resetColdBootTracking(prevBucket);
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

type UnlockListener = (ids: readonly string[], origin: "initial" | "play") => void;
const propListeners = new Set<UnlockListener>();

export function subscribeWorldPropUnlocks(listener: UnlockListener): () => void {
  propListeners.add(listener);
  return () => { propListeners.delete(listener); };
}

function notifyPropUnlocks(server: ServerStore, ids: readonly string[], initial: boolean) {
  if (server !== getFleetLead()) return;
  for (const listener of propListeners) listener(ids, initial ? "initial" : "play");
}

async function mutateCollection(
  action: (current: WorldCollection) => WorldCollectionAction,
): Promise<WorldActivityMutationResult> {
  const { server, bucket } = resolveBucket();
  if (!server || !bucket.state.collection) return { applied: false, reason: "unsupported_host" };
  const collection = action(bucket.state.collection);
  const result = await mutateWorldActivityState({ collection }, server);
  if (result.applied && collection.kind === "craft") notifyPropUnlocks(server, [collection.id], false);
  return result;
}

export const openWorldBoxes = (action: Extract<WorldCollectionAction, { kind: "open" | "openAll" }>) =>
  mutateCollection(() => action);
export const craftWorldBlueprint = (id: string) => mutateCollection(() => ({ kind: "craft", id }));
export const upgradeWorldProp = (id: string) => mutateCollection(({ levels }) => ({ kind: "upgrade", id, level: levels[id] ?? 1 }));
export const setWorldPropColor = (id: string, color: number) => mutateCollection(() => ({ kind: "color", id, color }));
export const setWorldExhibits = (ids: readonly string[]) => mutateCollection(() => ({ kind: "exhibit", ids }));
export const setWorldReaction = (commodoreId: string, id: string | null, baseId?: number) =>
  mutateCollection(({ reactions }) => ({ kind: "reaction", commodoreId, id, baseId, pending: reactions[commodoreId] }));

export async function craftWorldPropResult(id: string): Promise<"crafted" | "insufficient_items" | "already_owned" | "request_failed"> {
  const { server } = resolveBucket();
  const { getWorldProp } = await import("./props/index.js");
  const recipe = getWorldProp(id)?.unlock;
  if (!server || recipe?.kind !== "craft") return "request_failed";
  const result = await mutateWorldActivityState({
    wardrobe: { acquire: [id] },
    itemDeltas: recipe.costs.map(c => ({ id: c.id, delta: -c.count })),
  }, server);
  if (!result.applied) {
    return result.reason === "insufficient_items" || result.reason === "already_owned" ? result.reason : "request_failed";
  }
  notifyPropUnlocks(server, [id], false);
  return "crafted";
}

export async function craftWorldProp(id: string): Promise<boolean> {
  return (await craftWorldPropResult(id)) === "crafted";
}

// 수집품은 로딩 중에도 이전 외형이 보이도록 그 위에 입힌다. 벗길 때는 아래쪽 저장이
// 확인된 뒤에만 덮개를 지워, 어느 요청이 실패해도 빈칸이나 중복 착용이 보이지 않게 한다.
export async function equipWorldProp(target: PropTarget, slot: PropSlot, id: string | null): Promise<boolean> {
  const { server, bucket } = resolveBucket();
  if (!server || bucket.disposed || !server.isOpen() || server.isReadOnly()) return false;
  const basic = worldBasicProp(id);
  const generation = bucket.activityClearGen;
  const active = () => !bucket.disposed && bucket.activityClearGen === generation && resolveBucket().bucket === bucket;
  const saveSlot = (value: string | null) => mutateWorldActivityState({ wardrobe: { target, slot, id: value } }, server);
  if (id && !basic) {
    const { getWorldProp } = await import("./props/index.js");
    return active() && getWorldProp(id)?.slot === slot && (await saveSlot(id)).applied;
  }
  if (basic && (basic.slot !== slot || requiredWorldStamps(basic.value) > bucket.state.unlockedStamps.length)) return false;
  const covered = bucket.state.wardrobe.outfits[target]?.[slot];
  if (target === "admiral" && (slot === "head" || slot === "back" || slot === "trail")) {
    const field = slot === "head" ? "hat" : slot === "back" ? "cape" : "trail";
    const value = basic?.value ?? "none";
    const saved = await updateAdmiralStyle({ [field]: value }, { waitForSave: true });
    if (saved[field] !== value) return false;
  } else if (target.startsWith("commodore:") && slot === "head") {
    const key = target.slice("commodore:".length);
    const giftHat = basic?.slot === "head" ? basic.value : null;
    if ((bucket.state.commodoreGifts[key] ?? null) !== giftHat) {
      bumpCommodoreWorldSeq(bucket, key, "giftHat");
      const { response } = await persistCommodoreWorldPatchToServer(server, bucket, key, { giftHat });
      if (!response || (response.state.world?.giftHat ?? null) !== giftHat) return false;
    }
  } else {
    return (await saveSlot(id)).applied;
  }
  if (!active() || bucket.state.wardrobe.outfits[target]?.[slot] !== covered) return false;
  return !covered || (await saveSlot(null)).applied;
}

// 첫 접속의 기존 기록과 방금 도착한 장소의 발견은 따로 알린다.
export async function checkWorldProps(villages: readonly WorldVillageSpec[], x: number, z: number): Promise<void> {
  const { bucket, server } = resolveBucket();
  if (!server || !bucket.worldStateLoaded || bucket.propCheckPending || bucket.state.lifecycle !== "open"
    || !server.isOpen() || server.isReadOnly()) return;
  if (bucket.worldFieldInflight.wardrobe || bucket.worldFieldInflight.unlockedStamps || bucket.worldFieldInflight.caughtFishCounts) return;
  const generation = bucket.activityClearGen;
  bucket.propCheckPending = true;
  try {
    const { earnedWorldProps } = await import("./props/index.js");
    if (bucket.disposed || generation !== bucket.activityClearGen) return;
    const initial = !bucket.checkedInitialProps;
    const { records, discoveries, rewards } = earnedWorldProps(bucket.state, villages, x, z);
    const acquire = async (ids: string[], fromHistory: boolean) => {
      for (let i = 0; i < ids.length; i += MAX_ACTIVITY_MUTATION_OPS) {
        const batch = ids.slice(i, i + MAX_ACTIVITY_MUTATION_OPS);
        const result = await mutateWorldActivityState({ wardrobe: { acquire: batch } }, server);
        if (!result.applied || bucket.activityClearGen !== generation) return false;
        notifyPropUnlocks(server, batch, fromHistory);
      }
      return true;
    };
    if (!await acquire([...records, ...rewards], initial)) return;
    if (records.length && !await acquire(earnedWorldProps(bucket.state, villages, x, z).rewards, initial)) return;
    bucket.checkedInitialProps = true;
    await acquire(discoveries, false);
  } finally {
    bucket.propCheckPending = false;
  }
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
  return useServerWorldSelector(useFleetLead(), select);
}

function useServerWorldSelector<T>(contextServer: ServerStore | null, select: (snap: WorldStoreSnapshot) => T): T {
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

const selectAdmiralOutfit = (snap: WorldStoreSnapshot) =>
  snap.wardrobeRead === false ? null : snap.wardrobe.outfits.admiral;

export function useAdmiralOutfit() {
  return useServerWorldSelector(useFleetLead(), selectAdmiralOutfit);
}

/** 지금 보고 있지 않은 서버의 제독 차림. 아직 읽지 않은 서버면 기본 차림이다. */
export function useServerAdmiralOutfit(server: ServerStore) {
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(server, listener), [server]);
  const read = useCallback(() => resolveBucket(server).bucket.state, [server]);
  const state = useSyncExternalStore(subscribe, read, read);
  return { worn: selectAdmiralOutfit(state) ?? undefined, collection: state.collection };
}

const selectCollection = (snap: WorldStoreSnapshot) => snap.collection;

export function useWorldCollection() {
  return useServerWorldSelector(useFleetLead(), selectCollection);
}

export function useWorldStore(): WorldStoreSnapshot {
  return useWorldSelector(selectSnapshot);
}

/** 함대에 월드는 하나다. 어느 머신의 사령관이든 대표의 날씨를 따른다. */
export function useWorldWeatherMode(): WorldWeatherMode {
  return useWorldSelector(selectWeatherMode);
}

/**
 * 독립 마운트(예: 데스크톱 컴패니언 대화 창)의 전용 SSE 허브에서
 * `the-world`·`commodore` 실시간 변경과 재연결 갱신을 월드 스토어에 연결한다.
 */
export function connectWorldStoreEvents(
  events: ClientConsoleEventsCapability,
  explicitServer?: ServerStore | null,
): () => void {
  const offWorld = events.subscribe(THE_WORLD_CHANNEL, (payload) => {
    const { bucket, server } = resolveBucket(explicitServer);
    if (!server || bucket.disposed) return;
    handleTheWorldSseEvent(server, bucket, payload);
  });
  const offCommodore = events.subscribe(COMMODORE_EVENT_CHANNEL, (payload) => {
    const { bucket, server } = resolveBucket(explicitServer);
    if (!server || bucket.disposed) return;
    handleCommodoreSseEvent(server, bucket, payload);
  });
  const offReconnect = events.onReconnect?.(() => {
    const { bucket, server } = resolveBucket(explicitServer);
    if (server && !bucket.disposed && server.isOpen()) {
      void loadWorldServerState(server, bucket, { force: true });
    }
  });
  return () => {
    offWorld();
    offCommodore();
    offReconnect?.();
  };
}

/**
 * 여러 사령관의 방향 1 실효 모자(`선물 모자 > 눈 날씨 산타 > 기본 외형`)를 한 번에 구독한다.
 * 목록의 `commodore.world?.giftHat`을 먼저 보고, 없으면 더 월드 선물 맵(`commodoreGifts`)으로 폴백한다.
 */
export function useCommodoreEffectiveHats(
  commodoreIds: readonly string[],
  targetServer?: ServerStore | null,
): Readonly<Record<string, EffectiveCommodoreHat>> {
  const contextServer = useOptionalActiveServerStore();
  const resolved = targetServer === undefined ? contextServer : targetServer;
  const weatherMode = useWorldWeatherMode();
  const gifts = useCommodoreGifts();
  const commodores = useCommodoreList();
  const isActiveTarget = targetServer === undefined || targetServer === contextServer;
  const rows = isActiveTarget ? commodores : readCommodoreList(resolved);
  const prevRef = useRef<Readonly<Record<string, EffectiveCommodoreHat>>>({});

  const giftById = new Map<string, WorldAdmiralHat | null>();
  for (const row of rows) {
    if (row.world?.giftHat !== undefined) {
      giftById.set(row.commodoreId, row.world.giftHat);
    }
  }

  const next: Record<string, EffectiveCommodoreHat> = {};
  for (const commodoreId of commodoreIds) {
    if (!commodoreId) continue;
    const giftHat = giftById.has(commodoreId)
      ? (giftById.get(commodoreId) ?? null)
      : (gifts[commodoreId] ?? null);
    next[commodoreId] = resolveEffectiveCommodoreHat(giftHat, weatherMode);
  }

  const prev = prevRef.current;
  const nextKeys = Object.keys(next);
  if (
    nextKeys.length === Object.keys(prev).length
    && nextKeys.every((key) => prev[key] === next[key])
  ) {
    return prev;
  }
  prevRef.current = next;
  return next;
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
  const weatherMode = useWorldWeatherMode();
  const selectGift = useCallback((snap: WorldStoreSnapshot) => (commodoreId ? selectCommodoreGifts(snap)[commodoreId] ?? null : null), [commodoreId]);
  const storedHat = useWorldSelector(selectGift);
  const activeHat = useCommodoreGiftHat(commodoreId);
  if (!commodoreId) return null;
  const isActiveTarget = targetServer === undefined || targetServer === contextServer;
  const listedHat = isActiveTarget
    ? activeHat
    : readCommodoreList(resolved).find((row) => row.commodoreId === commodoreId)?.world?.giftHat;
  const giftHat = listedHat !== undefined ? listedHat : storedHat;
  return resolveEffectiveCommodoreHat(giftHat, weatherMode);
}

/**
 * 사령관이 월드에서 입은 옷. 제독처럼 함대의 대표에서 읽어, 어느 머신의 사령관이든 월드에서 바뀌는 즉시 따라간다.
 * 이 사령관의 차림이 바뀔 때만 다시 그린다.
 */
export function useCommodoreOutfit(commodoreId: string | null | undefined, targetServer?: ServerStore | null): PortraitOutfit | undefined {
  const viewed = useFleetLead();
  const select = useCallback((snap: WorldStoreSnapshot): string => {
    const worn = commodoreId ? snap.wardrobe.outfits[`commodore:${commodoreId}`] : undefined;
    return worn ? JSON.stringify(renderOutfit(worn, snap.collection)) : "";
  }, [commodoreId]);
  const key = useServerWorldSelector(targetServer ? fleetLeadOf(targetServer) : viewed, select);
  return useMemo(() => (key ? portraitOutfit(JSON.parse(key) as RenderOutfit) : undefined), [key]);
}

/**
 * 더 월드 내부 2D `<MongleAvatar>`용 사령관 실효 모자(`선물 모자 > 눈 날씨 산타 > 기본 외형`).
 * 사령관(`role === "commodore"`)이 아닌 역할(지휘관·구성원)은 항상 `null`을 돌려준다.
 */
export function resolveWorldActorEffectiveHat(
  actor: Pick<WorldActorSpec, "role" | "hat"> | null | undefined,
  weatherMode: WorldWeatherMode | null | undefined,
): EffectiveCommodoreHat {
  if (!actor || actor.role !== "commodore") return null;
  return resolveEffectiveCommodoreHat(actor.hat, weatherMode);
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
  const lead = useFleetLead();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(lead, listener), [lead]);
  const getSnapshot = useCallback(() => (lead ?? getFleetLead())?.id ?? "", [lead]);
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
    ...WORLD_MODAL_RESET,
    ...ROUNDTABLE_MEETING_RESET,
    chatActive: false,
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

function setHudPopover(key: keyof typeof CLOSED_HUD_POPOVERS, open: boolean): void {
  if (open && hasOpenWorldModal(storeRef.state)) return;
  if (
    storeRef.state[key] === open
    && (
      !open
      || (
        (key === "toolsMenuOpen" || !storeRef.state.toolsMenuOpen)
        && (key === "weatherPopoverOpen" || !storeRef.state.weatherPopoverOpen)
        && (key === "debugPopoverOpen" || !storeRef.state.debugPopoverOpen)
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
    [key]: open,
  };
  emit();
}

export function setToolsMenuOpen(open: boolean): void {
  setHudPopover("toolsMenuOpen", open);
}

export function setWeatherPopoverOpen(open: boolean): void {
  setHudPopover("weatherPopoverOpen", open);
}

export function setDebugPopoverOpen(open: boolean): void {
  setHudPopover("debugPopoverOpen", open);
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
  if (bucket.disposed || bucket.state.lifecycle === "open") return;
  if (bucket.state.lifecycle === "diving") {
    if (!bucket.state.entryCanceling) return;
    // 취소 페이드아웃 도중 다시 진입하면 기존 취소 타이머를 정리하고 새 cold 진입을 시작한다.
    closeWorldBucketImmediate(bucket, server, { notifyExit: false });
  }
  clearBucketTransitionTimer(bucket);
  const resumingFromSuspend = bucket.state.lifecycle === "suspended";
  const resumingIncompleteColdBoot = resumingFromSuspend && bucket.suspendedBeforeReady;
  const duration = resumingIncompleteColdBoot
    ? COLD_ENTRY_FAILSAFE_MS
    : options?.reducedMotion
      ? REDUCED_TRANSITION_MS
      : resumingFromSuspend
        ? RESUME_DIVE_DURATION_MS
        : DIVE_DURATION_MS;
  if (resumingIncompleteColdBoot) {
    // 첫 부팅이 끝나기 전에 콘솔로 나갔다 돌아오면 open을 강제하지 않고 하늘 로딩을 이어간다.
    bucket.suspendedBeforeReady = false;
    bucket.state = {
      ...bucket.state,
      ...CLOSED_HUD_POPOVERS,
      lifecycle: "diving",
      resumeDive: false,
      entryStage: bucket.suspendedEntryStage,
      entryProgress: bucket.suspendedEntryProgress,
      entryCompletedCount: bucket.suspendedEntryCompletedCount,
      entryTotalCount: bucket.suspendedEntryTotalCount,
      entryCanceling: false,
      emoteWheelOpen: false,
      skyQuickMenu: null,
      districtContextMenu: null,
    };
  } else if (resumingFromSuspend) {
    // 백그라운드 상주 복귀: 3D 씬·카메라·월드 상태를 보존한 채 하늘 위로 짧게 이어진다.
    bucket.state = {
      ...bucket.state,
      ...CLOSED_HUD_POPOVERS,
      lifecycle: "diving",
      resumeDive: true,
      entryStage: "revealing",
      entryProgress: 1,
      entryCompletedCount: 0,
      entryTotalCount: 0,
      entryCanceling: false,
      emoteWheelOpen: false,
      skyQuickMenu: null,
      districtContextMenu: null,
    };
  } else {
    resetColdBootTracking(bucket);
    bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
    bucket.state = {
      ...bucket.state,
      lifecycle: "diving",
      resumeDive: false,
      entryStage: "loading_module",
      entryProgress: 0.04,
      entryCompletedCount: 0,
      entryTotalCount: 0,
      entryCanceling: false,
      entryGeneration: bucket.state.entryGeneration + 1,
      ...WORLD_SESSION_RESET,
      companionActorIds: [],
      localSpeeches: {},
    };
  }
  emitBucket(bucket, server);
  if (typeof window !== "undefined") {
    bucket.transitionTimer = setTimeout(() => {
      bucket.transitionTimer = null;
      if (bucket.disposed || bucket.state.lifecycle !== "diving") return;
      bucket.coldBootReady = true;
      bucket.suspendedBeforeReady = false;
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
  if (bucket.disposed) return;
  if (input.stage === "downloading") bucket.entryDownloaded = true;
  const reported = Math.max(0, Math.min(1, Number.isFinite(input.progress) ? input.progress : 0));
  const share = input.stage === "downloading" ? reported * ENTRY_DOWNLOAD_SHARE
    : bucket.entryDownloaded ? ENTRY_DOWNLOAD_SHARE + reported * (1 - ENTRY_DOWNLOAD_SHARE) : reported;
  const clamped = Math.min(0.99, share);
  if (bucket.state.lifecycle === "suspended" && bucket.suspendedBeforeReady) {
    // 백그라운드 상주 상태에서 셰이더·건물 준비가 이어진 진행률을 보존해 복귀 시 바로 반영한다.
    bucket.suspendedEntryStage = input.stage;
    bucket.suspendedEntryProgress = Math.max(bucket.suspendedEntryProgress, clamped);
    bucket.suspendedEntryCompletedCount = input.completedCount ?? 0;
    bucket.suspendedEntryTotalCount = input.totalCount ?? 0;
    return;
  }
  if (
    bucket.state.lifecycle !== "diving"
    || bucket.state.resumeDive
    || bucket.state.entryCanceling
    || bucket.state.entryStage === "revealing"
  ) {
    return;
  }
  bucket.coldBootReported = true;
  clearBucketTransitionTimer(bucket);
  if (typeof window !== "undefined") {
    bucket.transitionTimer = setTimeout(() => {
      bucket.transitionTimer = null;
      if (bucket.disposed || bucket.state.lifecycle !== "diving") return;
      bucket.coldBootReady = true;
      bucket.suspendedBeforeReady = false;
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

/** 파일을 받지 못해 다시 시도를 기다리는 동안 안전장치가 빈 월드를 열지 않게 한다. */
export function holdWorldEntry(): void {
  const { bucket } = resolveBucket();
  if (!bucket.disposed && bucket.state.lifecycle === "diving" && !bucket.state.entryCanceling) clearBucketTransitionTimer(bucket);
}

/**
 * 셰이더·가까운 건물·첫 선명 프레임 준비가 모두 끝난 시점에 단일 장면 열림 전환을 시작한다.
 */
export function beginWorldEntryReveal(options?: { readonly reducedMotion?: boolean }): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed) return;
  if (bucket.state.lifecycle === "suspended" && bucket.suspendedBeforeReady) {
    bucket.coldBootReady = true;
    bucket.suspendedBeforeReady = false;
    return;
  }
  if (bucket.state.lifecycle !== "diving" || bucket.state.resumeDive || bucket.state.entryCanceling) return;
  if (bucket.state.entryStage === "revealing") return;
  bucket.coldBootReady = true;
  bucket.suspendedBeforeReady = false;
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
  if (bucket.disposed) return;
  if (bucket.state.lifecycle === "suspended" && bucket.suspendedBeforeReady) {
    bucket.coldBootReady = true;
    bucket.suspendedBeforeReady = false;
    return;
  }
  if (bucket.state.lifecycle !== "diving") return;
  bucket.coldBootReady = true;
  bucket.suspendedBeforeReady = false;
  clearBucketTransitionTimer(bucket);
  bucket.state = {
    ...bucket.state,
    lifecycle: "open",
    resumeDive: false,
    entryStage: "ready",
    entryProgress: 1,
    entryCanceling: false,
  };
  emitBucket(bucket, server);
}

/**
 * 첫 진입 로딩 중 '콘솔로 돌아가기'를 눌렀을 때 우주 퇴장 화면을 거치지 않고
 * 하늘 베일만 짧게 페이드아웃(180ms, 움직임 줄이기 시 즉시)한 뒤 월드를 닫는다.
 */
export function cancelColdWorldEntry(options?: { readonly reducedMotion?: boolean }): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed || bucket.state.lifecycle !== "diving" || bucket.state.resumeDive || bucket.state.entryCanceling) return;
  clearBucketTransitionTimer(bucket);
  if (options?.reducedMotion || typeof window === "undefined") {
    closeWorldBucketImmediate(bucket, server);
    return;
  }
  bucket.state = {
    ...bucket.state,
    entryCanceling: true,
  };
  emitBucket(bucket, server);
  bucket.transitionTimer = setTimeout(() => {
    bucket.transitionTimer = null;
    if (bucket.disposed || bucket.state.lifecycle !== "diving" || !bucket.state.entryCanceling) return;
    closeWorldBucketImmediate(bucket, server);
  }, ENTRY_CANCEL_FADE_MS);
}

export interface WorldDocumentSkyClaim {
  readonly skyPhase: "day" | "sunset" | "night";
  readonly highContrast?: boolean | undefined;
}

const documentSkyClaims: Record<"entry" | "stage", WorldDocumentSkyClaim | null> = {
  entry: null,
  stage: null,
};

function syncDocumentSkyAttrs(): void {
  if (typeof document === "undefined") return;
  const docEl = document.documentElement;
  const active = documentSkyClaims.stage ?? documentSkyClaims.entry;
  if (!active) {
    delete docEl.dataset.theWorldOpen;
    delete docEl.dataset.theWorldSkyPhase;
    delete docEl.dataset.theWorldContrast;
    return;
  }
  docEl.dataset.theWorldOpen = "true";
  docEl.dataset.theWorldSkyPhase = active.skyPhase;
  if (active.highContrast) {
    docEl.dataset.theWorldContrast = "high";
  } else {
    delete docEl.dataset.theWorldContrast;
  }
}

/**
 * 진입 베일(`entry`)과 3D 스테이지(`stage`)가 `data-the-world-open`/`data-the-world-sky-phase`
 * 소유권을 단일 경로로 공유해 사이드바가 월드 시간에 맞춰 처음부터 한 번만 바뀌고,
 * 취소·오류·15초 안전장치·사령관 전환에서 잔류 속성 없이 지워지게 한다.
 */
export function setWorldDocumentSkyClaim(
  owner: "entry" | "stage",
  claim: WorldDocumentSkyClaim | null,
): void {
  documentSkyClaims[owner] = claim;
  syncDocumentSkyAttrs();
}

function captureBucketLastAdmiralSpot(bucket: WorldBucket): void {
  const reading = bucket.admiralHandoffBridge?.readSpot();
  if (reading?.spot) {
    bucket.lastAdmiralScreenSpot = reading.spot;
  }
}

export function registerWorldAdmiralHandoffBridge(bridge: WorldAdmiralHandoffBridge): () => void {
  const { bucket } = resolveBucket();
  if (bucket.disposed) return () => undefined;
  bucket.admiralHandoffBridge = bridge;
  bridge.setHidden(bucket.admiralHandoffHidden);
  return () => {
    if (bucket.admiralHandoffBridge === bridge) {
      bucket.admiralHandoffBridge = null;
    }
  };
}

export function readWorldAdmiralScreenSpot(): WorldAdmiralSpotReading {
  const { bucket } = resolveBucket();
  if (bucket.disposed || bucket.state.entryCanceling) return { spot: null, sceneHidden: false };
  const reading = bucket.admiralHandoffBridge?.readSpot() ?? { spot: null, sceneHidden: false };
  if (reading.spot) {
    bucket.lastAdmiralScreenSpot = reading.spot;
  }
  return reading;
}

export function getLastWorldAdmiralScreenSpot(): WorldAdmiralScreenSpot | null {
  const { bucket } = resolveBucket();
  if (bucket.disposed) return null;
  return bucket.lastAdmiralScreenSpot;
}

export function setWorldAdmiralHandoffHidden(hidden: boolean, server?: ServerStore): void {
  const { bucket } = resolveBucket(server);
  if (bucket.disposed) return;
  bucket.admiralHandoffHidden = hidden;
  bucket.admiralHandoffBridge?.setHidden(hidden);
}

/**
 * 더 월드의 3D 씬·WebGL 리소스를 메모리에 유지한 채 포그라운드만 즉시 콘솔(`"console"`)로 전환한다.
 * 백그라운드 동안 rAF·오디오·단축키·구독은 일시 정지된다.
 */
export function suspendTheWorld(): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed) return;
  if (bucket.state.lifecycle === "closed" || bucket.state.lifecycle === "suspended") return;
  captureBucketLastAdmiralSpot(bucket);
  clearBucketTransitionTimer(bucket);
  const stage = bucket.state.entryStage;
  const isColdLoadingStage =
    stage === "loading_module"
    || stage === "building_scene"
    || stage === "compiling_shaders"
    || stage === "loading_buildings";
  if (
    bucket.state.lifecycle === "diving"
    && !bucket.state.resumeDive
    && !bucket.state.entryCanceling
    && isColdLoadingStage
    && bucket.coldBootReported
    && !bucket.coldBootReady
  ) {
    bucket.suspendedBeforeReady = true;
    bucket.suspendedEntryStage = stage;
    bucket.suspendedEntryProgress = Math.max(bucket.suspendedEntryProgress, bucket.state.entryProgress);
    bucket.suspendedEntryCompletedCount = bucket.state.entryCompletedCount;
    bucket.suspendedEntryTotalCount = bucket.state.entryTotalCount;
  }
  bucket.state = {
    ...bucket.state,
    ...CLOSED_HUD_POPOVERS,
    ...ENTRY_RESET,
    lifecycle: "suspended",
    resumeDive: false,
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
  captureBucketLastAdmiralSpot(bucket);
  clearBucketTransitionTimer(bucket);
  resetColdBootTracking(bucket);
  bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
  if (bucket.state.lifecycle === "closed") return;
  const wasForeground = isWorldForegroundLifecycle(bucket.state.lifecycle);
  bucket.state = {
    ...bucket.state,
    ...ENTRY_RESET,
    lifecycle: "closed",
    resumeDive: false,
    ...WORLD_SESSION_RESET,
    nearActorId: null,
    ...DRAWER_RETURN_RESET,
    companionActorIds: [],
    localSpeeches: {},
    pendingDetailReturnFocus: null,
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
  captureBucketLastAdmiralSpot(bucket);
  clearBucketTransitionTimer(bucket);
  bucket.warRoomViewState = DEFAULT_WAR_ROOM_VIEW_STATE;
  const duration = options?.reducedMotion ? REDUCED_TRANSITION_MS : ESCAPE_DURATION_MS;
  bucket.state = {
    ...bucket.state,
    ...ENTRY_RESET,
    lifecycle: "escaping",
    resumeDive: false,
    ...WORLD_SESSION_RESET,
    ...DRAWER_RETURN_RESET,
    companionActorIds: [],
    pendingDetailReturnFocus: null,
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
        ...CLOSED_WORLD_MODALS,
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
    ...CLOSED_WORLD_MODALS,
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
  readonly returnStack?: readonly WorldDrawerReturnOrigin[] | undefined;
}): void {
  const preserveStandup = options?.preserveStandup === true && storeRef.state.standupOpen;
  const nextReturnStack = options?.returnStack ?? EMPTY_DRAWER_RETURN_STACK;
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    selectedActorId: WORLD_ADMIRAL_ACTOR_ID,
    interactionMode: "chat",
    inspectedObjectiveId: null,
    admiralActivityOpen: options?.openActivity ?? false,
    admiralReturnAvailable: false,
    drawerReturnStack: nextReturnStack,
    drawerFocusSeq: storeRef.state.drawerFocusSeq + 1,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    chatActive: false,
    ...CLOSED_WORLD_MODALS,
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
  const activityOpen = storeRef.state.admiralActivityOpen;
  openActorPanel(actorId, mode, objectiveId, {
    returnStack: [{ kind: "admiral", activityOpen }],
  });
}

export function openRoundtableMeetingFromAdmiral(taskforceId: string): void {
  const activityOpen = storeRef.state.admiralActivityOpen;
  openRoundtableMeeting(taskforceId, {
    returnStack: [{ kind: "admiral", activityOpen }],
  });
}

export function returnFromDrawerOrigin(): WorldDrawerReturnOrigin | null {
  const stack = storeRef.state.drawerReturnStack;
  const origin = stack.at(-1);
  if (!origin) return null;
  const remaining = stack.slice(0, -1);
  switch (origin.kind) {
    case "admiral":
      openAdmiralCommandRoom({ openActivity: origin.activityOpen, returnStack: remaining });
      return origin;
    case "roundtable":
      openRoundtableMeeting(origin.taskforceId, { returnStack: remaining });
      return origin;
    case "warRoom":
      openWarRoom();
      return origin;
    case "mailbox":
      openMailbox();
      return origin;
  }
}

export function returnToAdmiralCommandRoom(): void {
  const top = storeRef.state.drawerReturnStack.at(-1);
  if (top?.kind === "admiral") {
    returnFromDrawerOrigin();
    return;
  }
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
    readonly returnStack?: readonly WorldDrawerReturnOrigin[] | undefined;
  },
): void {
  const preserveStandup = options?.preserveStandup === true && storeRef.state.standupOpen;
  const isAdmiral = actorId === WORLD_ADMIRAL_ACTOR_ID;
  const nextReturnStack: readonly WorldDrawerReturnOrigin[] = isAdmiral
    ? EMPTY_DRAWER_RETURN_STACK
    : options?.returnStack !== undefined
      ? options.returnStack
      : options?.returnToAdmiral === true
        ? [{ kind: "admiral", activityOpen: storeRef.state.admiralActivityOpen }]
        : EMPTY_DRAWER_RETURN_STACK;
  storeRef.state = {
    ...storeRef.state,
    ...CLOSED_HUD_POPOVERS,
    selectedActorId: actorId,
    interactionMode: mode,
    inspectedObjectiveId: isAdmiral ? null : (objectiveId ?? null),
    admiralActivityOpen: isAdmiral ? storeRef.state.admiralActivityOpen : false,
    admiralReturnAvailable: !isAdmiral && nextReturnStack.at(-1)?.kind === "admiral",
    drawerReturnStack: nextReturnStack,
    drawerFocusSeq: storeRef.state.drawerFocusSeq + 1,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    chatActive: false,
    ...CLOSED_WORLD_MODALS,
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
    ...CLOSED_WORLD_MODALS,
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
          ...CLOSED_WORLD_MODALS,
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
  bucket.worldFieldSeq.weatherMode += 1;
  bucket.state = { ...bucket.state, weatherMode: mode };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { weatherMode: mode });
  }
}

function hasNoWorldSelection(): boolean {
  return storeRef.state.selectedActorId === null
    && storeRef.state.interactionMode === "closed"
    && storeRef.state.selectedDistrictId === null
    && storeRef.state.districtContextMenu === null;
}

export function openWarRoom(): void {
  if (
    storeRef.state.warRoomOpen
    && hasNoWorldSelection()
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
    ...OPEN_MODAL_RESET,
    ...ROUNDTABLE_MEETING_RESET,
    chatActive: false,
    warRoomOpen: true,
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
    && hasNoWorldSelection()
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
    ...OPEN_MODAL_RESET,
    ...ROUNDTABLE_MEETING_RESET,
    chatActive: false,
    gazetteOpen: true,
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
  const { bucket, server } = resolveBucket();
  if (bucket.state.unlockedStamps.includes(id)) return false;
  const next: readonly WorldStampId[] = [...bucket.state.unlockedStamps, id];
  bucket.worldFieldSeq.unlockedStamps += 1;
  if (!bucket.worldStateServerAvailable) {
    persistUnlockedStamps(next, server);
  }
  bucket.state = { ...bucket.state, unlockedStamps: next };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { unlockedStamps: next });
  }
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
    && hasNoWorldSelection()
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
    ...OPEN_MODAL_RESET,
    ...ROUNDTABLE_MEETING_RESET,
    chatActive: false,
    stampBookOpen: true,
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
          ...CLOSED_WORLD_MODALS,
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
  bumpCommodoreWorldSeq(bucket, commodoreId, "giftHat");
  if (!isWorldServerStoragePersisted(bucket)) {
    persistCommodoreGifts(next, server);
  }
  bucket.state = { ...bucket.state, commodoreGifts: next };
  emitBucket(bucket, server);
  if (server) {
    void persistCommodoreWorldPatchToServer(server, bucket, commodoreId, { giftHat: hat });
  }
}

export function setOutfitTarget(target: PropTarget): void {
  if (storeRef.state.outfitTarget === target) return;
  storeRef.state = { ...storeRef.state, outfitTarget: target };
  emit();
}

export function openAdmiralCustomizer(target: PropTarget = "admiral"): void {
  if (
    storeRef.state.admiralCustomizerOpen
    && storeRef.state.outfitTarget === target
    && !hasOpenHudPopover(storeRef.state)
    && hasNoWorldSelection()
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
    ...OPEN_MODAL_RESET,
    ...ROUNDTABLE_MEETING_RESET,
    admiralCustomizerOpen: true,
    outfitTarget: target,
  };
  emit();
}

export function closeAdmiralCustomizer(): void {
  if (!storeRef.state.admiralCustomizerOpen) return;
  storeRef.state = {
    ...storeRef.state,
    admiralCustomizerOpen: false,
    outfitTarget: "admiral",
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
  const { bucket, server } = resolveBucket();
  const trimmed = note.trim().slice(0, MAX_DISTRICT_NOTE_LEN);
  const current = bucket.state.districtNotes[districtId] ?? "";
  if (current === trimmed) return;
  const next = { ...bucket.state.districtNotes };
  if (trimmed) next[districtId] = trimmed;
  else delete next[districtId];
  const parsed = parseWorldDistrictId(districtId);
  if (parsed) {
    bumpCommodoreWorldSeq(bucket, parsed.commodoreId, "districtNote");
  }
  if (!isWorldServerStoragePersisted(bucket) || !parsed) {
    persistDistrictNotes(next, server);
  }
  bucket.state = { ...bucket.state, districtNotes: next };
  emitBucket(bucket, server);
  if (server && parsed) {
    void persistCommodoreWorldPatchToServer(server, bucket, parsed.commodoreId, {
      districtNote: { [parsed.theaterId]: trimmed || null },
    });
  }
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
    ...DRAWER_RETURN_RESET,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    chatActive: false,
    ...CLOSED_WORLD_MODALS,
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
  if (!commodoreId || !isWorldVillageBiome(biome)) return;
  const { bucket, server } = resolveBucket();
  if (bucket.state.villageBiomes[commodoreId] === biome) return;
  const nextBiomes: Readonly<Record<string, WorldVillageBiome>> = {
    ...bucket.state.villageBiomes,
    [commodoreId]: biome,
  };
  bumpCommodoreWorldSeq(bucket, commodoreId, "villageBiome");
  if (!isWorldServerStoragePersisted(bucket)) {
    persistVillageBiomes(nextBiomes, server);
  }
  bucket.state = { ...bucket.state, villageBiomes: nextBiomes };
  emitBucket(bucket, server);
  if (server) {
    void persistCommodoreWorldPatchToServer(server, bucket, commodoreId, { villageBiome: biome });
  }
}

export function setVillageLandmark(commodoreId: string, landmark: WorldVillageLandmark): void {
  if (!commodoreId || !isWorldVillageLandmark(landmark)) return;
  const { bucket, server } = resolveBucket();
  if (bucket.state.villageLandmarks[commodoreId] === landmark) return;
  const nextLandmarks: Readonly<Record<string, WorldVillageLandmark>> = {
    ...bucket.state.villageLandmarks,
    [commodoreId]: landmark,
  };
  bumpCommodoreWorldSeq(bucket, commodoreId, "villageLandmark");
  if (!isWorldServerStoragePersisted(bucket)) {
    persistVillageLandmarks(nextLandmarks, server);
  }
  bucket.state = { ...bucket.state, villageLandmarks: nextLandmarks };
  emitBucket(bucket, server);
  if (server) {
    void persistCommodoreWorldPatchToServer(server, bucket, commodoreId, { villageLandmark: landmark });
  }
}

export function setVillageEmblem(commodoreId: string, emblem: WorldVillageEmblem): void {
  if (!commodoreId || !isWorldVillageEmblem(emblem)) return;
  const { bucket, server } = resolveBucket();
  if (bucket.state.villageEmblems[commodoreId] === emblem) return;
  const nextEmblems: Readonly<Record<string, WorldVillageEmblem>> = {
    ...bucket.state.villageEmblems,
    [commodoreId]: emblem,
  };
  bumpCommodoreWorldSeq(bucket, commodoreId, "villageEmblem");
  if (!isWorldServerStoragePersisted(bucket)) {
    persistVillageEmblems(nextEmblems, server);
  }
  bucket.state = { ...bucket.state, villageEmblems: nextEmblems };
  emitBucket(bucket, server);
  if (server) {
    void persistCommodoreWorldPatchToServer(server, bucket, commodoreId, { villageEmblem: emblem });
  }
}

export function triggerSkyLanternFestival(): void {
  storeRef.state = {
    ...storeRef.state,
    skyLanternNonce: nextNonce(),
    ...CLOSED_HUD_POPOVERS,
  };
  emit();
}

export function setDistrictStyleVariant(districtId: string, variant: WorldDistrictStyleVariant): void {
  if (!districtId || !isWorldDistrictStyleVariant(variant)) return;
  const { bucket, server } = resolveBucket();
  if (bucket.state.districtStyles[districtId] === variant) return;
  const nextStyles: Readonly<Record<string, WorldDistrictStyleVariant>> = {
    ...bucket.state.districtStyles,
    [districtId]: variant,
  };
  const parsed = parseWorldDistrictId(districtId);
  if (parsed) {
    bumpCommodoreWorldSeq(bucket, parsed.commodoreId, "districtStyle");
  }
  if (!isWorldServerStoragePersisted(bucket) || !parsed) {
    persistDistrictStyles(nextStyles, server);
  }
  bucket.state = { ...bucket.state, districtStyles: nextStyles };
  emitBucket(bucket, server);
  if (server && parsed) {
    void persistCommodoreWorldPatchToServer(server, bucket, parsed.commodoreId, {
      districtStyle: { [parsed.theaterId]: variant },
    });
  }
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
    && hasNoWorldSelection()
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
    ...OPEN_MODAL_RESET,
    ...ROUNDTABLE_MEETING_RESET,
    chatActive: false,
    questBoardOpen: true,
    questBoardInitialTab: nextTab,
    questBoardInitialCommodoreId: nextCommodoreId,
    questBoardInitialSection: nextSection,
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
          ...CLOSED_WORLD_MODALS,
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
  const { bucket, server } = resolveBucket();
  if (bucket.state.auroraEnabled === enabled) return;
  bucket.worldFieldSeq.auroraEnabled += 1;
  bucket.state = { ...bucket.state, auroraEnabled: enabled };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { auroraEnabled: enabled });
  }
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
  const auroraChanged = cur.auroraEnabled !== preset.auroraEnabled;
  if (weatherChanged) bucket.worldFieldSeq.weatherMode += 1;
  if (auroraChanged) bucket.worldFieldSeq.auroraEnabled += 1;
  bucket.state = {
    ...cur,
    timeMode: preset.timeMode,
    weatherMode: preset.weatherMode,
    auroraEnabled: preset.auroraEnabled,
  };
  emitBucket(bucket, server);
  if (server && (weatherChanged || auroraChanged)) {
    const patch: TheWorldStatePatch = {
      ...(weatherChanged ? { weatherMode: preset.weatherMode } : {}),
      ...(auroraChanged ? { auroraEnabled: preset.auroraEnabled } : {}),
    };
    void persistWorldStatePatchToServer(server, bucket, patch);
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
  const { bucket, server } = resolveBucket();
  const spec = WORLD_FISH_SPECS.find((s) => s.id === fishId);
  const rarity: WorldFishRarity = options?.rarity ?? spec?.rarity ?? "common";
  const prevCount = bucket.state.caughtFishCounts[fishId] ?? 0;
  const nextCount = prevCount + 1;
  const nextCounts: Readonly<Record<string, number>> = {
    ...bucket.state.caughtFishCounts,
    [fishId]: nextCount,
  };
  bucket.worldFieldSeq.caughtFishCounts += 1;
  if (!bucket.worldStateServerAvailable) {
    persistCaughtFishCounts(nextCounts, server);
  }
  const record: WorldFishCatchRecord = {
    fishId,
    rarity,
    isNew: prevCount === 0,
    count: nextCount,
    ...(options?.senderName ? { senderName: options.senderName } : {}),
    caughtAt: Date.now(),
  };
  // 새로 도감에 등록된 어종은 별빛 연못에 여유 슬롯이 있으면 자동으로 방류해 즉시 헤엄치게 한다.
  let nextReleased = bucket.state.releasedFishIds;
  let releasedChanged = false;
  if (prevCount === 0 && !nextReleased.includes(fishId) && nextReleased.length < MAX_RELEASED_FISH_COUNT) {
    nextReleased = [...nextReleased, fishId];
    releasedChanged = true;
    bucket.worldFieldSeq.releasedFishIds += 1;
    if (!bucket.worldStateServerAvailable) {
      persistReleasedFishIds(nextReleased, server);
    }
  }
  bucket.state = {
    ...bucket.state,
    fishingPhase: "caught",
    lastFishCatch: record,
    caughtFishCounts: nextCounts,
    releasedFishIds: nextReleased,
  };
  emitBucket(bucket, server);
  if (server) {
    const patch: TheWorldStatePatch = {
      caughtFishCounts: nextCounts,
      ...(releasedChanged ? { releasedFishIds: nextReleased } : {}),
    };
    void persistWorldStatePatchToServer(server, bucket, patch);
  }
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
    ...DRAWER_RETURN_RESET,
    selectedDistrictId: null,
    districtContextMenu: null,
    emoteWheelOpen: false,
    skyQuickMenu: null,
    ...CLOSED_WORLD_MODALS,
    outfitTarget: "admiral",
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
          ...CLOSED_WORLD_MODALS,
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
  if (!isWorldFishId(fishId)) return false;
  const { bucket, server } = resolveBucket();
  if (bucket.state.releasedFishIds.includes(fishId)) return false;
  if (bucket.state.releasedFishIds.length >= MAX_RELEASED_FISH_COUNT) return false;
  const next: readonly WorldFishId[] = [...bucket.state.releasedFishIds, fishId];
  bucket.worldFieldSeq.releasedFishIds += 1;
  if (!bucket.worldStateServerAvailable) {
    persistReleasedFishIds(next, server);
  }
  bucket.state = { ...bucket.state, releasedFishIds: next };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { releasedFishIds: next });
  }
  return true;
}

export function toggleReleasedFish(fishId: string): boolean {
  if (!isWorldFishId(fishId)) return false;
  const { bucket, server } = resolveBucket();
  if (bucket.state.releasedFishIds.includes(fishId)) {
    const next: readonly WorldFishId[] = bucket.state.releasedFishIds.filter((id) => id !== fishId);
    bucket.worldFieldSeq.releasedFishIds += 1;
    if (!bucket.worldStateServerAvailable) {
      persistReleasedFishIds(next, server);
    }
    bucket.state = { ...bucket.state, releasedFishIds: next };
    emitBucket(bucket, server);
    if (server) {
      void persistWorldStatePatchToServer(server, bucket, { releasedFishIds: next });
    }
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
  const { bucket, server } = resolveBucket();
  const existingSet = new Set(bucket.state.mailboxReadKeys);
  const additions: string[] = [];
  for (const key of keys) {
    if (typeof key === "string" && key.length > 0 && key.length <= MAX_MAILBOX_READ_KEY_LEN && !existingSet.has(key)) {
      existingSet.add(key);
      additions.push(key);
    }
  }
  if (additions.length === 0) return;
  const next = [...bucket.state.mailboxReadKeys, ...additions].slice(-MAX_MAILBOX_READ_KEYS);
  bucket.worldFieldSeq.mailboxReadKeys += 1;
  if (!bucket.worldStateServerAvailable) {
    persistMailboxReadKeys(next, server);
  }
  bucket.state = { ...bucket.state, mailboxReadKeys: next };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { mailboxReadKeys: next });
  }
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
    && hasNoWorldSelection()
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
    ...OPEN_MODAL_RESET,
    ...ROUNDTABLE_MEETING_RESET,
    chatActive: false,
    mailboxOpen: true,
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
    && hasNoWorldSelection()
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
    ...OPEN_MODAL_RESET,
    chatActive: false,
    roundtableOpen: true,
  };
  emit();
}

export function openRoundtable(): void {
  setRoundtableOpen(true);
}

export function closeRoundtable(): void {
  setRoundtableOpen(false);
}

export function openRoundtableMeeting(
  taskforceId: string,
  options?: {
    readonly returnStack?: readonly WorldDrawerReturnOrigin[] | undefined;
  },
): void {
  if (!taskforceId) return;
  const nextReturnStack = options?.returnStack ?? EMPTY_DRAWER_RETURN_STACK;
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
    admiralReturnAvailable: nextReturnStack.at(-1)?.kind === "admiral",
    drawerReturnStack: nextReturnStack,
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
    ...DRAWER_RETURN_RESET,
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
  const today = getLocalDateKey();
  const currentFromDaily =
    bucket.focusDailySessions && bucket.focusDailySessions.date === today
      ? bucket.focusDailySessions.count
      : bucket.focusDailySessions === null
        ? bucket.state.focusTodaySessions
        : 0;
  const legacyBaseline = bucket.worldStateServerAvailable
    ? 0
    : readInitialFocusTodaySessions(readServerStorage(server));
  const next = Math.min(MAX_FOCUS_DAILY_SESSIONS, Math.max(currentFromDaily, legacyBaseline) + 1);
  const nextDaily: WorldFocusDailySessions = { date: today, count: next };
  bucket.worldFieldSeq.focusDailySessions += 1;
  bucket.focusDailySessions = nextDaily;
  if (!bucket.worldStateServerAvailable) {
    persistFocusTodaySessions(next, server);
  }
  bucket.state = { ...bucket.state, focusTodaySessions: next };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { focusDailySessions: nextDaily });
  }
  return next;
}

export function setOperationFlag(flag: WorldOperationFlag | null): void {
  const { bucket, server } = resolveBucket();
  if (bucket.state.operationFlag === null && flag === null) return;
  if (flag === null) {
    bucket.worldFieldSeq.operationFlag += 1;
    if (!bucket.worldStateServerAvailable) {
      persistOperationFlag(null, server);
    }
    bucket.state = { ...bucket.state, operationFlag: null };
    emitBucket(bucket, server);
    if (server) {
      void persistWorldStatePatchToServer(server, bucket, { operationFlag: null });
    }
    return;
  }
  const sanitized = sanitizeWorldOperationFlag(flag);
  if (!sanitized) return;
  bucket.worldFieldSeq.operationFlag += 1;
  if (!bucket.worldStateServerAvailable) {
    persistOperationFlag(sanitized, server);
  }
  bucket.state = {
    ...bucket.state,
    operationFlag: sanitized,
  };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { operationFlag: sanitized });
  }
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
  if (!trimmed || trimmed.length > MAX_PINNED_DESTINATION_LEN) return false;
  const { bucket, server } = resolveBucket();
  const exists = bucket.state.pinnedDestinations.includes(trimmed);
  const next = exists
    ? bucket.state.pinnedDestinations.filter((item) => item !== trimmed)
    : [trimmed, ...bucket.state.pinnedDestinations].slice(0, MAX_PINNED_DESTINATIONS);
  bucket.worldFieldSeq.pinnedDestinations += 1;
  if (!bucket.worldStateServerAvailable) {
    persistPinnedDestinations(next, server);
  }
  bucket.state = { ...bucket.state, pinnedDestinations: next };
  emitBucket(bucket, server);
  if (server) {
    void persistWorldStatePatchToServer(server, bucket, { pinnedDestinations: next });
  }
  return !exists;
}

/**
 * 활동 물건·기록·글 델타 변경을 서버에 단독 전송한다.
 * - 자동 재전송이나 낙관적 반영을 하지 않아, 옛 호스트(400)나 네트워크 실패 시 주운 것처럼 보이지 않는다.
 * - 실패 시 최신 서버 상태를 다시 읽어 맞춘다.
 */
export async function mutateWorldActivityState(
  mutation: WorldActivityMutation,
  explicitServer?: ServerStore | null,
): Promise<WorldActivityMutationResult> {
  const { bucket, server } = resolveBucket(explicitServer);
  if (!server || bucket.disposed || !server.isOpen() || server.isReadOnly()) {
    return { applied: false, reason: "request_failed" };
  }
  const activityFields: readonly TheWorldPersistedField[] = [
    "collection",
    "wardrobe",
    "activityItems",
    "activityRecords",
    "activityNotes",
  ];
  const activityClearGenBefore = bucket.activityClearGen;
  for (const field of activityFields) {
    bucket.worldFieldInflight[field] += 1;
  }
  const prevWrite = bucket.activityWriteChain;
  let releaseWrite!: () => void;
  bucket.activityWriteChain = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  let resStatus = 0;
  try {
    await prevWrite;
    if (bucket.disposed || !server.isOpen() || server.isReadOnly()) {
      return { applied: false, reason: "request_failed" };
    }
    if (bucket.activityClearGen !== activityClearGenBefore) {
      return { applied: false, reason: "request_failed" };
    }
    const res = await server.request(THE_WORLD_STATE_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ activityMutation: mutation }),
    });
    resStatus = res.status;
    if (!res.ok || bucket.disposed) {
      if (!bucket.disposed && bucket.activityClearGen === activityClearGenBefore) {
        void loadWorldServerState(server, bucket, { force: true });
      }
      if (resStatus === 400 || resStatus === 404 || resStatus === 405) {
        return { applied: false, reason: "unsupported_host" };
      }
      return { applied: false, reason: "request_failed" };
    }
    const data = await res.json() as TheWorldStateResponse;
    if (bucket.disposed || !data?.state) {
      return { applied: false, reason: "request_failed" };
    }
    bucket.worldStateServerAvailable = true;
    bucket.worldStateLoaded = true;
    const persistedFields = resolvePersistedFieldsFromResponse(data);
    applyTheWorldFieldsToBucket(server, bucket, data.state, persistedFields, {
      fieldsToApply: activityFields,
      responseUpdatedAt: data.updatedAt,
      expectedActivityClearGen: activityClearGenBefore,
    });
    return data.activityMutationResult ?? { applied: false, reason: "unsupported_host" };
  } catch {
    if (!bucket.disposed && bucket.activityClearGen === activityClearGenBefore) {
      void loadWorldServerState(server, bucket, { force: true });
    }
    return { applied: false, reason: "request_failed" };
  } finally {
    releaseWrite();
    for (const field of activityFields) {
      bucket.worldFieldInflight[field] = Math.max(0, bucket.worldFieldInflight[field] - 1);
    }
    reconcilePendingSseWorldState(server, bucket);
  }
}

async function clearWorldActivityStateOnServer(
  server: ServerStore,
  bucket: WorldBucket,
  clearGen: number,
): Promise<void> {
  if (bucket.disposed || !server.isOpen() || server.isReadOnly()) return;
  const activityFields: readonly TheWorldPersistedField[] = [
    "collection",
    "wardrobe",
    "activityItems",
    "activityRecords",
    "activityNotes",
  ];
  for (const field of activityFields) {
    bucket.worldFieldInflight[field] += 1;
  }
  const prevWrite = bucket.activityWriteChain;
  let releaseWrite!: () => void;
  bucket.activityWriteChain = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  try {
    await prevWrite;
    if (bucket.disposed || !server.isOpen() || server.isReadOnly()) return;
    const clear = (wardrobe: boolean) => server.request(THE_WORLD_STATE_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ clearActivityState: true, clearWardrobe: wardrobe || undefined }),
    });
    const includeWardrobe = bucket.supportsWardrobe;
    let res = await clear(includeWardrobe);
    // 소품 저장만 지원하는 구 호스트에서 스키마가 요청 전체를 거부한 경우에만 기존 초기화를 보낸다.
    if (includeWardrobe && res.status === 400 && !bucket.disposed && bucket.activityClearGen === clearGen
      && server.isOpen() && !server.isReadOnly()) {
      res = await clear(false);
    }
    if (!res.ok || bucket.disposed) {
      if (!bucket.disposed && bucket.activityClearGen === clearGen) {
        void loadWorldServerState(server, bucket, { force: true });
      }
      return;
    }
    const data = await res.json() as TheWorldStateResponse;
    if (bucket.disposed || !data?.state) return;
    bucket.worldStateServerAvailable = true;
    bucket.worldStateLoaded = true;
    const persistedFields = resolvePersistedFieldsFromResponse(data);
    applyTheWorldFieldsToBucket(server, bucket, data.state, persistedFields, {
      fieldsToApply: activityFields,
      responseUpdatedAt: data.updatedAt,
      expectedActivityClearGen: clearGen,
    });
  } catch {
    // 구 호스트(400) 또는 일시 오류 시 재전송하지 않고 서버 상태를 한 번 다시 읽어 맞춘다.
    if (!bucket.disposed && bucket.activityClearGen === clearGen) {
      void loadWorldServerState(server, bucket, { force: true });
    }
  } finally {
    releaseWrite();
    for (const field of activityFields) {
      bucket.worldFieldInflight[field] = Math.max(0, bucket.worldFieldInflight[field] - 1);
    }
    reconcilePendingSseWorldState(server, bucket);
  }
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
 * 기본값으로 복원하고 현재 서버의 영속 상태(`the-world/state.json`, `commodore/<id>/state.json`)와 레거시 저장 키를 안전하게 정리한다.
 * 음소거·BGM 등 기기 환경 설정과 다른 서버의 진행 데이터는 그대로 유지한다.
 */
export function resetWorldProgressData(explicitServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(explicitServer);
  const prev = bucket.state;
  const affectedCommodoreIds = new Set<string>();
  for (const id of Object.keys(prev.commodoreGifts)) affectedCommodoreIds.add(id);
  for (const id of Object.keys(prev.villageBiomes)) affectedCommodoreIds.add(id);
  for (const id of Object.keys(prev.villageLandmarks)) affectedCommodoreIds.add(id);
  for (const id of Object.keys(prev.villageEmblems)) affectedCommodoreIds.add(id);
  for (const districtId of Object.keys(prev.districtStyles)) {
    const parsed = parseWorldDistrictId(districtId);
    if (parsed) affectedCommodoreIds.add(parsed.commodoreId);
  }
  for (const districtId of Object.keys(prev.districtNotes)) {
    const parsed = parseWorldDistrictId(districtId);
    if (parsed) affectedCommodoreIds.add(parsed.commodoreId);
  }
  if (server && commodoreListLoaded(server)) {
    for (const row of readCommodoreList(server)) {
      if (row.world) affectedCommodoreIds.add(row.commodoreId);
    }
  }
  // 다른 머신 사령관의 마을과 선물은 그 머신의 기록이라 대표의 초기화가 지우지 않는다.
  const elsewhere = (commodoreId: string) => server !== null && (serverOfCommodore(commodoreId) ?? server) !== server;
  for (const id of [...affectedCommodoreIds]) if (elsewhere(id)) affectedCommodoreIds.delete(id);
  const keep = <T>(rows: Readonly<Record<string, T>>, idOf: (key: string) => string | undefined = (key) => key): Record<string, T> =>
    Object.fromEntries(Object.entries(rows).filter(([key]) => { const id = idOf(key); return id !== undefined && elsewhere(id); }));
  const districtOwner = (key: string) => parseWorldDistrictId(key)?.commodoreId;

  if (server) {
    for (const key of PROGRESS_RESET_SERVER_STORAGE_KEYS) {
      clearLegacyServerKey(server, key);
    }
  } else {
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
  }

  void updateAdmiralStyle(DEFAULT_ADMIRAL_STYLE);
  try {
    readDeviceStorage()?.set(ADMIRAL_STYLE_LEGACY_STORAGE_KEY, null);
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 초기화한다.
  }

  const resetWorldFields: readonly TheWorldPersistedField[] = [
    "unlockedStamps",
    "caughtFishCounts",
    "releasedFishIds",
    "operationFlag",
    "pinnedDestinations",
    "mailboxReadKeys",
    "focusDailySessions",
  ];
  for (const field of resetWorldFields) {
    bucket.worldFieldSeq[field] += 1;
  }
  bucket.activityClearGen += 1;
  bucket.checkedInitialProps = false;
  const activityClearGen = bucket.activityClearGen;
  for (const commodoreId of affectedCommodoreIds) {
    for (const field of COMMODORE_WORLD_FIELDS) {
      bumpCommodoreWorldSeq(bucket, commodoreId, field);
    }
  }

  bucket.focusDailySessions = null;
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
    collection: undefined,
    wardrobe: { owned: [], outfits: {} },
    activityItems: {},
    activityRecords: {},
    activityNotes: {},
    districtNotes: keep(prev.districtNotes, districtOwner),
    villageBiomes: keep(prev.villageBiomes),
    villageLandmarks: keep(prev.villageLandmarks),
    villageEmblems: keep(prev.villageEmblems),
    districtStyles: keep(prev.districtStyles, districtOwner),
    admiralStyle: DEFAULT_ADMIRAL_STYLE,
    commodoreGifts: keep(prev.commodoreGifts),
    operationFlag: null,
  };
  emitBucket(bucket, server);

  if (server) {
    void persistWorldStatePatchToServer(server, bucket, {
      unlockedStamps: [],
      caughtFishCounts: {},
      releasedFishIds: [],
      operationFlag: null,
      pinnedDestinations: [],
      mailboxReadKeys: [],
      focusDailySessions: null,
    });
    void clearWorldActivityStateOnServer(server, bucket, activityClearGen);
    for (const commodoreId of affectedCommodoreIds) {
      void persistCommodoreWorldPatchToServer(server, bucket, commodoreId, {
        giftHat: null,
        villageBiome: null,
        villageLandmark: null,
        villageEmblem: null,
        districtStyle: null,
        districtNote: null,
      });
    }
  }
}
