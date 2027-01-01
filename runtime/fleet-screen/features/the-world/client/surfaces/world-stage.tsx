import { buildWorldPlaces, currentActivity, distanceSquared, type WorldPlace } from "./world-places.js";
import { isNavalExtension, NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "../engine/regions/naval-base/layout.js";
import { PLAZA, ROUNDTABLE_VIEWER, STANDUP_VIEWER, WORLD_CAMPFIRE_BENCH_POS, WORLD_GUILD_HALL_POS, WORLD_ROUNDTABLE_POS } from "../engine/plaza-layout.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import "../the-world.css";
import { useFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { MongleAvatar } from "../../../character/portrait/mongle-avatar.js";
import { hasActivityCitadelAchievement } from "../../shared/world-activity-rank.js";
import {
  aggregateWorldTheaters,
  type WorldUniqueTheaterEntry,
} from "../../shared/world-theater-aggregation.js";
import {
  computeVillageTrophyStatuePos,
  computeVillageWindmillPos,
  WORLD_ADMIRAL_ACTOR_ID,
  WORLD_TROPHY_STATUE_INTERACT_RADIUS,
  WORLD_WINDMILL_INTERACT_RADIUS,
  type WorldActorPanelMode,
  type WorldActorSpec,
  type WorldAdmiralHat,
  type WorldAdmiralLiveState,
  type WorldAdmiralStyle,
  type WorldCommodoreMemoryState,
  type WorldDevelopmentTier,
  type WorldDistrictSpec,
  type WorldPlayerEmote,
  type WorldTaskforceSummary,
  type WorldTimeMode,
  type WorldTrophyHallSection,
  type WorldVillageBiome,
  type WorldVillageSpec,
  type WorldWarRoomTab,
  type WorldWeatherMode,
} from "../../shared/world-types.js";
import { rawTheaterId } from "../../shared/world-types.js";
import type {
  TheWorldClientDeps,
  WorldSurfaceCommodoreInboxHandler,
  WorldSurfaceObjectiveDetailHandler,
} from "../deps.js";
import {
  createWorldRuntime,
  type WorldActorLabelMeta,
  type WorldFrameOverlayPositions,
  type WorldRuntimeHandle,
} from "../engine/world-runtime.js";
import {
  getWorldPresenceSurface,
  isWorldOwnedEditableTarget,
  WORLD_ROOM_MAIN_TARGET,
  type WorldPresencePanel,
} from "../world-presence.js";
import { WORLD_REGION_SITES, type WorldRegionSite } from "../engine/world-layout.js";
import {
  CAMPFIRE_SEAT_ID,
  CAMPFIRE_SEAT_SPEC,
  createActivityStorageReader,
  formatActivityInteractPrompt,
  isRestingWorldMonggle,
  pickActivityText,
  resolveWorldSeason,
  selectRestingWorldMonggles,
  type ActivityLocalizedText,
  type ResolvedWorldActivitySpot,
  type WorldActivityActionContext,
  type WorldActivityOverlaySession,
  type WorldActivityQueryContext,
  type WorldActivityStorage,
  type WorldChallengeAtmosphere,
  type WorldChallengeControls,
  type WorldCameraOverrideSpec,
  type WorldRideHandle,
  type WorldSeatSpec,
} from "../activities/activity-contract.js";
import { relayId } from "../activities/village/relay-race.js";
import { ANGEL_RINGS_ID } from "../activities/angel-rings/course.js";
import { ringEntryName } from "../activities/angel-rings/index.js";
import { WorldActivityHost } from "../activities/activity-host.js";
import { festivalSky, nightSky } from "../activities/festival/calendar.js";
import { challengeScreen, useChallengeRun } from "../activities/use-challenge-run.js";
import type { ResolvedActivitySeatAction } from "../activities/activity-registry.js";
import { WORLD_ACTIVITY_REGISTRY } from "../activities/index.js";
import { MAILBOX_POS, PARADE_BELL_POS, STARLIGHT_POND_POS } from "../engine/meadow-scene.js";
import {
  playActivitySfx,
  playCompanionCall,
  playDistrictHover,
  playDistrictSelect,
  playFlagPlant,
  playLevelUpFanfare,
  playMailboxOpen,
  playMongleChirp,
  playOverviewToggle,
  playPondSplash,
  playStampUnlock,
  playWarp,
  setActivityAmbientSound,
  setBgmEnabled,
  setWorldAudioMuted,
  setWorldAudioSuspended,
} from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { useWorldSnapshot } from "../world-projection.js";
import {
  addCompanionActorId,
  clearCompanionActorIds,
  clearLastFishCatch,
  clearPhotoSnapshotPreview,
  clearSidebarFocusRequest,
  closeActorInteraction,
  beginWorldEntryReveal,
  cancelWorldEntryVeil,
  closeAllWorldModals,
  closeAdmiralCustomizer,
  closeDistrictContextMenu,
  closeGazette,
  closeMailbox,
  closeQuestBoard,
  closeRoundtable,
  closeRoundtableMeeting,
  closeSkyQuickMenu,
  closeStandup,
  closeWarRoom,
  consumePendingDetailReturnFocus,
  deactivateChat,
  enterTheWorld,
  exitTheWorld,
  checkWorldProps,
  getWorldStoreSnapshot,
  isWorldForegroundLifecycle,
  markMailboxRead,
  mutateWorldActivityState,
  preserveQuestBoardReturnContext,
  reportWorldEntryProgress,
  setWorldDocumentSkyClaim,
  suspendTheWorld,
  openActorDialogue,
  openActorPanel,
  openActorPanelFromAdmiral,
  openActorRadialMenu,
  openAdmiralCommandRoom,
  registerWorldAdmiralHandoffBridge,
  openAdmiralCustomizer,
  openDistrictContextMenu,
  openGazette,
  openMailbox,
  openQuestBoard,
  openRoundtable,
  openRoundtableMeeting,
  openRoundtableMeetingFromAdmiral,
  openSkyQuickMenu,
  type WorldDrawerReturnOrigin,
  openStandup,
  openTrophyHall,
  openWarRoom,
  pushActorSpeech,
  recordFishCatch,
  recordFocusSessionComplete,
  removeCompanionActorId,
  requestApproachActor,
  requestChatMention,
  requestChatMentions,
  requestPlayerEmote,
  requestRallyAll,
  requestWorldTeleport,
  resetWorldProgressData,
  selectDistrict,
  setAdmiralStyle,
  setCinemaMode,
  setCinemaPickerOpen,
  setCinemaSpotlight,
  toggleCinemaActiveOnly,
  setOutfitTarget,
  setDistrictNote,
  setEmoteWheelOpen,
  setFishingState,
  setFocusTimerOpen,
  setHoveredDistrict,
  setNearWorldActor,
  setOperationFlag,
  setOverviewMode,
  setPendingDetailReturnFocus,
  setSharedTheaterArcId,
  toggleSharedTheaterArcId,
  resetPhotoFov,
  setPhotoFov,
  setPhotoMode,
  setSittingAtCampfire,
  setStampBookOpen,
  setStandupFocusedCommodore,
  setVillageBiome,
  setWeatherMode,
  setWorldTimeMode,
  toggleBgm,
  toggleCinemaMode,
  toggleCinemaPaused,
  cycleMinimapMode,
  setMinimapMode,
  toggleOverviewMode,
  toggleReleasedFish,
  unlockStamp,
  useCurrentZone,
  useMailboxReadKeys,
  useReleasedFishIds,
  equipWorldProp,
  useWorldStore,
  resolveWorldActorEffectiveHat,
  type WorldOperationFlag,
  type WorldOperationFlagDeployInput,
  type WorldStampId,
} from "../world-store.js";
import {
  blurStrandedHudControl,
  CAMPFIRE_F_PRIORITY_RADIUS,
  GUILD_HALL_INTERACT_RADIUS,
  isHiddenBehindTheWorld,
  isolateWorldBackground,
  resolveActiveInteractTarget,
  ROUNDTABLE_INTERACT_RADIUS,
  useWorldShortcuts,
  type WorldLandmarkInteractTarget,
} from "./use-world-shortcuts.js";
import { WorldAdmiralCustomizer } from "./world-admiral-customizer.js";
import { WorldApprovalCard } from "./world-approval-card.js";
import { WorldChatLog, WorldSpeechSync } from "./world-chat-log.js";
import { WorldControlsGuide } from "./world-controls-guide.js";
import { WorldDistrictInspector, type WorldDistrictLinkedObjective, type WorldDistrictOrderInput } from "./world-district-inspector.js";
import { WorldDistrictQuickMenu } from "./world-district-quick-menu.js";
import { WORLD_DRAWER_EDGE_VAR } from "./world-drawer-resize.js";
import { WorldFocusTimer } from "./world-focus-timer.js";
import {
  computeWorldRecapDeltas,
  readWorldRecapBaseline,
  WorldRecapCard,
  writeWorldRecapBaseline,
  type WorldRecapDeltaItem,
} from "./world-recap-card.js";
import {
  computeRoundtableSeatLayout,
  createDefaultRoundtableChoreographyHook,
  type RoundtableActorPresentationState,
  type RoundtableChoreographyHook,
} from "../roundtable/roundtable-choreography-hook.js";
import { WorldRoundtableDrawer } from "./world-roundtable-drawer.js";
import { stripInlineMarkdown } from "./world-inline-markdown.js";
import { WorldRoundtablePopover } from "./world-roundtable-popover.js";
import { WorldEmoteWheel, type WorldAdmiralEmoteKind } from "./world-emote-wheel.js";
import { WorldGazette } from "./world-gazette.js";
import { WorldFlightRingGuide, WorldHud, type WorldWarpOptions } from "./world-hud.js";
import { WorldIcon } from "./world-icons.js";
import {
  WorldLabelsOverlay,
  type WorldActiveInteractTarget,
  type WorldLabelsOverlayHandle,
} from "./world-labels-overlay.js";
import {
  computeMailboxCounts,
  isMailboxMissionRead,
  resolveMailboxMissionKey,
  WorldMailbox,
  type WorldMailboxItem,
} from "./world-mailbox.js";
import { CollectionClueContext } from "./world-collection-clue.js";
import { useCollectionClue } from "./use-collection-clue.js";
import { WorldMinimap, type WorldMinimapHandle } from "./world-minimap.js";
import { guardDrawerDraft, WorldPanelModal } from "./world-panel-modal.js";
import { GALLERY_SITE } from "../activities/gallery/site.js";
import { WorldPhotoStudio } from "./world-photo-studio.js";
import { WorldQuestBoardModal } from "./world-quest-board.js";
import { WorldRoutineBoardModal } from "./world-routine-board.js";
import { WorldRadialMenu } from "./world-radial-menu.js";
import type { WorldFishId, WorldFishRarity } from "../engine/fishing-controller.js";
import {
  createDefaultStandupChoreographyHook,
  type StandupActorPresentationState,
  type StandupChoreographyHook,
} from "../standup/standup-choreography-hook.js";
import {
  buildStandupEntries,
  collectUnassignedStandupApprovals,
  hasStandupAgenda,
  summarizeWorldDecisionCounts,
  type StandupCommodoreEntry,
  type StandupFilterMode,
} from "../standup/standup-status-adapter.js";
import { WorldSkyCommand, type WorldSkyHoverTarget } from "./world-sky-command.js";
import { outfitAdmiralStyle, renderOutfits } from "../../../character/props/prop-outfit.js";
import type { WorldProp } from "../props/contract.js";
import type { WorldBasicProp } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { WorldSupplyBox } from "./world-supply-box.js";
import { WorldOutfitReaction } from "./world-outfit-reaction.js";
import { WorldPropUnlock } from "./world-outfit.js";
import { WorldStampBook, type WorldStampBookTab } from "./world-stamp-book.js";
import { WorldStandupCompactBar } from "./world-standup-compact-bar.js";
import { WorldStandupOverlay } from "./world-standup-overlay.js";
import { WorldWarRoom } from "./world-war-room.js";
import { resolveWorldHudSkyPhase, type WorldHudSkyPhase } from "../world-sky-palette.js";
import { startWormholeCanvas, type WormholeCanvasMode } from "../wormhole-canvas.js";

interface FlightNavigation {
  readonly sailing?: { id: string; day: number } | undefined;
  readonly decorLot?: string | undefined;
  readonly originLabel: string | null;
  readonly destinationLabel: string;
  readonly fromSky: boolean;
}

const findActivity = (id: string) => WORLD_ACTIVITY_REGISTRY.byId.get(id);

const EMPTY_OBJECTIVE_READ_WATERMARKS: ReadonlyMap<string, number> = new Map();
function useFallbackObjectiveReadWatermarks(): ReadonlyMap<string, number> {
  return EMPTY_OBJECTIVE_READ_WATERMARKS;
}

const EMPTY_WORLD_MEMORIES: Readonly<Record<string, WorldCommodoreMemoryState>> = {};
function useEmptyWorldMemories(): Readonly<Record<string, WorldCommodoreMemoryState>> {
  return EMPTY_WORLD_MEMORIES;
}
const noopApprovalsSubscribe = () => () => {};
const readApprovalsClosed = () => false;

const TOAST_DURATION_MS = 2_800;
const CELEBRATION_TOAST_DURATION_MS = 3_800;
const HOVER_PICK_THROTTLE_MS = 33;
const PLAYER_HOVER_RADIUS_PX = 46;

type HudSkyPhase = WorldHudSkyPhase;

const TIER_NAME_KEYS: Readonly<Record<WorldDevelopmentTier, TheWorldMessageKey>> = {
  0: "theWorld.tier.0.name",
  1: "theWorld.tier.1.name",
  2: "theWorld.tier.2.name",
  3: "theWorld.tier.3.name",
  4: "theWorld.tier.4.name",
  5: "theWorld.tier.5.name",
};

const HAT_LABEL_KEYS: Readonly<Record<WorldAdmiralHat, TheWorldMessageKey>> = {
  admiral: "theWorld.admiral.hat.admiral",
  crown: "theWorld.admiral.hat.crown",
  explorer: "theWorld.admiral.hat.explorer",
  flower_crown: "theWorld.admiral.hat.flower_crown",
  none: "theWorld.admiral.hat.none",
};

const STAMP_TITLE_KEYS: Readonly<Record<WorldStampId, TheWorldMessageKey>> = {
  first_dive: "theWorld.stamps.item.first_dive.title",
  squadron_flight: "theWorld.stamps.item.squadron_flight.title",
  campfire_party: "theWorld.stamps.item.campfire_party.title",
  rain_umbrella_walk: "theWorld.stamps.item.rain_umbrella_walk.title",
  photo_snap: "theWorld.stamps.item.photo_snap.title",
  sky_ring_combo: "theWorld.stamps.item.sky_ring_combo.title",
  tier5_citadel: "theWorld.stamps.item.tier5_citadel.title",
  objective_celebration: "theWorld.stamps.item.objective_celebration.title",
};

const BIOME_LABEL_KEYS: Readonly<Record<WorldVillageBiome, TheWorldMessageKey>> = {
  meadow: "theWorld.biome.meadow",
  sakura: "theWorld.biome.sakura",
  citadel: "theWorld.biome.citadel",
  autumn: "theWorld.biome.autumn",
  snow: "theWorld.biome.snow",
};

const EMPTY_TASKFORCES: readonly WorldTaskforceSummary[] = [];
function useFallbackTaskforces(): readonly WorldTaskforceSummary[] {
  return EMPTY_TASKFORCES;
}

const EMPTY_OBJECTIVE_SNAPSHOTS: Readonly<Record<string, import("../deps.js").WorldObjectiveLiveSummary>> = {};
function useFallbackObjectiveSnapshots(): Readonly<Record<string, import("../deps.js").WorldObjectiveLiveSummary>> {
  return EMPTY_OBJECTIVE_SNAPSHOTS;
}

function readDistrictObjectives(
  source: WorldDistrictSpec | WorldUniqueTheaterEntry,
  deps: TheWorldClientDeps,
  objectiveSnapshots: typeof EMPTY_OBJECTIVE_SNAPSHOTS,
): readonly WorldDistrictLinkedObjective[] {
  const records = deps.readObjectiveRecords();
  const byId = new Map(records.map((r) => [r.id, r]));
  const clusters = deps.clusters.get();
  const clusterById = new Map<string, (typeof clusters)[number]>();
  for (const cluster of clusters) {
    if (cluster.row?.commodore) continue;
    clusterById.set(cluster.id, cluster);
    if (cluster.root) clusterById.set(cluster.root, cluster);
    if (cluster.avatarObjectiveId) clusterById.set(cluster.avatarObjectiveId, cluster);
  }

  function describe(
    normalizedId: string,
    owner: Pick<WorldDistrictSpec, "commodoreId" | "commodoreName">,
    rec: (typeof records)[number] | undefined,
    cluster: (typeof clusters)[number] | undefined,
  ): WorldDistrictLinkedObjective {
    const resolvedId = rec?.id ?? cluster?.root ?? cluster?.avatarObjectiveId ?? normalizedId;
    const live = objectiveSnapshots[resolvedId] ?? objectiveSnapshots[normalizedId];
    const clusterStatus = cluster?.row?.glyph === "done"
      ? "done"
      : cluster?.row?.glyph === "review" || cluster?.row?.personTurnAt !== undefined
        ? "review"
        : cluster?.row?.glyph === "fresh"
          ? "fresh"
          : cluster
            ? "active"
            : undefined;
    return {
      id: resolvedId,
      executionMode: rec?.executionMode ?? cluster?.executionMode,
      title: rec?.title ?? cluster?.title ?? normalizedId.slice(0, 8),
      status: live?.status ?? (typeof rec?.status === "string" ? rec.status : clusterStatus),
      commodoreId: owner.commodoreId,
      commodoreName: owner.commodoreName,
      ...(live ? {
        progressDone: live.doneMissions,
        progressTotal: live.totalMissions,
        pendingCriteria: live.pendingCriteria,
      } : {}),
    };
  }

  if ("linkedObjectiveIds" in source) {
    return source.linkedObjectiveIds.map((rawId) => {
      const normalizedId = rawId.startsWith("objective:") ? rawId.slice("objective:".length) : rawId;
      const rec = byId.get(rawId) ?? byId.get(normalizedId);
      const cluster = clusterById.get(rawId) ?? clusterById.get(normalizedId);
      return describe(normalizedId, source, rec, cluster);
    });
  }
  return source.linkedObjectives.map((ref) => {
    const rec = byId.get(ref.objectiveId);
    const cluster = clusterById.get(ref.objectiveId) ?? clusterById.get(`objective:${ref.objectiveId}`);
    return describe(ref.objectiveId, ref, rec, cluster);
  });
}

function WorldWarpVeilCanvas({
  mode,
  reducedMotion,
}: {
  readonly mode: WormholeCanvasMode;
  readonly reducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return startWormholeCanvas(canvas, { mode, reducedMotion });
  }, [mode, reducedMotion]);
  return <canvas ref={canvasRef} className="the-world-warp-canvas" aria-hidden="true" />;
}

/** 다른 함대로 건너갈 때의 마지막 장면. 3D 자원은 비우고 그림 한 장만 남겨, 돌아오면 다시 그리는 동안 보인다. */
const lastFrames = new WeakMap<ServerStore, HTMLCanvasElement>();

function WorldLastFrame({ frame }: { readonly frame: HTMLCanvasElement }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    frame.className = "the-world-last-frame-canvas";
    hostRef.current?.replaceChildren(frame);
  }, [frame]);
  return <div ref={hostRef} className="the-world-last-frame" aria-hidden="true" />;
}

const TONE_ARCH_HEX: Readonly<Record<string, number>> = {
  crimson: 0xe66a6a,
  amber: 0xf4b942,
  moss: 0x6ec274,
  teal: 0x4cc7b8,
  cerulean: 0x5ba8f0,
  indigo: 0x8580f0,
  plum: 0xc27ce6,
  rose: 0xe878a8,
};

const LIVE_EVENT_CHIP_DURATION_MS = 5_500;

interface WorldLiveEventChip {
  readonly id: string;
  readonly kind: "ask" | "done";
  readonly village: WorldVillageSpec;
}

const FISH_TITLE_KEYS: Readonly<Record<WorldFishId, TheWorldMessageKey>> = {
  meadow_minnow: "theWorld.fishing.fish.meadow_minnow.title",
  golden_koi: "theWorld.fishing.fish.golden_koi.title",
  starlight_trout: "theWorld.fishing.fish.starlight_trout.title",
  cherry_loach: "theWorld.fishing.fish.cherry_loach.title",
  moon_jelly: "theWorld.fishing.fish.moon_jelly.title",
  rainbow_carp: "theWorld.fishing.fish.rainbow_carp.title",
  star_shell: "theWorld.fishing.fish.star_shell.title",
  message_bottle: "theWorld.fishing.fish.message_bottle.title",
};

const FISH_DESC_KEYS: Readonly<Record<WorldFishId, TheWorldMessageKey>> = {
  meadow_minnow: "theWorld.fishing.fish.meadow_minnow.desc",
  golden_koi: "theWorld.fishing.fish.golden_koi.desc",
  starlight_trout: "theWorld.fishing.fish.starlight_trout.desc",
  cherry_loach: "theWorld.fishing.fish.cherry_loach.desc",
  moon_jelly: "theWorld.fishing.fish.moon_jelly.desc",
  rainbow_carp: "theWorld.fishing.fish.rainbow_carp.desc",
  star_shell: "theWorld.fishing.fish.star_shell.desc",
  message_bottle: "theWorld.fishing.fish.message_bottle.desc",
};

const FISH_RARITY_KEYS: Readonly<Record<WorldFishRarity, TheWorldMessageKey>> = {
  common: "theWorld.fishing.rarityCommon",
  rare: "theWorld.fishing.rarityRare",
  legendary: "theWorld.fishing.rarityLegendary",
};

interface WorldFlightNavBannerState {
  readonly phase: "traveling" | "landed";
  readonly originLabel: string | null;
  readonly destinationLabel: string;
  readonly fromSky: boolean;
}

const FLIGHT_LANDED_BANNER_MS = 4_200;
const FLIGHT_TRAVEL_FALLBACK_MS = 1_600;

/** 깃발은 심은 좌표를 저장한다. 마을이 옮겨진 뒤에는 소속 구역이나 마을 자리로 다시 세운다. */
function anchorOperationFlag(
  flag: WorldOperationFlag | null,
  villages: readonly WorldVillageSpec[],
): WorldOperationFlag | null {
  const village = flag ? villages.find((v) => v.commodoreId === flag.commodoreId) : undefined;
  if (!flag || !village || Math.hypot(flag.x - village.x, flag.z - village.z) <= village.radius + 24) return flag;
  const { x, z } = village.districts.find((d) => d.id === flag.districtId) ?? village;
  return { ...flag, x, z };
}

function resolveWorldPlaceLabel(
  x: number,
  z: number,
  villages: readonly WorldVillageSpec[],
  t: ReturnType<typeof getWorldT>,
): string {
  let bestVillage: WorldVillageSpec | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < villages.length; i += 1) {
    const v = villages[i]!;
    const d = Math.hypot(x - v.x, z - v.z);
    if (d <= v.radius + 9.0 && d < bestDist) {
      bestDist = d;
      bestVillage = v;
    }
  }
  if (bestVillage) return bestVillage.label;
  if (Math.hypot(x - PLAZA.flightCenter.x, z - PLAZA.flightCenter.z) <= 22.0) return t("theWorld.flight.placePlaza");
  if (isNavalExtension(x, z)) return t("theWorld.region.harbor");
  const region = WORLD_REGION_SITES.find((site) => Math.hypot(x - site.x, z - site.z) < site.radius);
  if (region) return t(`theWorld.region.${region.id}`);
  return t("theWorld.flight.placeMeadow");
}

function formatFlightRouteStatus(
  t: ReturnType<typeof getWorldT>,
  kind: "over" | "landing" | "moving" | "landed" | "arrived",
  originLabel: string | null,
  targetLabel: string,
): string {
  const hasDistinctOrigin = Boolean(originLabel && originLabel !== targetLabel);
  if (kind === "over") {
    return hasDistinctOrigin
      ? t("theWorld.flight.statusRouteOver", { origin: originLabel!, place: targetLabel })
      : t("theWorld.flight.statusOver", { place: targetLabel });
  }
  if (kind === "landing") {
    return hasDistinctOrigin
      ? t("theWorld.flight.statusRouteLanding", { origin: originLabel!, target: targetLabel })
      : t("theWorld.flight.statusLanding", { target: targetLabel });
  }
  if (kind === "moving") {
    return hasDistinctOrigin
      ? t("theWorld.flight.statusRouteMoving", { origin: originLabel!, target: targetLabel })
      : t("theWorld.flight.statusMoving", { target: targetLabel });
  }
  if (kind === "landed") {
    return hasDistinctOrigin
      ? t("theWorld.flight.statusRouteLanded", { origin: originLabel!, target: targetLabel })
      : t("theWorld.flight.statusLanded", { target: targetLabel });
  }
  return hasDistinctOrigin
    ? t("theWorld.flight.statusRouteArrived", { origin: originLabel!, target: targetLabel })
    : t("theWorld.flight.statusArrived", { target: targetLabel });
}

function resolveDrawerMode(mode: string): WorldActorPanelMode | null {
  if (mode === "dialogue" || mode === "chat") return "chat";
  if (mode === "goals" || mode === "info" || mode === "settings") return mode;
  return null;
}

function findDistrictInVillages(
  villages: readonly WorldVillageSpec[],
  districtId: string | null,
): { readonly district: WorldDistrictSpec; readonly village: WorldVillageSpec } | null {
  if (!districtId) return null;
  for (const village of villages) {
    for (const district of village.districts) {
      if (district.id === districtId) {
        return { district, village };
      }
    }
  }
  return null;
}

export interface WorldPondCardProps {
  readonly open: boolean;
  readonly releasedFishIds: readonly string[];
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenCodex: () => void;
  readonly onClose: () => void;
}

export const WorldPondCard = memo(function WorldPondCard({
  open,
  releasedFishIds,
  locale,
  onOpenCodex,
  onClose,
}: WorldPondCardProps) {
  const t = getWorldT(locale);
  const cardRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open,
    surfaceRef: cardRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  if (!open) return null;

  return (
    <section
      ref={cardRef}
      className="the-world-pond-card"
      role="dialog"
      aria-label={t("theWorld.pond.aria")}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="the-world-pond-card-head">
        <span className="the-world-fish-catch-kicker">
          <WorldIcon name="sparkle" size={14} tone="teal" />
          <span>{t("theWorld.pond.title")}</span>
        </span>
        <span className="the-world-fish-rarity is-rare">
          {t("theWorld.pond.count", { count: releasedFishIds.length })}
        </span>
      </div>
      {releasedFishIds.length === 0 ? (
        <p className="the-world-fish-catch-desc">{t("theWorld.pond.empty")}</p>
      ) : (
        <div className="the-world-pond-species-list">
          {releasedFishIds.map((fid) => {
            const titleKey = FISH_TITLE_KEYS[fid as WorldFishId];
            return (
              <span key={fid} className="the-world-pond-species-chip">
                <WorldIcon name="sparkle" size={11} tone="teal" />
                <span>{titleKey ? t(titleKey) : fid}</span>
              </span>
            );
          })}
        </div>
      )}
      <div className="the-world-pond-card-actions">
        <button
          type="button"
          className="the-world-fishing-hud-btn"
          onClick={onOpenCodex}
        >
          <WorldIcon name="trophy" size={11} tone="amber" />
          <span>{t("theWorld.pond.openCodex")}</span>
        </button>
        <button
          type="button"
          className="the-world-fishing-hud-btn"
          onClick={onClose}
        >
          <WorldIcon name="close" size={11} />
          <span>{t("theWorld.pond.close")}</span>
        </button>
      </div>
    </section>
  );
});

const NOOP_SUBSCRIBE = () => () => {};

const FALLBACK_ADMIRAL_LIVE_STATE: WorldAdmiralLiveState = Object.freeze({
  enabled: false,
  starState: "idle",
  starReason: null,
  hasError: false,
  activeTasks: 0,
  working: false,
  openAsksCount: 0,
  openAsksByCommodoreId: Object.freeze({}),
  openAsks: Object.freeze([]),
  workingCommodoreIds: Object.freeze([]),
  latestBeam: null,
});

function useFallbackAdmiralLive(): WorldAdmiralLiveState {
  return FALLBACK_ADMIRAL_LIVE_STATE;
}

export default function WorldStage({ deps }: { readonly deps: TheWorldClientDeps }) {
  const store = useWorldStore();
  const [supplyOpen, setSupplyOpen] = useState(false);
  const supplyEnabledRef = useRef(false);
  const supplyCount = store.collection?.boxes ?? 0;
  const isSuspended = store.lifecycle === "suspended";
  const isForeground = isWorldForegroundLifecycle(store.lifecycle);
  const currentZone = useCurrentZone();
  const mailboxReadKeys = useMailboxReadKeys();
  const releasedFishIds = useReleasedFishIds();
  const readAdmiralLive = deps.useWorldAdmiralLive ?? useFallbackAdmiralLive;
  const admiralLive = readAdmiralLive();
  const snapshot = useWorldSnapshot(deps, isForeground, admiralLive.openAsksByCommodoreId);
  const operationFlag = useMemo(
    () => anchorOperationFlag(store.operationFlag, snapshot.villages),
    [store.operationFlag, snapshot.villages],
  );
  const operationFlagRef = useRef(operationFlag);
  const questBoardData = deps.useWorldQuestBoard(snapshot.actors);
  const readTaskforces = deps.useWorldTaskforces ?? useFallbackTaskforces;
  const taskforces = readTaskforces();
  const readObjectiveSnapshots = deps.useWorldObjectiveSnapshots ?? useFallbackObjectiveSnapshots;
  const objectiveSnapshots = readObjectiveSnapshots();
  const readObjectiveReadWatermarks = deps.useObjectiveReadWatermarks ?? useFallbackObjectiveReadWatermarks;
  const consoleReadWatermarks = readObjectiveReadWatermarks();
  const [mailboxReports, setMailboxReports] = useState<readonly WorldMailboxItem[]>([]);
  const mailboxCounts = useMemo(
    () => computeMailboxCounts(questBoardData, mailboxReadKeys, mailboxReports, consoleReadWatermarks),
    [consoleReadWatermarks, mailboxReadKeys, mailboxReports, questBoardData],
  );
  const unreadNewsMailCount = mailboxCounts.unreadNews;
  const unreadNewsMailCountRef = useRef(unreadNewsMailCount);
  unreadNewsMailCountRef.current = unreadNewsMailCount;

  // 콘솔 목표 상세에서 이미 읽은 완료 목표는 우체통 영속 키(목표 ID 기준)로 동기화한다.
  useEffect(() => {
    if (consoleReadWatermarks.size === 0 || questBoardData.completedMissions.length === 0) return;
    const storedSet = new Set(mailboxReadKeys);
    const toPersist: string[] = [];
    for (const mission of questBoardData.completedMissions) {
      if (isMailboxMissionRead(mission, storedSet)) continue;
      if (isMailboxMissionRead(mission, storedSet, consoleReadWatermarks)) {
        toPersist.push(resolveMailboxMissionKey(mission));
      }
    }
    if (toPersist.length > 0) {
      markMailboxRead(toPersist);
    }
  }, [consoleReadWatermarks, mailboxReadKeys, questBoardData.completedMissions]);
  const metricsLoading = useSyncExternalStore(
    isForeground ? deps.subscribeTheaterMetrics : NOOP_SUBSCRIBE,
    deps.isTheaterMetricsLoading,
    deps.isTheaterMetricsLoading,
  );

  const rootRef = useRef<HTMLDivElement | null>(null);
  const worldPresenceRootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const serverStore = useFleetLead();
  const [worldPresencePanel, setWorldPresencePanel] = useState<WorldPresencePanel | null>(null);
  const isWorldOpen = store.lifecycle === "open";

  useEffect(() => {
    if (!isWorldOpen || !serverStore) {
      setWorldPresencePanel(null);
      return;
    }
    const presenceRootEl = worldPresenceRootRef.current;
    const doc = presenceRootEl?.ownerDocument;
    if (!presenceRootEl || !doc) {
      setWorldPresencePanel(null);
      return;
    }
    const panel = getWorldPresenceSurface(serverStore, doc).registerTarget({
      surface: "world",
      target: WORLD_ROOM_MAIN_TARGET,
      element: presenceRootEl,
    });
    setWorldPresencePanel(panel);

    const handleWorldInput = (event: Event) => {
      if (!event.isTrusted) return;
      if (!isWorldOwnedEditableTarget(event.target, presenceRootEl)) return;
      panel.activate("editing");
    };
    const handleWorldFocusOut = (event: FocusEvent) => {
      if (!isWorldOwnedEditableTarget(event.target, presenceRootEl)) return;
      panel.setMode("viewing");
    };
    presenceRootEl.addEventListener("input", handleWorldInput, { passive: true });
    presenceRootEl.addEventListener("focusout", handleWorldFocusOut, { passive: true });

    return () => {
      presenceRootEl.removeEventListener("input", handleWorldInput);
      presenceRootEl.removeEventListener("focusout", handleWorldFocusOut);
      setWorldPresencePanel(null);
      panel.dispose();
    };
  }, [isWorldOpen, serverStore]);
  const runtimeRef = useRef<WorldRuntimeHandle | null>(null);
  const labelsOverlayRef = useRef<WorldLabelsOverlayHandle | null>(null);
  const minimapRef = useRef<WorldMinimapHandle | null>(null);
  const lastPlayerPoseRef = useRef({ x: Number.NaN, z: Number.NaN, yaw: Number.NaN });

  // 구조 상태만 React state에 보관(목록·말풍선·근접·선택 변경 시에만 갱신, 평시 0Hz)
  const [labelMetas, setLabelMetas] = useState<readonly WorldActorLabelMeta[]>([]);
  const [liveEventChip, setLiveEventChip] = useState<WorldLiveEventChip | null>(null);
  const [recapItems, setRecapItems] = useState<readonly WorldRecapDeltaItem[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [celebrationToast, setCelebrationToast] = useState<string | null>(null);
  const [controlsGuideOpen, setControlsGuideOpen] = useState(false);
  const [onboardingHintVisible, setOnboardingHintVisible] = useState(false);
  const [focusTimerDocked, setFocusTimerDocked] = useState(false);
  const [focusTimerStartRequest, setFocusTimerStartRequest] = useState<{
    readonly minutes: number;
    readonly nonce: number;
  } | null>(null);
  const focusStartNonceRef = useRef(0);
  const [debugPanelVisible, setDebugPanelVisible] = useState(false);
  const [playerHovered, setPlayerHovered] = useState(false);
  const [actorHovered, setActorHovered] = useState(false);
  const hoveredActorIdRef = useRef<string | null>(null);
  const [skyHoverTarget, setSkyHoverTarget] = useState<WorldSkyHoverTarget | null>(null);
  const [takeoffOriginLabel, setTakeoffOriginLabel] = useState<string | null>(null);
  const [flightAreaLabel, setFlightAreaLabel] = useState<string | null>(null);
  const [flightNavBanner, setFlightNavBanner] = useState<WorldFlightNavBannerState | null>(null);
  const playerWorldPosRef = useRef({ x: 0, z: 0 });
  const takeoffOriginLabelRef = useRef<string | null>(null);
  const flightAreaLabelRef = useRef<string | null>(null);
  const flightNavTimerRef = useRef<number | null>(null);
  const pendingFlightNavRef = useRef<FlightNavigation | null>(null);
  const prevFlightBannerOverviewRef = useRef(store.overviewMode);
  const overviewModeRef = useRef(store.overviewMode);
  overviewModeRef.current = store.overviewMode;
  const [ringComboHud, setRingComboHud] = useState<{ readonly count: number; readonly boost: boolean } | null>(null);
  const [companionRosterOpen, setCompanionRosterOpen] = useState(false);
  const [nearMailbox, setNearMailbox] = useState(false);
  const [nearParadeBell, setNearParadeBell] = useState(false);
  const [nearGuildHall, setNearGuildHall] = useState(false);
  const [nearRoundtable, setNearRoundtable] = useState(false);
  const [warRoomInitialTab, setWarRoomInitialTab] = useState<WorldWarRoomTab>("overview");
  const [nearWindmillVillageId, setNearWindmillVillageId] = useState<string | null>(null);
  const [nearTrophyVillageId, setNearTrophyVillageId] = useState<string | null>(null);
  const [hoveredTrophyVillageId, setHoveredTrophyVillageId] = useState<string | null>(null);
  const [routineBoardOpen, setRoutineBoardOpen] = useState(false);
  const [routineBoardCommodoreId, setRoutineBoardCommodoreId] = useState<string | null>(null);
  const [nearCampfire, setNearCampfire] = useState(false);
  const [nearPond, setNearPond] = useState(false);
  const [nearFishingWater, setNearFishingWater] = useState(false);
  const [nearActivitySpot, setNearActivitySpot] = useState<ResolvedWorldActivitySpot | null>(null);
  const [activeActivitySession, setActiveActivitySession] = useState<WorldActivityOverlaySession | null>(null);
  const [activeActivitySeat, setActiveActivitySeat] = useState<WorldSeatSpec | null>(null);
  const [activeActivityRideId, setActiveActivityRideId] = useState<string | null>(null);
  const [activityRideBannerText, setActivityRideBannerText] = useState<ActivityLocalizedText | null>(null);
  const [activeCameraOverrideId, setActiveCameraOverrideId] = useState<string | null>(null);
  const [activeAmbientSoundId, setActiveAmbientSoundId] = useState<string | null>(null);
  const [pondViewOpen, setPondViewOpen] = useState(false);
  const subscribeApprovalsOpen = deps.subscribeApprovalsOpen ?? noopApprovalsSubscribe;
  const readApprovalsOpen = deps.isApprovalsOpen ?? readApprovalsClosed;
  const approvalsOpen = useSyncExternalStore(
    isForeground ? subscribeApprovalsOpen : NOOP_SUBSCRIBE,
    readApprovalsOpen,
    readApprovalsClosed,
  );
  const [approvalCardManualCollapsed, setApprovalCardManualCollapsed] = useState(
    () => questBoardData.pendingApprovalsCount > 0,
  );
  const [approvalCardAutoCollapsed, setApprovalCardAutoCollapsed] = useState(false);
  const prevMinimapModeRef = useRef(store.minimapMode);
  const prevOverviewModeRef = useRef(store.overviewMode);
  const prevFloatingApprovalItemsCountRef = useRef(0);
  const approvalCardCollapsed = approvalCardManualCollapsed || approvalCardAutoCollapsed;
  const { outfitTarget } = store;
  const [initialPropId, setInitialPropId] = useState<string>();
  const [stampBookInitialTab, setStampBookInitialTab] = useState<WorldStampBookTab>("stamps");
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [bootCompiling, setBootCompiling] = useState(false);
  const stageServer = useFleetLead();
  const [lastFrame, setLastFrame] = useState(() => stageServer ? lastFrames.get(stageServer) ?? null : null);
  const [runtimeRetryNonce, setRuntimeRetryNonce] = useState(0);
  const companionShellRef = useRef<HTMLDivElement | null>(null);
  const ringGuideElRef = useRef<HTMLDivElement | null>(null);
  const ringGuideChevronRef = useRef<HTMLSpanElement | null>(null);
  const ringGuideDistRef = useRef<HTMLSpanElement | null>(null);
  const ringGuideAltRef = useRef<HTMLSpanElement | null>(null);
  const lastRingGuideVisibleRef = useRef(false);
  const lastRingGuideDistRef = useRef(-1);
  const lastRingGuideAltRef = useRef<"" | "↑" | "↓">("");
  const fishCatchOriginRef = useRef<{ x: number; z: number } | null>(null);
  const pondViewOpenRef = useRef(pondViewOpen);
  pondViewOpenRef.current = pondViewOpen;
  const nearMailboxRef = useRef(nearMailbox);
  nearMailboxRef.current = nearMailbox;
  const nearParadeBellRef = useRef(nearParadeBell);
  nearParadeBellRef.current = nearParadeBell;
  const nearGuildHallRef = useRef(nearGuildHall);
  nearGuildHallRef.current = nearGuildHall;
  const nearRoundtableRef = useRef(nearRoundtable);
  nearRoundtableRef.current = nearRoundtable;
  const nearWindmillVillageIdRef = useRef<string | null>(nearWindmillVillageId);
  nearWindmillVillageIdRef.current = nearWindmillVillageId;
  const nearWindmillDistRef = useRef<number>(Number.POSITIVE_INFINITY);
  const nearTrophyVillageIdRef = useRef<string | null>(nearTrophyVillageId);
  nearTrophyVillageIdRef.current = nearTrophyVillageId;
  const nearTrophyDistRef = useRef<number>(Number.POSITIVE_INFINITY);
  const hoveredTrophyVillageIdRef = useRef<string | null>(hoveredTrophyVillageId);
  hoveredTrophyVillageIdRef.current = hoveredTrophyVillageId;
  const routineBoardOpenRef = useRef(routineBoardOpen);
  routineBoardOpenRef.current = routineBoardOpen;
  const nearCampfireRef = useRef(nearCampfire);
  nearCampfireRef.current = nearCampfire;
  const nearPondRef = useRef(nearPond);
  nearPondRef.current = nearPond;
  const nearFishingWaterRef = useRef(nearFishingWater);
  nearFishingWaterRef.current = nearFishingWater;
  const nearActivitySpotRef = useRef<ResolvedWorldActivitySpot | null>(nearActivitySpot);
  nearActivitySpotRef.current = nearActivitySpot;
  const nearActivityDistRef = useRef<number>(Number.POSITIVE_INFINITY);
  const challengeControlsRef = useRef<(activityId: string) => WorldChallengeControls>(() => {
    throw new Error("Challenge controls are ready after the first render");
  });
  const leaveChallengeRef = useRef<(activityId: string) => void>(() => {});
  const [challengeSky, setChallengeSky] = useState<WorldChallengeAtmosphere>();
  const getRestingMonggles = useCallback(() => runtimeRef.current?.getRestingMonggles() ?? [], []);
  const activeActivitySessionRef = useRef<WorldActivityOverlaySession | null>(activeActivitySession);
  activeActivitySessionRef.current = activeActivitySession;
  const activityOverlayOpenRef = useRef(false);
  activityOverlayOpenRef.current = activeActivitySession !== null;
  const activeActivitySeatRef = useRef<WorldSeatSpec | null>(activeActivitySeat);
  activeActivitySeatRef.current = activeActivitySeat;
  const activitySeatActiveRef = useRef(false);
  activitySeatActiveRef.current = activeActivitySeat !== null;
  const activeActivityRideIdRef = useRef<string | null>(activeActivityRideId);
  activeActivityRideIdRef.current = activeActivityRideId;
  const activityRideActiveRef = useRef(false);
  const challengeRunningRef = useRef(false);
  activityRideActiveRef.current = activeActivityRideId !== null;
  const activityCameraOverrideActiveRef = useRef(false);
  activityCameraOverrideActiveRef.current = activeCameraOverrideId !== null;
  const weatherHistoryRef = useRef<{
    current: typeof store.weatherMode;
    previous: typeof store.weatherMode | null;
    changedAt: number;
  }>({
    current: store.weatherMode,
    previous: null,
    changedAt: 0,
  });
  if (weatherHistoryRef.current.current !== store.weatherMode) {
    weatherHistoryRef.current = {
      current: store.weatherMode,
      previous: weatherHistoryRef.current.current,
      changedAt: Date.now(),
    };
  }
  const nearActorIdRef = useRef<string | null>(store.nearActorId);
  nearActorIdRef.current = store.nearActorId;
  const preferredInteractRef = useRef<{
    readonly target: WorldLandmarkInteractTarget;
    readonly originX: number;
    readonly originZ: number;
    arrived: boolean;
  } | null>(null);
  const [resolvedInteractTarget, setResolvedInteractTarget] = useState<WorldActiveInteractTarget>(null);
  const resolvedInteractTargetRef = useRef<WorldActiveInteractTarget>(null);
  const activeInteractTargetRef = useRef<WorldActiveInteractTarget>(null);
  const lastProximityDistRef = useRef({
    nearActorDist: Number.POSITIVE_INFINITY,
    brookEdgeDist: Number.POSITIVE_INFINITY,
  });
  const fishCatchTimerRef = useRef<number | null>(null);
  const ringComboTimerRef = useRef<number | null>(null);
  const villageDragCleanupRef = useRef<(() => void) | null>(null);
  const [overviewDragLink, setOverviewDragLink] = useState<{
    readonly fromVillage: WorldVillageSpec;
    readonly startX: number;
    readonly startY: number;
    readonly curX: number;
    readonly curY: number;
    readonly targetVillage: WorldVillageSpec | null;
  } | null>(null);

  const controlsGuideOpenRef = useRef(controlsGuideOpen);
  controlsGuideOpenRef.current = controlsGuideOpen;
  const playerHoveredRef = useRef(playerHovered);
  playerHoveredRef.current = playerHovered;
  const skyHoverTargetRef = useRef(skyHoverTarget);
  skyHoverTargetRef.current = skyHoverTarget;

  const toastTimerRef = useRef<number | null>(null);
  const celebrationTimerRef = useRef<number | null>(null);
  const liveEventTimerRef = useRef<number | null>(null);
  const prevLiveVillageStatsRef = useRef<Map<string, { readonly completed: number; readonly asks: number }> | null>(null);
  const recapCheckedOpenRef = useRef(false);
  const prevDistrictTiersRef = useRef<Map<string, WorldDevelopmentTier>>(new Map());
  const suppressVillageClickRef = useRef(false);
  const villagesRef = useRef<readonly WorldVillageSpec[]>(snapshot.villages);
  villagesRef.current = snapshot.villages;
  const actorsRef = useRef<readonly WorldActorSpec[]>(snapshot.actors);
  actorsRef.current = snapshot.actors;
  const urgentCursorRef = useRef(-1);

  const syncResolvedInteractTarget = useCallback((
    px: number,
    pz: number,
    nearActorDist: number,
    brookEdgeDist: number,
    fromFrame = false,
  ) => {
    const pref = preferredInteractRef.current;
    if (pref && fromFrame && Number.isFinite(px) && Number.isFinite(pz)) {
      const distFromOrigin = Math.hypot(px - pref.originX, pz - pref.originZ);
      if (!pref.arrived) {
        if (distFromOrigin <= 2.2) {
          pref.arrived = true;
        }
      } else if (distFromOrigin > 2.2) {
        preferredInteractRef.current = null;
      }
    }
    const validPos = Number.isFinite(px) && Number.isFinite(pz);
    const next = resolveActiveInteractTarget({
      nearMailbox: nearMailboxRef.current,
      nearParadeBell: nearParadeBellRef.current,
      nearGuildHall: nearGuildHallRef.current,
      nearRoundtable: nearRoundtableRef.current,
      nearWindmill: Boolean(nearWindmillVillageIdRef.current),
      nearTrophyStatue: Boolean(nearTrophyVillageIdRef.current),
      nearCampfire: nearCampfireRef.current,
      nearPond: nearPondRef.current,
      nearActivity: nearActivitySpotRef.current !== null,
      activityPriority: nearActivitySpotRef.current?.priority,
      nearActor: Boolean(nearActorIdRef.current),
      nearFishingWater: nearFishingWaterRef.current,
      mailboxDist: validPos ? Math.hypot(px - MAILBOX_POS.x, pz - MAILBOX_POS.z) : Number.POSITIVE_INFINITY,
      paradeBellDist: validPos ? Math.hypot(px - PARADE_BELL_POS.x, pz - PARADE_BELL_POS.z) : Number.POSITIVE_INFINITY,
      guildHallDist: validPos
        ? Math.hypot(px - WORLD_GUILD_HALL_POS.x, pz - WORLD_GUILD_HALL_POS.z)
        : Number.POSITIVE_INFINITY,
      roundtableDist: validPos
        ? Math.hypot(px - WORLD_ROUNDTABLE_POS.x, pz - WORLD_ROUNDTABLE_POS.z)
        : Number.POSITIVE_INFINITY,
      windmillDist: nearWindmillDistRef.current,
      trophyStatueDist: nearTrophyDistRef.current,
      campfireDist: validPos
        ? Math.hypot(px - WORLD_CAMPFIRE_BENCH_POS.x, pz - WORLD_CAMPFIRE_BENCH_POS.z)
        : Number.POSITIVE_INFINITY,
      pondEdgeDist: validPos
        ? Math.max(0, Math.hypot(px - STARLIGHT_POND_POS.x, pz - STARLIGHT_POND_POS.z) - 1.82)
        : Number.POSITIVE_INFINITY,
      activityDist: nearActivityDistRef.current,
      actorDist: nearActorDist,
      brookEdgeDist,
      preferredTarget: preferredInteractRef.current?.target ?? null,
    });
    if (next !== resolvedInteractTargetRef.current) {
      resolvedInteractTargetRef.current = next;
      setResolvedInteractTarget(next);
    }
  }, []);

  useEffect(() => {
    const pose = lastPlayerPoseRef.current;
    const dists = lastProximityDistRef.current;
    syncResolvedInteractTarget(pose.x, pose.z, dists.nearActorDist, dists.brookEdgeDist);
  }, [
    nearActivitySpot,
    nearCampfire,
    nearFishingWater,
    nearGuildHall,
    nearMailbox,
    nearParadeBell,
    nearPond,
    nearRoundtable,
    nearTrophyVillageId,
    nearWindmillVillageId,
    store.nearActorId,
    syncResolvedInteractTarget,
  ]);

  const clearFlightNavBanner = useCallback(() => {
    if (flightNavTimerRef.current !== null) {
      window.clearTimeout(flightNavTimerRef.current);
      flightNavTimerRef.current = null;
    }
    pendingFlightNavRef.current = null;
    setFlightNavBanner(null);
  }, []);

  const showTravelingFlightNav = useCallback((info: FlightNavigation) => {
    if (flightNavTimerRef.current !== null) {
      window.clearTimeout(flightNavTimerRef.current);
      flightNavTimerRef.current = null;
    }
    pendingFlightNavRef.current = info;
    setFlightNavBanner({
      phase: "traveling",
      originLabel: info.originLabel,
      destinationLabel: info.destinationLabel,
      fromSky: info.fromSky,
    });
    flightNavTimerRef.current = window.setTimeout(() => {
      flightNavTimerRef.current = null;
      setFlightNavBanner((prev) => (prev?.phase === "traveling" ? null : prev));
    }, FLIGHT_TRAVEL_FALLBACK_MS);
  }, []);

  const showLandedFlightNav = useCallback((info: {
    readonly originLabel: string | null;
    readonly destinationLabel: string;
    readonly fromSky: boolean;
  }) => {
    if (flightNavTimerRef.current !== null) {
      window.clearTimeout(flightNavTimerRef.current);
      flightNavTimerRef.current = null;
    }
    pendingFlightNavRef.current = null;
    setFlightNavBanner({
      phase: "landed",
      originLabel: info.originLabel,
      destinationLabel: info.destinationLabel,
      fromSky: info.fromSky,
    });
    flightNavTimerRef.current = window.setTimeout(() => {
      flightNavTimerRef.current = null;
      setFlightNavBanner(null);
    }, FLIGHT_LANDED_BANNER_MS);
  }, []);

  const { sample: sampleClueConditions, control: clueControl, clue, invitation } = useCollectionClue(store);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const lastHoverPickRef = useRef(0);
  const flightPickRef = useRef<{
    x: number;
    y: number;
    picked?: ReturnType<WorldRuntimeHandle["pickFlightLandingAt"]>;
  } | null>(null);

  const nextPropCheck = useRef(0);
  const handleFramePositions = useCallback((positions: WorldFrameOverlayPositions) => {
    minimapRef.current?.updatePlayer(positions.playerWorldX, positions.playerWorldZ, positions.playerYaw);

    const px = positions.playerWorldX;
    const pz = positions.playerWorldZ;
    const now = performance.now();
    if (now >= nextPropCheck.current) {
      nextPropCheck.current = now + 250;
      sampleClueConditions(runtimeRef.current?.getNightFactor() ?? 0, getWorldStoreSnapshot().timeMode);
      void checkWorldProps(villagesRef.current, px, pz);
    }
    playerWorldPosRef.current.x = px;
    playerWorldPosRef.current.z = pz;
    if (overviewModeRef.current) {
      const hover = flightPickRef.current;
      if (hover && !pointerDownRef.current && now - lastHoverPickRef.current >= HOVER_PICK_THROTTLE_MS
        && (hover.picked === undefined || runtimeRef.current?.landingViewChanged())) {
        lastHoverPickRef.current = now;
        const picked = runtimeRef.current?.pickFlightLandingAt(hover.x, hover.y) ?? null;
        hover.picked = picked;
        runtimeRef.current?.setLandingPreview(picked);
        const hitDistrict = picked?.district ?? null;
        const hitVillage = hitDistrict
          ? villagesRef.current.find((v) => v.id === hitDistrict.villageId) ?? null
          : picked?.village ?? null;
        if (hitVillage) {
          const actor = actorsRef.current.find(
            (a) => a.role === "commodore" && a.commodoreId === hitVillage.commodoreId,
          ) ?? null;
          const rootRect = rootRef.current?.getBoundingClientRect();
          setSkyHoverTarget({
            village: hitVillage,
            district: hitDistrict,
            actor,
            x: rootRect ? hover.x - rootRect.left : hover.x,
            y: rootRect ? hover.y - rootRect.top : hover.y,
          });
        } else if (skyHoverTargetRef.current !== null) {
          setSkyHoverTarget(null);
        }
      }
      const nextArea = resolveWorldPlaceLabel(px, pz, villagesRef.current, getWorldT(deps.commodore.language()));
      if (nextArea !== flightAreaLabelRef.current) {
        flightAreaLabelRef.current = nextArea;
        setFlightAreaLabel(nextArea);
      }
    }
    const pyaw = positions.playerYaw;
    lastProximityDistRef.current.nearActorDist = positions.nearActorDist;
    lastProximityDistRef.current.brookEdgeDist = positions.brookEdgeDist;

    // 모닥불·합동 작전 원탁 `E` 키 근접 판정 엣지 트리거 갱신 (상태 전환 시에만 리렌더, 평시 0Hz)
    const distCampfire = Math.hypot(px - WORLD_CAMPFIRE_BENCH_POS.x, pz - WORLD_CAMPFIRE_BENCH_POS.z);
    const nextNearCampfire = distCampfire <= CAMPFIRE_F_PRIORITY_RADIUS;
    if (nextNearCampfire !== nearCampfireRef.current) {
      nearCampfireRef.current = nextNearCampfire;
      setNearCampfire(nextNearCampfire);
    }
    const distGuildHall = Math.hypot(px - WORLD_GUILD_HALL_POS.x, pz - WORLD_GUILD_HALL_POS.z);
    const nextNearGuildHall = distGuildHall <= GUILD_HALL_INTERACT_RADIUS;
    if (nextNearGuildHall !== nearGuildHallRef.current) {
      nearGuildHallRef.current = nextNearGuildHall;
      setNearGuildHall(nextNearGuildHall);
    }
    const distRoundtable = Math.hypot(px - WORLD_ROUNDTABLE_POS.x, pz - WORLD_ROUNDTABLE_POS.z);
    const nextNearRoundtable = distRoundtable <= ROUNDTABLE_INTERACT_RADIUS;
    if (nextNearRoundtable !== nearRoundtableRef.current) {
      nearRoundtableRef.current = nextNearRoundtable;
      setNearRoundtable(nextNearRoundtable);
    }
    let bestWindmillId: string | null = null;
    let bestWindmillDist = Number.POSITIVE_INFINITY;
    const curVillages = villagesRef.current;
    for (let i = 0; i < curVillages.length; i += 1) {
      const v = curVillages[i]!;
      if ((v.routineTotalCount ?? v.routineCount) <= 0) continue;
      const wp = computeVillageWindmillPos(v);
      const d = Math.hypot(px - wp.x, pz - wp.z);
      if (d <= WORLD_WINDMILL_INTERACT_RADIUS && d < bestWindmillDist) {
        bestWindmillDist = d;
        bestWindmillId = v.id;
      }
    }
    nearWindmillDistRef.current = bestWindmillDist;
    if (bestWindmillId !== nearWindmillVillageIdRef.current) {
      nearWindmillVillageIdRef.current = bestWindmillId;
      setNearWindmillVillageId(bestWindmillId);
    }
    let bestTrophyId: string | null = null;
    let bestTrophyDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < curVillages.length; i += 1) {
      const v = curVillages[i]!;
      const hasTrophyContent =
        v.completedObjectiveCount > 0
        || (v.openFollowupCount ?? 0) > 0
        || (v.deliverablePrCount ?? 0) > 0
        || (v.deliverableEvidenceCount ?? 0) > 0;
      if (!hasTrophyContent) continue;
      const tp = runtimeRef.current?.getVillageTrophyStatuePos(v.id) ?? computeVillageTrophyStatuePos(v);
      const d = Math.hypot(px - tp.x, pz - tp.z);
      if (d <= WORLD_TROPHY_STATUE_INTERACT_RADIUS && d < bestTrophyDist) {
        bestTrophyDist = d;
        bestTrophyId = v.id;
      }
    }
    nearTrophyDistRef.current = bestTrophyDist;
    if (bestTrophyId !== nearTrophyVillageIdRef.current) {
      nearTrophyVillageIdRef.current = bestTrophyId;
      setNearTrophyVillageId(bestTrophyId);
    }
    const snapNow = getWorldStoreSnapshot();
    const activityQueryCtx: WorldActivityQueryContext = {
      nearbyAnimal: runtimeRef.current?.village?.nearby,
      playerX: px,
      playerZ: pz,
      currentRegionId: runtimeRef.current?.getCurrentRegionId() ?? null,
      timeMode: snapNow.timeMode,
      nightFactor: runtimeRef.current?.getNightFactor() ?? 0,
      weatherMode: snapNow.weatherMode,
      previousWeatherMode: weatherHistoryRef.current.previous,
      weatherChangedAt: weatherHistoryRef.current.changedAt,
      season: resolveWorldSeason(),
      rainbowActive: runtimeRef.current?.isRainbowActive() ?? false,
      companionActorIds: snapNow.companionActorIds,
      restingMonggleCount: selectRestingWorldMonggles(actorsRef.current).length,
      storage: createActivityStorageReader(
        snapNow.activityItems,
        snapNow.activityRecords,
        snapNow.activityNotes,
      ),
    };
    labelsOverlayRef.current?.applyFramePositions(positions, activityQueryCtx);
    const nearestActivityMatch = WORLD_ACTIVITY_REGISTRY.findNearestSpot(px, pz, activityQueryCtx);
    nearActivityDistRef.current = nearestActivityMatch?.dist ?? Number.POSITIVE_INFINITY;
    const nextActivitySpot = nearestActivityMatch?.spot ?? null;
    if ((nextActivitySpot?.key ?? null) !== (nearActivitySpotRef.current?.key ?? null)) {
      nearActivitySpotRef.current = nextActivitySpot;
      setNearActivitySpot(nextActivitySpot);
    }
    syncResolvedInteractTarget(px, pz, positions.nearActorDist, positions.brookEdgeDist, true);

    const prev = lastPlayerPoseRef.current;
    if (
      Number.isNaN(prev.x)
      || Math.abs(px - prev.x) >= 0.08
      || Math.abs(pz - prev.z) >= 0.08
      || Math.abs(pyaw - prev.yaw) >= 0.03
    ) {
      prev.x = px;
      prev.z = pz;
      prev.yaw = pyaw;
    }

    // 낚시 포획 지점에서 2.5m 이상 이동하면 포획 카드 자동 닫힘
    const catchOrigin = fishCatchOriginRef.current;
    if (catchOrigin !== null && !Number.isNaN(catchOrigin.x) && Math.hypot(px - catchOrigin.x, pz - catchOrigin.z) >= 2.5) {
      fishCatchOriginRef.current = null;
      if (fishCatchTimerRef.current !== null) {
        window.clearTimeout(fishCatchTimerRef.current);
        fishCatchTimerRef.current = null;
      }
      clearLastFishCatch();
    }

    // 비행 중 가장 가까운 하늘 링 오프스크린 방향 화살표 + 고도차(↑/↓) 0Hz Direct-DOM 갱신
    const guideEl = ringGuideElRef.current;
    if (guideEl) {
      const rg = positions.ringGuide;
      if (rg.visible) {
        if (!lastRingGuideVisibleRef.current) {
          guideEl.dataset.visible = "true";
        }
        guideEl.style.transform = `translate3d(${rg.xPx.toFixed(1)}px, ${rg.yPx.toFixed(1)}px, 0) translate(-50%, -50%)`;
        if (ringGuideChevronRef.current) {
          ringGuideChevronRef.current.style.transform = `rotate(${rg.angleRad.toFixed(3)}rad)`;
        }
        const roundedDist = Math.max(1, Math.round(rg.distM));
        if (roundedDist !== lastRingGuideDistRef.current && ringGuideDistRef.current) {
          lastRingGuideDistRef.current = roundedDist;
          ringGuideDistRef.current.textContent = `${roundedDist}m`;
        }
        const nextAlt: "" | "↑" | "↓" = rg.deltaY > 3.5 ? "↑" : rg.deltaY < -3.5 ? "↓" : "";
        if (nextAlt !== lastRingGuideAltRef.current && ringGuideAltRef.current) {
          lastRingGuideAltRef.current = nextAlt;
          ringGuideAltRef.current.textContent = nextAlt;
          ringGuideAltRef.current.style.display = nextAlt ? "" : "none";
        }
        lastRingGuideVisibleRef.current = true;
      } else if (lastRingGuideVisibleRef.current) {
        guideEl.dataset.visible = "false";
        lastRingGuideVisibleRef.current = false;
      }
    }
  }, [deps, sampleClueConditions]);

  const pushToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMessage(null);
    }, TOAST_DURATION_MS);
  }, []);

  const pushCelebrationToast = useCallback((msg: string) => {
    setCelebrationToast(msg);
    if (celebrationTimerRef.current !== null) window.clearTimeout(celebrationTimerRef.current);
    celebrationTimerRef.current = window.setTimeout(() => {
      celebrationTimerRef.current = null;
      setCelebrationToast(null);
    }, CELEBRATION_TOAST_DURATION_MS);
  }, []);

  const triggerStamp = useCallback((id: WorldStampId) => {
    if (!unlockStamp(id)) return;
    playStampUnlock();
    const tNow = getWorldT(deps.commodore.language());
    pushCelebrationToast(
      tNow("theWorld.stamps.unlockedToast", { title: tNow(STAMP_TITLE_KEYS[id]) }),
    );
  }, [deps, pushCelebrationToast]);

  const handleToggleControlsGuide = useCallback(() => {
    setControlsGuideOpen((prev) => {
      const next = !prev;
      if (next) {
        closeAllWorldModals();
        setOverviewMode(false);
        setPondViewOpen(false);
      }
      return next;
    });
  }, []);

  const handleCloseControlsGuide = useCallback(() => {
    setControlsGuideOpen(false);
  }, []);

  const handleToggleMinimap = useCallback(() => {
    cycleMinimapMode();
  }, []);

  const handleOpenRoundtable = useCallback(() => {
    playDistrictSelect();
    openRoundtable();
  }, []);

  const handleCloseRoundtable = useCallback(() => {
    closeRoundtable();
  }, []);

  const handleOpenRoutineBoard = useCallback((commodoreId?: string | null) => {
    closeAllWorldModals();
    setPondViewOpen(false);
    setControlsGuideOpen(false);
    deps.closeApprovals?.();
    playDistrictSelect();
    setRoutineBoardCommodoreId(commodoreId ?? null);
    setRoutineBoardOpen(true);
  }, [deps]);

  const handleOpenRoutineBoardFromHud = useCallback(() => {
    handleOpenRoutineBoard(null);
  }, [handleOpenRoutineBoard]);

  const handleOpenWindmillRoutineBoard = useCallback((village?: WorldVillageSpec | null) => {
    const target = village
      ?? (nearWindmillVillageIdRef.current
        ? villagesRef.current.find((v) => v.id === nearWindmillVillageIdRef.current) ?? null
        : null);
    handleOpenRoutineBoard(target?.commodoreId ?? null);
  }, [handleOpenRoutineBoard]);

  const handleOpenTrophyHall = useCallback((
    commodoreId?: string | null,
    section?: WorldTrophyHallSection | null,
  ) => {
    setPondViewOpen(false);
    setControlsGuideOpen(false);
    deps.closeApprovals?.();
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
    playDistrictSelect();
    openTrophyHall({
      commodoreId: commodoreId ?? null,
      section: section ?? null,
    });
  }, [deps]);

  const handleOpenTrophyHallFromHud = useCallback(() => {
    handleOpenTrophyHall(null, null);
  }, [handleOpenTrophyHall]);

  const handleOpenMemoryArchiveFromHud = useCallback(() => {
    setPondViewOpen(false);
    setControlsGuideOpen(false);
    deps.closeApprovals?.();
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
    playDistrictSelect();
    setWarRoomInitialTab("memory");
    openWarRoom();
  }, [deps]);

  const handleOpenTrophyStatue = useCallback((village?: WorldVillageSpec | null) => {
    const target = village
      ?? (nearTrophyVillageIdRef.current
        ? villagesRef.current.find((v) => v.id === nearTrophyVillageIdRef.current) ?? null
        : null);
    handleOpenTrophyHall(target?.commodoreId ?? null, null);
  }, [handleOpenTrophyHall]);

  const handleCloseRoutineBoard = useCallback(() => {
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
  }, []);

  const LANDING_DRAWER_BEAT_MS = 180;
  const pendingDiveArrivalRef = useRef<{
    readonly token: number;
    readonly onImpact: () => void;
    readonly onOpenDrawer: () => void;
  } | null>(null);
  const diveArrivalTokenRef = useRef(0);
  const diveDrawerTimerRef = useRef<number | null>(null);
  const clearPendingDiveArrival = useCallback(() => {
    diveArrivalTokenRef.current += 1;
    pendingDiveArrivalRef.current = null;
    if (diveDrawerTimerRef.current !== null) {
      window.clearTimeout(diveDrawerTimerRef.current);
      diveDrawerTimerRef.current = null;
    }
  }, []);

  /**
   * 사령관·지휘관 이동과 동일한 포물선 점프 착지 동선으로 원탁(단체방) 회의에 진입한다.
   *
   * - 거리 `> 3.5m`(또는 비행 중·`reducedMotion` 꺼짐): 기존 드로어·모달을 닫고 원탁 시점 지점으로
   *   포물선 점프한 뒤 착지 임팩트 → `LANDING_DRAWER_BEAT_MS`(180ms) 후 원탁 드로어와 회의를 연다.
   * - 거리 `≤ 3.5m`(이미 원탁 앞에 있어 다른 단체방으로 전환하는 경우 포함) 또는 `reducedMotion`:
   *   재점프 없이 즉시 원탁 드로어를 열어 입력 포커스(#3071)를 유지한다.
   */
  const approachRoundtableAndArrive = useCallback((taskforceId: string): boolean => {
    if (!taskforceId) return false;
    preferredInteractRef.current = null;
    clearPendingDiveArrival();
    const snap = getWorldStoreSnapshot();
    selectDistrict(null);
    closeStandup();
    closeDistrictContextMenu();
    closeSkyQuickMenu();
    closeQuestBoard();
    closeWarRoom();
    setInitialPropId(undefined);
    setStampBookOpen(false);
    closeMailbox();
    closeGazette();
    closeAdmiralCustomizer();
    closeRoundtable();
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
    deps.closeApprovals?.();
    setControlsGuideOpen(false);
    setPondViewOpen(false);
    if (snap.overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    if (snap.photoMode) setPhotoMode(false);
    if (snap.cinemaMode) setCinemaMode(false);
    if (snap.sittingAtCampfire) setSittingAtCampfire(false);

    const rt = runtimeRef.current;
    if (rt) {
      const startedDive = rt.approachRoundtable();
      if (startedDive) {
        if (snap.activeRoundtableTaskforceId !== null && snap.activeRoundtableTaskforceId !== taskforceId) {
          closeRoundtableMeeting();
        }
        closeActorInteraction();
        playWarp();
        const token = diveArrivalTokenRef.current + 1;
        diveArrivalTokenRef.current = token;
        pendingDiveArrivalRef.current = {
          token,
          onImpact: () => {
            playDistrictSelect();
          },
          onOpenDrawer: () => {
            openRoundtableMeeting(taskforceId);
          },
        };
        return true;
      }
    }

    playDistrictSelect();
    openRoundtableMeeting(taskforceId);
    return false;
  }, [clearPendingDiveArrival, deps]);

  const handleOpenTaskforceFromRoundtable = useCallback((taskforceId: string) => {
    approachRoundtableAndArrive(taskforceId);
  }, [approachRoundtableAndArrive]);

  const handleCreateTaskforceFromRoundtable = useCallback(() => {
    closeRoundtable();
    if (deps.openCreateTaskforce) {
      const tNow = getWorldT(deps.commodore.language());
      const memberGroups = aggregateWorldTheaters(snapshot.villages).sharedTheaters.map((shared) => ({
        id: shared.theaterId,
        label: shared.label,
        memberIds: shared.owners.map((owner) => owner.commodoreId),
      }));
      deps.openCreateTaskforce({
        ...(memberGroups.length > 0
          ? {
              memberGroups,
              memberGroupsLabel: tNow("theWorld.district.sharedGroupLabel"),
            }
          : {}),
        onCreated: (createdId) => {
          approachRoundtableAndArrive(createdId);
        },
      });
    }
  }, [approachRoundtableAndArrive, deps, snapshot.villages]);

  /**
   * 좌측 사이드바 사령관 클릭과 동일한 포물선 점프 착지 동선 공통 헬퍼.
   *
   * - 거리 `> 3.5m`(또는 비행 중·`reducedMotion` 꺼짐): 기존 드로어·모달을 닫고 포물선 아크로 이동한 뒤
   *   착지 임팩트 → `LANDING_DRAWER_BEAT_MS`(180ms) 후 목표 드로어/방사형 메뉴를 연다.
   * - 거리 `≤ 3.5m` 또는 `reducedMotion`: 점프 없이 방향 정렬 후 즉시 연다.
   */
  const approachActorAndArrive = useCallback((
    actorId: string,
    options?: {
      readonly openMode?: WorldActorPanelMode | "radial" | "none" | undefined;
      readonly objectiveId?: string | null | undefined;
      readonly greet?: "none" | "emote" | "speech" | undefined;
      readonly impactSound?: "select" | "chirp" | "none" | undefined;
      readonly closeModals?: boolean | undefined;
      readonly closeDrawerOnDive?: boolean | undefined;
      readonly syncConsoleCommodore?: boolean | undefined;
      readonly returnStack?: readonly WorldDrawerReturnOrigin[] | undefined;
    },
  ): boolean => {
    preferredInteractRef.current = null;
    clearPendingDiveArrival();
    const snap = getWorldStoreSnapshot();
    if (snap.cinemaMode) setCinemaMode(false);
    if (snap.overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    if (snap.sittingAtCampfire) setSittingAtCampfire(false);
    if (snap.selectedDistrictId !== null) selectDistrict(null);
    if (snap.standupOpen) closeStandup();
    if (options?.closeModals) {
      closeDistrictContextMenu();
      closeSkyQuickMenu();
      closeAllWorldModals();
      setRoutineBoardOpen(false);
      setRoutineBoardCommodoreId(null);
      setControlsGuideOpen(false);
      setPondViewOpen(false);
    }

    const targetActor = actorsRef.current.find((a) => a.id === actorId) ?? null;
    if (targetActor) {
      if (targetActor.role === "commodore" && targetActor.commodoreId) {
        deps.ensureCommodoreTranscript(targetActor.commodoreId);
        if (options?.syncConsoleCommodore) {
          deps.syncSelectedCommodoreInConsole?.(targetActor.commodoreId);
        }
      } else {
        const timelineId = targetActor.rootObjectiveId ?? targetActor.objectiveId ?? null;
        if (timelineId) deps.ensureObjectiveTimeline(timelineId);
      }
    }

    const playImpactCue = () => {
      const sound = options?.impactSound ?? "select";
      if (sound === "chirp") playMongleChirp();
      else if (sound === "select") playDistrictSelect();
    };

    const triggerArrivalReaction = () => {
      const greetMode = options?.greet ?? "emote";
      if (greetMode === "none") return;
      const liveActor = actorsRef.current.find((a) => a.id === actorId) ?? targetActor;
      const liveRt = runtimeRef.current;
      if (!liveActor || !liveRt) return;
      liveRt.playEmote(liveActor.id, liveActor.role === "commodore" ? "greet" : "cheer");
      if (greetMode === "speech") {
        const tNow = getWorldT(deps.commodore.language());
        const greeting = liveActor.role !== "commodore"
          ? tNow("theWorld.sidebarFocus.greetingObjective")
          : liveActor.state === "error"
            ? tNow("theWorld.sidebarFocus.greetingError")
            : liveActor.needsAttention
              ? tNow("theWorld.sidebarFocus.greetingAttention")
              : liveActor.state === "running"
                ? tNow("theWorld.sidebarFocus.greetingWorking")
                : tNow("theWorld.sidebarFocus.greetingIdle");
        liveRt.pushSpeech(liveActor.id, greeting);
      }
    };

    const openMode = options?.openMode ?? "none";
    const openArrivalSurface = () => {
      if (openMode === "none") return;
      const liveActor = actorsRef.current.find((a) => a.id === actorId) ?? targetActor;
      const resolvedId = liveActor?.id ?? actorId;
      if (openMode === "radial") {
        openActorRadialMenu(resolvedId);
        return;
      }
      openActorPanel(
        resolvedId,
        openMode,
        options?.objectiveId ?? null,
        options?.returnStack ? { returnStack: options.returnStack } : undefined,
      );
    };

    const rt = runtimeRef.current;
    if (rt) {
      const startedDive = rt.approachActor(actorId, { animate: true });
      if (startedDive) {
        if (options?.closeDrawerOnDive !== false) {
          closeActorInteraction();
        }
        playWarp();
        const token = diveArrivalTokenRef.current + 1;
        diveArrivalTokenRef.current = token;
        pendingDiveArrivalRef.current = {
          token,
          onImpact: () => {
            playImpactCue();
            triggerArrivalReaction();
          },
          onOpenDrawer: () => {
            openArrivalSurface();
          },
        };
        return true;
      }
      playImpactCue();
      triggerArrivalReaction();
      openArrivalSurface();
      return false;
    }

    playImpactCue();
    requestApproachActor(actorId);
    openArrivalSurface();
    return false;
  }, [clearPendingDiveArrival, deps]);

  const handleCloseRoundtableMeeting = useCallback(() => {
    closeRoundtableMeeting();
  }, []);

  const handleSelectCommodoreFromRoundtable = useCallback((commodoreId: string) => {
    const targetActor = actorsRef.current.find(
      (actor) => actor.role === "commodore" && actor.commodoreId === commodoreId,
    );
    if (!targetActor) return;
    const snap = getWorldStoreSnapshot();
    const taskforceId = snap.activeRoundtableTaskforceId;
    const nextReturnStack: readonly WorldDrawerReturnOrigin[] = taskforceId
      ? [...snap.drawerReturnStack, { kind: "roundtable", taskforceId }]
      : snap.drawerReturnStack;
    closeRoundtableMeeting();
    approachActorAndArrive(targetActor.id, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
      returnStack: nextReturnStack,
    });
  }, [approachActorAndArrive]);

  const handleOpenObjectiveFromRoundtable = useCallback((commodoreId: string, objectiveId: string) => {
    const targetActor = actorsRef.current.find(
      (actor) => actor.role === "commodore" && actor.commodoreId === commodoreId,
    );
    if (!targetActor) {
      deps.openObjectiveInConsole(commodoreId, objectiveId);
      suspendTheWorld();
      return;
    }
    const snap = getWorldStoreSnapshot();
    const taskforceId = snap.activeRoundtableTaskforceId;
    const nextReturnStack: readonly WorldDrawerReturnOrigin[] = taskforceId
      ? [...snap.drawerReturnStack, { kind: "roundtable", taskforceId }]
      : snap.drawerReturnStack;
    closeRoundtableMeeting();
    approachActorAndArrive(targetActor.id, {
      openMode: "goals",
      objectiveId,
      greet: "emote",
      impactSound: "select",
      returnStack: nextReturnStack,
    });
  }, [approachActorAndArrive, deps]);

  const handleOpenRoundtableInConsole = useCallback(() => {
    const taskforceId = getWorldStoreSnapshot().activeRoundtableTaskforceId;
    if (!taskforceId || !deps.openTaskforceInConsole) return;
    deps.openTaskforceInConsole(taskforceId);
    suspendTheWorld();
  }, [deps]);

  const handleDeleteRoundtableTaskforce = useCallback(() => {
    const taskforceId = getWorldStoreSnapshot().activeRoundtableTaskforceId;
    if (!taskforceId) return;
    deps.deleteTaskforceInConsole?.(taskforceId);
  }, [deps]);

  const handleOpenWarRoomFromRoundtable = useCallback(() => {
    closeRoundtable();
    setWarRoomInitialTab("overview");
    openWarRoom();
  }, []);

  const dismissLiveEventChip = useCallback(() => {
    if (liveEventTimerRef.current !== null) {
      window.clearTimeout(liveEventTimerRef.current);
      liveEventTimerRef.current = null;
    }
    setLiveEventChip(null);
  }, []);

  const visitEventVillage = useCallback((kind: WorldRecapDeltaItem["kind"], village: WorldVillageSpec) => {
    if (kind === "ask") {
      const actor = actorsRef.current.find(
        (a) => a.role === "commodore" && a.commodoreId === village.commodoreId,
      );
      if (actor) {
        approachActorAndArrive(actor.id, {
          openMode: "chat",
          greet: "emote",
          impactSound: "select",
        });
        return;
      }
    }
    playWarp();
    const wasFlying = getWorldStoreSnapshot().overviewMode;
    if (wasFlying) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    closeActorInteraction();
    selectDistrict(null);
    requestWorldTeleport(village.x, village.z);
  }, [approachActorAndArrive]);

  const handleClickLiveEventChip = useCallback(() => {
    if (!liveEventChip) return;
    const { kind, village } = liveEventChip;
    dismissLiveEventChip();
    visitEventVillage(kind, village);
  }, [dismissLiveEventChip, liveEventChip, visitEventVillage]);

  const handleSelectRecapItem = useCallback((item: WorldRecapDeltaItem) => {
    setRecapItems([]);
    visitEventVillage(item.kind, item.village);
  }, [visitEventVillage]);

  const handleDismissRecap = useCallback(() => {
    setRecapItems([]);
  }, []);

  const handleFocusTimerComplete = useCallback((minutes: number) => {
    recordFocusSessionComplete();
    const tNow = getWorldT(deps.commodore.language());
    runtimeRef.current?.ringParadeBell(tNow("theWorld.focusTimer.completeBellSpeech"));
    pushCelebrationToast(tNow("theWorld.focusTimer.completeToast", { minutes }));
  }, [deps, pushCelebrationToast]);

  const handleDismissFocusTimer = useCallback(() => {
    setFocusTimerOpen(false);
  }, []);

  const handleOpenPhotoFromGazette = useCallback(() => {
    setPhotoMode(true);
  }, []);

  const dismissFishCatch = useCallback(() => {
    if (fishCatchTimerRef.current !== null) {
      window.clearTimeout(fishCatchTimerRef.current);
      fishCatchTimerRef.current = null;
    }
    fishCatchOriginRef.current = null;
    clearLastFishCatch();
  }, []);

  const handleTogglePondView = useCallback(() => {
    setPondViewOpen((prev) => {
      const next = !prev;
      if (next) {
        dismissFishCatch();
        if (getWorldStoreSnapshot().fishingPhase !== "idle") {
          runtimeRef.current?.cancelFishing();
        }
        playPondSplash();
      } else {
        playDistrictSelect();
      }
      return next;
    });
  }, [dismissFishCatch]);

  const handleClosePondView = useCallback(() => {
    setPondViewOpen(false);
  }, []);

  const handleWarpTo = useCallback((x: number, z: number, _label: string, options?: WorldWarpOptions) => {
    dismissFishCatch();
    setPondViewOpen(false);
    setControlsGuideOpen(false);
    closeAllWorldModals();
    preferredInteractRef.current = options?.interactTarget
      ? { target: options.interactTarget, originX: x, originZ: z, arrived: false }
      : null;
    if (options?.interactTarget === "roundtable") {
      nearRoundtableRef.current = true;
      setNearRoundtable(true);
      syncResolvedInteractTarget(x, z, lastProximityDistRef.current.nearActorDist, lastProximityDistRef.current.brookEdgeDist);
    } else if (options?.interactTarget === "windmill") {
      syncResolvedInteractTarget(x, z, lastProximityDistRef.current.nearActorDist, lastProximityDistRef.current.brookEdgeDist);
    }
    const wasFlying = getWorldStoreSnapshot().overviewMode;
    const tNow = getWorldT(deps.commodore.language());
    const originLabel = wasFlying
      ? takeoffOriginLabelRef.current
      : resolveWorldPlaceLabel(playerWorldPosRef.current.x, playerWorldPosRef.current.z, villagesRef.current, tNow);
    const destinationLabel = _label.trim() || resolveWorldPlaceLabel(x, z, villagesRef.current, tNow);
    pendingFlightNavRef.current = { originLabel, destinationLabel, fromSky: wasFlying };
    if (wasFlying) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    requestWorldTeleport(x, z, options);
    blurStrandedHudControl(rootRef.current);
  }, [deps, dismissFishCatch, syncResolvedInteractTarget]);

  const handleWarpToDistrict = useCallback((district: WorldDistrictSpec, _village: WorldVillageSpec) => {
    preferredInteractRef.current = null;
    clearPendingDiveArrival();
    dismissFishCatch();
    setPondViewOpen(false);
    setControlsGuideOpen(false);
    closeAllWorldModals();
    const wasFlying = getWorldStoreSnapshot().overviewMode;
    const tNow = getWorldT(deps.commodore.language());
    const originLabel = wasFlying
      ? takeoffOriginLabelRef.current
      : resolveWorldPlaceLabel(playerWorldPosRef.current.x, playerWorldPosRef.current.z, villagesRef.current, tNow);
    const destinationLabel = `${_village.label} · ${district.label}`;
    const travelDist = Math.hypot(district.x - playerWorldPosRef.current.x, district.z - playerWorldPosRef.current.z);
    pendingFlightNavRef.current = { originLabel, destinationLabel, fromSky: wasFlying };
    if (wasFlying) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    const rt = runtimeRef.current;
    if (rt) {
      const startedDive = rt.teleport(district.x, district.z);
      if (startedDive) {
        showTravelingFlightNav({ originLabel, destinationLabel, fromSky: wasFlying });
        playWarp();
        const token = diveArrivalTokenRef.current + 1;
        diveArrivalTokenRef.current = token;
        pendingDiveArrivalRef.current = {
          token,
          onImpact: () => {
            playDistrictSelect();
          },
          onOpenDrawer: () => {
            selectDistrict(district.id);
          },
        };
        return;
      }
      if (wasFlying || travelDist > 3.5) {
        showLandedFlightNav({ originLabel, destinationLabel, fromSky: wasFlying });
      } else {
        pendingFlightNavRef.current = null;
      }
      selectDistrict(district.id);
      return;
    }
    requestWorldTeleport(district.x, district.z);
    selectDistrict(district.id);
  }, [clearPendingDiveArrival, deps, dismissFishCatch, showLandedFlightNav, showTravelingFlightNav]);

  const handleWarpAndChat = useCallback((
    village: WorldVillageSpec,
    district?: WorldDistrictSpec,
    options?: { readonly returnStack?: readonly WorldDrawerReturnOrigin[] | undefined },
  ) => {
    preferredInteractRef.current = null;
    clearPendingDiveArrival();
    dismissFishCatch();
    setPondViewOpen(false);
    setControlsGuideOpen(false);
    closeAllWorldModals();
    const wasFlying = getWorldStoreSnapshot().overviewMode;
    if (wasFlying) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    const actor = actorsRef.current.find(
      (a) => a.role === "commodore" && a.commodoreId === village.commodoreId,
    );
    const actorId = actor?.id ?? `commodore:${village.commodoreId}`;
    deps.ensureCommodoreTranscript(village.commodoreId);
    const rt = runtimeRef.current;
    let startedDive = false;
    if (rt) {
      if (!district && actor) {
        startedDive = rt.approachActor(actor.id, { animate: true });
      } else {
        const targetX = district
          ? district.x
          : village.x + Math.cos(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
        const targetZ = district
          ? district.z
          : village.z + Math.sin(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
        startedDive = rt.teleport(targetX, targetZ);
      }
    } else {
      const targetX = district
        ? district.x
        : village.x + Math.cos(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
      const targetZ = district
        ? district.z
        : village.z + Math.sin(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
      requestWorldTeleport(targetX, targetZ);
    }
    if (startedDive) {
      closeActorInteraction();
      const token = diveArrivalTokenRef.current + 1;
      diveArrivalTokenRef.current = token;
      pendingDiveArrivalRef.current = {
        token,
        onImpact: () => {
          playDistrictSelect();
          if (actor) {
            runtimeRef.current?.playEmote(actor.id, "greet");
          }
        },
        onOpenDrawer: () => {
          openActorPanel(
            actorId,
            "chat",
            null,
            options?.returnStack ? { returnStack: options.returnStack } : undefined,
          );
        },
      };
    } else {
      openActorPanel(
        actorId,
        "chat",
        null,
        options?.returnStack ? { returnStack: options.returnStack } : undefined,
      );
    }
  }, [clearPendingDiveArrival, deps, dismissFishCatch]);

  const handleResetWorldLocalData = useCallback(() => {
    resetWorldProgressData();
    runtimeRef.current?.syncPondFish([]);
    runtimeRef.current?.setOperationFlag(null);
    pushToast(getWorldT(deps.commodore.language())("theWorld.stage.resetLocalToast"));
  }, [deps, pushToast]);

  const handleToggleDebugPanel = useCallback(() => {
    setDebugPanelVisible((prev) => !prev);
  }, []);

  const handlePushSpeech = useCallback((actorId: string, text: string) => {
    runtimeRef.current?.pushSpeech(actorId, text);
  }, []);

  const handleCourierEvent = useCallback((fromActorId: string, targetName: string) => {
    runtimeRef.current?.spawnCourierBetweenActors(fromActorId, targetName);
  }, []);

  // 프로시저럴 오디오 음소거 · 힐링 BGM · 백그라운드 상주 절전 동기화
  useEffect(() => {
    setWorldAudioSuspended(!isForeground);
  }, [isForeground]);

  useEffect(() => {
    setWorldAudioMuted(store.soundMuted);
  }, [store.soundMuted]);

  useEffect(() => {
    setBgmEnabled(isForeground && store.bgmEnabled);
  }, [isForeground, store.bgmEnabled]);

  useEffect(() => () => {
    clearPendingDiveArrival();
    setBgmEnabled(false);
    setWorldAudioSuspended(true);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    if (celebrationTimerRef.current !== null) window.clearTimeout(celebrationTimerRef.current);
    if (liveEventTimerRef.current !== null) window.clearTimeout(liveEventTimerRef.current);
    if (fishCatchTimerRef.current !== null) window.clearTimeout(fishCatchTimerRef.current);
    if (ringComboTimerRef.current !== null) window.clearTimeout(ringComboTimerRef.current);
    if (flightNavTimerRef.current !== null) window.clearTimeout(flightNavTimerRef.current);
    if (standupCelebrationTimerRef.current !== null) {
      clearTimeout(standupCelebrationTimerRef.current);
      standupCelebrationTimerRef.current = null;
    }
    if (detailReturnFocusRafRef.current !== null) {
      window.cancelAnimationFrame(detailReturnFocusRafRef.current);
      detailReturnFocusRafRef.current = null;
    }
    villageDragCleanupRef.current?.();
    villageDragCleanupRef.current = null;
  }, []);

  const fetchedCommodoreTranscriptsRef = useRef<Set<string>>(new Set());

  // 월드에 표시되는 사령관 기록을 마운트당 1회만 미리 불러온다.
  // 활성 Objective 타임라인은 WorldChatLog의 useWorldChatFeed(useGroupTimelines)가 마운트 수명 동안만 구독한다.
  useEffect(() => {
    for (const actor of snapshot.actors) {
      if (actor.role === "commodore" && actor.commodoreId && !fetchedCommodoreTranscriptsRef.current.has(actor.commodoreId)) {
        fetchedCommodoreTranscriptsRef.current.add(actor.commodoreId);
        deps.ensureCommodoreTranscript(actor.commodoreId);
      }
    }
  }, [deps, snapshot.actors]);

  // 활성 태스크포스가 있을 때 원탁 파빌리온 ↔ 참여 사령관 마을 사이에 별빛 합동 아크를 띄운다.
  useEffect(() => {
    if (store.lifecycle !== "open" || taskforces.length === 0 || snapshot.villages.length === 0) {
      return;
    }
    const villageByCommodore = new Map<string, WorldVillageSpec>();
    for (const v of snapshot.villages) {
      villageByCommodore.set(v.commodoreId, v);
    }
    const emitRoundtableArcs = () => {
      const rt = runtimeRef.current;
      if (!rt) return;
      const seen = new Set<string>();
      for (const tf of taskforces) {
        for (const cid of tf.memberCommodoreIds) {
          if (seen.has(cid)) continue;
          const v = villageByCommodore.get(cid);
          if (!v) continue;
          seen.add(cid);
          const colorHex = TONE_ARCH_HEX[v.tone] ?? 0xf4b942;
          rt.spawnJointMissionArch(WORLD_ROUNDTABLE_POS.x, WORLD_ROUNDTABLE_POS.z, v.x, v.z, colorHex);
        }
      }
    };
    emitRoundtableArcs();
    const anyJudging = taskforces.some((tf) => tf.judgingCount > 0);
    const intervalMs = anyJudging ? 8_500 : 10_500;
    const timer = window.setInterval(emitRoundtableArcs, intervalMs);
    return () => window.clearInterval(timer);
  }, [snapshot.villages, store.lifecycle, taskforces]);

  // 실시간 라이브 이벤트 알림 칩(새 결정 질문 · 목표 완료 발생 시 미니맵 위 클릭 가능한 5.5초 칩)
  useEffect(() => {
    if (snapshot.villages.length === 0) return;
    const prev = prevLiveVillageStatsRef.current;
    if (prev === null) {
      const initial = new Map<string, { readonly completed: number; readonly asks: number }>();
      for (const v of snapshot.villages) {
        initial.set(v.id, { completed: v.completedObjectiveCount, asks: v.openAsksCount });
      }
      prevLiveVillageStatsRef.current = initial;
      return;
    }
    let nextEvent: WorldLiveEventChip | null = null;
    for (const v of snapshot.villages) {
      const old = prev.get(v.id);
      if (old && store.lifecycle === "open") {
        if (v.openAsksCount > old.asks) {
          nextEvent = { id: `${v.id}:ask:${v.openAsksCount}`, kind: "ask", village: v };
        } else if (v.completedObjectiveCount > old.completed && !nextEvent) {
          nextEvent = { id: `${v.id}:done:${v.completedObjectiveCount}`, kind: "done", village: v };
        }
      }
      prev.set(v.id, { completed: v.completedObjectiveCount, asks: v.openAsksCount });
    }
    if (nextEvent) {
      setLiveEventChip(nextEvent);
      if (liveEventTimerRef.current !== null) window.clearTimeout(liveEventTimerRef.current);
      liveEventTimerRef.current = window.setTimeout(() => {
        liveEventTimerRef.current = null;
        setLiveEventChip(null);
      }, LIVE_EVENT_CHIP_DURATION_MS);
    }
  }, [snapshot.villages, store.lifecycle]);

  // 귀환 브리핑 카드: 더 월드 진입 시 직전 방문 기준선과 비교해 부재중 변경 사항이 있을 때만 표시
  useEffect(() => {
    if (store.lifecycle !== "open") {
      recapCheckedOpenRef.current = false;
      setRecapItems([]);
      return;
    }
    if (snapshot.villages.length === 0) return;
    if (!recapCheckedOpenRef.current) {
      recapCheckedOpenRef.current = true;
      const baseline = readWorldRecapBaseline();
      const deltas = computeWorldRecapDeltas(snapshot.villages, baseline);
      if (deltas.length > 0) {
        setRecapItems(deltas);
      }
    }
    writeWorldRecapBaseline(snapshot.villages);
  }, [snapshot.villages, store.lifecycle]);

  // Three.js 엔진 초기화 (마운트 시 1회 · WebGL 오류 및 컨텍스트 유실 복구 포함)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setRuntimeError(null);
    setContextLost(false);
    setBootCompiling(false);
    let runtime: WorldRuntimeHandle;
    try {
      runtime = createWorldRuntime({
        canvas,
        getFuzz: deps.getAvatarFuzz,
        supplyPlacement: NAVAL_BASE_ENABLED
          ? { x: NAVAL_BASE_LAYOUT.supplyCrate.x, z: NAVAL_BASE_LAYOUT.supplyCrate.z, lift: 0.04, yaw: 0 }
          : { x: 2.45, z: -1.45, lift: 0.04, yaw: -0.43 },
        isReducedMotion: deps.isReducedMotion,
        isLowerUnfocusedFrameRate: deps.isLowerUnfocusedFrameRate,
        // 열린 좌측 드로어가 루트 인라인 스타일에 싣는 오른쪽 경계(px)를 매 프레임 계산 없이 그대로 읽는다.
        getDrawerEdgePx: () => {
          const raw = rootRef.current?.style.getPropertyValue(WORLD_DRAWER_EDGE_VAR) ?? "";
          const parsed = Number.parseFloat(raw);
          return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
        },
        onNearActorChanged: (id) => setNearWorldActor(id),
        onOverviewAutoExit: () => {
          // Q로 이미 접지했다. 급강하 대기 배너를 띄우지 않는다.
          prevFlightBannerOverviewRef.current = false;
          setOverviewMode(false);
        },
        onCampfireStandUp: () => setSittingAtCampfire(false),
        onActivitySeatChange: (seat) => {
          setActiveActivitySeat(seat);
          if (seat === null && getWorldStoreSnapshot().sittingAtCampfire) {
            setSittingAtCampfire(false);
          }
        },
        onActivityRideChange: (rideId) => {
          setActiveActivityRideId(rideId);
          if (rideId === null) {
            setActivityRideBannerText(null);
          }
        },
        onActivityRideBannerChange: (text) => {
          setActivityRideBannerText(text);
        },
        getActivityChallenge: (id) => challengeControlsRef.current(id),
        getActivityStorage: (): WorldActivityStorage => {
          const cur = getWorldStoreSnapshot();
          return {
            ...createActivityStorageReader(cur.activityItems, cur.activityRecords, cur.activityNotes),
            mutate: (mutation) => mutateWorldActivityState(mutation),
          };
        },
        getActivityLocale: () => deps.commodore.language(),
        onActivityToast: (msg) => {
          const text = typeof msg === "string" ? msg : pickActivityText(msg, deps.commodore.language());
          pushToast(text);
        },
        onCinemaSpotlight: (info) => setCinemaSpotlight(info),
        onCompanionDutyReturn: (actorId, actorName, silent) => {
          removeCompanionActorId(actorId);
          if (silent) return;
          const tNow = getWorldT(deps.commodore.language());
          pushActorSpeech(actorId, tNow("theWorld.companion.dutyReturnSpeech"));
          pushToast(tNow("theWorld.companion.dutyReturnToast", { name: actorName }));
        },
        onMeteorLanded: (fromSky, ix, iz) => {
          if (ringComboTimerRef.current !== null) {
            window.clearTimeout(ringComboTimerRef.current);
            ringComboTimerRef.current = null;
          }
          setRingComboHud(null);
          if (fromSky) {
            triggerStamp("first_dive");
          }
          if (getWorldStoreSnapshot().lifecycle === "open") {
            const tNow = getWorldT(deps.commodore.language());
            const pendingNav = pendingFlightNavRef.current;
            const resolvedPlace = resolveWorldPlaceLabel(ix, iz, villagesRef.current, tNow);
            const destinationLabel = pendingNav?.destinationLabel || resolvedPlace;
            const landedFromSky = fromSky || Boolean(pendingNav?.fromSky);
            const originLabel = pendingNav?.originLabel ?? (landedFromSky ? takeoffOriginLabelRef.current : null);
            showLandedFlightNav({ originLabel, destinationLabel, fromSky: landedFromSky });
            if (pendingNav?.sailing) challengeControlsRef.current(pendingNav.sailing.id).open(pendingNav.sailing.day);
            if (pendingNav?.decorLot) {
              setActiveActivitySession({ activityId: "village-decor", spotId: pendingNav.decorLot, payload: { x: ix, z: iz } });
            }
          }
          const pending = pendingDiveArrivalRef.current;
          if (pending) {
            pendingDiveArrivalRef.current = null;
            if (getWorldStoreSnapshot().lifecycle === "open" && pending.token === diveArrivalTokenRef.current) {
              pending.onImpact();
              const arrivalToken = pending.token;
              if (diveDrawerTimerRef.current !== null) {
                window.clearTimeout(diveDrawerTimerRef.current);
              }
              diveDrawerTimerRef.current = window.setTimeout(() => {
                diveDrawerTimerRef.current = null;
                if (getWorldStoreSnapshot().lifecycle === "open" && arrivalToken === diveArrivalTokenRef.current) {
                  pending.onOpenDrawer();
                }
              }, LANDING_DRAWER_BEAT_MS);
            }
          }
        },
        onSkyRingPass: (combo, boostTrigger) => {
          setRingComboHud({ count: combo, boost: Boolean(boostTrigger) });
          if (ringComboTimerRef.current !== null) window.clearTimeout(ringComboTimerRef.current);
          ringComboTimerRef.current = window.setTimeout(() => {
            ringComboTimerRef.current = null;
            setRingComboHud(null);
          }, 3_200);
          if (combo >= 3) {
            triggerStamp("sky_ring_combo");
          }
        },
        onNearParadeBellChange: setNearParadeBell,
        onNearMailboxChange: setNearMailbox,
        onNearPondChange: setNearPond,
        onNearFishingWaterChange: setNearFishingWater,
        onFishingPhaseChange: (phase) => setFishingState(phase),
        onFishingMissed: () => {
          const tNow = getWorldT(deps.commodore.language());
          pushToast(tNow("theWorld.fishing.missed"));
        },
        onLabelsStructureChanged: setLabelMetas,
        onFramePositions: handleFramePositions,
        onContextLost: () => {
          setContextLost(true);
          setBootCompiling(false);
          cancelWorldEntryVeil();
        },
        onContextRestored: () => setContextLost(false),
        onBootStateChange: (state) => {
          setBootCompiling(state === "compiling");
          if (state === "ready") setLastFrame(null);
        },
        onBootProgress: (progress) => {
          if (progress.stage === "ready") {
            beginWorldEntryReveal({ reducedMotion: deps.isReducedMotion() });
          } else {
            reportWorldEntryProgress({
              stage: progress.stage,
              progress: progress.progress,
              completedCount: progress.completedCount,
              totalCount: progress.totalCount,
            });
          }
        },
        onAdmiralTrickStatusChange: (status) => {
          const el = rootRef.current;
          if (!el) return;
          if (status.activeTrick) {
            el.dataset.admiralActiveTrick = status.activeTrick;
          } else {
            delete el.dataset.admiralActiveTrick;
          }
          if (status.controlPriorityActive) {
            el.dataset.admiralControlPriority = "true";
          } else {
            delete el.dataset.admiralControlPriority;
          }
        },
      });
    } catch (err) {
      setRuntimeError(err instanceof Error ? err.message : String(err));
      cancelWorldEntryVeil();
      return;
    }
    const initial = getWorldStoreSnapshot();
    runtime.setWeather(initial.weatherMode);
    runtime.setOutfits(renderOutfits(initial.wardrobe, initial.collection));
    runtime.setAdmiralStyle(outfitAdmiralStyle(initial.admiralStyle, initial.wardrobe.outfits.admiral));
    runtime.setCommodoreGifts(initial.commodoreGifts);
    runtime.setCinemaMode(initial.cinemaMode);
    runtime.setCinemaPaused(initial.cinemaPaused);
    runtime.setCinemaActiveOnly(initial.cinemaActiveOnly);
    runtime.setGraphicsQuality(initial.graphicsQuality);
    runtime.setCompanionActors(initial.companionActorIds);
    runtime.setAuroraEnabled(initial.auroraEnabled);
    runtime.syncPondFish(initial.releasedFishIds);
    runtime.setSupplyBoxCount(initial.collection?.boxes ?? 0);
    runtime.setMailboxUnread(unreadNewsMailCountRef.current > 0);
    const flag = operationFlagRef.current;
    if (flag) {
      runtime.setOperationFlag({ id: flag.id, x: flag.x, z: flag.z }, flag.commodoreId);
    }
    runtimeRef.current = runtime;
    const unregisterAdmiralBridge = registerWorldAdmiralHandoffBridge({
      readSpot: () => runtime.getPlayerScreenSpot(),
      setHidden: (hidden) => runtime.setAdmiralHandoffHidden(hidden),
    });
    return () => {
      unregisterAdmiralBridge();
      if (stageServer) {
        // 월드를 스스로 나간 것이면 다음에는 입장부터 시작하므로 남기지 않는다.
        const frame = getWorldStoreSnapshot(stageServer).lifecycle === "open" ? runtime.captureFrame() : null;
        if (frame) lastFrames.set(stageServer, frame);
        else lastFrames.delete(stageServer);
      }
      runtime.dispose();
      runtimeRef.current = null;
    };
  }, [deps, handleFramePositions, pushToast, runtimeRetryNonce, showLandedFlightNav, stageServer, triggerStamp]);

  // 입장 웰컴 브리핑 (진입당 1회, 액터 로드 0.9초 후 가장 가까운 사령관이 달려와 브리핑)
  const briefingSentRef = useRef(false);
  const questSummaryRef = useRef({
    urgent: questBoardData.totalUrgentCount,
    done: questBoardData.completedMissions.length,
  });
  questSummaryRef.current = {
    urgent: questBoardData.totalUrgentCount,
    done: questBoardData.completedMissions.length,
  };

  useEffect(() => {
    if (store.lifecycle === "closed") {
      briefingSentRef.current = false;
      return;
    }
    if (
      store.lifecycle !== "open"
      || snapshot.actors.length === 0
      || briefingSentRef.current
      || store.activeRoundtableTaskforceId !== null
      || store.sidebarFocusRequest !== null
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (briefingSentRef.current) return;
      briefingSentRef.current = true;
      const tNow = getWorldT(deps.commodore.language());
      const { urgent, done } = questSummaryRef.current;
      const line = urgent > 0 && done > 0
        ? tNow("theWorld.briefing.urgentAndDone", { urgent, done })
        : urgent > 0
          ? tNow("theWorld.briefing.urgentOnly", { urgent })
          : done > 0
            ? tNow("theWorld.briefing.doneOnly", { done })
            : tNow("theWorld.briefing.calm");
      runtimeRef.current?.triggerWelcomeBriefing(line);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [deps, snapshot.actors.length, store.lifecycle]);

  // 항해 스탬프 8종 자동 해금 감시 훅
  useEffect(() => {
    if (store.lifecycle !== "open") return;
    if (store.overviewMode && store.companionActorIds.length >= 2) {
      triggerStamp("squadron_flight");
    }
  }, [store.companionActorIds.length, store.lifecycle, store.overviewMode, triggerStamp]);

  useEffect(() => {
    if (store.lifecycle !== "open") return;
    if (store.sittingAtCampfire && store.companionActorIds.length >= 1) {
      triggerStamp("campfire_party");
    }
  }, [store.companionActorIds.length, store.lifecycle, store.sittingAtCampfire, triggerStamp]);

  useEffect(() => {
    if (store.lifecycle !== "open") return;
    if (store.weatherMode === "rain") {
      triggerStamp("rain_umbrella_walk");
    }
  }, [store.lifecycle, store.weatherMode, triggerStamp]);

  useEffect(() => {
    if (store.lifecycle !== "open") return;
    if (hasActivityCitadelAchievement(snapshot.villages, questBoardData)) {
      triggerStamp("tier5_citadel");
    }
  }, [questBoardData, snapshot.villages, store.lifecycle, triggerStamp]);

  const prevCompletedIdsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const missions = questBoardData.completedMissions;
    if (prevCompletedIdsRef.current === null) {
      prevCompletedIdsRef.current = new Set(missions.map((m) => resolveMailboxMissionKey(m)));
      return;
    }
    const prevIds = prevCompletedIdsRef.current;
    const newlyCompleted = missions.filter((m) => !prevIds.has(resolveMailboxMissionKey(m)));
    prevCompletedIdsRef.current = new Set(missions.map((m) => resolveMailboxMissionKey(m)));
    if (!isForeground) return;
    if (newlyCompleted.length > 0) {
      triggerStamp("objective_celebration");
      const first = newlyCompleted[0]!;
      const village = villagesRef.current.find((v) => v.commodoreId === first.commodoreId) ?? null;
      runtimeRef.current?.triggerVillageFirework(village?.id);
      pushCelebrationToast(
        getWorldT(deps.commodore.language())("theWorld.stage.missionCompleteFirework", { title: first.title }),
      );
    }
  }, [deps, pushCelebrationToast, questBoardData.completedMissions, triggerStamp]);

  useEffect(() => {
    if (store.lifecycle === "open" && store.choreography?.kind === "celebrate") {
      triggerStamp("objective_celebration");
    }
  }, [store.choreography, store.lifecycle, triggerStamp]);

  // 실시간 월드 스냅샷 동기화 + 콘솔에서 보고 있던 사령관 마을로 최초 진입 포커스 (#4)
  const initialViewedFocusAppliedRef = useRef(false);
  useEffect(() => {
    if (store.lifecycle === "closed") {
      initialViewedFocusAppliedRef.current = false;
    }
  }, [store.lifecycle]);

  useEffect(() => {
    if (!isForeground) return;
    const runtime = runtimeRef.current;
    if (!runtime) return;
    runtime.applySnapshot(snapshot);
    if (!initialViewedFocusAppliedRef.current && snapshot.villages.length > 0) {
      initialViewedFocusAppliedRef.current = true;
      const viewedCommodoreId = deps.getViewedCommodoreId();
      if (viewedCommodoreId) {
        const targetVillage = snapshot.villages.find((v) => v.commodoreId === viewedCommodoreId) ?? null;
        if (targetVillage) {
          runtime.spawnAtVillage(targetVillage);
        }
      }
    }
  }, [deps, isForeground, snapshot]);

  // 전환/시간/카메라/상호작용/오버레이 잠금 상태 동기화
  useEffect(() => {
    runtimeRef.current?.setSupplyBoxCount(supplyCount);
    if (!store.collection || store.lifecycle !== "open") setSupplyOpen(false);
  }, [supplyCount, store.collection, store.lifecycle]);

  const relayRunning = activeActivitySession?.activityId === relayId && activeActivityRideId === relayId;
  const overlayInputLocked = supplyOpen || store.questBoardOpen
    || store.mailboxOpen
    || store.warRoomOpen
    || store.admiralCustomizerOpen
    || store.gazetteOpen
    || store.stampBookOpen
    || controlsGuideOpen
    || store.roundtableOpen
    || routineBoardOpen
    || store.activeRoundtableTaskforceId !== null
    || store.chatActive
    || store.emoteWheelOpen
    || store.toolsMenuOpen
    || store.weatherPopoverOpen
    || store.debugPopoverOpen
    || store.selectedDistrictId !== null
    || pondViewOpen
    || (activeActivitySession !== null && !relayRunning);

  const standupChatActive = store.standupOpen && store.interactionMode !== "closed";
  useEffect(() => {
    runtimeRef.current?.setMode({
      lifecycle: store.lifecycle,
      resumeDive: store.resumeDive,
      timeMode: challengeSky?.time ?? store.timeMode,
      cameraMode: store.cameraMode,
      // 점호 중 대화창을 열면 광장 점호 구도·카메라를 유지하고 드로어 클로즈업 전환만 억제한다.
      interactionMode: standupChatActive ? "closed" : store.interactionMode,
      selectedActorId: standupChatActive ? null : store.selectedActorId,
      standupChatFocusActorId: standupChatActive ? store.selectedActorId : null,
      overlayLocked: overlayInputLocked || standupChatActive,
    });
  }, [
    overlayInputLocked,
    standupChatActive,
    store.cameraMode,
    store.interactionMode,
    store.lifecycle,
    store.resumeDive,
    store.selectedActorId,
    store.timeMode,
    challengeSky,
  ]);

  // 숨겨진 상주(`display: none`)에서 포그라운드로 복귀한 직후 페인트 전에 캔버스 크기·종횡비를 즉시 맞춘다.
  useLayoutEffect(() => {
    if (!isForeground) return;
    runtimeRef.current?.syncSize();
  }, [isForeground]);

  useEffect(() => {
    const wasOverview = prevFlightBannerOverviewRef.current;
    prevFlightBannerOverviewRef.current = store.overviewMode;
    flightPickRef.current = null;
    runtimeRef.current?.setOverviewMode(store.overviewMode);
    if (store.overviewMode && !wasOverview) {
      const origin = resolveWorldPlaceLabel(
        playerWorldPosRef.current.x,
        playerWorldPosRef.current.z,
        villagesRef.current,
        getWorldT(deps.commodore.language()),
      );
      takeoffOriginLabelRef.current = origin;
      setTakeoffOriginLabel(origin);
      flightAreaLabelRef.current = origin;
      setFlightAreaLabel(origin);
      clearFlightNavBanner();
    }
    if (!store.overviewMode) {
      if (wasOverview && pendingFlightNavRef.current === null && getWorldStoreSnapshot().lifecycle === "open") {
        const dest = resolveWorldPlaceLabel(
          playerWorldPosRef.current.x,
          playerWorldPosRef.current.z,
          villagesRef.current,
          getWorldT(deps.commodore.language()),
        );
        showTravelingFlightNav({
          originLabel: takeoffOriginLabelRef.current,
          destinationLabel: dest,
          fromSky: true,
        });
      }
      runtimeRef.current?.setLandingPreview(null);
      setSkyHoverTarget(null);
      closeSkyQuickMenu();
      if (ringComboTimerRef.current !== null) {
        window.clearTimeout(ringComboTimerRef.current);
        ringComboTimerRef.current = null;
      }
      setRingComboHud(null);
      lastRingGuideVisibleRef.current = false;
      lastRingGuideDistRef.current = -1;
      lastRingGuideAltRef.current = "";
    }
  }, [clearFlightNavBanner, deps, showTravelingFlightNav, store.overviewMode]);

  useEffect(() => {
    if (store.lifecycle !== "open") {
      clearFlightNavBanner();
    }
  }, [clearFlightNavBanner, store.lifecycle]);

  useEffect(() => {
    runtimeRef.current?.setCompanionActors(store.companionActorIds);
  }, [store.companionActorIds]);

  useEffect(() => {
    runtimeRef.current?.setAuroraEnabled(store.auroraEnabled);
  }, [store.auroraEnabled]);

  useEffect(() => {
    runtimeRef.current?.setGraphicsQuality(store.graphicsQuality);
  }, [store.graphicsQuality]);

  useEffect(() => {
    runtimeRef.current?.setMailboxUnread(unreadNewsMailCount > 0);
  }, [unreadNewsMailCount]);

  useEffect(() => {
    runtimeRef.current?.syncPondFish(releasedFishIds);
  }, [releasedFishIds]);

  useEffect(() => {
    const flag = operationFlag;
    operationFlagRef.current = flag;
    if (!flag) {
      runtimeRef.current?.setOperationFlag(null);
      return;
    }
    if (
      snapshot.villages.length > 0
      && !snapshot.villages.some((v) => v.commodoreId === flag.commodoreId)
    ) {
      setOperationFlag(null);
      runtimeRef.current?.setOperationFlag(null);
      return;
    }
    runtimeRef.current?.setOperationFlag(
      { id: flag.id, x: flag.x, z: flag.z },
      flag.commodoreId,
    );
  }, [snapshot.villages, operationFlag]);

  useEffect(() => {
    runtimeRef.current?.setPondView(pondViewOpen);
  }, [pondViewOpen]);

  useEffect(() => {
    runtimeRef.current?.setWeather(challengeSky?.weather ?? store.weatherMode);
    runtimeRef.current?.setActivityFog(challengeSky?.fog ?? 0);
  }, [store.weatherMode, challengeSky]);

  useEffect(() => {
    runtimeRef.current?.setOutfits(renderOutfits(store.wardrobe, store.collection));
  }, [store.wardrobe, store.collection]);

  useEffect(() => {
    runtimeRef.current?.setAdmiralStyle(store.admiralStyle);
  }, [store.admiralStyle]);

  // 단일 제독(`playerRig` = 제독) 4상태 오라·위임 openAsks·유휴 트릭 억제 상태 동기화
  useEffect(() => {
    runtimeRef.current?.setAdmiralLiveState({
      enabled: admiralLive.enabled,
      starState: admiralLive.starState,
      activity: admiralLive.activity,
      hasError: admiralLive.hasError,
      openAsksCount: admiralLive.openAsksCount,
      openAsksByCommodoreId: admiralLive.openAsksByCommodoreId,
      workingCommodoreIds: admiralLive.workingCommodoreIds,
      suppressIdleTricks: store.sittingAtCampfire || store.photoMode || store.overviewMode,
    });
  }, [
    admiralLive.activity,
    admiralLive.enabled,
    admiralLive.hasError,
    admiralLive.openAsksByCommodoreId,
    admiralLive.openAsksCount,
    admiralLive.starState,
    admiralLive.workingCommodoreIds,
    store.overviewMode,
    store.photoMode,
    store.sittingAtCampfire,
  ]);

  const lastLiveBeamNonceRef = useRef(0);
  useEffect(() => {
    const beam = admiralLive.latestBeam;
    if (!beam || beam.nonce === lastLiveBeamNonceRef.current) return;
    lastLiveBeamNonceRef.current = beam.nonce;
    runtimeRef.current?.triggerAdmiralDelegationBeam(beam.commodoreId, beam.kind);
  }, [admiralLive.latestBeam]);

  const lastStoreBeamNonceRef = useRef(0);
  useEffect(() => {
    const beam = store.admiralDelegationBeam;
    if (!beam || beam.nonce === lastStoreBeamNonceRef.current) return;
    lastStoreBeamNonceRef.current = beam.nonce;
    runtimeRef.current?.triggerAdmiralDelegationBeam(beam.commodoreId, beam.kind);
  }, [store.admiralDelegationBeam]);

  useEffect(() => {
    runtimeRef.current?.setCommodoreGifts(store.commodoreGifts);
  }, [store.commodoreGifts]);

  useEffect(() => {
    runtimeRef.current?.setCinemaMode(store.cinemaMode);
  }, [store.cinemaMode]);

  useEffect(() => {
    runtimeRef.current?.setCinemaPaused(store.cinemaPaused);
  }, [store.cinemaPaused]);

  useEffect(() => {
    runtimeRef.current?.setCinemaActiveOnly(store.cinemaActiveOnly);
  }, [store.cinemaActiveOnly]);

  useEffect(() => {
    runtimeRef.current?.setCampfireSit(store.sittingAtCampfire);
  }, [store.sittingAtCampfire]);

  const customizerFocusActorId = useMemo(() => {
    if (!store.admiralCustomizerOpen || outfitTarget === "admiral") return null;
    return snapshot.actors.find(a => (a.role === "commodore" && outfitTarget === `commodore:${a.commodoreId}`)
      || (a.role === "commander" && outfitTarget === `commanders:${a.commodoreId}`))?.id ?? null;
  }, [outfitTarget, snapshot.actors, store.admiralCustomizerOpen]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const sheet = root?.querySelector<HTMLElement>(".the-world-customizer-sheet");
    if (!store.admiralCustomizerOpen || !root || !sheet) {
      runtimeRef.current?.setCustomizerMode?.(false);
      return;
    }
    const host = root.closest<HTMLElement>(".the-world-stage-host");
    const frame = () => {
      const left = Number.parseFloat(getComputedStyle(root).getPropertyValue("--world-sidebar-inset")) || 0;
      const centerX = (left + sheet.offsetLeft) / Math.max(1, root.clientWidth) - 1;
      root.style.setProperty("--world-outfit-center", `${(left + sheet.offsetLeft) / 2}px`);
      const width = (sheet.offsetLeft - left) / Math.max(1, root.clientWidth);
      runtimeRef.current?.setCustomizerMode?.(true, customizerFocusActorId, centerX, width);
    };
    frame();
    const resize = new ResizeObserver(frame);
    resize.observe(root);
    resize.observe(sheet);
    const insets = new MutationObserver(frame);
    if (host) insets.observe(host, { attributes: true, attributeFilter: ["style"] });
    return () => { resize.disconnect(); insets.disconnect(); };
  }, [customizerFocusActorId, store.admiralCustomizerOpen]);

  const [hudSkyPhase, setHudSkyPhase] = useState<HudSkyPhase>(() => resolveWorldHudSkyPhase(store.timeMode));
  useEffect(() => {
    if (!isForeground) return undefined;
    const time = challengeSky?.time ?? store.timeMode;
    setHudSkyPhase(resolveWorldHudSkyPhase(time));
    if (time !== "realtime") return undefined;
    const timer = window.setInterval(() => {
      setHudSkyPhase(resolveWorldHudSkyPhase("realtime"));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [isForeground, store.timeMode, challengeSky]);

  useEffect(() => {
    if (!isForeground || store.entryCanceling) {
      setWorldDocumentSkyClaim("stage", null);
      return;
    }
    setWorldDocumentSkyClaim("stage", {
      skyPhase: hudSkyPhase,
      highContrast: store.displayContrast === "high",
    });
    return () => {
      setWorldDocumentSkyClaim("stage", null);
    };
  }, [hudSkyPhase, isForeground, store.displayContrast, store.entryCanceling]);

  useEffect(() => {
    runtimeRef.current?.setPhotoFov?.(store.photoMode ? store.photoFov : null);
    return () => {
      runtimeRef.current?.setPhotoFov?.(null);
    };
  }, [store.photoFov, store.photoMode]);

  // 함대 상황실 「전 사령관 긴급 소집」 트리거 동기화
  const lastRallyNonceRef = useRef(0);
  useEffect(() => {
    if (!store.rallyNonce || store.rallyNonce === lastRallyNonceRef.current) return;
    lastRallyNonceRef.current = store.rallyNonce;
    runtimeRef.current?.rallyAllToPlaza();
  }, [store.rallyNonce]);

  // (#5) 풍등 축제 트리거 동기화
  const lastSkyLanternNonceRef = useRef(0);
  useEffect(() => {
    if (!store.skyLanternNonce || store.skyLanternNonce === lastSkyLanternNonceRef.current) return;
    lastSkyLanternNonceRef.current = store.skyLanternNonce;
    runtimeRef.current?.launchSkyLanternFestival();
  }, [store.skyLanternNonce]);

  // 제독 퀵 감정표현 (`1` / `2` / `3`) 트리거 동기화
  const lastPlayerEmoteNonceRef = useRef(0);
  useEffect(() => {
    const cmd = store.playerEmoteCommand;
    if (!cmd || cmd.nonce === lastPlayerEmoteNonceRef.current) return;
    lastPlayerEmoteNonceRef.current = cmd.nonce;
    runtimeRef.current?.playPlayerEmote(cmd.emote);
  }, [store.playerEmoteCommand]);

  // 제독 구역 메모 핀 3D 동기화 (씬 리빌드 0)
  useEffect(() => {
    const pins: { readonly x: number; readonly z: number }[] = [];
    for (const v of snapshot.villages) {
      for (const d of v.districts) {
        const note = store.districtNotes[d.id];
        if (note && note.trim().length > 0) {
          pins.push({ x: d.x, z: d.z });
        }
      }
    }
    runtimeRef.current?.setDistrictNotePins(pins);
  }, [snapshot.villages, store.districtNotes]);

  // 3D 광장 퀘스트 게시판 긴급 알림 크리스탈 동기화 (씬 리빌드 0)
  useEffect(() => {
    runtimeRef.current?.setQuestBoardAlert(questBoardData.totalUrgentCount);
  }, [questBoardData.totalUrgentCount]);

  // 실시간 Theater 구역 Tier 레벨업 감지기 (초기 메트릭 로딩 제외, 실제 상승 시에만 축포)
  useEffect(() => {
    const prevMap = prevDistrictTiersRef.current;
    const tLive = getWorldT(deps.commodore.language());
    let celebrated: WorldDistrictSpec | null = null;
    for (const v of snapshot.villages) {
      for (const d of v.districts) {
        if (!d.metricsLoaded) continue;
        const prevTier = prevMap.get(d.id);
        if (prevTier !== undefined && d.tier > prevTier) {
          celebrated = d;
        }
        prevMap.set(d.id, d.tier);
      }
    }
    if (celebrated) {
      runtimeRef.current?.triggerLevelUpCelebration(celebrated.x, celebrated.z, celebrated.tone);
      playLevelUpFanfare();
      pushCelebrationToast(
        tLive("theWorld.levelUp.toast", {
          name: celebrated.label,
          tier: celebrated.tier,
          tierName: tLive(TIER_NAME_KEYS[celebrated.tier]),
        }),
      );
    }
  }, [deps, pushCelebrationToast, snapshot.villages]);

  // 심시티 Theater 구역 호버/선택 상태 해소
  const selectedDistrictMatch = useMemo(
    () => findDistrictInVillages(snapshot.villages, store.selectedDistrictId),
    [snapshot.villages, store.selectedDistrictId],
  );
  const hoveredDistrictMatch = useMemo(
    () => findDistrictInVillages(snapshot.villages, store.hoveredDistrictId),
    [snapshot.villages, store.hoveredDistrictId],
  );
  const selectedDistrict = selectedDistrictMatch?.district ?? null;
  const selectedVillage = selectedDistrictMatch?.village ?? null;
  const hoveredDistrict = hoveredDistrictMatch?.district ?? null;

  useEffect(() => {
    runtimeRef.current?.setDistrictHighlight(hoveredDistrict, selectedDistrict);
  }, [hoveredDistrict, selectedDistrict]);

  useEffect(() => {
    const snapNow = getWorldStoreSnapshot();
    if (
      snapNow.lifecycle !== "open"
      || snapNow.overviewMode
      || snapNow.selectedDistrictId !== null
      || snapNow.questBoardOpen
      || snapNow.warRoomOpen
      || snapNow.roundtableOpen
      || snapNow.mailboxOpen
      || snapNow.gazetteOpen
      || snapNow.admiralCustomizerOpen
      || snapNow.standupOpen
    ) {
      clearPendingDiveArrival();
    }
  }, [
    clearPendingDiveArrival,
    store.admiralCustomizerOpen,
    store.gazetteOpen,
    store.lifecycle,
    store.mailboxOpen,
    store.overviewMode,
    store.questBoardOpen,
    store.roundtableOpen,
    store.selectedDistrictId,
    store.standupOpen,
    store.warRoomOpen,
  ]);

  const lastTeleportNonceRef = useRef(0);
  useEffect(() => {
    const req = store.teleportRequest;
    if (!req || req.nonce === lastTeleportNonceRef.current) return;
    lastTeleportNonceRef.current = req.nonce;
    clearPendingDiveArrival();
    playWarp();
    const tNow = getWorldT(deps.commodore.language());
    const curX = playerWorldPosRef.current.x;
    const curZ = playerWorldPosRef.current.z;
    const travelDist = Math.hypot(req.x - curX, req.z - curZ);
    const pendingNav = pendingFlightNavRef.current;
    const fromSky = pendingNav?.fromSky ?? overviewModeRef.current;
    const originLabel = pendingNav?.originLabel
      ?? (fromSky ? takeoffOriginLabelRef.current : resolveWorldPlaceLabel(curX, curZ, villagesRef.current, tNow));
    const destinationLabel = pendingNav?.destinationLabel
      ?? resolveWorldPlaceLabel(req.x, req.z, villagesRef.current, tNow);
    const opts = req.exactLanding || req.lookAtX !== undefined || req.lookAtZ !== undefined
      ? {
          ...(req.lookAtX !== undefined ? { lookAtX: req.lookAtX } : {}),
          ...(req.lookAtZ !== undefined ? { lookAtZ: req.lookAtZ } : {}),
          ...(req.exactLanding !== undefined ? { exactLanding: req.exactLanding } : {}),
        }
      : undefined;
    const startedDive = runtimeRef.current?.teleport(req.x, req.z, opts) ?? false;
    const sailing = pendingNav?.sailing;
    if (!startedDive && sailing) challengeControlsRef.current(sailing.id).open(sailing.day);
    const decorLot = pendingNav?.decorLot;
    if (!startedDive && decorLot && runtimeRef.current) {
      setActiveActivitySession({ activityId: "village-decor", spotId: decorLot, payload: { x: req.x, z: req.z } });
    }
    if (startedDive) {
      showTravelingFlightNav({ originLabel, destinationLabel, fromSky, sailing, decorLot });
    } else if (fromSky || travelDist > 3.5) {
      showLandedFlightNav({ originLabel, destinationLabel, fromSky });
    } else {
      pendingFlightNavRef.current = null;
    }
  }, [clearPendingDiveArrival, deps, showLandedFlightNav, showTravelingFlightNav, store.teleportRequest]);

  const focusedDistrictIdRef = useRef<string | null>(null);
  useEffect(() => {
    const nextId = selectedDistrict?.id ?? null;
    if (nextId === focusedDistrictIdRef.current) return;
    focusedDistrictIdRef.current = nextId;
    runtimeRef.current?.focusDistrict(selectedDistrict);
  }, [selectedDistrict]);

  useEffect(() => {
    if (store.selectedDistrictId && !selectedDistrict) {
      selectDistrict(null);
    }
  }, [selectedDistrict, store.selectedDistrictId]);

  useEffect(() => {
    if (!store.choreography) return;
    const ran = runtimeRef.current?.runChoreography(store.choreography);
    if (ran === false) {
      const tNow = getWorldT(deps.commodore.language());
      pushToast(tNow("theWorld.stage.simNeedsObjectiveToast"));
    }
  }, [deps, pushToast, store.choreography]);

  const lastEmoteNonceRef = useRef(0);
  useEffect(() => {
    const cmd = store.emoteCommand;
    if (!cmd || cmd.nonce === lastEmoteNonceRef.current) return;
    lastEmoteNonceRef.current = cmd.nonce;
    playMongleChirp(cmd.emote === "cheer" ? 3 : cmd.emote === "highfive" ? 5 : 0);
    runtimeRef.current?.playEmote(cmd.actorId, cmd.emote);
  }, [store.emoteCommand]);

  const lastApproachNonceRef = useRef(0);
  useEffect(() => {
    const req = store.approachRequest;
    if (!req || req.nonce === lastApproachNonceRef.current) return;
    lastApproachNonceRef.current = req.nonce;
    const startedDive = runtimeRef.current?.approachActor(req.actorId, { animate: true });
    if (startedDive) {
      playWarp();
    }
  }, [store.approachRequest]);

  const appliedSpeechesRef = useRef<Record<string, number>>({});
  useEffect(() => {
    for (const [actorId, entry] of Object.entries(store.localSpeeches)) {
      if (appliedSpeechesRef.current[actorId] === entry.nonce) continue;
      appliedSpeechesRef.current[actorId] = entry.nonce;
      runtimeRef.current?.pushSpeech(actorId, entry.text);
    }
  }, [store.localSpeeches]);

  useEffect(() => {
    if (!store.selectedActorId) return;
    if (store.selectedActorId === WORLD_ADMIRAL_ACTOR_ID) {
      if (!admiralLive.enabled) {
        closeActorInteraction();
      }
      return;
    }
    if (!snapshot.actors.some((a) => a.id === store.selectedActorId)) {
      closeActorInteraction();
    }
  }, [admiralLive.enabled, snapshot.actors, store.selectedActorId]);

  // 더 월드가 열려 있는 동안 하부 콘솔 영역을 inert/aria-hidden/data-avatar-occluded로 격리해
  // 포커스·스크린리더 누수와 뒤편 3D 아바타 오프스크린 WebGL2 낭비를 차단하고,
  // 루트 문서에 `data-the-world-open`·`data-avatar-pacing="stepped"`를 표시해 전역 오버레이 정렬과
  // 가시 사이드바 아바타 저빈도 페이싱을 유지한다.
  useEffect(() => {
    if (!isForeground) return;
    const docEl = document.documentElement;
    const prevAvatarPacing = docEl.dataset.avatarPacing;
    docEl.dataset.avatarPacing = "stepped";

    const restoreDocAttrs = () => {
      if (prevAvatarPacing === undefined) {
        delete docEl.dataset.avatarPacing;
      } else {
        docEl.dataset.avatarPacing = prevAvatarPacing;
      }
    };

    const rootEl = rootRef.current;
    const shell = rootEl?.closest(".console-shell") ?? rootEl?.parentElement ?? null;
    if (!shell) {
      return restoreDocAttrs;
    }

    const stageEl = rootEl?.closest(".conversation-stage") ?? null;
    const consoleBodyEl = rootEl?.closest(".console-body") ?? null;
    const stageSiblings = stageEl
      ? Array.from(stageEl.children).filter(
          (child): child is HTMLElement =>
            child instanceof HTMLElement
            && (!rootEl || !child.contains(rootEl)),
        )
      : consoleBodyEl
        ? Array.from(
            consoleBodyEl.querySelectorAll<HTMLElement>(":scope > .conversation-stage, :scope > .conversation-band"),
          ).filter((el) => !rootEl || !el.contains(rootEl))
        : [];
    const shellTargets = Array.from(
      shell.querySelectorAll<HTMLElement>(":scope > .console-route-content, :scope > .console-shell-bars"),
    ).filter((el) => !rootEl || !el.contains(rootEl));
    const targets = [...new Set([...shellTargets, ...stageSiblings])];

    const releaseBackground = isolateWorldBackground(targets);

    const active = document.activeElement;
    if (active instanceof HTMLElement && (!rootEl || !rootEl.contains(active))) {
      active.blur();
    }

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (isHiddenBehindTheWorld(target, rootRef.current)) {
        target.blur();
      }
    };
    document.addEventListener("focusin", onFocusIn, true);

    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      restoreDocAttrs();
      releaseBackground();
    };
  }, [isForeground]);

  // 더 월드 진입 시 배경 콘솔에 남은 포커스를 해제해 즉시 `Enter` 채팅이 동작하도록 한다.
  useEffect(() => {
    if (store.lifecycle !== "open" && store.lifecycle !== "diving") return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !rootRef.current?.contains(active)) {
      active.blur();
    }
  }, [store.lifecycle]);

  const handleOpenUrgentActor = useCallback((
    actorId: string,
    options?: { readonly returnStack?: readonly WorldDrawerReturnOrigin[] | undefined },
  ) => {
    clearPendingDiveArrival();
    const snap = getWorldStoreSnapshot();
    if (snap.cinemaMode) setCinemaMode(false);
    if (snap.overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    if (snap.sittingAtCampfire) setSittingAtCampfire(false);
    if (snap.selectedDistrictId !== null) selectDistrict(null);
    if (snap.standupOpen) closeStandup();

    const targetActor = actorsRef.current.find((a) => a.id === actorId) ?? null;
    if (targetActor) {
      if (targetActor.role === "commodore" && targetActor.commodoreId) {
        deps.ensureCommodoreTranscript(targetActor.commodoreId);
      } else {
        const timelineId = targetActor.rootObjectiveId ?? targetActor.objectiveId ?? null;
        if (timelineId) deps.ensureObjectiveTimeline(timelineId);
      }
    }

    const triggerUrgentArrival = () => {
      const liveActor = actorsRef.current.find((a) => a.id === actorId) ?? targetActor;
      if (!liveActor) return;
      const liveRt = runtimeRef.current;
      if (!liveRt) return;
      const tNow = getWorldT(deps.commodore.language());
      liveRt.playEmote(liveActor.id, liveActor.role === "commodore" ? "greet" : "cheer");
      const greeting = liveActor.role !== "commodore"
        ? tNow("theWorld.sidebarFocus.greetingObjective")
        : liveActor.state === "error"
          ? tNow("theWorld.sidebarFocus.greetingError")
          : liveActor.needsAttention
            ? tNow("theWorld.sidebarFocus.greetingAttention")
            : liveActor.state === "running"
              ? tNow("theWorld.sidebarFocus.greetingWorking")
              : tNow("theWorld.sidebarFocus.greetingIdle");
      liveRt.pushSpeech(liveActor.id, greeting);
    };

    const openUrgentDrawer = () => {
      const liveActor = actorsRef.current.find((a) => a.id === actorId) ?? targetActor;
      const targetObjectiveId =
        liveActor && liveActor.role !== "commodore"
          ? (liveActor.rootObjectiveId ?? liveActor.objectiveId ?? null)
          : null;
      if (targetObjectiveId) {
        openActorPanel(
          liveActor?.id ?? actorId,
          "goals",
          targetObjectiveId,
          options?.returnStack ? { returnStack: options.returnStack } : undefined,
        );
      } else {
        openActorPanel(
          liveActor?.id ?? actorId,
          "chat",
          null,
          options?.returnStack ? { returnStack: options.returnStack } : undefined,
        );
      }
    };

    const rt = runtimeRef.current;
    if (rt) {
      const startedDive = rt.approachActor(actorId, { animate: true });
      if (startedDive) {
        closeActorInteraction();
        playWarp();
        const token = diveArrivalTokenRef.current + 1;
        diveArrivalTokenRef.current = token;
        pendingDiveArrivalRef.current = {
          token,
          onImpact: () => {
            playMongleChirp();
            triggerUrgentArrival();
          },
          onOpenDrawer: () => {
            openUrgentDrawer();
          },
        };
        return;
      }
      playMongleChirp();
      triggerUrgentArrival();
      openUrgentDrawer();
      return;
    }

    playMongleChirp();
    requestApproachActor(actorId);
    openUrgentDrawer();
  }, [clearPendingDiveArrival, deps]);

  const handleFocusWorkingActor = useCallback((actorId: string) => {
    approachActorAndArrive(actorId, {
      openMode: "chat",
      greet: "emote",
      impactSound: "chirp",
      closeModals: true,
    });
  }, [approachActorAndArrive]);

  const handleFocusActorFromChatLog = useCallback((actorId: string) => {
    if (actorId === WORLD_ADMIRAL_ACTOR_ID && admiralLive.enabled) {
      closeAllWorldModals();
      setPondViewOpen(false);
      setControlsGuideOpen(false);
      deps.closeApprovals?.();
      openAdmiralCommandRoom();
      return;
    }
    approachActorAndArrive(actorId, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
    });
  }, [admiralLive.enabled, approachActorAndArrive, deps]);

  const handleFocusNextUrgentActor = useCallback(() => {
    const tNow = getWorldT(deps.commodore.language());
    const all = actorsRef.current;
    const urgent = [
      ...all.filter((a) => a.needsAttention && a.role === "commodore"),
      ...all.filter((a) => a.needsAttention && a.role !== "commodore"),
    ];
    if (urgent.length === 0) {
      pushToast(tNow("theWorld.urgent.noneToast"));
      return;
    }
    const nextIdx = (urgentCursorRef.current + 1) % urgent.length;
    urgentCursorRef.current = nextIdx;
    const target = urgent[nextIdx]!;
    handleOpenUrgentActor(target.id);
  }, [deps, handleOpenUrgentActor, pushToast]);

  const handleOpenGuildHallMemoryArchive = useCallback(() => {
    setPondViewOpen(false);
    if (getWorldStoreSnapshot().fishingPhase !== "idle") {
      runtimeRef.current?.cancelFishing();
    }
    playDistrictSelect();
    setWarRoomInitialTab("memory");
    openWarRoom();
  }, []);

  const handleOpenMailbox = useCallback(() => {
    setPondViewOpen(false);
    if (getWorldStoreSnapshot().fishingPhase !== "idle") {
      runtimeRef.current?.cancelFishing();
    }
    playMailboxOpen();
    openMailbox();
  }, []);

  const handleCloseMailbox = useCallback(() => {
    closeMailbox();
  }, []);

  const [standupFilterMode, setStandupFilterMode] = useState<StandupFilterMode>("agenda");
  const [standupClearedIds, setStandupClearedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [standupCelebratedId, setStandupCelebratedId] = useState<string | null>(null);
  const standupCelebrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const standupHookRef = useRef<StandupChoreographyHook | null>(null);
  if (standupHookRef.current === null) {
    standupHookRef.current = createDefaultStandupChoreographyHook(() => runtimeRef.current);
  }
  const standupEntries = useMemo(
    () =>
      buildStandupEntries({
        snapshot,
        deps,
        questBoardData,
        locale: deps.commodore.language(),
      }),
    [deps, questBoardData, snapshot],
  );
  const standupAgendaEntries = useMemo(
    () => standupEntries.filter(hasStandupAgenda),
    [standupEntries],
  );
  const unassignedStandupApprovals = useMemo(
    () => collectUnassignedStandupApprovals(snapshot, questBoardData),
    [questBoardData, snapshot],
  );
  const effectiveStandupFilterMode: StandupFilterMode =
    standupFilterMode === "agenda" && standupAgendaEntries.length > 0 ? "agenda" : "all";
  const visibleStandupEntries =
    effectiveStandupFilterMode === "agenda" ? standupAgendaEntries : standupEntries;
  const standupEntriesRef = useRef(standupEntries);
  standupEntriesRef.current = standupEntries;
  const standupAgendaEntriesRef = useRef(standupAgendaEntries);
  standupAgendaEntriesRef.current = standupAgendaEntries;
  const visibleStandupEntriesRef = useRef(visibleStandupEntries);
  visibleStandupEntriesRef.current = visibleStandupEntries;
  const standupFilterModeRef = useRef(effectiveStandupFilterMode);
  standupFilterModeRef.current = effectiveStandupFilterMode;
  const standupClearedIdsRef = useRef(standupClearedIds);
  standupClearedIdsRef.current = standupClearedIds;
  const standupEntriesByActorId = useMemo(() => {
    const map = new Map<string, StandupCommodoreEntry>();
    for (const entry of standupEntries) {
      map.set(entry.actorId, entry);
    }
    return map;
  }, [standupEntries]);
  // 점호 대화 중 안건 필터에서 현재 대화 상대가 빠져도 축소바와 실제 대화 대상을 일치시킨다.
  const activeStandupChatCommodoreId = useMemo(() => {
    if (!store.standupOpen || store.interactionMode === "closed" || !store.selectedActorId) return null;
    return standupEntriesByActorId.get(store.selectedActorId)?.commodoreId ?? null;
  }, [standupEntriesByActorId, store.interactionMode, store.selectedActorId, store.standupOpen]);
  const compactStandupEntries = useMemo(() => {
    if (!activeStandupChatCommodoreId) return visibleStandupEntries;
    if (visibleStandupEntries.some((entry) => entry.commodoreId === activeStandupChatCommodoreId)) {
      return visibleStandupEntries;
    }
    const activeEntry = standupEntries.find((entry) => entry.commodoreId === activeStandupChatCommodoreId);
    return activeEntry ? [activeEntry, ...visibleStandupEntries] : visibleStandupEntries;
  }, [activeStandupChatCommodoreId, standupEntries, visibleStandupEntries]);
  const compactStandupEntriesRef = useRef(compactStandupEntries);
  compactStandupEntriesRef.current = compactStandupEntries;
  const standupEntriesByActorIdRef = useRef(standupEntriesByActorId);
  standupEntriesByActorIdRef.current = standupEntriesByActorId;

  const toStandupPresentationState = useCallback(
    (
      entry: StandupCommodoreEntry,
      focusedId: string | null,
      clearedSet: ReadonlySet<string>,
    ): StandupActorPresentationState => ({
      actorId: entry.actorId,
      commodoreId: entry.commodoreId,
      status: entry.status,
      isFocused: entry.commodoreId === focusedId,
      isCleared: clearedSet.has(entry.commodoreId),
      attentionCount: entry.attentionCount,
    }),
    [],
  );

  const pulseStandupCelebration = useCallback((commodoreId: string) => {
    setStandupCelebratedId(commodoreId);
    if (standupCelebrationTimerRef.current !== null) {
      clearTimeout(standupCelebrationTimerRef.current);
    }
    standupCelebrationTimerRef.current = setTimeout(() => {
      standupCelebrationTimerRef.current = null;
      setStandupCelebratedId(null);
    }, 1_400);
  }, []);

  const prevStandupOpenRef = useRef(false);
  const prevStandupDecisionCountsRef = useRef<Map<string, { readonly asks: number; readonly approvals: number }>>(new Map());

  useEffect(() => {
    const wasOpen = prevStandupOpenRef.current;
    prevStandupOpenRef.current = store.standupOpen;
    if (wasOpen && !store.standupOpen) {
      standupHookRef.current?.onSessionEnd();
      prevStandupDecisionCountsRef.current.clear();
      if (standupCelebrationTimerRef.current !== null) {
        clearTimeout(standupCelebrationTimerRef.current);
        standupCelebrationTimerRef.current = null;
      }
      setStandupCelebratedId(null);
    }
  }, [store.standupOpen]);

  // 점호 진행 중 사령관 상태·포커스·완료 여부 변화를 choreography-director 공통 연출에 실시간 동기화한다.
  useEffect(() => {
    if (!store.standupOpen) return;
    standupHookRef.current?.onSyncParticipants(
      standupEntries.map((entry) =>
        toStandupPresentationState(entry, store.standupFocusedCommodoreId, standupClearedIds),
      ),
    );
  }, [
    standupClearedIds,
    standupEntries,
    store.standupFocusedCommodoreId,
    store.standupOpen,
    toStandupPresentationState,
  ]);

  useEffect(() => {
    return () => {
      if (standupCelebrationTimerRef.current !== null) {
        clearTimeout(standupCelebrationTimerRef.current);
        standupCelebrationTimerRef.current = null;
      }
    };
  }, []);

  // 점호 중 인라인 결재(권한 승인) 또는 질문(`renderCommodoreAsks`)을 처리해 미처리 수가 감소하면 건별 축하 연출을 자동 발동한다.
  useEffect(() => {
    if (!store.standupOpen) {
      prevStandupDecisionCountsRef.current.clear();
      return;
    }
    const prevCounts = prevStandupDecisionCountsRef.current;
    const tNow = getWorldT(deps.commodore.language());
    for (const entry of standupEntries) {
      const prev = prevCounts.get(entry.commodoreId);
      const reduced =
        prev !== undefined
        && (entry.openAsksCount < prev.asks || entry.pendingApprovalsCount < prev.approvals);
      if (reduced) {
        const nextCleared = new Set(standupClearedIdsRef.current);
        const autoClear =
          entry.pendingApprovalsCount === 0
          && entry.openAsksCount === 0
          && entry.reviewObjectives.length === 0;
        if (autoClear) {
          nextCleared.add(entry.commodoreId);
          setStandupClearedIds(nextCleared);
        }
        const activeList = visibleStandupEntriesRef.current;
        const allClearedNow =
          activeList.length > 0 && activeList.every((e) => nextCleared.has(e.commodoreId));
        standupHookRef.current?.onItemCleared(
          toStandupPresentationState(entry, store.standupFocusedCommodoreId, nextCleared),
          {
            allCleared: allClearedNow,
            speech: allClearedNow
              ? tNow("theWorld.standup.allClearSpeech")
              : tNow("theWorld.standup.itemClearedSpeech"),
          },
        );
        pulseStandupCelebration(entry.commodoreId);
        if (autoClear && !allClearedNow && getWorldStoreSnapshot().interactionMode === "closed") {
          const nextPending = activeList.find(
            (e) => e.commodoreId !== entry.commodoreId && !nextCleared.has(e.commodoreId),
          );
          if (nextPending) {
            setStandupFocusedCommodore(nextPending.commodoreId);
          }
        }
      }
      prevCounts.set(entry.commodoreId, {
        asks: entry.openAsksCount,
        approvals: entry.pendingApprovalsCount,
      });
    }
  }, [
    deps,
    pulseStandupCelebration,
    standupEntries,
    store.standupFocusedCommodoreId,
    store.standupOpen,
    toStandupPresentationState,
  ]);

  const handleRingParadeBell = useCallback(() => {
    if (getWorldStoreSnapshot().standupOpen) {
      closeActorInteraction();
      closeStandup();
      return;
    }
    const tNow = getWorldT(deps.commodore.language());
    const entries = standupEntriesRef.current;
    const agendaEntries = standupAgendaEntriesRef.current;
    const initialMode: StandupFilterMode = agendaEntries.length > 0 ? "agenda" : "all";
    const initialList = initialMode === "agenda" ? agendaEntries : entries;
    const firstId = initialList[0]?.commodoreId ?? null;
    const emptyCleared = new Set<string>();
    setStandupFilterMode(initialMode);
    setStandupClearedIds(emptyCleared);
    setStandupCelebratedId(null);
    prevStandupDecisionCountsRef.current = new Map(
      entries.map((entry) => [
        entry.commodoreId,
        { asks: entry.openAsksCount, approvals: entry.pendingApprovalsCount },
      ]),
    );
    clearPendingDiveArrival();
    closeAllWorldModals();
    setPondViewOpen(false);
    setControlsGuideOpen(false);
    deps.closeApprovals?.();
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
    openStandup(firstId);
    // 광장 북쪽 열린 석판 아치형 점호 대형(3~4+명·요약 카드)이 점호 도크 위 상단 영역에 정면으로 들어오도록 포물선 착지·정렬.
    // 대규모 다열 점호(9명+)는 부감 각도(camPitch)를 높여 뒷줄 몽글이 몸과 앞줄 모자 사이 깊이 간격을 충분히 확보한다.
    const isLargeStandup = entries.length > 8;
    const startedDive = runtimeRef.current?.teleport(STANDUP_VIEWER.x, STANDUP_VIEWER.z, {
      lookAtX: STANDUP_VIEWER.x,
      lookAtZ: PLAZA.standup.z - (isLargeStandup ? 2.3 : 2.6),
      exactLanding: true,
      camYawOffset: 0,
      camPitch: isLargeStandup ? 0.64 : 0.34,
      camDist: isLargeStandup ? 12.0 : 10.6,
    });
    if (startedDive) {
      playWarp();
    }
    standupHookRef.current?.onSessionStart(
      entries.map((entry) => toStandupPresentationState(entry, firstId, emptyCleared)),
      tNow("theWorld.bell.rallySpeech"),
    );
  }, [clearPendingDiveArrival, deps, toStandupPresentationState]);

  const handleOpenApprovals = useCallback(() => {
    const snap = getWorldStoreSnapshot();
    if (snap.cinemaMode) setCinemaMode(false);
    if (snap.overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    closeAllWorldModals();
    closeActorInteraction();
    closeRoundtableMeeting();
    closeStandup();
    selectDistrict(null);
    setControlsGuideOpen(false);
    setPondViewOpen(false);
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
    deps.openApprovals();
  }, [deps]);

  const handleFocusApprovalActor = useCallback((actorId: string) => {
    approachActorAndArrive(actorId, {
      openMode: "none",
      greet: "emote",
      impactSound: "none",
    });
  }, [approachActorAndArrive]);

  const decisionSummary = useMemo(
    () => summarizeWorldDecisionCounts(questBoardData),
    [questBoardData],
  );
  const soonestApprovalExpiresAt = useMemo(() => {
    let soonest: number | undefined;
    for (const item of questBoardData.pendingApprovals) {
      if (item.expiresAt === undefined) continue;
      if (soonest === undefined || item.expiresAt < soonest) soonest = item.expiresAt;
    }
    return soonest;
  }, [questBoardData.pendingApprovals]);
  const attentionItemsCount = decisionSummary.attentionCount;
  const attentionCommodoreIds = decisionSummary.attentionCommodoreIds;

  const memoryCommodoreIds = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const v of snapshot.villages) {
      if (v.commodoreId && !seen.has(v.commodoreId)) {
        seen.add(v.commodoreId);
        ids.push(v.commodoreId);
      }
    }
    for (const a of snapshot.actors) {
      if (a.role === "commodore" && a.commodoreId && !seen.has(a.commodoreId)) {
        seen.add(a.commodoreId);
        ids.push(a.commodoreId);
      }
    }
    return ids;
  }, [snapshot.actors, snapshot.villages]);
  const useWorldMemories = deps.useAllCommodoreMemories ?? useEmptyWorldMemories;
  const worldMemoryByCommodore = useWorldMemories(memoryCommodoreIds, { enabled: isForeground });
  const memoryTotalCount = useMemo(() => {
    let total = 0;
    for (const id of memoryCommodoreIds) {
      total += worldMemoryByCommodore[id]?.entries.length ?? 0;
    }
    return total;
  }, [memoryCommodoreIds, worldMemoryByCommodore]);

  const admiralOpenAsksCount = admiralLive.enabled ? admiralLive.openAsks.length : 0;
  const floatingApprovalItemsCount = questBoardData.pendingApprovalsCount + admiralOpenAsksCount;

  useEffect(() => {
    if (floatingApprovalItemsCount === 0 && (approvalCardManualCollapsed || approvalCardAutoCollapsed)) {
      setApprovalCardManualCollapsed(false);
      setApprovalCardAutoCollapsed(false);
    }
  }, [approvalCardAutoCollapsed, approvalCardManualCollapsed, floatingApprovalItemsCount]);

  // U2·B3: 확장 전술 지도(M)·별빛 비행(F)에 들어가면 플로팅 승인·제독 위임 질문 카드를 자동 일시 접힘하고,
  // 콤팩트/접힘·착지로 돌아갈 때 수동 접힘이 아니면 복원한다.
  useEffect(() => {
    const prevMode = prevMinimapModeRef.current;
    const prevOverview = prevOverviewModeRef.current;
    const prevCount = prevFloatingApprovalItemsCountRef.current;
    prevMinimapModeRef.current = store.minimapMode;
    prevOverviewModeRef.current = store.overviewMode;
    prevFloatingApprovalItemsCountRef.current = floatingApprovalItemsCount;
    const expandedNow = store.minimapMode === "expanded";
    const expandedBefore = prevMode === "expanded";
    const flyingNow = store.overviewMode;
    const flyingBefore = prevOverview;
    if (
      floatingApprovalItemsCount > 0
      && (
        (expandedNow && (!expandedBefore || prevCount === 0))
        || (flyingNow && (!flyingBefore || prevCount === 0))
      )
    ) {
      setApprovalCardAutoCollapsed(true);
    } else if (!expandedNow && !flyingNow && (expandedBefore || flyingBefore)) {
      setApprovalCardAutoCollapsed(false);
    }
  }, [floatingApprovalItemsCount, store.minimapMode, store.overviewMode]);

  const handleCollapseApprovalCard = useCallback(() => {
    setApprovalCardManualCollapsed(true);
  }, []);

  const handleOpenApprovalChip = useCallback(() => {
    if (approvalsOpen) {
      if (deps.closeApprovals) deps.closeApprovals();
      else deps.toggleApprovals?.();
      return;
    }
    handleOpenApprovals();
  }, [approvalsOpen, deps, handleOpenApprovals]);

  // U1·고칠 것 2: [확인 필요] 직행 핸들러 — 권한 승인에 가로막히지 않고 질문·검토 대기 사령관 1명 직행 / 2명 이상 아침 점호로 이동
  const handleOpenAttention = useCallback(() => {
    const snap = getWorldStoreSnapshot();
    if (snap.cinemaMode) setCinemaMode(false);
    if (snap.overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    closeAllWorldModals();
    setControlsGuideOpen(false);
    setPondViewOpen(false);
    deps.closeApprovals?.();

    const attentionIds: string[] = [];
    const seen = new Set<string>();
    const pushId = (cid: string | null | undefined) => {
      if (!cid || seen.has(cid)) return;
      seen.add(cid);
      attentionIds.push(cid);
    };
    for (const ask of questBoardData.asks) pushId(ask.commodoreId);
    for (const rev of questBoardData.reviewMissions) pushId(rev.commodoreId);
    for (const actor of actorsRef.current) {
      if (actor.role === "commodore" && actor.needsAttention && actor.commodoreId) {
        pushId(actor.commodoreId);
      }
    }

    if (attentionIds.length === 0 && questBoardData.pendingApprovalsCount > 0) {
      handleOpenApprovals();
      return;
    }

    if (attentionIds.length >= 2) {
      handleRingParadeBell();
      return;
    }
    if (attentionIds.length === 1) {
      const targetCid = attentionIds[0]!;
      const targetActor = actorsRef.current.find(
        (a) => a.role === "commodore" && a.commodoreId === targetCid,
      );
      if (targetActor) {
        const hasAsk = questBoardData.asks.some((ask) => ask.commodoreId === targetCid)
          || (targetActor.askCount ?? 0) > 0;
        const reviewMission = questBoardData.reviewMissions.find((m) => m.commodoreId === targetCid) ?? null;
        if (!hasAsk && reviewMission?.objectiveId) {
          approachActorAndArrive(targetActor.id, {
            openMode: "goals",
            objectiveId: reviewMission.objectiveId,
            greet: "speech",
            impactSound: "chirp",
          });
        } else {
          approachActorAndArrive(targetActor.id, {
            openMode: "chat",
            greet: "speech",
            impactSound: "chirp",
          });
        }
        return;
      }
    }
    handleRingParadeBell();
  }, [approachActorAndArrive, deps, handleOpenApprovals, handleRingParadeBell, questBoardData.asks, questBoardData.pendingApprovalsCount, questBoardData.reviewMissions]);

  const syncStandupCommodoreTarget = useCallback(
    (
      commodoreId: string,
      options?: {
        readonly openMode?: WorldActorPanelMode | undefined;
        readonly ensureInFilter?: boolean | undefined;
      },
    ) => {
      if (
        options?.ensureInFilter
        && standupFilterModeRef.current === "agenda"
        && !standupAgendaEntriesRef.current.some((e) => e.commodoreId === commodoreId)
      ) {
        setStandupFilterMode("all");
      }
      setStandupFocusedCommodore(commodoreId);
      const entry = standupEntriesRef.current.find((e) => e.commodoreId === commodoreId) ?? null;
      if (entry) {
        standupHookRef.current?.onFocusActor(
          toStandupPresentationState(entry, commodoreId, standupClearedIdsRef.current),
        );
      }
      if (options?.openMode) {
        deps.ensureCommodoreTranscript(commodoreId);
        deps.syncSelectedCommodoreInConsole?.(commodoreId);
        openActorPanel(entry?.actorId ?? `commodore:${commodoreId}`, options.openMode, null, {
          preserveStandup: true,
        });
      }
    },
    [deps, toStandupPresentationState],
  );

  const handleSelectStandupCommodore = useCallback(
    (commodoreId: string) => {
      const snap = getWorldStoreSnapshot();
      const entry = standupEntriesRef.current.find((e) => e.commodoreId === commodoreId);
      const chatOpenInStandup = snap.standupOpen && snap.interactionMode !== "closed";
      if (chatOpenInStandup && entry) {
        if (snap.selectedActorId === entry.actorId && snap.standupFocusedCommodoreId === commodoreId) {
          return;
        }
        const tNow = getWorldT(deps.commodore.language());
        if (!guardDrawerDraft(rootRef.current, pushToast, tNow)) {
          return;
        }
      }
      playDistrictSelect();
      syncStandupCommodoreTarget(commodoreId, {
        openMode: chatOpenInStandup ? "chat" : undefined,
        ensureInFilter: true,
      });
    },
    [deps, pushToast, syncStandupCommodoreTarget],
  );

  const handleSelectStandupActorById = useCallback(
    (actorId: string): boolean => {
      const standupEntry = standupEntriesByActorIdRef.current.get(actorId);
      if (!standupEntry) return false;
      handleSelectStandupCommodore(standupEntry.commodoreId);
      return true;
    },
    [handleSelectStandupCommodore],
  );

  const handleChangeStandupFilter = useCallback(
    (mode: StandupFilterMode) => {
      playDistrictSelect();
      const agendaEntries = standupAgendaEntriesRef.current;
      const nextMode: StandupFilterMode = mode === "agenda" && agendaEntries.length > 0 ? "agenda" : "all";
      setStandupFilterMode(nextMode);
      const nextList = nextMode === "agenda" ? agendaEntries : standupEntriesRef.current;
      const currentId = getWorldStoreSnapshot().standupFocusedCommodoreId;
      if (nextList.length > 0 && !nextList.some((e) => e.commodoreId === currentId)) {
        const nextFocus =
          nextList.find((e) => !standupClearedIdsRef.current.has(e.commodoreId)) ?? nextList[0]!;
        setStandupFocusedCommodore(nextFocus.commodoreId);
        standupHookRef.current?.onFocusActor(
          toStandupPresentationState(nextFocus, nextFocus.commodoreId, standupClearedIdsRef.current),
        );
      }
    },
    [toStandupPresentationState],
  );

  const handleStepStandupCommodore = useCallback(
    (delta: -1 | 1) => {
      const snap = getWorldStoreSnapshot();
      const chatOpenInStandup = snap.standupOpen && snap.interactionMode !== "closed";
      const entries = chatOpenInStandup ? compactStandupEntriesRef.current : visibleStandupEntriesRef.current;
      if (entries.length === 0) return;
      const currentId =
        (chatOpenInStandup && snap.selectedActorId
          ? standupEntriesByActorId.get(snap.selectedActorId)?.commodoreId
          : null)
        ?? snap.standupFocusedCommodoreId;
      const currentIdx = Math.max(
        0,
        entries.findIndex((e) => e.commodoreId === currentId),
      );
      const nextIdx = (currentIdx + delta + entries.length) % entries.length;
      const next = entries[nextIdx];
      if (next) {
        handleSelectStandupCommodore(next.commodoreId);
      }
    },
    [handleSelectStandupCommodore, standupEntriesByActorId],
  );

  const handleCheckOffStandupCommodore = useCallback(
    (commodoreId: string) => {
      const entries = visibleStandupEntriesRef.current;
      const entry = entries.find((e) => e.commodoreId === commodoreId)
        ?? standupEntriesRef.current.find((e) => e.commodoreId === commodoreId);
      if (!entry) return;
      const tNow = getWorldT(deps.commodore.language());
      const alreadyCleared = standupClearedIdsRef.current.has(commodoreId);
      const nextCleared = new Set(standupClearedIdsRef.current);
      nextCleared.add(commodoreId);
      setStandupClearedIds(nextCleared);

      const allClearedNow = entries.length > 0 && entries.every((e) => nextCleared.has(e.commodoreId));
      if (!alreadyCleared) {
        standupHookRef.current?.onItemCleared(
          toStandupPresentationState(entry, commodoreId, nextCleared),
          {
            allCleared: allClearedNow,
            speech: allClearedNow
              ? tNow("theWorld.standup.allClearSpeech")
              : tNow("theWorld.standup.itemClearedSpeech"),
          },
        );
        pulseStandupCelebration(commodoreId);
      }

      if (!allClearedNow) {
        const currentIdx = Math.max(0, entries.findIndex((e) => e.commodoreId === commodoreId));
        let nextTarget: StandupCommodoreEntry | null = null;
        for (let offset = 1; offset <= entries.length; offset += 1) {
          const candidate = entries[(currentIdx + offset) % entries.length];
          if (candidate && !nextCleared.has(candidate.commodoreId)) {
            nextTarget = candidate;
            break;
          }
        }
        if (nextTarget) {
          setStandupFocusedCommodore(nextTarget.commodoreId);
          standupHookRef.current?.onFocusActor(
            toStandupPresentationState(nextTarget, nextTarget.commodoreId, nextCleared),
          );
        }
      }
    },
    [deps, pulseStandupCelebration, toStandupPresentationState],
  );

  const handleOpenStandupChat = useCallback((actorId: string) => {
    playDistrictSelect();
    const entry = standupEntriesByActorId.get(actorId)
      ?? standupEntriesRef.current.find((e) => e.actorId === actorId)
      ?? null;
    if (entry) {
      syncStandupCommodoreTarget(entry.commodoreId, { openMode: "chat" });
      return;
    }
    openActorPanel(actorId, "chat", null, { preserveStandup: true });
  }, [standupEntriesByActorId, syncStandupCommodoreTarget]);

  const handleReturnToStandupFromChat = useCallback(() => {
    const tNow = getWorldT(deps.commodore.language());
    if (!guardDrawerDraft(rootRef.current, pushToast, tNow)) {
      return;
    }
    playDistrictSelect();
    closeActorInteraction();
    blurStrandedHudControl(rootRef.current);
  }, [deps, pushToast]);

  const openExpedition = useCallback((owner: string, id: string) => {
    playDistrictSelect();
    if (deps.openObjectiveDetailInConsole) {
      deps.openObjectiveDetailInConsole({
        objectiveId: id, commodoreId: owner,
        onReturn: () => enterTheWorld({ reducedMotion: deps.isReducedMotion() }),
      });
    } else {
      deps.openObjectiveInConsole(owner, id);
      suspendTheWorld();
    }
  }, [deps]);

  const handleOpenStandupObjective = useCallback(
    (commodoreId: string, objectiveId: string) => {
      playDistrictSelect();
      deps.openObjectiveInConsole(commodoreId, objectiveId);
    },
    [deps],
  );

  const handleResetStandupCleared = useCallback(() => {
    playDistrictSelect();
    setStandupClearedIds(new Set());
    const firstId = visibleStandupEntriesRef.current[0]?.commodoreId ?? null;
    if (firstId) {
      setStandupFocusedCommodore(firstId);
    }
  }, []);

  const handleCloseStandup = useCallback(() => {
    closeStandup();
  }, []);

  const handleStartFishing = useCallback(() => {
    dismissFishCatch();
    runtimeRef.current?.startFishing();
  }, [dismissFishCatch]);

  const handleReelFishing = useCallback(() => {
    const names = actorsRef.current
      .filter((a) => a.role === "commodore")
      .map((a) => a.name);
    const res = runtimeRef.current?.reelFishing(names);
    if (!res) return;
    if (res.outcome === "caught") {
      recordFishCatch(res.fish.id, {
        rarity: res.fish.rarity,
        ...(res.senderName ? { senderName: res.senderName } : {}),
      });
      fishCatchOriginRef.current = {
        x: lastPlayerPoseRef.current.x,
        z: lastPlayerPoseRef.current.z,
      };
      if (fishCatchTimerRef.current !== null) window.clearTimeout(fishCatchTimerRef.current);
      fishCatchTimerRef.current = window.setTimeout(() => {
        fishCatchTimerRef.current = null;
        fishCatchOriginRef.current = null;
        clearLastFishCatch();
      }, 4_400);
    } else if (res.outcome === "missed") {
      const tNow = getWorldT(deps.commodore.language());
      pushToast(tNow("theWorld.fishing.missed"));
    }
  }, [deps, pushToast]);

  const handleCancelFishing = useCallback(() => {
    runtimeRef.current?.cancelFishing();
  }, []);

  const handleStepCinemaSpotlight = useCallback((delta: -1 | 1) => {
    playDistrictHover();
    runtimeRef.current?.stepCinemaSpotlight(delta);
  }, []);

  const handleToggleCinemaPaused = useCallback(() => {
    playDistrictHover();
    toggleCinemaPaused();
  }, []);

  const handleToggleCinemaActiveOnly = useCallback(() => {
    playDistrictHover();
    toggleCinemaActiveOnly();
  }, []);

  const handleSelectCinemaSpotlight = useCallback((key: string) => {
    playDistrictSelect();
    runtimeRef.current?.selectCinemaSpotlight(key);
    setCinemaPickerOpen(false);
  }, []);

  const handleChatCinemaSpotlight = useCallback((actorId: string) => {
    approachActorAndArrive(actorId, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  useEffect(() => {
    if (store.interactionMode === "closed") {
      blurStrandedHudControl(rootRef.current);
    }
  }, [store.interactionMode]);

  const handleOpenAdmiralCommandRoom = useCallback(() => {
    if (!admiralLive.enabled) return;
    openAdmiralCommandRoom();
  }, [admiralLive.enabled]);

  const handleOpenAdmiralAsk = useCallback((delegationId: string, askId: string) => {
    deps.focusAdmiralDelegatedAsk?.(delegationId, askId);
    openAdmiralCommandRoom();
  }, [deps]);

  const handleDrilldownFromAdmiral = useCallback((
    commodoreId: string,
    options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined },
  ) => {
    const actorId = `commodore:${commodoreId}`;
    openActorPanelFromAdmiral(actorId, "chat", options?.objectiveId ?? null);
    if (options?.askId) {
      deps.focusCommodoreAsk?.(commodoreId, options.askId);
    }
    const approached = runtimeRef.current?.approachActor(actorId, { animate: true }) ?? false;
    if (!approached) {
      const village = snapshot.villages.find((v) => v.commodoreId === commodoreId);
      if (village) {
        runtimeRef.current?.teleportToVillage(village);
      }
    }
  }, [deps, snapshot.villages]);

  const handleOpenObjectiveFromAdmiral = useCallback((objectiveId: string, commodoreId?: string | null) => {
    const resolvedCid = commodoreId ?? deps.resolveObjectiveCommodoreId?.(objectiveId) ?? null;
    if (resolvedCid) {
      handleDrilldownFromAdmiral(resolvedCid, { objectiveId });
      return;
    }
    deps.openObjectiveInConsole("", objectiveId);
    suspendTheWorld();
  }, [deps, handleDrilldownFromAdmiral]);

  const handleOpenTaskforceFromAdmiral = useCallback((taskforceId: string) => {
    openRoundtableMeetingFromAdmiral(taskforceId);
  }, []);

  const activityStorage = useMemo<WorldActivityStorage>(
    () => ({
      ...createActivityStorageReader(store.activityItems, store.activityRecords, store.activityNotes),
      mutate: (mutation) => mutateWorldActivityState(mutation),
    }),
    [store.activityItems, store.activityNotes, store.activityRecords],
  );

  const unlockedAmbientSounds = useMemo(
    () => WORLD_ACTIVITY_REGISTRY.getUnlockedAmbientSounds(activityStorage),
    [activityStorage],
  );

  const handleSelectActivityAmbientSound = useCallback((soundId: string | null) => {
    if (!soundId) {
      setActivityAmbientSound(null);
      setActiveAmbientSoundId(null);
      return;
    }
    const sound = WORLD_ACTIVITY_REGISTRY.getAmbientSoundById(soundId);
    if (!sound) return;
    setActivityAmbientSound(sound);
    setActiveAmbientSoundId(sound.id);
  }, []);

  const handleSetActivitySeat = useCallback((seat: WorldSeatSpec | null) => {
    if (seat?.id === CAMPFIRE_SEAT_ID) {
      setSittingAtCampfire(true);
      return;
    }
    if (seat === null && getWorldStoreSnapshot().sittingAtCampfire) {
      setSittingAtCampfire(false);
    }
    runtimeRef.current?.setSeat(seat);
  }, []);

  const handleStandUpActivitySeat = useCallback(() => {
    if (getWorldStoreSnapshot().sittingAtCampfire) {
      setSittingAtCampfire(false);
    }
    runtimeRef.current?.setSeat(null);
  }, []);

  const handleStartActivityRide = useCallback((ride: WorldRideHandle): boolean => {
    if (getWorldStoreSnapshot().sittingAtCampfire) {
      setSittingAtCampfire(false);
    }
    if (getWorldStoreSnapshot().overviewMode) {
      runtimeRef.current?.setOverviewMode(false);
      setOverviewMode(false);
    }
    return runtimeRef.current?.startRide(ride) ?? false;
  }, []);

  const handleStopActivityRide = useCallback(() => {
    runtimeRef.current?.stopRide();
  }, []);

  const handleSetActivityCameraOverride = useCallback((spec: WorldCameraOverrideSpec | null) => {
    runtimeRef.current?.setCameraOverride(spec);
    setActiveCameraOverrideId(spec?.id ?? null);
  }, []);

  const handleCloseActivityOverlay = useCallback(() => {
    const session = activeActivitySessionRef.current;
    setActiveActivitySession(null);
    if (session && challengeScreen(session.payload)?.challenge === "result") leaveChallengeRef.current(session.activityId);
    if (runtimeRef.current?.getCameraOverride()) {
      runtimeRef.current.setCameraOverride(null);
      setActiveCameraOverrideId(null);
    }
  }, []);

  useEffect(() => {
    if (store.lifecycle !== "open") {
      setActiveActivitySession(null);
      setActiveActivitySeat(null);
      setActiveActivityRideId(null);
      setActivityRideBannerText(null);
      setActiveCameraOverrideId(null);
      if (store.lifecycle === "closed" || store.lifecycle === "suspended") {
        setActivityAmbientSound(null);
        setActiveAmbientSoundId(null);
      }
    }
  }, [store.lifecycle]);

  const effectiveSeat = useMemo<WorldSeatSpec | null>(
    () => (store.sittingAtCampfire ? CAMPFIRE_SEAT_SPEC : activeActivitySeat),
    [activeActivitySeat, store.sittingAtCampfire],
  );

  const buildActivityActionContext = useCallback(
    (activityId: string, spotId: string): WorldActivityActionContext => {
      const snapNow = getWorldStoreSnapshot();
      const rt = runtimeRef.current;
      const curPos = playerWorldPosRef.current;
      const storageNow: WorldActivityStorage = {
        get items() {
          return getWorldStoreSnapshot().activityItems;
        },
        get records() {
          return getWorldStoreSnapshot().activityRecords;
        },
        get notes() {
          return getWorldStoreSnapshot().activityNotes;
        },
        getItemCount(id) {
          const items = getWorldStoreSnapshot().activityItems;
          return Object.hasOwn(items, id) ? (items[id] ?? 0) : 0;
        },
        getRecord(id) {
          const records = getWorldStoreSnapshot().activityRecords;
          return Object.hasOwn(records, id) ? (records[id] ?? 0) : 0;
        },
        getNote(id) {
          const notes = getWorldStoreSnapshot().activityNotes;
          return Object.hasOwn(notes, id) ? (notes[id] ?? null) : null;
        },
        mutate: (mutation) => mutateWorldActivityState(mutation),
      };
      const restingMonggles = rt?.getRestingMonggles() ?? [];
      const activeLocale = deps.commodore.language();
      return {
        playerX: curPos.x,
        playerZ: curPos.z,
        village: rt?.village ? {
          field: rt.village,
          pick: rt.pickVillageGround,
          visit: (point, label, target, decorLot) => {
            handleCloseActivityOverlay();
            handleWarpTo(point.x, point.z, label, { exactLanding: true, lookAtX: target.x, lookAtZ: target.z });
            if (decorLot && pendingFlightNavRef.current) {
              pendingFlightNavRef.current = { ...pendingFlightNavRef.current, decorLot };
            }
          },
        } : undefined,
        currentRegionId: rt?.getCurrentRegionId() ?? null,
        timeMode: snapNow.timeMode,
        nightFactor: rt?.getNightFactor() ?? 0,
        weatherMode: snapNow.weatherMode,
        previousWeatherMode: weatherHistoryRef.current.previous,
        weatherChangedAt: weatherHistoryRef.current.changedAt,
        season: resolveWorldSeason(),
        rainbowActive: rt?.isRainbowActive() ?? false,
        companionActorIds: snapNow.companionActorIds,
        restingMonggleCount: restingMonggles.length,
        locale: activeLocale,
        storage: storageNow,
        activeSeat: snapNow.sittingAtCampfire ? CAMPFIRE_SEAT_SPEC : (rt?.getActiveSeat() ?? activeActivitySeatRef.current),
        activeRideId: rt?.getActiveRideId() ?? activeActivityRideIdRef.current,
        activeCameraOverrideId: rt?.getCameraOverride()?.id ?? null,
        restingMonggles,
        activeAmbientSoundId,
        unlockedAmbientSounds: WORLD_ACTIVITY_REGISTRY.getUnlockedAmbientSounds(storageNow),
        challenge: challengeControlsRef.current(activityId),
        openOverlay: (payload?: unknown) => {
          setActiveActivitySession({ activityId, spotId, payload });
        },
        closeOverlay: handleCloseActivityOverlay,
        setSeat: handleSetActivitySeat,
        startRide: handleStartActivityRide,
        stopRide: handleStopActivityRide,
        setCameraOverride: handleSetActivityCameraOverride,
        setAmbientSound: handleSelectActivityAmbientSound,
        sendEngineCommand: (command, payload) => {
          runtimeRef.current?.sendActivityCommand(activityId, command, payload);
        },
        playSfx: playActivitySfx,
        pushToast: (msg) => {
          const text = typeof msg === "string" ? msg : pickActivityText(msg, activeLocale);
          pushToast(text);
        },
      };
    },
    [
      activeAmbientSoundId,
      deps,
      handleCloseActivityOverlay,
      handleWarpTo,
      handleSelectActivityAmbientSound,
      handleSetActivityCameraOverride,
      handleSetActivitySeat,
      handleStartActivityRide,
      handleStopActivityRide,
      pushToast,
    ],
  );

  const challenge = useChallengeRun({
    activity: findActivity,
    context: id => buildActivityActionContext(id, `challenge:${id}`),
    show: (activityId, screen) => {
      setActiveActivitySession(screen && { activityId, spotId: `challenge:${activityId}`, payload: screen });
    },
    rideId: activeActivityRideId,
    open: store.lifecycle === "open" && !store.overviewMode,
  });
  challengeControlsRef.current = challenge.controls;
  challengeRunningRef.current = challenge.run !== null;
  leaveChallengeRef.current = challenge.leave;
  const storySky = activeActivitySession?.activityId === "star-trail" && activeActivitySession.payload === "finale" ? nightSky : undefined;
  const sceneSky = activeActivitySession?.activityId === "festival" ? festivalSky(activeActivitySession.payload) : storySky ?? challenge.atmosphere;
  if (challengeSky !== sceneSky) setChallengeSky(sceneSky);

  const handleInteractActivity = useCallback(() => {
    const resolved = nearActivitySpotRef.current;
    if (!resolved) return;
    const def = WORLD_ACTIVITY_REGISTRY.byId.get(resolved.activityId);
    if (!def) return;
    const ctx = buildActivityActionContext(resolved.activityId, resolved.spot.id);
    def.onInteract(resolved, ctx);
  }, [buildActivityActionContext]);

  const activeSeatActions = useMemo<readonly ResolvedActivitySeatAction[]>(() => {
    if (!effectiveSeat) return [];
    const curPos = playerWorldPosRef.current;
    const queryCtx: WorldActivityQueryContext = {
      playerX: curPos.x,
      playerZ: curPos.z,
      currentRegionId: runtimeRef.current?.getCurrentRegionId() ?? null,
      timeMode: store.timeMode,
      nightFactor: runtimeRef.current?.getNightFactor() ?? 0,
      weatherMode: store.weatherMode,
      previousWeatherMode: weatherHistoryRef.current.previous,
      weatherChangedAt: weatherHistoryRef.current.changedAt,
      season: resolveWorldSeason(),
      rainbowActive: runtimeRef.current?.isRainbowActive() ?? false,
      companionActorIds: store.companionActorIds,
      restingMonggleCount: selectRestingWorldMonggles(snapshot.actors).length,
      storage: activityStorage,
    };
    return WORLD_ACTIVITY_REGISTRY.getSeatActions(effectiveSeat, queryCtx);
  }, [
    activityStorage,
    effectiveSeat,
    snapshot.actors,
    store.companionActorIds,
    store.timeMode,
    store.weatherMode,
  ]);

  const handleTriggerSeatAction = useCallback(
    (entry: ResolvedActivitySeatAction) => {
      if (!effectiveSeat) return;
      const ctx = buildActivityActionContext(entry.activityId, effectiveSeat.id);
      entry.action.onTrigger(effectiveSeat, ctx);
    },
    [buildActivityActionContext, effectiveSeat],
  );

  const activeOverlayActivity = activeActivitySession
    ? (WORLD_ACTIVITY_REGISTRY.byId.get(activeActivitySession.activityId) ?? null)
    : null;

  const restingActorsSig = useMemo(
    () => selectRestingWorldMonggles(snapshot.actors).map((a) => a.id).join(","),
    [snapshot.actors],
  );

  const activeOverlayActionCtx = useMemo<WorldActivityActionContext | null>(() => {
    if (!activeActivitySession) return null;
    const base = buildActivityActionContext(
      activeActivitySession.activityId,
      activeActivitySession.spotId,
    );
    const restingCount = restingActorsSig.length > 0 ? restingActorsSig.split(",").length : 0;
    return {
      ...base,
      timeMode: store.timeMode,
      weatherMode: store.weatherMode,
      companionActorIds: store.companionActorIds,
      restingMonggleCount: base.restingMonggles.length > 0 ? base.restingMonggles.length : restingCount,
      activeSeat: effectiveSeat,
      activeRideId: activeActivityRideId,
      activeCameraOverrideId,
      storage: activityStorage,
      unlockedAmbientSounds,
    };
  }, [
    activeActivityRideId,
    activeActivitySession,
    activeCameraOverrideId,
    activityStorage,
    buildActivityActionContext,
    effectiveSeat,
    restingActorsSig,
    store.companionActorIds,
    store.timeMode,
    store.weatherMode,
    unlockedAmbientSounds,
  ]);

  // 전역 키보드 단축키 (`use-world-shortcuts.ts`)
  useWorldShortcuts({
    enabled: isForeground && !supplyOpen,
    rootRef,
    controlsGuideOpenRef,
    pondViewOpenRef,
    activeInteractTargetRef,
    activityOverlayOpenRef,
    activitySeatActiveRef,
    activityRideActiveRef,
    challengeRunningRef,
    activityCameraOverrideActiveRef,
    onToggleControlsGuide: handleToggleControlsGuide,
    onCloseControlsGuide: handleCloseControlsGuide,
    onToggleMinimap: handleToggleMinimap,
    onTogglePondView: handleTogglePondView,
    onClosePondView: handleClosePondView,
    onToggleDebugPanel: handleToggleDebugPanel,
    onFocusNextUrgentActor: handleFocusNextUrgentActor,
    onOpenMailbox: handleOpenMailbox,
    onRingParadeBell: handleRingParadeBell,
    onOpenGuildHall: handleOpenGuildHallMemoryArchive,
    onOpenRoundtable: handleOpenRoundtable,
    onOpenWindmill: handleOpenWindmillRoutineBoard,
    onOpenTrophyStatue: handleOpenTrophyStatue,
    onOpenAdmiralCommandRoom: admiralLive.enabled ? handleOpenAdmiralCommandRoom : undefined,
    onInteractActivity: handleInteractActivity,
    onCloseActivityOverlay: handleCloseActivityOverlay,
    onStandUpActivitySeat: handleStandUpActivitySeat,
    onStopActivityRide: handleStopActivityRide,
    onClearActivityCameraOverride: () => handleSetActivityCameraOverride(null),
    onStartFishing: handleStartFishing,
    onReelFishing: handleReelFishing,
    onCancelFishing: handleCancelFishing,
    onStepCinemaSpotlight: handleStepCinemaSpotlight,
    onToggleCinemaPaused: handleToggleCinemaPaused,
  });

  // 우클릭 브라우저 기본 컨텍스트 메뉴 차단 (텍스트 입력창 내부만 예외 허용)
  const handleRootContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLElement) {
      const tag = event.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || event.target.isContentEditable) {
        return;
      }
    }
    event.preventDefault();
  }, []);

  // 캔버스 우클릭 → Theater 구역 빠른 작전 명령 퀵메뉴
  const handleCanvasContextMenu = useCallback((event: React.MouseEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const snap = getWorldStoreSnapshot();
    if (
      snap.lifecycle !== "open"
      || snap.questBoardOpen
      || snap.mailboxOpen
      || snap.warRoomOpen
      || snap.admiralCustomizerOpen
      || snap.gazetteOpen
      || snap.stampBookOpen
      || snap.roundtableOpen
      || routineBoardOpenRef.current
      || controlsGuideOpenRef.current
      || pondViewOpenRef.current
      || snap.photoMode
      || snap.cinemaMode
    ) {
      return;
    }
    const rootRect = rootRef.current?.getBoundingClientRect();
    const localX = rootRect ? event.clientX - rootRect.left : event.clientX;
    const localY = rootRect ? event.clientY - rootRect.top : event.clientY;
    const hitDistrict = runtimeRef.current?.pickDistrictAt(event.clientX, event.clientY) ?? null;
    if (snap.overviewMode) {
      const hitVillage = hitDistrict
        ? villagesRef.current.find((v) => v.id === hitDistrict.villageId) ?? null
        : runtimeRef.current?.pickVillageAt(event.clientX, event.clientY) ?? null;
      if (hitVillage) {
        const actor = actorsRef.current.find(
          (a) => a.role === "commodore" && a.commodoreId === hitVillage.commodoreId,
        ) ?? null;
        playDistrictSelect();
        setSkyHoverTarget(null);
        openSkyQuickMenu({
          districtId: hitDistrict?.id ?? "",
          commodoreId: hitVillage.commodoreId,
          actorId: actor?.id ?? `commodore:${hitVillage.commodoreId}`,
          x: localX,
          y: localY,
        });
      } else if (snap.skyQuickMenu) {
        closeSkyQuickMenu();
      }
      return;
    }
    if (hitDistrict) {
      playDistrictSelect();
      openDistrictContextMenu(hitDistrict.id, localX, localY);
    } else if (snap.districtContextMenu) {
      closeDistrictContextMenu();
    }
  }, []);

  // 좌측 콘솔 사이드바·목표 헤더에서 사령관/지휘관 클릭 시 더 월드 내부 3D 포커스 + 포물선 점프 착지 후 인사 리액션 + 작전 수첩 열기
  useEffect(() => {
    const req = store.sidebarFocusRequest;
    if (!req || store.lifecycle !== "open") return;
    if ((req.kind === "objective" || req.kind === "commodore") && actorsRef.current.length === 0) return;
    clearSidebarFocusRequest();
    clearPendingDiveArrival();
    const snap = getWorldStoreSnapshot();
    if (snap.standupOpen && req.kind === "commodore" && req.commodoreId) {
      const chatOpenInStandup = snap.interactionMode !== "closed";
      if (chatOpenInStandup) {
        const tNow = getWorldT(deps.commodore.language());
        if (!guardDrawerDraft(rootRef.current, pushToast, tNow)) {
          return;
        }
      }
      playDistrictSelect();
      syncStandupCommodoreTarget(req.commodoreId, {
        openMode: chatOpenInStandup ? "chat" : undefined,
        ensureInFilter: true,
      });
      return;
    }
    selectDistrict(null);
    closeStandup();
    closeDistrictContextMenu();
    closeSkyQuickMenu();
    closeQuestBoard();
    closeWarRoom();
    setInitialPropId(undefined);
    setStampBookOpen(false);
    closeMailbox();
    closeGazette();
    closeAdmiralCustomizer();
    closeRoundtable();
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
    setControlsGuideOpen(false);
    setPondViewOpen(false);
    if (getWorldStoreSnapshot().overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    if (getWorldStoreSnapshot().photoMode) setPhotoMode(false);
    if (getWorldStoreSnapshot().cinemaMode) setCinemaMode(false);
    if (getWorldStoreSnapshot().sittingAtCampfire) setSittingAtCampfire(false);

    if (req.kind === "taskforce" && req.taskforceId) {
      approachRoundtableAndArrive(req.taskforceId);
      return;
    }

    const resolvedCommodoreId = req.commodoreId
      || (req.objectiveId ? deps.resolveObjectiveCommodoreId?.(req.objectiveId) ?? "" : "");
    const resolveObjectiveActor = (): WorldActorSpec | null => {
      if (req.kind === "objective" && req.objectiveId) {
        return (
          actorsRef.current.find(
            (a) => a.role === "commander" && (a.objectiveId === req.objectiveId || a.rootObjectiveId === req.objectiveId),
          )
          ?? (resolvedCommodoreId
            ? actorsRef.current.find((a) => a.role === "commodore" && a.commodoreId === resolvedCommodoreId)
            : undefined)
          ?? actorsRef.current.find((a) => a.objectiveId === req.objectiveId || a.rootObjectiveId === req.objectiveId)
          ?? null
        );
      }
      return actorsRef.current.find((a) => a.role === "commodore" && a.commodoreId === resolvedCommodoreId) ?? null;
    };

    const targetActor = resolveObjectiveActor();
    const targetVillage = resolvedCommodoreId
      ? villagesRef.current.find((v) => v.commodoreId === resolvedCommodoreId) ?? null
      : null;

    const rt = runtimeRef.current;
    const tNow = getWorldT(deps.commodore.language());
    if (req.kind === "objective" && req.objectiveId) {
      deps.ensureObjectiveTimeline(req.objectiveId);
    }
    if (targetActor) {
      if (targetActor.role === "commodore" && targetActor.commodoreId) {
        deps.ensureCommodoreTranscript(targetActor.commodoreId);
      } else {
        const timelineId = targetActor.rootObjectiveId ?? targetActor.objectiveId ?? null;
        if (timelineId) deps.ensureObjectiveTimeline(timelineId);
      }
    }
    const triggerArrivalReaction = () => {
      if (!targetActor) return;
      const liveRt = runtimeRef.current;
      if (liveRt) {
        liveRt.playEmote(targetActor.id, req.kind === "objective" ? "cheer" : "greet");
        const greeting = req.kind === "objective"
          ? tNow("theWorld.sidebarFocus.greetingObjective")
          : targetActor.state === "error"
            ? tNow("theWorld.sidebarFocus.greetingError")
            : targetActor.needsAttention
              ? tNow("theWorld.sidebarFocus.greetingAttention")
              : targetActor.state === "running"
                ? tNow("theWorld.sidebarFocus.greetingWorking")
                : tNow("theWorld.sidebarFocus.greetingIdle");
        liveRt.pushSpeech(targetActor.id, greeting);
      }
    };
    const openArrivalDrawer = () => {
      const liveActor = resolveObjectiveActor() ?? targetActor;
      if (!liveActor) return;
      if (req.kind === "objective" && req.objectiveId) {
        openActorPanel(liveActor.id, "goals", req.objectiveId);
      } else {
        openActorDialogue(liveActor.id);
      }
    };

    if (rt && targetActor) {
      const startedDive = rt.approachActor(targetActor.id, { animate: true });
      if (startedDive) {
        closeActorInteraction();
        playWarp();
        const token = diveArrivalTokenRef.current + 1;
        diveArrivalTokenRef.current = token;
        pendingDiveArrivalRef.current = {
          token,
          onImpact: () => {
            playDistrictSelect();
            triggerArrivalReaction();
          },
          onOpenDrawer: () => {
            openArrivalDrawer();
          },
        };
      } else {
        playDistrictSelect();
        triggerArrivalReaction();
        openArrivalDrawer();
      }
    } else if (rt && targetVillage) {
      closeActorInteraction();
      const wasFlying = getWorldStoreSnapshot().overviewMode;
      const tNow = getWorldT(deps.commodore.language());
      const originLabel = wasFlying
        ? takeoffOriginLabelRef.current
        : resolveWorldPlaceLabel(playerWorldPosRef.current.x, playerWorldPosRef.current.z, villagesRef.current, tNow);
      const travelDist = Math.hypot(
        targetVillage.x - playerWorldPosRef.current.x,
        targetVillage.z - playerWorldPosRef.current.z,
      );
      const startedDive = rt.teleportToVillage(targetVillage);
      if (startedDive) {
        showTravelingFlightNav({ originLabel, destinationLabel: targetVillage.label, fromSky: wasFlying });
      } else if (wasFlying || travelDist > 3.5) {
        showLandedFlightNav({ originLabel, destinationLabel: targetVillage.label, fromSky: wasFlying });
      }
      playWarp();
    } else if (targetActor) {
      playDistrictSelect();
      triggerArrivalReaction();
      openArrivalDrawer();
    }
  }, [approachRoundtableAndArrive, clearPendingDiveArrival, deps, pushToast, showLandedFlightNav, showTravelingFlightNav, snapshot.actors.length, store.lifecycle, store.sidebarFocusRequest, syncStandupCommodoreTarget]);

  // 캔버스 클릭 & 구역/제독 호버 피킹 (드래그 회전과 구분)
  const handleCanvasPointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    pointerDownRef.current = { x: e.clientX, y: e.clientY };
    if (getWorldStoreSnapshot().overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
    }
  }, []);

  const syncHoveredActor = useCallback((nextActorId: string | null) => {
    if (hoveredActorIdRef.current === nextActorId) return;
    hoveredActorIdRef.current = nextActorId;
    runtimeRef.current?.setHoveredActor(nextActorId);
    setActorHovered(nextActorId !== null);
  }, []);

  const syncPlayerHover = useCallback((nextHovered: boolean) => {
    if (playerHoveredRef.current === nextHovered) return;
    playerHoveredRef.current = nextHovered;
    runtimeRef.current?.setPlayerHovered(nextHovered);
    setPlayerHovered(nextHovered);
  }, []);

  const handleCanvasPointerMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointerDownRef.current !== null) return;
    const snap = getWorldStoreSnapshot();
    if (
      snap.lifecycle !== "open"
      || snap.interactionMode !== "closed"
      || snap.questBoardOpen
      || snap.mailboxOpen
      || snap.warRoomOpen
      || snap.admiralCustomizerOpen
      || snap.gazetteOpen
      || snap.stampBookOpen
      || snap.roundtableOpen
      || routineBoardOpenRef.current
      || snap.cinemaMode
      || snap.photoMode
      || snap.emoteWheelOpen
      || controlsGuideOpenRef.current
    ) {
      if (snap.hoveredDistrictId !== null) setHoveredDistrict(null);
      if (hoveredTrophyVillageIdRef.current !== null) setHoveredTrophyVillageId(null);
      syncHoveredActor(null);
      syncPlayerHover(false);
      if (skyHoverTargetRef.current !== null) setSkyHoverTarget(null);
      flightPickRef.current = null;
      runtimeRef.current?.setLandingPreview(null);
      return;
    }
    // 하늘 비행(`overviewMode`) 중 공중 호버 스캔 카드 & 3D 유성 착지 예고 링 갱신 (#11)
    if (snap.overviewMode) {
      if (snap.hoveredDistrictId !== null) setHoveredDistrict(null);
      syncHoveredActor(null);
      syncPlayerHover(false);
      if (snap.skyQuickMenu) {
        if (skyHoverTargetRef.current !== null) setSkyHoverTarget(null);
        flightPickRef.current = null;
        runtimeRef.current?.setLandingPreview(null);
        return;
      }
      // 클릭 직전 같은 좌표로 오는 이동 이벤트는 화면에 보이는 착지점을 그대로 둔다.
      const last = flightPickRef.current;
      if (last && last.x === e.clientX && last.y === e.clientY) return;
      flightPickRef.current = { x: e.clientX, y: e.clientY };
      return;
    }

    if (skyHoverTargetRef.current !== null) setSkyHoverTarget(null);

    const now = performance.now();
    if (now - lastHoverPickRef.current < HOVER_PICK_THROTTLE_MS) return;
    lastHoverPickRef.current = now;

    // 캐릭터 3D 호버 판정 (공유 SDF 외곽 아웃라인 · 커서 피드백, NPC 우선 → 제독 → 구역)
    const hitActorId = runtimeRef.current?.pickActorAt(e.clientX, e.clientY) ?? null;
    syncHoveredActor(hitActorId);

    // 제독 3D 캐릭터 호버 판정 (이름표 기본 숨김 → 호버 시 노출, 스테이지 로컬 좌표 기준)
    const pt = labelsOverlayRef.current?.getLastPlayerScreenPoint();
    const rootRect = rootRef.current?.getBoundingClientRect();
    const pointerLocalX = rootRect ? e.clientX - rootRect.left : e.clientX;
    const pointerLocalY = rootRect ? e.clientY - rootRect.top : e.clientY;
    const nearPlayer = Boolean(
      hitActorId === null
      && pt?.visible
      && !Number.isNaN(pt.x)
      && Math.hypot(pointerLocalX - pt.x, pointerLocalY - (pt.y + 34)) <= PLAYER_HOVER_RADIUS_PX,
    );
    syncPlayerHover(nearPlayer);

    if (hitActorId !== null || nearPlayer) {
      if (snap.hoveredDistrictId !== null) setHoveredDistrict(null);
      if (hoveredTrophyVillageIdRef.current !== null) setHoveredTrophyVillageId(null);
      return;
    }

    const hitTrophy = runtimeRef.current?.pickTrophyStatueAt(e.clientX, e.clientY) ?? null;
    const nextTrophyId = hitTrophy?.id ?? null;
    if (nextTrophyId !== hoveredTrophyVillageIdRef.current) {
      if (nextTrophyId !== null) playDistrictHover();
      hoveredTrophyVillageIdRef.current = nextTrophyId;
      setHoveredTrophyVillageId(nextTrophyId);
    }
    if (hitTrophy !== null) {
      if (snap.hoveredDistrictId !== null) setHoveredDistrict(null);
      return;
    }

    const hit = runtimeRef.current?.pickDistrictAt(e.clientX, e.clientY) ?? null;
    const nextId = hit?.id ?? null;
    if (nextId !== snap.hoveredDistrictId) {
      if (nextId !== null) playDistrictHover();
      setHoveredDistrict(nextId);
    }
  }, [syncHoveredActor, syncPlayerHover]);

  const handleCanvasPointerLeave = useCallback(() => {
    flightPickRef.current = null;
    if (getWorldStoreSnapshot().hoveredDistrictId !== null) {
      setHoveredDistrict(null);
    }
    if (hoveredTrophyVillageIdRef.current !== null) {
      hoveredTrophyVillageIdRef.current = null;
      setHoveredTrophyVillageId(null);
    }
    syncHoveredActor(null);
    syncPlayerHover(false);
    if (skyHoverTargetRef.current !== null) {
      setSkyHoverTarget(null);
    }
    runtimeRef.current?.setLandingPreview(null);
  }, [syncHoveredActor, syncPlayerHover]);

  const handleCanvasPointerUp = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const start = pointerDownRef.current;
    pointerDownRef.current = null;
    const hover = flightPickRef.current;
    flightPickRef.current = null;
    const snap = getWorldStoreSnapshot();
    if (!start || snap.lifecycle !== "open") return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 6) return;

    if (snap.chatActive) {
      deactivateChat();
    }

    if (
      snap.admiralCustomizerOpen
      || snap.gazetteOpen
      || snap.stampBookOpen
      || snap.mailboxOpen
      || snap.roundtableOpen
      || routineBoardOpenRef.current
      || snap.cinemaMode
      || pondViewOpenRef.current
    ) {
      return;
    }

    // 낚시 중 캔버스 클릭: 입질(`bite`)이면 즉시 릴 감기, 대기/포획 중에는 구역·액터 피킹 차단
    if (snap.fishingPhase === "bite") {
      handleReelFishing();
      return;
    }
    if (snap.fishingPhase !== "idle") {
      return;
    }

    // 별빛 비행(`overviewMode`) 중 클릭 우선순위:
    // 1. 액터 · 퀘스트 게시판 → 2. 마을/구역 유성 급강하 → 3. 일반 초원 땅 어디든 클릭 유성 착지
    if (snap.overviewMode) {
      if (snap.skyQuickMenu) {
        closeSkyQuickMenu();
        return;
      }
      const hitFlightActorId = runtimeRef.current?.pickActorAt(e.clientX, e.clientY) ?? null;
      if (hitFlightActorId) {
        playMongleChirp();
        openActorRadialMenu(hitFlightActorId);
        return;
      }
      const ship = runtimeRef.current?.pickExpeditionAt(e.clientX, e.clientY);
      if (ship) return openExpedition(ship.owner, ship.id);
      if (runtimeRef.current?.pickNoticeBoardAt(e.clientX, e.clientY)) {
        playDistrictSelect();
        openQuestBoard();
        return;
      }
      const picked = hover?.picked && hover.x === e.clientX && hover.y === e.clientY
        ? hover.picked
        : runtimeRef.current?.pickFlightLandingAt(e.clientX, e.clientY);
      if (picked) {
        const { village, district, landing } = picked;
        const parent = district ? villagesRef.current.find((v) => v.id === district.villageId) : null;
        const destinationLabel = village?.label ?? (district
          ? (parent ? `${parent.label} · ${district.label}` : district.label)
          : resolveWorldPlaceLabel(landing.x, landing.z, villagesRef.current, getWorldT(deps.commodore.language())));
        showTravelingFlightNav({ originLabel: takeoffOriginLabelRef.current, destinationLabel, fromSky: true });
        runtimeRef.current?.diveToPoint(landing);
        setOverviewMode(false);
      }
      return;
    }

    // 아침 점호 중 캔버스 클릭: 기존 runtime.pickActorAt 폴백을 단일 actorId 접점으로 연결 (방사형 메뉴·배경 소품 오동작 차단)
    if (snap.standupOpen) {
      const hitActorId = runtimeRef.current?.pickActorAt(e.clientX, e.clientY) ?? null;
      if (hitActorId) {
        handleSelectStandupActorById(hitActorId);
      }
      return;
    }

    // 클릭 우선순위: 0. 내 캐릭터(단일 제독 활성 시 제독 지휘실) → 1. 캐릭터 → 2. 3D 퀘스트 게시판 → 3. 3D 함대 우체통 → 4. 모닥불 벤치 → 5. 길드 회관(상황실) → 6. Theater 구역 → 7. 빈 땅 해제
    if (admiralLive.enabled && runtimeRef.current?.pickPlayerAt(e.clientX, e.clientY)) {
      playDistrictSelect();
      openAdmiralCommandRoom();
      return;
    }

    const hitActorId = runtimeRef.current?.pickActorAt(e.clientX, e.clientY) ?? null;
    if (hitActorId) {
      playMongleChirp();
      openActorRadialMenu(hitActorId);
      return;
    }

    const ship = runtimeRef.current?.pickExpeditionAt(e.clientX, e.clientY);
    if (ship) return openExpedition(ship.owner, ship.id);
    if (runtimeRef.current?.pickNoticeBoardAt(e.clientX, e.clientY)) {
      playDistrictSelect();
      openQuestBoard();
      return;
    }

    if (supplyEnabledRef.current && runtimeRef.current?.pickSupplyCrateAt(e.clientX, e.clientY)) {
      setSupplyOpen(true);
      return;
    }

    if (runtimeRef.current?.pickMailboxAt(e.clientX, e.clientY)) {
      handleOpenMailbox();
      return;
    }

    if (!snap.overviewMode && runtimeRef.current?.pickCampfireBenchAt(e.clientX, e.clientY)) {
      playDistrictSelect();
      setSittingAtCampfire(!snap.sittingAtCampfire);
      return;
    }

    if (!snap.overviewMode && runtimeRef.current?.pickPondAt(e.clientX, e.clientY)) {
      handleTogglePondView();
      return;
    }

    if (runtimeRef.current?.pickGuildHallAt(e.clientX, e.clientY)) {
      playDistrictSelect();
      setWarRoomInitialTab("overview");
      openWarRoom();
      return;
    }

    if (runtimeRef.current?.pickRoundtableAt(e.clientX, e.clientY)) {
      handleOpenRoundtable();
      return;
    }

    const hitWindmill = runtimeRef.current?.pickWindmillAt(e.clientX, e.clientY) ?? null;
    if (hitWindmill) {
      handleOpenWindmillRoutineBoard(hitWindmill);
      return;
    }

    const hitTrophy = runtimeRef.current?.pickTrophyStatueAt(e.clientX, e.clientY) ?? null;
    if (hitTrophy) {
      handleOpenTrophyStatue(hitTrophy);
      return;
    }

    const hitDistrict = runtimeRef.current?.pickDistrictAt(e.clientX, e.clientY) ?? null;
    if (hitDistrict) {
      playDistrictSelect();
      selectDistrict(hitDistrict.id);
      return;
    }

    if (snap.questBoardOpen) {
      closeQuestBoard();
      return;
    }

    if (snap.interactionMode !== "closed" || snap.selectedDistrictId !== null) {
      closeActorInteraction();
      return;
    }
  }, [deps, openExpedition, handleOpenMailbox, handleOpenRoundtable, handleOpenWindmillRoutineBoard, handleReelFishing, handleSelectStandupActorById, handleTogglePondView, pushToast, showTravelingFlightNav]);

  // 모달 & HUD & 미니맵 콜백 (React.memo 안정성 유지)
  const handleCloseQuestBoard = useCallback(() => {
    closeQuestBoard();
  }, []);

  const handleOpenQuestBoardFromSign = useCallback(() => {
    playDistrictSelect();
    openQuestBoard();
  }, []);

  const handleSitAtCampfireFromSign = useCallback(() => {
    playDistrictSelect();
    setSittingAtCampfire(true);
  }, []);

  const handleInteractActorFromLabel = useCallback((actorId: string) => {
    if (getWorldStoreSnapshot().standupOpen && handleSelectStandupActorById(actorId)) {
      return;
    }
    openActorRadialMenu(actorId);
  }, [handleSelectStandupActorById]);

  const handleVisitQuestCommodore = useCallback((actorId: string, objectiveId?: string | null) => {
    closeQuestBoard();
    if (objectiveId) {
      const commanderActor = actorsRef.current.find(
        (a) => a.role === "commander" && (a.objectiveId === objectiveId || a.rootObjectiveId === objectiveId),
      );
      if (commanderActor) {
        approachActorAndArrive(commanderActor.id, {
          openMode: "none",
          greet: "emote",
          impactSound: "select",
        });
        return;
      }
    }
    const commodoreActor = actorsRef.current.find((a) => a.id === actorId);
    const ownerVillage = commodoreActor?.commodoreId
      ? villagesRef.current.find((v) => v.commodoreId === commodoreActor.commodoreId)
      : undefined;
    if (objectiveId && ownerVillage) {
      const snap = getWorldStoreSnapshot();
      if (snap.cinemaMode) setCinemaMode(false);
      if (snap.overviewMode) {
        runtimeRef.current?.setLandingPreview(null);
        setOverviewMode(false);
      }
      closeActorInteraction();
      selectDistrict(null);
      const warpX = ownerVillage.x + Math.cos(ownerVillage.gateAngle) * Math.max(2.0, ownerVillage.radius * 0.45);
      const warpZ = ownerVillage.z + Math.sin(ownerVillage.gateAngle) * Math.max(2.0, ownerVillage.radius * 0.45);
      requestWorldTeleport(warpX, warpZ, { lookAtX: ownerVillage.x, lookAtZ: ownerVillage.z });
      return;
    }
    approachActorAndArrive(actorId, {
      openMode: "none",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  const handleWarpToVillage = useCallback((village: WorldVillageSpec) => {
    preferredInteractRef.current = null;
    clearPendingDiveArrival();
    dismissFishCatch();
    setPondViewOpen(false);
    closeActorInteraction();
    selectDistrict(null);
    const wasFlying = getWorldStoreSnapshot().overviewMode;
    const tNow = getWorldT(deps.commodore.language());
    const originLabel = wasFlying
      ? takeoffOriginLabelRef.current
      : resolveWorldPlaceLabel(playerWorldPosRef.current.x, playerWorldPosRef.current.z, villagesRef.current, tNow);
    pendingFlightNavRef.current = { originLabel, destinationLabel: village.label, fromSky: wasFlying };
    if (wasFlying) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    requestWorldTeleport(village.x, village.z);
  }, [clearPendingDiveArrival, deps, dismissFishCatch]);

  const handleVillageSignClick = useCallback((village: WorldVillageSpec) => {
    if (suppressVillageClickRef.current) return;
    handleWarpToVillage(village);
  }, [handleWarpToVillage]);

  const handleToggleFlight = useCallback(() => {
    dismissFishCatch();
    setPondViewOpen(false);
    const next = !getWorldStoreSnapshot().overviewMode;
    playOverviewToggle(next);
    toggleOverviewMode();
  }, [dismissFishCatch]);

  const handleWarpFromMailbox = useCallback((village: WorldVillageSpec) => {
    closeMailbox();
    handleWarpToVillage(village);
  }, [handleWarpToVillage]);

  const handleTalkFromMailbox = useCallback((actorId: string) => {
    closeMailbox();
    handleOpenUrgentActor(actorId, { returnStack: [{ kind: "mailbox" }] });
  }, [handleOpenUrgentActor]);

  const handleDeployOperationFlag = useCallback((input: WorldOperationFlagDeployInput) => {
    setOperationFlag({
      ...input,
      id: `opflag:${Date.now()}`,
      createdAt: Date.now(),
    });
    const tNow = getWorldT(deps.commodore.language());
    const actor = actorsRef.current.find(
      (a) => a.role === "commodore" && a.commodoreId === input.commodoreId,
    );
    if (actor && input.directive.trim().length > 0) {
      pushActorSpeech(
        actor.id,
        tNow("theWorld.opFlag.headingOutSpeech", { directive: input.directive.slice(0, 24) }),
      );
    }
    pushCelebrationToast(
      tNow("theWorld.opFlag.deployedToast", { label: input.label, name: input.commodoreName }),
    );
    if (input.commodoreId && input.directive.trim().length > 0) {
      void deps.sendMessageToCommodore(input.commodoreId, input.directive.trim()).then(
        (res) => {
          if (!res.ok) {
            const tErr = getWorldT(deps.commodore.language());
            pushToast(tErr("theWorld.opFlag.sendFailedToast", { reason: res.error ?? "unknown" }));
          }
        },
        (err: unknown) => {
          const tErr = getWorldT(deps.commodore.language());
          const reason = err instanceof Error ? err.message : "unknown";
          pushToast(tErr("theWorld.opFlag.sendFailedToast", { reason }));
        },
      );
    }
  }, [deps, pushCelebrationToast, pushToast]);

  const handleClearOperationFlag = useCallback(() => {
    if (!getWorldStoreSnapshot().operationFlag) return;
    setOperationFlag(null);
  }, []);

  const handleJumpToOperationFlag = useCallback((flag: WorldOperationFlag) => {
    clearPendingDiveArrival();
    dismissFishCatch();
    setPondViewOpen(false);
    closeActorInteraction();
    selectDistrict(null);
    const wasFlying = getWorldStoreSnapshot().overviewMode;
    if (wasFlying) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    const found = flag.districtId
      ? findDistrictInVillages(villagesRef.current, flag.districtId)
      : null;
    const rt = runtimeRef.current;
    if (rt) {
      const startedDive = rt.teleport(flag.x, flag.z);
      if (startedDive) {
        playWarp();
        if (found) {
          const token = diveArrivalTokenRef.current + 1;
          diveArrivalTokenRef.current = token;
          pendingDiveArrivalRef.current = {
            token,
            onImpact: () => {
              playDistrictSelect();
            },
            onOpenDrawer: () => {
              selectDistrict(found.district.id);
            },
          };
        }
        return;
      }
      if (found) {
        selectDistrict(found.district.id);
      }
      return;
    }
    playWarp();
    requestWorldTeleport(flag.x, flag.z);
    if (found) {
      selectDistrict(found.district.id);
    }
  }, [clearPendingDiveArrival, dismissFishCatch]);

  const handleChatOperationFlag = useCallback((flag: WorldOperationFlag) => {
    const actor = actorsRef.current.find(
      (a) => a.role === "commodore" && a.commodoreId === flag.commodoreId,
    );
    approachActorAndArrive(actor?.id ?? `commodore:${flag.commodoreId}`, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  const handleCloseDistrict = useCallback(() => {
    selectDistrict(null);
  }, []);

  const handleRefreshMetrics = useCallback(() => {
    void deps.ensureTheaterMetrics({ refresh: true });
  }, [deps]);

  const handleMentionCommodore = useCallback((actorId: string, districtLabel?: string) => {
    if (districtLabel) {
      const tNow = getWorldT(deps.commodore.language());
      requestChatMention(actorId, tNow("theWorld.quickDispatch.prefillOrder", { district: districtLabel }));
      return;
    }
    requestChatMention(actorId);
  }, [deps]);

  const handleInspectDistrictGit = useCallback((actorId: string, district: WorldDistrictSpec) => {
    const git = district.git;
    if (!git || git.state !== "git") return;
    const tNow = getWorldT(deps.commodore.language());
    const branchLabel = git.detached
      ? (git.branch ? `HEAD · ${git.branch}` : "HEAD")
      : (git.branch ?? "HEAD");
    const prompt = git.dirtyCount > 0
      ? tNow("theWorld.district.gitInspectPromptDirty", {
          district: district.label,
          branch: branchLabel,
          count: git.dirtyCount,
        })
      : tNow("theWorld.district.gitInspectPromptClean", {
          district: district.label,
          branch: branchLabel,
        });
    requestChatMention(actorId, prompt, { appendDraft: true });
  }, [deps]);

  const handleSelectDistrictFromInspector = useCallback((district: WorldDistrictSpec) => {
    selectDistrict(district.id);
  }, []);

  const handleTeleportToDistrict = useCallback((x: number, z: number, _label: string) => {
    selectDistrict(null);
    requestWorldTeleport(x, z);
  }, []);

  const handleOpenDistrictDialogue = useCallback((actorId: string, askId?: string | null) => {
    if (askId) {
      const targetActor = actorsRef.current.find((candidate) => candidate.id === actorId);
      const commodoreId = targetActor?.commodoreId
        ?? (actorId.startsWith("commodore:") ? actorId.slice("commodore:".length) : null);
      if (commodoreId) {
        deps.focusCommodoreAsk?.(commodoreId, askId);
      }
    } else {
      deps.clearCommodoreAskFocus?.();
    }
    approachActorAndArrive(actorId, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
      closeModals: true,
    });
  }, [approachActorAndArrive, deps]);

  const captureDetailReturnScroll = useCallback((openerKey?: string | null): {
    readonly scrollTop?: number | undefined;
    readonly scrollContainerSelector?: string | undefined;
  } => {
    const root = rootRef.current;
    if (!root || !openerKey) return {};
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(openerKey)
      : openerKey.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    const openerEl = root.querySelector<HTMLElement>(`[data-world-detail-opener="${escaped}"]`);
    let cursor: HTMLElement | null = openerEl?.parentElement ?? null;
    while (cursor && cursor !== root) {
      if (cursor.scrollHeight > cursor.clientHeight + 1) {
        const scrollContainerSelector = cursor.classList.contains("the-world-qb-body")
          ? ".the-world-qb-body"
          : cursor.classList.contains("the-world-mailbox-body")
            ? ".the-world-mailbox-body"
            : cursor.classList.contains("the-world-panel-body")
              ? ".the-world-panel-body"
              : undefined;
        return {
          scrollTop: cursor.scrollTop,
          ...(scrollContainerSelector ? { scrollContainerSelector } : {}),
        };
      }
      cursor = cursor.parentElement;
    }
    return {};
  }, []);

  const handleOpenDistrictOwnerInbox = useCallback<WorldSurfaceCommodoreInboxHandler>((request) => {
    playDistrictSelect();
    const capturedScroll = captureDetailReturnScroll(request.openerKey);
    const onReturn = () => {
      if (request.openerKey || request.fallbackSelector) {
        setPendingDetailReturnFocus({
          openerKey: request.openerKey ?? "",
          fallbackSelector: request.fallbackSelector,
          ...capturedScroll,
        });
      }
      enterTheWorld({ reducedMotion: deps.isReducedMotion() });
    };
    if (deps.openCommodoreInboxInConsole) {
      deps.openCommodoreInboxInConsole({
        commodoreId: request.commodoreId,
        pageId: request.pageId,
        onReturn,
      });
      return;
    }
    deps.openCommodoreInConsole(request.commodoreId, request.pageId === "settings" ? { tab: "settings" } : undefined);
    suspendTheWorld();
  }, [captureDetailReturnScroll, deps]);

  const handleFocusDistrictCommodore = useCallback((actorId: string) => {
    approachActorAndArrive(actorId, {
      openMode: "radial",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  const handleOpenDistrictObjective = useCallback((commodoreActorId: string, objectiveId: string) => {
    // 퀘스트 게시판·구역 인스펙터에서 목표 상세를 열 때 대상 사령관 앞 광장으로 포물선 이동 후 패널을 연다.
    approachActorAndArrive(commodoreActorId, {
      openMode: "goals",
      objectiveId,
      greet: "emote",
      impactSound: "select",
      closeModals: true,
    });
  }, [approachActorAndArrive]);

  const handleOpenConsoleObjectiveDetail = useCallback<WorldSurfaceObjectiveDetailHandler>((request) => {
    playDistrictSelect();
    const shouldReturn = request.returnToWorld !== false;
    const capturedScroll = shouldReturn ? captureDetailReturnScroll(request.openerKey) : {};
    if (shouldReturn && request.questBoardContext) {
      preserveQuestBoardReturnContext(request.questBoardContext);
    }
    const onReturn = shouldReturn
      ? () => {
        if (request.openerKey || request.fallbackSelector) {
          setPendingDetailReturnFocus({
            openerKey: request.openerKey ?? "",
            fallbackSelector: request.fallbackSelector,
            ...capturedScroll,
          });
        }
        enterTheWorld({ reducedMotion: deps.isReducedMotion() });
      }
      : undefined;
    if (deps.openObjectiveDetailInConsole) {
      deps.openObjectiveDetailInConsole({
        objectiveId: request.objectiveId,
        commodoreId: request.commodoreId,
        section: request.section,
        intent: request.intent,
        onReturn,
      });
      return;
    }
    if (request.commodoreId) {
      deps.openObjectiveInConsole(request.commodoreId, request.objectiveId);
      suspendTheWorld();
    }
  }, [captureDetailReturnScroll, deps]);

  const detailReturnFocusRafRef = useRef<number | null>(null);
  useEffect(() => {
    if (store.lifecycle !== "open") {
      if (detailReturnFocusRafRef.current !== null) {
        window.cancelAnimationFrame(detailReturnFocusRafRef.current);
        detailReturnFocusRafRef.current = null;
      }
      return;
    }
    deps.clearObjectiveDetailReturn?.();
    deps.clearCommodoreInboxReturn?.();
    const target = store.pendingDetailReturnFocus;
    if (!target) return;
    consumePendingDetailReturnFocus();
    if (detailReturnFocusRafRef.current !== null) {
      window.cancelAnimationFrame(detailReturnFocusRafRef.current);
      detailReturnFocusRafRef.current = null;
    }
    const applyReturnFocus = (remainingRetries: number) => {
      detailReturnFocusRafRef.current = window.requestAnimationFrame(() => {
        detailReturnFocusRafRef.current = null;
        const root = rootRef.current;
        if (!root) return;
        let focusEl: HTMLElement | null = null;
        if (target.openerKey) {
          const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(target.openerKey)
            : target.openerKey.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
          focusEl = root.querySelector<HTMLElement>(`[data-world-detail-opener="${escaped}"]`);
        }
        if (!focusEl && target.fallbackSelector) {
          focusEl = root.querySelector<HTMLElement>(target.fallbackSelector);
        }
        let scroller: HTMLElement | null = null;
        if (target.scrollContainerSelector) {
          scroller = root.querySelector<HTMLElement>(target.scrollContainerSelector);
        }
        if (!scroller && focusEl) {
          let cursor: HTMLElement | null = focusEl.parentElement;
          while (cursor && cursor !== root) {
            if (cursor.scrollHeight > cursor.clientHeight + 1) {
              scroller = cursor;
              break;
            }
            cursor = cursor.parentElement;
          }
        }
        let scrollRestored = true;
        if (scroller && typeof target.scrollTop === "number" && target.scrollTop > 0) {
          const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          const desired = Math.min(target.scrollTop, maxScrollTop);
          scroller.scrollTop = desired;
          scrollRestored = maxScrollTop > 0 || remainingRetries === 0;
        }
        if (focusEl) {
          let inView = false;
          if (scroller && typeof target.scrollTop === "number" && target.scrollTop > 0) {
            const sr = scroller.getBoundingClientRect();
            const er = focusEl.getBoundingClientRect();
            inView = er.top >= sr.top && er.bottom <= sr.bottom;
          }
          focusEl.focus({ preventScroll: inView });
        }
        if (remainingRetries > 0 && (!focusEl || document.activeElement !== focusEl || !scrollRestored)) {
          applyReturnFocus(remainingRetries - 1);
        }
      });
    };
    applyReturnFocus(3);
  }, [deps, store.lifecycle, store.pendingDetailReturnFocus]);

  useEffect(() => () => {
    if (detailReturnFocusRafRef.current !== null) {
      window.cancelAnimationFrame(detailReturnFocusRafRef.current);
      detailReturnFocusRafRef.current = null;
    }
  }, []);

  const previousInteractionModeRef = useRef(store.interactionMode);
  useEffect(() => {
    const previous = previousInteractionModeRef.current;
    previousInteractionModeRef.current = store.interactionMode;
    if (previous !== "closed" && store.interactionMode === "closed") {
      deps.clearCommodoreAskFocus?.();
    }
  }, [deps, store.interactionMode]);

  useEffect(() => () => {
    if (detailReturnFocusRafRef.current !== null) {
      window.cancelAnimationFrame(detailReturnFocusRafRef.current);
      detailReturnFocusRafRef.current = null;
    }
  }, []);

  const handleOrderDistrictObjective = useCallback(async (
    input: WorldDistrictOrderInput,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }> => {
    const lang = deps.commodore.language();
    const tNow = getWorldT(lang);
    const modeLine = lang === "en"
      ? (input.autoStart
          ? "Create this objective bound to the theater below and start/plan it right away."
          : "Register this objective bound to the theater below (do not start yet).")
      : (input.autoStart
          ? "아래 극장을 지정해 새 목표를 만들고 바로 구상·착수해 줘."
          : "아래 극장을 지정해 새 목표만 등록해 줘(아직 착수하지 말고 대기).");
    const lines = [
      lang === "en"
        ? `[District Quick Order] ${input.districtLabel} (theaterId: ${rawTheaterId(input.theaterId)})`
        : `[구역 빠른 목표 발주] ${input.districtLabel} (theaterId: ${rawTheaterId(input.theaterId)})`,
      lang === "en" ? `Title: ${input.title}` : `제목: ${input.title}`,
      ...(input.brief ? [lang === "en" ? `Brief: ${input.brief}` : `내용: ${input.brief}`] : []),
      modeLine,
    ];
    const result = await deps.sendMessageToCommodore(input.commodoreId, lines.join("\n"));
    if (result.ok) {
      playDistrictSelect();
      pushToast(
        tNow("theWorld.district.orderSentBanner", {
          name: input.commodoreName,
          district: input.districtLabel,
          title: input.title,
        }),
      );
    }
    return result;
  }, [deps, pushToast]);

  const handleSelectWeather = useCallback((mode: WorldWeatherMode) => {
    setWeatherMode(mode);
  }, []);

  const handleSelectTimeMode = useCallback((mode: WorldTimeMode) => {
    setWorldTimeMode(mode);
  }, []);

  const handleTriggerEmote = useCallback((emote: WorldPlayerEmote) => {
    requestPlayerEmote(emote);
  }, []);

  const handlePhotoGroupPose = useCallback(() => {
    runtimeRef.current?.triggerPhotoGroupPose();
  }, []);

  const handlePhotoCapture = useCallback((): string | null => {
    const dataUrl = runtimeRef.current?.captureSnapshotDataUrl() ?? null;
    if (dataUrl) {
      triggerStamp("photo_snap");
    }
    return dataUrl;
  }, [triggerStamp]);

  const handleCloseStampBook = useCallback(() => {
    setInitialPropId(undefined);
    setStampBookOpen(false);
    setStampBookInitialTab("stamps");
  }, []);

  const openWorkshop = useCallback((propId: string) => {
    setSupplyOpen(false);
    setInitialPropId(propId);
    setStampBookInitialTab("workshop");
    setStampBookOpen(true);
  }, []);

  const handleOpenFishBook = useCallback(() => {
    clearLastFishCatch();
    setStampBookInitialTab("fish");
    setStampBookOpen(true);
    playDistrictSelect();
  }, []);

  const handleOpenCodexFromPond = useCallback(() => {
    setPondViewOpen(false);
    handleOpenFishBook();
  }, [handleOpenFishBook]);

  const handleOpenStampBookFromCustomizer = useCallback((page: WorldStampBookTab = "stamps", propId?: string) => {
    closeAdmiralCustomizer();
    setInitialPropId(propId);
    setStampBookInitialTab(page);
    setStampBookOpen(true);
  }, []);

  const handlePhotoExit = useCallback(() => {
    clearPhotoSnapshotPreview();
    setPhotoMode(false);
  }, []);

  const handleCloseEmoteWheel = useCallback(() => {
    setEmoteWheelOpen(false);
  }, []);

  const handleSelectAdmiralEmote = useCallback((kind: WorldAdmiralEmoteKind) => {
    runtimeRef.current?.triggerAdmiralEmote(kind);
    if (kind === "sit") {
      setSittingAtCampfire(true);
    }
  }, []);

  const handleCloseSkyQuickMenu = useCallback(() => {
    closeSkyQuickMenu();
  }, []);

  const handleSkyAnswerAsk = useCallback((actorId: string) => {
    closeSkyQuickMenu();
    approachActorAndArrive(actorId, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  const handleSkyDiveToTarget = useCallback((x: number, z: number, label: string) => {
    const tNow = getWorldT(deps.commodore.language());
    const destinationLabel = label.trim() || resolveWorldPlaceLabel(x, z, villagesRef.current, tNow);
    pendingFlightNavRef.current = {
      originLabel: takeoffOriginLabelRef.current,
      destinationLabel,
      fromSky: true,
    };
    if (getWorldStoreSnapshot().overviewMode) {
      runtimeRef.current?.setLandingPreview(null);
      setOverviewMode(false);
    }
    requestWorldTeleport(x, z);
  }, [deps]);

  const handleSkyOpenNotebook = useCallback((actorId: string) => {
    closeSkyQuickMenu();
    approachActorAndArrive(actorId, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  const companionActors = useMemo<readonly WorldActorSpec[]>(() => {
    if (store.companionActorIds.length === 0) return [];
    const byId = new Map(snapshot.actors.map((a) => [a.id, a]));
    const list: WorldActorSpec[] = [];
    for (const id of store.companionActorIds) {
      const found = byId.get(id);
      if (found) list.push(found);
    }
    return list;
  }, [snapshot.actors, store.companionActorIds]);

  const otherCommodores = useMemo<readonly { readonly actor: WorldActorSpec; readonly busy: boolean }[]>(() => {
    const activeIds = new Set(store.companionActorIds);
    const items: { readonly actor: WorldActorSpec; readonly busy: boolean }[] = [];
    for (const actor of snapshot.actors) {
      if (actor.role !== "commodore" || !actor.commodoreId) continue;
      if (activeIds.has(actor.id)) continue;
      const busy = !!actor.onDuty || actor.state === "running" || actor.needsAttention;
      items.push({ actor, busy });
    }
    items.sort((a, b) => Number(a.busy) - Number(b.busy));
    return items;
  }, [snapshot.actors, store.companionActorIds]);

  const idleAvailableCommodores = useMemo<readonly WorldActorSpec[]>(
    () => otherCommodores.filter((entry) => !entry.busy).map((entry) => entry.actor),
    [otherCommodores],
  );

  // 편대 로스터 팝오버 자동 닫힘(동행 0명·모드 전환·바깥 클릭·Esc)
  useEffect(() => {
    if (companionActors.length === 0 || store.photoMode || store.cinemaMode || store.overviewMode) {
      setCompanionRosterOpen(false);
    }
  }, [companionActors.length, store.cinemaMode, store.overviewMode, store.photoMode]);

  usePopupDismiss({
    open: companionRosterOpen,
    surfaceRef: companionShellRef,
    outsidePolicy: "topmost",
    onDismiss: () => setCompanionRosterOpen(false),
  });

  const handleEndCompanionWalk = useCallback(() => {
    setCompanionRosterOpen(false);
    clearCompanionActorIds();
    playDistrictSelect();
  }, []);

  const handleRemoveSingleCompanion = useCallback((actor: WorldActorSpec) => {
    removeCompanionActorId(actor.id);
    playDistrictSelect();
  }, []);

  const handleJoinSingleCompanion = useCallback((actor: WorldActorSpec) => {
    addCompanionActorId(actor.id);
    playCompanionCall();
  }, []);

  const handleRecruitAllCompanions = useCallback(() => {
    if (idleAvailableCommodores.length === 0) return;
    for (const actor of idleAvailableCommodores) {
      addCompanionActorId(actor.id);
    }
    playCompanionCall();
  }, [idleAvailableCommodores]);

  const selectedActor = useMemo(
    () => (store.selectedActorId ? snapshot.actors.find((a) => a.id === store.selectedActorId) ?? null : null),
    [snapshot.actors, store.selectedActorId],
  );
  const selectedAnchorLabel = store.interactionMode === "radial" && selectedActor
    ? (runtimeRef.current?.getActorScreenAnchor(selectedActor.id) ?? null)
    : null;

  const districtCommodoreActor = useMemo(
    () => (selectedDistrict
      ? snapshot.actors.find((a) => a.role === "commodore" && a.commodoreId === selectedDistrict.commodoreId) ?? null
      : null),
    [selectedDistrict, snapshot.actors],
  );

  const theaterAggregation = useMemo(
    () => aggregateWorldTheaters(snapshot.villages),
    [snapshot.villages],
  );

  const selectedSharedTheater = useMemo<WorldUniqueTheaterEntry | null>(() => {
    if (!selectedDistrict) return null;
    const key = selectedDistrict.theaterId || selectedDistrict.id;
    const entry = theaterAggregation.theaterById.get(key) ?? null;
    return entry && entry.isShared ? entry : null;
  }, [selectedDistrict, theaterAggregation]);

  const activeSharedArcTheater = useMemo<WorldUniqueTheaterEntry | null>(() => {
    if (!store.sharedTheaterArcId) return null;
    const entry = theaterAggregation.theaterById.get(store.sharedTheaterArcId) ?? null;
    return entry && entry.isShared ? entry : null;
  }, [store.sharedTheaterArcId, theaterAggregation]);

  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    if (!activeSharedArcTheater || activeSharedArcTheater.owners.length < 2) {
      rt.setSharedTheaterArcs([], []);
      return;
    }
    const owners = activeSharedArcTheater.owners;
    const accentHex = TONE_ARCH_HEX[activeSharedArcTheater.tone] ?? 0x60a5fa;
    const nodes = owners.map((owner) => ({
      x: owner.district.x,
      z: owner.district.z,
      colorHex: TONE_ARCH_HEX[owner.villageTone] ?? accentHex,
    }));
    const arcs: { fromX: number; fromZ: number; toX: number; toZ: number; colorHex: number }[] = [];
    if (owners.length <= 3) {
      for (let i = 0; i < owners.length; i += 1) {
        for (let j = i + 1; j < owners.length; j += 1) {
          const a = owners[i]!;
          const b = owners[j]!;
          arcs.push({
            fromX: a.district.x,
            fromZ: a.district.z,
            toX: b.district.x,
            toZ: b.district.z,
            colorHex: accentHex,
          });
        }
      }
    } else {
      let cx = 0;
      let cz = 0;
      for (const o of owners) {
        cx += o.district.x;
        cz += o.district.z;
      }
      cx /= owners.length;
      cz /= owners.length;
      const ordered = [...owners].sort(
        (a, b) => Math.atan2(a.district.z - cz, a.district.x - cx) - Math.atan2(b.district.z - cz, b.district.x - cx),
      );
      for (let i = 0; i < ordered.length; i += 1) {
        const a = ordered[i]!;
        const b = ordered[(i + 1) % ordered.length]!;
        arcs.push({
          fromX: a.district.x,
          fromZ: a.district.z,
          toX: b.district.x,
          toZ: b.district.z,
          colorHex: accentHex,
        });
      }
    }
    rt.setSharedTheaterArcs(arcs, nodes);
  }, [activeSharedArcTheater, runtimeRetryNonce]);

  const handleToggleSharedArc = useCallback((theaterId: string) => {
    toggleSharedTheaterArcId(theaterId);
  }, []);

  const handleClearSharedArc = useCallback(() => {
    setSharedTheaterArcId(null);
  }, []);

  const handleOpenCoOwnerRoundtable = useCallback((sharedTheater: WorldUniqueTheaterEntry) => {
    if (!deps.openCreateTaskforce) return;
    const tNow = getWorldT(deps.commodore.language());
    const memberIds = sharedTheater.owners.map((owner) => owner.commodoreId);
    if (memberIds.length < 2) return;
    const memberGroups = aggregateWorldTheaters(snapshot.villages).sharedTheaters.map((shared) => ({
      id: shared.theaterId,
      label: shared.label,
      memberIds: shared.owners.map((owner) => owner.commodoreId),
    }));
    selectDistrict(null);
    deps.openCreateTaskforce({
      preselectedMembers: memberIds,
      initialName: tNow("theWorld.district.sharedRoundtableDefaultName", { name: sharedTheater.label }),
      initialTopic: tNow("theWorld.district.sharedRoundtableDefaultTopic", { name: sharedTheater.label }),
      ...(memberGroups.length > 0
        ? {
            memberGroups,
            memberGroupsLabel: tNow("theWorld.district.sharedGroupLabel"),
          }
        : {}),
      onCreated: (createdId) => {
        approachRoundtableAndArrive(createdId);
      },
    });
  }, [approachRoundtableAndArrive, deps, snapshot.villages]);

  const handleOpenCoOwnerRoundtableFromWarRoom = useCallback((sharedTheater: WorldUniqueTheaterEntry) => {
    closeWarRoom();
    handleOpenCoOwnerRoundtable(sharedTheater);
  }, [handleOpenCoOwnerRoundtable]);

  const districtLinkedObjectives = useMemo<readonly WorldDistrictLinkedObjective[]>(() => {
    if (!selectedDistrict || selectedDistrict.linkedObjectiveIds.length === 0) return [];
    return readDistrictObjectives(selectedDistrict, deps, objectiveSnapshots);
  }, [deps, objectiveSnapshots, selectedDistrict]);

  const sharedDistrictLinkedObjectives = useMemo<readonly WorldDistrictLinkedObjective[]>(() => {
    if (!selectedSharedTheater || selectedSharedTheater.linkedObjectives.length === 0) return [];
    return readDistrictObjectives(selectedSharedTheater, deps, objectiveSnapshots);
  }, [deps, objectiveSnapshots, selectedSharedTheater]);

  const locale = deps.commodore.language();
  const t = getWorldT(locale);

  // 발견·채집 지점에 착지할 때는 충돌만 보정한다.
  const handleFollowClue = useCallback((x: number, z: number, label: string) => {
    handleWarpTo(x, z, label, { exactLanding: true });
  }, [handleWarpTo]);

  const handleWarpToPlaza = useCallback(() => {
    handleWarpTo(PLAZA.warp.x, PLAZA.warp.z, t("theWorld.projection.plazaLabel"));
  }, [handleWarpTo, t]);

  const handleWarpToRegion = useCallback((region: WorldRegionSite) => {
    handleWarpTo(region.entrance.x, region.entrance.z, t(`theWorld.region.${region.id}`), { lookAtX: region.x, lookAtZ: region.z });
  }, [handleWarpTo, t]);

  const contextMenuDistrict = useMemo(
    () => findDistrictInVillages(snapshot.villages, store.districtContextMenu?.districtId ?? null)?.district ?? null,
    [snapshot.villages, store.districtContextMenu],
  );

  const handleCloseDistrictContextMenu = useCallback(() => {
    closeDistrictContextMenu();
  }, []);

  const handlePlantFlagAndOrder = useCallback((district: WorldDistrictSpec) => {
    const tNow = getWorldT(deps.commodore.language());
    const village = villagesRef.current.find((v) => v.commodoreId === district.commodoreId);
    setOperationFlag({
      id: `opflag:${Date.now()}`,
      createdAt: Date.now(),
      villageId: village?.id ?? `village:${district.commodoreId}`,
      districtId: district.id,
      commodoreId: district.commodoreId,
      commodoreName: district.commodoreName,
      label: district.label,
      directive: "",
      x: district.x,
      z: district.z,
    });
    playFlagPlant();
    const prefill = tNow("theWorld.quickDispatch.prefillOrder", { district: district.label });
    requestChatMention(`commodore:${district.commodoreId}`, prefill);
  }, [deps]);

  const handleSwitchPanelActor = useCallback((nextActor: WorldActorSpec, nextMode: WorldActorPanelMode) => {
    if (getWorldStoreSnapshot().standupOpen) {
      if (nextActor.role === "commodore" && nextActor.commodoreId) {
        syncStandupCommodoreTarget(nextActor.commodoreId, {
          openMode: nextMode,
          ensureInFilter: true,
        });
        return;
      }
      const timelineId = nextActor.rootObjectiveId ?? nextActor.objectiveId ?? null;
      if (timelineId) deps.ensureObjectiveTimeline(timelineId);
      openActorPanel(nextActor.id, nextMode, null, { preserveStandup: true });
      return;
    }
    approachActorAndArrive(nextActor.id, {
      openMode: nextMode,
      greet: "emote",
      impactSound: "select",
      syncConsoleCommodore: true,
    });
  }, [approachActorAndArrive, deps, syncStandupCommodoreTarget]);

  const handleSelectVillageBiome = useCallback((commodoreId: string, biome: WorldVillageBiome) => {
    setVillageBiome(commodoreId, biome);
  }, []);

  const handleInspectFromQuickMenu = useCallback((districtId: string) => {
    playDistrictSelect();
    selectDistrict(districtId);
  }, []);

  const handleOpenGoalsFromQuickMenu = useCallback((commodoreActorId: string) => {
    approachActorAndArrive(commodoreActorId, {
      openMode: "goals",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  const handleTestLevelUp = useCallback(() => {
    const tNow = getWorldT(deps.commodore.language());
    const pose = lastPlayerPoseRef.current;
    const px = Number.isNaN(pose.x) ? 0 : pose.x;
    const pz = Number.isNaN(pose.z) ? 1.5 : pose.z;

    let target: WorldDistrictSpec | null = selectedDistrict;
    let targetDist = target ? Math.hypot(target.x - px, target.z - pz) : Infinity;
    if (!target) {
      let nearest: WorldDistrictSpec | null = null;
      let nearestDist = Infinity;
      let highest: WorldDistrictSpec | null = null;
      for (const v of snapshot.villages) {
        for (const d of v.districts) {
          const dist = Math.hypot(d.x - px, d.z - pz);
          if (dist < nearestDist) {
            nearestDist = dist;
            nearest = d;
          }
          if (!highest || d.tier > highest.tier) {
            highest = d;
          }
        }
      }
      target = nearestDist <= 22 ? nearest : (highest ?? nearest);
      targetDist = target ? Math.hypot(target.x - px, target.z - pz) : Infinity;
    }

    if (target) {
      runtimeRef.current?.triggerLevelUpCelebration(target.x, target.z, target.tone);
      if (targetDist > 18) {
        const yaw = Number.isNaN(pose.yaw) ? 0 : pose.yaw;
        runtimeRef.current?.triggerLevelUpCelebration(
          px + Math.sin(yaw) * 2.2,
          pz + Math.cos(yaw) * 2.2,
          target.tone,
        );
      }
      playLevelUpFanfare();
      pushCelebrationToast(
        tNow("theWorld.levelUp.toast", {
          name: target.label,
          tier: target.tier,
          tierName: tNow(TIER_NAME_KEYS[target.tier]),
        }),
      );
      return;
    }

    runtimeRef.current?.triggerLevelUpCelebration(PLAZA.levelUp.x, PLAZA.levelUp.z, "amber");
    playLevelUpFanfare();
    pushCelebrationToast(
      tNow("theWorld.levelUp.toast", {
        name: NAVAL_BASE_ENABLED ? tNow("theWorld.projection.plazaLabel") : "Plaza",
        tier: 5,
        tierName: tNow(TIER_NAME_KEYS[5]),
      }),
    );
  }, [deps, pushCelebrationToast, selectedDistrict, snapshot.villages]);

  const handleOpenWarRoom = useCallback(() => {
    playDistrictSelect();
    setWarRoomInitialTab("overview");
    openWarRoom();
  }, []);

  const handleCloseWarRoom = useCallback(() => {
    closeWarRoom();
  }, []);

  const handleQuoteToCommodore = useCallback((commodoreId: string) => {
    closeWarRoom();
    const actor = actorsRef.current.find(
      (a) => a.role === "commodore" && a.commodoreId === commodoreId,
    );
    approachActorAndArrive(actor?.id ?? `commodore:${commodoreId}`, {
      openMode: "chat",
      greet: "emote",
      impactSound: "select",
    });
  }, [approachActorAndArrive]);

  const handleMemoryConsolidationTriggered = useCallback((commodoreId: string) => {
    const actor = actorsRef.current.find(
      (a) => a.role === "commodore" && a.commodoreId === commodoreId,
    );
    runtimeRef.current?.triggerMemoryConsolidationAura({
      commodoreId,
      actorId: actor?.id ?? `commodore:${commodoreId}`,
    });
  }, []);

  const handleRallyAll = useCallback(() => {
    const tNow = getWorldT(deps.commodore.language());
    closeWarRoom();
    requestRallyAll();
    pushCelebrationToast(tNow("theWorld.warRoom.rallyToast"));
  }, [deps, pushCelebrationToast]);

  const handleVisitVillageFromWarRoom = useCallback((village: WorldVillageSpec) => {
    closeWarRoom();
    handleWarpToVillage(village);
  }, [handleWarpToVillage]);

  const handleVisitWindmill = useCallback((village: WorldVillageSpec) => {
    setRoutineBoardOpen(false);
    setRoutineBoardCommodoreId(null);
    closeWarRoom();
    closeQuestBoard();
    const wp = computeVillageWindmillPos(village);
    const gateCos = Math.cos(village.gateAngle);
    const gateSin = Math.sin(village.gateAngle);
    const landX = wp.x + gateCos * 2.55;
    const landZ = wp.z + gateSin * 2.55;
    nearWindmillVillageIdRef.current = village.id;
    nearWindmillDistRef.current = 2.55;
    setNearWindmillVillageId(village.id);
    handleWarpTo(landX, landZ, village.label, {
      lookAtX: wp.x,
      lookAtZ: wp.z,
      exactLanding: true,
      interactTarget: "windmill",
    });
  }, [handleWarpTo]);

  const handleChatVillageFromWarRoom = useCallback((village: WorldVillageSpec) => {
    closeWarRoom();
    handleWarpAndChat(village, undefined, { returnStack: [{ kind: "warRoom" }] });
  }, [handleWarpAndChat]);

  const handleOpenAdmiralCustomizer = useCallback(() => {
    playDistrictSelect();
    openAdmiralCustomizer();
  }, []);

  const handleOpenGiftTab = useCallback((commodoreId: string) => {
    closeActorInteraction();
    playDistrictSelect();
    openAdmiralCustomizer(`commodore:${commodoreId}`);
  }, []);

  const handleCloseAdmiralCustomizer = useCallback(() => {
    closeAdmiralCustomizer();
  }, []);

  const handleChangeAdmiralStyle = useCallback((patch: Partial<WorldAdmiralStyle>) => {
    setAdmiralStyle(patch);
  }, []);

  const handlePreviewAdmiralChange = useCallback((view?: "front" | "back") => {
    runtimeRef.current?.triggerCustomizerPreviewBounce?.(view);
  }, []);

  const previewProp = (prop: WorldProp | WorldBasicProp, actor?: WorldActorSpec) => {
    handlePreviewAdmiralChange(prop.slot === "back" ? "back" : "front");
    if ((!store.collection || ("value" in prop && prop.slot !== "head")) && actor && isRestingWorldMonggle(actor) && runtimeRef.current?.isActorSettled(actor.id)) {
      runtimeRef.current?.playEmote(actor.id, "cheer");
      pushToast(t("theWorld.collection.thanks", { name: actor.name }));
    }
  };

  const wearNewProp = async (prop: WorldProp) => {
    if (!guardDrawerDraft(rootRef.current, pushToast, t)) return;
    const root = rootRef.current;
    const applied = await equipWorldProp("admiral", prop.slot, prop.id).catch(() => false);
    if (!root || root !== rootRef.current || getWorldStoreSnapshot().lifecycle !== "open") return;
    if (!applied) {
      pushToast(t("theWorld.collection.failed"));
      return;
    }
    if (activeActivitySession && activeActivitySession === activeActivitySessionRef.current) {
      handleCloseActivityOverlay();
    }
    openAdmiralCustomizer();
    previewProp(prop);
  };

  const handleOpenGazette = useCallback(() => {
    playDistrictSelect();
    openGazette();
  }, []);

  const handleCloseGazette = useCallback(() => {
    closeGazette();
  }, []);

  const handleWarpFromGazette = useCallback((village: WorldVillageSpec) => {
    closeGazette();
    handleWarpToVillage(village);
  }, [handleWarpToVillage]);

  const handleTalkFromGazette = useCallback((actorId: string) => {
    closeGazette();
    handleOpenUrgentActor(actorId);
  }, [handleOpenUrgentActor]);

  const handleToggleCinemaMode = useCallback(() => {
    const next = !getWorldStoreSnapshot().cinemaMode;
    playOverviewToggle(next);
    toggleCinemaMode();
  }, []);

  const handleExecuteSlashCommand = useCallback((command: string, rawArg: string): boolean => {
    const tNow = getWorldT(deps.commodore.language());
    const arg = rawArg.trim();
    const q = arg.toLowerCase();

    switch (command) {
      case "warp": {
        if (NAVAL_BASE_ENABLED) {
          const alias = q.replace(/\s+/g, "");
          if (["해군기지", "기지", "함대사령부", "사령부", "해군기지광장", "항구", "등대항구", "lighthouseharbor", "navalbase", "navalbaseplaza", "base", "harbor", "headquarters"].includes(alias)) {
            handleWarpToPlaza();
            return true;
          }
          const { noticeBoard, mailbox, paradeBell, roundtable, entrance, campfireSeat, snowman } = PLAZA;
          const { supplyCrate, slipway, signalTower, pier } = NAVAL_BASE_LAYOUT;
          const places = [
            { aliases: ["퀘스트", "게시판", "quest", "quests"], point: noticeBoard },
            { aliases: ["우체통", "우편", "mail", "mailbox"], point: mailbox },
            { aliases: ["종", "소집종", "bell"], point: paradeBell },
            { aliases: ["상황실", "기억서고", "warroom", "archive"], point: entrance },
            { aliases: ["원탁", "roundtable"], point: roundtable, arrival: ROUNDTABLE_VIEWER },
            { aliases: ["모닥불", "벤치", "campfire"], point: campfireSeat, offset: 0 },
            { aliases: ["눈사람", "snowman"], point: snowman },
            { aliases: ["보급상자", "supplycrate"], point: supplyCrate.approach, offset: 0 },
            { aliases: ["해변", "경사로", "회수경사로", "beach", "slipway"], point: slipway, offset: 0 },
            { aliases: ["등대", "신호탑", "lighthouse", "signaltower"], point: signalTower.approach, offset: 0 },
            { aliases: ["부두", "pier"], point: pier, offset: 0 },
          ];
          const place = places.find(({ aliases }) => aliases.includes(alias));
          if (place) {
            const { x, z } = place.point;
            const arrival = place.arrival ?? { x, z: z + (place.offset ?? 2) };
            handleWarpTo(arrival.x, arrival.z, arg, {
              exactLanding: true, lookAtX: x, lookAtZ: z,
            });
            return true;
          }
        }
        if (!q || q === "plaza" || q === "hq" || q === "광장" || q === "중앙광장" || q === "중앙 광장") {
          handleWarpTo(PLAZA.warp.x, PLAZA.warp.z, tNow("theWorld.projection.plazaLabel"));
          return true;
        }
        const villages = villagesRef.current;
        const exactVillage = villages.find((v) => v.label.toLowerCase() === q)
          ?? villages.find((v) => v.label.toLowerCase().startsWith(q))
          ?? villages.find((v) => v.label.toLowerCase().includes(q));
        if (exactVillage) {
          handleWarpToVillage(exactVillage);
          return true;
        }
        for (const v of villages) {
          const district = v.districts.find((d) => d.label.toLowerCase().includes(q));
          if (district) {
            handleWarpToDistrict(district, v);
            return true;
          }
        }
        const actor = actorsRef.current.find((a) => a.name.toLowerCase().includes(q));
        if (actor) {
          approachActorAndArrive(actor.id, {
            openMode: "none",
            greet: "emote",
            impactSound: "select",
          });
          return true;
        }
        pushToast(tNow("theWorld.chat.slashWarpNotFoundToast", { query: arg }));
        return false;
      }
      case "rally": {
        handleRallyAll();
        return true;
      }
      case "quests": {
        playDistrictSelect();
        openQuestBoard();
        return true;
      }
      case "warroom": {
        handleOpenWarRoom();
        return true;
      }
      case "mail": {
        handleOpenMailbox();
        return true;
      }
      case "gazette": {
        handleOpenGazette();
        return true;
      }
      case "focus": {
        const numMatch = /\d+/.exec(arg);
        const minutes = numMatch ? Number(numMatch[0]) : 0;
        playDistrictSelect();
        if (minutes === 15 || minutes === 25 || minutes === 50) {
          setFocusTimerOpen(true);
          focusStartNonceRef.current += 1;
          setFocusTimerStartRequest({ minutes, nonce: focusStartNonceRef.current });
        } else {
          setFocusTimerOpen(!getWorldStoreSnapshot().focusTimerOpen);
        }
        return true;
      }
      case "fly": {
        handleToggleFlight();
        return true;
      }
      case "cinema": {
        handleToggleCinemaMode();
        return true;
      }
      case "weather": {
        const WEATHER_ORDER: readonly WorldWeatherMode[] = ["clear", "sakura", "rain", "snow"];
        let next: WorldWeatherMode | null = null;
        if (q === "clear" || q === "sun" || q === "sunny" || q === "맑음") next = "clear";
        else if (q === "sakura" || q === "cherry" || q === "blossom" || q === "벚꽃") next = "sakura";
        else if (q === "rain" || q === "rainy" || q === "비") next = "rain";
        else if (q === "snow" || q === "snowy" || q === "눈") next = "snow";
        if (!next) {
          const cur = getWorldStoreSnapshot().weatherMode;
          const idx = WEATHER_ORDER.indexOf(cur);
          next = WEATHER_ORDER[(idx + 1) % WEATHER_ORDER.length] ?? "clear";
        }
        setWeatherMode(next);
        return true;
      }
      case "time": {
        const TIME_ORDER: readonly WorldTimeMode[] = ["realtime", "day", "sunset", "night"];
        let next: WorldTimeMode | null = null;
        if (q === "auto" || q === "realtime" || q === "live" || q === "자동" || q === "현실") next = "realtime";
        else if (q === "day" || q === "morning" || q === "noon" || q === "낮") next = "day";
        else if (q === "sunset" || q === "dusk" || q === "evening" || q === "노을") next = "sunset";
        else if (q === "night" || q === "midnight" || q === "밤") next = "night";
        else if (q === "cycle" || q === "순환") next = "cycle";
        if (!next) {
          const cur = getWorldStoreSnapshot().timeMode;
          const idx = TIME_ORDER.indexOf(cur);
          next = TIME_ORDER[(idx + 1) % TIME_ORDER.length] ?? "realtime";
        }
        setWorldTimeMode(next);
        return true;
      }
      case "console": {
        playDistrictSelect();
        suspendTheWorld();
        return true;
      }
      default:
        return false;
    }
  }, [
    deps,
    handleOpenGazette,
    handleOpenMailbox,
    handleOpenWarRoom,
    handleRallyAll,
    handleToggleCinemaMode,
    handleToggleFlight,
    handleWarpTo,
    handleWarpToPlaza,
    handleWarpToDistrict,
    handleWarpToVillage,
    pushToast,
  ]);

  const handleToggleBgm = useCallback(() => {
    toggleBgm();
  }, []);

  const handleGiftHat = useCallback((
    commodoreId: string,
    hat: WorldAdmiralHat | null,
    commodoreName: string,
  ) => {
    const tNow = getWorldT(deps.commodore.language());
    if (hat === null) {
      pushToast(tNow("theWorld.admiral.giftClearedToast", { name: commodoreName }));
    } else {
      pushToast(tNow("theWorld.admiral.giftGivenToast", {
        name: commodoreName,
        hat: tNow(HAT_LABEL_KEYS[hat]),
      }));
    }
  }, [deps, pushToast]);

  const commodoreActors = useMemo(
    () => snapshot.actors.filter((a) => a.role === "commodore" && Boolean(a.commodoreId)),
    [snapshot.actors],
  );

  const handleTestRainbow = useCallback(() => {
    const tNow = getWorldT(deps.commodore.language());
    runtimeRef.current?.triggerRainbow(18);
    playLevelUpFanfare();
    pushCelebrationToast(tNow("theWorld.rainbow.toast"));
  }, [deps, pushCelebrationToast]);

  const handleChangeDistrictNote = useCallback((districtId: string, note: string) => {
    const hadNote = Boolean(getWorldStoreSnapshot().districtNotes[districtId]?.trim());
    setDistrictNote(districtId, note);
    const tNow = getWorldT(deps.commodore.language());
    const districtName = findDistrictInVillages(villagesRef.current, districtId)?.district.label ?? "";
    if (note.trim().length > 0) {
      pushToast(tNow("theWorld.district.noteSavedToast", { name: districtName }));
    } else if (hadNote) {
      pushToast(tNow("theWorld.district.noteClearedToast", { name: districtName }));
    }
  }, [deps, pushToast]);

  const handleVillageSignPointerDown = useCallback((
    village: WorldVillageSpec,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.button !== 0 || !getWorldStoreSnapshot().overviewMode) return;
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let isDragging = false;
    let latestTarget: WorldVillageSpec | null = null;

    const resolveTargetVillage = (cx: number, cy: number): WorldVillageSpec | null => {
      const els = document.elementsFromPoint(cx, cy);
      for (const el of els) {
        const btn = el.closest?.("[data-village-id]");
        const vid = btn?.getAttribute("data-village-id");
        if (vid && vid !== village.id) {
          const found = villagesRef.current.find((v) => v.id === vid);
          if (found) return found;
        }
      }
      const picked = runtimeRef.current?.pickVillageAt(cx, cy) ?? null;
      return picked && picked.id !== village.id ? picked : null;
    };

    const onMove = (e: PointerEvent) => {
      if (!isDragging && Math.hypot(e.clientX - startX, e.clientY - startY) < 10) return;
      isDragging = true;
      latestTarget = resolveTargetVillage(e.clientX, e.clientY);
      const rect = rootRef.current?.getBoundingClientRect();
      const ox = rect?.left ?? 0;
      const oy = rect?.top ?? 0;
      setOverviewDragLink({
        fromVillage: village,
        startX: startX - ox,
        startY: startY - oy,
        curX: e.clientX - ox,
        curY: e.clientY - oy,
        targetVillage: latestTarget,
      });
    };

    const finish = (cancelled: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      villageDragCleanupRef.current = null;
      setOverviewDragLink(null);
      if (isDragging) {
        suppressVillageClickRef.current = true;
        window.requestAnimationFrame(() => {
          suppressVillageClickRef.current = false;
        });
        if (!cancelled && latestTarget && latestTarget.id !== village.id) {
          const tNow = getWorldT(deps.commodore.language());
          runtimeRef.current?.spawnCourierBetweenVillages(village, latestTarget);
          runtimeRef.current?.spawnJointMissionArch(village.x, village.z, latestTarget.x, latestTarget.z);
          playFlagPlant();
          requestChatMentions(
            [`commodore:${village.commodoreId}`, `commodore:${latestTarget.commodoreId}`],
            tNow("theWorld.overview.dragLinkPrefill", {
              from: village.label,
              to: latestTarget.label,
            }),
          );
          pushCelebrationToast(
            tNow("theWorld.jointArch.formedToast", {
              from: village.label,
              to: latestTarget.label,
            }),
          );
        }
      }
    };

    const onUp = () => finish(false);
    const onCancel = () => finish(true);

    villageDragCleanupRef.current?.();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    villageDragCleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [deps, pushCelebrationToast]);

  const suppressNearPlayerLabels = store.overviewMode || Boolean(store.activeRoundtableTaskforceId);
  const visibleLabelMetas = useMemo(
    () => (suppressNearPlayerLabels
      ? labelMetas.map((lbl) => (lbl.isNearPlayer ? { ...lbl, isNearPlayer: false } : lbl))
      : labelMetas),
    [labelMetas, suppressNearPlayerLabels],
  );

  const anyModalOpen = supplyOpen || store.questBoardOpen
    || store.mailboxOpen
    || store.warRoomOpen
    || store.admiralCustomizerOpen
    || store.gazetteOpen
    || store.stampBookOpen
    || controlsGuideOpen
    || store.roundtableOpen
    || routineBoardOpen;

  // 모달이 열리면 잔류 일반 상태 토스트를 즉시 정리해 하단 중앙 점프를 방지한다.
  useEffect(() => {
    if (!anyModalOpen) return;
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastMessage(null);
  }, [anyModalOpen]);

  useEffect(() => {
    if (
      store.lifecycle !== "open"
      || store.interactionMode !== "closed"
      || store.overviewMode
      || store.cinemaMode
      || store.photoMode
      || anyModalOpen
    ) {
      syncHoveredActor(null);
      syncPlayerHover(false);
    }
  }, [
    anyModalOpen,
    store.cinemaMode,
    store.interactionMode,
    store.lifecycle,
    store.overviewMode,
    store.photoMode,
    syncHoveredActor,
    syncPlayerHover,
  ]);
  const activeRoundtableTaskforceId = store.activeRoundtableTaskforceId;
  const roundtableMeetingOpen = activeRoundtableTaskforceId !== null;
  const activeRoundtableLive = deps.useWorldTaskforceLive?.(activeRoundtableTaskforceId) ?? null;

  const roundtableParticipants = useMemo<readonly RoundtableActorPresentationState[]>(() => {
    if (!activeRoundtableTaskforceId) return [];
    const commodoreById = new Map<string, WorldActorSpec>();
    for (const actor of snapshot.actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        commodoreById.set(actor.commodoreId, actor);
      }
    }
    const memberIds = activeRoundtableLive?.memberCommodoreIds
      ?? taskforces.find((tf) => tf.id === activeRoundtableTaskforceId)?.memberCommodoreIds
      ?? [];
    const memberActors = memberIds
      .map((cid) => commodoreById.get(cid))
      .filter((actor): actor is WorldActorSpec => actor !== undefined);
    const seats = computeRoundtableSeatLayout(memberActors.length);
    const isPaused = activeRoundtableLive?.chainPaused === true;
    const judgingSet = new Set(isPaused ? [] : (activeRoundtableLive?.judgingCommodoreIds ?? []));
    const latestCommodoreId = activeRoundtableLive?.recentEntries
      .findLast((entry) => entry.speakerKind === "commodore" && entry.commodoreId)?.commodoreId ?? null;

    return memberActors.map((actor, index) => {
      const cid = actor.commodoreId!;
      return {
        actorId: actor.id,
        commodoreId: cid,
        seat: seats[index]!,
        activity: !isPaused && judgingSet.has(cid) ? "judging" : "listening",
        isLatestSpeaker: latestCommodoreId === cid,
      };
    });
  }, [activeRoundtableLive, activeRoundtableTaskforceId, snapshot.actors, taskforces]);

  const roundtableHookRef = useRef<RoundtableChoreographyHook | null>(null);
  if (roundtableHookRef.current === null) {
    roundtableHookRef.current = createDefaultRoundtableChoreographyHook(() => runtimeRef.current);
  }
  const activeRoundtableStartedIdRef = useRef<string | null>(null);
  const activeRoundtableMemberKeyRef = useRef<string>("");
  const lastRoundtableSeqRef = useRef<{ taskforceId: string; seq: number } | null>(null);

  // 원탁 인월드 회의 진입·참여자 동기화·마무리 3D 연출 연결
  useEffect(() => {
    const hook = roundtableHookRef.current;
    if (!hook) return;
    if (!activeRoundtableTaskforceId || store.lifecycle !== "open") {
      if (activeRoundtableStartedIdRef.current !== null) {
        hook.onMeetingEnd();
        activeRoundtableStartedIdRef.current = null;
        activeRoundtableMemberKeyRef.current = "";
        lastRoundtableSeqRef.current = null;
      }
      return;
    }
    const memberKey = roundtableParticipants.map((p) => p.actorId).join(",");
    if (activeRoundtableStartedIdRef.current !== activeRoundtableTaskforceId) {
      if (activeRoundtableStartedIdRef.current !== null) {
        hook.onMeetingEnd();
      }
      activeRoundtableStartedIdRef.current = activeRoundtableTaskforceId;
      activeRoundtableMemberKeyRef.current = memberKey;
      lastRoundtableSeqRef.current = null;
      hook.onMeetingStart(activeRoundtableTaskforceId, roundtableParticipants);
      return;
    }
    hook.onSyncParticipants(roundtableParticipants);
    if (memberKey !== activeRoundtableMemberKeyRef.current) {
      activeRoundtableMemberKeyRef.current = memberKey;
      runtimeRef.current?.rallyForRoundtable?.(roundtableParticipants);
    }
  }, [activeRoundtableTaskforceId, roundtableParticipants, store.lifecycle]);

  useEffect(() => () => {
    if (activeRoundtableStartedIdRef.current !== null) {
      roundtableHookRef.current?.onMeetingEnd();
      activeRoundtableStartedIdRef.current = null;
      activeRoundtableMemberKeyRef.current = "";
      lastRoundtableSeqRef.current = null;
    }
  }, []);

  // 실시간 태스크포스 원장 발언·지시 → 3D 원탁 말풍선 및 반응 애니메이션 동기화
  useEffect(() => {
    const hook = roundtableHookRef.current;
    if (!hook || !activeRoundtableTaskforceId || !activeRoundtableLive || store.lifecycle !== "open") return;
    if (!activeRoundtableLive.loaded && activeRoundtableLive.recentEntries.length === 0) return;

    const actorIdByCommodore = new Map<string, string>();
    for (const participant of roundtableParticipants) {
      actorIdByCommodore.set(participant.commodoreId, participant.actorId);
    }
    const participantActorIds = roundtableParticipants.map((p) => p.actorId);
    const clipSpeech = (raw: string): string => {
      const compact = stripInlineMarkdown(raw);
      return compact.length > 88 ? `${compact.slice(0, 85)}…` : compact;
    };

    const entries = activeRoundtableLive.recentEntries;
    const latestSeq = entries.at(-1)?.seq ?? 0;
    const cursor = lastRoundtableSeqRef.current;

    if (!cursor || cursor.taskforceId !== activeRoundtableTaskforceId) {
      lastRoundtableSeqRef.current = { taskforceId: activeRoundtableTaskforceId, seq: latestSeq };
      // 회의 입장 직후 가장 최근 사령관 발언이 있으면 은은한 말풍선으로 회의 맥락을 시각화한다.
      const lastCommodoreEntry = entries.findLast(
        (entry) => entry.speakerKind === "commodore" && entry.commodoreId && entry.text.trim(),
      );
      if (lastCommodoreEntry?.commodoreId) {
        const speakerActorId = actorIdByCommodore.get(lastCommodoreEntry.commodoreId);
        if (speakerActorId) {
          const mentionedActorIds = lastCommodoreEntry.mentions
            .map((cid) => actorIdByCommodore.get(cid))
            .filter((id): id is string => Boolean(id));
          hook.onParticipantSpeak(speakerActorId, clipSpeech(lastCommodoreEntry.text), mentionedActorIds);
        }
      }
      return;
    }

    if (latestSeq <= cursor.seq) return;
    const freshEntries = entries.filter((entry) => entry.seq > cursor.seq);
    lastRoundtableSeqRef.current = { taskforceId: activeRoundtableTaskforceId, seq: latestSeq };

    for (const entry of freshEntries) {
      const mentionedActorIds = entry.mentions
        .map((cid) => actorIdByCommodore.get(cid))
        .filter((id): id is string => Boolean(id));
      if (entry.speakerKind === "commodore" && entry.commodoreId) {
        const speakerActorId = actorIdByCommodore.get(entry.commodoreId);
        if (speakerActorId) {
          hook.onParticipantSpeak(speakerActorId, clipSpeech(entry.text), mentionedActorIds);
        }
      } else if (entry.speakerKind === "person" || entry.speakerKind === "admiral") {
        hook.onPersonDirective(participantActorIds, mentionedActorIds);
      }
    }
  }, [activeRoundtableLive, activeRoundtableTaskforceId, roundtableParticipants, store.lifecycle]);

  const isAdmiralSelected = admiralLive.enabled && store.selectedActorId === WORLD_ADMIRAL_ACTOR_ID;
  const panelMode = (selectedActor !== null || isAdmiralSelected) ? resolveDrawerMode(store.interactionMode) : null;
  /** 좌측(사이드바 오른쪽) 풀하이트 인월드 드로어(사령관 작전 수첩·원탁 회의) 중 하나가 열려 있는지. */
  const worldDrawerOpen = panelMode !== null || roundtableMeetingOpen;
  const activeDrawerVillage = useMemo(() => {
    if (panelMode === null || !selectedActor || selectedActor.role !== "commodore" || !selectedActor.commodoreId) {
      return null;
    }
    return snapshot.villages.find((v) => v.commodoreId === selectedActor.commodoreId) ?? null;
  }, [panelMode, selectedActor, snapshot.villages]);

  useEffect(() => {
    if (store.lifecycle !== "open" || panelMode === null) return;
    if (store.sidebarFocusRequest !== null) return;
    // 제독은 콘솔 가운데 화면이 없어 맞출 대화가 없다.
    if (isAdmiralSelected) return;
    // 지휘관에게 바로 말을 걸면 살펴보는 목표가 따로 없다. 대화 패널과 같은 규칙으로 그 지휘관의 목표를 쓴다.
    const viewedObjectiveId = store.inspectedObjectiveId
      ?? (selectedActor && selectedActor.role !== "commodore" ? selectedActor.rootObjectiveId ?? selectedActor.objectiveId ?? null : null);
    if (viewedObjectiveId !== null) {
      const objectiveCommodoreId = selectedActor?.commodoreId
        ?? deps.resolveObjectiveCommodoreId?.(viewedObjectiveId)
        ?? "";
      if (!objectiveCommodoreId) return;
      if (deps.getViewedObjectiveId?.() === viewedObjectiveId) return;
      deps.syncSelectedObjectiveInWorld?.(objectiveCommodoreId, viewedObjectiveId);
      return;
    }
    if (!selectedActor || selectedActor.role !== "commodore" || !selectedActor.commodoreId) return;
    if (deps.getViewedCommodoreId() === selectedActor.commodoreId && !deps.getViewedObjectiveId?.()) return;
    deps.syncSelectedCommodoreInConsole?.(selectedActor.commodoreId);
  }, [deps, isAdmiralSelected, panelMode, selectedActor, store.inspectedObjectiveId, store.lifecycle, store.sidebarFocusRequest]);

  // 명시적으로 연 원탁 회의(`activeRoundtableTaskforceId`)만 콘솔 선택과 동기화한다(근접·목록 팝오버만으로는 바꾸지 않는다).
  useEffect(() => {
    if (store.lifecycle !== "open" || !activeRoundtableTaskforceId) return;
    if (store.sidebarFocusRequest !== null) return;
    if (activeRoundtableLive?.removed) return;
    if (deps.getActiveTaskforceId?.() === activeRoundtableTaskforceId) return;
    deps.syncSelectedTaskforceInConsole?.(activeRoundtableTaskforceId);
  }, [activeRoundtableLive?.removed, activeRoundtableTaskforceId, deps, store.lifecycle, store.sidebarFocusRequest]);

  const playerLabelRevealed = !store.overviewMode && (playerHovered || store.admiralCustomizerOpen);

  // 낚시 중 모달·포토·채팅·이모트 휠·모닥불 착석·시네마·비행·대화 진입 시 즉시 낚시 자동 취소 (유령 입질/키 충돌 차단)
  const fishingInterrupted = anyModalOpen
    || store.photoMode
    || store.chatActive
    || store.emoteWheelOpen
    || store.sittingAtCampfire
    || store.cinemaMode
    || store.overviewMode
    || roundtableMeetingOpen
    || store.interactionMode !== "closed";

  useEffect(() => {
    if (store.fishingPhase !== "idle" && fishingInterrupted) {
      runtimeRef.current?.cancelFishing();
    }
  }, [fishingInterrupted, store.fishingPhase]);

  useEffect(() => {
    if (
      controlsGuideOpen
      && (
        store.questBoardOpen
        || store.mailboxOpen
        || store.warRoomOpen
        || store.admiralCustomizerOpen
        || store.gazetteOpen
        || store.stampBookOpen
        || store.roundtableOpen
        || routineBoardOpen
        || store.overviewMode
        || store.photoMode
        || store.cinemaMode
      )
    ) {
      setControlsGuideOpen(false);
    }
  }, [
    controlsGuideOpen,
    store.admiralCustomizerOpen,
    store.cinemaMode,
    store.gazetteOpen,
    store.mailboxOpen,
    store.overviewMode,
    store.photoMode,
    store.questBoardOpen,
    store.roundtableOpen,
    routineBoardOpen,
    store.stampBookOpen,
    store.warRoomOpen,
  ]);

  // `E` 키 단일 최우선 대상 산출 (`use-world-shortcuts.ts`의 KeyE 우선순위와 1:1 일치, 중복 `[E]` 배지 차단)
  const activeInteractTarget = useMemo<WorldActiveInteractTarget>(() => {
    if (
      store.lifecycle !== "open"
      || store.overviewMode
      || store.photoMode
      || store.cinemaMode
      || anyModalOpen
      || store.interactionMode !== "closed"
      || store.chatActive
      || store.sittingAtCampfire
      || activeActivitySeat !== null
      || activeActivityRideId !== null
      || activeActivitySession !== null
      || challenge.run !== null
      || store.fishingPhase !== "idle"
      || pondViewOpen
    ) {
      return null;
    }
    return resolvedInteractTarget;
  }, [
    activeActivityRideId,
    activeActivitySeat,
    activeActivitySession,
    challenge.run,
    anyModalOpen,
    pondViewOpen,
    resolvedInteractTarget,
    store.chatActive,
    store.cinemaMode,
    store.fishingPhase,
    store.interactionMode,
    store.lifecycle,
    store.overviewMode,
    store.photoMode,
    store.sittingAtCampfire,
  ]);
  activeInteractTargetRef.current = activeInteractTarget;

  const showDockInteractPrompt =
    activeInteractTarget === "mailbox"
    || activeInteractTarget === "paradeBell"
    || activeInteractTarget === "guildHall"
    || activeInteractTarget === "roundtable"
    || activeInteractTarget === "windmill"
    || activeInteractTarget === "trophyStatue"
    || activeInteractTarget === "campfire"
    || activeInteractTarget === "pond"
    || activeInteractTarget === "activity"
    || activeInteractTarget === "fishing";

  const nearWindmillVillage = nearWindmillVillageId
    ? snapshot.villages.find((v) => v.id === nearWindmillVillageId) ?? null
    : null;
  const nearTrophyVillage = nearTrophyVillageId
    ? snapshot.villages.find((v) => v.id === nearTrophyVillageId) ?? null
    : null;
  const hoveredTrophyVillage = hoveredTrophyVillageId
    ? snapshot.villages.find((v) => v.id === hoveredTrophyVillageId) ?? null
    : null;
  const activeTrophyPlaqueVillage =
    hoveredTrophyVillage ?? (activeInteractTarget === "trophyStatue" ? nearTrophyVillage : null);

  useEffect(() => {
    runtimeRef.current?.setHoveredTrophyVillage(activeTrophyPlaqueVillage);
  }, [activeTrophyPlaqueVillage]);

  useEffect(() => {
    if (
      pondViewOpen
      && (
        anyModalOpen
        || store.overviewMode
        || store.photoMode
        || store.cinemaMode
        || store.interactionMode !== "closed"
        || store.sittingAtCampfire
      )
    ) {
      setPondViewOpen(false);
    }
  }, [
    anyModalOpen,
    pondViewOpen,
    store.cinemaMode,
    store.interactionMode,
    store.overviewMode,
    store.photoMode,
    store.sittingAtCampfire,
  ]);

  useEffect(() => {
    if (store.lastFishCatch === null) {
      fishCatchOriginRef.current = null;
      if (fishCatchTimerRef.current !== null) {
        window.clearTimeout(fishCatchTimerRef.current);
        fishCatchTimerRef.current = null;
      }
      return;
    }
    if (
      anyModalOpen
      || store.overviewMode
      || store.photoMode
      || store.cinemaMode
      || store.interactionMode !== "closed"
    ) {
      dismissFishCatch();
    }
  }, [anyModalOpen, dismissFishCatch, store.cinemaMode, store.interactionMode, store.lastFishCatch, store.overviewMode, store.photoMode]);

  // 근처 사령관/마을 정문 원클릭 결재·질문 퀵 액션 해소
  const nearFieldReviewTarget = useMemo(() => {
    if (!store.nearActorId) return null;
    const nearActor = snapshot.actors.find((a) => a.id === store.nearActorId) ?? null;
    if (!nearActor || nearActor.role !== "commodore" || !nearActor.commodoreId) return null;
    const hasAsk = questBoardData.asks.some((ask) => ask.commodoreId === nearActor.commodoreId)
      || (nearActor.askCount ?? 0) > 0;
    if (hasAsk) {
      return { kind: "ask" as const, actor: nearActor, objectiveId: null as string | null };
    }
    const reviewMission = questBoardData.reviewMissions.find((m) => m.commodoreId === nearActor.commodoreId) ?? null;
    if (reviewMission) {
      return { kind: "review" as const, actor: nearActor, objectiveId: reviewMission.objectiveId };
    }
    if (nearActor.needsAttention) {
      return { kind: "ask" as const, actor: nearActor, objectiveId: null as string | null };
    }
    return null;
  }, [questBoardData.asks, questBoardData.reviewMissions, snapshot.actors, store.nearActorId]);

  // 콘솔 승인 화면(`approval-surface`)과 월드 모달·드로어가 동시에 열리지 않도록 상호 배타로 정리한다.
  const hasExclusiveApprovalConflict =
    anyModalOpen
    || panelMode !== null
    || roundtableMeetingOpen
    || selectedDistrict !== null
    || store.standupOpen
    || store.photoMode
    || store.cinemaMode;
  const prevApprovalsOpenRef = useRef(approvalsOpen);
  const prevApprovalConflictRef = useRef(hasExclusiveApprovalConflict);
  useEffect(() => {
    const wasOpen = prevApprovalsOpenRef.current;
    const hadConflict = prevApprovalConflictRef.current;
    prevApprovalsOpenRef.current = approvalsOpen;
    prevApprovalConflictRef.current = hasExclusiveApprovalConflict;
    if (!wasOpen && approvalsOpen && hasExclusiveApprovalConflict) {
      const snap = getWorldStoreSnapshot();
      if (snap.cinemaMode) setCinemaMode(false);
      closeAllWorldModals();
      closeActorInteraction();
      closeRoundtableMeeting();
      closeStandup();
      selectDistrict(null);
      setControlsGuideOpen(false);
      setPondViewOpen(false);
      setRoutineBoardOpen(false);
      setRoutineBoardCommodoreId(null);
    } else if (approvalsOpen && !hadConflict && hasExclusiveApprovalConflict) {
      deps.closeApprovals?.();
    }
  }, [approvalsOpen, deps, hasExclusiveApprovalConflict]);

  // 모달·드로어·팝오버가 닫힐 때 상단 HUD 트리거 버튼에 포커스가 남아 시각 잔상이나 Enter 재오픈을 유발하지 않도록 정리한다.
  const hasOverlaySurface =
    anyModalOpen
    || panelMode !== null
    || approvalsOpen
    || selectedDistrict !== null
    || store.toolsMenuOpen
    || store.weatherPopoverOpen
    || store.debugPopoverOpen
    || store.emoteWheelOpen;
  const prevOverlaySurfaceRef = useRef(false);
  useEffect(() => {
    const wasOpen = prevOverlaySurfaceRef.current;
    prevOverlaySurfaceRef.current = hasOverlaySurface;
    if (!wasOpen || hasOverlaySurface) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (!rootRef.current?.contains(active)) return;
    if (
      active.closest(
        ".the-world-hud-top, .the-world-quick-bar, .the-world-minimap, .the-world-cinema-pill, .the-world-opflag-hud",
      )
    ) {
      active.blur();
    }
  }, [hasOverlaySurface]);

  // 상단 긴급 캡슐이 이미 표시 중이거나 랜드마크 E 칩이 활성일 때는 좌하단 중복 Ask 칩을 숨겨 알림 피로도를 줄인다 (`review` 미션 검토 칩은 유지).
  const showNearFieldReviewChip =
    nearFieldReviewTarget !== null
    && (
      nearFieldReviewTarget.kind === "review"
      || (!showDockInteractPrompt && questBoardData.totalUrgentCount === 0 && snapshot.attentionCount === 0)
    );

  const activeQuestCount = questBoardData.dormantMissions
    ? questBoardData.activeMissions.length + questBoardData.dormantMissions.length
    : questBoardData.activeMissions.length;

  const minimapVisible =
    !store.photoMode
    && !store.cinemaMode
    && !anyModalOpen
    && !pondViewOpen
    && panelMode === null
    && !approvalsOpen
    && !roundtableMeetingOpen
    && selectedDistrict === null;
  const tacticalMapOpen = minimapVisible && store.minimapMode === "expanded";
  const approvalCardVisible =
    (questBoardData.pendingApprovals.length > 0 || (admiralLive.enabled && admiralLive.openAsks.length > 0))
    && !approvalCardCollapsed
    && !approvalsOpen
    && !anyModalOpen
    && !store.toolsMenuOpen
    && !store.weatherPopoverOpen
    && !store.debugPopoverOpen
    && store.interactionMode === "closed"
    && panelMode === null
    && !roundtableMeetingOpen
    && selectedDistrict === null
    && !store.photoMode
    && !store.cinemaMode
    && !store.standupOpen
    && !pondViewOpen;

  const entryLoadingHidden =
    store.lifecycle === "diving"
    && (store.entryCanceling || (!store.resumeDive && store.entryStage !== "revealing" && store.entryStage !== "ready"));
  const entryRevealing =
    store.lifecycle === "diving"
    && !store.entryCanceling
    && store.entryStage === "revealing";
  const reducedMotion = deps.isReducedMotion();

  const places = useMemo(() => buildWorldPlaces(locale, snapshot.villages, supplyCount,
    questBoardData.totalUrgentCount, unreadNewsMailCount, taskforces.length, snapshot.expeditions),
  [locale, snapshot.villages, snapshot.expeditions, supplyCount, questBoardData.totalUrgentCount, unreadNewsMailCount, taskforces.length]);
  const placesEnabled = store.lifecycle === "open" && !overlayInputLocked && !store.photoMode
    && !store.cinemaMode && !store.standupOpen && !worldDrawerOpen && !tacticalMapOpen
    && store.fishingPhase === "idle" && !effectiveSeat && !activeActivityRideId;
  supplyEnabledRef.current = placesEnabled && supplyCount > 0 && !store.overviewMode;

  const handlePlaceClick = (place: WorldPlace) => {
    if (!placesEnabled || (store.overviewMode && !place.flight)) return;
    const approach = () => {
      if (place.activity?.activityId === "gallery") {
        pushToast(locale === "en" ? "Props Gallery · Approach the entrance on the north side." : "소품 전시관 · 건물 북쪽 입구로 다가가세요.");
        return;
      }
      pushToast(locale === "en"
      ? `Move closer to ${place.title}.` : `${place.title} · 조금 더 가까이 다가가세요.`);
    };
    switch (place.kind) {
      case "notice-board": return handleOpenQuestBoardFromSign();
      case "guild-hall": return handleOpenWarRoom();
      case "roundtable": return handleOpenRoundtable();
      case "mailbox": return handleOpenMailbox();
      case "expedition":
        if (place.expedition) openExpedition(place.expedition.owner, place.expedition.id);
        return;
      case "bell": return handleRingParadeBell();
      case "supply":
        if (Math.hypot(playerWorldPosRef.current.x - place.anchor.x, playerWorldPosRef.current.z - place.anchor.z) >= place.near) return approach();
        return setSupplyOpen(true);
      case "campfire-bench": return nearCampfireRef.current ? handleSitAtCampfireFromSign() : approach();
      case "pond": return handleTogglePondView();
      case "fishing": return handleStartFishing();
      case "windmill": return handleOpenWindmillRoutineBoard(place.village);
      case "monument": return handleOpenTrophyStatue(place.village);
      case "district":
        playDistrictSelect();
        return selectDistrict(place.key);
      case "activity": {
        const ctx = buildActivityActionContext(place.activity?.activityId ?? place.dynamic!, place.activity?.spot.id ?? place.key);
        const target = currentActivity(place, ctx);
        if (!target || (target.spot.isAvailable && !target.spot.isAvailable(ctx))) return;
        if (distanceSquared(target, ctx) > target.spot.radius ** 2) return approach();
        const action = target === place.activity ? ctx : buildActivityActionContext(target.activityId, target.spot.id);
        WORLD_ACTIVITY_REGISTRY.byId.get(target.activityId)?.onInteract(target, action);
      }
    }
  };

  return (
    <div
      ref={rootRef}
      className={`the-world-root${isSuspended ? " is-suspended" : ""}${store.lifecycle === "diving" ? " is-diving" : ""}${store.lifecycle === "diving" && store.resumeDive ? " is-resume-dive" : ""}${entryLoadingHidden ? " is-entry-loading" : ""}${entryRevealing ? " is-entry-revealing" : ""}${entryRevealing && reducedMotion ? " is-reduced-motion" : ""}${store.lifecycle === "escaping" ? " is-escaping" : ""}${store.photoMode ? " is-photo-mode" : ""}${store.cinemaMode ? " is-cinema-mode" : ""}${store.chatActive ? " is-chat-active" : ""}${worldDrawerOpen ? " is-drawer-open" : ""}${anyModalOpen ? " is-modal-open" : ""}`}
      data-world-lifecycle={store.lifecycle}
      data-sky-phase={hudSkyPhase}
      data-flying={store.overviewMode ? "true" : undefined}
      data-quality={store.graphicsQuality}
      data-display-scale={store.displayScale}
      data-display-contrast={store.displayContrast}
      data-tactical-map-open={tacticalMapOpen ? "true" : undefined}
      data-approval-card-open={approvalCardVisible ? "true" : undefined}
      data-admiral-star-state={admiralLive.enabled ? admiralLive.starState : undefined}
      data-motion-scope="independent"
      aria-hidden={isSuspended || undefined}
      role="region"
      aria-label={t("theWorld.stage.aria")}
      onContextMenu={handleRootContextMenu}
    >
      <div
        ref={worldPresenceRootRef}
        className="the-world-presence-surface"
        style={{ display: "contents" }}
      >
      <canvas
        ref={canvasRef}
        className={`the-world-canvas${store.hoveredDistrictId ? " is-hovering-district" : ""}${actorHovered || playerHovered ? " is-hovering-actor" : ""}`}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerLeave={handleCanvasPointerLeave}
        onPointerUp={handleCanvasPointerUp}
        onContextMenu={handleCanvasContextMenu}
      />

      {/* Electron Desktop 상단 52px 빈 영역 창 드래그 띠 — 목표 보드와 동일하게 중앙 여백으로 창을 끌고,
          뒤따르는 모든 HUD·버튼·팝오버·드로어·모달은 no-drag로 클릭·호버를 유지한다. */}
      <div className="the-world-desktop-drag-strip" aria-hidden="true" />

      {runtimeError || contextLost ? (
        <div className="the-world-fallback-veil is-overlay" role="alert" onPointerDown={(e) => e.stopPropagation()}>
          <div className="the-world-fallback-card">
            <span className="the-world-fallback-icon is-warn" aria-hidden="true">
              <WorldIcon name="warning" size={22} tone="rose" />
            </span>
            <h2 className="the-world-fallback-title">
              {contextLost ? t("theWorld.stage.contextLostTitle") : t("theWorld.stage.errorTitle")}
            </h2>
            <p className="the-world-fallback-sub">
              {contextLost ? t("theWorld.stage.contextLostSub") : t("theWorld.stage.errorSub")}
            </p>
            <div className="the-world-fallback-actions">
              <button
                type="button"
                className="the-world-primary-action"
                onClick={() => setRuntimeRetryNonce((n) => n + 1)}
              >
                <WorldIcon name="sparkle" size={14} tone="amber" />
                <span>{t("theWorld.stage.retry")}</span>
              </button>
              <button
                type="button"
                className="the-world-btn"
                onClick={() => exitTheWorld({ reducedMotion: deps.isReducedMotion() })}
              >
                <WorldIcon name="portalExit" size={14} tone="cerulean" />
                <span>{t("theWorld.stage.returnConsole")}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {(() => {
        const restoringOpenContext =
          bootCompiling
          && !runtimeError
          && !contextLost
          && store.lifecycle === "open";
        const isEscapingVeil = store.lifecycle === "escaping";
        if (lastFrame && store.lifecycle === "open" && !runtimeError && !contextLost) return <WorldLastFrame frame={lastFrame} />;
        const showStageVeil = restoringOpenContext || isEscapingVeil;
        const veilMode: WormholeCanvasMode = isEscapingVeil ? "escape" : "loading";
        return (
          <div
            className={`the-world-warp-veil${restoringOpenContext ? " is-diving" : isEscapingVeil ? " is-escaping" : ""}`}
            aria-hidden="true"
          >
            {showStageVeil ? (
              <WorldWarpVeilCanvas
                mode={veilMode}
                reducedMotion={deps.isReducedMotion()}
              />
            ) : null}
          </div>
        );
      })()}

      {!isSuspended ? (
        <WorldLabelsOverlay
          ref={labelsOverlayRef}
          places={placesEnabled ? places : []}
          onPlaceClick={handlePlaceClick}
          lifecycle={store.lifecycle}
          cameraMode={store.cameraMode}
          interactionMode={store.interactionMode}
          anyModalOpen={anyModalOpen}
          photoMode={store.photoMode}
          cinemaMode={store.cinemaMode}
          suppressInteractPrompts={store.fishingPhase !== "idle" || activeInteractTarget !== "actor" || roundtableMeetingOpen}
          activeInteractTarget={activeInteractTarget}
          suppressAllLabels={store.admiralCustomizerOpen || pondViewOpen}
          overviewMode={store.overviewMode}
          onboardingHintVisible={onboardingHintVisible}
          minimapVisible={
            !store.minimapCollapsed
            && !store.photoMode
            && !store.cinemaMode
            && !anyModalOpen
            && !pondViewOpen
            && panelMode === null
            && selectedDistrict === null
          }
          tacticalMapOpen={tacticalMapOpen}
          chatActive={store.chatActive}
          standupOpen={store.standupOpen}
          standupEntriesByActorId={standupEntriesByActorId}
          standupFocusedCommodoreId={store.standupFocusedCommodoreId}
          standupClearedIds={standupClearedIds}
          standupCelebratedId={standupCelebratedId}
          onSelectStandupCommodore={handleSelectStandupCommodore}
          playerLabelRevealed={playerLabelRevealed}
          villages={snapshot.villages}
          labelMetas={visibleLabelMetas}
          hoveredDistrict={hoveredDistrict}
          hoveredTrophyVillage={activeTrophyPlaqueVillage}
          onOpenTrophyStatue={handleOpenTrophyStatue}
          selectedDistrictId={store.selectedDistrictId}
          dragTargetVillageId={overviewDragLink?.targetVillage?.id ?? null}
          locale={locale}
          admiralLiveState={admiralLive}
          onOpenAdmiralCommandRoom={admiralLive.enabled ? handleOpenAdmiralCommandRoom : undefined}
          onOpenAdmiralCustomizer={handleOpenAdmiralCustomizer}
          onVillageSignPointerDown={handleVillageSignPointerDown}
          onVillageSignClick={handleVillageSignClick}
          onInteractActor={handleInteractActorFromLabel}
          onOpenUrgentActor={handleOpenUrgentActor}
          onHoverActor={syncHoveredActor}
          presencePanel={worldPresencePanel}
        />
      ) : null}

      {store.lifecycle === "open" ? (
        <>
          <WorldSpeechSync
            actors={snapshot.actors}
            deps={deps}
            onPushSpeech={handlePushSpeech}
            onCourierEvent={handleCourierEvent}
            onReportsChanged={setMailboxReports}
          />
          {overviewDragLink ? (() => {
            const mx = (overviewDragLink.startX + overviewDragLink.curX) * 0.5;
            const my = Math.min(overviewDragLink.startY, overviewDragLink.curY) - 48;
            const pathD = `M ${overviewDragLink.startX} ${overviewDragLink.startY} Q ${mx} ${my} ${overviewDragLink.curX} ${overviewDragLink.curY}`;
            return (
              <>
                <svg className="the-world-overview-drag-svg" aria-hidden="true">
                  <path className="the-world-overview-drag-line" d={pathD} />
                  <circle className="the-world-overview-drag-dot" cx={overviewDragLink.startX} cy={overviewDragLink.startY} r={5} />
                  <circle
                    className={`the-world-overview-drag-dot${overviewDragLink.targetVillage ? " is-locked" : ""}`}
                    cx={overviewDragLink.curX}
                    cy={overviewDragLink.curY}
                    r={overviewDragLink.targetVillage ? 7 : 5}
                  />
                </svg>
                {overviewDragLink.targetVillage ? (
                  <span
                    className="the-world-overview-drag-label"
                    style={{ left: `${mx}px`, top: `${my}px` }}
                    aria-hidden="true"
                  >
                    {t("theWorld.overview.dragLinkLabel", {
                      from: overviewDragLink.fromVillage.label,
                      to: overviewDragLink.targetVillage.label,
                    })}
                  </span>
                ) : null}
              </>
            );
          })() : null}
          {store.interactionMode === "closed" && !anyModalOpen && !store.photoMode && !store.cinemaMode && !store.chatActive && !store.standupOpen && !pondViewOpen ? (() => {
            if (store.overviewMode) {
              const hoveredTargetLabel = skyHoverTarget
                ? (skyHoverTarget.district
                    ? `${skyHoverTarget.village.label} · ${skyHoverTarget.district.label}`
                    : skyHoverTarget.village.label)
                : null;
              const currentPlaceLabel = flightAreaLabel ?? takeoffOriginLabel ?? t("theWorld.flight.placeMeadow");
              const statusText = hoveredTargetLabel
                ? t("theWorld.flight.statusDestination", { target: hoveredTargetLabel })
                : formatFlightRouteStatus(t, "over", takeoffOriginLabel, currentPlaceLabel);
              return (
                <>
                  {!activeActivitySession && (
                    <button
                      type="button"
                      className="the-world-overview-banner the-world-ring-challenge"
                      onClick={() => challenge.controls(ANGEL_RINGS_ID).open()}
                    >
                      <WorldIcon name="flag" size={15} tone="amber" />
                      {pickActivityText(ringEntryName(store.activityRecords), locale)}
                    </button>
                  )}
                  <button
                    type="button"
                    className="the-world-overview-banner is-flying"
                    data-flight-phase="flying"
                    aria-label={t("theWorld.hud.overviewAria")}
                    onClick={handleToggleFlight}
                  >
                    <WorldIcon name="sparkle" size={14} tone="amber" />
                    <span className="the-world-overview-banner-status">{statusText}</span>
                    <span className="the-world-overview-banner-sep" aria-hidden="true" />
                    <span className="the-world-overview-banner-controls">
                      <kbd className="the-world-keycap">Q</kbd> {t("theWorld.flight.holdLand")}
                      {" · "}<kbd className="the-world-keycap">E</kbd> {t("theWorld.flight.ascend")}
                      {" · "}<kbd className="the-world-keycap">F</kbd> {t("theWorld.flight.dive")}
                    </span>
                  </button>
                </>
              );
            }
            if (flightNavBanner && !store.sittingAtCampfire && store.fishingPhase === "idle") {
              const statusKind = flightNavBanner.phase === "traveling"
                ? (flightNavBanner.fromSky ? "landing" : "moving")
                : (flightNavBanner.fromSky ? "landed" : "arrived");
              const statusText = formatFlightRouteStatus(
                t,
                statusKind,
                flightNavBanner.originLabel,
                flightNavBanner.destinationLabel,
              );
              return (
                <div
                  className={`the-world-overview-banner is-${flightNavBanner.phase}`}
                  data-flight-phase={flightNavBanner.phase}
                  role="status"
                  aria-live="polite"
                  onClick={flightNavBanner.phase === "landed" ? clearFlightNavBanner : undefined}
                >
                  <WorldIcon
                    name={flightNavBanner.phase === "landed" ? "compass" : "sparkle"}
                    size={14}
                    tone={flightNavBanner.phase === "landed" ? "teal" : "amber"}
                  />
                  <span className="the-world-overview-banner-status">{statusText}</span>
                  <span className="the-world-overview-banner-sep" aria-hidden="true" />
                  <span className="the-world-overview-banner-controls">{t("theWorld.flight.controlsCamera")}</span>
                </div>
              );
            }
            return null;
          })() : null}
          {store.overviewMode && !anyModalOpen && !store.photoMode && !store.cinemaMode ? (
            <WorldFlightRingGuide
              containerRef={ringGuideElRef}
              chevronRef={ringGuideChevronRef}
              distRef={ringGuideDistRef}
              altRef={ringGuideAltRef}
              locale={locale}
            />
          ) : null}
          {store.overviewMode && ringComboHud && !anyModalOpen && !store.photoMode && !store.cinemaMode ? (
            <div
              className={`the-world-ring-combo-pill${ringComboHud.boost ? " is-boost" : ""}`}
              role="status"
              aria-live="polite"
            >
              <WorldIcon name="sparkle" size={14} tone="amber" />
              <span>
                {ringComboHud.boost
                  ? t("theWorld.flight.ringComboBoost", { count: ringComboHud.count })
                  : t("theWorld.flight.ringCombo", { count: ringComboHud.count })}
              </span>
            </div>
          ) : null}
          {companionActors.length > 0 && !challenge.run && !store.photoMode && !store.cinemaMode && !anyModalOpen && !store.overviewMode ? (
            <div
              ref={companionShellRef}
              className="the-world-companion-shell"
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              <div
                className={`the-world-companion-pill${companionRosterOpen ? " is-open" : ""}`}
                role="status"
                aria-live="polite"
              >
                <button
                  type="button"
                  className="the-world-companion-pill-trigger"
                  aria-expanded={companionRosterOpen}
                  aria-label={t("theWorld.companion.rosterToggleAria")}
                  onClick={() => {
                    playDistrictHover();
                    setCompanionRosterOpen((prev) => !prev);
                  }}
                >
                  <span className="the-world-companion-pill-dot" aria-hidden="true" />
                  <span className="the-world-companion-pill-text">
                    {companionActors.length === 1
                      ? t("theWorld.companion.pill", { name: companionActors[0]!.name })
                      : t("theWorld.companion.pillMulti", {
                          name: companionActors[0]!.name,
                          others: companionActors.length - 1,
                        })}
                  </span>
                  <span className="the-world-companion-pill-caret" aria-hidden="true">
                    {companionRosterOpen ? "▴" : "▾"}
                  </span>
                </button>
                <button
                  type="button"
                  className="the-world-companion-pill-end"
                  onClick={handleEndCompanionWalk}
                >
                  {companionActors.length === 1
                    ? t("theWorld.companion.endWalk")
                    : t("theWorld.companion.endWalkAll")}
                </button>
              </div>

              {companionRosterOpen ? (
                <section
                  className="the-world-companion-roster"
                  role="dialog"
                  aria-label={t("theWorld.companion.rosterAria")}
                >
                  <div className="the-world-crest" aria-hidden="true" />
                  <header className="the-world-companion-roster-head">
                    <span className="the-world-companion-roster-title">
                      <WorldIcon name="crew" size={13} tone="amber" />
                      <span>{t("theWorld.companion.rosterTitle", { count: companionActors.length })}</span>
                    </span>
                    <div className="the-world-companion-roster-actions">
                      {idleAvailableCommodores.length > 0 ? (
                        <button
                          type="button"
                          className="the-world-companion-roster-btn is-primary"
                          onClick={handleRecruitAllCompanions}
                        >
                          <WorldIcon name="sparkle" size={11} tone="inherit" />
                          <span>{t("theWorld.companion.recruitAll")}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="the-world-companion-roster-btn"
                        onClick={handleEndCompanionWalk}
                      >
                        <span>{t("theWorld.companion.endWalkAll")}</span>
                      </button>
                    </div>
                  </header>

                  <div className="the-world-companion-roster-body">
                    <div className="the-world-companion-roster-section">
                      <span className="the-world-companion-roster-heading">
                        {t("theWorld.companion.activeHeading")}
                      </span>
                      <div className="the-world-companion-roster-list">
                        {companionActors.map((actor) => (
                          <div key={actor.id} className="the-world-companion-roster-row is-active">
                            <div className="the-world-companion-roster-who">
                              <MongleAvatar
                                base={actor.baseId}
                                tone={actor.tone}
                                role={actor.role}
                                state={actor.state}
                                activity={actor.activity}
                                hat={resolveWorldActorEffectiveHat(actor, store.weatherMode)}
                                size={24}
                                label={actor.name}
                                decorative
                              />
                              <span className="the-world-companion-roster-name">{actor.name}</span>
                            </div>
                            <button
                              type="button"
                              className="the-world-companion-roster-remove"
                              aria-label={t("theWorld.companion.removeOneAria", { name: actor.name })}
                              onClick={() => handleRemoveSingleCompanion(actor)}
                            >
                              <WorldIcon name="close" size={12} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="the-world-companion-roster-section">
                      <span className="the-world-companion-roster-heading">
                        {t("theWorld.companion.availableHeading")}
                      </span>
                      {otherCommodores.length === 0 ? (
                        <p className="the-world-companion-roster-empty">
                          {t("theWorld.companion.allJoinedEmpty")}
                        </p>
                      ) : (
                        <div className="the-world-companion-roster-list">
                          {otherCommodores.map(({ actor, busy }) => (
                            <div
                              key={actor.id}
                              className={`the-world-companion-roster-row${busy ? " is-busy" : ""}`}
                            >
                              <div className="the-world-companion-roster-who">
                                <MongleAvatar
                                  base={actor.baseId}
                                  tone={actor.tone}
                                  role={actor.role}
                                  state={actor.state}
                                  activity={actor.activity}
                                  hat={resolveWorldActorEffectiveHat(actor, store.weatherMode)}
                                  size={24}
                                  label={actor.name}
                                  decorative
                                />
                                <span className="the-world-companion-roster-name">{actor.name}</span>
                              </div>
                              {busy ? (
                                <span className="the-world-companion-roster-busy">
                                  {t("theWorld.companion.busyLabel")}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="the-world-companion-roster-join"
                                  onClick={() => handleJoinSingleCompanion(actor)}
                                >
                                  {t("theWorld.companion.joinOne")}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}
          {/* 하단 중앙 도구모음 위 근접 독: 도구모음·단축키와 같이 광장 채팅 펼침(`chatActive`) 중에는 숨겨 좌하단 채팅 패널을 덮지 않는다. */}
          {!store.photoMode && !store.cinemaMode && !store.overviewMode && !store.standupOpen && !store.chatActive && !worldDrawerOpen && !anyModalOpen && !pondViewOpen && store.interactionMode === "closed"
            && (showNearFieldReviewChip || showDockInteractPrompt) ? (
            <div className="the-world-proximity-dock">
              {showNearFieldReviewChip && nearFieldReviewTarget ? (
                <button
                  type="button"
                  className={`the-world-field-review-chip ${nearFieldReviewTarget.kind === "ask" ? "is-ask" : "is-review"}`}
                  aria-label={t(
                    nearFieldReviewTarget.kind === "ask"
                      ? "theWorld.fieldReview.askAria"
                      : "theWorld.fieldReview.reviewAria",
                    { name: nearFieldReviewTarget.actor.name },
                  )}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => {
                    playDistrictSelect();
                    if (nearFieldReviewTarget.kind === "review" && nearFieldReviewTarget.objectiveId) {
                      openActorPanel(nearFieldReviewTarget.actor.id, "goals", nearFieldReviewTarget.objectiveId);
                    } else {
                      openActorDialogue(nearFieldReviewTarget.actor.id);
                    }
                  }}
                >
                  <WorldIcon
                    name={nearFieldReviewTarget.kind === "ask" ? "bell" : "questBoard"}
                    size={12}
                    tone={nearFieldReviewTarget.kind === "ask" ? "amber" : "cerulean"}
                  />
                  <span className="the-world-field-review-chip-label">
                    {nearFieldReviewTarget.actor.name} ·{" "}
                    {t(
                      nearFieldReviewTarget.kind === "ask"
                        ? "theWorld.fieldReview.answerAsk"
                        : "theWorld.fieldReview.reviewMission",
                    )}
                  </span>
                </button>
              ) : null}
              {activeInteractTarget === "mailbox" ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-ask"
                  aria-label={
                    unreadNewsMailCount > 0
                      ? t("theWorld.mailbox.hudAriaWithCounts", { unread: unreadNewsMailCount })
                      : t("theWorld.hud.mailboxAria")
                  }
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleOpenMailbox}
                >
                  <WorldIcon name="bell" size={12} tone="amber" />
                  <span className="the-world-field-review-chip-label">
                    {unreadNewsMailCount > 0
                      ? t("theWorld.mailbox.interactPromptUnread", { count: unreadNewsMailCount })
                      : t("theWorld.mailbox.interactPrompt")}
                  </span>
                </button>
              ) : activeInteractTarget === "paradeBell" ? (
                <>
                  <button
                    type="button"
                    className="the-world-field-review-chip is-ask"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={handleRingParadeBell}
                  >
                    <WorldIcon name="bell" size={12} tone="amber" />
                    <span className="the-world-field-review-chip-label">{t("theWorld.bell.prompt")}</span>
                  </button>
                  <button type="button" className="the-world-field-review-chip is-review"
                    onPointerDown={e => e.stopPropagation()}
                    onClick={() => buildActivityActionContext(relayId, "bell").openOverlay()}>
                    <WorldIcon name="baton" size={13} tone="cerulean" />
                    <span>{locale === "en" ? "Relay" : "이어달리기"}</span>
                  </button>
                </>
              ) : activeInteractTarget === "guildHall" ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-review"
                  data-interact-prompt="guildHall"
                  aria-label={t("theWorld.guildHall.promptAria")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleOpenGuildHallMemoryArchive}
                >
                  <WorldIcon name="memory" size={12} tone="teal" />
                  <span className="the-world-field-review-chip-label">{t("theWorld.guildHall.prompt")}</span>
                </button>
              ) : activeInteractTarget === "roundtable" ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-review"
                  data-interact-prompt="roundtable"
                  aria-label={t("theWorld.roundtable.aria")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleOpenRoundtable}
                >
                  <WorldIcon name="crew" size={12} tone="cerulean" />
                  <span className="the-world-field-review-chip-label">{t("theWorld.roundtable.prompt")}</span>
                </button>
              ) : activeInteractTarget === "windmill" && nearWindmillVillage ? (
                <button
                  type="button"
                  className={`the-world-field-review-chip${nearWindmillVillage.routineNeedsAttention || nearWindmillVillage.routineRunning ? " is-ask" : " is-review"}`}
                  data-interact-prompt="windmill"
                  data-windmill-village-id={nearWindmillVillage.id}
                  aria-label={t("theWorld.windmill.promptAria", { name: nearWindmillVillage.label })}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => handleOpenWindmillRoutineBoard(nearWindmillVillage)}
                >
                  <WorldIcon name="windmill" size={12} tone="amber" />
                  <span className="the-world-field-review-chip-label">
                    {nearWindmillVillage.routineRunning
                      ? t("theWorld.windmill.promptRunning", { name: nearWindmillVillage.label })
                      : nearWindmillVillage.routineNeedsAttention
                        ? t("theWorld.windmill.promptAttention", { name: nearWindmillVillage.label })
                        : t("theWorld.windmill.prompt", { name: nearWindmillVillage.label })}
                  </span>
                </button>
              ) : activeInteractTarget === "trophyStatue" && nearTrophyVillage ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-review"
                  data-interact-prompt="trophyStatue"
                  data-trophy-village-id={nearTrophyVillage.id}
                  data-trophy-commodore-id={nearTrophyVillage.commodoreId}
                  aria-label={t("theWorld.trophyStatue.promptAria", { name: nearTrophyVillage.label })}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => handleOpenTrophyStatue(nearTrophyVillage)}
                >
                  <WorldIcon name="trophy" size={12} tone="amber" />
                  <span className="the-world-field-review-chip-label">
                    {t("theWorld.trophyStatue.prompt", { name: nearTrophyVillage.label })}
                  </span>
                </button>
              ) : activeInteractTarget === "campfire" ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-ask"
                  aria-label={t("theWorld.campfire.sitAria")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => {
                    playDistrictSelect();
                    setSittingAtCampfire(true);
                  }}
                >
                  <WorldIcon name="fire" size={12} tone="amber" />
                  <span className="the-world-field-review-chip-label">
                    E · {t("theWorld.campfire.sitHint")}
                  </span>
                </button>
              ) : activeInteractTarget === "pond" ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-review"
                  aria-label={t("theWorld.pond.aria")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleTogglePondView}
                >
                  <WorldIcon name="sparkle" size={12} tone="teal" />
                  <span className="the-world-field-review-chip-label">{t("theWorld.pond.prompt")}</span>
                </button>
              ) : activeInteractTarget === "activity" && nearActivitySpot ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-review"
                  data-interact-prompt="activity"
                  data-activity-id={nearActivitySpot.activityId}
                  data-activity-spot-id={nearActivitySpot.spot.id}
                  aria-label={formatActivityInteractPrompt(nearActivitySpot.spot.prompt, locale)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleInteractActivity}
                >
                  <WorldIcon
                    name={nearActivitySpot.spot.icon ?? "sparkle"}
                    size={12}
                    tone={nearActivitySpot.spot.tone ?? "teal"}
                  />
                  <span className="the-world-field-review-chip-label">
                    {formatActivityInteractPrompt(nearActivitySpot.spot.prompt, locale)}
                  </span>
                </button>
              ) : activeInteractTarget === "fishing" ? (
                <button
                  type="button"
                  className="the-world-field-review-chip is-review"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleStartFishing}
                >
                  <WorldIcon name="sparkle" size={12} tone="teal" />
                  <span className="the-world-field-review-chip-label">{t("theWorld.fishing.castPrompt")}</span>
                </button>
              ) : null}
            </div>
          ) : null}
          {(store.fishingPhase === "waiting" || store.fishingPhase === "bite") && !store.photoMode && !store.cinemaMode && !anyModalOpen ? (
            <div
              className={`the-world-fishing-hud${store.fishingPhase === "bite" ? " the-world-fishing-bite" : ""}`}
              role="status"
              aria-live="polite"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={store.fishingPhase === "bite" ? handleReelFishing : undefined}
            >
              <WorldIcon name={store.fishingPhase === "bite" ? "bell" : "sparkle"} size={14} tone="amber" />
              <span>
                {store.fishingPhase === "bite"
                  ? t("theWorld.fishing.bite")
                  : t("theWorld.fishing.waiting")}
              </span>
              <button
                type="button"
                className="the-world-fishing-hud-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCancelFishing();
                }}
              >
                <span>{t("theWorld.fishing.cancel")}</span>
                <kbd className="the-world-keycap">Esc</kbd>
              </button>
            </div>
          ) : null}
          {store.lastFishCatch && !store.photoMode && !store.cinemaMode ? (
            <section
              className="the-world-fish-catch-card"
              role="status"
              aria-live="polite"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="the-world-fish-catch-close"
                aria-label={t("theWorld.fishing.closeCatchCardAria")}
                onClick={dismissFishCatch}
              >
                <WorldIcon name="close" size={13} />
              </button>
              <div className="the-world-fish-catch-head">
                <span className="the-world-fish-catch-kicker">
                  <WorldIcon name="sparkle" size={13} tone="amber" />
                  <span>{t("theWorld.fishing.caughtTitle")}</span>
                  {store.lastFishCatch.isNew ? (
                    <span className="the-world-fish-catch-new">{t("theWorld.fishing.newDiscovery")}</span>
                  ) : null}
                </span>
                <span className={`the-world-fish-rarity is-${store.lastFishCatch.rarity}`}>
                  {t(FISH_RARITY_KEYS[store.lastFishCatch.rarity])}
                </span>
              </div>
              <h4 className="the-world-fish-catch-name">
                {t(FISH_TITLE_KEYS[store.lastFishCatch.fishId])}
              </h4>
              <p className="the-world-fish-catch-desc">
                {store.lastFishCatch.fishId === "message_bottle" && store.lastFishCatch.senderName
                  ? t("theWorld.fishing.bottleMessage", { name: store.lastFishCatch.senderName })
                  : t(FISH_DESC_KEYS[store.lastFishCatch.fishId])}
              </p>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className={`the-world-fish-release-btn${releasedFishIds.includes(store.lastFishCatch.fishId) ? " is-released" : ""}`}
                  aria-pressed={releasedFishIds.includes(store.lastFishCatch.fishId)}
                  onClick={() => {
                    const fishId = store.lastFishCatch?.fishId;
                    if (!fishId) return;
                    const wasReleased = releasedFishIds.includes(fishId);
                    toggleReleasedFish(fishId);
                    if (!wasReleased) {
                      playPondSplash();
                      pushToast(t("theWorld.fishing.releasedToast"));
                    } else {
                      playDistrictSelect();
                    }
                  }}
                >
                  <WorldIcon name="sparkle" size={11} tone="teal" />
                  <span>
                    {releasedFishIds.includes(store.lastFishCatch.fishId)
                      ? t("theWorld.fishing.inPondBtn")
                      : t("theWorld.fishing.releaseToPondBtn")}
                  </span>
                </button>
                <button
                  type="button"
                  className="the-world-fishing-hud-btn"
                  onClick={handleOpenFishBook}
                >
                  <WorldIcon name="trophy" size={11} tone="amber" />
                  <span>
                    {t("theWorld.fishing.tabFish", {
                      count: Object.keys(store.caughtFishCounts).filter((k) => (store.caughtFishCounts[k] ?? 0) > 0).length,
                      total: 8,
                    })}
                  </span>
                </button>
              </div>
            </section>
          ) : null}
          <WorldPondCard
            open={pondViewOpen && !store.photoMode && !store.cinemaMode && !anyModalOpen}
            releasedFishIds={releasedFishIds}
            locale={locale}
            onOpenCodex={handleOpenCodexFromPond}
            onClose={handleClosePondView}
          />
          <WorldActivityHost
            locale={locale}
            suppressed={store.photoMode || anyModalOpen}
            weatherMode={store.weatherMode}
            timeMode={store.timeMode}
            activeSession={activeActivitySession}
            challenge={{
              state: challenge, activity: findActivity, resting: getRestingMonggles, reducedMotion, onWear: wearNewProp,
            }}
            activeActivity={activeOverlayActivity}
            actionCtx={activeOverlayActionCtx}
            activeSeat={effectiveSeat}
            seatActions={activeSeatActions}
            activeRideId={relayRunning ? null : activeActivityRideId}
            rideBannerText={activityRideBannerText}
            campfireBanner={
              store.sittingAtCampfire ? (
                <button
                  type="button"
                  className="the-world-campfire-banner"
                  aria-label={t("theWorld.campfire.standAria")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => setSittingAtCampfire(false)}
                >
                  <WorldIcon name="fire" size={14} tone="amber" />
                  <span>{t("theWorld.campfire.sittingBanner")}</span>
                  <kbd className="the-world-keycap">Esc</kbd>
                </button>
              ) : null
            }
            focusTimer={
              <WorldFocusTimer
                visible={store.sittingAtCampfire || effectiveSeat?.showFocusTimer === true || store.cinemaMode || store.focusTimerOpen}
                suppressed={store.photoMode || anyModalOpen || store.interactionMode === "radial" || store.cinemaPickerOpen || worldDrawerOpen}
                cinemaMode={store.cinemaMode && !store.sittingAtCampfire && !effectiveSeat}
                sittingAtCampfire={store.sittingAtCampfire || effectiveSeat !== null}
                belowOnboardingHint={onboardingHintVisible}
                dismissible={store.focusTimerOpen && !store.sittingAtCampfire && !effectiveSeat && !store.cinemaMode}
                todaySessions={store.focusTodaySessions}
                startRequest={focusTimerStartRequest}
                locale={locale}
                ambientSounds={unlockedAmbientSounds}
                activeAmbientSoundId={activeAmbientSoundId}
                onSelectAmbientSound={handleSelectActivityAmbientSound}
                onComplete={handleFocusTimerComplete}
                onDismiss={handleDismissFocusTimer}
                onDockedVisibleChange={setFocusTimerDocked}
              />
            }
            onStandUpSeat={handleStandUpActivitySeat}
            onStopRide={handleStopActivityRide}
            onCloseOverlay={handleCloseActivityOverlay}
            onTriggerSeatAction={handleTriggerSeatAction}
          />
          {operationFlag
            && !store.photoMode
            && !store.cinemaMode
            && !anyModalOpen
            && !pondViewOpen
            && !worldDrawerOpen
            && store.interactionMode === "closed" ? (() => {
              const flag = operationFlag;
              const slotOffset = (onboardingHintVisible ? 1 : 0) + (focusTimerDocked ? 1 : 0);
              const slotClass = slotOffset === 2 ? " is-slot-2" : slotOffset === 1 ? " is-slot-1" : "";
              return (
                <div
                  className={`the-world-opflag-hud${slotClass}`}
                  role="region"
                  aria-label={t("theWorld.opFlag.hudAria", { label: flag.label })}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="the-world-opflag-hud-jump"
                    aria-label={t("theWorld.opFlag.hudJumpAria", { label: flag.label })}
                    onClick={() => handleJumpToOperationFlag(flag)}
                  >
                    <WorldIcon name="flag" size={12} tone="amber" />
                    <span className="the-world-opflag-hud-tag">{t("theWorld.opFlag.hudTag")}</span>
                    <span className="the-world-opflag-hud-target">{flag.label}</span>
                    {flag.directive ? (
                      <span className="the-world-opflag-hud-directive">· {flag.directive}</span>
                    ) : (
                      <span className="the-world-opflag-hud-directive">· {flag.commodoreName}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="the-world-opflag-hud-btn"
                    aria-label={t("theWorld.opFlag.hudChatAria", { name: flag.commodoreName })}
                    title={t("theWorld.opFlag.hudChatAria", { name: flag.commodoreName })}
                    onClick={() => handleChatOperationFlag(flag)}
                  >
                    <WorldIcon name="chat" size={12} tone="cerulean" />
                  </button>
                  <button
                    type="button"
                    className="the-world-opflag-hud-btn"
                    aria-label={t("theWorld.opFlag.hudClearAria")}
                    title={t("theWorld.opFlag.hudClearAria")}
                    onClick={handleClearOperationFlag}
                  >
                    <WorldIcon name="close" size={11} />
                  </button>
                </div>
              );
            })() : null}
          {activeSharedArcTheater
            && !store.photoMode
            && !store.cinemaMode
            && !anyModalOpen
            && !pondViewOpen
            && !store.standupOpen
            && !worldDrawerOpen
            && store.interactionMode === "closed" ? (() => {
              const slotOffset =
                (onboardingHintVisible ? 1 : 0)
                + (focusTimerDocked ? 1 : 0)
                + (operationFlag ? 1 : 0);
              const slotClass = slotOffset >= 2 ? " is-slot-2" : slotOffset === 1 ? " is-slot-1" : "";
              const primaryOwner = activeSharedArcTheater.owners[0];
              return (
                <div
                  className={`the-world-opflag-hud the-world-shared-arc-hud${slotClass}`}
                  role="region"
                  aria-label={t("theWorld.sharedArcs.hudAria", { name: activeSharedArcTheater.label })}
                  data-shared-arc-hud-theater-id={activeSharedArcTheater.theaterId}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="the-world-opflag-hud-jump"
                    onClick={() => {
                      if (!primaryOwner) return;
                      handleWarpToDistrict(primaryOwner.district, primaryOwner.village);
                    }}
                  >
                    <WorldIcon name="sparkle" size={12} tone="cerulean" />
                    <span className="the-world-opflag-hud-tag">{t("theWorld.sharedArcs.hudTag")}</span>
                    <span className="the-world-opflag-hud-target">{activeSharedArcTheater.label}</span>
                    <span className="the-world-opflag-hud-directive">
                      · {t("theWorld.sharedArcs.hudMeta", { count: activeSharedArcTheater.owners.length })}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="the-world-opflag-hud-btn"
                    aria-label={t("theWorld.sharedArcs.hudClearAria")}
                    title={t("theWorld.sharedArcs.hudClearAria")}
                    onClick={handleClearSharedArc}
                  >
                    <WorldIcon name="close" size={11} />
                  </button>
                </div>
              );
            })() : null}
          {recapItems.length > 0 && floatingApprovalItemsCount === 0 && !store.photoMode && !store.cinemaMode && !anyModalOpen && panelMode === null && !approvalsOpen && !roundtableMeetingOpen && selectedDistrict === null ? (
            <WorldRecapCard
              items={recapItems}
              locale={locale}
              onSelectItem={handleSelectRecapItem}
              onDismiss={handleDismissRecap}
            />
          ) : null}
          {approvalCardVisible ? (
            <WorldApprovalCard
              approvals={questBoardData.pendingApprovals}
              admiralOpenAsks={admiralLive.enabled ? admiralLive.openAsks : undefined}
              deps={deps}
              onOpenDrawer={handleOpenApprovals}
              onOpenAdmiralAsk={handleOpenAdmiralAsk}
              onFocusActor={handleFocusApprovalActor}
              onCollapse={handleCollapseApprovalCard}
            />
          ) : null}
          <WorldHud
            snapshot={snapshot}
            locale={locale}
            admiralLive={admiralLive}
            onOpenAdmiralCommandRoom={handleOpenAdmiralCommandRoom}
            reducedMotion={deps.isReducedMotion()}
            toastMessage={celebrationToast ?? toastMessage}
            toastKind={celebrationToast ? "celebration" : "info"}
            hideBottom={
              panelMode !== null
              || approvalsOpen
              || roundtableMeetingOpen
              || store.interactionMode !== "closed"
              || anyModalOpen
              || pondViewOpen
              || store.standupOpen
              || store.sittingAtCampfire
              || store.fishingPhase !== "idle"
              || store.cinemaMode
              || (store.overviewMode && !store.chatActive)
            }
            urgentQuestCount={questBoardData.totalUrgentCount}
            attentionItemsCount={attentionItemsCount}
            standupAgendaCount={standupAgendaEntries.length}
            pendingApprovalsCount={decisionSummary.approvalsCount}
            soonestApprovalExpiresAt={soonestApprovalExpiresAt}
            renderApprovalLifeRing={deps.renderApprovalLifeRing}
            approvalsOpen={approvalsOpen}
            approvalCardCollapsed={approvalCardCollapsed}
            activeQuestCount={activeQuestCount}
            onOpenApprovals={handleOpenApprovalChip}
            onOpenAttention={handleOpenAttention}
            anyModalOpen={anyModalOpen}
            unreadMailCount={unreadNewsMailCount}
            pendingMailCount={mailboxCounts.pendingDecisions}
            unreadNewsMailCount={mailboxCounts.unreadNews}
            villages={snapshot.villages}
            onFocusWorkingActor={handleFocusWorkingActor}
            onOnboardingHintVisibleChange={setOnboardingHintVisible}
            onResetWorldLocalData={handleResetWorldLocalData}
            weatherMode={store.weatherMode}
            onSelectWeather={handleSelectWeather}
            timeMode={store.timeMode}
            onSelectTimeMode={handleSelectTimeMode}
            onCreateCommodore={deps.openCreateCommodore}
            onStatusBanner={pushToast}
            onTestLevelUp={handleTestLevelUp}
            onTestRainbow={handleTestRainbow}
            onOpenWarRoom={handleOpenWarRoom}
            onOpenTrophyHall={handleOpenTrophyHallFromHud}
            trophyHallOpen={store.questBoardOpen && store.questBoardInitialTab === "completed"}
            trophyCompletedCount={questBoardData.trophyHall?.totalCompletedCount ?? questBoardData.completedMissions.length}
            onOpenRoutineBoard={handleOpenRoutineBoardFromHud}
            routineBoardOpen={routineBoardOpen}
            onOpenMemoryArchive={handleOpenMemoryArchiveFromHud}
            memoryArchiveOpen={store.warRoomOpen && warRoomInitialTab === "memory"}
            memoryTotalCount={memoryTotalCount}
            onOpenGazette={handleOpenGazette}
            onOpenMailbox={handleOpenMailbox}
            onRingParadeBell={handleRingParadeBell}
            onToggleCinemaMode={handleToggleCinemaMode}
            onStepCinemaSpotlight={handleStepCinemaSpotlight}
            onToggleCinemaPaused={handleToggleCinemaPaused}
            onToggleCinemaActiveOnly={handleToggleCinemaActiveOnly}
            onSelectCinemaSpotlight={handleSelectCinemaSpotlight}
            onChatCinemaSpotlight={handleChatCinemaSpotlight}
            onToggleBgm={handleToggleBgm}
            onOpenAdmiralCustomizer={handleOpenAdmiralCustomizer}
            onOpenVillageTool={id => {
              if (store.overviewMode || activeActivityRideId || activeActivitySession || effectiveSeat) {
                pushToast(locale === "en" ? "Return to the ground first." : "먼저 땅에 내려와 주세요.");
                return;
              }
              buildActivityActionContext(id, "tools").openOverlay();
            }}
            onOpenCustomizer={handleOpenAdmiralCustomizer}
            onTriggerEmote={handleTriggerEmote}
            onToggleControlsGuide={handleToggleControlsGuide}
            controlsGuideOpen={controlsGuideOpen}
            debugPanelVisible={debugPanelVisible}
          />
          {snapshot.villages.length === 0 && !store.photoMode && !store.cinemaMode && !anyModalOpen && !store.overviewMode && store.interactionMode === "closed" && !effectiveSeat && !activeActivitySession ? (
            <section
              className="the-world-empty-welcome"
              aria-label={t("theWorld.emptyWorld.title")}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="the-world-empty-welcome-icon" aria-hidden="true">
                <WorldIcon name="sparkle" size={20} tone="amber" />
              </div>
              <div className="the-world-empty-welcome-copy">
                <h3 className="the-world-empty-welcome-title">{t("theWorld.emptyWorld.title")}</h3>
                <p className="the-world-empty-welcome-desc">{t("theWorld.emptyWorld.desc")}</p>
              </div>
              <button
                type="button"
                className="the-world-primary-action"
                onClick={deps.openCreateCommodore}
              >
                <WorldIcon name="recruit" size={14} tone="inherit" />
                <span>{t("theWorld.emptyWorld.cta")}</span>
              </button>
            </section>
          ) : null}
          <WorldControlsGuide
            open={controlsGuideOpen}
            onClose={handleCloseControlsGuide}
            locale={locale}
            admiralEnabled={admiralLive.enabled}
          />
          <WorldStandupOverlay
            open={
              store.standupOpen
              && !store.photoMode
              && !store.cinemaMode
              && !anyModalOpen
              && !pondViewOpen
              && panelMode === null
              && !approvalsOpen
              && selectedDistrict === null
              && store.interactionMode === "closed"
            }
            sessionOpen={store.standupOpen}
            entries={visibleStandupEntries}
            allEntries={standupEntries}
            filterMode={effectiveStandupFilterMode}
            agendaCount={standupAgendaEntries.length}
            agendaApprovalsCount={decisionSummary.approvalsCount}
            agendaAttentionItemsCount={attentionItemsCount}
            unassignedApprovals={unassignedStandupApprovals}
            totalCommodoreCount={standupEntries.length}
            focusedCommodoreId={store.standupFocusedCommodoreId}
            clearedIds={standupClearedIds}
            celebratedCommodoreId={standupCelebratedId}
            deps={deps}
            locale={locale}
            onChangeFilter={handleChangeStandupFilter}
            onSelectCommodore={handleSelectStandupCommodore}
            onStepCommodore={handleStepStandupCommodore}
            onCheckOffCommodore={handleCheckOffStandupCommodore}
            onOpenChat={handleOpenStandupChat}
            onOpenObjective={handleOpenStandupObjective}
            onResetCleared={handleResetStandupCleared}
            onClose={handleCloseStandup}
          />
          <WorldStandupCompactBar
            open={
              store.standupOpen
              && !store.photoMode
              && !store.cinemaMode
              && !anyModalOpen
              && !pondViewOpen
              && panelMode !== null
              && !approvalsOpen
              && selectedDistrict === null
            }
            entries={compactStandupEntries}
            focusedCommodoreId={activeStandupChatCommodoreId ?? store.standupFocusedCommodoreId}
            clearedIds={standupClearedIds}
            celebratedCommodoreId={standupCelebratedId}
            locale={locale}
            onSelectCommodore={handleSelectStandupCommodore}
            onStepCommodore={handleStepStandupCommodore}
            onReturnToStandup={handleReturnToStandupFromChat}
          />
          <WorldChatLog
            actors={snapshot.actors}
            sharedTheaters={theaterAggregation.sharedTheaters}
            deps={deps}
            admiralEnabled={admiralLive.enabled}
            onOpenAdmiralCommandRoom={handleOpenAdmiralCommandRoom}
            hidden={
              panelMode !== null
              || approvalsOpen
              || roundtableMeetingOpen
              || anyModalOpen
              || store.cinemaMode
              || store.photoMode
              || store.standupOpen
              || pondViewOpen
              || store.interactionMode === "radial"
              || (store.sittingAtCampfire && !store.chatActive)
              || (store.fishingPhase !== "idle" && !store.chatActive)
              || (store.overviewMode && !store.chatActive)
            }
            onStatusBanner={pushToast}
            onFocusActor={handleFocusActorFromChatLog}
            onExecuteSlashCommand={handleExecuteSlashCommand}
          />
          {liveEventChip && store.minimapMode !== "expanded" && !store.photoMode && !store.cinemaMode && !anyModalOpen && !pondViewOpen && panelMode === null && !approvalsOpen && !roundtableMeetingOpen && selectedDistrict === null ? (
            <div
              className={`the-world-live-event-chip is-${liveEventChip.kind}${store.minimapCollapsed ? " is-minimap-collapsed" : ""}`}
              role="status"
              aria-live="polite"
              aria-label={t("theWorld.liveEvent.aria")}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="the-world-live-event-main"
                onClick={handleClickLiveEventChip}
              >
                <WorldIcon
                  name={liveEventChip.kind === "ask" ? "bell" : "trophy"}
                  size={13}
                  tone={liveEventChip.kind === "ask" ? "amber" : "teal"}
                />
                <span className="the-world-live-event-text">
                  {t(
                    liveEventChip.kind === "ask" ? "theWorld.liveEvent.askText" : "theWorld.liveEvent.doneText",
                    { name: liveEventChip.village.label },
                  )}
                </span>
                <span className="the-world-live-event-go">{t("theWorld.liveEvent.go")} →</span>
              </button>
              <button
                type="button"
                className="the-world-live-event-close"
                aria-label={t("theWorld.liveEvent.dismissAria")}
                onClick={dismissLiveEventChip}
              >
                <WorldIcon name="close" size={11} />
              </button>
            </div>
          ) : null}
          <WorldMinimap
            ref={minimapRef}
            clue={clue}
            onFollowClue={handleFollowClue}
            onClueBook={handleOpenStampBookFromCustomizer}
            onOpenWorkshop={openWorkshop}
            visible={minimapVisible}
            mode={store.minimapMode}
            villages={snapshot.villages}
            actors={snapshot.actors}
            selectedCommodoreId={selectedActor?.commodoreId ?? deps.getViewedCommodoreId()}
            pendingApprovals={questBoardData.pendingApprovals}
            taskforces={taskforces}
            pinnedDestinations={store.pinnedDestinations}
            operationFlag={operationFlag}
            locale={locale}
            onChangeMode={setMinimapMode}
            onWarpToPlaza={handleWarpToPlaza}
            onWarpToVillage={handleWarpFromGazette}
            onWarpToRegion={handleWarpToRegion}
            onWarpToOperationFlag={handleJumpToOperationFlag}
            onClickRoundtable={handleOpenRoundtable}
          />
          <WorldRoundtablePopover
            open={store.roundtableOpen}
            taskforces={taskforces}
            actors={snapshot.actors}
            activeTaskforceId={activeRoundtableTaskforceId}
            locale={locale}
            onOpenTaskforce={handleOpenTaskforceFromRoundtable}
            onCreateTaskforce={deps.openCreateTaskforce ? handleCreateTaskforceFromRoundtable : undefined}
            onOpenWarRoom={handleOpenWarRoomFromRoundtable}
            onClose={handleCloseRoundtable}
          />
          {store.gazetteOpen ? (
            <WorldGazette
              open
              snapshot={snapshot}
              questData={questBoardData}
              reportItems={mailboxReports}
              focusTodaySessions={store.focusTodaySessions}
              weatherMode={store.weatherMode}
              timeMode={store.timeMode}
              locale={locale}
              onWarpToVillage={handleWarpFromGazette}
              onTalkToCommodore={handleTalkFromGazette}
              onOpenPhotoStudio={handleOpenPhotoFromGazette}
              onOpenTrophyHall={handleOpenTrophyHall}
              onStatusBanner={pushToast}
              onClose={handleCloseGazette}
            />
          ) : null}
          {store.questBoardOpen ? (
            <WorldQuestBoardModal
              data={questBoardData}
              actors={snapshot.actors}
              villages={snapshot.villages}
              snapshot={snapshot}
              deps={deps}
              initialTab={store.questBoardInitialTab}
              initialCommodoreId={store.questBoardInitialCommodoreId}
              initialSection={store.questBoardInitialSection}
              onClose={handleCloseQuestBoard}
              onVisitCommodore={handleVisitQuestCommodore}
              onOpenDialogue={handleOpenDistrictDialogue}
              onInspectObjective={handleOpenDistrictObjective}
              onOpenObjectiveDetail={handleOpenConsoleObjectiveDetail}
              onWarpToVillage={handleWarpFromGazette}
              onWarpToWindmill={handleVisitWindmill}
              onWarpToDistrict={handleWarpToDistrict}
              onOpenWarRoom={handleOpenWarRoom}
              onOpenMailbox={handleOpenMailbox}
              onOpenGazette={handleOpenGazette}
              onOpenAttention={handleOpenAttention}
              onOpenApprovals={handleOpenApprovals}
              standupAgendaCount={standupAgendaEntries.length}
            />
          ) : null}
          {store.warRoomOpen ? (
            <WorldWarRoom
              snapshot={snapshot}
              deps={deps}
              questData={questBoardData}
              locale={locale}
              initialTab={warRoomInitialTab}
              sharedTheaterArcId={store.sharedTheaterArcId}
              onClose={handleCloseWarRoom}
              onRallyAll={handleRallyAll}
              onVisitVillage={handleVisitVillageFromWarRoom}
              onVisitWindmill={handleVisitWindmill}
              onVisitDistrict={handleWarpToDistrict}
              onToggleSharedArc={handleToggleSharedArc}
              onOpenCoOwnerRoundtable={
                deps.openCreateTaskforce
                  ? handleOpenCoOwnerRoundtableFromWarRoom
                  : undefined
              }
              onChatVillage={handleChatVillageFromWarRoom}
              onQuoteToCommodore={handleQuoteToCommodore}
              onConsolidationTriggered={handleMemoryConsolidationTriggered}
            />
          ) : null}
          {routineBoardOpen ? (
            <WorldRoutineBoardModal
              snapshot={snapshot}
              deps={deps}
              locale={locale}
              initialCommodoreId={routineBoardCommodoreId}
              onClose={handleCloseRoutineBoard}
              onVisitVillage={handleVisitWindmill}
              onOpenDialogue={handleOpenDistrictDialogue}
            />
          ) : null}
          {supplyOpen && store.collection ? (
            <WorldSupplyBox
              locale={locale}
              collection={store.collection}
              owned={store.wardrobe.owned}
              reducedMotion={reducedMotion}
              onClose={() => setSupplyOpen(false)}
              onWorkshop={openWorkshop}
            />
          ) : null}
          {store.collection && commodoreActors.map(actor => (
            <WorldOutfitReaction key={`${actor.id}:${actor.baseId}`} actor={actor}
              pending={store.collection?.reactions[actor.commodoreId!]} wardrobe={store.wardrobe}
              runtime={runtimeRef} locale={locale} reducedMotion={reducedMotion}
              focused={customizerFocusActorId === actor.id} />
          ))}
          <WorldPropUnlock locale={locale} onWear={wearNewProp} reducedMotion={reducedMotion}
            shownElsewhere={id => {
              const screen = challengeScreen(activeActivitySessionRef.current?.payload);
              return screen?.challenge === "result" && screen.rewards.some(prop => prop.id === id);
            }} />
          {store.stampBookOpen ? (
            <CollectionClueContext.Provider value={clueControl}>
            <WorldStampBook
              play={{
                onPhoto: () => {
                  handleCloseStampBook();
                  handleOpenPhotoFromGazette();
                },
                onFleet: snapshot.expeditions?.length ? () => {
                  handleCloseStampBook();
                  handleWarpTo(433, -31, locale === "en" ? "Expeditions" : "목표 원정대",
                    { exactLanding: true, lookAtX: 444, lookAtZ: -39 });
                } : undefined,
                locale,
                storage: activityStorage,
                onVisit: ({ destination, id }, label, sailingDay) => {
                  handleCloseStampBook();
                  if (!destination) {
                    challenge.controls(id).open(sailingDay);
                    return;
                  }
                  handleWarpTo(destination.worldX, destination.worldZ, label, { exactLanding: true });
                  if (sailingDay !== undefined && pendingFlightNavRef.current) {
                    pendingFlightNavRef.current = { ...pendingFlightNavRef.current, sailing: { id, day: sailingDay } };
                  }
                },
              }}
              collection={{
                villages: snapshot.villages,
                reducedMotion,
                initialPropId,
                onWear: wearNewProp,
                onVisit: id => {
                  const region = WORLD_REGION_SITES.find(site => site.id === id);
                  handleCloseStampBook();
                  if (region) handleWarpToRegion(region);
                  else handleWarpToPlaza();
                },
              }}
              open
              unlockedStamps={store.unlockedStamps}
              caughtFishCounts={store.caughtFishCounts}
              initialTab={stampBookInitialTab}
              locale={locale}
              onOpenCustomizer={handleOpenAdmiralCustomizer}
              onPondSplash={playPondSplash}
              onClose={handleCloseStampBook}
            />
            </CollectionClueContext.Provider>
          ) : null}
          {store.admiralCustomizerOpen ? (
            <WorldAdmiralCustomizer
              outfit={{
                actors: snapshot.actors,
                target: outfitTarget,
                onTarget: setOutfitTarget,
                onPreview: previewProp,
                onBook: handleOpenStampBookFromCustomizer,
              }}
              style={store.admiralStyle}
              locale={locale}
              onChangeStyle={handleChangeAdmiralStyle}
              onGiftHat={handleGiftHat}
              onPreviewChange={handlePreviewAdmiralChange}
              onLockedHint={pushToast}
              onOpenStampBook={handleOpenStampBookFromCustomizer}
              onClose={handleCloseAdmiralCustomizer}
            />
          ) : null}
          {selectedDistrict && store.interactionMode === "closed" && !anyModalOpen && !store.cinemaMode ? (
            <WorldDistrictInspector
              district={selectedDistrict}
              village={selectedVillage}
              commodoreActor={districtCommodoreActor}
              actors={snapshot.actors}
              linkedObjectives={districtLinkedObjectives}
              sharedTheater={selectedSharedTheater}
              sharedLinkedObjectives={sharedDistrictLinkedObjectives}
              sharedArcActive={
                Boolean(selectedSharedTheater && store.sharedTheaterArcId === selectedSharedTheater.theaterId)
              }
              locale={locale}
              refreshing={metricsLoading}
              districtNote={store.districtNotes[selectedDistrict.id] ?? ""}
              onClose={handleCloseDistrict}
              onRefreshMetrics={handleRefreshMetrics}
              onMentionCommodore={handleMentionCommodore}
              onInspectGitChanges={handleInspectDistrictGit}
              onTeleportToDistrict={handleTeleportToDistrict}
              onSelectDistrict={handleSelectDistrictFromInspector}
              onVisitCoOwnerDistrict={handleWarpToDistrict}
              onOpenCoOwnerRoundtable={
                deps.openCreateTaskforce
                  ? handleOpenCoOwnerRoundtable
                  : undefined
              }
              onToggleSharedArc={handleToggleSharedArc}
              onOpenDialogue={handleOpenDistrictDialogue}
              onFocusCommodore={handleFocusDistrictCommodore}
              onOpenOwnerInbox={handleOpenDistrictOwnerInbox}
              onOpenObjective={handleOpenDistrictObjective}
              onOrderObjective={handleOrderDistrictObjective}
              onSelectVillageBiome={handleSelectVillageBiome}
              onChangeNote={handleChangeDistrictNote}
              operationFlag={operationFlag}
              onDeployOperationFlag={handleDeployOperationFlag}
              onClearOperationFlag={handleClearOperationFlag}
              onStatusBanner={pushToast}
            />
          ) : null}
          {store.districtContextMenu && contextMenuDistrict && !store.photoMode && !store.cinemaMode && !anyModalOpen ? (
            <WorldDistrictQuickMenu
              district={contextMenuDistrict}
              clientX={store.districtContextMenu.clientX}
              clientY={store.districtContextMenu.clientY}
              hasOperationFlag={Boolean(
                operationFlag
                && (operationFlag.districtId === contextMenuDistrict.id
                  || (!operationFlag.districtId
                    && operationFlag.commodoreId === contextMenuDistrict.commodoreId)),
              )}
              locale={locale}
              onClose={handleCloseDistrictContextMenu}
              onPlantFlagAndOrder={handlePlantFlagAndOrder}
              onClearFlag={handleClearOperationFlag}
              onInspectDistrict={handleInspectFromQuickMenu}
              onOpenDialogue={handleOpenDistrictDialogue}
              onOpenGoals={handleOpenGoalsFromQuickMenu}
            />
          ) : null}
          <WorldPhotoStudio
            key={stageServer?.id}
            missions={() => runtimeRef.current?.photoMissions() ?? []}
            open={store.photoMode}
            locale={locale}
            snapshotPreview={store.photoSnapshotPreview}
            zoneLabel={store.currentZone?.label}
            villageCount={snapshot.villages.length}
            fov={store.photoFov}
            onChangeFov={setPhotoFov}
            onResetFov={resetPhotoFov}
            timeMode={store.timeMode}
            onChangeTimeMode={handleSelectTimeMode}
            weatherMode={store.weatherMode}
            onChangeWeatherMode={handleSelectWeather}
            onGroupPose={handlePhotoGroupPose}
            onCapture={handlePhotoCapture}
            onVisitGallery={() => {
              handlePhotoExit();
              handleWarpTo(GALLERY_SITE.approach.x, GALLERY_SITE.approach.z,
                locale === "en" ? "Gallery" : "소품 전시관",
                { exactLanding: true, lookAtX: GALLERY_SITE.door.x, lookAtZ: GALLERY_SITE.door.z });
            }}
            onExit={handlePhotoExit}
            onStatusBanner={pushToast}
          />
          <WorldEmoteWheel
            open={store.emoteWheelOpen}
            locale={locale}
            onSelectEmote={handleSelectAdmiralEmote}
            onClose={handleCloseEmoteWheel}
          />
          <WorldSkyCommand
            overviewMode={store.overviewMode && !store.photoMode && !store.cinemaMode && !anyModalOpen}
            hoverTarget={skyHoverTarget}
            quickMenu={store.skyQuickMenu}
            villages={snapshot.villages}
            actors={snapshot.actors}
            deps={deps}
            locale={locale}
            onCloseQuickMenu={handleCloseSkyQuickMenu}
            onAnswerAsk={handleSkyAnswerAsk}
            onDiveToTarget={handleSkyDiveToTarget}
            onOpenNotebook={handleSkyOpenNotebook}
            onStatusBanner={pushToast}
            operationFlag={operationFlag}
            onDeployOperationFlag={handleDeployOperationFlag}
            onClearOperationFlag={handleClearOperationFlag}
          />
          {store.interactionMode === "radial" && selectedActor ? (
            <WorldRadialMenu
              actor={selectedActor}
              anchorLabel={selectedAnchorLabel}
              isNear={store.nearActorId === selectedActor.id}
              deps={deps}
              onStatusBanner={pushToast}
              onOpenGiftTab={handleOpenGiftTab}
            />
          ) : null}
        </>
      ) : null}
      </div>
      {store.lifecycle === "open" ? (
        <>
          {store.mailboxOpen ? (
            <WorldMailbox
              invitation={invitation}
              onVisitRegion={handleWarpToRegion}
              open
              locale={locale}
              questData={questBoardData}
              snapshot={snapshot}
              deps={deps}
              reportItems={mailboxReports}
              consoleReadWatermarks={consoleReadWatermarks}
              onWarpToVillage={handleWarpFromMailbox}
              onOpenDialogue={handleTalkFromMailbox}
              onOpenWarRoom={handleOpenWarRoom}
              onOpenGazette={handleOpenGazette}
              onOpenAttention={handleOpenAttention}
              onOpenApprovals={handleOpenApprovals}
              onOpenTrophyHall={handleOpenTrophyHall}
              onOpenObjectiveDetail={handleOpenConsoleObjectiveDetail}
              onClose={handleCloseMailbox}
            />
          ) : null}
          {panelMode && (selectedActor || isAdmiralSelected) ? (
            <WorldPanelModal
              actor={isAdmiralSelected ? null : selectedActor}
              actors={snapshot.actors}
              mode={panelMode}
              inspectedObjectiveId={store.inspectedObjectiveId}
              deps={deps}
              admiralLive={admiralLive}
              pendingApprovals={questBoardData.pendingApprovals}
              onOpenAllApprovals={handleOpenApprovals}
              onSwitchActor={handleSwitchPanelActor}
              onDrilldownFromAdmiral={handleDrilldownFromAdmiral}
              onOpenObjectiveFromAdmiral={handleOpenObjectiveFromAdmiral}
              onOpenTaskforceFromAdmiral={handleOpenTaskforceFromAdmiral}
              onStatusBanner={pushToast}
            />
          ) : null}
          {activeRoundtableTaskforceId ? (
            <WorldRoundtableDrawer
              taskforceId={activeRoundtableTaskforceId}
              live={activeRoundtableLive}
              deps={deps}
              onSelectCommodore={handleSelectCommodoreFromRoundtable}
              onOpenObjective={handleOpenObjectiveFromRoundtable}
              onOpenInConsole={deps.openTaskforceInConsole ? handleOpenRoundtableInConsole : undefined}
              onDeleteTaskforce={deps.deleteTaskforceInConsole ? handleDeleteRoundtableTaskforce : undefined}
              onClose={handleCloseRoundtableMeeting}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
