import { usePopupLayer } from "@fleet-console/ui/popup-layer";
import { useEffect, type RefObject } from "react";

import type { WorldActiveInteractTarget as WorldOverlayActiveInteractTarget } from "./world-labels-overlay.js";

import {
  playDistrictSelect,
  playMongleChirp,
  playOverviewToggle,
  playPhotoShutter,
} from "../engine/world-audio.js";
import {
  activateChat,
  clearLastFishCatch,
  closeActorInteraction,
  dismissTopOverlayLayer,
  getWorldStoreSnapshot,
  hasOpenHudPopover,
  openActorRadialMenu,
  requestPlayerEmote,
  setCinemaMode,
  setEmoteWheelOpen,
  setOverviewMode,
  setSittingAtCampfire,
  toggleCinemaMode,
  toggleEmoteWheel,
  toggleOverviewMode,
  togglePhotoMode,
} from "../world-store.js";

/**
 * 「더 월드」 전역 키보드 단축키 훅.
 *
 * - `Enter`: 채팅창 활성화
 * - `Tab`: 확인 필요(`needsAttention`) 사령관에게 즉시 이동 · 대화창 오픈 (순환)
 * - `E`: 통합 상호작용 키 (불멍 기상 · 우체통 · 소집 종 · 사령관 대화 · 모닥불 착석 · 시냇가 낚시, 비행 중에는 고도 상승에 양보)
 * - `F`: 별빛 상공 자유 비행 이륙/착지 토글 (에이스 추격 시점 단일화, 비행 중 `Q`/`E` 고도 하강/상승)
 * - `C`: 시네마 관전(작업 동반자) 모드 토글
 * - `G`: 빠른 마을 이동 팝오버 토글
 * - `P`: 포토 모드(UI 숨김) 토글
 * - `B`: 별 제독 이모트 휠 토글
 * - `1` / `2` / `3`: 제독 퀵 감정표현(`wave` / `cheer` / `jump`)
 * - `?` / `H`: 조작 가이드 모달 토글
 * - `Alt+Shift+D`: 디버그 패널 노출 토글 (`Shift+D`는 질주+우측 이동과 충돌하므로 제외)
 * - `Escape`: 낚시 → HUD 팝오버 → 포토 → 시네마 → 조작 가이드 → 모달/채팅/상호작용/별빛 비행 최상위 1겹만 해제 (유휴 상태에서 더 월드 전체 종료 금지)
 */

/** 모닥불 벤치 `E` 키 우선 판정 반경 (`world-stage.tsx` 근접 칩과 단일 기준 공유). */
export const CAMPFIRE_F_PRIORITY_RADIUS = 2.65;

/** 합동 작전 원탁 `E` 키 근접 판정 반경 (`world-hud.tsx` 랜드마크 착지점과 단일 기준 공유). */
export const ROUNDTABLE_INTERACT_RADIUS = 4.2;

/** 중앙 길드 회관(함대 기억 서고) `E` 키 근접 판정 반경 (`world-stage.tsx` 근접 칩과 단일 기준 공유). */
export const GUILD_HALL_INTERACT_RADIUS = 4.6;

export type WorldActiveInteractTarget = WorldOverlayActiveInteractTarget | "windmill" | "trophyStatue";

export type WorldLandmarkInteractTarget = Exclude<WorldActiveInteractTarget, null>;

export interface WorldInteractCandidateInput {
  readonly nearMailbox: boolean;
  readonly nearParadeBell: boolean;
  readonly nearGuildHall?: boolean | undefined;
  readonly nearRoundtable?: boolean | undefined;
  readonly nearWindmill?: boolean | undefined;
  readonly nearTrophyStatue?: boolean | undefined;
  readonly nearCampfire: boolean;
  readonly nearPond: boolean;
  readonly nearActivity?: boolean | undefined;
  readonly activityPriority?: "facility" | "ambient" | undefined;
  readonly nearActor: boolean;
  readonly nearFishingWater: boolean;
  readonly mailboxDist: number;
  readonly paradeBellDist: number;
  readonly guildHallDist?: number | undefined;
  readonly roundtableDist?: number | undefined;
  readonly windmillDist?: number | undefined;
  readonly trophyStatueDist?: number | undefined;
  readonly campfireDist: number;
  readonly pondEdgeDist: number;
  readonly activityDist?: number | undefined;
  readonly actorDist: number;
  readonly brookEdgeDist: number;
  readonly preferredTarget?: WorldLandmarkInteractTarget | null | undefined;
}

/**
 * `E` 상호작용 대상과 좌하단 근접 칩이 공유하는 단일 우선순위 해석기.
 *
 * 1. `[G]`·`루틴 관제 → 마을` 등 워프 직후 목적지 의도(`preferredTarget`)가 유효 범위 안이면 최우선.
 * 2. 고정 인월드 시설물(`mailbox`·`paradeBell`·`guildHall`·`roundtable`·`windmill`·`campfire`·`pond`) 반경 안에서는
 *    지나가는 사령관(`actor`)보다 시설물을 우선해 프롬프트와 `E` 키를 유지한다(시설물 간에는 최근접 선택).
 * 3. 고정 시설물 반경 밖에서는 범위 내 사령관(`actor`)과 시냇가 낚시(`fishing`) 중 최근접 대상을 선택한다.
 */
export function resolveActiveInteractTarget(
  input: Omit<WorldInteractCandidateInput, "nearWindmill" | "windmillDist" | "nearTrophyStatue" | "trophyStatueDist"> & {
    readonly nearWindmill?: undefined;
    readonly windmillDist?: undefined;
    readonly nearTrophyStatue?: undefined;
    readonly trophyStatueDist?: undefined;
  },
): WorldOverlayActiveInteractTarget;
export function resolveActiveInteractTarget(
  input: WorldInteractCandidateInput,
): WorldActiveInteractTarget;
export function resolveActiveInteractTarget(
  input: WorldInteractCandidateInput,
): WorldActiveInteractTarget {
  const pref = input.preferredTarget ?? null;
  if (pref === "mailbox" && input.nearMailbox) return "mailbox";
  if (pref === "paradeBell" && input.nearParadeBell) return "paradeBell";
  if (pref === "guildHall" && input.nearGuildHall === true) return "guildHall";
  if (pref === "roundtable" && input.nearRoundtable === true) return "roundtable";
  if (pref === "windmill" && input.nearWindmill === true) return "windmill";
  if (pref === "trophyStatue" && input.nearTrophyStatue === true) return "trophyStatue";
  if (pref === "campfire" && input.nearCampfire) return "campfire";
  if (pref === "pond" && input.nearPond) return "pond";
  if (pref === "activity" && input.nearActivity === true) return "activity";
  if (pref === "fishing" && input.nearFishingWater) return "fishing";
  if (pref === "actor" && input.nearActor) return "actor";

  let bestFacility: WorldActiveInteractTarget = null;
  let bestFacilityDist = Number.POSITIVE_INFINITY;

  const considerFacility = (
    active: boolean,
    target: Exclude<WorldActiveInteractTarget, null>,
    dist: number,
  ) => {
    if (!active) return;
    const effective = Number.isFinite(dist) ? dist : Number.POSITIVE_INFINITY - 1;
    if (effective < bestFacilityDist) {
      bestFacilityDist = effective;
      bestFacility = target;
    }
  };

  considerFacility(input.nearMailbox, "mailbox", input.mailboxDist);
  considerFacility(input.nearParadeBell, "paradeBell", input.paradeBellDist);
  considerFacility(input.nearGuildHall === true, "guildHall", input.guildHallDist ?? Number.POSITIVE_INFINITY);
  considerFacility(input.nearRoundtable === true, "roundtable", input.roundtableDist ?? Number.POSITIVE_INFINITY);
  considerFacility(input.nearWindmill === true, "windmill", input.windmillDist ?? Number.POSITIVE_INFINITY);
  considerFacility(input.nearTrophyStatue === true, "trophyStatue", input.trophyStatueDist ?? Number.POSITIVE_INFINITY);
  considerFacility(input.nearPond, "pond", input.pondEdgeDist);
  considerFacility(input.nearCampfire, "campfire", input.campfireDist);

  if (bestFacility !== null) {
    return bestFacility;
  }

  // 명소·광장 공용 활동(facility 우선순위)은 기존 고정 시설물에 양보하고, 지나가는 사령관보다 우선한다.
  if (input.nearActivity === true && (input.activityPriority ?? "facility") === "facility") {
    return "activity";
  }

  let bestTarget: WorldActiveInteractTarget = null;
  let bestDist = Number.POSITIVE_INFINITY;

  const consider = (
    active: boolean,
    target: Exclude<WorldActiveInteractTarget, null>,
    dist: number,
  ) => {
    if (!active) return;
    const effective = Number.isFinite(dist) ? dist : Number.POSITIVE_INFINITY - 1;
    if (effective < bestDist) {
      bestDist = effective;
      bestTarget = target;
    }
  };

  consider(input.nearFishingWater, "fishing", input.brookEdgeDist);
  consider(input.nearActor, "actor", input.actorDist);

  if (bestTarget !== null) {
    return bestTarget;
  }

  if (input.nearActivity === true) {
    return "activity";
  }

  return null;
}

export interface UseWorldShortcutsOptions {
  /** 백그라운드 절전 상주(`suspended`) 시 전역 keydown 리스너를 즉시 해제한다. */
  readonly enabled?: boolean | undefined;
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly controlsGuideOpenRef: RefObject<boolean>;
  readonly pondViewOpenRef: RefObject<boolean>;
  readonly activeInteractTargetRef: RefObject<WorldActiveInteractTarget>;
  readonly activityOverlayOpenRef?: RefObject<boolean> | undefined;
  readonly activitySeatActiveRef?: RefObject<boolean> | undefined;
  readonly activityRideActiveRef?: RefObject<boolean> | undefined;
  readonly swimming?: boolean;
  readonly challengeRunningRef?: RefObject<boolean> | undefined;
  readonly activityCameraOverrideActiveRef?: RefObject<boolean> | undefined;
  readonly onToggleControlsGuide: () => void;
  readonly onCloseControlsGuide: () => void;
  readonly onToggleMinimap?: (() => void) | undefined;
  readonly onTogglePondView: () => void;
  readonly onClosePondView: () => void;
  readonly onToggleDebugPanel: () => void;
  readonly onFocusNextUrgentActor: () => void;
  readonly onOpenMailbox: () => void;
  readonly onRingParadeBell: () => void;
  readonly onOpenGuildHall?: (() => void) | undefined;
  readonly onOpenRoundtable?: (() => void) | undefined;
  readonly onOpenWindmill?: (() => void) | undefined;
  readonly onOpenTrophyStatue?: (() => void) | undefined;
  readonly onOpenAdmiralCommandRoom?: (() => void) | undefined;
  readonly onInteractActivity?: (() => void) | undefined;
  readonly onCloseActivityOverlay?: (() => void) | undefined;
  readonly onStandUpActivitySeat?: (() => void) | undefined;
  readonly onStopActivityRide?: (() => void) | undefined;
  readonly onClearActivityCameraOverride?: (() => void) | undefined;
  readonly onStartFishing: () => void;
  readonly onReelFishing: () => void;
  readonly onCancelFishing: () => void;
  readonly onStepCinemaSpotlight?: ((delta: -1 | 1) => void) | undefined;
  readonly onToggleCinemaPaused?: (() => void) | undefined;
}

const EXTERNAL_CONSOLE_SURFACE_SELECTOR = [
  '[aria-modal="true"]:not([hidden])',
  ".approval-surface:not([hidden])",
  ".commodore-settings-popover:not([hidden]):not([inert])",
  ".fc-model-picker__popup:not([hidden])",
  ".fc-select__popup:not([hidden])",
  ".quota-popover:not([hidden])",
  ".commodore-routines-menu-host:not([hidden])",
  ".commodore-routines-scrim:not([hidden])",
  ".commodore-create-scrim:not([hidden])",
  ".commodore-delete-scrim:not([hidden])",
  ".agent-chat-coord-pop:not([hidden])",
  ".directory-browser-overlay:not([hidden])",
  ".fc-confirm-scrim:not([hidden])",
  ".theater-menu:not([hidden])",
  ".group-context-menu-overlay:not([hidden])",
  ".conversation-profile-popover:not([hidden])",
  ".avatar-editor-popover:not([hidden])",
].join(", ");

function isPlainShortcut(event: KeyboardEvent): boolean {
  return !event.isComposing
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.shiftKey;
}

function hasExternalConsoleSurface(rootEl: HTMLElement | null, popupDoc: Document | null): boolean {
  if (document.documentElement.hasAttribute("data-modal-open")) return true;
  if (
    Array.from(document.querySelectorAll(EXTERNAL_CONSOLE_SURFACE_SELECTOR)).some(
      (el) => !rootEl?.contains(el),
    )
  ) {
    return true;
  }
  if (popupDoc && popupDoc !== document && popupDoc.querySelector(EXTERNAL_CONSOLE_SURFACE_SELECTOR) !== null) {
    return true;
  }
  return false;
}

/** 월드 위에 뜨는 콘솔 대화창. 바깥 요소에 `data-world-overlay`를 붙인다. */
const WORLD_OVERLAY_SELECTOR = "[data-world-overlay]";

/**
 * 월드 뒤에서 막을 요소를 고른다. 안에 월드 위 대화창이 있으면 통째로 막지 않고 대화창이 없는 가지만 고른다.
 * `inert`는 자손에서 풀 수 없기 때문이다.
 */
function collectBackgroundBranches(el: HTMLElement): HTMLElement[] {
  if (el.matches(WORLD_OVERLAY_SELECTOR)) return [];
  if (el.querySelector(WORLD_OVERLAY_SELECTOR) === null) return [el];
  return Array.from(el.children).flatMap((child) => (child instanceof HTMLElement ? collectBackgroundBranches(child) : []));
}

interface IsolatedElementState {
  readonly inert: boolean;
  readonly ariaHidden: string | null;
  readonly avatarOccluded: string | null;
}

function restoreAttribute(el: HTMLElement, name: string, value: string | null): void {
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

/** 월드가 앞에 있는 동안 배경을 inert·aria-hidden·data-avatar-occluded로 막는다. 대화창이 나중에 뜨거나 사라져도 다시 맞춘다. */
export function isolateWorldBackground(roots: readonly HTMLElement[]): () => void {
  const isolated = new Map<HTMLElement, IsolatedElementState>();
  const release = (el: HTMLElement, state: IsolatedElementState): void => {
    isolated.delete(el);
    el.inert = state.inert;
    restoreAttribute(el, "aria-hidden", state.ariaHidden);
    restoreAttribute(el, "data-avatar-occluded", state.avatarOccluded);
  };
  const sync = (): void => {
    const next = new Set(roots.flatMap(collectBackgroundBranches));
    for (const [el, state] of [...isolated]) {
      if (!next.has(el)) release(el, state);
    }
    for (const el of next) {
      if (isolated.has(el)) continue;
      isolated.set(el, {
        inert: el.inert,
        ariaHidden: el.getAttribute("aria-hidden"),
        avatarOccluded: el.getAttribute("data-avatar-occluded"),
      });
      el.inert = true;
      el.setAttribute("aria-hidden", "true");
      el.setAttribute("data-avatar-occluded", "true");
    }
  };
  sync();
  const observer = new MutationObserver(sync);
  for (const root of roots) {
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-world-overlay"] });
  }
  return () => {
    observer.disconnect();
    for (const [el, state] of [...isolated]) release(el, state);
  };
}

export function isHiddenBehindTheWorld(el: HTMLElement, rootEl: HTMLElement | null): boolean {
  if (!rootEl || rootEl.contains(el)) return false;
  if (el.closest(EXTERNAL_CONSOLE_SURFACE_SELECTOR)) return false;
  // 월드 위에 뜬 제독 대화창은 월드를 막지 않지만, 거기서 쓰는 글의 초점은 거두지 않는다.
  if (el.closest(WORLD_OVERLAY_SELECTOR)) return false;
  const stage = rootEl.closest(".conversation-stage")
    ?? rootEl.closest(".console-body")?.querySelector<HTMLElement>(":scope > .conversation-stage")
    ?? null;
  if (stage?.contains(el)) return true;
  if (el.classList.contains("fc-composer-input")) return true;
  return false;
}

export function blurStrandedHudControl(rootEl: HTMLElement | null): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  if (isHiddenBehindTheWorld(active, rootEl)) {
    active.blur();
    return;
  }
  if (!rootEl?.contains(active)) return;
  if (
    active.closest(".the-world-hud-top, .the-world-quick-bar, .the-world-minimap, .the-world-cinema-pill, .the-world-opflag-hud")
  ) {
    active.blur();
  }
}

export function useWorldShortcuts({
  enabled = true,
  rootRef,
  controlsGuideOpenRef,
  pondViewOpenRef,
  activeInteractTargetRef,
  activityOverlayOpenRef,
  activitySeatActiveRef,
  activityRideActiveRef,
  swimming,
  challengeRunningRef,
  activityCameraOverrideActiveRef,
  onToggleControlsGuide,
  onCloseControlsGuide,
  onToggleMinimap,
  onTogglePondView,
  onClosePondView,
  onToggleDebugPanel,
  onFocusNextUrgentActor,
  onOpenMailbox,
  onRingParadeBell,
  onOpenGuildHall,
  onOpenRoundtable,
  onOpenWindmill,
  onOpenTrophyStatue,
  onOpenAdmiralCommandRoom,
  onInteractActivity,
  onCloseActivityOverlay,
  onStandUpActivitySeat,
  onStopActivityRide,
  onClearActivityCameraOverride,
  onStartFishing,
  onReelFishing,
  onCancelFishing,
  onStepCinemaSpotlight,
  onToggleCinemaPaused,
}: UseWorldShortcutsOptions): void {
  const popupLayer = usePopupLayer();
  useEffect(() => {
    if (!enabled) return;
    const popupDoc = () => popupLayer?.getPopupDocument() ?? null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) {
          // .the-world-root 뒤에 숨은 콘솔 입력창(textarea.fc-composer-input 등)에 포커스가 남아 있으면 즉시 해제해 월드 단축키를 복구한다.
          if (
            isHiddenBehindTheWorld(event.target, rootRef.current)
            && !hasExternalConsoleSurface(rootRef.current, popupDoc())
          ) {
            event.target.blur();
          } else {
            if (event.key === "Escape") {
              if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
              if (hasExternalConsoleSurface(rootRef.current, popupDoc())) return;
              event.preventDefault();
              event.stopPropagation();
              const inDrawerOrInspector = Boolean(
                event.target.closest(".the-world-drawer, .the-world-district-card"),
              );
              event.target.blur();
              // 드로어(사령관 채팅·설정·프로필)·구역 인스펙터 입력창에서 첫 Esc는 포커스만 해제해 작성 컨텍스트를 보호한다.
              if (inDrawerOrInspector) {
                return;
              }
              const current = getWorldStoreSnapshot();
              if (activityOverlayOpenRef?.current === true && onCloseActivityOverlay) {
                onCloseActivityOverlay();
              } else if (current.fishingPhase !== "idle") {
                onCancelFishing();
              } else if (pondViewOpenRef.current) {
                onClosePondView();
              } else if (hasOpenHudPopover(current)) {
                dismissTopOverlayLayer();
              } else if (controlsGuideOpenRef.current) {
                onCloseControlsGuide();
              } else {
                dismissTopOverlayLayer();
              }
              blurStrandedHudControl(rootRef.current);
            }
            return;
          }
        }
      }

      const snap = getWorldStoreSnapshot();
      if (snap.lifecycle !== "open") return;
      if (event.defaultPrevented) return;
      if (hasExternalConsoleSurface(rootRef.current, popupDoc())) return;
      if ((event.isComposing || event.keyCode === 229) && event.key !== "Escape") return;

      const guideOpen = controlsGuideOpenRef.current;
      const activityOverlayOpen = activityOverlayOpenRef?.current === true;
      const anyModalOpen = snap.questBoardOpen
        || snap.mailboxOpen
        || snap.roundtableOpen
        || snap.warRoomOpen
        || snap.admiralCustomizerOpen
        || snap.gazetteOpen
        || snap.stampBookOpen
        || guideOpen
        || activityOverlayOpen;

      // Tab: 긴급 확인 필요 사령관 즉시 이동 · 대화창 오픈 (순환)
      // 드로어·방사형 메뉴·구역 인스펙터·HUD 팝오버가 열려 있을 때는 네이티브 키보드 Tab 탐색을 방해하지 않는다.
      if (
        event.key === "Tab"
        && !event.isComposing
        && !event.metaKey
        && !event.ctrlKey
        && !event.altKey
      ) {
        if (
          snap.interactionMode === "closed"
          && snap.activeRoundtableTaskforceId === null
          && snap.selectedDistrictId === null
          && !anyModalOpen
          && !hasOpenHudPopover(snap)
          && !snap.emoteWheelOpen
          && !pondViewOpenRef.current
          && !snap.chatActive
          && !snap.photoMode
        ) {
          event.preventDefault();
          onFocusNextUrgentActor();
          return;
        }
      }

      // Alt+Shift+D: 디버그 도구 버튼 노출 토글 (Shift+D는 질주+우측 이동과 충돌해 버튼 깜빡임을 유발하므로 Alt 조합 + repeat 차단 사용)
      if (
        event.code === "KeyD"
        && event.altKey
        && event.shiftKey
        && !event.repeat
        && !event.isComposing
        && !event.metaKey
        && !event.ctrlKey
      ) {
        event.preventDefault();
        onToggleDebugPanel();
        return;
      }

      // 단축키 길게 누름(key repeat)으로 모드·팝오버가 깜빡이며 반복 토글되는 현상을 차단한다.
      if (event.repeat && event.key !== "Escape") return;

      // C: 시네마 관전(작업 동반자) 모드 토글
      if (
        event.code === "KeyC"
        && isPlainShortcut(event)
      ) {
        if (snap.cinemaMode) {
          event.preventDefault();
          playOverviewToggle(false);
          setCinemaMode(false);
          return;
        }
        if (snap.interactionMode === "closed" && snap.activeRoundtableTaskforceId === null && !anyModalOpen && !snap.chatActive && !snap.photoMode) {
          event.preventDefault();
          playOverviewToggle(true);
          toggleCinemaMode();
          return;
        }
      }

      // 시네마 관전 중: ← / → 스포트라이트 전환, Space 자동 순회 일시정지/재개 (빠른 선택 팝오버가 열려 있으면 충돌 방지)
      if (
        snap.cinemaMode
        && !snap.cinemaPickerOpen
        && !anyModalOpen
        && !snap.chatActive
        && !snap.photoMode
        && isPlainShortcut(event)
      ) {
        if (event.key === "ArrowLeft" && onStepCinemaSpotlight) {
          event.preventDefault();
          onStepCinemaSpotlight(-1);
          return;
        }
        if (event.key === "ArrowRight" && onStepCinemaSpotlight) {
          event.preventDefault();
          onStepCinemaSpotlight(1);
          return;
        }
        if (event.code === "Space" && onToggleCinemaPaused) {
          event.preventDefault();
          onToggleCinemaPaused();
          return;
        }
      }

      // M: 원형 플릿 레이더 미니맵 접기/펼치기 (사령관/지휘관 드로어 오픈 중에는 백그라운드 순환 차단)
      if (
        event.code === "KeyM"
        && isPlainShortcut(event)
      ) {
        if (
          onToggleMinimap
          && !anyModalOpen
          && snap.interactionMode === "closed"
          && !snap.chatActive
          && !snap.photoMode
          && !snap.cinemaMode
        ) {
          event.preventDefault();
          playDistrictSelect();
          onToggleMinimap();
          return;
        }
      }

      // ? 또는 H: 조작 가이드 모달 토글
      if (
        !event.isComposing
        && !event.metaKey
        && !event.ctrlKey
        && !event.altKey
        && (event.key === "?" || (event.code === "KeyH" && !event.shiftKey))
      ) {
        if (guideOpen) {
          event.preventDefault();
          onCloseControlsGuide();
          return;
        }
        if (snap.interactionMode === "closed" && snap.activeRoundtableTaskforceId === null && !anyModalOpen && !snap.chatActive && !snap.photoMode && !snap.cinemaMode) {
          event.preventDefault();
          onToggleControlsGuide();
          return;
        }
      }

      // B: 별 제독 방사형 이모트 휠 토글
      if (
        event.code === "KeyB"
        && isPlainShortcut(event)
      ) {
        if (snap.emoteWheelOpen) {
          event.preventDefault();
          setEmoteWheelOpen(false);
          return;
        }
        if (snap.interactionMode === "closed" && snap.activeRoundtableTaskforceId === null && !anyModalOpen && !snap.chatActive && !snap.photoMode && !snap.cinemaMode && !snap.overviewMode) {
          event.preventDefault();
          playDistrictSelect();
          toggleEmoteWheel();
          return;
        }
      }

      if (
        event.code === "KeyP"
        && isPlainShortcut(event)
      ) {
        if (snap.interactionMode === "closed" && snap.activeRoundtableTaskforceId === null && !anyModalOpen && !snap.chatActive && !snap.cinemaMode) {
          event.preventDefault();
          playPhotoShutter();
          togglePhotoMode();
          return;
        }
      }

      if (
        event.key === "Enter"
        && isPlainShortcut(event)
      ) {
        const targetEl = event.target instanceof HTMLElement ? event.target : null;
        const isWorldInteractive =
          targetEl !== null
          && Boolean(targetEl.closest(".the-world-root"))
          && (targetEl.tagName === "BUTTON" || targetEl.tagName === "A");
        if (
          !isWorldInteractive
          && !snap.photoMode
          && !snap.cinemaMode
          && snap.interactionMode === "closed"
          && snap.selectedDistrictId === null
          && !hasOpenHudPopover(snap)
          && !anyModalOpen
          && !snap.chatActive
        ) {
          event.preventDefault();
          activateChat();
          return;
        }
      }

      // Space: 낚시 대기/입질 중 즉시 릴 감기 (모달·채팅·포토·시네마·이모트 휠 비활성 시에만)
      if (
        event.code === "Space"
        && !event.isComposing
        && !event.metaKey
        && !event.ctrlKey
        && !event.altKey
      ) {
        if (
          (snap.fishingPhase === "waiting" || snap.fishingPhase === "bite")
          && !anyModalOpen
          && !snap.chatActive
          && !snap.photoMode
          && !snap.cinemaMode
          && !snap.emoteWheelOpen
        ) {
          event.preventDefault();
          onReelFishing();
          return;
        }
      }

      // F: 별빛 상공 자유 비행 이륙/착지 토글 (항상 에이스 추격 시점)
      if (
        event.code === "KeyF"
        && isPlainShortcut(event)
      ) {
        // 도전 중에는 하늘 순찰로 놀이를 끊지 않는다. 그만둘 때는 Esc나 `그만두기`를 쓴다.
        if (challengeRunningRef?.current === true) {
          event.preventDefault();
          return;
        }
        if (snap.interactionMode === "closed" && snap.activeRoundtableTaskforceId === null && !anyModalOpen && !snap.chatActive && !snap.photoMode && !snap.cinemaMode) {
          event.preventDefault();
          if (activityOverlayOpen && onCloseActivityOverlay) {
          event.preventDefault();
          onCloseActivityOverlay();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activityCameraOverrideActiveRef?.current === true && onClearActivityCameraOverride) {
          event.preventDefault();
          onClearActivityCameraOverride();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activityRideActiveRef?.current === true && onStopActivityRide) {
          event.preventDefault();
          onStopActivityRide();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activitySeatActiveRef?.current === true && !snap.sittingAtCampfire && onStandUpActivitySeat) {
          event.preventDefault();
          onStandUpActivitySeat();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (pondViewOpenRef.current) {
            onClosePondView();
          }
          if (snap.fishingPhase !== "idle") {
            onCancelFishing();
          }
          playOverviewToggle(!snap.overviewMode);
          toggleOverviewMode();
          return;
        }
      }

      if (
        (event.code === "Digit1" || event.code === "Digit2" || event.code === "Digit3")
        && !event.metaKey
        && !event.ctrlKey
        && !event.altKey
        && !event.shiftKey
      ) {
        if (
          snap.interactionMode === "closed"
          && snap.activeRoundtableTaskforceId === null
          && snap.selectedDistrictId === null
          && !hasOpenHudPopover(snap)
          && !anyModalOpen
          && !snap.chatActive
          && !snap.photoMode
          && !snap.overviewMode
          && !snap.cinemaMode
          && !pondViewOpenRef.current
        ) {
          event.preventDefault();
          const emote = event.code === "Digit1" ? "wave" : event.code === "Digit2" ? "cheer" : "jump";
          requestPlayerEmote(emote);
          return;
        }
      }

      // E: 통합 상호작용 키 (연못 구경 종료 → 낚시 중 차단/입질 릴 감기 → 방사형 닫기 → 불멍 기상 → 우체통 → 소집 종 → 모닥불 착석 → 별빛 연못 구경 → 사령관 대화 → 시냇가 낚시)
      // 주의: 비행 중(`snap.overviewMode === true`)에는 `player-controller.ts`가 `KeyE`(상승)/`KeyQ`(하강)를 소유하므로 지상 상호작용 완전 차단.
      if (
        event.code === "KeyE"
        && !swimming
        && isPlainShortcut(event)
        && !anyModalOpen
        && !snap.photoMode
        && !snap.cinemaMode
        && !snap.overviewMode
      ) {
        if (activityOverlayOpen && onCloseActivityOverlay) {
          event.preventDefault();
          onCloseActivityOverlay();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activityCameraOverrideActiveRef?.current === true && onClearActivityCameraOverride) {
          event.preventDefault();
          onClearActivityCameraOverride();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activityRideActiveRef?.current === true && onStopActivityRide) {
          event.preventDefault();
          onStopActivityRide();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activitySeatActiveRef?.current === true && !snap.sittingAtCampfire && onStandUpActivitySeat) {
          event.preventDefault();
          onStandUpActivitySeat();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (pondViewOpenRef.current) {
          event.preventDefault();
          onClosePondView();
          return;
        }
        if (snap.fishingPhase !== "idle") {
          event.preventDefault();
          if (snap.fishingPhase === "bite" && snap.interactionMode === "closed" && !snap.chatActive) {
            onReelFishing();
          }
          return;
        }
        if (snap.interactionMode === "radial") {
          event.preventDefault();
          closeActorInteraction();
          return;
        }
        if (snap.interactionMode === "closed" && snap.activeRoundtableTaskforceId === null && !snap.chatActive) {
          if (activityRideActiveRef?.current === true && onStopActivityRide) {
            event.preventDefault();
            onStopActivityRide();
            return;
          }
          if (snap.sittingAtCampfire) {
            event.preventDefault();
            setSittingAtCampfire(false);
            return;
          }
          if (activitySeatActiveRef?.current === true && onStandUpActivitySeat) {
            event.preventDefault();
            onStandUpActivitySeat();
            return;
          }
          const target = activeInteractTargetRef.current;
          if (target === "mailbox") {
            event.preventDefault();
            onOpenMailbox();
            return;
          }
          if (target === "paradeBell") {
            event.preventDefault();
            onRingParadeBell();
            return;
          }
          if (target === "guildHall" && onOpenGuildHall) {
            event.preventDefault();
            onOpenGuildHall();
            return;
          }
          if (target === "roundtable" && onOpenRoundtable) {
            event.preventDefault();
            onOpenRoundtable();
            return;
          }
          if (target === "windmill" && onOpenWindmill) {
            event.preventDefault();
            onOpenWindmill();
            return;
          }
          if (target === "trophyStatue" && onOpenTrophyStatue) {
            event.preventDefault();
            onOpenTrophyStatue();
            return;
          }
          if (target === "campfire") {
            event.preventDefault();
            playDistrictSelect();
            setSittingAtCampfire(true);
            return;
          }
          if (target === "pond") {
            event.preventDefault();
            onTogglePondView();
            return;
          }
          if (target === "activity" && onInteractActivity) {
            event.preventDefault();
            onInteractActivity();
            return;
          }
          if (target === "actor" && snap.nearActorId) {
            event.preventDefault();
            playMongleChirp();
            openActorRadialMenu(snap.nearActorId);
            return;
          }
          if (target === "fishing") {
            event.preventDefault();
            onStartFishing();
            return;
          }
          if (target === null && onOpenAdmiralCommandRoom) {
            event.preventDefault();
            playDistrictSelect();
            onOpenAdmiralCommandRoom();
            return;
          }
        }
      }

      if (event.key === "Escape") {
        // 더 월드 바깥의 콘솔 전역 모달·승인 팝오버(승인 목록·폴더 선택·새 사령관 모달 등)가 열려 있을 때만 양보한다.
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
        if (hasExternalConsoleSurface(rootRef.current, popupDoc())) return;
        event.preventDefault();
        event.stopPropagation();
        if (activityOverlayOpen && onCloseActivityOverlay) {
          event.preventDefault();
          onCloseActivityOverlay();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activityCameraOverrideActiveRef?.current === true && onClearActivityCameraOverride) {
          event.preventDefault();
          onClearActivityCameraOverride();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activityRideActiveRef?.current === true && onStopActivityRide) {
          event.preventDefault();
          onStopActivityRide();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (activitySeatActiveRef?.current === true && !snap.sittingAtCampfire && onStandUpActivitySeat) {
          event.preventDefault();
          onStandUpActivitySeat();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (pondViewOpenRef.current) {
          onClosePondView();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (snap.fishingPhase !== "idle") {
          onCancelFishing();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (snap.lastFishCatch !== null) {
          clearLastFishCatch();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (hasOpenHudPopover(snap)) {
          dismissTopOverlayLayer();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (snap.photoMode) {
          playPhotoShutter();
          dismissTopOverlayLayer();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (snap.cinemaMode) {
          if (!snap.cinemaPickerOpen) {
            playOverviewToggle(false);
          }
          dismissTopOverlayLayer();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        if (guideOpen) {
          onCloseControlsGuide();
          blurStrandedHudControl(rootRef.current);
          return;
        }
        const willExitOverview =
          !snap.sittingAtCampfire
          && !snap.emoteWheelOpen
          && !snap.skyQuickMenu
          && !snap.districtContextMenu
          && !snap.mailboxOpen
          && !snap.roundtableOpen
          && snap.activeRoundtableTaskforceId === null
          && !snap.gazetteOpen
          && !snap.stampBookOpen
          && !snap.warRoomOpen
          && !snap.admiralCustomizerOpen
          && !snap.questBoardOpen
          && !snap.chatActive
          && snap.interactionMode === "closed"
          && snap.selectedDistrictId === null
          && !snap.standupOpen
          && snap.overviewMode;
        if (willExitOverview) {
          playOverviewToggle(false);
          setOverviewMode(false);
          blurStrandedHudControl(rootRef.current);
          return;
        }
        // 통합 Esc 스택 최상위 1겹만 해제 — 유휴 상태에서 더 월드 전체를 절대 닫지 않는다.
        dismissTopOverlayLayer();
        blurStrandedHudControl(rootRef.current);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    enabled,
    activeInteractTargetRef,
    activityOverlayOpenRef,
    activitySeatActiveRef,
    activityRideActiveRef,
    swimming,
    challengeRunningRef,
    activityCameraOverrideActiveRef,
    controlsGuideOpenRef,
    onCancelFishing,
    onClearActivityCameraOverride,
    onCloseActivityOverlay,
    onCloseControlsGuide,
    onClosePondView,
    onFocusNextUrgentActor,
    onInteractActivity,
    onOpenGuildHall,
    onOpenMailbox,
    onOpenRoundtable,
    onOpenTrophyStatue,
    onOpenWindmill,
    onOpenAdmiralCommandRoom,
    onReelFishing,
    onRingParadeBell,
    onStandUpActivitySeat,
    onStartFishing,
    onStepCinemaSpotlight,
    onStopActivityRide,
    onToggleCinemaPaused,
    onToggleControlsGuide,
    onToggleDebugPanel,
    onTogglePondView,
    pondViewOpenRef,
    popupLayer,
    rootRef,
  ]);
}
