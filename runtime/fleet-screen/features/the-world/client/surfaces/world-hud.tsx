import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";

import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";

import { resolveVillageWorkSource } from "../village-aura-state.js";
import {
  WORLD_ADMIRAL_ACTOR_ID,
  type WorldAdmiralLiveState,
  type WorldCameraMode,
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
  setGraphicsQuality,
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
} from "../world-store.js";
import {
  findMatchingAmbiancePreset,
  type WorldAmbiancePreset,
} from "../world-ambiance-presets.js";
import { ActorFace } from "./hud/actor-face.js";
import { WorldSkyPage, WorldToolsPage, type WorldToolCell } from "./hud/world-tools-panel.js";
import "./hud/hud.css";
import { KitButton, KitCount } from "./kit/world-kit.js";
import { WorldIcon } from "./world-icons.js";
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

const CAMERA_MODES: readonly { readonly id: WorldCameraMode; readonly key: TheWorldMessageKey }[] = [
  { id: "follow", key: "theWorld.hud.cameraFollow" },
  { id: "orbit", key: "theWorld.hud.cameraOrbit" },
];

/** 개발자 창의 연출 단추와 누른 뒤의 알림. */
const SIMULATIONS = [
  ["delegate", "theWorld.hud.simDelegate", "theWorld.hud.simDelegateToast"],
  ["report", "theWorld.hud.simReport", "theWorld.hud.simReportToast"],
  ["handoff", "theWorld.hud.simHandoff", "theWorld.hud.simHandoffToast"],
  ["celebrate", "theWorld.hud.simCelebrate", "theWorld.hud.simCelebrateToast"],
] as const;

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
  /** 서랍이 열려 자리가 좁으면 막대는 그림만 남긴다. */
  readonly tight?: boolean | undefined;
  /** 「결정」이 더해 보이는 세 수: 확인 필요, 승인 대기, 제독에게 온 질문(`admiralLive`). */
  readonly attentionItemsCount?: number | undefined;
  readonly pendingApprovalsCount?: number | undefined;
  readonly standupAgendaCount?: number | undefined;
  readonly soonestApprovalExpiresAt?: number | undefined;
  readonly renderApprovalLifeRing?: ((props: {
    readonly seconds?: number | undefined;
    readonly total?: number | undefined;
  }) => ReactNode) | undefined;
  readonly approvalsOpen?: boolean | undefined;
  readonly approvalCardCollapsed?: boolean | undefined;
  readonly onOpenApprovals?: (() => void) | undefined;
  readonly anyModalOpen?: boolean | undefined;
  readonly onStatusBanner: (msg: string) => void;
  /** 집중 시간이 남은 시간을 그릴 자리를 내준다. */
  readonly onTimerSlot?: ((slot: HTMLElement | null) => void) | undefined;
  readonly onTestLevelUp?: (() => void) | undefined;
  readonly onTestRainbow?: (() => void) | undefined;
  readonly onOpenWarRoom?: (() => void) | undefined;
  readonly onOpenTrophyHall?: (() => void) | undefined;
  readonly trophyHallOpen?: boolean | undefined;
  readonly onOpenRoutineBoard?: (() => void) | undefined;
  readonly routineBoardOpen?: boolean | undefined;
  readonly onOpenMemoryArchive?: (() => void) | undefined;
  readonly memoryArchiveOpen?: boolean | undefined;
  readonly admiralLive?: WorldAdmiralLiveState | null | undefined;
  readonly onOpenAdmiralCommandRoom?: (() => void) | undefined;
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly onSelectWeather?: ((mode: WorldWeatherMode) => void) | undefined;
  readonly timeMode?: WorldTimeMode | undefined;
  readonly onSelectTimeMode?: ((mode: WorldTimeMode) => void) | undefined;
  readonly onOpenVillageTool?: ((id: "animal-friends" | "village-decor") => void) | undefined;
  readonly onOpenCustomizer?: (() => void) | undefined;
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
  readonly unreadNewsMailCount?: number | undefined;
  readonly onOpenMailbox?: (() => void) | undefined;
  readonly onRingParadeBell?: (() => void) | undefined;
  readonly villages?: readonly WorldVillageSpec[] | undefined;
  readonly onFocusWorkingActor?: ((actorId: string) => void) | undefined;
  readonly onResetWorldLocalData?: (() => void) | undefined;
  readonly debugPanelVisible?: boolean | undefined;
}

/**
 * 위쪽 막대 하나와 그 아래로 펴지는 창.
 *
 * - 막대: 남은 집중 시간 · 제독 · 결정 · 일하는 사령관 · 상황실 · 퀘스트 · 우체통 · 비행 · 도구. 두 줄로 꺾이지 않는다.
 * - 「결정」은 승인 대기, 확인 필요, 제독에게 온 질문을 모은 버튼이고 승인 서랍을 연다.
 * - 도구와 날씨는 한 창의 두 쪽이다. 열림은 `world-store.ts`가 쥐어 `Esc`로 맨 위 한 겹만 닫힌다.
 */
export const WorldHud = memo(function WorldHud({
  snapshot,
  locale,
  tight = false,
  attentionItemsCount,
  pendingApprovalsCount,
  standupAgendaCount,
  soonestApprovalExpiresAt,
  renderApprovalLifeRing,
  approvalsOpen = false,
  approvalCardCollapsed = false,
  onOpenApprovals,
  anyModalOpen: anyModalOpenProp,
  onStatusBanner,
  onTimerSlot,
  onTestLevelUp,
  onTestRainbow,
  onOpenWarRoom,
  onOpenTrophyHall,
  trophyHallOpen = false,
  onOpenRoutineBoard,
  routineBoardOpen = false,
  onOpenMemoryArchive,
  memoryArchiveOpen = false,
  admiralLive,
  onOpenAdmiralCommandRoom,
  weatherMode: weatherModeProp,
  onSelectWeather,
  timeMode: timeModeProp,
  onSelectTimeMode,
  onOpenCustomizer,
  onOpenVillageTool,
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
  unreadNewsMailCount = 0,
  onOpenMailbox,
  onRingParadeBell,
  villages: villagesProp,
  onFocusWorkingActor,
  onResetWorldLocalData,
  debugPanelVisible = false,
}: WorldHudProps) {
  const store = useWorldStore();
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

  const approvalsCount = Math.max(0, pendingApprovalsCount ?? 0);
  const approvalClockNow = useApprovalClock(approvalsCount > 0 && soonestApprovalExpiresAt !== undefined);
  const approvalLeftSeconds = approvalsCount > 0 ? secondsUntilExpiry(soonestApprovalExpiresAt, approvalClockNow) : undefined;
  const approvalIsLow = approvalLeftSeconds !== undefined && approvalLeftSeconds <= APPROVAL_LOW_SECONDS;
  const approvalRemainingText = approvalLeftSeconds !== undefined ? formatApprovalRemaining(approvalLeftSeconds) : null;
  const attentionCount = Math.max(0, attentionItemsCount ?? snapshot.attentionCount - approvalsCount);
  const admiralAsks = admiralLive?.enabled ? admiralLive.openAsksCount : 0;
  const decisionCount = approvalsCount + attentionCount + admiralAsks;
  const decisionLabel = approvalRemainingText !== null
    ? t("theWorld.hud2.decideAriaTimed", { count: decisionCount, time: approvalRemainingText })
    : t("theWorld.hud2.decideAria", { count: decisionCount });
  const effectiveVillages = villagesProp ?? snapshot.villages;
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

  useEffect(() => {
    if (!debugPanelVisible && debugOpen) {
      setDebugPopoverOpen(false);
    }
  }, [debugOpen, debugPanelVisible]);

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
    closeAllPopovers();
    playDistrictSelect();
    onStatusBanner(t("theWorld.hud2.resetDone"));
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
    if (!store.admiralCustomizerOpen && !guardDrawerDraftBeforeSwitch()) return;
    playDistrictSelect();
    closeAllPopovers();
    if (onOpenCustomizer) onOpenCustomizer();
    else openAdmiralCustomizer();
  };

  /** 다른 화면으로 넘어가는 버튼이 함께 거치는 길: 쓰던 글을 지키고, 펴진 창을 닫고, 소리를 낸다. */
  const go = (run: () => void, options?: { readonly alreadyOpen?: boolean; readonly silent?: boolean }) => {
    if (!options?.alreadyOpen && !guardDrawerDraftBeforeSwitch()) return;
    closeAllPopovers();
    if (!options?.silent) playDistrictSelect();
    run();
  };
  const admiralOpen = store.selectedActorId === WORLD_ADMIRAL_ACTOR_ID && store.interactionMode !== "closed";
  const toggleAdmiral = () => {
    if (admiralOpen) closeActorInteraction();
    else if (onOpenAdmiralCommandRoom) onOpenAdmiralCommandRoom();
    else openAdmiralCommandRoom();
  };
  const openDecisions = onOpenApprovals ?? openQuestBoard;
  const routineAttention = (snapshot.routines ?? []).filter((routine) => routine.needsAttention).length;

  const workTools: readonly WorldToolCell[] = [
    ...(onRingParadeBell ? [{ id: "standup", icon: "bell", label: t("theWorld.standup.toolLabel"), count: Math.max(0, standupAgendaCount ?? attentionCount), onSelect: () => { closeAllPopovers(); onRingParadeBell(); } } as const] : []),
    { id: "gazette", icon: "gazette", label: t("theWorld.hud.gazetteLabel"), onSelect: () => go(onOpenGazette ?? toggleGazette, { alreadyOpen: store.gazetteOpen }) },
    { id: "trophy-hall", icon: "trophy", label: t("theWorld.hud2.toolDone"), onSelect: () => go(onOpenTrophyHall ?? openTrophyHall, { alreadyOpen: trophyHallOpen, silent: !!onOpenTrophyHall }) },
    ...(onOpenRoutineBoard ? [{ id: "routine-board", icon: "routine", label: t("theWorld.hud2.toolRoutine"), count: routineAttention, onSelect: () => go(onOpenRoutineBoard, { alreadyOpen: routineBoardOpen, silent: true }) } as const] : []),
    ...(onOpenMemoryArchive ? [{ id: "memory-archive", icon: "memory", label: t("theWorld.hud.memoryArchiveLabel"), onSelect: () => go(onOpenMemoryArchive, { alreadyOpen: memoryArchiveOpen, silent: true }) } as const] : []),
    { id: "focus-timer", icon: "clock", label: t("theWorld.hud2.focus"), onSelect: () => { closeAllPopovers(); playDistrictSelect(); toggleFocusTimer(); } },
  ];
  const playTools: readonly WorldToolCell[] = [
    { id: "stamp-book", icon: "compass", label: t("theWorld.stamps.hudLabel"), onSelect: () => go(toggleStampBook, { alreadyOpen: store.stampBookOpen }) },
    { id: "look", icon: "hat", label: t("theWorld.hud.lookLabel"), onSelect: handleOpenCustomizer },
    ...(onOpenVillageTool ? [
      { id: "village-decor", icon: "flag", label: t("theWorld.hud2.toolDecor"), onSelect: () => go(() => onOpenVillageTool("village-decor")) },
      { id: "animal-friends", icon: "leaf", label: t("theWorld.hud2.toolFriends"), onSelect: () => go(() => onOpenVillageTool("animal-friends")) },
    ] as const : []),
    { id: "photo", icon: "camera", label: t("theWorld.hud2.toolPhoto"), keyHint: "P", onSelect: () => go(() => { playPhotoShutter(); togglePhotoMode(); }, { alreadyOpen: store.photoMode, silent: true }) },
    { id: "cinema", icon: "cinema", label: t("theWorld.hud.cinemaLabel"), keyHint: "C", onSelect: () => go(onToggleCinemaMode ?? toggleCinemaMode, { alreadyOpen: store.cinemaMode }) },
    { id: "emote", icon: "cheer", label: t("theWorld.hud2.toolEmote"), keyHint: "B", onSelect: () => go(toggleEmoteWheel, { alreadyOpen: store.emoteWheelOpen }) },
    { id: "lantern", icon: "sparkle", label: t("theWorld.hud2.toolLantern"), onSelect: () => { closeAllPopovers(); playDistrictSelect(); triggerSkyLanternFestival(); } },
    ...(onToggleControlsGuide ? [{ id: "guide", icon: "question", label: t("theWorld.hud2.toolGuide"), keyHint: "H", onSelect: () => go(onToggleControlsGuide, { alreadyOpen: controlsGuideOpen }) } as const] : []),
  ];

  /** 막대의 버튼. 좁아지면 글자(`twk-hud-lb`)만 접히고 이름은 툴팁과 접근성 이름으로 남는다. */
  const entry = (id: string, icon: Parameters<typeof WorldIcon>[0]["name"], text: string, on: boolean, onClick: () => void, extra?: { readonly label?: string; readonly dot?: boolean; readonly expanded?: boolean; readonly blocked?: boolean }) => (
    <KitButton
      icon={icon}
      on={on}
      data-hud-entry={id}
      title={extra?.label ?? text}
      aria-label={extra?.label ?? text}
      aria-pressed={extra?.expanded === undefined ? on : undefined}
      aria-expanded={extra?.expanded}
      aria-disabled={extra?.blocked || undefined}
      onClick={(event) => { blurIfPointerClick(event); onClick(); }}
    >
      <span className="twk-hud-lb">{text}</span>
      {extra?.dot ? <i className="twk-dot" /> : null}
    </KitButton>
  );

  return (
    <>
      <div
        ref={hudTopRef}
        className="twk twk-hud-top"
        data-hud-hover-suppressed={hudHoverSuppressed ? "true" : undefined}
        onPointerDown={(e) => {
          lastHudPointerRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          lastHudPointerRef.current = { x: e.clientX, y: e.clientY };
        }}
      >
        <div className={`twk-bar twk-hud-bar${tight ? " is-tight" : ""}`}>
          <span ref={onTimerSlot} className="twk-hud-slot" />
          {admiralLive?.enabled ? (
            <button
              type="button"
              className={`twk-btn is-icon twk-hud-admiral${admiralOpen ? " is-on" : ""}`}
              data-hud-entry="admiral"
              data-testid="world-hud-admiral-chip"
              data-star-state={admiralLive.starState}
              aria-label={admiralOpen ? t("theWorld.admiral.hudCloseAria") : t("theWorld.hud2.talkAdmiral")}
              aria-pressed={admiralOpen}
              title={admiralOpen ? t("theWorld.admiral.hudCloseAria") : t("theWorld.hud2.talkAdmiral")}
              onClick={(e) => { blurIfPointerClick(e); go(toggleAdmiral); }}
            >
              <AdmiralAvatar
                state={admiralLive.starState}
                attentionTone={admiralLive.hasError ? "coral" : "warn"}
                hat={store.admiralStyle.hat}
                tone={store.admiralStyle.tone}
                cape={store.admiralStyle.cape}
                size={28}
                decorative
                testId="world-hud-admiral-avatar"
              />
            </button>
          ) : null}

          {decisionCount > 0 ? (
            <KitButton
              tone="pri"
              icon="bell"
              className={`twk-hud-decide${approvalIsLow ? " is-low" : ""}`}
              data-hud-entry="approvals"
              data-approval-collapsed={approvalCardCollapsed ? "true" : "false"}
              data-approval-low={approvalIsLow ? "true" : "false"}
              aria-label={decisionLabel}
              aria-expanded={approvalsOpen}
              aria-haspopup="dialog"
              title={decisionLabel}
              onClick={(e) => { blurIfPointerClick(e); go(openDecisions); }}
            >
              <span className="twk-hud-lb">{t("theWorld.hud2.decide")}</span>
              {approvalRemainingText !== null ? (
                <span className={`twk-hud-left${approvalIsLow ? " is-low" : ""}`} data-testid="world-hud-approval-timer">
                  {renderApprovalLifeRing?.({ seconds: approvalLeftSeconds, total: APPROVAL_HOLD_SECONDS }) ?? null}
                  <span>{approvalRemainingText}</span>
                </span>
              ) : null}
              <KitCount>{decisionCount}</KitCount>
            </KitButton>
          ) : null}

          {workingActors.length > 0 && onFocusWorkingActor ? (
            <button
              type="button"
              className="twk-btn twk-hud-work"
              data-hud-entry="working"
              aria-label={t("theWorld.hud2.workingAria", { count: workingActors.length })}
              title={t("theWorld.hud2.workingTitle")}
              onClick={(e) => {
                blurIfPointerClick(e);
                go(() => {
                  const actor = workingActors[workingCycleIdxRef.current % workingActors.length]!;
                  workingCycleIdxRef.current = (workingCycleIdxRef.current + 1) % workingActors.length;
                  onFocusWorkingActor(actor.id);
                });
              }}
            >
              <span className="twk-hud-faces">{workingActors.slice(0, 3).map((actor) => <ActorFace key={actor.id} actor={actor} size={24} />)}</span>
              {workingActors.length > 3 ? <span className="twk-hud-more">+{workingActors.length - 3}</span> : null}
              <span className="twk-hud-lb">{t("theWorld.hud2.working")}</span>
            </button>
          ) : null}
          <i className="twk-sep" />

          {entry("war-room", "warRoom", t("theWorld.hud.warRoomLabel"), store.warRoomOpen, () => go(onOpenWarRoom ?? openWarRoom, { alreadyOpen: store.warRoomOpen }))}
          {entry("quest-board", "questBoard", t("theWorld.hud.questBoardLabel"), store.questBoardOpen, () => go(openQuestBoard, { alreadyOpen: store.questBoardOpen }))}
          {entry("mailbox", "mail", t("theWorld.hud.mailboxShortLabel"), store.mailboxOpen, () => go(onOpenMailbox ?? openMailbox, { alreadyOpen: store.mailboxOpen }), {
            dot: unreadNewsMailCount > 0,
            label: unreadNewsMailCount > 0 ? t("theWorld.hud2.mailUnread", { count: unreadNewsMailCount }) : undefined,
          })}
          {entry("flight", "mapOverview", t("theWorld.hud2.fly"), store.overviewMode, () => go(() => {
            playOverviewToggle(!store.overviewMode);
            toggleOverviewMode();
          }, { alreadyOpen: store.overviewMode, silent: true }), { label: t("theWorld.hud2.flyAria") })}
          <i className="twk-sep" />
          {entry("tools", "settings", t("theWorld.hud.toolsLabel"), toolsOpen || envOpen, () => {
            if (!toolsOpen && !envOpen && modalBlocked) return;
            playDistrictHover();
            if (envOpen) setWeatherPopoverOpen(false);
            else setToolsMenuOpen(!toolsOpen);
          }, { expanded: toolsOpen || envOpen, blocked: modalBlocked })}
          {debugPanelVisible ? entry("debug", "tool", t("theWorld.hud.debugPanelTitle"), debugOpen, () => {
            if (debugOpen || !modalBlocked) setDebugPopoverOpen(!debugOpen);
          }, { expanded: debugOpen, blocked: modalBlocked }) : null}
        </div>

        {toolsOpen ? (
          <WorldToolsPage
            locale={locale}
            work={workTools}
            play={playTools}
            weather={activeWeather}
            time={activeTime}
            sound={!store.soundMuted}
            onSound={(on) => {
              setWorldAudioMuted(!on);
              toggleSoundMuted();
              if (on) playDistrictHover();
            }}
            large={store.displayScale === "large"}
            onLarge={() => { playDistrictHover(); toggleWorldDisplayScale(); }}
            contrast={store.displayContrast === "high"}
            onContrast={() => { playDistrictHover(); toggleWorldDisplayContrast(); }}
            quality={store.graphicsQuality}
            onQuality={(quality) => { playDistrictHover(); setGraphicsQuality(quality); }}
            onOpenSky={() => { playDistrictHover(); setWeatherPopoverOpen(true); }}
            onReset={handleConfirmResetProgress}
          />
        ) : envOpen ? (
          <WorldSkyPage
            locale={locale}
            onBack={() => { playDistrictHover(); setToolsMenuOpen(true); }}
            activePreset={activeAmbiancePresetId}
            onPreset={handleSelectAmbiancePreset}
            time={activeTime}
            onTime={handleSelectTime}
            weather={activeWeather}
            onWeather={handleSelectWeather}
            aurora={store.auroraEnabled}
            onAurora={() => { playDistrictHover(); toggleAuroraEnabled(); }}
            bgm={store.bgmEnabled}
            onBgm={() => { playDistrictHover(); (onToggleBgm ?? toggleBgm)(); }}
          />
        ) : null}

        {/* 개발자 디버그 · 연출 테스트 창 (Alt+Shift+D 활성 시에만 노출) */}
        {debugPanelVisible && debugOpen ? (
          <section className="twk-pop twk-in twk-hud-panel" role="dialog" aria-label={t("theWorld.hud.debugAria")} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
            <div className="twk-cap">{t("theWorld.hud.cameraLabel")}</div>
            <div className="twk-hud-debug" role="group" aria-label={t("theWorld.hud.cameraGroupAria")}>
              {CAMERA_MODES.map((item) => <KitButton key={item.id} size="sm" on={store.cameraMode === item.id} onClick={() => setWorldCameraMode(item.id)}>{t(item.key)}</KitButton>)}
            </div>
            <div className="twk-cap">{t("theWorld.hud.simLabel")}</div>
            <div className="twk-hud-debug" role="group" aria-label={t("theWorld.hud.simGroupAria")}>
              {SIMULATIONS.map(([kind, label, toast]) => (
                <KitButton key={kind} size="sm" tone="soft" onClick={() => { triggerWorldChoreography(kind); onStatusBanner(t(toast)); }}>{t(label)}</KitButton>
              ))}
              <KitButton size="sm" tone="soft" aria-label={t("theWorld.debug.levelUpTestAria")} onClick={() => {
                if (onTestLevelUp) return onTestLevelUp();
                triggerWorldChoreography("celebrate");
                onStatusBanner(t("theWorld.debug.levelUpTest"));
              }}>{t("theWorld.debug.levelUpTest")}</KitButton>
              <KitButton size="sm" tone="soft" aria-label={t("theWorld.debug.rainbowTestAria")} onClick={() => {
                playDistrictSelect();
                onTestRainbow?.();
                onStatusBanner(t("theWorld.rainbow.toast"));
              }}>{t("theWorld.debug.rainbowTest")}</KitButton>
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
