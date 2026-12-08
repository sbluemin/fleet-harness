import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";

import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import {
  formatCommodoreStatusLabel,
  formatCommodoreStepLabel,
  isCommodoreActivelyWorking,
  resolveCommodoreStatusFromActor,
} from "../../shared/commodore-status-projection.js";
import {
  aggregateWorldTheaters,
  type WorldUniqueTheaterEntry,
} from "../../shared/world-theater-aggregation.js";
import {
  WORLD_CAMPFIRE_BENCH_POS,
  WORLD_ROUNDTABLE_POS,
  type WorldCameraMode,
  type WorldDistrictSpec,
  type WorldPlayerEmote,
  type WorldQuestApprovalSummary,
  type WorldSnapshot,
  type WorldTimeMode,
  type WorldVillageSpec,
  type WorldWeatherMode,
} from "../../shared/world-types.js";
import { MAILBOX_POS, PARADE_BELL_POS, STARLIGHT_POND_POS } from "../engine/meadow-scene.js";
import {
  playDistrictHover,
  playDistrictSelect,
  playOverviewToggle,
  playPhotoShutter,
  playWarp,
  setWorldAudioMuted,
} from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { countPendingApprovalsByCommodore } from "../standup/standup-status-adapter.js";
import {
  applyAmbiancePreset,
  closeAllHudPopovers,
  closeAllWorldModals,
  cycleGraphicsQuality,
  hasOpenWorldModal,
  openActorPanel,
  openAdmiralCustomizer,
  openCampaignBoard,
  openMailbox,
  openQuestBoard,
  openTrophyHall,
  openWarRoom,
  requestPlayerEmote,
  requestWorldTeleport,
  resetWorldProgressData,
  selectDistrict,
  setCinemaPickerOpen,
  setDebugPopoverOpen,
  setQuickJumpOpen,
  setToolsMenuOpen,
  setWeatherMode,
  setWeatherPopoverOpen,
  setWorldCameraMode,
  setWorldTimeMode,
  toggleAuroraEnabled,
  toggleBgm,
  toggleCampaignStarlightArcs,
  toggleCinemaActiveOnly,
  toggleCinemaMode,
  toggleCinemaPickerOpen,
  toggleEmoteWheel,
  toggleFocusTimer,
  toggleGazette,
  toggleOverviewMode,
  togglePhotoMode,
  togglePinnedDestination,
  toggleSharedTheaterArcId,
  toggleSoundMuted,
  toggleStampBook,
  triggerSkyLanternFestival,
  triggerWorldChoreography,
  useCurrentZone,
  usePinnedDestinations,
  useWorldStore,
  WORLD_STAMP_IDS,
} from "../world-store.js";
import {
  findMatchingAmbiancePreset,
  WORLD_AMBIANCE_PRESETS,
  type WorldAmbiancePreset,
} from "../world-ambiance-presets.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { guardDrawerDraft } from "./world-panel-modal.js";
import type { WorldLandmarkInteractTarget } from "./use-world-shortcuts.js";

const ONBOARDING_HINT_DISMISSED_KEY = "fleet.theWorld.onboardingHintDismissed.v1";

type FastTravelFilter = "all" | "shared" | "dirty" | "pinned" | "approval" | "attention" | "working";
type FastTravelViewMode = "commodores" | "districts";

/**
 * 마우스·터치 클릭(`detail > 0`) 후 HUD 버튼에 포커스가 남아 글로벌 `Enter`(월드 채팅) 단축키를
 * 가로채는 현상을 막는다. 키보드 `Tab`+`Enter`(`detail === 0`) 접근성 포커스는 유지한다.
 */
function blurIfPointerClick(event: MouseEvent<HTMLButtonElement>): void {
  if (event.detail > 0) {
    event.currentTarget.blur();
  }
}

function pinnedVillageKey(village: WorldVillageSpec): string {
  return `v:${village.commodoreId}`;
}

function pinnedDistrictKey(district: WorldDistrictSpec): string {
  return `d:${district.id}`;
}

function readOnboardingHintDismissed(): boolean {
  try {
    return (getOptionalScreenStorage()?.device.get(ONBOARDING_HINT_DISMISSED_KEY) ?? null) === "1";
  } catch {
    return false;
  }
}

function persistOnboardingHintDismissed(): void {
  try {
    getOptionalScreenStorage()?.device.set(ONBOARDING_HINT_DISMISSED_KEY, "1");
  } catch {
    // 저장소 접근 불가 환경에서는 메모리 상태만 유지한다.
  }
}

const TIME_MODES: readonly {
  readonly id: WorldTimeMode;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "realtime", key: "theWorld.hud.timeAuto", icon: "clock", tone: "cerulean" },
  { id: "day", key: "theWorld.hud.timeDay", icon: "sun", tone: "amber" },
  { id: "sunset", key: "theWorld.hud.timeSunset", icon: "sunset", tone: "rose" },
  { id: "night", key: "theWorld.hud.timeNight", icon: "moon", tone: "indigo" },
];

const CAMERA_MODES: readonly {
  readonly id: WorldCameraMode;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "follow", key: "theWorld.hud.cameraFollow", icon: "cameraFollow", tone: "teal" },
  { id: "orbit", key: "theWorld.hud.cameraOrbit", icon: "cameraOrbit", tone: "moss" },
];

const WEATHER_MODES: readonly {
  readonly id: WorldWeatherMode;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "clear", key: "theWorld.weather.clear", icon: "sun", tone: "amber" },
  { id: "sakura", key: "theWorld.weather.sakura", icon: "sakura", tone: "rose" },
  { id: "rain", key: "theWorld.weather.rain", icon: "rain", tone: "cerulean" },
  { id: "snow", key: "theWorld.weather.snow", icon: "snow", tone: "teal" },
];

export interface WorldWarpOptions {
  readonly lookAtX?: number | undefined;
  readonly lookAtZ?: number | undefined;
  readonly exactLanding?: boolean | undefined;
  readonly interactTarget?: WorldLandmarkInteractTarget | undefined;
}

interface PlazaLandmarkSpec {
  readonly id: "standup" | "mailbox" | "trophyHall" | "memoryArchive" | "campaigns" | "campfire" | "pond" | "fishing" | "roundtable";
  readonly labelKey: TheWorldMessageKey;
  readonly subKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly warpX: number;
  readonly warpZ: number;
  readonly lookAtX: number;
  readonly lookAtZ: number;
  readonly interactTarget?: WorldLandmarkInteractTarget | undefined;
  readonly keywords: string;
}

const PLAZA_LANDMARKS: readonly PlazaLandmarkSpec[] = [
  {
    id: "standup",
    labelKey: "theWorld.fastTravel.landmarkStandup",
    subKey: "theWorld.fastTravel.landmarkStandupSub",
    icon: "bell",
    tone: "amber",
    warpX: PARADE_BELL_POS.x,
    warpZ: PARADE_BELL_POS.z + 1.5,
    lookAtX: PARADE_BELL_POS.x,
    lookAtZ: PARADE_BELL_POS.z,
    interactTarget: "paradeBell",
    keywords: "아침 점호 소집 종 standup bell parade rally",
  },
  {
    id: "mailbox",
    labelKey: "theWorld.fastTravel.landmarkMailbox",
    subKey: "theWorld.fastTravel.landmarkMailboxSub",
    icon: "mail",
    tone: "teal",
    warpX: MAILBOX_POS.x,
    warpZ: MAILBOX_POS.z + 1.45,
    lookAtX: MAILBOX_POS.x,
    lookAtZ: MAILBOX_POS.z,
    interactTarget: "mailbox",
    keywords: "함대 우체통 편지 보고 소식 mailbox mail report",
  },
  {
    id: "trophyHall",
    labelKey: "theWorld.fastTravel.landmarkTrophyHall",
    subKey: "theWorld.fastTravel.landmarkTrophyHallSub",
    icon: "trophy",
    tone: "amber",
    warpX: 0,
    warpZ: -1.5,
    lookAtX: 0,
    lookAtZ: 0,
    keywords: "함대 전과관 전과 완료 보고 PR 결과물 후속 안건 trophy hall deliverables completed archive",
  },
  {
    id: "memoryArchive",
    labelKey: "theWorld.fastTravel.landmarkMemoryArchive",
    subKey: "theWorld.fastTravel.landmarkMemoryArchiveSub",
    icon: "memory",
    tone: "teal",
    warpX: 0,
    warpZ: -1.5,
    lookAtX: 0,
    lookAtZ: 0,
    keywords: "기억 서고 메모리 지식 교훈 구역 기억 비교 memory archive knowledge lessons recall",
  },
  {
    id: "campaigns",
    labelKey: "theWorld.fastTravel.landmarkCampaigns",
    subKey: "theWorld.fastTravel.landmarkCampaignsSub",
    icon: "crew",
    tone: "indigo",
    warpX: 0,
    warpZ: -1.5,
    lookAtX: 0,
    lookAtZ: 0,
    keywords: "합동 캠페인 초안 플레이북 태스크포스 joint campaign playbook draft",
  },
  {
    id: "campfire",
    labelKey: "theWorld.fastTravel.landmarkCampfire",
    subKey: "theWorld.fastTravel.landmarkCampfireSub",
    icon: "fire",
    tone: "amber",
    warpX: WORLD_CAMPFIRE_BENCH_POS.x,
    warpZ: WORLD_CAMPFIRE_BENCH_POS.z + 1.15,
    lookAtX: WORLD_CAMPFIRE_BENCH_POS.faceX,
    lookAtZ: WORLD_CAMPFIRE_BENCH_POS.faceZ,
    interactTarget: "campfire",
    keywords: "모닥불 불멍 휴식 벤치 campfire fire bench",
  },
  {
    id: "pond",
    labelKey: "theWorld.fastTravel.landmarkPond",
    subKey: "theWorld.fastTravel.landmarkPondSub",
    icon: "sparkle",
    tone: "cerulean",
    warpX: STARLIGHT_POND_POS.x + 0.1,
    warpZ: STARLIGHT_POND_POS.z + 2.55,
    lookAtX: STARLIGHT_POND_POS.x,
    lookAtZ: STARLIGHT_POND_POS.z,
    interactTarget: "pond",
    keywords: "별빛 연못 물고기 방생 pond starlight fish",
  },
  {
    id: "fishing",
    labelKey: "theWorld.fastTravel.landmarkFishing",
    subKey: "theWorld.fastTravel.landmarkFishingSub",
    icon: "compass",
    tone: "teal",
    warpX: 0,
    warpZ: 7.8,
    lookAtX: 0,
    lookAtZ: 10.54,
    interactTarget: "fishing",
    keywords: "시냇가 낚시터 낚시 강가 fishing brook stream",
  },
  {
    id: "roundtable",
    labelKey: "theWorld.fastTravel.landmarkRoundtable",
    subKey: "theWorld.fastTravel.landmarkRoundtableSub",
    icon: "crew",
    tone: "indigo",
    warpX: WORLD_ROUNDTABLE_POS.x + 1.8,
    warpZ: WORLD_ROUNDTABLE_POS.z + 2.6,
    lookAtX: WORLD_ROUNDTABLE_POS.x,
    lookAtZ: WORLD_ROUNDTABLE_POS.z,
    interactTarget: "roundtable",
    keywords: "합동 작전 원탁 태스크포스 회의 roundtable taskforce",
  },
];

export interface WorldFlightRingGuideProps {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly chevronRef: RefObject<HTMLSpanElement | null>;
  readonly distRef: RefObject<HTMLSpanElement | null>;
  readonly altRef?: RefObject<HTMLSpanElement | null> | undefined;
  readonly locale: ConsoleLocale | undefined;
}

/**
 * 별빛 비행 중 화면 가장자리에 표시되는 다음 황금 별빛 링 방향·거리 가이드.
 * Wave 2 `world-stage.tsx`에서 `ringGuideElRef` / `ringGuideChevronRef` / `ringGuideDistRef` / `ringGuideAltRef`를 연결해 사용한다.
 */
export const WorldFlightRingGuide = memo(function WorldFlightRingGuide({
  containerRef,
  chevronRef,
  distRef,
  altRef,
  locale,
}: WorldFlightRingGuideProps) {
  const t = getWorldT(locale);
  return (
    <div
      ref={containerRef}
      className="the-world-ring-guide-arrow"
      style={{ opacity: 0 }}
      aria-hidden="true"
    >
      <span ref={chevronRef} className="the-world-ring-guide-chevron">➤</span>
      <WorldIcon name="sparkle" size={12} tone="amber" />
      <span className="the-world-ring-guide-label">{t("theWorld.flight.ringGuideLabel")}</span>
      <span ref={distRef} className="the-world-ring-guide-dist">0m</span>
      {altRef ? <span ref={altRef} className="the-world-ring-guide-alt" style={{ display: "none" }} /> : null}
    </div>
  );
});

export interface WorldHudProps {
  readonly snapshot: WorldSnapshot;
  readonly locale: ConsoleLocale | undefined;
  readonly reducedMotion: boolean;
  readonly toastMessage: string | null;
  readonly toastKind?: "info" | "celebration" | undefined;
  readonly hideBottom: boolean;
  readonly urgentQuestCount?: number | undefined;
  readonly attentionItemsCount?: number | undefined;
  readonly standupAgendaCount?: number | undefined;
  readonly attentionCommodoreIds?: ReadonlySet<string> | undefined;
  readonly pendingApprovals?: readonly WorldQuestApprovalSummary[] | undefined;
  readonly pendingApprovalsCount?: number | undefined;
  readonly approvalCardCollapsed?: boolean | undefined;
  readonly activeQuestCount?: number | undefined;
  readonly onOpenApprovals?: (() => void) | undefined;
  readonly onOpenAttention?: (() => void) | undefined;
  readonly anyModalOpen?: boolean | undefined;
  readonly onCreateCommodore: () => void;
  readonly onStatusBanner: (msg: string) => void;
  readonly onTestLevelUp?: (() => void) | undefined;
  readonly onTestRainbow?: (() => void) | undefined;
  readonly onOpenWarRoom?: (() => void) | undefined;
  readonly onOpenTrophyHall?: (() => void) | undefined;
  readonly trophyHallOpen?: boolean | undefined;
  readonly trophyCompletedCount?: number | undefined;
  readonly onOpenRoutineBoard?: (() => void) | undefined;
  readonly routineBoardOpen?: boolean | undefined;
  readonly onOpenMemoryArchive?: (() => void) | undefined;
  readonly memoryArchiveOpen?: boolean | undefined;
  readonly memoryTotalCount?: number | undefined;
  readonly onOpenCampaignBoard?: (() => void) | undefined;
  readonly campaignBoardOpen?: boolean | undefined;
  readonly campaignTotalCount?: number | undefined;
  readonly onOpenAdmiralCustomizer?: (() => void) | undefined;
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly onSelectWeather?: ((mode: WorldWeatherMode) => void) | undefined;
  readonly timeMode?: WorldTimeMode | undefined;
  readonly onSelectTimeMode?: ((mode: WorldTimeMode) => void) | undefined;
  readonly onOpenCustomizer?: (() => void) | undefined;
  readonly onTriggerEmote?: ((emote: WorldPlayerEmote) => void) | undefined;
  readonly onToggleControlsGuide?: (() => void) | undefined;
  readonly controlsGuideOpen?: boolean | undefined;
  readonly onOpenGazette?: (() => void) | undefined;
  readonly onToggleCinemaMode?: (() => void) | undefined;
  readonly onStepCinemaSpotlight?: ((delta: -1 | 1) => void) | undefined;
  readonly onToggleCinemaPaused?: (() => void) | undefined;
  readonly onToggleCinemaActiveOnly?: (() => void) | undefined;
  readonly onSelectCinemaSpotlight?: ((key: string) => void) | undefined;
  readonly onChatCinemaSpotlight?: ((actorId: string) => void) | undefined;
  readonly onToggleBgm?: (() => void) | undefined;
  readonly unreadMailCount?: number | undefined;
  readonly pendingMailCount?: number | undefined;
  readonly unreadNewsMailCount?: number | undefined;
  readonly onOpenMailbox?: (() => void) | undefined;
  readonly onRingParadeBell?: (() => void) | undefined;
  readonly villages?: readonly WorldVillageSpec[] | undefined;
  readonly onWarpTo?: ((x: number, z: number, label: string, options?: WorldWarpOptions) => void) | undefined;
  readonly onWarpToDistrict?: ((district: WorldDistrictSpec, village: WorldVillageSpec) => void) | undefined;
  readonly onWarpAndChat?: ((village: WorldVillageSpec, district?: WorldDistrictSpec) => void) | undefined;
  readonly onFocusWorkingActor?: ((actorId: string) => void) | undefined;
  readonly onOnboardingHintVisibleChange?: ((visible: boolean) => void) | undefined;
  readonly fastTravelOpen?: boolean | undefined;
  readonly onToggleFastTravel?: (() => void) | undefined;
  readonly onResetWorldLocalData?: (() => void) | undefined;
  readonly debugPanelVisible?: boolean | undefined;
  readonly currentZoneLabel?: string | null | undefined;
  readonly currentZoneTone?: IdentityTone | null | undefined;
}

/**
 * 고대비 Starlight Glass 미니멀 게임 HUD.
 *
 * - 좌상단: 현재 체류 구역명 배지(클릭 시 빠른 이동 `G`)
 * - 우상단: 핵심 액션(`상황실` · `퀘스트` · `별빛 비행`) + 미확인 우편 배지 + `빠른 이동 [G]` + `도구 ▾` + `?` 가이드 + `콘솔`
 * - 모든 HUD 팝오버(`quickJump` · `tools` · `weather` · `debug`)는 `world-store.ts` 상태로 통합 관리되어
 *   `Esc` 입력 시 최상위 1겹만 닫고 더 월드 전체를 종료하지 않는다.
 * - 최초 진입 1회성 경량 조작 힌트(`localStorage` 닫기 기억)와 하단 좌측 이모트(1·2·3)·외형 퀵 바 제공.
 */
export const WorldHud = memo(function WorldHud({
  snapshot,
  locale,
  reducedMotion,
  toastMessage,
  toastKind = "info",
  hideBottom,
  urgentQuestCount,
  attentionItemsCount,
  standupAgendaCount,
  attentionCommodoreIds,
  pendingApprovals,
  pendingApprovalsCount,
  approvalCardCollapsed = false,
  activeQuestCount,
  onOpenApprovals,
  onOpenAttention,
  anyModalOpen: anyModalOpenProp,
  onCreateCommodore,
  onStatusBanner,
  onTestLevelUp,
  onTestRainbow,
  onOpenWarRoom,
  onOpenTrophyHall,
  trophyHallOpen = false,
  trophyCompletedCount,
  onOpenRoutineBoard,
  routineBoardOpen = false,
  onOpenMemoryArchive,
  memoryArchiveOpen = false,
  memoryTotalCount,
  onOpenCampaignBoard,
  campaignBoardOpen = false,
  campaignTotalCount,
  onOpenAdmiralCustomizer,
  weatherMode: weatherModeProp,
  onSelectWeather,
  timeMode: timeModeProp,
  onSelectTimeMode,
  onOpenCustomizer,
  onTriggerEmote,
  onToggleControlsGuide,
  controlsGuideOpen = false,
  onOpenGazette,
  onToggleCinemaMode,
  onStepCinemaSpotlight,
  onToggleCinemaPaused,
  onToggleCinemaActiveOnly,
  onSelectCinemaSpotlight,
  onChatCinemaSpotlight,
  onToggleBgm,
  unreadMailCount = 0,
  pendingMailCount,
  unreadNewsMailCount,
  onOpenMailbox,
  onRingParadeBell,
  villages: villagesProp,
  onWarpTo,
  onWarpToDistrict,
  onWarpAndChat,
  onFocusWorkingActor,
  onOnboardingHintVisibleChange,
  fastTravelOpen: fastTravelOpenProp,
  onToggleFastTravel,
  onResetWorldLocalData,
  debugPanelVisible = false,
  currentZoneLabel: currentZoneLabelProp,
  currentZoneTone: currentZoneToneProp,
}: WorldHudProps) {
  const store = useWorldStore();
  const currentZone = useCurrentZone();
  const pinnedDestinations = usePinnedDestinations();
  const pinnedSet = useMemo(() => new Set(pinnedDestinations), [pinnedDestinations]);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [fastTravelQuery, setFastTravelQuery] = useState("");
  const [fastTravelViewMode, setFastTravelViewMode] = useState<FastTravelViewMode>("commodores");
  const [fastTravelFilter, setFastTravelFilter] = useState<FastTravelFilter>("all");
  const [fastTravelActiveIdx, setFastTravelActiveIdx] = useState(0);
  const [expandedVillageIds, setExpandedVillageIds] = useState<ReadonlySet<string>>(() => new Set());
  const [listHasMoreBelow, setListHasMoreBelow] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(readOnboardingHintDismissed);
  const zoneAnchorRef = useRef<HTMLDivElement | null>(null);
  const hudTopRef = useRef<HTMLDivElement | null>(null);
  const cinemaPillRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!store.cinemaPickerOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (cinemaPillRef.current && event.target instanceof Node && cinemaPillRef.current.contains(event.target)) {
        return;
      }
      setCinemaPickerOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [store.cinemaPickerOpen]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fastTravelListRef = useRef<HTMLDivElement | null>(null);
  const workingCycleIdxRef = useRef(0);
  const t = getWorldT(locale);

  const modalBlocked = Boolean(anyModalOpenProp) || controlsGuideOpen || hasOpenWorldModal(store);
  const toolsOpen = store.toolsMenuOpen && !modalBlocked;
  const envOpen = store.weatherPopoverOpen && !modalBlocked;
  const debugOpen = store.debugPopoverOpen && !modalBlocked;
  const isFastTravelOpen = !modalBlocked && (
    fastTravelOpenProp !== undefined
      ? (fastTravelOpenProp || store.quickJumpOpen)
      : store.quickJumpOpen
  );

  // 상단 HUD 버튼으로 모달·팝오버를 열었다가 Escape 등으로 닫은 뒤 포인터가 버튼 위에
  // 그대로 머물러 있어 :hover 흰색 강조 잔상이 남는 현상을 다음 실제 포인터 이동 전까지 억제한다.
  const hudOverlayActive = modalBlocked || toolsOpen || envOpen || debugOpen;
  const prevHudOverlayActiveRef = useRef(hudOverlayActive);
  const lastHudPointerRef = useRef<{ x: number; y: number } | null>(null);
  const [hudHoverSuppressed, setHudHoverSuppressed] = useState(false);

  useEffect(() => {
    const wasActive = prevHudOverlayActiveRef.current;
    prevHudOverlayActiveRef.current = hudOverlayActive;
    if (wasActive && !hudOverlayActive) {
      setHudHoverSuppressed(true);
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement && hudTopRef.current?.contains(activeEl)) {
        activeEl.blur();
      }
    }
  }, [hudOverlayActive]);

  useEffect(() => {
    if (!hudHoverSuppressed) return;
    let origin = lastHudPointerRef.current;
    const onPointerMove = (event: PointerEvent) => {
      if (!origin) {
        origin = { x: event.clientX, y: event.clientY };
        return;
      }
      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) >= 3) {
        setHudHoverSuppressed(false);
      }
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => window.removeEventListener("pointermove", onPointerMove);
  }, [hudHoverSuppressed]);

  const effectiveApprovalsCount = Math.max(0, pendingApprovalsCount ?? 0);
  const effectiveAttentionCount = attentionItemsCount !== undefined
    ? Math.max(0, attentionItemsCount)
    : Math.max(0, (urgentQuestCount ?? snapshot.attentionCount) - effectiveApprovalsCount);
  const effectiveStandupBadgeCount = standupAgendaCount !== undefined
    ? Math.max(0, standupAgendaCount)
    : effectiveAttentionCount;
  const effectiveActiveQuestCount = Math.max(0, activeQuestCount ?? 0);
  const hasSplitMailCounts = pendingMailCount !== undefined || unreadNewsMailCount !== undefined;
  const effectiveUnreadNewsMail = Math.max(
    0,
    hasSplitMailCounts ? (unreadNewsMailCount ?? 0) : unreadMailCount,
  );
  const mailboxButtonAria = effectiveUnreadNewsMail > 0
    ? t("theWorld.mailbox.hudAriaWithCounts", {
        unread: effectiveUnreadNewsMail,
      })
    : t("theWorld.hud.mailboxAria");
  const effectiveVillages = villagesProp ?? snapshot.villages;
  const attentionActor = snapshot.actors.find((a) => a.needsAttention) ?? null;
  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, (typeof snapshot.actors)[number]>();
    for (const actor of snapshot.actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [snapshot.actors]);
  const renderCommodoreAvatar = (
    commodoreId: string,
    fallbackLabel: string,
    fallbackTone: IdentityTone,
    size: number,
    options?: {
      readonly hideBadge?: boolean;
      readonly fallbackState?: "idle" | "running" | "error";
    },
  ) => {
    const resolvedActor = actorByCommodoreId.get(commodoreId);
    return (
      <span
        className={`the-world-fast-travel-avatar${size <= 18 ? " is-chip" : ""}`}
        aria-hidden="true"
      >
        <MongleAvatar
          base={resolvedActor?.baseId ?? 1}
          tone={resolvedActor?.tone ?? fallbackTone}
          role={resolvedActor?.role ?? "commodore"}
          state={resolvedActor?.state ?? options?.fallbackState ?? "idle"}
          activity={resolvedActor?.activity ?? null}
          size={size}
          label={resolvedActor?.name ?? fallbackLabel}
          hideBadge={options?.hideBadge ?? false}
          decorative
        />
      </span>
    );
  };
  const villageByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const village of effectiveVillages) {
      map.set(village.commodoreId, village);
    }
    return map;
  }, [effectiveVillages]);
  const workingActors = useMemo(
    () => snapshot.actors.filter((a) => {
      if (a.role !== "commodore") return false;
      const village = a.commodoreId ? villageByCommodoreId.get(a.commodoreId) : undefined;
      return isCommodoreActivelyWorking({
        actor: a,
        villageWorkStep: village?.workStep,
        districtActiveWorkSteps: village?.districts.map((d) => d.activeWorkStep),
      });
    }),
    [snapshot.actors, villageByCommodoreId],
  );

  const activeWeather = weatherModeProp ?? store.weatherMode;
  const activeTime = timeModeProp ?? store.timeMode;
  const activeWeatherMeta = WEATHER_MODES.find((w) => w.id === activeWeather) ?? WEATHER_MODES[0]!;
  const plazaLabel = t("theWorld.projection.plazaLabel");

  const resolvedZoneLabel = currentZoneLabelProp ?? currentZone?.label ?? plazaLabel;
  const resolvedZoneTone = currentZoneToneProp ?? currentZone?.tone ?? "amber";
  const resolvedZoneActor = useMemo(() => {
    if (currentZone?.kind === "village" && currentZone.villageId) {
      const village = effectiveVillages.find((v) => v.id === currentZone.villageId);
      if (village) {
        return actorByCommodoreId.get(village.commodoreId) ?? null;
      }
    }
    if (resolvedZoneLabel !== plazaLabel) {
      const byLabel = effectiveVillages.find((v) => v.label === resolvedZoneLabel);
      if (byLabel) {
        return actorByCommodoreId.get(byLabel.commodoreId) ?? null;
      }
    }
    return null;
  }, [actorByCommodoreId, currentZone?.kind, currentZone?.villageId, effectiveVillages, plazaLabel, resolvedZoneLabel]);

  const theaterAggregation = useMemo(
    () => aggregateWorldTheaters(effectiveVillages),
    [effectiveVillages],
  );
  const totalDistrictCount = theaterAggregation.uniqueDistrictCount;

  // Prop-driven fastTravelOpen과 스토어 quickJumpOpen 동기화
  useEffect(() => {
    if (fastTravelOpenProp === undefined) return;
    if (fastTravelOpenProp && !store.quickJumpOpen) {
      setQuickJumpOpen(true);
    } else if (!fastTravelOpenProp && store.quickJumpOpen) {
      setQuickJumpOpen(false);
    }
  }, [fastTravelOpenProp, store.quickJumpOpen]);

  useEffect(() => {
    if (!debugPanelVisible && debugOpen) {
      setDebugPopoverOpen(false);
    }
  }, [debugOpen, debugPanelVisible]);

  useEffect(() => {
    if (!toolsOpen && resetConfirmOpen) {
      setResetConfirmOpen(false);
    }
  }, [resetConfirmOpen, toolsOpen]);

  useEffect(() => {
    if (isFastTravelOpen) {
      const id = window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(id);
    }
    setFastTravelQuery("");
    setFastTravelFilter("all");
    return undefined;
  }, [isFastTravelOpen]);

  const closeAllPopovers = useCallback(() => {
    const hadFastTravelProp = fastTravelOpenProp === true;
    closeAllHudPopovers();
    if (hadFastTravelProp && onToggleFastTravel) {
      onToggleFastTravel();
    }
    const active = document.activeElement;
    if (
      active instanceof HTMLElement
      && (hudTopRef.current?.contains(active) || zoneAnchorRef.current?.contains(active))
    ) {
      active.blur();
    }
  }, [fastTravelOpenProp, onToggleFastTravel]);

  const guardDrawerDraftBeforeSwitch = useCallback((): boolean => {
    const anchor = hudTopRef.current ?? zoneAnchorRef.current;
    if (guardDrawerDraft(anchor, onStatusBanner, t)) return true;
    closeAllPopovers();
    return false;
  }, [closeAllPopovers, onStatusBanner, t]);

  const handleToggleFastTravel = useCallback(() => {
    if (!isFastTravelOpen && modalBlocked) return;
    playDistrictHover();
    if (isFastTravelOpen) {
      setQuickJumpOpen(false);
      if (fastTravelOpenProp === true && onToggleFastTravel) {
        onToggleFastTravel();
      }
    } else {
      setQuickJumpOpen(true);
      if (fastTravelOpenProp === false && onToggleFastTravel) {
        onToggleFastTravel();
      }
    }
  }, [fastTravelOpenProp, isFastTravelOpen, modalBlocked, onToggleFastTravel]);

  const anyHudPopoverOpen = toolsOpen || envOpen || debugOpen || isFastTravelOpen;
  usePopupDismiss({
    open: anyHudPopoverOpen,
    surfaceRef: isFastTravelOpen ? zoneAnchorRef : hudTopRef,
    anchorRefs: [zoneAnchorRef, hudTopRef],
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      if (reason === "escape" && isFastTravelOpen && fastTravelQuery.trim().length > 0) {
        setFastTravelQuery("");
        return;
      }
      closeAllPopovers();
    },
  });

  // 빠른 이동 검색 · 즐겨찾기 · 상태 필터링 (광장 + 랜드마크 + 사령관 + 개별 구역 통합)
  const normalizedQuery = fastTravelQuery.trim().toLowerCase();
  const showPlazaResult = fastTravelFilter === "all" && (
    normalizedQuery.length === 0
    || plazaLabel.toLowerCase().includes(normalizedQuery)
    || "hq".includes(normalizedQuery)
    || "plaza".includes(normalizedQuery)
  );

  const filteredLandmarks = useMemo(() => {
    if (fastTravelFilter !== "all") return [] as readonly PlazaLandmarkSpec[];
    if (!normalizedQuery) return PLAZA_LANDMARKS;
    return PLAZA_LANDMARKS.filter((lm) => {
      const label = t(lm.labelKey).toLowerCase();
      const sub = t(lm.subKey).toLowerCase();
      return (
        label.includes(normalizedQuery)
        || sub.includes(normalizedQuery)
        || lm.keywords.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [fastTravelFilter, normalizedQuery, t]);

  const pendingApprovalCountByCommodoreId = useMemo(
    () => countPendingApprovalsByCommodore(pendingApprovals),
    [pendingApprovals],
  );

  const fastTravelFilterCounts = useMemo(() => {
    if (fastTravelViewMode === "districts") {
      let sharedCount = 0;
      let dirtyCount = 0;
      let pinnedCount = 0;
      let attentionCount = 0;
      let workingCount = 0;
      for (const entry of theaterAggregation.uniqueTheaters) {
        if (entry.isShared) sharedCount += 1;
        if (entry.git?.state === "git" && entry.git.dirtyCount > 0) dirtyCount += 1;
        const hasPinnedOwner = entry.owners.some(
          (owner) => pinnedSet.has(pinnedDistrictKey(owner.district)) || pinnedSet.has(pinnedVillageKey(owner.village)),
        );
        if (hasPinnedOwner) pinnedCount += 1;
        if (entry.needsAttention || entry.hasError) attentionCount += 1;
        if (entry.activeWorkStep) workingCount += 1;
      }
      return { sharedCount, dirtyCount, pinnedCount, approvalCount: 0, attentionCount, workingCount };
    }
    let pinnedCount = 0;
    let approvalCount = 0;
    let attentionCount = 0;
    let workingCount = 0;
    for (const village of effectiveVillages) {
      const actor = actorByCommodoreId.get(village.commodoreId);
      const actorStatus = actor ? resolveCommodoreStatusFromActor(actor) : null;
      const villagePinned = pinnedSet.has(pinnedVillageKey(village));
      const hasPinnedDistrict = village.districts.some((d) => pinnedSet.has(pinnedDistrictKey(d)));
      if (villagePinned || hasPinnedDistrict) pinnedCount += 1;
      if ((pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0) > 0) {
        approvalCount += 1;
      }
      if (
        attentionCommodoreIds?.has(village.commodoreId)
        || actorStatus?.kind === "decision"
        || actorStatus?.kind === "error"
        || village.hasError
        || village.needsAttention
        || village.openAsksCount > 0
        || village.districts.some((d) => d.needsAttention)
      ) {
        attentionCount += 1;
      }
      if (
        isCommodoreActivelyWorking({
          actor,
          villageWorkStep: village.workStep,
          districtActiveWorkSteps: village.districts.map((d) => d.activeWorkStep),
        })
      ) {
        workingCount += 1;
      }
    }
    return { sharedCount: 0, dirtyCount: 0, pinnedCount, approvalCount, attentionCount, workingCount };
  }, [actorByCommodoreId, attentionCommodoreIds, effectiveVillages, fastTravelViewMode, pendingApprovalCountByCommodoreId, pinnedSet, theaterAggregation.uniqueTheaters]);

  useEffect(() => {
    if (fastTravelFilter === "approval" && fastTravelFilterCounts.approvalCount === 0) {
      setFastTravelFilter("all");
    }
  }, [fastTravelFilter, fastTravelFilterCounts.approvalCount]);

  const showFastTravelFilters =
    (fastTravelViewMode === "districts" && theaterAggregation.uniqueDistrictCount > 0)
    || fastTravelFilterCounts.sharedCount > 0
    || fastTravelFilterCounts.dirtyCount > 0
    || fastTravelFilterCounts.pinnedCount > 0
    || fastTravelFilterCounts.approvalCount > 0
    || fastTravelFilterCounts.attentionCount > 0
    || fastTravelFilterCounts.workingCount > 0
    || fastTravelFilter !== "all";

  const filteredVillages = useMemo(() => {
    const sortDistrictsPinnedFirst = (districts: readonly WorldDistrictSpec[]) => {
      if (pinnedSet.size === 0) return districts;
      return [...districts].sort((a, b) => {
        const aPin = pinnedSet.has(pinnedDistrictKey(a)) ? 1 : 0;
        const bPin = pinnedSet.has(pinnedDistrictKey(b)) ? 1 : 0;
        return bPin - aPin;
      });
    };

    const results: {
      readonly village: WorldVillageSpec;
      readonly matchedDistricts: readonly WorldDistrictSpec[];
      readonly villageMatched: boolean;
      readonly hasPinned: boolean;
      readonly hasPinnedDistrict: boolean;
    }[] = [];

    for (const village of effectiveVillages) {
      const actor = actorByCommodoreId.get(village.commodoreId);
      const actorStatus = actor ? resolveCommodoreStatusFromActor(actor) : null;
      const villagePinned = pinnedSet.has(pinnedVillageKey(village));
      const pinnedDistricts = village.districts.filter((d) => pinnedSet.has(pinnedDistrictKey(d)));
      const hasPinnedDistrict = pinnedDistricts.length > 0;
      const villageApproval = (pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0) > 0;
      const villageAttention =
        attentionCommodoreIds?.has(village.commodoreId) === true
        || actorStatus?.kind === "decision"
        || actorStatus?.kind === "error"
        || village.hasError
        || village.needsAttention
        || village.openAsksCount > 0
        || village.districts.some((d) => d.needsAttention);
      const villageWorking = isCommodoreActivelyWorking({
        actor,
        villageWorkStep: village.workStep,
        districtActiveWorkSteps: village.districts.map((d) => d.activeWorkStep),
      });

      if (fastTravelFilter === "pinned" && !villagePinned && !hasPinnedDistrict) continue;
      if (fastTravelFilter === "approval" && !villageApproval) continue;
      if (fastTravelFilter === "attention" && !villageAttention) continue;
      if (fastTravelFilter === "working" && !villageWorking) continue;

      const baseDistricts =
        fastTravelFilter === "pinned" && !villagePinned
          ? pinnedDistricts
          : village.districts;

      if (!normalizedQuery) {
        results.push({
          village,
          matchedDistricts: sortDistrictsPinnedFirst(baseDistricts),
          villageMatched: true,
          hasPinned: villagePinned || hasPinnedDistrict,
          hasPinnedDistrict,
        });
        continue;
      }

      const villageMatched = village.label.toLowerCase().includes(normalizedQuery);
      const matchedDistricts = baseDistricts.filter((d) =>
        d.label.toLowerCase().includes(normalizedQuery)
        || d.theaterId.toLowerCase().includes(normalizedQuery),
      );
      if (villageMatched || matchedDistricts.length > 0) {
        results.push({
          village,
          matchedDistricts: sortDistrictsPinnedFirst(
            villageMatched && matchedDistricts.length === 0 ? baseDistricts : matchedDistricts,
          ),
          villageMatched,
          hasPinned: villagePinned || hasPinnedDistrict,
          hasPinnedDistrict,
        });
      }
    }

    if (pinnedSet.size > 0) {
      results.sort((a, b) => {
        const aDirect = pinnedSet.has(pinnedVillageKey(a.village)) ? 2 : a.hasPinnedDistrict ? 1 : 0;
        const bDirect = pinnedSet.has(pinnedVillageKey(b.village)) ? 2 : b.hasPinnedDistrict ? 1 : 0;
        return bDirect - aDirect;
      });
    }

    return results;
  }, [actorByCommodoreId, attentionCommodoreIds, effectiveVillages, fastTravelFilter, normalizedQuery, pendingApprovalCountByCommodoreId, pinnedSet]);

  const filteredUniqueTheaters = useMemo<readonly WorldUniqueTheaterEntry[]>(() => {
    const out: WorldUniqueTheaterEntry[] = [];
    for (const entry of theaterAggregation.uniqueTheaters) {
      const hasPinnedOwner = entry.owners.some(
        (owner) => pinnedSet.has(pinnedDistrictKey(owner.district)) || pinnedSet.has(pinnedVillageKey(owner.village)),
      );
      if (fastTravelFilter === "shared" && !entry.isShared) continue;
      if (fastTravelFilter === "dirty" && !(entry.git?.state === "git" && entry.git.dirtyCount > 0)) continue;
      if (fastTravelFilter === "pinned" && !hasPinnedOwner) continue;
      if (fastTravelFilter === "attention" && !entry.needsAttention && !entry.hasError) continue;
      if (fastTravelFilter === "working" && !entry.activeWorkStep) continue;
      if (normalizedQuery) {
        const matchesLabel = entry.label.toLowerCase().includes(normalizedQuery);
        const matchesId = entry.theaterId.toLowerCase().includes(normalizedQuery);
        const matchesBranch =
          entry.git?.state === "git"
          && Boolean(entry.git.branch)
          && entry.git.branch!.toLowerCase().includes(normalizedQuery);
        const matchesOwner = entry.owners.some((o) => o.commodoreName.toLowerCase().includes(normalizedQuery));
        if (!matchesLabel && !matchesId && !matchesBranch && !matchesOwner) continue;
      }
      out.push(entry);
    }
    if (pinnedSet.size > 0) {
      out.sort((a, b) => {
        const aPin = a.owners.some((o) => pinnedSet.has(pinnedDistrictKey(o.district))) ? 1 : 0;
        const bPin = b.owners.some((o) => pinnedSet.has(pinnedDistrictKey(o.district))) ? 1 : 0;
        return bPin - aPin;
      });
    }
    return out;
  }, [fastTravelFilter, normalizedQuery, pinnedSet, theaterAggregation.uniqueTheaters]);

  const fastTravelNavItems = useMemo(() => {
    const items: (
      | { readonly key: "plaza"; readonly kind: "plaza" }
      | { readonly key: string; readonly kind: "landmark"; readonly landmark: PlazaLandmarkSpec }
      | {
          readonly key: string;
          readonly kind: "village";
          readonly village: WorldVillageSpec;
          readonly warpX: number;
          readonly warpZ: number;
        }
      | {
          readonly key: string;
          readonly kind: "district";
          readonly village: WorldVillageSpec;
          readonly district: WorldDistrictSpec;
        }
      | {
          readonly key: string;
          readonly kind: "atlasTheater";
          readonly entry: WorldUniqueTheaterEntry;
        }
    )[] = [];
    if (fastTravelViewMode === "districts") {
      for (const entry of filteredUniqueTheaters) {
        items.push({ key: `atlas:${entry.theaterId}`, kind: "atlasTheater", entry });
      }
      return items;
    }
    if (showPlazaResult) {
      items.push({ key: "plaza", kind: "plaza" });
    }
    for (const landmark of filteredLandmarks) {
      items.push({ key: `lm:${landmark.id}`, kind: "landmark", landmark });
    }
    for (const { village, matchedDistricts, hasPinnedDistrict } of filteredVillages) {
      const warpX = village.x + Math.cos(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
      const warpZ = village.z + Math.sin(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
      items.push({ key: `v:${village.id}`, kind: "village", village, warpX, warpZ });
      const isExpanded =
        (normalizedQuery.length > 0 && matchedDistricts.length > 0)
        || (fastTravelFilter === "pinned" && hasPinnedDistrict)
        || expandedVillageIds.has(village.id);
      if (isExpanded && matchedDistricts.length > 0) {
        for (const district of matchedDistricts) {
          items.push({ key: `d:${district.id}`, kind: "district", village, district });
        }
      }
    }
    return items;
  }, [
    expandedVillageIds,
    fastTravelFilter,
    fastTravelViewMode,
    filteredLandmarks,
    filteredUniqueTheaters,
    filteredVillages,
    normalizedQuery.length,
    showPlazaResult,
  ]);

  const fastTravelIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < fastTravelNavItems.length; i += 1) {
      map.set(fastTravelNavItems[i]!.key, i);
    }
    return map;
  }, [fastTravelNavItems]);

  // 검색어나 팝오버 열림 상태가 바뀌면 가장 적합한 항목(랜드마크/구역 단독 일치 시 해당 항목, 아니면 최상단)에 커서를 맞춘다.
  useEffect(() => {
    if (!isFastTravelOpen) {
      setFastTravelActiveIdx(0);
      return;
    }
    if (fastTravelViewMode === "districts") {
      setFastTravelActiveIdx(0);
      return;
    }
    if (normalizedQuery.length > 0) {
      if (filteredLandmarks.length > 0 && !showPlazaResult && filteredVillages.length === 0) {
        const lmIdx = fastTravelIndexByKey.get(`lm:${filteredLandmarks[0]!.id}`);
        if (lmIdx !== undefined) {
          setFastTravelActiveIdx(lmIdx);
          return;
        }
      }
      if (filteredVillages.length > 0) {
        const first = filteredVillages[0]!;
        if (!first.villageMatched && first.matchedDistricts.length > 0) {
          const dIdx = fastTravelIndexByKey.get(`d:${first.matchedDistricts[0]!.id}`);
          if (dIdx !== undefined) {
            setFastTravelActiveIdx(dIdx);
            return;
          }
        }
        const vIdx = fastTravelIndexByKey.get(`v:${first.village.id}`);
        if (vIdx !== undefined) {
          setFastTravelActiveIdx(vIdx);
          return;
        }
      }
    }
    setFastTravelActiveIdx(0);
  }, [fastTravelIndexByKey, fastTravelViewMode, filteredLandmarks, filteredVillages, isFastTravelOpen, normalizedQuery, showPlazaResult]);

  useEffect(() => {
    if (fastTravelNavItems.length === 0) return;
    if (fastTravelActiveIdx >= fastTravelNavItems.length) {
      setFastTravelActiveIdx(fastTravelNavItems.length - 1);
    }
  }, [fastTravelActiveIdx, fastTravelNavItems.length]);

  const scrollFastTravelActiveIntoView = useCallback((idx: number) => {
    const listEl = fastTravelListRef.current;
    if (!listEl) return;
    const target = listEl.querySelector<HTMLElement>(`[data-ft-idx="${idx}"]`);
    target?.scrollIntoView({ block: "nearest" });
  }, []);

  const updateListScrollHint = useCallback(() => {
    const el = fastTravelListRef.current;
    if (!el) {
      setListHasMoreBelow(false);
      return;
    }
    setListHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 6);
  }, []);

  useEffect(() => {
    if (!isFastTravelOpen) {
      setListHasMoreBelow(false);
      return;
    }
    const id = window.requestAnimationFrame(updateListScrollHint);
    return () => window.cancelAnimationFrame(id);
  }, [expandedVillageIds, fastTravelViewMode, filteredUniqueTheaters, filteredVillages, isFastTravelOpen, updateListScrollHint]);

  const handleWarpDestination = (
    x: number,
    z: number,
    label: string,
    _toastText?: string,
    options?: WorldWarpOptions,
  ) => {
    if (!guardDrawerDraftBeforeSwitch()) return;
    closeAllPopovers();
    playWarp();
    if (onWarpTo) {
      onWarpTo(x, z, label, options);
    } else {
      closeAllWorldModals();
      requestWorldTeleport(x, z, options);
    }
  };

  const handleWarpDistrict = (district: WorldDistrictSpec, village: WorldVillageSpec) => {
    if (!guardDrawerDraftBeforeSwitch()) return;
    closeAllPopovers();
    playWarp();
    if (onWarpToDistrict) {
      onWarpToDistrict(district, village);
      return;
    }
    const approachX = village.x + Math.cos(village.gateAngle) * Math.max(2.0, village.radius * 0.42);
    const approachZ = village.z + Math.sin(village.gateAngle) * Math.max(2.0, village.radius * 0.42);
    if (onWarpTo) {
      onWarpTo(approachX, approachZ, `${village.label} · ${district.label}`);
    } else {
      closeAllWorldModals();
      requestWorldTeleport(approachX, approachZ);
    }
    selectDistrict(district.id);
  };

  const handleSelectLandmark = (landmark: PlazaLandmarkSpec) => {
    if (!guardDrawerDraftBeforeSwitch()) return;
    closeAllPopovers();
    if (landmark.id === "standup" && onRingParadeBell) {
      playDistrictSelect();
      onRingParadeBell();
      return;
    }
    if (landmark.id === "trophyHall") {
      if (onOpenTrophyHall) {
        onOpenTrophyHall();
      } else {
        playDistrictSelect();
        openTrophyHall();
      }
      return;
    }
    if (landmark.id === "memoryArchive") {
      if (onOpenMemoryArchive) {
        onOpenMemoryArchive();
      } else if (onOpenWarRoom) {
        onOpenWarRoom();
      } else {
        playDistrictSelect();
        openWarRoom();
      }
      return;
    }
    if (landmark.id === "campaigns") {
      if (onOpenCampaignBoard) {
        onOpenCampaignBoard();
      } else {
        playDistrictSelect();
        openCampaignBoard();
      }
      return;
    }
    handleWarpDestination(landmark.warpX, landmark.warpZ, t(landmark.labelKey), undefined, {
      lookAtX: landmark.lookAtX,
      lookAtZ: landmark.lookAtZ,
      exactLanding: true,
      ...(landmark.interactTarget ? { interactTarget: landmark.interactTarget } : {}),
    });
  };

  const handleWarpAndChat = (village: WorldVillageSpec, district?: WorldDistrictSpec) => {
    if (!guardDrawerDraftBeforeSwitch()) return;
    closeAllPopovers();
    playWarp();
    if (onWarpAndChat) {
      onWarpAndChat(village, district);
      return;
    }
    closeAllWorldModals();
    const wx = district ? district.x : village.x + Math.cos(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
    const wz = district ? district.z : village.z + Math.sin(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
    requestWorldTeleport(wx, wz);
    openActorPanel(`commodore:${village.commodoreId}`, "chat", null);
  };

  const toggleVillageDistricts = (villageId: string) => {
    playDistrictHover();
    setExpandedVillageIds((prev) => {
      const next = new Set(prev);
      if (next.has(villageId)) next.delete(villageId);
      else next.add(villageId);
      return next;
    });
  };

  const handleTogglePin = (key: string, _label: string) => {
    playDistrictSelect();
    togglePinnedDestination(key);
  };

  const handleConfirmResetProgress = () => {
    resetWorldProgressData();
    onResetWorldLocalData?.();
    setResetConfirmOpen(false);
    closeAllPopovers();
    playDistrictSelect();
    onStatusBanner(t("theWorld.hud.resetToast"));
  };

  const handleOpenMailbox = () => {
    if (!store.mailboxOpen && !guardDrawerDraftBeforeSwitch()) return;
    closeAllPopovers();
    playDistrictSelect();
    if (onOpenMailbox) onOpenMailbox();
    else openMailbox();
  };

  const handleSelectWeather = (mode: WorldWeatherMode) => {
    playDistrictHover();
    if (onSelectWeather) onSelectWeather(mode);
    else setWeatherMode(mode);
  };

  const handleSelectTime = (mode: WorldTimeMode) => {
    playDistrictHover();
    if (onSelectTimeMode) onSelectTimeMode(mode);
    else setWorldTimeMode(mode);
  };

  const activeAmbiancePresetId = findMatchingAmbiancePreset(activeTime, activeWeather, store.auroraEnabled);

  const handleSelectAmbiancePreset = (preset: WorldAmbiancePreset) => {
    playDistrictSelect();
    applyAmbiancePreset(preset.id);
    if (onSelectWeather) onSelectWeather(preset.weatherMode);
    if (onSelectTimeMode) onSelectTimeMode(preset.timeMode);
  };

  const handleOpenCustomizer = () => {
    playDistrictSelect();
    closeAllPopovers();
    if (onOpenCustomizer) onOpenCustomizer();
    else if (onOpenAdmiralCustomizer) onOpenAdmiralCustomizer();
    else openAdmiralCustomizer();
  };

  const handleTriggerEmote = (emote: WorldPlayerEmote) => {
    if (onTriggerEmote) onTriggerEmote(emote);
    else requestPlayerEmote(emote);
  };

  const handleDismissOnboarding = useCallback(() => {
    setOnboardingDismissed(true);
    persistOnboardingHintDismissed();
  }, []);

  const isAnyPopoverOpen = toolsOpen || envOpen || debugOpen || isFastTravelOpen;
  const showOnboardingHint =
    !onboardingDismissed
    && !hideBottom
    && !store.focusTimerOpen
    && !store.sittingAtCampfire
    && store.selectedDistrictId === null
    && store.interactionMode === "closed"
    && !store.photoMode
    && !store.cinemaMode
    && !store.overviewMode
    && !store.chatActive
    && !isAnyPopoverOpen;

  useEffect(() => {
    onOnboardingHintVisibleChange?.(showOnboardingHint);
  }, [onOnboardingHintVisibleChange, showOnboardingHint]);

  const onboardingShownRef = useRef(false);
  useEffect(() => {
    if (showOnboardingHint) {
      onboardingShownRef.current = true;
    }
  }, [showOnboardingHint]);

  // 첫 드로어·모달·점호·비행·팝오버 진입이 발생하면 1회성 조작 힌트를 영구 정리해 닫은 뒤 다시 뜨지 않게 한다.
  useEffect(() => {
    if (onboardingDismissed || !onboardingShownRef.current) return;
    if (
      hideBottom
      || store.interactionMode !== "closed"
      || store.selectedDistrictId !== null
      || store.overviewMode
      || store.chatActive
      || store.sittingAtCampfire
      || store.focusTimerOpen
      || store.photoMode
      || store.cinemaMode
      || store.standupOpen
      || store.questBoardOpen
      || store.mailboxOpen
      || store.warRoomOpen
      || store.admiralCustomizerOpen
      || store.gazetteOpen
      || store.stampBookOpen
      || store.roundtableOpen
      || isAnyPopoverOpen
    ) {
      handleDismissOnboarding();
    }
  }, [
    handleDismissOnboarding,
    hideBottom,
    isAnyPopoverOpen,
    onboardingDismissed,
    store.admiralCustomizerOpen,
    store.chatActive,
    store.cinemaMode,
    store.focusTimerOpen,
    store.gazetteOpen,
    store.interactionMode,
    store.mailboxOpen,
    store.overviewMode,
    store.photoMode,
    store.questBoardOpen,
    store.roundtableOpen,
    store.selectedDistrictId,
    store.sittingAtCampfire,
    store.stampBookOpen,
    store.standupOpen,
    store.warRoomOpen,
  ]);

  // 첫 이동·단축키(WASD/방향키/Tab/G/E/F 등) 또는 첫 클릭/드래그 입력 시 1회성 조작 힌트를 자동 정리해 시야를 비운다.
  useEffect(() => {
    if (!showOnboardingHint) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.keyCode === 229) return;
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) return;
      }
      const code = event.code;
      if (
        code === "KeyW"
        || code === "KeyA"
        || code === "KeyS"
        || code === "KeyD"
        || code === "ArrowUp"
        || code === "ArrowDown"
        || code === "ArrowLeft"
        || code === "ArrowRight"
        || code === "Tab"
        || code === "KeyG"
        || code === "KeyE"
        || code === "KeyF"
        || code === "KeyR"
        || code === "KeyC"
        || code === "KeyP"
        || code === "KeyM"
        || code === "Enter"
        || code === "Space"
        || code === "Slash"
        || code === "Digit1"
        || code === "Digit2"
        || code === "Digit3"
      ) {
        handleDismissOnboarding();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (target instanceof HTMLCanvasElement) {
        handleDismissOnboarding();
        return;
      }
      if (target instanceof HTMLElement && !target.closest(".the-world-onboarding-hint")) {
        if (target.closest("button, a, [role='button'], [role='tab']")) {
          handleDismissOnboarding();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [handleDismissOnboarding, showOnboardingHint]);

  return (
    <>
      {/* 좌상단 현재 체류 구역 · 단일 빠른 이동 [G] 앵커 */}
      <div ref={zoneAnchorRef} className="the-world-zone-anchor">
        {!store.photoMode && !store.cinemaMode ? (
          <button
            type="button"
            className={`the-world-zone-badge${isFastTravelOpen ? " is-active" : ""}`}
            aria-label={t("theWorld.hud.zoneAria", { zone: resolvedZoneLabel })}
            aria-expanded={isFastTravelOpen}
            aria-disabled={modalBlocked || undefined}
            title={t("theWorld.hud.fastTravelAria")}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              blurIfPointerClick(e);
              handleToggleFastTravel();
            }}
          >
            {resolvedZoneActor ? (
              <span className="the-world-zone-avatar" aria-hidden="true">
                <MongleAvatar
                  base={resolvedZoneActor.baseId}
                  tone={resolvedZoneActor.tone}
                  role={resolvedZoneActor.role}
                  state={resolvedZoneActor.state}
                  activity={resolvedZoneActor.activity}
                  size={16}
                  label={resolvedZoneLabel}
                  hideBadge
                  placement="transcript"
                  decorative
                />
              </span>
            ) : (
              <span className="the-world-tone-dot" data-tone={resolvedZoneTone} />
            )}
            <span className="the-world-zone-badge-name">{resolvedZoneLabel}</span>
            <kbd className="the-world-keycap">G</kbd>
          </button>
        ) : null}

        {/* 빠른 이동 (G) Starlight Glass 팝오버 — 광장 랜드마크·활동 + 사령관 마을·구역 통합 */}
        {isFastTravelOpen ? (
          <section
            className="the-world-debug-popover the-world-fast-travel-popover"
            role="dialog"
            aria-label={t("theWorld.hud.fastTravelAria")}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <div className="the-world-crest" aria-hidden="true" />
            <header className="the-world-debug-head">
              <span className="the-world-debug-title">
                <WorldIcon name="compass" size={13} tone="amber" />
                <span>{t("theWorld.hud.fastTravelLabel")}</span>
                <kbd className="the-world-keycap">G</kbd>
              </span>
              <span className="the-world-fast-travel-count">
                {t("theWorld.fastTravel.summaryCount", {
                  villages: effectiveVillages.length,
                  districts: totalDistrictCount,
                })}
              </span>
              <button
                type="button"
                className="the-world-chat-icon-btn"
                aria-label={t("theWorld.panel.closeAria")}
                onClick={handleToggleFastTravel}
              >
                <WorldIcon name="close" size={14} />
              </button>
            </header>

            <div className="the-world-fast-travel-search">
              <WorldIcon name="inspect" size={13} tone="cerulean" />
              <input
                ref={searchInputRef}
                type="text"
                className="the-world-fast-travel-search-input"
                value={fastTravelQuery}
                onChange={(e) => setFastTravelQuery(e.target.value)}
                onKeyDown={(e) => {
                  const composing = e.nativeEvent.isComposing || e.keyCode === 229 || e.key === "Process";
                  if (
                    !composing
                    && !e.repeat
                    && !e.metaKey
                    && !e.ctrlKey
                    && !e.altKey
                    && !e.shiftKey
                    && fastTravelQuery.length === 0
                    && (e.code === "KeyG" || (e.code === "" && e.key.toLowerCase() === "g"))
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    closeAllPopovers();
                    return;
                  }
                  if (!composing && e.key === "ArrowDown" && fastTravelNavItems.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    const nextIdx = (fastTravelActiveIdx + 1) % fastTravelNavItems.length;
                    setFastTravelActiveIdx(nextIdx);
                    window.requestAnimationFrame(() => scrollFastTravelActiveIntoView(nextIdx));
                    return;
                  }
                  if (!composing && e.key === "ArrowUp" && fastTravelNavItems.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    const nextIdx = (fastTravelActiveIdx - 1 + fastTravelNavItems.length) % fastTravelNavItems.length;
                    setFastTravelActiveIdx(nextIdx);
                    window.requestAnimationFrame(() => scrollFastTravelActiveIntoView(nextIdx));
                    return;
                  }
                  if (!composing && e.key === "ArrowRight" && normalizedQuery.length === 0) {
                    const chosen = fastTravelNavItems[fastTravelActiveIdx];
                    if (chosen?.kind === "village" && chosen.village.districts.length > 0 && !expandedVillageIds.has(chosen.village.id)) {
                      e.preventDefault();
                      e.stopPropagation();
                      toggleVillageDistricts(chosen.village.id);
                      return;
                    }
                  }
                  if (!composing && e.key === "ArrowLeft" && normalizedQuery.length === 0) {
                    const chosen = fastTravelNavItems[fastTravelActiveIdx];
                    if (chosen?.kind === "village" && expandedVillageIds.has(chosen.village.id)) {
                      e.preventDefault();
                      e.stopPropagation();
                      toggleVillageDistricts(chosen.village.id);
                      return;
                    }
                    if (chosen?.kind === "district") {
                      e.preventDefault();
                      e.stopPropagation();
                      const parentIdx = fastTravelIndexByKey.get(`v:${chosen.village.id}`);
                      if (parentIdx !== undefined) {
                        setFastTravelActiveIdx(parentIdx);
                        window.requestAnimationFrame(() => scrollFastTravelActiveIntoView(parentIdx));
                      }
                      if (expandedVillageIds.has(chosen.village.id)) {
                        toggleVillageDistricts(chosen.village.id);
                      }
                      return;
                    }
                  }
                  if (e.key === "Enter") {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      e.preventDefault();
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    const chosen = fastTravelNavItems[fastTravelActiveIdx] ?? fastTravelNavItems[0];
                    if (!chosen) return;
                    if (chosen.kind === "plaza") {
                      handleWarpDestination(0, -1.5, plazaLabel, t("theWorld.stage.warpPlazaToast"));
                    } else if (chosen.kind === "landmark") {
                      handleSelectLandmark(chosen.landmark);
                    } else if (chosen.kind === "atlasTheater") {
                      const primary = chosen.entry.owners[0];
                      if (!primary) return;
                      if (e.shiftKey) {
                        handleWarpAndChat(primary.village, primary.district);
                      } else {
                        handleWarpDistrict(primary.district, primary.village);
                      }
                    } else if (chosen.kind === "district") {
                      if (e.shiftKey) {
                        handleWarpAndChat(chosen.village, chosen.district);
                      } else {
                        handleWarpDistrict(chosen.district, chosen.village);
                      }
                    } else if (e.shiftKey) {
                      handleWarpAndChat(chosen.village);
                    } else {
                      handleWarpDestination(chosen.warpX, chosen.warpZ, chosen.village.label);
                    }
                    return;
                  }
                  if (e.key === "Escape") {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    if (fastTravelQuery.trim().length > 0) {
                      setFastTravelQuery("");
                    } else {
                      closeAllPopovers();
                    }
                  } else {
                    e.stopPropagation();
                  }
                }}
                placeholder={t(
                  fastTravelViewMode === "districts"
                    ? "theWorld.fastTravel.districtSearchPlaceholder"
                    : "theWorld.fastTravel.searchPlaceholder",
                )}
                aria-label={t(
                  fastTravelViewMode === "districts"
                    ? "theWorld.fastTravel.districtSearchAria"
                    : "theWorld.fastTravel.searchAria",
                )}
              />
              {fastTravelQuery.length > 0 ? (
                <button
                  type="button"
                  className="the-world-fast-travel-search-clear"
                  aria-label={t("theWorld.fastTravel.clearSearchAria")}
                  onClick={() => {
                    setFastTravelQuery("");
                    searchInputRef.current?.focus();
                  }}
                >
                  <WorldIcon name="close" size={11} />
                </button>
              ) : null}
            </div>

            {theaterAggregation.uniqueDistrictCount > 0 ? (
              <div
                className="the-world-fast-travel-view-tabs"
                role="tablist"
                aria-label={t("theWorld.fastTravel.viewModeAria")}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={fastTravelViewMode === "commodores"}
                  className={`the-world-fast-travel-view-tab${fastTravelViewMode === "commodores" ? " is-active" : ""}`}
                  onClick={() => {
                    playDistrictHover();
                    setFastTravelViewMode("commodores");
                    setFastTravelFilter((prev) => (prev === "shared" || prev === "dirty" ? "all" : prev));
                    setFastTravelActiveIdx(0);
                  }}
                >
                  <span>{t("theWorld.fastTravel.viewByCommodore")}</span>
                  <span className="the-world-fast-travel-filter-count">{effectiveVillages.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={fastTravelViewMode === "districts"}
                  className={`the-world-fast-travel-view-tab${fastTravelViewMode === "districts" ? " is-active" : ""}`}
                  onClick={() => {
                    playDistrictHover();
                    setFastTravelViewMode("districts");
                    setFastTravelFilter((prev) => (prev === "approval" ? "all" : prev));
                    setFastTravelActiveIdx(0);
                  }}
                >
                  <span>{t("theWorld.fastTravel.viewByDistrict")}</span>
                  <span className="the-world-fast-travel-filter-count">{theaterAggregation.uniqueDistrictCount}</span>
                </button>
              </div>
            ) : null}

            {showFastTravelFilters ? (
              <div
                className="the-world-fast-travel-filters"
                role="tablist"
                aria-label={t("theWorld.fastTravel.filterAria")}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={fastTravelFilter === "all"}
                  className={`the-world-fast-travel-filter-btn${fastTravelFilter === "all" ? " is-active" : ""}`}
                  onClick={() => {
                    playDistrictHover();
                    setFastTravelFilter("all");
                  }}
                >
                  <span>{t("theWorld.fastTravel.filterAll")}</span>
                </button>
                {fastTravelViewMode === "commodores" && fastTravelFilterCounts.approvalCount > 0 ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fastTravelFilter === "approval"}
                    data-ft-filter="approval"
                    data-testid="world-fast-travel-filter-approval"
                    className={`the-world-fast-travel-filter-btn is-approval has-approval${fastTravelFilter === "approval" ? " is-active" : ""}`}
                    onClick={() => {
                      playDistrictHover();
                      setFastTravelFilter("approval");
                    }}
                  >
                    <span className="the-world-approval-dot" aria-hidden="true" />
                    <span>{t("theWorld.fastTravel.filterApproval")}</span>
                    <span className="the-world-fast-travel-filter-count">{fastTravelFilterCounts.approvalCount}</span>
                  </button>
                ) : null}
                {fastTravelViewMode === "districts" && (fastTravelFilterCounts.sharedCount > 0 || fastTravelFilter === "shared") ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fastTravelFilter === "shared"}
                    data-ft-filter="shared"
                    className={`the-world-fast-travel-filter-btn is-shared${fastTravelFilter === "shared" ? " is-active" : ""}`}
                    onClick={() => {
                      playDistrictHover();
                      setFastTravelFilter("shared");
                    }}
                  >
                    <span>{t("theWorld.fastTravel.filterShared")}</span>
                    <span className="the-world-fast-travel-filter-count">{fastTravelFilterCounts.sharedCount}</span>
                  </button>
                ) : null}
                {fastTravelViewMode === "districts" ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fastTravelFilter === "dirty"}
                    data-ft-filter="dirty"
                    data-dirty-count={fastTravelFilterCounts.dirtyCount}
                    className={`the-world-fast-travel-filter-btn is-dirty${fastTravelFilter === "dirty" ? " is-active" : ""}${fastTravelFilterCounts.dirtyCount > 0 ? " is-has-dirty" : ""}`}
                    onClick={() => {
                      playDistrictHover();
                      setFastTravelFilter("dirty");
                    }}
                  >
                    <span>{t("theWorld.fastTravel.filterDirty")}</span>
                    <span className="the-world-fast-travel-filter-count">{fastTravelFilterCounts.dirtyCount}</span>
                  </button>
                ) : null}
                {fastTravelFilterCounts.pinnedCount > 0 || fastTravelFilter === "pinned" ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fastTravelFilter === "pinned"}
                    className={`the-world-fast-travel-filter-btn${fastTravelFilter === "pinned" ? " is-active" : ""}`}
                    onClick={() => {
                      playDistrictHover();
                      setFastTravelFilter("pinned");
                    }}
                  >
                    <WorldIcon name="pin" size={11} tone="amber" />
                    <span>{t("theWorld.fastTravel.filterPinned")}</span>
                    <span className="the-world-fast-travel-filter-count">{fastTravelFilterCounts.pinnedCount}</span>
                  </button>
                ) : null}
                {fastTravelFilterCounts.attentionCount > 0 || fastTravelFilter === "attention" ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fastTravelFilter === "attention"}
                    className={`the-world-fast-travel-filter-btn is-attention${fastTravelFilter === "attention" ? " is-active" : ""}`}
                    onClick={() => {
                      playDistrictHover();
                      setFastTravelFilter("attention");
                    }}
                  >
                    <span>{t("theWorld.fastTravel.filterAttention")}</span>
                    <span className="the-world-fast-travel-filter-count">{fastTravelFilterCounts.attentionCount}</span>
                  </button>
                ) : null}
                {fastTravelFilterCounts.workingCount > 0 || fastTravelFilter === "working" ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fastTravelFilter === "working"}
                    className={`the-world-fast-travel-filter-btn is-working${fastTravelFilter === "working" ? " is-active" : ""}`}
                    onClick={() => {
                      playDistrictHover();
                      setFastTravelFilter("working");
                    }}
                  >
                    <span>{t("theWorld.fastTravel.filterWorking")}</span>
                    <span className="the-world-fast-travel-filter-count">{fastTravelFilterCounts.workingCount}</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className={`the-world-fast-travel-scroll-wrap${listHasMoreBelow ? " is-scrollable-bottom" : ""}`}>
              <div
                ref={fastTravelListRef}
                className="the-world-fast-travel-list"
                role="menu"
                aria-label={t("theWorld.hud.fastTravelAria")}
                onScroll={updateListScrollHint}
              >
                {fastTravelViewMode === "districts" ? (
                  <>
                    {filteredUniqueTheaters.map((entry) => {
                      const primary = entry.owners[0];
                      if (!primary) return null;
                      const aIdx = fastTravelIndexByKey.get(`atlas:${entry.theaterId}`);
                      const aSelected = aIdx !== undefined && fastTravelActiveIdx === aIdx;
                      const arcActive = store.sharedTheaterArcId === entry.theaterId;
                      const goalCount = entry.linkedObjectives.length;
                      const goalSummaryText = goalCount > 0
                        ? t("theWorld.fastTravel.districtAtlasGoalsOnly", { goals: goalCount })
                        : null;
                      const gitPulse = entry.git?.state === "git" ? entry.git : null;
                      const gitBranchDisplay = gitPulse
                        ? (gitPulse.detached
                          ? (gitPulse.branch ? `HEAD · ${gitPulse.branch}` : "HEAD")
                          : (gitPulse.branch ?? "HEAD"))
                        : null;
                      const hasMetaRow = Boolean(
                        (gitPulse && gitBranchDisplay)
                        || goalSummaryText
                        || entry.needsAttention
                        || entry.activeWorkStep,
                      );
                      return (
                        <div
                          key={entry.theaterId}
                          className={`the-world-fast-travel-group the-world-fast-travel-atlas-card${aSelected ? " is-kbd-active" : ""}${entry.isShared ? " is-shared" : " is-solo"}${arcActive ? " is-arc-active" : ""}`}
                          data-atlas-theater-id={entry.theaterId}
                          data-atlas-theater-dirty={gitPulse ? gitPulse.dirtyCount : undefined}
                          data-ft-idx={aIdx}
                          onMouseEnter={() => {
                            if (aIdx !== undefined) setFastTravelActiveIdx(aIdx);
                          }}
                        >
                          <div className="the-world-fast-travel-atlas-head">
                            <button
                              type="button"
                              role="menuitem"
                              className={`the-world-fast-travel-item the-world-fast-travel-atlas-item${aSelected ? " is-kbd-active" : ""}`}
                              onClick={() => handleWarpDistrict(primary.district, primary.village)}
                            >
                              <span className="the-world-fast-travel-atlas-title-row">
                                <span className="the-world-tone-dot" data-tone={entry.tone} />
                                <span className="the-world-fast-travel-name">{entry.label}</span>
                                {entry.isShared ? (
                                  <span className="the-world-fast-travel-shared-pill">
                                    {t("theWorld.fastTravel.sharedBadge", { count: entry.owners.length })}
                                  </span>
                                ) : (
                                  <span className="the-world-fast-travel-solo-pill">
                                    {t("theWorld.fastTravel.soloBadge")}
                                  </span>
                                )}
                              </span>
                              {hasMetaRow ? (
                                <span className="the-world-fast-travel-atlas-meta">
                                  {gitPulse && gitBranchDisplay ? (
                                    <span className="the-world-fast-travel-git-badges" data-ft-git-pulse="git">
                                      <span
                                        className={`the-world-wr-git-pill is-branch${gitPulse.detached ? " is-detached" : ""}`}
                                        title={gitBranchDisplay}
                                      >
                                        {gitBranchDisplay}
                                      </span>
                                      {gitPulse.dirtyCount > 0 ? (
                                        <span
                                          className="the-world-wr-git-pill is-dirty"
                                          data-ft-git-dirty={gitPulse.dirtyCount}
                                        >
                                          {t("theWorld.warRoom.districtAtlasDirtyBadge", { count: gitPulse.dirtyCount })}
                                        </span>
                                      ) : null}
                                      {gitPulse.worktreeCount > 0 ? (
                                        <span
                                          className="the-world-wr-git-pill is-worktree"
                                          data-ft-git-worktrees={gitPulse.worktreeCount}
                                        >
                                          {t("theWorld.warRoom.districtAtlasWorktreeBadge", { count: gitPulse.worktreeCount })}
                                        </span>
                                      ) : null}
                                    </span>
                                  ) : null}
                                  {goalSummaryText ? (
                                    <span className="the-world-fast-travel-atlas-goals">{goalSummaryText}</span>
                                  ) : null}
                                  {entry.needsAttention || entry.activeWorkStep ? (
                                    <span className="the-world-fast-travel-status-group">
                                      {entry.needsAttention ? (
                                        <span className="the-world-fast-travel-status is-attention">
                                          {t("theWorld.fastTravel.statusAttention")}
                                        </span>
                                      ) : null}
                                      {entry.activeWorkStep ? (
                                        <span className="the-world-fast-travel-status is-working">
                                          {t("theWorld.fastTravel.statusWorking")}
                                        </span>
                                      ) : null}
                                    </span>
                                  ) : null}
                                </span>
                              ) : null}
                            </button>
                            <div className="the-world-fast-travel-atlas-head-end">
                              <span className="the-world-fast-travel-badge">T{entry.tier}</span>
                              {entry.isShared ? (
                                <button
                                  type="button"
                                  className={`the-world-fast-travel-arc-btn${arcActive ? " is-active" : ""}`}
                                  aria-pressed={arcActive}
                                  aria-label={t("theWorld.district.sharedArcToggleAria", { name: entry.label })}
                                  title={t(arcActive ? "theWorld.district.sharedArcToggleOff" : "theWorld.district.sharedArcToggleOn")}
                                  onClick={() => {
                                    playDistrictSelect();
                                    toggleSharedTheaterArcId(entry.theaterId);
                                  }}
                                >
                                  <WorldIcon name="sparkle" size={12} tone={arcActive ? "amber" : "cerulean"} />
                                </button>
                              ) : null}
                            </div>
                          </div>
                          <div className="the-world-fast-travel-atlas-owners">
                            {entry.owners.map((owner) => (
                              <button
                                key={owner.commodoreId}
                                type="button"
                                className="the-world-fast-travel-owner-chip"
                                data-tone={owner.villageTone}
                                data-commodore-id={owner.commodoreId}
                                aria-label={t("theWorld.fastTravel.districtAtlasVisitOwnerAria", {
                                  commodore: owner.commodoreName,
                                  district: entry.label,
                                })}
                                onClick={() => handleWarpDistrict(owner.district, owner.village)}
                              >
                                {renderCommodoreAvatar(owner.commodoreId, owner.commodoreName, owner.villageTone, 18, {
                                  hideBadge: true,
                                })}
                                <span>{owner.commodoreName}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    {filteredUniqueTheaters.length === 0 ? (
                      <div className="the-world-fast-travel-empty">
                        <span>
                          {normalizedQuery.length > 0
                            ? t("theWorld.warRoom.districtAtlasSearchEmpty", { query: fastTravelQuery.trim() })
                            : fastTravelFilter === "dirty"
                              ? t("theWorld.warRoom.districtAtlasDirtyEmpty")
                              : t("theWorld.fastTravel.districtAtlasEmpty")}
                        </span>
                        {fastTravelFilter !== "all" ? (
                          <button
                            type="button"
                            className="the-world-fast-travel-reset-filter"
                            onClick={() => setFastTravelFilter("all")}
                          >
                            {t("theWorld.fastTravel.showAllBtn")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                ) : (
                <>
                {showPlazaResult ? (() => {
                  const plazaIdx = fastTravelIndexByKey.get("plaza") ?? 0;
                  const plazaSelected = fastTravelActiveIdx === plazaIdx;
                  return (
                    <button
                      type="button"
                      role="menuitem"
                      data-ft-idx={plazaIdx}
                      className={`the-world-fast-travel-item is-plaza${plazaSelected ? " is-kbd-active" : ""}`}
                      onMouseEnter={() => setFastTravelActiveIdx(plazaIdx)}
                      onClick={() => handleWarpDestination(0, -1.5, plazaLabel, t("theWorld.stage.warpPlazaToast"))}
                    >
                      <span className="the-world-fast-travel-icon" aria-hidden="true">
                        <WorldIcon name="warRoom" size={13} tone="amber" />
                      </span>
                      <span className="the-world-fast-travel-main">
                        <span className="the-world-fast-travel-name">{plazaLabel}</span>
                        <span className="the-world-fast-travel-sub">
                          {t("theWorld.fastTravel.plazaSub")}
                        </span>
                      </span>
                      <span className="the-world-fast-travel-badge">HQ</span>
                    </button>
                  );
                })() : null}

                {filteredLandmarks.length > 0 ? (
                  <div className="the-world-fast-travel-landmarks" data-fast-travel-landmarks="true">
                    <span className="the-world-fast-travel-section-label">
                      {t("theWorld.fastTravel.landmarksHeading")}
                    </span>
                    <div className="the-world-fast-travel-landmark-grid">
                      {filteredLandmarks.map((landmark) => {
                        const lmIdx = fastTravelIndexByKey.get(`lm:${landmark.id}`);
                        const lmSelected = lmIdx !== undefined && fastTravelActiveIdx === lmIdx;
                        const showStandupBadge = landmark.id === "standup" && effectiveStandupBadgeCount > 0;
                        const showMemoryBadge = landmark.id === "memoryArchive" && (memoryTotalCount ?? 0) > 0;
                        const showCampaignBadge = landmark.id === "campaigns" && (campaignTotalCount ?? 0) > 0;
                        return (
                          <button
                            key={landmark.id}
                            type="button"
                            role="menuitem"
                            data-ft-idx={lmIdx}
                            data-ft-landmark={landmark.id}
                            aria-current={lmSelected ? "true" : undefined}
                            className={`the-world-fast-travel-landmark-btn${lmSelected ? " is-kbd-active" : ""}${showStandupBadge && effectiveAttentionCount > 0 ? " is-attention" : ""}`}
                            title={t(landmark.subKey)}
                            onMouseEnter={() => {
                              if (lmIdx !== undefined) setFastTravelActiveIdx(lmIdx);
                            }}
                            onClick={() => handleSelectLandmark(landmark)}
                          >
                            <WorldIcon name={landmark.icon} size={12} tone={landmark.tone} />
                            <span className="the-world-fast-travel-landmark-name">{t(landmark.labelKey)}</span>
                            {showStandupBadge ? (
                              <span className="the-world-hud-badge">{effectiveStandupBadgeCount}</span>
                            ) : showMemoryBadge ? (
                              <span
                                className="the-world-fast-travel-landmark-count"
                                data-testid="world-fast-travel-memory-count"
                              >
                                {memoryTotalCount}
                              </span>
                            ) : showCampaignBadge ? (
                              <span
                                className="the-world-fast-travel-landmark-count"
                                data-testid="world-fast-travel-campaign-count"
                              >
                                {campaignTotalCount}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {filteredVillages.map(({ village, matchedDistricts, villageMatched, hasPinnedDistrict }) => {
                  const warpX = village.x + Math.cos(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
                  const warpZ = village.z + Math.sin(village.gateAngle) * Math.max(2.0, village.radius * 0.45);
                  const vIdx = fastTravelIndexByKey.get(`v:${village.id}`);
                  const vSelected = vIdx !== undefined && fastTravelActiveIdx === vIdx;
                  const vPinKey = pinnedVillageKey(village);
                  const isVillagePinned = pinnedSet.has(vPinKey);
                  const actor = actorByCommodoreId.get(village.commodoreId);
                  const pendingApprovalCount = pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0;
                  const hasPendingApproval = pendingApprovalCount > 0;
                  const resolvedStatus = actor
                    ? resolveCommodoreStatusFromActor(actor)
                    : null;
                  const statusKind = hasPendingApproval
                    ? "approval"
                    : resolvedStatus
                      ? (resolvedStatus.kind === "decision"
                          ? "attention"
                          : resolvedStatus.kind === "running" || resolvedStatus.kind === "queued"
                            ? "working"
                            : resolvedStatus.kind === "error"
                              ? "error"
                              : "idle")
                      : village.needsAttention || village.openAsksCount > 0
                        ? "attention"
                        : village.workStep
                          ? "working"
                          : village.hasError
                            ? "error"
                            : "idle";
                  const statusLabel = hasPendingApproval
                    ? (pendingApprovalCount > 1
                        ? t("theWorld.fastTravel.statusApprovalCount", { count: pendingApprovalCount })
                        : t("theWorld.fastTravel.statusApproval"))
                    : resolvedStatus
                      ? formatCommodoreStatusLabel(resolvedStatus, locale)
                      : statusKind === "attention"
                        ? t("theWorld.fastTravel.statusAttention")
                        : statusKind === "working"
                          ? t("theWorld.fastTravel.statusWorking")
                          : statusKind === "error"
                            ? t("theWorld.fastTravel.statusError")
                            : t("theWorld.fastTravel.statusIdle");
                  const queryMatchedDistricts = normalizedQuery.length > 0
                    ? matchedDistricts.filter((d) =>
                        d.label.toLowerCase().includes(normalizedQuery)
                        || d.theaterId.toLowerCase().includes(normalizedQuery),
                      )
                    : [];
                  const showInlineDistrictMatch = normalizedQuery.length > 0 && queryMatchedDistricts.length > 0;
                  const inlinePreviewDistricts = showInlineDistrictMatch ? queryMatchedDistricts.slice(0, 2) : [];
                  const inlineExtraCount = showInlineDistrictMatch
                    ? Math.max(0, queryMatchedDistricts.length - inlinePreviewDistricts.length)
                    : 0;
                  const isExpanded =
                    (normalizedQuery.length > 0 && (showInlineDistrictMatch || (!villageMatched && matchedDistricts.length > 0) || matchedDistricts.length > 0))
                    || (fastTravelFilter === "pinned" && hasPinnedDistrict)
                    || expandedVillageIds.has(village.id);
                  const subText = village.activeObjectiveCount > 0
                    ? village.districts.length === 1
                      ? t("theWorld.fastTravel.districtCountOneWithGoals", {
                          goals: village.activeObjectiveCount,
                        })
                      : t("theWorld.fastTravel.districtCountWithGoals", {
                          count: village.districts.length,
                          goals: village.activeObjectiveCount,
                        })
                    : village.districts.length === 1
                      ? t("theWorld.fastTravel.districtCountOne")
                      : t("theWorld.fastTravel.districtCount", {
                          count: village.districts.length,
                        });
                  return (
                    <div
                      key={village.id}
                      className={`the-world-fast-travel-group the-world-fast-travel-card${vSelected ? " is-kbd-active" : ""}${isVillagePinned ? " is-pinned" : ""}${hasPendingApproval ? " is-approval" : ""}${isExpanded && matchedDistricts.length > 0 ? " is-expanded" : ""}`}
                    >
                      <div
                        className={`the-world-fast-travel-row${vSelected ? " is-kbd-active" : ""}`}
                        data-ft-idx={vIdx}
                        onMouseEnter={() => {
                          if (vIdx !== undefined) setFastTravelActiveIdx(vIdx);
                        }}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          data-commodore-id={village.commodoreId}
                          data-pending-approval={hasPendingApproval ? String(pendingApprovalCount) : undefined}
                          className={`the-world-fast-travel-item${vSelected ? " is-kbd-active" : ""}${isVillagePinned ? " is-pinned" : ""}${hasPendingApproval ? " is-approval" : ""}`}
                          onClick={() => handleWarpDestination(warpX, warpZ, village.label)}
                        >
                          {renderCommodoreAvatar(village.commodoreId, village.label, village.tone, 24, {
                            fallbackState: statusKind === "working" ? "running" : statusKind === "error" ? "error" : "idle",
                          })}
                          <span className="the-world-fast-travel-main">
                            <span className="the-world-fast-travel-name-line">
                              <span className="the-world-fast-travel-name">{village.label}</span>
                              <span className="the-world-fast-travel-badge">
                                {t("theWorld.tier.badge", { tier: village.overallTier })}
                              </span>
                            </span>
                            {showInlineDistrictMatch ? (
                              <span className="the-world-fast-travel-match-badges" data-ft-district-match="true">
                                {inlinePreviewDistricts.map((d) => (
                                  <span key={d.id} className="the-world-fast-travel-match-badge" title={d.label}>
                                    {d.label}
                                  </span>
                                ))}
                                {inlineExtraCount > 0 ? (
                                  <span className="the-world-fast-travel-match-badge is-more">
                                    {t("theWorld.fastTravel.matchedDistrictMore", { count: inlineExtraCount })}
                                  </span>
                                ) : null}
                              </span>
                            ) : (
                              <span className="the-world-fast-travel-sub">{subText}</span>
                            )}
                          </span>
                          <span
                            className={`the-world-fast-travel-status is-${statusKind}`}
                            data-status-kind={statusKind}
                          >
                            {hasPendingApproval ? (
                              <span className="the-world-approval-dot" aria-hidden="true" />
                            ) : null}
                            <span>{statusLabel}</span>
                          </span>
                        </button>
                        <div className="the-world-fast-travel-row-actions">
                          <button
                            type="button"
                            className={`the-world-fast-travel-pin-btn${isVillagePinned ? " is-pinned" : ""}`}
                            aria-label={t(
                              isVillagePinned ? "theWorld.fastTravel.unpinAria" : "theWorld.fastTravel.pinAria",
                              { name: village.label },
                            )}
                            aria-pressed={isVillagePinned}
                            title={t(
                              isVillagePinned ? "theWorld.fastTravel.unpinAria" : "theWorld.fastTravel.pinAria",
                              { name: village.label },
                            )}
                            onClick={() => handleTogglePin(vPinKey, village.label)}
                          >
                            <WorldIcon name="pin" size={12} tone={isVillagePinned ? "amber" : "inherit"} />
                          </button>
                          <button
                            type="button"
                            className="the-world-fast-travel-chat-btn"
                            aria-label={t("theWorld.fastTravel.warpChatAria", { name: village.label })}
                            title={t("theWorld.fastTravel.warpChatTitle")}
                            onClick={() => handleWarpAndChat(village)}
                          >
                            <WorldIcon name="chat" size={12} tone="inherit" />
                          </button>
                          {village.districts.length > 0 && normalizedQuery.length === 0 ? (
                            <button
                              type="button"
                              className={`the-world-fast-travel-expand-btn${isExpanded ? " is-expanded" : ""}`}
                              aria-expanded={isExpanded}
                              aria-label={t(
                                isExpanded
                                  ? "theWorld.fastTravel.collapseDistrictsAria"
                                  : "theWorld.fastTravel.expandDistrictsAria",
                                { name: village.label },
                              )}
                              onClick={() => toggleVillageDistricts(village.id)}
                            >
                              <span className="the-world-fast-travel-chevron" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {isExpanded && matchedDistricts.length > 0 ? (
                        <div className="the-world-fast-travel-districts">
                          {matchedDistricts.map((district) => {
                            const dIdx = fastTravelIndexByKey.get(`d:${district.id}`);
                            const dSelected = dIdx !== undefined && fastTravelActiveIdx === dIdx;
                            const dPinKey = pinnedDistrictKey(district);
                            const isDistrictPinned = pinnedSet.has(dPinKey);
                            return (
                              <div
                                key={district.id}
                                className={`the-world-fast-travel-district-row${dSelected ? " is-kbd-active" : ""}${isDistrictPinned ? " is-pinned" : ""}`}
                                data-ft-idx={dIdx}
                                onMouseEnter={() => {
                                  if (dIdx !== undefined) setFastTravelActiveIdx(dIdx);
                                }}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={`the-world-fast-travel-district-item${dSelected ? " is-kbd-active" : ""}${isDistrictPinned ? " is-pinned" : ""}`}
                                  onClick={() => handleWarpDistrict(district, village)}
                                >
                                  <span className="the-world-tone-dot" data-tone={district.tone} />
                                  <span className="the-world-fast-travel-district-name">{district.label}</span>
                                  {district.needsAttention || district.activeWorkStep ? (
                                    <span className="the-world-fast-travel-status-group">
                                      {district.needsAttention ? (
                                        <span className="the-world-fast-travel-status is-attention">
                                          {t("theWorld.fastTravel.statusAttention")}
                                        </span>
                                      ) : null}
                                      {district.activeWorkStep ? (
                                        <span className="the-world-fast-travel-status is-working">
                                          {t("theWorld.fastTravel.statusWorking")}
                                        </span>
                                      ) : null}
                                    </span>
                                  ) : null}
                                  <span className="the-world-fast-travel-badge">T{district.tier}</span>
                                </button>
                                <div className="the-world-fast-travel-row-actions is-district">
                                  <button
                                    type="button"
                                    className={`the-world-fast-travel-pin-btn is-district${isDistrictPinned ? " is-pinned" : ""}`}
                                    aria-label={t(
                                      isDistrictPinned ? "theWorld.fastTravel.unpinAria" : "theWorld.fastTravel.pinAria",
                                      { name: district.label },
                                    )}
                                    aria-pressed={isDistrictPinned}
                                    title={t(
                                      isDistrictPinned ? "theWorld.fastTravel.unpinAria" : "theWorld.fastTravel.pinAria",
                                      { name: district.label },
                                    )}
                                    onClick={() => handleTogglePin(dPinKey, `${village.label} · ${district.label}`)}
                                  >
                                    <WorldIcon name="pin" size={11} tone={isDistrictPinned ? "amber" : "inherit"} />
                                  </button>
                                  <button
                                    type="button"
                                    className="the-world-fast-travel-chat-btn is-district"
                                    aria-label={t("theWorld.fastTravel.warpDistrictChatAria", { name: district.label })}
                                    title={t("theWorld.fastTravel.warpChatTitle")}
                                    onClick={() => handleWarpAndChat(village, district)}
                                  >
                                    <WorldIcon name="chat" size={11} tone="inherit" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {!showPlazaResult && filteredLandmarks.length === 0 && filteredVillages.length === 0 ? (
                  <div className="the-world-fast-travel-empty">
                    <span>
                      {fastTravelFilter !== "all" && normalizedQuery.length === 0
                        ? t("theWorld.fastTravel.filterEmpty")
                        : t("theWorld.fastTravel.noResults")}
                    </span>
                    {fastTravelFilter !== "all" ? (
                      <button
                        type="button"
                        className="the-world-fast-travel-reset-filter"
                        onClick={() => setFastTravelFilter("all")}
                      >
                        {t("theWorld.fastTravel.showAllBtn")}
                      </button>
                    ) : null}
                  </div>
                ) : null}
                </>
                )}
              </div>

              {listHasMoreBelow ? (
                <button
                  type="button"
                  className="the-world-fast-travel-fade"
                  onClick={() => {
                    fastTravelListRef.current?.scrollBy({ top: 180, behavior: "smooth" });
                  }}
                >
                  <span>{t("theWorld.fastTravel.moreBelow")} ▾</span>
                </button>
              ) : null}
            </div>

            <footer className="the-world-fast-travel-footer" aria-hidden="true">
              <span className="the-world-fast-travel-hint-item">
                <kbd className="the-world-keycap">↑↓</kbd>
                <span>{t("theWorld.fastTravel.kbdSelect")}</span>
              </span>
              <span className="the-world-fast-travel-hint-item">
                <kbd className="the-world-keycap">Enter</kbd>
                <span>{t("theWorld.fastTravel.kbdWarp")}</span>
              </span>
              <span className="the-world-fast-travel-hint-item">
                <kbd className="the-world-keycap">⇧Enter</kbd>
                <span>{t("theWorld.fastTravel.kbdChat")}</span>
              </span>
              {fastTravelViewMode === "commodores" ? (
                <span className="the-world-fast-travel-hint-item">
                  <kbd className="the-world-keycap">←→</kbd>
                  <span>{t("theWorld.fastTravel.kbdExpand")}</span>
                </span>
              ) : null}
            </footer>
          </section>
        ) : null}
      </div>

      {toastMessage ? (
        <div
          className={`the-world-toast${toastKind === "celebration" ? " is-celebration" : ""}`}
          role="status"
          aria-live="polite"
        >
          <div className="the-world-crest" aria-hidden="true" />
          <div className="the-world-toast-inner">
            <WorldIcon name={toastKind === "celebration" ? "sparkle" : "systemInfo"} size={13} tone="amber" />
            <span>{toastMessage}</span>
          </div>
        </div>
      ) : null}

      <div
        ref={hudTopRef}
        className="the-world-hud-top"
        data-hud-hover-suppressed={hudHoverSuppressed ? "true" : undefined}
        onPointerDown={(e) => {
          lastHudPointerRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          lastHudPointerRef.current = { x: e.clientX, y: e.clientY };
        }}
      >
        <div className="the-world-hud-cluster">
          {/* 묶음 1: 상태·알림(승인 대기 · 확인 필요 직행 · 작업 중 순환) — 필요 시에만 노출 */}
          {(effectiveApprovalsCount > 0 || effectiveAttentionCount > 0 || (workingActors.length > 0 && onFocusWorkingActor)) ? (
            <div className={`the-world-bar is-status-bar${(effectiveApprovalsCount > 0 || effectiveAttentionCount > 0) ? " is-attention-bar" : " is-working-bar"}`}>
              {effectiveApprovalsCount > 0 ? (
                <button
                  type="button"
                  className={`the-world-btn is-attention${approvalCardCollapsed ? " is-collapsed-approval" : ""}`}
                  data-hud-entry="approvals"
                  data-approval-collapsed={approvalCardCollapsed ? "true" : "false"}
                  aria-label={t("theWorld.approval.hudBadgeAria", { count: effectiveApprovalsCount })}
                  aria-expanded={approvalCardCollapsed ? false : undefined}
                  title={t(
                    approvalCardCollapsed
                      ? "theWorld.approval.hudBadgeCollapsedTitle"
                      : "theWorld.approval.hudBadgeTitle",
                    { count: effectiveApprovalsCount },
                  )}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    if (!guardDrawerDraftBeforeSwitch()) return;
                    closeAllPopovers();
                    playDistrictSelect();
                    if (onOpenApprovals) onOpenApprovals();
                    else if (onOpenAttention) onOpenAttention();
                    else openQuestBoard();
                  }}
                >
                  <WorldIcon name="warning" size={14} tone="amber" />
                  <span>{t("theWorld.approval.hudBadge")}</span>
                  <span className="the-world-hud-badge">{effectiveApprovalsCount}</span>
                </button>
              ) : null}

              {effectiveApprovalsCount > 0 && effectiveAttentionCount > 0 ? (
                <span className="the-world-bar-sep" aria-hidden="true" />
              ) : null}

              {effectiveAttentionCount > 0 ? (
                <button
                  type="button"
                  className="the-world-btn is-attention"
                  data-hud-entry="attention"
                  aria-label={t("theWorld.hud.attentionBadgeAria", { count: effectiveAttentionCount })}
                  title={t("theWorld.hud.attentionBadgeTitle", { count: effectiveAttentionCount })}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    if (!guardDrawerDraftBeforeSwitch()) return;
                    closeAllPopovers();
                    playDistrictSelect();
                    if (onOpenAttention) onOpenAttention();
                    else if (onRingParadeBell) onRingParadeBell();
                    else openQuestBoard();
                  }}
                >
                  <WorldIcon name="bell" size={14} tone="amber" />
                  <span>
                    {effectiveAttentionCount === 1 && attentionActor
                      ? t("theWorld.hud.attentionActor", { name: attentionActor.name })
                      : t("theWorld.hud.attentionBadge")}
                  </span>
                  <span className="the-world-hud-badge">{effectiveAttentionCount}</span>
                </button>
              ) : null}

              {(effectiveApprovalsCount > 0 || effectiveAttentionCount > 0) && workingActors.length > 0 && onFocusWorkingActor ? (
                <span className="the-world-bar-sep" aria-hidden="true" />
              ) : null}

              {workingActors.length > 0 && onFocusWorkingActor ? (
                <button
                  type="button"
                  className="the-world-btn is-working"
                  aria-label={t("theWorld.hud.workingAria", { count: workingActors.length })}
                  title={t("theWorld.hud.workingTitle")}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    if (!guardDrawerDraftBeforeSwitch()) return;
                    closeAllPopovers();
                    playDistrictSelect();
                    const actor = workingActors[workingCycleIdxRef.current % workingActors.length]!;
                    workingCycleIdxRef.current = (workingCycleIdxRef.current + 1) % workingActors.length;
                    onFocusWorkingActor(actor.id);
                  }}
                >
                  <span className="the-world-working-dot" aria-hidden="true" />
                  <span>
                    {workingActors.length === 1
                      ? (() => {
                          const sole = workingActors[0]!;
                          const status = resolveCommodoreStatusFromActor(sole);
                          const village = sole.commodoreId ? villageByCommodoreId.get(sole.commodoreId) : undefined;
                          const label = status.kind === "running"
                            ? formatCommodoreStatusLabel(status, locale)
                            : formatCommodoreStepLabel(village?.workStep ?? sole.workStep, locale);
                          return `${sole.name} · ${label}`;
                        })()
                      : t("theWorld.hud.workingMulti", { count: workingActors.length })}
                  </span>
                </button>
              ) : null}
            </div>
          ) : null}

          {/* 묶음 2: 핵심 지휘(상황실 · 퀘스트 · 우체통) | 비행 · 도구 · 도움말 */}
          <div className="the-world-bar is-command-bar">
            <button
              type="button"
              className={`the-world-btn${store.warRoomOpen ? " is-active" : ""}`}
              data-hud-entry="war-room"
              aria-label={t("theWorld.hud.warRoomAria")}
              aria-pressed={store.warRoomOpen}
              title={t("theWorld.hud.warRoomTitle")}
              onClick={(e) => {
                blurIfPointerClick(e);
                if (!store.warRoomOpen && !guardDrawerDraftBeforeSwitch()) return;
                closeAllPopovers();
                playDistrictSelect();
                if (onOpenWarRoom) onOpenWarRoom();
                else openWarRoom();
              }}
            >
              <WorldIcon name="warRoom" size={14} tone={store.warRoomOpen ? "amber" : "teal"} />
              <span>{t("theWorld.hud.warRoomLabel")}</span>
            </button>

            <button
              type="button"
              className={`the-world-btn${store.questBoardOpen ? " is-active" : ""}`}
              data-hud-entry="quest-board"
              aria-label={t("theWorld.hud.questBoardAria")}
              aria-pressed={store.questBoardOpen}
              title={t("theWorld.hud.questBoardOpsTitle")}
              onClick={(e) => {
                blurIfPointerClick(e);
                if (!store.questBoardOpen && !guardDrawerDraftBeforeSwitch()) return;
                closeAllPopovers();
                playDistrictSelect();
                openQuestBoard();
              }}
            >
              <WorldIcon
                name="questBoard"
                size={14}
                tone={store.questBoardOpen ? "amber" : "cerulean"}
              />
              <span>{t("theWorld.hud.questBoardLabel")}</span>
              {effectiveActiveQuestCount > 0 ? (
                <span className="the-world-hud-badge is-ops" data-quest-hud="active">
                  {effectiveActiveQuestCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              className={`the-world-btn${store.mailboxOpen ? " is-active" : ""}`}
              data-hud-entry="mailbox"
              aria-label={mailboxButtonAria}
              aria-pressed={store.mailboxOpen}
              title={t("theWorld.hud.mailboxNewsTitle")}
              onClick={(e) => {
                blurIfPointerClick(e);
                handleOpenMailbox();
              }}
            >
              <WorldIcon name="mail" size={14} tone={store.mailboxOpen ? "amber" : "teal"} />
              <span>{t("theWorld.hud.mailboxShortLabel")}</span>
              {effectiveUnreadNewsMail > 0 ? (
                <span className="the-world-hud-badge is-unread" data-mailbox-hud="unread">
                  {effectiveUnreadNewsMail}
                </span>
              ) : null}
            </button>

            <span className="the-world-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className={`the-world-btn${store.overviewMode ? " is-active" : ""}`}
              data-hud-entry="flight"
              aria-label={t("theWorld.hud.overviewAria")}
              aria-pressed={store.overviewMode}
              title={t("theWorld.hud.overviewTitle")}
              onClick={(e) => {
                blurIfPointerClick(e);
                if (!store.overviewMode && !guardDrawerDraftBeforeSwitch()) return;
                closeAllPopovers();
                playOverviewToggle(!store.overviewMode);
                toggleOverviewMode();
              }}
            >
              <WorldIcon name={store.overviewMode ? "sparkle" : "mapOverview"} size={14} tone={store.overviewMode ? "amber" : "moss"} />
              <span>{t("theWorld.hud.overviewLabel")}</span>
            </button>

            {/* 통합 도구 드롭다운 버튼 */}
            <button
              type="button"
              className={`the-world-btn${toolsOpen || envOpen ? " is-active" : ""}`}
              data-hud-entry="tools"
              aria-label={t("theWorld.hud.toolsAria")}
              aria-expanded={toolsOpen}
              aria-disabled={modalBlocked || undefined}
              title={t("theWorld.hud.toolsLabel")}
              onClick={(e) => {
                blurIfPointerClick(e);
                if (!toolsOpen && modalBlocked) return;
                const next = !toolsOpen;
                if (fastTravelOpenProp === true && onToggleFastTravel) {
                  onToggleFastTravel();
                }
                playDistrictHover();
                setToolsMenuOpen(next);
              }}
            >
              <WorldIcon name="settings" size={14} tone={toolsOpen || envOpen ? "amber" : "cerulean"} />
              <span>{t("theWorld.hud.toolsLabel")}</span>
              <span className="the-world-tools-caret" aria-hidden="true">{toolsOpen ? "▴" : "▾"}</span>
            </button>

            {/* 독립 도움말(?) 조작 가이드 버튼 */}
            <button
              type="button"
              className={`the-world-btn the-world-help-btn${controlsGuideOpen ? " is-active" : ""}`}
              data-hud-entry="guide"
              aria-label={t("theWorld.hud.guideAria")}
              aria-pressed={controlsGuideOpen}
              title={t("theWorld.hud.guideTitle")}
              onClick={(e) => {
                blurIfPointerClick(e);
                if (!controlsGuideOpen && !guardDrawerDraftBeforeSwitch()) return;
                closeAllPopovers();
                playDistrictSelect();
                onToggleControlsGuide?.();
              }}
            >
              <WorldIcon name="question" size={14} tone={controlsGuideOpen ? "amber" : "cerulean"} />
              <kbd className="the-world-keycap">?</kbd>
            </button>

            {debugPanelVisible ? (
              <button
                type="button"
                className={`the-world-btn is-icon-only${debugOpen ? " is-active" : ""}`}
                aria-label={t("theWorld.hud.debugAria")}
                aria-expanded={debugOpen}
                aria-disabled={modalBlocked || undefined}
                title={t("theWorld.hud.debugTitle")}
                onClick={(e) => {
                  blurIfPointerClick(e);
                  if (!debugOpen && modalBlocked) return;
                  const next = !debugOpen;
                  if (fastTravelOpenProp === true && onToggleFastTravel) {
                    onToggleFastTravel();
                  }
                  setDebugPopoverOpen(next);
                }}
              >
                <WorldIcon name="tool" size={14} tone={debugOpen ? "amber" : "cerulean"} />
              </button>
            ) : null}
          </div>
        </div>

        {/* 통합 도구 3그룹 드롭다운 팝오버 (업무·의식 / 분위기·연출 / 환경·설정) */}
        {toolsOpen ? (
          <section
            className="the-world-debug-popover the-world-tools-popover"
            role="dialog"
            aria-label={t("theWorld.hud.toolsAria")}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <div className="the-world-crest" aria-hidden="true" />
            <header className="the-world-debug-head">
              <span className="the-world-debug-title">
                <WorldIcon name="settings" size={13} tone="amber" />
                <span>{t("theWorld.hud.toolsLabel")}</span>
              </span>
              <button
                type="button"
                className="the-world-chat-icon-btn"
                aria-label={t("theWorld.panel.closeAria")}
                onClick={() => setToolsMenuOpen(false)}
              >
                <WorldIcon name="close" size={14} />
              </button>
            </header>

            <div className="the-world-tools-groups">
              {/* 그룹 1: 업무 · 의식 */}
              <div className="the-world-tools-group" data-tools-group="ops">
                <span className="the-world-tools-group-title">{t("theWorld.tools.groupOps")}</span>
                <div className="the-world-tools-grid">
                  {onRingParadeBell ? (
                    <button
                      type="button"
                      className={`the-world-tools-item${store.standupOpen ? " is-active" : ""}${effectiveAttentionCount > 0 ? " is-attention" : ""}`}
                      aria-label={t("theWorld.standup.toolAria")}
                      onClick={() => {
                        closeAllPopovers();
                        onRingParadeBell();
                      }}
                    >
                      <WorldIcon name="bell" size={14} tone="amber" />
                      <span className="the-world-tools-item-label">{t("theWorld.standup.toolLabel")}</span>
                      {effectiveStandupBadgeCount > 0 ? (
                        <span className="the-world-hud-badge">{effectiveStandupBadgeCount}</span>
                      ) : null}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className={`the-world-tools-item${store.gazetteOpen ? " is-active" : ""}`}
                    aria-label={t("theWorld.hud.gazetteAria")}
                    onClick={() => {
                      if (!store.gazetteOpen && !guardDrawerDraftBeforeSwitch()) return;
                      closeAllPopovers();
                      playDistrictSelect();
                      if (onOpenGazette) onOpenGazette();
                      else toggleGazette();
                    }}
                  >
                    <WorldIcon name="gazette" size={14} tone="amber" />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.gazetteLabel")}</span>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item${store.focusTimerOpen ? " is-active" : ""}`}
                    aria-label={t("theWorld.hud.focusTimerAria")}
                    aria-pressed={store.focusTimerOpen}
                    onClick={() => {
                      closeAllPopovers();
                      playDistrictSelect();
                      toggleFocusTimer();
                    }}
                  >
                    <WorldIcon name="clock" size={14} tone={store.focusTimerOpen ? "amber" : "teal"} />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.focusTimerLabel")}</span>
                    {store.focusTodaySessions > 0 ? (
                      <span className="the-world-tools-meta">
                        {t("theWorld.focusTimer.todayCount", { count: store.focusTodaySessions })}
                      </span>
                    ) : null}
                  </button>

                  <button
                    type="button"
                    className="the-world-tools-item"
                    aria-label={t("theWorld.hud.createCommodoreAria")}
                    onClick={() => {
                      closeAllPopovers();
                      onCreateCommodore();
                    }}
                  >
                    <WorldIcon name="recruit" size={14} tone="amber" />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.recruitLabel")}</span>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item${trophyHallOpen ? " is-active" : ""}`}
                    data-tools-action="trophy-hall"
                    aria-label={t("theWorld.hud.trophyHallAria")}
                    onClick={() => {
                      if (!trophyHallOpen && !guardDrawerDraftBeforeSwitch()) return;
                      closeAllPopovers();
                      if (onOpenTrophyHall) {
                        onOpenTrophyHall();
                      } else {
                        playDistrictSelect();
                        openTrophyHall();
                      }
                    }}
                  >
                    <WorldIcon name="trophy" size={14} tone="amber" />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.trophyHallLabel")}</span>
                    {(trophyCompletedCount ?? 0) > 0 ? (
                      <span className="the-world-tools-meta">{trophyCompletedCount}</span>
                    ) : null}
                  </button>

                  {onOpenRoutineBoard ? (() => {
                    const routines = snapshot.routines ?? [];
                    const routineAttentionCount = routines.filter((r) => r.needsAttention).length;
                    return (
                      <button
                        type="button"
                        className={`the-world-tools-item${routineBoardOpen ? " is-active" : ""}${routineAttentionCount > 0 ? " is-attention" : ""}`}
                        data-tools-action="routine-board"
                        aria-label={t("theWorld.hud.routineBoardAria")}
                        onClick={() => {
                          if (!routineBoardOpen && !guardDrawerDraftBeforeSwitch()) return;
                          closeAllPopovers();
                          onOpenRoutineBoard();
                        }}
                      >
                        <WorldIcon name="windmill" size={14} tone="amber" />
                        <span className="the-world-tools-item-label">{t("theWorld.hud.routineBoardLabel")}</span>
                        {routineAttentionCount > 0 ? (
                          <span className="the-world-hud-badge">{routineAttentionCount}</span>
                        ) : routines.length > 0 ? (
                          <span className="the-world-tools-meta">{routines.length}</span>
                        ) : null}
                      </button>
                    );
                  })() : null}

                  {onOpenMemoryArchive ? (
                    <button
                      type="button"
                      className={`the-world-tools-item${memoryArchiveOpen ? " is-active" : ""}`}
                      data-tools-action="memory-archive"
                      data-testid="world-tools-memory-archive"
                      aria-label={t("theWorld.hud.memoryArchiveAria")}
                      onClick={() => {
                        if (!memoryArchiveOpen && !guardDrawerDraftBeforeSwitch()) return;
                        closeAllPopovers();
                        onOpenMemoryArchive();
                      }}
                    >
                      <WorldIcon name="memory" size={14} tone="teal" />
                      <span className="the-world-tools-item-label">{t("theWorld.hud.memoryArchiveLabel")}</span>
                      {(memoryTotalCount ?? 0) > 0 ? (
                        <span className="the-world-tools-meta" data-testid="world-tools-memory-count">
                          {memoryTotalCount}
                        </span>
                      ) : null}
                    </button>
                  ) : null}

                  {onOpenCampaignBoard ? (
                    <button
                      type="button"
                      className={`the-world-tools-item${campaignBoardOpen ? " is-active" : ""}`}
                      data-tools-action="campaign-board"
                      data-testid="world-tools-campaign-board"
                      aria-label={t("theWorld.hud.campaignBoardAria")}
                      onClick={() => {
                        if (!campaignBoardOpen && !guardDrawerDraftBeforeSwitch()) return;
                        closeAllPopovers();
                        onOpenCampaignBoard();
                      }}
                    >
                      <WorldIcon name="crew" size={14} tone="indigo" />
                      <span className="the-world-tools-item-label">{t("theWorld.hud.campaignBoardLabel")}</span>
                      {(campaignTotalCount ?? 0) > 0 ? (
                        <span className="the-world-tools-meta" data-testid="world-tools-campaign-count">
                          {campaignTotalCount}
                        </span>
                      ) : null}
                    </button>
                  ) : null}
                </div>
              </div>

              {/* 그룹 2: 분위기 · 연출 */}
              <div className="the-world-tools-group" data-tools-group="mood">
                <span className="the-world-tools-group-title">{t("theWorld.tools.groupMood")}</span>
                <div className="the-world-tools-grid">
                  <button
                    type="button"
                    className={`the-world-tools-item${store.photoMode ? " is-active" : ""}`}
                    aria-label={t("theWorld.hud.photoModeAria")}
                    onClick={() => {
                      if (!store.photoMode && !guardDrawerDraftBeforeSwitch()) return;
                      closeAllPopovers();
                      playPhotoShutter();
                      togglePhotoMode();
                    }}
                  >
                    <WorldIcon name="camera" size={14} tone="cerulean" />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.photoModeLabel")}</span>
                    <kbd className="the-world-keycap">P</kbd>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item${store.cinemaMode ? " is-active" : ""}`}
                    aria-label={t("theWorld.hud.cinemaAria")}
                    onClick={() => {
                      if (!store.cinemaMode && !guardDrawerDraftBeforeSwitch()) return;
                      closeAllPopovers();
                      playDistrictSelect();
                      if (onToggleCinemaMode) onToggleCinemaMode();
                      else toggleCinemaMode();
                    }}
                  >
                    <WorldIcon name="cinema" size={14} tone="teal" />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.cinemaLabel")}</span>
                    <kbd className="the-world-keycap">C</kbd>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item${store.emoteWheelOpen ? " is-active" : ""}`}
                    aria-label={t("theWorld.emote.wheelAria")}
                    onClick={() => {
                      if (!store.emoteWheelOpen && !guardDrawerDraftBeforeSwitch()) return;
                      closeAllPopovers();
                      playDistrictSelect();
                      toggleEmoteWheel();
                    }}
                  >
                    <WorldIcon name="cheer" size={14} tone="rose" />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.emoteBtn")}</span>
                    <kbd className="the-world-keycap">B</kbd>
                  </button>

                  <button
                    type="button"
                    className="the-world-tools-item"
                    aria-label={t("theWorld.lanternFestival.aria")}
                    onClick={() => {
                      closeAllPopovers();
                      playDistrictSelect();
                      triggerSkyLanternFestival();
                    }}
                  >
                    <WorldIcon name="sparkle" size={14} tone="amber" />
                    <span className="the-world-tools-item-label">{t("theWorld.lanternFestival.label")}</span>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item is-full-row${store.stampBookOpen ? " is-active" : ""}`}
                    aria-label={t("theWorld.stamps.hudAria")}
                    onClick={() => {
                      if (!store.stampBookOpen && !guardDrawerDraftBeforeSwitch()) return;
                      closeAllPopovers();
                      playDistrictSelect();
                      toggleStampBook();
                    }}
                  >
                    <WorldIcon name="trophy" size={14} tone="amber" />
                    <span className="the-world-tools-item-label">{t("theWorld.stamps.hudLabel")}</span>
                    <span className="the-world-tools-meta">
                      {store.unlockedStamps.length}/{WORLD_STAMP_IDS.length}
                    </span>
                  </button>
                </div>
              </div>

              {/* 그룹 3: 환경 · 설정 */}
              <div className="the-world-tools-group" data-tools-group="env">
                <span className="the-world-tools-group-title">{t("theWorld.tools.groupEnv")}</span>
                <div className="the-world-tools-grid">
                  <button
                    type="button"
                    className={`the-world-tools-item${envOpen ? " is-active" : ""}`}
                    aria-label={t("theWorld.hud.envAria")}
                    onClick={() => {
                      playDistrictHover();
                      setWeatherPopoverOpen(true);
                    }}
                  >
                    <WorldIcon
                      name={activeWeather === "clear" ? "weather" : activeWeatherMeta.icon}
                      size={14}
                      tone={activeWeatherMeta.tone}
                    />
                    <span className="the-world-tools-item-label">{t("theWorld.hud.envShortLabel")}</span>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item${!store.soundMuted ? " is-active" : ""}`}
                    aria-label={store.soundMuted ? t("theWorld.hud.soundOffAria") : t("theWorld.hud.soundOnAria")}
                    aria-pressed={!store.soundMuted}
                    onClick={() => {
                      const nextMuted = !store.soundMuted;
                      setWorldAudioMuted(nextMuted);
                      toggleSoundMuted();
                      if (!nextMuted) playDistrictHover();
                    }}
                  >
                    <WorldIcon
                      name={store.soundMuted ? "soundOff" : "soundOn"}
                      size={14}
                      tone={store.soundMuted ? "inherit" : "teal"}
                    />
                    <span className="the-world-tools-item-label">
                      {store.soundMuted ? t("theWorld.hud.soundOffLabel") : t("theWorld.hud.soundOnLabel")}
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item is-full-row${store.graphicsQuality !== "auto" ? " is-active" : ""}`}
                    aria-label={t("theWorld.graphics.aria")}
                    onClick={() => {
                      playDistrictHover();
                      cycleGraphicsQuality();
                    }}
                  >
                    <WorldIcon
                      name="sparkle"
                      size={14}
                      tone={store.graphicsQuality === "eco" ? "moss" : store.graphicsQuality === "high" ? "amber" : "cerulean"}
                    />
                    <span className="the-world-tools-item-label">{t("theWorld.graphics.label")}</span>
                    <span className="the-world-tools-meta">
                      {t(
                        store.graphicsQuality === "high"
                          ? "theWorld.graphics.high"
                          : store.graphicsQuality === "eco"
                            ? "theWorld.graphics.eco"
                            : "theWorld.graphics.auto",
                      )}
                    </span>
                  </button>
                </div>
              </div>
            </div>

            {/* 2단계 위험 확인 구역: 초원 진행 기록 초기화 */}
            <div className="the-world-tools-footer">
              {resetConfirmOpen ? (
                <div className="the-world-tools-reset-confirm" role="alert">
                  <div className="the-world-tools-reset-copy">
                    <span className="the-world-tools-reset-question">{t("theWorld.hud.resetQuestion")}</span>
                    <span className="the-world-tools-reset-detail">{t("theWorld.hud.resetDetail")}</span>
                  </div>
                  <div className="the-world-tools-reset-actions">
                    <button
                      type="button"
                      className="the-world-tools-reset-btn is-danger"
                      onClick={handleConfirmResetProgress}
                    >
                      {t("theWorld.hud.resetConfirm")}
                    </button>
                    <button
                      type="button"
                      className="the-world-tools-reset-btn"
                      onClick={() => setResetConfirmOpen(false)}
                    >
                      {t("theWorld.hud.resetCancel")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="the-world-tools-reset-trigger is-danger"
                  aria-label={t("theWorld.hud.resetTrigger")}
                  onClick={() => {
                    playDistrictHover();
                    setResetConfirmOpen(true);
                  }}
                >
                  <WorldIcon name="warning" size={13} tone="inherit" />
                  <span>{t("theWorld.hud.resetTrigger")}</span>
                </button>
              )}
            </div>
          </section>
        ) : null}

        {/* 환경 퀵 팝오버 (날씨 4종 + 시간대 원클릭 전환) */}
        {envOpen ? (
          <section
            className="the-world-debug-popover the-world-env-popover"
            role="dialog"
            aria-label={t("theWorld.hud.envAria")}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <div className="the-world-crest" aria-hidden="true" />
            <header className="the-world-debug-head">
              <span className="the-world-debug-title">
                <WorldIcon name="weather" size={13} tone="amber" />
                <span>{t("theWorld.hud.envTitle")}</span>
              </span>
              <button
                type="button"
                className="the-world-chat-icon-btn"
                aria-label={t("theWorld.hud.envCloseAria")}
                onClick={() => setWeatherPopoverOpen(false)}
              >
                <WorldIcon name="close" size={14} />
              </button>
            </header>

            <div className="the-world-debug-body">
              <div className="the-world-debug-section">
                <span className="the-world-debug-label">{t("theWorld.ambiance.label")}</span>
                <div
                  className="the-world-ambiance-grid"
                  role="group"
                  aria-label={t("theWorld.ambiance.groupAria")}
                >
                  {WORLD_AMBIANCE_PRESETS.map((preset) => {
                    const active = activeAmbiancePresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`the-world-debug-pill the-world-ambiance-pill${active ? " is-active" : ""}`}
                        data-ambiance-preset={preset.id}
                        aria-pressed={active}
                        onClick={() => handleSelectAmbiancePreset(preset)}
                      >
                        <WorldIcon name={preset.icon} size={13} tone={active ? "amber" : preset.tone} />
                        <span>{t(preset.labelKey)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="the-world-debug-section">
                <span className="the-world-debug-label">{t("theWorld.weather.label")}</span>
                <div className="the-world-debug-pills" role="group" aria-label={t("theWorld.weather.groupAria")}>
                  {WEATHER_MODES.map((item) => {
                    const active = activeWeather === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`the-world-debug-pill${active ? " is-active" : ""}`}
                        aria-pressed={active}
                        onClick={() => handleSelectWeather(item.id)}
                      >
                        <WorldIcon name={item.icon} size={13} tone={active ? "amber" : item.tone} />
                        <span>{t(item.key)}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="the-world-env-sky-row">
                  <button
                    type="button"
                    className={`the-world-debug-pill${store.auroraEnabled ? " is-active" : ""}`}
                    aria-label={t("theWorld.hud.auroraAria")}
                    aria-pressed={store.auroraEnabled}
                    onClick={() => {
                      playDistrictHover();
                      toggleAuroraEnabled();
                    }}
                  >
                    <WorldIcon name="rainbow" size={13} tone={store.auroraEnabled ? "amber" : "teal"} />
                    <span>{t("theWorld.hud.auroraToggle")}</span>
                  </button>
                  <button
                    type="button"
                    className={`the-world-debug-pill${store.campaignStarlightArcsEnabled ? " is-active" : ""}`}
                    aria-label={t("theWorld.campaign.arcToggleTitle")}
                    title={t("theWorld.campaign.arcToggleTitle")}
                    aria-pressed={store.campaignStarlightArcsEnabled}
                    data-testid="world-hud-campaign-arcs-toggle"
                    onClick={() => {
                      playDistrictHover();
                      toggleCampaignStarlightArcs();
                    }}
                  >
                    <WorldIcon name="sparkle" size={13} tone={store.campaignStarlightArcsEnabled ? "amber" : "cerulean"} />
                    <span>
                      {store.campaignStarlightArcsEnabled
                        ? t("theWorld.campaign.arcToggleOn")
                        : t("theWorld.campaign.arcToggleOff")}
                    </span>
                  </button>
                </div>
              </div>

              <div className="the-world-debug-section">
                <span className="the-world-debug-label">{t("theWorld.hud.timeLabel")}</span>
                <div className="the-world-debug-pills" role="group" aria-label={t("theWorld.hud.timeGroupAria")}>
                  {TIME_MODES.map((item) => {
                    const active = activeTime === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`the-world-debug-pill${active ? " is-active" : ""}`}
                        aria-pressed={active}
                        onClick={() => handleSelectTime(item.id)}
                      >
                        <WorldIcon name={item.icon} size={13} tone={active ? "amber" : item.tone} />
                        <span>{t(item.key)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="the-world-debug-section">
                <span className="the-world-debug-label">{t("theWorld.hud.bgmLabel")}</span>
                <div className="the-world-bgm-row">
                  <button
                    type="button"
                    className={`the-world-debug-pill the-world-bgm-toggle${store.bgmEnabled ? " is-active" : ""}`}
                    aria-label={t("theWorld.hud.bgmAria")}
                    aria-pressed={store.bgmEnabled}
                    onClick={() => {
                      playDistrictHover();
                      if (onToggleBgm) onToggleBgm();
                      else toggleBgm();
                    }}
                  >
                    <WorldIcon name="music" size={13} tone={store.bgmEnabled ? "amber" : "teal"} />
                    <span>{store.bgmEnabled ? t("theWorld.hud.bgmToggleOn") : t("theWorld.hud.bgmToggleOff")}</span>
                  </button>
                </div>
                <span className="the-world-bgm-hint">{t("theWorld.hud.bgmHint")}</span>
              </div>
            </div>
          </section>
        ) : null}

        {/* 개발자 디버그 · 연출 테스트 팝오버 (Alt+Shift+D 활성 시에만 노출) */}
        {debugPanelVisible && debugOpen ? (
          <section
            className="the-world-debug-popover"
            role="dialog"
            aria-label={t("theWorld.hud.debugAria")}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <div className="the-world-crest" aria-hidden="true" />
            <header className="the-world-debug-head">
              <span className="the-world-debug-title">
                <WorldIcon name="tool" size={13} tone="cerulean" />
                <span>{t("theWorld.hud.debugPanelTitle")}</span>
              </span>
              <button
                type="button"
                className="the-world-chat-icon-btn"
                aria-label={t("theWorld.panel.closeAria")}
                onClick={() => setDebugPopoverOpen(false)}
              >
                <WorldIcon name="close" size={14} />
              </button>
            </header>

            <div className="the-world-debug-body">
              <div className="the-world-debug-section">
                <span className="the-world-debug-label">{t("theWorld.hud.cameraLabel")}</span>
                <div className="the-world-debug-pills" role="group" aria-label={t("theWorld.hud.cameraGroupAria")}>
                  {CAMERA_MODES.map((item) => {
                    const active = store.cameraMode === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`the-world-debug-pill${active ? " is-active" : ""}`}
                        onClick={() => setWorldCameraMode(item.id)}
                      >
                        <WorldIcon name={item.icon} size={13} tone={active ? "amber" : item.tone} />
                        <span>{t(item.key)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="the-world-debug-section">
                <span className="the-world-debug-label">{t("theWorld.hud.simLabel")}</span>
                <div className="the-world-debug-grid" role="group" aria-label={t("theWorld.hud.simGroupAria")}>
                  <button
                    type="button"
                    className="the-world-debug-pill"
                    onClick={() => {
                      triggerWorldChoreography("delegate");
                      onStatusBanner(t("theWorld.hud.simDelegateToast"));
                    }}
                  >
                    <WorldIcon name="scroll" size={13} tone="amber" />
                    <span>{t("theWorld.hud.simDelegate")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-debug-pill"
                    onClick={() => {
                      triggerWorldChoreography("report");
                      onStatusBanner(t("theWorld.hud.simReportToast"));
                    }}
                  >
                    <WorldIcon name="crate" size={13} tone="rose" />
                    <span>{t("theWorld.hud.simReport")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-debug-pill"
                    onClick={() => {
                      triggerWorldChoreography("handoff");
                      onStatusBanner(t("theWorld.hud.simHandoffToast"));
                    }}
                  >
                    <WorldIcon name="baton" size={13} tone="cerulean" />
                    <span>{t("theWorld.hud.simHandoff")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-debug-pill"
                    onClick={() => {
                      triggerWorldChoreography("celebrate");
                      onStatusBanner(t("theWorld.hud.simCelebrateToast"));
                    }}
                  >
                    <WorldIcon name="confetti" size={13} tone="amber" />
                    <span>{t("theWorld.hud.simCelebrate")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-debug-pill"
                    aria-label={t("theWorld.debug.levelUpTestAria")}
                    onClick={() => {
                      if (onTestLevelUp) {
                        onTestLevelUp();
                      } else {
                        triggerWorldChoreography("celebrate");
                        onStatusBanner(t("theWorld.debug.levelUpTest"));
                      }
                    }}
                  >
                    <WorldIcon name="sparkle" size={13} tone="amber" />
                    <span>{t("theWorld.debug.levelUpTest")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-debug-pill"
                    aria-label={t("theWorld.debug.rainbowTestAria")}
                    onClick={() => {
                      playDistrictSelect();
                      onTestRainbow?.();
                      onStatusBanner(t("theWorld.rainbow.toast"));
                    }}
                  >
                    <WorldIcon name="rainbow" size={13} tone="rose" />
                    <span>{t("theWorld.debug.rainbowTest")}</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        ) : null}
      </div>

      {/* 최초 진입 1회성 경량 조작 힌트 (localStorage 닫기 기억) */}
      {showOnboardingHint ? (
        <div
          className="the-world-onboarding-hint"
          role="note"
          aria-label={t("theWorld.onboarding.aria")}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <WorldIcon name="sparkle" size={12} tone="amber" />
          <span className="the-world-onboarding-hint-text">{t("theWorld.onboarding.hint")}</span>
          <button
            type="button"
            className="the-world-onboarding-hint-close"
            aria-label={t("theWorld.onboarding.dismissAria")}
            onClick={handleDismissOnboarding}
          >
            <WorldIcon name="close" size={11} />
          </button>
        </div>
      ) : null}

      {/* 관전 / 작업 동반자 모드 하단 중앙 디렉터 컨트롤 필 */}
      {store.cinemaMode ? (() => {
        const spotlightLabel = store.cinemaSpotlight || t("theWorld.cinema.defaultSpotlight");
        const canStep = store.cinemaSpotlightTotal > 1 && Boolean(onStepCinemaSpotlight);
        const canPick = store.cinemaStops.length > 0 && Boolean(onSelectCinemaSpotlight);
        const activeFilterDisabled = store.cinemaActiveCount === 0 && !store.cinemaActiveOnly;
        const activeFilterAria = activeFilterDisabled
          ? t("theWorld.cinema.activeOnlyEmptyAria")
          : t("theWorld.cinema.activeOnlyAria");
        const pauseAria = store.cinemaPaused
          ? t("theWorld.cinema.resumeAria")
          : t("theWorld.cinema.pauseAria");
        const statusLabelFor = (status: "attention" | "working" | "idle" | "landmark"): string => {
          switch (status) {
            case "attention":
              return t("theWorld.cinema.statusAttention");
            case "working":
              return t("theWorld.cinema.statusWorking");
            case "landmark":
              return t("theWorld.cinema.statusLandmark");
            default:
              return t("theWorld.cinema.statusIdle");
          }
        };
        return (
          <div
            ref={cinemaPillRef}
            className="the-world-cinema-pill"
            role="region"
            aria-label={t("theWorld.cinema.badge")}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {store.cinemaPickerOpen && canPick ? (
              <div
                className="the-world-cinema-picker"
                role="listbox"
                aria-label={t("theWorld.cinema.pickerAria")}
                onPointerDown={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
              >
                <div className="the-world-cinema-picker-head">
                  <span className="the-world-cinema-picker-title">{t("theWorld.cinema.pickerTitle")}</span>
                  <span className="the-world-cinema-picker-meta">
                    {store.cinemaSpotlightIndex + 1}/{store.cinemaStops.length}
                  </span>
                </div>
                <div className="the-world-cinema-picker-list">
                  {store.cinemaStops.map((stop, idx) => {
                    const isCurrent = idx === store.cinemaSpotlightIndex;
                    return (
                      <button
                        key={stop.key}
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        className={`the-world-cinema-picker-item${isCurrent ? " is-current" : ""}`}
                        onClick={(e) => {
                          blurIfPointerClick(e);
                          onSelectCinemaSpotlight?.(stop.key);
                        }}
                      >
                        <span
                          className={`the-world-cinema-picker-dot is-${stop.status}`}
                          aria-hidden="true"
                        />
                        <span className="the-world-cinema-picker-name">{stop.label}</span>
                        <span className={`the-world-cinema-picker-status is-${stop.status}`}>
                          {statusLabelFor(stop.status)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <span className="the-world-cinema-badge">
              <span
                className={`the-world-cinema-dot${store.cinemaPaused ? " is-paused" : ""}`}
                aria-hidden="true"
              />
              <WorldIcon name="cinema" size={13} tone="amber" />
              <span>{store.cinemaPaused ? t("theWorld.cinema.pausedTag") : t("theWorld.cinema.badge")}</span>
            </span>

            <div className="the-world-cinema-controls">
              {canStep ? (
                <button
                  type="button"
                  className="the-world-cinema-icon-btn"
                  aria-label={t("theWorld.cinema.prevAria")}
                  title={t("theWorld.cinema.prevAria")}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    onStepCinemaSpotlight?.(-1);
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                    <path d="M7.5 2.5L4 6l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : null}

              {canPick ? (
                <button
                  type="button"
                  className={`the-world-cinema-spotlight-btn${store.cinemaPickerOpen ? " is-open" : ""}`}
                  aria-label={t("theWorld.cinema.pickerAria")}
                  aria-haspopup="listbox"
                  aria-expanded={store.cinemaPickerOpen}
                  title={t("theWorld.cinema.pickerAria")}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    playDistrictHover();
                    toggleCinemaPickerOpen();
                  }}
                >
                  <span className="the-world-cinema-spotlight" aria-live="polite">
                    {spotlightLabel}
                  </span>
                  {store.cinemaSpotlightTotal > 1 ? (
                    <span className="the-world-cinema-count">
                      {store.cinemaSpotlightIndex + 1}/{store.cinemaSpotlightTotal}
                    </span>
                  ) : null}
                  <svg
                    className={`the-world-cinema-chevron${store.cinemaPickerOpen ? " is-open" : ""}`}
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path d="M2.2 6.2L5 3.4l2.8 2.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : (
                <div className="the-world-cinema-spotlight-wrap">
                  <span className="the-world-cinema-spotlight" aria-live="polite">
                    {spotlightLabel}
                  </span>
                  {store.cinemaSpotlightTotal > 1 ? (
                    <span className="the-world-cinema-count">
                      {store.cinemaSpotlightIndex + 1}/{store.cinemaSpotlightTotal}
                    </span>
                  ) : null}
                </div>
              )}

              {canStep ? (
                <button
                  type="button"
                  className="the-world-cinema-icon-btn"
                  aria-label={t("theWorld.cinema.nextAria")}
                  title={t("theWorld.cinema.nextAria")}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    onStepCinemaSpotlight?.(1);
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                    <path d="M4.5 2.5L8 6l-3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : null}

              <button
                type="button"
                className={`the-world-cinema-filter-btn${store.cinemaActiveOnly ? " is-active" : ""}`}
                aria-label={activeFilterAria}
                aria-pressed={store.cinemaActiveOnly}
                title={activeFilterAria}
                disabled={activeFilterDisabled}
                onClick={(e) => {
                  blurIfPointerClick(e);
                  if (onToggleCinemaActiveOnly) onToggleCinemaActiveOnly();
                  else toggleCinemaActiveOnly();
                }}
              >
                <span className="the-world-cinema-filter-dot" aria-hidden="true" />
                <span>{t("theWorld.cinema.activeOnly")}</span>
                {store.cinemaActiveCount > 0 ? (
                  <span className="the-world-cinema-filter-count">{store.cinemaActiveCount}</span>
                ) : null}
              </button>

              {onToggleCinemaPaused ? (
                <button
                  type="button"
                  className={`the-world-cinema-icon-btn${store.cinemaPaused ? " is-active" : ""}`}
                  aria-label={pauseAria}
                  aria-pressed={store.cinemaPaused}
                  title={pauseAria}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    onToggleCinemaPaused();
                  }}
                >
                  {store.cinemaPaused ? (
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                      <path d="M3.2 2.2l6.4 3.8-6.4 3.8V2.2z" />
                    </svg>
                  ) : (
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                      <rect x="2.6" y="2.2" width="2.4" height="7.6" rx="0.7" />
                      <rect x="7" y="2.2" width="2.4" height="7.6" rx="0.7" />
                    </svg>
                  )}
                </button>
              ) : null}
            </div>

            {store.cinemaSpotlightActorId && onChatCinemaSpotlight ? (
              <button
                type="button"
                className="the-world-cinema-action-btn"
                aria-label={t("theWorld.cinema.talkAria", { name: spotlightLabel })}
                title={t("theWorld.cinema.talkAria", { name: spotlightLabel })}
                onClick={() => onChatCinemaSpotlight(store.cinemaSpotlightActorId!)}
              >
                <WorldIcon name="chat" size={12} tone="cerulean" />
                <span>{t("theWorld.cinema.talkBtn")}</span>
              </button>
            ) : null}

            <button
              type="button"
              className={`the-world-cinema-icon-btn${store.bgmEnabled ? " is-active" : ""}`}
              aria-label={t("theWorld.cinema.bgmAria")}
              aria-pressed={store.bgmEnabled}
              title={t("theWorld.cinema.bgmAria")}
              onClick={() => {
                if (onToggleBgm) onToggleBgm();
                else toggleBgm();
              }}
            >
              <WorldIcon name="music" size={13} tone={store.bgmEnabled ? "amber" : "inherit"} />
            </button>

            {canStep || onToggleCinemaPaused ? (
              <>
                <span className="the-world-cinema-sep" aria-hidden="true" />
                <span className="the-world-cinema-hints">
                  {canStep ? (
                    <span className="the-world-cinema-hint">
                      <kbd className="the-world-keycap">←/→</kbd>
                      <span>{t("theWorld.cinema.hintSwitch")}</span>
                    </span>
                  ) : null}
                  {onToggleCinemaPaused ? (
                    <span className="the-world-cinema-hint">
                      <kbd className="the-world-keycap">Space</kbd>
                      <span>{t("theWorld.cinema.hintPin")}</span>
                    </span>
                  ) : null}
                </span>
              </>
            ) : null}

            <span className="the-world-cinema-sep" aria-hidden="true" />

            <button
              type="button"
              className="the-world-cinema-exit-btn"
              aria-label={t("theWorld.cinema.exitAria")}
              onClick={() => {
                playDistrictSelect();
                if (onToggleCinemaMode) onToggleCinemaMode();
                else toggleCinemaMode();
              }}
            >
              <span>{t("theWorld.cinema.exit")}</span>
              <kbd className="the-world-keycap">Esc</kbd>
            </button>
          </div>
        );
      })() : null}

      {/* 하단 좌측 미니 액션 필: 이모트(1·2·3) + 제독 외형 꾸미기 */}
      {!hideBottom && !store.photoMode && !store.cinemaMode && !store.chatActive ? (
        <div
          className="the-world-quick-bar"
          role="toolbar"
          aria-label={t("theWorld.hud.quickBarAria")}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="the-world-bar">
            <button
              type="button"
              className="the-world-btn the-world-quick-btn"
              aria-label={t("theWorld.hud.emoteWaveAria")}
              title={t("theWorld.hud.emoteWaveAria")}
              onClick={(e) => {
                blurIfPointerClick(e);
                handleTriggerEmote("wave");
              }}
            >
              <span className="the-world-keycap">1</span>
              <WorldIcon name="greet" size={13} tone="amber" />
              <span>{t("theWorld.hud.emoteWave")}</span>
            </button>

            <button
              type="button"
              className="the-world-btn the-world-quick-btn"
              aria-label={t("theWorld.hud.emoteCheerAria")}
              title={t("theWorld.hud.emoteCheerAria")}
              onClick={(e) => {
                blurIfPointerClick(e);
                handleTriggerEmote("cheer");
              }}
            >
              <span className="the-world-keycap">2</span>
              <WorldIcon name="cheer" size={13} tone="rose" />
              <span>{t("theWorld.hud.emoteCheer")}</span>
            </button>

            <button
              type="button"
              className="the-world-btn the-world-quick-btn"
              aria-label={t("theWorld.hud.emoteSpinAria")}
              title={t("theWorld.hud.emoteSpinAria")}
              onClick={(e) => {
                blurIfPointerClick(e);
                handleTriggerEmote("jump");
              }}
            >
              <span className="the-world-keycap">3</span>
              <WorldIcon name="spin" size={13} tone="cerulean" />
              <span>{t("theWorld.hud.emoteSpin")}</span>
            </button>

            <span className="the-world-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className={`the-world-btn the-world-quick-btn${store.admiralCustomizerOpen ? " is-active" : ""}`}
              aria-label={t("theWorld.hud.lookAria")}
              aria-pressed={store.admiralCustomizerOpen}
              title={t("theWorld.hud.admiralStyleAria")}
              onClick={(e) => {
                blurIfPointerClick(e);
                handleOpenCustomizer();
              }}
            >
              <WorldIcon name="hat" size={13} tone="amber" />
              <span>{t("theWorld.hud.lookLabel")}</span>
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
});
