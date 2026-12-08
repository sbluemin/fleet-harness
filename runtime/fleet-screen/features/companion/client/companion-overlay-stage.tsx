import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  DEFAULT_AVATAR_FUZZ,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import "./companion-overlay.css";
import type { WorldCommodoreGifts } from "../../the-world/shared/world-actor-identity.js";
import {
  buildCompanionActorKey,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type CompanionActorPositionChange,
  type CompanionActorSelection,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatOpenMode,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionHostTransport,
  type CompanionMotionMode,
  type CompanionOverlayHostCallbacks,
  type CompanionOverlayMarker,
  type CompanionRenderPerfStats,
  type CompanionRoamRange,
  type CompanionSavedActorPosition,
  type CompanionTaskforceSeenInput,
  type CompanionWorkArea,
} from "../shared/companion-types.js";
import {
  createCompanion3dRuntime,
  type Companion3dRuntimeHandle,
  type CompanionPickedActorTarget,
} from "./companion-3d-runtime.js";
import type { CompanionRoamConfig } from "./companion-roam-simulation.js";
import {
  createCompanionCommodoreSource,
  type CompanionCommodoreSource,
} from "./companion-commodore-source.js";
import { getCompanionT, resolveCompanionLocale } from "./i18n.js";
import { usesAppleCommandKey } from "../../../core/client/src/runtime/keyboard-convention.js";

const OVERLAY_MARKER_EDGE_MARGIN_PX = 8;
const OVERLAY_MARKER_EDGE_ALIGN_ZONE_PX = 76;
const OVERLAY_MARKER_EDGE_RATIO_ZONE = 0.08;
const OVERLAY_MARKER_HEAD_ANCHOR_OFFSET_PX = 14;
const OVERLAY_MARKER_TOP_FLIP_ZONE_PX = 54;
const OVERLAY_MARKER_TOP_FLIP_RATIO_ZONE = 0.07;
const OVERLAY_MARKER_BELOW_ACTOR_OFFSET_PX = 48;
const OVERLAY_MARKER_ABOVE_MIN_TOP_PX = 26;
const OVERLAY_MARKER_BELOW_BOTTOM_RESERVE_PX = 28;
const CONTEXT_MENU_ESTIMATED_WIDTH_PX = 248;
const CONTEXT_MENU_ESTIMATED_HEIGHT_PX = 248;
const SUBMENU_ESTIMATED_WIDTH_PX = 248;
const SUBMENU_ESTIMATED_HEIGHT_PX = 250;
const SUBMENU_GAP_PX = 4;
const SUBMENU_HOVER_CLICK_DEBOUNCE_MS = 400;
const CONTEXT_MENU_EDGE_MARGIN_PX = 10;
const CONTEXT_MENU_ACTOR_CLEARANCE_PX = 44;

export function computeSubmenuPosition(params: {
  readonly menuLeft: number;
  readonly menuTop: number;
  readonly menuWidth: number;
  readonly triggerTop: number;
  readonly submenuWidth: number;
  readonly submenuHeight: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
}): { readonly leftPx: number; readonly topPx: number } {
  const margin = CONTEXT_MENU_EDGE_MARGIN_PX;
  const gap = SUBMENU_GAP_PX;
  const stageW = Math.max(1, params.stageWidth);
  const stageH = Math.max(1, params.stageHeight);
  const subW = Math.max(180, Math.ceil(params.submenuWidth));
  const subH = Math.max(100, Math.ceil(params.submenuHeight));
  const rightLeft = params.menuLeft + params.menuWidth + gap;
  const leftLeft = params.menuLeft - subW - gap;
  const preferRight = rightLeft + subW + margin <= stageW;
  const rawLeft = preferRight
    ? rightLeft
    : (leftLeft >= margin ? leftLeft : stageW - subW - margin);
  const clampedLeft = Math.max(margin, Math.min(Math.max(margin, stageW - subW - margin), Math.round(rawLeft)));
  const rawTop = params.triggerTop - 6;
  const clampedTop = Math.max(margin, Math.min(Math.max(margin, stageH - subH - margin), Math.round(rawTop)));
  return { leftPx: clampedLeft, topPx: clampedTop };
}

export function computeContextMenuPosition(params: {
  readonly actorX: number;
  readonly actorY: number;
  readonly clickX: number;
  readonly clickY: number;
  readonly menuWidth: number;
  readonly menuHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}): { readonly leftPx: number; readonly topPx: number } {
  const margin = CONTEXT_MENU_EDGE_MARGIN_PX;
  const maxLeft = Math.max(margin, params.viewportWidth - params.menuWidth - margin);
  const maxTop = Math.max(margin, params.viewportHeight - params.menuHeight - margin);
  const clampLeft = (v: number): number => Math.max(margin, Math.min(maxLeft, Math.round(v)));
  const clampTop = (v: number): number => Math.max(margin, Math.min(maxTop, Math.round(v)));

  const ax0 = params.actorX - CONTEXT_MENU_ACTOR_CLEARANCE_PX;
  const ax1 = params.actorX + CONTEXT_MENU_ACTOR_CLEARANCE_PX;
  const ay0 = params.actorY - CONTEXT_MENU_ACTOR_CLEARANCE_PX;
  const ay1 = params.actorY + CONTEXT_MENU_ACTOR_CLEARANCE_PX;

  // 액터 본체를 가리지 않는 우·좌·상·하 후보 중 뷰포트 안에서 겹침이 0이고 클릭 지점에 가장 가까운 위치를 선택한다.
  const candidates: readonly { readonly left: number; readonly top: number }[] = [
    { left: clampLeft(ax1 + 8), top: clampTop(params.clickY - params.menuHeight * 0.25) },
    { left: clampLeft(ax0 - params.menuWidth - 8), top: clampTop(params.clickY - params.menuHeight * 0.25) },
    { left: clampLeft(params.actorX - params.menuWidth / 2), top: clampTop(ay0 - params.menuHeight - 8) },
    { left: clampLeft(params.actorX - params.menuWidth / 2), top: clampTop(ay1 + 8) },
  ];

  let best = candidates[0]!;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    const ix = Math.max(0, Math.min(cand.left + params.menuWidth, ax1) - Math.max(cand.left, ax0));
    const iy = Math.max(0, Math.min(cand.top + params.menuHeight, ay1) - Math.max(cand.top, ay0));
    const overlapArea = ix * iy;
    const dist = Math.hypot(cand.left - params.clickX, cand.top - params.clickY);
    const score = overlapArea * 100 + dist;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return { leftPx: best.left, topPx: best.top };
}

export interface CompanionOverlayMarkerLayout {
  readonly edgeX: "left" | "center" | "right";
  readonly edgeY: "above" | "below";
  readonly style: CSSProperties;
}

/**
 * 화면 가장자리(특히 좌/우/상/하 스냅 상태)에서도 호버 이름표와 `!`/`?`/오류 배지가 뷰포트 밖으로 잘리지 않도록
 * 정렬 축과 안전 여백을 계산한다.
 */
export function computeOverlayMarkerLayout(
  marker: Pick<CompanionOverlayMarker, "xRatio" | "yRatio">,
  workArea: Pick<CompanionWorkArea, "width" | "height">,
): CompanionOverlayMarkerLayout {
  const width = Math.max(1, workArea.width);
  const height = Math.max(1, workArea.height);
  const clampedXRatio = Math.min(1, Math.max(0, marker.xRatio));
  const clampedYRatio = Math.min(1, Math.max(0, marker.yRatio));
  const xPx = clampedXRatio * width;
  const yPx = clampedYRatio * height;

  let edgeX: "left" | "center" | "right" = "center";
  if (xPx < OVERLAY_MARKER_EDGE_ALIGN_ZONE_PX || clampedXRatio < OVERLAY_MARKER_EDGE_RATIO_ZONE) {
    edgeX = "left";
  } else if (xPx > width - OVERLAY_MARKER_EDGE_ALIGN_ZONE_PX || clampedXRatio > 1 - OVERLAY_MARKER_EDGE_RATIO_ZONE) {
    edgeX = "right";
  }

  const edgeY: "above" | "below" = (yPx < OVERLAY_MARKER_TOP_FLIP_ZONE_PX || clampedYRatio < OVERLAY_MARKER_TOP_FLIP_RATIO_ZONE)
    ? "below"
    : "above";

  const horizontalStyle: CSSProperties = edgeX === "left"
    ? { left: `max(${OVERLAY_MARKER_EDGE_MARGIN_PX}px, calc(${clampedXRatio * 100}% - ${OVERLAY_MARKER_HEAD_ANCHOR_OFFSET_PX}px))` }
    : edgeX === "right"
      ? { right: `max(${OVERLAY_MARKER_EDGE_MARGIN_PX}px, calc(${(1 - clampedXRatio) * 100}% - ${OVERLAY_MARKER_HEAD_ANCHOR_OFFSET_PX}px))` }
      : { left: `${clampedXRatio * 100}%` };

  const verticalStyle: CSSProperties = edgeY === "below"
    ? {
        top: `clamp(${OVERLAY_MARKER_EDGE_MARGIN_PX}px, calc(${clampedYRatio * 100}% + ${OVERLAY_MARKER_BELOW_ACTOR_OFFSET_PX}px), calc(100% - ${OVERLAY_MARKER_BELOW_BOTTOM_RESERVE_PX}px))`,
      }
    : {
        top: `clamp(${OVERLAY_MARKER_ABOVE_MIN_TOP_PX}px, ${clampedYRatio * 100}%, calc(100% - ${OVERLAY_MARKER_EDGE_MARGIN_PX}px))`,
      };

  return {
    edgeX,
    edgeY,
    style: {
      ...horizontalStyle,
      ...verticalStyle,
    },
  };
}

interface OverlayContextMenuState {
  readonly target: CompanionPickedActorTarget;
  readonly clientX: number;
  readonly clientY: number;
  readonly cssClickX: number;
  readonly cssClickY: number;
  readonly cssActorX: number;
  readonly cssActorY: number;
  readonly leftPx: number;
  readonly topPx: number;
}

export interface CompanionOverlayStageProps {
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly platform?: "darwin" | "win32" | "unknown" | undefined;
  readonly transport: CompanionHostTransport;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  readonly paused?: boolean | undefined;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly selectedCommodoreId: string | null;
  readonly selectedConnectionId?: string | null | undefined;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>> | undefined;
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  readonly batteryStillActive?: boolean | undefined;
  readonly initialSeenTaskforceSeq?: Readonly<Record<string, number>> | undefined;
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly onSourceReady?: ((source: CompanionCommodoreSource | null) => void) | undefined;
  readonly onRuntimeReady?: ((runtime: Companion3dRuntimeHandle | null) => void) | undefined;
}

export function CompanionOverlayStage({
  homeConnectionId,
  connections,
  displays,
  platform,
  transport,
  workArea,
  visible,
  paused = false,
  theme,
  locale,
  selectedCommodoreId,
  selectedConnectionId,
  commodoreGifts,
  actorPositions,
  behaviorPreferences,
  batteryStillActive = false,
  initialSeenTaskforceSeq,
  callbacks,
  initialRoamDelayMs,
  roamConfig,
  onSourceReady,
  onRuntimeReady,
}: CompanionOverlayStageProps) {
  const t = getCompanionT(locale);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const motionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const layoutTriggerRef = useRef<HTMLButtonElement | null>(null);
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  const sourceRef = useRef<CompanionCommodoreSource | null>(null);
  const hoveredBadgeCountRef = useRef(0);
  const submenuHoverOpenedRef = useRef<{ readonly kind: "motion" | "layout"; readonly at: number } | null>(null);
  const callbacksRef = useRef<CompanionOverlayHostCallbacks | undefined>(callbacks);
  callbacksRef.current = callbacks;
  const onSourceReadyRef = useRef<((source: CompanionCommodoreSource | null) => void) | undefined>(onSourceReady);
  onSourceReadyRef.current = onSourceReady;
  const onRuntimeReadyRef = useRef<((runtime: Companion3dRuntimeHandle | null) => void) | undefined>(onRuntimeReady);
  onRuntimeReadyRef.current = onRuntimeReady;
  const workAreaRef = useRef<CompanionWorkArea>(workArea);
  workAreaRef.current = workArea;

  const [localPreferences, setLocalPreferences] = useState<CompanionBehaviorPreferences>(
    () => behaviorPreferences ?? DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  );
  useEffect(() => {
    if (behaviorPreferences) {
      setLocalPreferences(behaviorPreferences);
    }
  }, [behaviorPreferences]);
  const effectivePreferences = behaviorPreferences ?? localPreferences;

  const applyPreferencesPatch = (patch: CompanionBehaviorPreferencesPatch): void => {
    const next: CompanionBehaviorPreferences = { ...effectivePreferences, ...patch };
    setLocalPreferences(next);
    runtimeRef.current?.setBehaviorPreferences(next);
    callbacksRef.current?.onPreferencesChange?.(patch);
  };

  const initialPropsRef = useRef({
    homeConnectionId,
    connections,
    transport,
    workArea,
    visible,
    paused,
    theme,
    locale,
    selectedCommodoreId,
    selectedConnectionId,
    commodoreGifts,
    actorPositions,
    behaviorPreferences: effectivePreferences,
    batteryStillActive,
    initialSeenTaskforceSeq,
    initialRoamDelayMs,
    roamConfig,
  });

  const [isHoveringActor, setIsHoveringActor] = useState(false);
  const [isDraggingActor, setIsDraggingActor] = useState(false);
  const [overlayMarkers, setOverlayMarkers] = useState<readonly CompanionOverlayMarker[]>([]);
  const [contextMenu, setContextMenu] = useState<OverlayContextMenuState | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<"motion" | "layout" | null>(null);
  const [submenuPos, setSubmenuPos] = useState<{ readonly leftPx: number; readonly topPx: number } | null>(null);

  const closeContextMenu = (): void => {
    submenuHoverOpenedRef.current = null;
    setOpenSubmenu(null);
    setSubmenuPos(null);
    setContextMenu(null);
  };

  const resolveStageDimensions = (): { readonly stageW: number; readonly stageH: number } => {
    const canvasEl = canvasRef.current;
    const stageW = Math.max(1, canvasEl?.clientWidth || workAreaRef.current.width);
    const stageH = Math.max(1, canvasEl?.clientHeight || workAreaRef.current.height);
    return { stageW, stageH };
  };

  const computeSubmenuPosFor = (
    menuState: OverlayContextMenuState,
    kind: "motion" | "layout",
  ): { readonly leftPx: number; readonly topPx: number } => {
    const { stageW, stageH } = resolveStageDimensions();
    const menuEl = menuRef.current;
    const triggerEl = kind === "motion" ? motionTriggerRef.current : layoutTriggerRef.current;
    const subEl = submenuRef.current;
    const menuW = Math.max(120, Math.ceil(menuEl?.offsetWidth || CONTEXT_MENU_ESTIMATED_WIDTH_PX));
    const triggerTop = triggerEl && menuEl
      ? menuState.topPx + triggerEl.offsetTop - menuEl.scrollTop
      : menuState.topPx;
    const subW = Math.max(180, Math.ceil(subEl?.offsetWidth || SUBMENU_ESTIMATED_WIDTH_PX));
    const subH = Math.max(100, Math.ceil(subEl?.offsetHeight || SUBMENU_ESTIMATED_HEIGHT_PX));
    return computeSubmenuPosition({
      menuLeft: menuState.leftPx,
      menuTop: menuState.topPx,
      menuWidth: menuW,
      triggerTop,
      submenuWidth: subW,
      submenuHeight: subH,
      stageWidth: stageW,
      stageHeight: stageH,
    });
  };

  const openSubmenuFor = (kind: "motion" | "layout"): void => {
    if (contextMenu !== null) {
      // 초기 렌더 전에 좌/우 반전 위치를 결정해 우측 가장자리 첫 프레임 튐을 방지한다.
      setSubmenuPos(computeSubmenuPosFor(contextMenu, kind));
    }
    setOpenSubmenu(kind);
  };

  const handleSubmenuTriggerMouseEnter = (kind: "motion" | "layout"): void => {
    if (openSubmenu !== kind) {
      submenuHoverOpenedRef.current = { kind, at: performance.now() };
      openSubmenuFor(kind);
    }
  };

  const handleSubmenuTriggerClick = (kind: "motion" | "layout"): void => {
    const hoverOpened = submenuHoverOpenedRef.current;
    if (
      openSubmenu === kind
      && hoverOpened !== null
      && hoverOpened.kind === kind
      && performance.now() - hoverOpened.at < SUBMENU_HOVER_CLICK_DEBOUNCE_MS
    ) {
      // 호버로 열린 직후 같은 트리거 클릭이 즉시 닫지 않도록 고정한다.
      submenuHoverOpenedRef.current = null;
      return;
    }
    submenuHoverOpenedRef.current = null;
    if (openSubmenu === kind) {
      setOpenSubmenu(null);
      setSubmenuPos(null);
    } else {
      openSubmenuFor(kind);
    }
  };

  useEffect(() => {
    runtimeRef.current?.setInteractionLocked(contextMenu !== null);
  }, [contextMenu]);

  useEffect(() => {
    if (!visible && contextMenu !== null) {
      closeContextMenu();
    }
  }, [visible, contextMenu]);

  useLayoutEffect(() => {
    if (contextMenu === null || openSubmenu === null) {
      setSubmenuPos(null);
      return;
    }
    if (!menuRef.current || !canvasRef.current) return;
    const nextPos = computeSubmenuPosFor(contextMenu, openSubmenu);
    setSubmenuPos((prev) =>
      prev && Math.abs(prev.leftPx - nextPos.leftPx) < 1 && Math.abs(prev.topPx - nextPos.topPx) < 1
        ? prev
        : nextPos,
    );
  }, [contextMenu, openSubmenu, locale, displays?.length, batteryStillActive, workArea.width, workArea.height]);

  // P2(고칠 것 7/8): 단일 스테이지 로컬 좌표계에서 실제 메뉴 DOM 크기를 측정해
  // CSS scale/줌 환경에서도 뷰포트 클램프 및 액터 본체 비가림 방향(우/좌/상/하)으로 동적 배치한다.
  useLayoutEffect(() => {
    if (contextMenu === null) return;
    const menuEl = menuRef.current;
    const canvasEl = canvasRef.current;
    if (!menuEl || !canvasEl) return;
    const stageW = Math.max(1, canvasEl.clientWidth || workAreaRef.current.width);
    const stageH = Math.max(1, canvasEl.clientHeight || workAreaRef.current.height);
    const menuW = Math.max(120, Math.ceil(menuEl.offsetWidth || CONTEXT_MENU_ESTIMATED_WIDTH_PX));
    const menuH = Math.max(80, Math.ceil(menuEl.offsetHeight || CONTEXT_MENU_ESTIMATED_HEIGHT_PX));
    const nextPos = computeContextMenuPosition({
      actorX: contextMenu.cssActorX,
      actorY: contextMenu.cssActorY,
      clickX: contextMenu.cssClickX,
      clickY: contextMenu.cssClickY,
      menuWidth: menuW,
      menuHeight: menuH,
      viewportWidth: stageW,
      viewportHeight: stageH,
    });
    if (Math.abs(nextPos.leftPx - contextMenu.leftPx) >= 1 || Math.abs(nextPos.topPx - contextMenu.topPx) >= 1) {
      setContextMenu((prev) => (prev ? { ...prev, leftPx: nextPos.leftPx, topPx: nextPos.topPx } : null));
    }
  }, [contextMenu, locale, workArea.width, workArea.height]);

  useEffect(() => {
    if (contextMenu === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeContextMenu();
      }
    };
    const onPointerDownOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node) {
        if (menuRef.current?.contains(event.target)) return;
        if (submenuRef.current?.contains(event.target)) return;
      }
      closeContextMenu();
    };
    const onWindowBlurClose = (): void => {
      closeContextMenu();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDownOutside, { capture: true });
    window.addEventListener("blur", onWindowBlurClose);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDownOutside, { capture: true });
      window.removeEventListener("blur", onWindowBlurClose);
    };
  }, [contextMenu]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const initial = initialPropsRef.current;
    const mergedRoamConfig: CompanionRoamConfig = {
      ...initial.roamConfig,
      ...(initial.actorPositions ? { initialActorPositions: initial.actorPositions } : {}),
      homeConnectionId: initial.homeConnectionId,
    };
    const runtime = createCompanion3dRuntime({
      canvas,
      workArea: initial.workArea,
      theme: initial.theme,
      visible: initial.visible,
      paused: initial.paused,
      fuzz: DEFAULT_AVATAR_FUZZ,
      initialRoamDelayMs: initial.initialRoamDelayMs,
      roamConfig: mergedRoamConfig,
      behaviorPreferences: initial.behaviorPreferences,
      batteryStillActive: initial.batteryStillActive,
      onDragStateChange(dragging) {
        setIsDraggingActor(dragging);
      },
      onOverlayMarkersChange(markers) {
        setOverlayMarkers(markers);
      },
      callbacks: {
        onPointerPassthroughChange(passthrough) {
          setIsHoveringActor(!passthrough);
          callbacksRef.current?.onPointerPassthroughChange?.(passthrough);
        },
        onSelectCommodore(selection: CompanionActorSelection) {
          callbacksRef.current?.onSelectCommodore?.(selection);
        },
        onActorPositionChange(change: CompanionActorPositionChange) {
          callbacksRef.current?.onActorPositionChange?.(change);
        },
      },
    });
    runtimeRef.current = runtime;
    onRuntimeReadyRef.current?.(runtime);

    const source = createCompanionCommodoreSource({
      homeConnectionId: initial.homeConnectionId,
      connections: initial.connections,
      transport: initial.transport,
      locale: initial.locale,
      visible: initial.visible,
      commodoreGifts: initial.commodoreGifts,
      initialSeenTaskforceSeq: initial.initialSeenTaskforceSeq,
      onActorsChanged(actors) {
        runtime.syncActors(actors);
      },
      onAvatarFuzzChanged(fuzz) {
        runtime.setFuzz(fuzz);
      },
    });
    sourceRef.current = source;
    onSourceReadyRef.current?.(source);
    if (initial.selectedCommodoreId !== null) {
      runtime.setSelectedCommodore(initial.selectedCommodoreId, initial.selectedConnectionId);
    }

    let capturedPointerId: number | null = null;

    const releasePointerCaptureSafe = (pointerId: number | null): void => {
      if (pointerId === null) return;
      if (capturedPointerId === pointerId) {
        capturedPointerId = null;
      }
      if (typeof canvas.releasePointerCapture === "function") {
        try {
          if (typeof canvas.hasPointerCapture !== "function" || canvas.hasPointerCapture(pointerId)) {
            canvas.releasePointerCapture(pointerId);
          }
        } catch {
          // 합성 이벤트나 이미 해제된 포인터 캡처 예외는 무시한다.
        }
      }
    };

    const localPoint = (event: MouseEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      // 줌 배율이나 축소 미리보기로 캔버스 CSS 크기가 달라도 히트·제스처·앵커는 항상 작업 영역 OS DIP 좌표로 통일한다.
      if (!rect.width || !rect.height) return [x, y];
      return [x * workAreaRef.current.width / rect.width, y * workAreaRef.current.height / rect.height];
    };

    const onWindowPointerMove = (event: PointerEvent): void => {
      runtime.handlePointerMove(...localPoint(event), event.pointerId);
    };

    const onDocumentLeave = (): void => {
      runtime.handlePointerLeave();
    };

    const onWindowBlur = (): void => {
      releasePointerCaptureSafe(capturedPointerId);
      runtime.handlePointerCancel();
      runtime.handlePointerLeave();
    };

    const onCanvasPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      const hitId = runtime.handlePointerDown(...localPoint(event), event.pointerId);
      if (hitId !== null && typeof canvas.setPointerCapture === "function") {
        try {
          canvas.setPointerCapture(event.pointerId);
          capturedPointerId = event.pointerId;
        } catch {
          // 합성 포인터 이벤트 등 캡처 불가 환경은 window 리스너로 처리한다.
        }
      }
    };

    const onWindowPointerUp = (event: PointerEvent): void => {
      if (event.button !== 0 && capturedPointerId !== event.pointerId) return;
      releasePointerCaptureSafe(event.pointerId);
      runtime.handlePointerUp(...localPoint(event), event.pointerId);
    };

    const onWindowPointerCancel = (event: PointerEvent): void => {
      releasePointerCaptureSafe(event.pointerId);
      runtime.handlePointerCancel(event.pointerId);
    };

    const onCanvasContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      const [localX, localY] = localPoint(event);
      const cb = callbacksRef.current;
      const hasMenuCallbacks = Boolean(
        cb?.onSnooze
        || cb?.onGatherToEdge
        || cb?.onResetPositions
        || cb?.onPreferencesChange
        || cb?.onOpenAttentionQueue,
      );
      if (!hasMenuCallbacks) {
        runtime.handleContextMenu(localX, localY);
        return;
      }
      const picked = runtime.pickActorTargetAt(localX, localY);
      if (!picked) {
        closeContextMenu();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const stageW = Math.max(1, canvas.clientWidth || workAreaRef.current.width);
      const stageH = Math.max(1, canvas.clientHeight || workAreaRef.current.height);
      const cssScaleX = rect.width > 0 ? rect.width / stageW : 1;
      const cssScaleY = rect.height > 0 ? rect.height / stageH : 1;
      const workToStageX = workAreaRef.current.width > 0 ? stageW / workAreaRef.current.width : 1;
      const workToStageY = workAreaRef.current.height > 0 ? stageH / workAreaRef.current.height : 1;
      const cssClickX = (event.clientX - rect.left) / cssScaleX;
      const cssClickY = (event.clientY - rect.top) / cssScaleY;
      const cssActorX = picked.hitX * workToStageX;
      const cssActorY = picked.hitY * workToStageY;
      const initialPos = computeContextMenuPosition({
        actorX: cssActorX,
        actorY: cssActorY,
        clickX: cssClickX,
        clickY: cssClickY,
        menuWidth: CONTEXT_MENU_ESTIMATED_WIDTH_PX,
        menuHeight: CONTEXT_MENU_ESTIMATED_HEIGHT_PX,
        viewportWidth: stageW,
        viewportHeight: stageH,
      });
      submenuHoverOpenedRef.current = null;
      setOpenSubmenu(null);
      setSubmenuPos(null);
      setContextMenu({
        target: picked,
        clientX: localX,
        clientY: localY,
        cssClickX,
        cssClickY,
        cssActorX,
        cssActorY,
        leftPx: initialPos.leftPx,
        topPx: initialPos.topPx,
      });
    };

    window.addEventListener("pointermove", onWindowPointerMove, { passive: true });
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    document.documentElement.addEventListener("mouseleave", onDocumentLeave);
    canvas.addEventListener("pointerdown", onCanvasPointerDown);
    canvas.addEventListener("contextmenu", onCanvasContextMenu);

    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
      window.removeEventListener("blur", onWindowBlur);
      document.documentElement.removeEventListener("mouseleave", onDocumentLeave);
      canvas.removeEventListener("pointerdown", onCanvasPointerDown);
      canvas.removeEventListener("contextmenu", onCanvasContextMenu);
      releasePointerCaptureSafe(capturedPointerId);
      setIsDraggingActor(false);
      setOverlayMarkers([]);
      setContextMenu(null);
      onRuntimeReadyRef.current?.(null);
      onSourceReadyRef.current?.(null);
      source.dispose();
      sourceRef.current = null;
      runtime.dispose();
      runtimeRef.current = null;
    };
  }, []);

  useEffect(() => {
    sourceRef.current?.setHomeConnectionId(homeConnectionId);
    runtimeRef.current?.setHomeConnectionId(homeConnectionId);
  }, [homeConnectionId]);

  useEffect(() => {
    sourceRef.current?.setConnections(connections);
  }, [connections]);

  useEffect(() => {
    sourceRef.current?.setLocale(locale);
  }, [locale]);

  useEffect(() => {
    runtimeRef.current?.setWorkArea(workArea);
  }, [workArea]);

  useEffect(() => {
    runtimeRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    runtimeRef.current?.setVisible(visible);
    sourceRef.current?.setVisible(visible);
  }, [visible]);

  useEffect(() => {
    runtimeRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    runtimeRef.current?.setSelectedCommodore(selectedCommodoreId, selectedConnectionId);
  }, [selectedCommodoreId, selectedConnectionId]);

  useEffect(() => {
    sourceRef.current?.setCommodoreGifts(commodoreGifts);
  }, [commodoreGifts]);

  useEffect(() => {
    if (actorPositions !== undefined) {
      runtimeRef.current?.setSavedActorPositions(actorPositions);
    }
  }, [actorPositions]);

  useEffect(() => {
    runtimeRef.current?.setBehaviorPreferences(effectivePreferences);
  }, [effectivePreferences]);

  useEffect(() => {
    runtimeRef.current?.setBatteryStillActive(batteryStillActive);
  }, [batteryStillActive]);

  useEffect(() => {
    if (!visible) {
      hoveredBadgeCountRef.current = 0;
      runtimeRef.current?.setBadgeHovering(false);
    }
  }, [visible]);

  const handleBadgePointerEnter = (): void => {
    hoveredBadgeCountRef.current += 1;
    runtimeRef.current?.setBadgeHovering(true);
  };

  const handleBadgePointerLeave = (): void => {
    hoveredBadgeCountRef.current = Math.max(0, hoveredBadgeCountRef.current - 1);
    if (hoveredBadgeCountRef.current === 0) {
      runtimeRef.current?.setBadgeHovering(false);
    }
  };

  const handleBadgeClick = (
    event: React.MouseEvent<HTMLButtonElement>,
    actorKey: string,
    openMode: CompanionChatOpenMode,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    closeContextMenu();
    hoveredBadgeCountRef.current = 0;
    runtimeRef.current?.setBadgeHovering(false);
    runtimeRef.current?.selectActorByKey(actorKey, openMode);
  };

  const isKo = resolveCompanionLocale(locale) === "ko";
  const isDarwin = platform === "darwin"
    || (platform === undefined && usesAppleCommandKey());
  const queueShortcutLabel = isDarwin ? "⌥⇧A" : "Alt+Shift+A";
  const selectedActorKey = selectedCommodoreId
    ? buildCompanionActorKey(selectedConnectionId ?? homeConnectionId ?? "", selectedCommodoreId)
    : null;

  const isTargetActorPinned = (() => {
    if (!contextMenu) return false;
    const stats = runtimeRef.current?.getPerfStats();
    const entry = stats?.actors.find(
      (a) => (a.actorKey ?? buildCompanionActorKey(a.connectionId, a.commodoreId)) === contextMenu.target.actorKey,
    );
    return entry?.pinned === true;
  })();

  const motionOptions: readonly { readonly value: CompanionMotionMode; readonly label: string }[] = [
    { value: "calm", label: t("companion.menu.motionCalm") },
    { value: "lively", label: t("companion.menu.motionLively") },
    { value: "still", label: t("companion.menu.motionStill") },
  ];

  const rangeOptions: readonly { readonly value: CompanionRoamRange; readonly label: string }[] = [
    { value: "edge-band", label: t("companion.menu.rangeEdgeBand") },
    { value: "free", label: t("companion.menu.rangeFree") },
    { value: "pinned", label: t("companion.menu.rangePinned") },
  ];

  return (
    <div
      className="companion-overlay-stage"
      data-companion-hover={isHoveringActor ? "true" : "false"}
      data-companion-dragging={isDraggingActor ? "true" : "false"}
      data-companion-visible={visible ? "true" : "false"}
      data-companion-theme={theme}
    >
      <canvas
        ref={canvasRef}
        className="companion-overlay-canvas"
        aria-label={t("companion.overlay.canvasAria")}
      />
      {visible && overlayMarkers.length > 0 && (
        <div className="companion-overlay-markers">
          {overlayMarkers.map((marker) => {
            const layout = computeOverlayMarkerLayout(marker, workArea);
            const hasAsk = marker.askCount > 0;
            const hasToolApproval = (marker.approvalCount ?? 0) > 0;
            const hasObjective = marker.hasObjectiveAttention === true
              || (marker.needsAttention && !hasAsk && !hasToolApproval);
            const hasErrorState = marker.hasErrorState === true;
            const markerKey = marker.actorKey ?? marker.commodoreId;
            const isSelected = marker.isSelected === true
              || (selectedCommodoreId !== null
                && marker.commodoreId === selectedCommodoreId
                && (selectedActorKey === markerKey || !marker.connectionId || marker.connectionId === (selectedConnectionId ?? homeConnectionId)));
            // V1: 클릭 직후 채팅이 열린 대상 몽글에서는 중복 호버 이름표 잔류를 억제한다.
            const showNametag = marker.isHovered && !isSelected;
            const isRemoteConnection =
              marker.connectionKind !== undefined && marker.connectionKind !== "home";
            const showRemoteServerSuffix =
              showNametag
              && isRemoteConnection
              && typeof marker.connectionLabel === "string"
              && marker.connectionLabel.length > 0;
            // V1: 비호버 상태에서도 원격/WSL 사령관을 미세 표식으로 구분(우클릭 옵션 토글).
            const showRemoteIndicator =
              isRemoteConnection
              && !showNametag
              && effectivePreferences.remoteIndicatorEnabled;
            // F1: 단체방 오버레이 알림은 기본 무소음이며 taskforceNotifyEnabled가 켜졌을 때만 미세 호흡 배지로 노출.
            const showTaskforceBadge =
              effectivePreferences.taskforceNotifyEnabled
              && marker.hasTaskforceUnread === true;

            const askAriaLabel = isKo
              ? `${marker.name}: 질문 답변 열기`
              : `${marker.name}: Open waiting question`;
            const approvalAriaLabel = isKo
              ? `${marker.name}: 도구 실행 승인 열기`
              : `${marker.name}: Open tool approval`;
            const objectiveAriaLabel = isKo
              ? `${marker.name}: 목표 검토 열기`
              : `${marker.name}: Open objective review`;
            const errorAriaLabel = isKo
              ? `${marker.name}: 오류 원인·재시도 열기`
              : `${marker.name}: Open error details and retry`;
            const taskforceAriaLabel = isKo
              ? `${marker.name}: 단체방 열기`
              : `${marker.name}: Open taskforce`;

            return (
              <div
                key={markerKey}
                className="companion-overlay-marker"
                data-companion-marker={marker.commodoreId}
                data-companion-actor-key={markerKey}
                data-companion-selected={isSelected ? "true" : "false"}
                data-edge-x={layout.edgeX}
                data-edge-y={layout.edgeY}
                data-has-hat={marker.hasHat ? "true" : "false"}
                style={layout.style}
              >
                {showNametag && (
                  <span
                    className="companion-overlay-nametag"
                    data-companion-nametag={marker.commodoreId}
                    aria-hidden="true"
                  >
                    <span className="companion-overlay-nametag-text">{marker.name}</span>
                    {showRemoteServerSuffix && (
                      <span className="companion-overlay-nametag-server">{marker.connectionLabel}</span>
                    )}
                  </span>
                )}
                {(hasAsk || hasToolApproval || hasObjective || hasErrorState || showRemoteIndicator || showTaskforceBadge) && (
                  <span className="companion-overlay-badge-row">
                    {showRemoteIndicator && (
                      <span
                        className="companion-overlay-remote-indicator"
                        data-companion-remote-indicator={marker.connectionKind}
                        title={marker.connectionLabel ?? (marker.connectionKind === "wsl" ? "WSL" : "Remote")}
                        aria-hidden="true"
                      >
                        {marker.connectionKind === "wsl" ? "W" : "R"}
                      </span>
                    )}
                    {showTaskforceBadge && (
                      <button
                        type="button"
                        className="companion-overlay-taskforce-badge companion-overlay-badge-btn"
                        data-companion-taskforce-badge={marker.commodoreId}
                        data-companion-badge-button="taskforce"
                        aria-label={taskforceAriaLabel}
                        title={taskforceAriaLabel}
                        onPointerEnter={handleBadgePointerEnter}
                        onPointerLeave={handleBadgePointerLeave}
                        onPointerDown={(event) => {
                          if (event.button === 0) event.stopPropagation();
                        }}
                        onClick={(event) => handleBadgeClick(event, markerKey, "taskforce")}
                      >
                        •
                      </button>
                    )}
                    {hasAsk && (
                      <button
                        type="button"
                        className="companion-overlay-attention-badge companion-overlay-badge-btn"
                        data-companion-attention-badge={marker.commodoreId}
                        data-companion-badge-button="ask"
                        data-attention-kind="ask"
                        aria-label={askAriaLabel}
                        title={askAriaLabel}
                        onPointerEnter={handleBadgePointerEnter}
                        onPointerLeave={handleBadgePointerLeave}
                        onPointerDown={(event) => {
                          if (event.button === 0) event.stopPropagation();
                        }}
                        onClick={(event) => handleBadgeClick(event, markerKey, "ask")}
                      >
                        ?
                      </button>
                    )}
                    {hasToolApproval && (
                      <button
                        type="button"
                        className="companion-overlay-attention-badge companion-overlay-badge-btn"
                        data-companion-attention-badge={marker.commodoreId}
                        data-companion-tool-approval-badge={marker.commodoreId}
                        data-companion-badge-button="tool-approval"
                        data-attention-kind="tool-approval"
                        aria-label={approvalAriaLabel}
                        title={approvalAriaLabel}
                        onPointerEnter={handleBadgePointerEnter}
                        onPointerLeave={handleBadgePointerLeave}
                        onPointerDown={(event) => {
                          if (event.button === 0) event.stopPropagation();
                        }}
                        onClick={(event) => handleBadgeClick(event, markerKey, "approvals")}
                      >
                        <svg
                          className="companion-overlay-badge-icon"
                          viewBox="0 0 12 12"
                          width="10"
                          height="10"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M6 1.2L2.1 2.8v3.1c0 2.3 1.6 4.2 3.9 4.9 2.3-.7 3.9-2.6 3.9-4.9V2.8L6 1.2Z"
                            stroke="currentColor"
                            strokeWidth="1.35"
                            strokeLinejoin="round"
                          />
                          <path
                            d="M4.3 6.1l1.2 1.2 2.3-2.5"
                            stroke="currentColor"
                            strokeWidth="1.3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    )}
                    {hasObjective && (
                      <button
                        type="button"
                        className="companion-overlay-attention-badge companion-overlay-badge-btn"
                        data-companion-attention-badge={marker.commodoreId}
                        data-companion-badge-button="objective"
                        data-attention-kind="objective"
                        aria-label={objectiveAriaLabel}
                        title={objectiveAriaLabel}
                        onPointerEnter={handleBadgePointerEnter}
                        onPointerLeave={handleBadgePointerLeave}
                        onPointerDown={(event) => {
                          if (event.button === 0) event.stopPropagation();
                        }}
                        onClick={(event) => handleBadgeClick(event, markerKey, "objectives")}
                      >
                        !
                      </button>
                    )}
                    {hasErrorState && (
                      <button
                        type="button"
                        className="companion-overlay-error-badge companion-overlay-badge-btn"
                        data-companion-error-badge={marker.commodoreId}
                        data-companion-badge-button="error"
                        aria-label={errorAriaLabel}
                        title={errorAriaLabel}
                        onPointerEnter={handleBadgePointerEnter}
                        onPointerLeave={handleBadgePointerLeave}
                        onPointerDown={(event) => {
                          if (event.button === 0) event.stopPropagation();
                        }}
                        onClick={(event) => handleBadgeClick(event, markerKey, "chat")}
                      >
                        ×
                      </button>
                    )}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {visible && contextMenu !== null && (
        <>
          <div
            ref={menuRef}
            className="companion-overlay-context-menu"
            role="menu"
            aria-label={t("companion.menu.aria")}
            data-companion-context-menu={contextMenu.target.commodoreId}
            style={{ left: `${contextMenu.leftPx}px`, top: `${contextMenu.topPx}px` }}
          >
            <div className="companion-overlay-menu-header">
              <span className="companion-overlay-menu-actor-name">{contextMenu.target.name}</span>
            </div>
            <button
              type="button"
              role="menuitem"
              className="companion-overlay-menu-item"
              data-companion-menu-action="open-chat"
              onMouseEnter={() => setOpenSubmenu(null)}
              onClick={() => {
                const targetKey = contextMenu.target.actorKey;
                closeContextMenu();
                runtimeRef.current?.selectActorByKey(targetKey, "chat");
              }}
            >
              {t("companion.menu.openChat")}
            </button>
            {callbacks?.onOpenAttentionQueue && (
              <button
                type="button"
                role="menuitem"
                className="companion-overlay-menu-item"
                data-companion-menu-action="open-attention-queue"
                onMouseEnter={() => setOpenSubmenu(null)}
                onClick={() => {
                  closeContextMenu();
                  callbacks.onOpenAttentionQueue?.();
                }}
              >
                <span>{t("companion.menu.openAttentionQueue")}</span>
                <span className="companion-overlay-menu-kbd">{queueShortcutLabel}</span>
              </button>
            )}
            <div className="companion-overlay-menu-sep" role="separator" />
            <button
              ref={motionTriggerRef}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openSubmenu === "motion"}
              className={`companion-overlay-menu-item${openSubmenu === "motion" ? " is-submenu-open" : ""}`}
              data-companion-menu-submenu-trigger="motion"
              onMouseEnter={() => handleSubmenuTriggerMouseEnter("motion")}
              onClick={() => handleSubmenuTriggerClick("motion")}
            >
              <span>{t("companion.menu.motionSubmenu")}</span>
              <span className="companion-overlay-menu-chevron" aria-hidden="true">▸</span>
            </button>
            <button
              ref={layoutTriggerRef}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openSubmenu === "layout"}
              className={`companion-overlay-menu-item${openSubmenu === "layout" ? " is-submenu-open" : ""}`}
              data-companion-menu-submenu-trigger="layout"
              onMouseEnter={() => handleSubmenuTriggerMouseEnter("layout")}
              onClick={() => handleSubmenuTriggerClick("layout")}
            >
              <span>{t("companion.menu.layoutSubmenu")}</span>
              <span className="companion-overlay-menu-chevron" aria-hidden="true">▸</span>
            </button>
            <div className="companion-overlay-menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="companion-overlay-menu-item"
              data-companion-menu-action="step-aside"
              onMouseEnter={() => setOpenSubmenu(null)}
              onClick={() => {
                const { target, clientX, clientY } = contextMenu;
                closeContextMenu();
                runtimeRef.current?.stepAsideActor(target.commodoreId, clientX, clientY, target.connectionId);
              }}
            >
              {t("companion.menu.stepAside")}
            </button>
            {callbacks?.onSnooze && (
              <button
                type="button"
                role="menuitem"
                className="companion-overlay-menu-item"
                data-companion-menu-action="snooze"
                onMouseEnter={() => setOpenSubmenu(null)}
                onClick={() => {
                  closeContextMenu();
                  callbacks.onSnooze?.();
                }}
              >
                {t("companion.menu.snooze")}
              </button>
            )}
          </div>
          {openSubmenu === "motion" && (() => {
            const pos = submenuPos ?? computeSubmenuPosFor(contextMenu, "motion");
            return (
            <div
              ref={submenuRef}
              className="companion-overlay-submenu"
              role="menu"
              aria-label={t("companion.menu.motionSubmenu")}
              data-companion-submenu="motion"
              style={{
                left: `${pos.leftPx}px`,
                top: `${pos.topPx}px`,
              }}
            >
              <div className="companion-overlay-menu-group" data-companion-menu-group="motion">
                <div className="companion-overlay-menu-label-row">
                  <span className="companion-overlay-menu-label">{t("companion.menu.motionSection")}</span>
                  {batteryStillActive && (
                    <span
                      className="companion-overlay-menu-hint"
                      data-companion-battery-hint="true"
                    >
                      {t("companion.menu.batterySaverActive")}
                    </span>
                  )}
                </div>
                <div className="companion-overlay-menu-segmented" role="group" aria-label={t("companion.menu.motionSection")}>
                  {motionOptions.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectivePreferences.motionMode === opt.value}
                      className={`companion-overlay-menu-seg${effectivePreferences.motionMode === opt.value ? " is-active" : ""}`}
                      data-companion-menu-motion={opt.value}
                      onClick={() => applyPreferencesPatch({ motionMode: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.interactionsEnabled}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-interactions"
                onClick={() => applyPreferencesPatch({ interactionsEnabled: !effectivePreferences.interactionsEnabled })}
              >
                <span>{t("companion.menu.interactions")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.interactionsEnabled ? "✓" : ""}
                </span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.commandReactionsEnabled}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-command-reactions"
                onClick={() => applyPreferencesPatch({ commandReactionsEnabled: !effectivePreferences.commandReactionsEnabled })}
              >
                <span>{t("companion.menu.commandReactions")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.commandReactionsEnabled ? "✓" : ""}
                </span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.cursorYieldEnabled}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-cursor-yield"
                onClick={() => applyPreferencesPatch({ cursorYieldEnabled: !effectivePreferences.cursorYieldEnabled })}
              >
                <span>{t("companion.menu.cursorYield")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.cursorYieldEnabled ? "✓" : ""}
                </span>
              </button>
              <div className="companion-overlay-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.stillOnBattery}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-still-on-battery"
                onClick={() => applyPreferencesPatch({ stillOnBattery: !effectivePreferences.stillOnBattery })}
              >
                <span>{t("companion.menu.stillOnBattery")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.stillOnBattery ? "✓" : ""}
                </span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.hideOnFullScreen}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-hide-on-fullscreen"
                onClick={() => applyPreferencesPatch({ hideOnFullScreen: !effectivePreferences.hideOnFullScreen })}
              >
                <span>{t("companion.menu.hideOnFullScreen")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.hideOnFullScreen ? "✓" : ""}
                </span>
              </button>
            </div>
            );
          })()}
          {openSubmenu === "layout" && (() => {
            const pos = submenuPos ?? computeSubmenuPosFor(contextMenu, "layout");
            return (
            <div
              ref={submenuRef}
              className="companion-overlay-submenu"
              role="menu"
              aria-label={t("companion.menu.layoutSubmenu")}
              data-companion-submenu="layout"
              style={{
                left: `${pos.leftPx}px`,
                top: `${pos.topPx}px`,
              }}
            >
              <div className="companion-overlay-menu-group" data-companion-menu-group="range">
                <span className="companion-overlay-menu-label">{t("companion.menu.rangeSection")}</span>
                <div className="companion-overlay-menu-segmented" role="group" aria-label={t("companion.menu.rangeSection")}>
                  {rangeOptions.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectivePreferences.roamRange === opt.value}
                      className={`companion-overlay-menu-seg${effectivePreferences.roamRange === opt.value ? " is-active" : ""}`}
                      data-companion-menu-range={opt.value}
                      onClick={() => applyPreferencesPatch({ roamRange: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={isTargetActorPinned}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="pin-actor"
                onClick={() => {
                  const targetKey = contextMenu.target.actorKey;
                  closeContextMenu();
                  runtimeRef.current?.setActorPinned(targetKey, !isTargetActorPinned);
                }}
              >
                <span>{t("companion.menu.pinActor")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {isTargetActorPinned ? "✓" : ""}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="companion-overlay-menu-item"
                data-companion-menu-action="gather-to-edge"
                onClick={() => {
                  closeContextMenu();
                  if (callbacks?.onGatherToEdge) {
                    callbacks.onGatherToEdge();
                  } else {
                    runtimeRef.current?.gatherToEdge();
                  }
                }}
              >
                {t("companion.menu.gatherToEdge")}
              </button>
              <button
                type="button"
                role="menuitem"
                className="companion-overlay-menu-item"
                data-companion-menu-action="reset-positions"
                onClick={() => {
                  closeContextMenu();
                  if (callbacks?.onResetPositions) {
                    callbacks.onResetPositions();
                  } else {
                    runtimeRef.current?.resetPositions();
                  }
                }}
              >
                {t("companion.menu.resetPositions")}
              </button>
              <div className="companion-overlay-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.bottomSafeMarginEnabled}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-bottom-safe-margin"
                onClick={() => applyPreferencesPatch({ bottomSafeMarginEnabled: !effectivePreferences.bottomSafeMarginEnabled })}
              >
                <span>{t("companion.menu.bottomSafeMargin")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.bottomSafeMarginEnabled ? "✓" : ""}
                </span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.remoteIndicatorEnabled}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-remote-indicator"
                onClick={() => applyPreferencesPatch({ remoteIndicatorEnabled: !effectivePreferences.remoteIndicatorEnabled })}
              >
                <span>{t("companion.menu.remoteIndicator")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.remoteIndicatorEnabled ? "✓" : ""}
                </span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={effectivePreferences.taskforceNotifyEnabled}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-taskforce-notify"
                onClick={() => applyPreferencesPatch({ taskforceNotifyEnabled: !effectivePreferences.taskforceNotifyEnabled })}
              >
                <span>{t("companion.menu.taskforceNotify")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.taskforceNotifyEnabled ? "✓" : ""}
                </span>
              </button>
              {displays && displays.length > 1 && callbacks?.onSelectDisplay && (
                <>
                  <div className="companion-overlay-menu-sep" role="separator" />
                  <div className="companion-overlay-menu-group" data-companion-menu-group="displays">
                    <span className="companion-overlay-menu-label">{t("companion.menu.displaySection")}</span>
                  </div>
                  {displays.map((display) => (
                    <button
                      key={display.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={display.active}
                      className="companion-overlay-menu-item companion-overlay-menu-toggle"
                      data-companion-menu-display={display.id}
                      onClick={() => {
                        closeContextMenu();
                        callbacks.onSelectDisplay?.(display.id);
                      }}
                    >
                      <span className="companion-overlay-menu-display-label">{display.label}</span>
                      <span className="companion-overlay-menu-check" aria-hidden="true">
                        {display.active ? "✓" : ""}
                      </span>
                    </button>
                  ))}
                </>
              )}
            </div>
            );
          })()}
        </>
      )}
    </div>
  );
}

export interface CompanionOverlayMountState {
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly platform?: "darwin" | "win32" | "unknown" | undefined;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  readonly paused?: boolean | undefined;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly selectedCommodoreId: string | null;
  readonly selectedConnectionId?: string | null | undefined;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>> | undefined;
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  readonly batteryStillActive?: boolean | undefined;
  readonly initialSeenTaskforceSeq?: Readonly<Record<string, number>> | undefined;
}

export interface CompanionOverlayMountOptions {
  readonly transport: CompanionHostTransport;
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly onRuntimeReady?: ((runtime: Companion3dRuntimeHandle | null) => void) | undefined;
}

export interface CompanionOverlayMountHandle {
  update(patch: Partial<CompanionOverlayMountState>): void;
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
  markTaskforceSeen(input: CompanionTaskforceSeenInput): void;
  syncExternalPointer(pointer: { readonly x: number; readonly y: number } | null): void;
  gatherToEdge(): void;
  resetPositions(): void;
  getPerfStats(): CompanionRenderPerfStats | null;
  unmount(): void;
}

export function mountCompanionOverlay(
  container: HTMLElement,
  initialState: CompanionOverlayMountState,
  options: CompanionOverlayMountOptions,
): CompanionOverlayMountHandle {
  let state: CompanionOverlayMountState = { ...initialState };
  let unmounted = false;
  let activeSource: CompanionCommodoreSource | null = null;
  let activeRuntime: Companion3dRuntimeHandle | null = null;
  const pendingInvalidations = new Set<CompanionAppearanceInvalidationKind>();
  const pendingTaskforceSeen: CompanionTaskforceSeenInput[] = [];
  let pendingExternalPointer: { readonly value: { readonly x: number; readonly y: number } | null } | null = null;
  const root: Root = createRoot(container);

  const handleSourceReady = (source: CompanionCommodoreSource | null): void => {
    activeSource = source;
    if (source && pendingInvalidations.size > 0) {
      for (const kind of pendingInvalidations) {
        source.invalidateAppearance(kind);
      }
      pendingInvalidations.clear();
    }
    if (source && pendingTaskforceSeen.length > 0) {
      for (const seen of pendingTaskforceSeen) {
        source.markTaskforceSeen(seen);
      }
      pendingTaskforceSeen.length = 0;
    }
  };

  const handleRuntimeReady = (runtime: Companion3dRuntimeHandle | null): void => {
    activeRuntime = runtime;
    if (runtime && pendingExternalPointer !== null) {
      const pending = pendingExternalPointer;
      pendingExternalPointer = null;
      runtime.syncExternalPointer(pending.value);
    }
    options.onRuntimeReady?.(runtime);
  };

  const render = (): void => {
    if (unmounted) return;
    root.render(
      <CompanionOverlayStage
        homeConnectionId={state.homeConnectionId}
        connections={state.connections}
        displays={state.displays}
        platform={state.platform}
        transport={options.transport}
        workArea={state.workArea}
        visible={state.visible}
        paused={state.paused}
        theme={state.theme}
        locale={state.locale}
        selectedCommodoreId={state.selectedCommodoreId}
        selectedConnectionId={state.selectedConnectionId}
        commodoreGifts={state.commodoreGifts}
        actorPositions={state.actorPositions}
        behaviorPreferences={state.behaviorPreferences}
        batteryStillActive={state.batteryStillActive}
        initialSeenTaskforceSeq={state.initialSeenTaskforceSeq}
        callbacks={options.callbacks}
        initialRoamDelayMs={options.initialRoamDelayMs}
        roamConfig={options.roamConfig}
        onSourceReady={handleSourceReady}
        onRuntimeReady={handleRuntimeReady}
      />,
    );
  };

  render();

  return {
    update(patch) {
      if (unmounted) return;
      state = { ...state, ...patch };
      render();
    },
    invalidateAppearance(kind) {
      if (unmounted) return;
      if (activeSource) {
        activeSource.invalidateAppearance(kind);
      } else {
        pendingInvalidations.add(kind);
      }
    },
    markTaskforceSeen(input) {
      if (unmounted) return;
      if (activeSource) {
        activeSource.markTaskforceSeen(input);
      } else {
        pendingTaskforceSeen.push(input);
      }
    },
    syncExternalPointer(pointer) {
      if (unmounted) return;
      if (activeRuntime) {
        // D1(고칠 것 3): macOS 외부 포인터 폴링에서도 배지 버튼 위 호버를 감지해 클릭 통과를 해제한다.
        let overBadge = false;
        if (pointer !== null) {
          const canvasEl = container.querySelector<HTMLCanvasElement>(".companion-overlay-canvas");
          const canvasRect = canvasEl?.getBoundingClientRect();
          if (canvasRect && canvasRect.width > 0 && canvasRect.height > 0 && state.workArea.width > 0 && state.workArea.height > 0) {
            const clientX = canvasRect.left + (pointer.x * canvasRect.width) / state.workArea.width;
            const clientY = canvasRect.top + (pointer.y * canvasRect.height) / state.workArea.height;
            const badgeButtons = container.querySelectorAll<HTMLElement>("[data-companion-badge-button]");
            for (const btn of badgeButtons) {
              const r = btn.getBoundingClientRect();
              if (clientX >= r.left - 3 && clientX <= r.right + 3 && clientY >= r.top - 3 && clientY <= r.bottom + 3) {
                overBadge = true;
                break;
              }
            }
          }
        }
        activeRuntime.setBadgeHovering(overBadge);
        activeRuntime.syncExternalPointer(pointer);
      } else {
        pendingExternalPointer = { value: pointer };
      }
    },
    gatherToEdge() {
      if (unmounted) return;
      activeRuntime?.gatherToEdge();
    },
    resetPositions() {
      if (unmounted) return;
      activeRuntime?.resetPositions();
    },
    getPerfStats() {
      if (typeof window === "undefined") return null;
      return window.__fleetCompanionPerf?.() ?? null;
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      activeSource = null;
      activeRuntime = null;
      pendingInvalidations.clear();
      pendingTaskforceSeen.length = 0;
      pendingExternalPointer = null;
      root.unmount();
    },
  };
}
