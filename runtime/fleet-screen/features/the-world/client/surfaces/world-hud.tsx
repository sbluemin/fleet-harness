import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";

import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";

import {
  formatCommodoreStatusLabel,
  formatCommodoreStepLabel,
  resolveCommodoreStatusFromActor,
} from "../../shared/commodore-status-projection.js";
import { resolveVillageWorkSource } from "../village-aura-state.js";
import {
  WORLD_ADMIRAL_ACTOR_ID,
  type WorldAdmiralLiveState,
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
  closeActorInteraction,
  closeAllHudPopovers,
  cycleGraphicsQuality,
  hasOpenWorldModal,
  openAdmiralCommandRoom,
  openAdmiralCustomizer,
  openMailbox,
  openQuestBoard,
  openTrophyHall,
  openWarRoom,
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
  toggleWorldDisplayContrast,
  toggleWorldDisplayScale,
  triggerSkyLanternFestival,
  triggerWorldChoreography,
  useWorldStore,
  WORLD_STAMP_IDS,
} from "../world-store.js";
import {
  findMatchingAmbiancePreset,
  WORLD_AMBIANCE_PRESETS,
  type WorldAmbiancePreset,
} from "../world-ambiance-presets.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { guardDrawerDraft } from "./world-panel-modal.js";
import {
  APPROVAL_HOLD_SECONDS,
  APPROVAL_LOW_SECONDS,
  formatApprovalRemaining,
  secondsUntilExpiry,
  useApprovalClock,
} from "./world-approval-card.js";
import type { WorldLandmarkInteractTarget } from "./use-world-shortcuts.js";

/**
 * 마우스·터치 클릭(`detail > 0`) 후 HUD 버튼에 포커스가 남아 글로벌 `Enter`(월드 채팅) 단축키를
 * 가로채는 현상을 막는다. 키보드 `Tab`+`Enter`(`detail === 0`) 접근성 포커스는 유지한다.
 */
function blurIfPointerClick(event: MouseEvent<HTMLButtonElement>): void {
  if (event.detail > 0) {
    event.currentTarget.blur();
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
      data-visible="false"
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
  readonly soonestApprovalExpiresAt?: number | undefined;
  readonly renderApprovalLifeRing?: ((props: {
    readonly seconds?: number | undefined;
    readonly total?: number | undefined;
  }) => ReactNode) | undefined;
  readonly approvalsOpen?: boolean | undefined;
  readonly approvalCardCollapsed?: boolean | undefined;
  readonly activeQuestCount?: number | undefined;
  readonly onOpenApprovals?: (() => void) | undefined;
  readonly onOpenAttention?: (() => void) | undefined;
  readonly anyModalOpen?: boolean | undefined;
  readonly onCreateCommodore?: (() => void) | undefined;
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
  readonly onOpenAdmiralCustomizer?: (() => void) | undefined;
  readonly admiralLive?: WorldAdmiralLiveState | null | undefined;
  readonly onOpenAdmiralCommandRoom?: (() => void) | undefined;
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
}

/**
 * 고대비 Starlight Glass 미니멀 게임 HUD.
 *
 * - 우상단: 핵심 액션(`상황실` · `퀘스트` · `별빛 비행`) + 미확인 우편 배지 + `도구 ▾` + `?` 가이드 + `콘솔`
 * - 모든 HUD 팝오버(`tools` · `weather` · `debug`)는 `world-store.ts` 상태로 통합 관리되어
 *   `Esc` 입력 시 최상위 1겹만 닫고 더 월드 전체를 종료하지 않는다.
 * - 최초 진입 1회성 경량 조작 힌트(`localStorage` 닫기 기억)와 하단 중앙 이모트(1·2·3)·외형 퀵 바 제공(채팅은 좌하단).
 */
export const WorldHud = memo(function WorldHud({
  snapshot,
  locale,
  reducedMotion: _reducedMotion,
  toastMessage,
  toastKind = "info",
  hideBottom: _hideBottom,
  urgentQuestCount,
  attentionItemsCount,
  standupAgendaCount,
  pendingApprovalsCount,
  soonestApprovalExpiresAt,
  renderApprovalLifeRing,
  approvalsOpen = false,
  approvalCardCollapsed = false,
  activeQuestCount,
  onOpenApprovals,
  onOpenAttention,
  anyModalOpen: anyModalOpenProp,
  onCreateCommodore: _onCreateCommodore,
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
  onOpenAdmiralCustomizer,
  admiralLive,
  onOpenAdmiralCommandRoom,
  weatherMode: weatherModeProp,
  onSelectWeather,
  timeMode: timeModeProp,
  onSelectTimeMode,
  onOpenCustomizer,
  onTriggerEmote: _onTriggerEmote,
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
}: WorldHudProps) {
  const store = useWorldStore();
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [dangerOpen, setDangerOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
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
  const approvalClockNow = useApprovalClock(
    effectiveApprovalsCount > 0 && soonestApprovalExpiresAt !== undefined,
  );
  const approvalLeftSeconds = effectiveApprovalsCount > 0
    ? secondsUntilExpiry(soonestApprovalExpiresAt, approvalClockNow)
    : undefined;
  const approvalIsLow = approvalLeftSeconds !== undefined && approvalLeftSeconds <= APPROVAL_LOW_SECONDS;
  const approvalRemainingText = approvalLeftSeconds !== undefined
    ? formatApprovalRemaining(approvalLeftSeconds)
    : null;
  const approvalAriaLabel = approvalRemainingText !== null
    ? t(
        approvalIsLow ? "theWorld.approval.hudBadgeAriaLow" : "theWorld.approval.hudBadgeAriaUrgent",
        { count: effectiveApprovalsCount, time: approvalRemainingText },
      )
    : t("theWorld.approval.hudBadgeAria", { count: effectiveApprovalsCount });
  const approvalTitle = approvalRemainingText !== null
    ? t("theWorld.approval.hudBadgeTitleUrgent", { count: effectiveApprovalsCount, time: approvalRemainingText })
    : t("theWorld.approval.hudBadgeTitle", { count: effectiveApprovalsCount });
  const effectiveAttentionCount = attentionItemsCount !== undefined
    ? Math.max(0, attentionItemsCount)
    : Math.max(0, (urgentQuestCount ?? snapshot.attentionCount) - effectiveApprovalsCount);
  const attentionCountLabel = effectiveAttentionCount === 1
    ? t("theWorld.hud.attentionCountOne")
    : t("theWorld.hud.attentionCount", { count: effectiveAttentionCount });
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
      if (village) {
        return resolveVillageWorkSource(village, snapshot.actors) !== "none";
      }
      return a.state === "running";
    }),
    [snapshot.actors, villageByCommodoreId],
  );

  const activeWeather = weatherModeProp ?? store.weatherMode;
  const activeTime = timeModeProp ?? store.timeMode;
  const activeWeatherMeta = WEATHER_MODES.find((w) => w.id === activeWeather) ?? WEATHER_MODES[0]!;

  useEffect(() => {
    if (!debugPanelVisible && debugOpen) {
      setDebugPopoverOpen(false);
    }
  }, [debugOpen, debugPanelVisible]);

  useEffect(() => {
    if (!toolsOpen) {
      setExtrasOpen(false);
      setDangerOpen(false);
      setResetConfirmOpen(false);
    }
  }, [toolsOpen]);

  const closeAllPopovers = useCallback(() => {
    closeAllHudPopovers();
    const active = document.activeElement;
    if (active instanceof HTMLElement && hudTopRef.current?.contains(active)) {
      active.blur();
    }
  }, []);

  const guardDrawerDraftBeforeSwitch = useCallback((): boolean => {
    const anchor = hudTopRef.current;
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

  useEffect(() => {
    onOnboardingHintVisibleChange?.(false);
  }, [onOnboardingHintVisibleChange]);

  const hasActiveExtraMode =
    store.photoMode
    || store.cinemaMode
    || store.emoteWheelOpen
    || store.admiralCustomizerOpen
    || store.focusTimerOpen
    || store.stampBookOpen;

  return (
    <>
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
            <div className={`the-world-bar is-status-bar${(effectiveApprovalsCount > 0 || effectiveAttentionCount > 0) ? " is-attention-bar" : " is-working-bar"}${approvalIsLow ? " is-approval-low" : ""}`}>
              {effectiveApprovalsCount > 0 ? (
                <button
                  type="button"
                  className={`the-world-btn is-attention${approvalsOpen ? " is-active" : ""}${approvalCardCollapsed ? " is-collapsed-approval" : ""}${approvalIsLow ? " is-low" : ""}`}
                  data-hud-entry="approvals"
                  data-approval-collapsed={approvalCardCollapsed ? "true" : "false"}
                  data-approval-low={approvalIsLow ? "true" : "false"}
                  aria-label={approvalAriaLabel}
                  aria-expanded={approvalsOpen}
                  aria-haspopup="dialog"
                  title={approvalTitle}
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
                  <WorldIcon name="warning" size={14} tone={approvalIsLow ? "rose" : "amber"} />
                  <span>{t("theWorld.approval.hudBadge")}</span>
                  {approvalRemainingText !== null ? (
                    <span
                      className={`the-world-hud-approval-timer${approvalIsLow ? " is-low" : ""}`}
                      data-testid="world-hud-approval-timer"
                    >
                      {renderApprovalLifeRing?.({ seconds: approvalLeftSeconds, total: APPROVAL_HOLD_SECONDS }) ?? null}
                      <span>{approvalRemainingText}</span>
                    </span>
                  ) : null}
                  <span className={`the-world-hud-badge${approvalIsLow ? " is-low" : ""}`}>{effectiveApprovalsCount}</span>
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
                  aria-label={t("theWorld.hud.attentionBadgeAria", { count: attentionCountLabel })}
                  title={t("theWorld.hud.attentionBadgeTitle", { count: attentionCountLabel })}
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
                  <span className="the-world-hud-badge">{attentionCountLabel}</span>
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
                          const workSource = village
                            ? resolveVillageWorkSource(village, snapshot.actors)
                            : (status.isRunning ? "commodore" : "none");
                          const label = workSource === "team"
                            ? t("theWorld.fastTravel.statusTeamWorking")
                            : status.isRunning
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

          {/* 묶음 2: 핵심 지휘([제독] · 상황실 · 퀘스트 · 우체통) | 비행 · 도구 · 도움말 */}
          <div className="the-world-bar is-command-bar">
            {admiralLive?.enabled ? (() => {
              const admiralOpen = store.selectedActorId === WORLD_ADMIRAL_ACTOR_ID && store.interactionMode !== "closed";
              const admiralStarState = admiralLive.starState;
              const admiralAsks = admiralLive.openAsksCount;
              const admiralAria = admiralOpen
                ? t("theWorld.admiral.hudCloseAria")
                : admiralAsks > 0
                  ? t("theWorld.admiral.hudAriaWithAsks", { count: admiralAsks })
                  : t("theWorld.admiral.hudAria");
              return (
                <button
                  type="button"
                  className={`the-world-btn the-world-hud-admiral-chip is-star-${admiralStarState}${admiralOpen ? " is-active" : ""}${admiralAsks > 0 || admiralStarState === "attention" ? " is-attention" : ""}${admiralLive.hasError ? " is-error" : ""}`}
                  data-hud-entry="admiral"
                  data-testid="world-hud-admiral-chip"
                  data-star-state={admiralStarState}
                  aria-label={admiralAria}
                  aria-pressed={admiralOpen}
                  title={admiralAria}
                  onClick={(e) => {
                    blurIfPointerClick(e);
                    if (!guardDrawerDraftBeforeSwitch()) return;
                    closeAllPopovers();
                    playDistrictSelect();
                    if (admiralOpen) {
                      closeActorInteraction();
                      return;
                    }
                    if (onOpenAdmiralCommandRoom) onOpenAdmiralCommandRoom();
                    else openAdmiralCommandRoom();
                  }}
                >
                  <AdmiralAvatar
                    state={admiralStarState}
                    attentionTone={admiralLive.hasError ? "coral" : "warn"}
                    hat={store.admiralStyle.hat}
                    tone={store.admiralStyle.tone}
                    cape={store.admiralStyle.cape}
                    size={20}
                    decorative
                    testId="world-hud-admiral-avatar"
                  />
                  <span>{t("theWorld.admiral.chipLabel")}</span>
                  {admiralAsks > 0 ? (
                    <span className="the-world-admiral-ask-pill" data-testid="world-hud-admiral-asks">
                      ?{admiralAsks > 1 ? admiralAsks : ""}
                    </span>
                  ) : null}
                </button>
              );
            })() : null}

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
              <WorldIcon name="mail" size={14} tone={store.mailboxOpen ? "brass" : "teal"} />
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
              <WorldIcon name={store.overviewMode ? "sparkle" : "mapOverview"} size={14} tone={store.overviewMode ? "brass" : "moss"} />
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
              <WorldIcon name="settings" size={14} tone={toolsOpen || envOpen ? "brass" : "cerulean"} />
              <span>{t("theWorld.hud.toolsLabel")}</span>
              <span className="the-world-tools-caret" aria-hidden="true">{toolsOpen ? "▴" : "▾"}</span>
            </button>

            {/* 독립 도움말(?) 조작 가이드 버튼 */}
            <button
              type="button"
              className={`the-world-btn is-icon-only the-world-help-btn${controlsGuideOpen ? " is-active" : ""}`}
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
              <WorldIcon name="question" size={14} tone={controlsGuideOpen ? "brass" : "cerulean"} />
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
                <WorldIcon name="tool" size={14} tone={debugOpen ? "brass" : "cerulean"} />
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
                <WorldIcon name="settings" size={13} tone="brass" />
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
                </div>
              </div>

              {/* 그룹 2: 환경 · 설정 (일상 메뉴 짝수 밀도 유지 + 초기화는 하위 접이식에 격리) */}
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
                    className={`the-world-tools-item${store.displayScale === "large" ? " is-active" : ""}`}
                    data-tools-action="display-scale"
                    aria-label={t("theWorld.display.scaleAria")}
                    aria-pressed={store.displayScale === "large"}
                    onClick={() => {
                      playDistrictHover();
                      toggleWorldDisplayScale();
                    }}
                  >
                    <WorldIcon
                      name="zoomIn"
                      size={14}
                      tone={store.displayScale === "large" ? "amber" : "cerulean"}
                    />
                    <span className="the-world-tools-item-label">{t("theWorld.display.scaleLabel")}</span>
                    <span className="the-world-tools-meta">
                      {t(
                        store.displayScale === "large"
                          ? "theWorld.display.scaleLarge"
                          : "theWorld.display.scaleDefault",
                      )}
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`the-world-tools-item${store.displayContrast === "high" ? " is-active" : ""}`}
                    data-tools-action="display-contrast"
                    aria-label={t("theWorld.display.contrastAria")}
                    aria-pressed={store.displayContrast === "high"}
                    onClick={() => {
                      playDistrictHover();
                      toggleWorldDisplayContrast();
                    }}
                  >
                    <WorldIcon
                      name="contrast"
                      size={14}
                      tone={store.displayContrast === "high" ? "amber" : "teal"}
                    />
                    <span className="the-world-tools-item-label">{t("theWorld.display.contrastLabel")}</span>
                    <span className="the-world-tools-meta">
                      {t(
                        store.displayContrast === "high"
                          ? "theWorld.display.contrastHigh"
                          : "theWorld.display.contrastDefault",
                      )}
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

              {/* 그룹 3: 연출 · 부가 (접이식 — 기본 접힘으로 일상 메뉴 길이 축소) */}
              <div className="the-world-tools-group" data-tools-group="extras">
                <button
                  type="button"
                  className={`the-world-tools-disclosure-trigger${extrasOpen ? " is-open" : ""}${hasActiveExtraMode ? " has-active" : ""}`}
                  data-testid="world-tools-extras-toggle"
                  aria-expanded={extrasOpen}
                  onClick={() => {
                    playDistrictHover();
                    setExtrasOpen((prev) => !prev);
                  }}
                >
                  <span className="the-world-tools-group-title">{t("theWorld.tools.groupExtras")}</span>
                  <span className="the-world-tools-disclosure-caret" aria-hidden="true">
                    <ChevronGlyph direction={extrasOpen ? "up" : "down"} />
                  </span>
                </button>
                {extrasOpen ? (
                  <div className="the-world-tools-grid" data-testid="world-tools-extras-grid">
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
                      className={`the-world-tools-item${store.admiralCustomizerOpen ? " is-active" : ""}`}
                      aria-label={t("theWorld.hud.lookAria")}
                      aria-pressed={store.admiralCustomizerOpen}
                      onClick={handleOpenCustomizer}
                    >
                      <WorldIcon name="hat" size={14} tone="amber" />
                      <span className="the-world-tools-item-label">{t("theWorld.hud.lookLabel")}</span>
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
                ) : null}
              </div>

              {/* 격리된 기록 관리 구역: 파괴적 초원 기록 초기화를 평소 노출에서 분리 */}
              <div className="the-world-tools-group" data-tools-group="danger">
                <button
                  type="button"
                  className={`the-world-tools-disclosure-trigger is-subtle${dangerOpen ? " is-open" : ""}`}
                  data-testid="world-tools-danger-toggle"
                  aria-expanded={dangerOpen}
                  onClick={() => {
                    playDistrictHover();
                    setDangerOpen((prev) => {
                      const next = !prev;
                      if (!next) setResetConfirmOpen(false);
                      return next;
                    });
                  }}
                >
                  <span className="the-world-tools-group-title">{t("theWorld.tools.dangerSection")}</span>
                  <span className="the-world-tools-disclosure-caret" aria-hidden="true">
                    <ChevronGlyph direction={dangerOpen ? "up" : "down"} />
                  </span>
                </button>
                {dangerOpen ? (
                  <div className="the-world-tools-danger-body" data-testid="world-tools-danger-body">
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
                        data-testid="world-tools-reset-trigger"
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
                ) : null}
              </div>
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
    </>
  );
});
