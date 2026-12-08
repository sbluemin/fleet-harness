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
  type WorldCameraMode,
  type WorldPlayerEmote,
  type WorldSnapshot,
  type WorldTimeMode,
  type WorldVillageSpec,
  type WorldWeatherMode,
} from "../../shared/world-types.js";
import {
  playDistrictHover,
  playDistrictSelect,
  playOverviewToggle,
  playPhotoShutter,
  setWorldAudioMuted,
} from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  applyAmbiancePreset,
  closeAllHudPopovers,
  cycleGraphicsQuality,
  hasOpenWorldModal,
  openAdmiralCustomizer,
  openCampaignBoard,
  openMailbox,
  openQuestBoard,
  openTrophyHall,
  openWarRoom,
  requestPlayerEmote,
  resetWorldProgressData,
  setCinemaPickerOpen,
  setDebugPopoverOpen,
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
  toggleSoundMuted,
  toggleStampBook,
  triggerSkyLanternFestival,
  triggerWorldChoreography,
  useCurrentZone,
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

/**
 * 마우스·터치 클릭(`detail > 0`) 후 HUD 버튼에 포커스가 남아 글로벌 `Enter`(월드 채팅) 단축키를
 * 가로채는 현상을 막는다. 키보드 `Tab`+`Enter`(`detail === 0`) 접근성 포커스는 유지한다.
 */
function blurIfPointerClick(event: MouseEvent<HTMLButtonElement>): void {
  if (event.detail > 0) {
    event.currentTarget.blur();
  }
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
  readonly onFocusWorkingActor?: ((actorId: string) => void) | undefined;
  readonly onOnboardingHintVisibleChange?: ((visible: boolean) => void) | undefined;
  readonly onResetWorldLocalData?: (() => void) | undefined;
  readonly debugPanelVisible?: boolean | undefined;
  readonly currentZoneLabel?: string | null | undefined;
  readonly currentZoneTone?: IdentityTone | null | undefined;
}

/**
 * 고대비 Starlight Glass 미니멀 게임 HUD.
 *
 * - 좌상단: 현재 체류 구역명 배지
 * - 우상단: 핵심 액션(`상황실` · `퀘스트` · `별빛 비행`) + 미확인 우편 배지 + `도구 ▾` + `?` 가이드 + `콘솔`
 * - 모든 HUD 팝오버(`tools` · `weather` · `debug`)는 `world-store.ts` 상태로 통합 관리되어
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
  onFocusWorkingActor,
  onOnboardingHintVisibleChange,
  onResetWorldLocalData,
  debugPanelVisible = false,
  currentZoneLabel: currentZoneLabelProp,
  currentZoneTone: currentZoneToneProp,
}: WorldHudProps) {
  const store = useWorldStore();
  const currentZone = useCurrentZone();
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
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
  const workingCycleIdxRef = useRef(0);
  const t = getWorldT(locale);

  const modalBlocked = Boolean(anyModalOpenProp) || controlsGuideOpen || hasOpenWorldModal(store);
  const toolsOpen = store.toolsMenuOpen && !modalBlocked;
  const envOpen = store.weatherPopoverOpen && !modalBlocked;
  const debugOpen = store.debugPopoverOpen && !modalBlocked;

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

  const closeAllPopovers = useCallback(() => {
    closeAllHudPopovers();
    const active = document.activeElement;
    if (
      active instanceof HTMLElement
      && (hudTopRef.current?.contains(active) || zoneAnchorRef.current?.contains(active))
    ) {
      active.blur();
    }
  }, []);

  const guardDrawerDraftBeforeSwitch = useCallback((): boolean => {
    const anchor = hudTopRef.current ?? zoneAnchorRef.current;
    if (guardDrawerDraft(anchor, onStatusBanner, t)) return true;
    closeAllPopovers();
    return false;
  }, [closeAllPopovers, onStatusBanner, t]);

  const anyHudPopoverOpen = toolsOpen || envOpen || debugOpen;
  usePopupDismiss({
    open: anyHudPopoverOpen,
    surfaceRef: hudTopRef,
    anchorRefs: [hudTopRef],
    outsidePolicy: "topmost",
    onDismiss: () => {
      closeAllPopovers();
    },
  });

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

  const isAnyPopoverOpen = toolsOpen || envOpen || debugOpen;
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
      {/* 좌상단 현재 체류 구역 표시 배지 */}
      <div ref={zoneAnchorRef} className="the-world-zone-anchor">
        {!store.photoMode && !store.cinemaMode ? (
          <div
            className="the-world-zone-badge"
            role="status"
            aria-label={t("theWorld.hud.zoneAria", { zone: resolvedZoneLabel })}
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
          </div>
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
