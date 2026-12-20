import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  DEFAULT_AVATAR_FUZZ,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import "./companion-overlay.css";
import { useRoundtables } from "./companion-roundtables.js";
import type { WorldCommodoreGifts } from "../../the-world/shared/world-actor-identity.js";
import {
  COMPANION_ADMIRAL_ACTOR_ID,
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
  type CompanionWorkArea,
} from "../shared/companion-types.js";
import {
  createCompanion3dRuntime,
  type Companion3dRuntimeHandle,
  type CompanionActorProjection,
  type CompanionPickedActorTarget,
} from "./companion-3d-runtime.js";
import type { CompanionRoamConfig } from "./companion-roam-simulation.js";
import {
  createCompanionCommodoreSource,
  type CompanionCommodoreSource,
} from "./companion-commodore-source.js";
import { getCompanionT, resolveCompanionLocale } from "./i18n.js";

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
const CONTEXT_MENU_ESTIMATED_HEIGHT_PX = 280;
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

interface NametagObstacleRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface ProjectedFaceBox extends NametagObstacleRect {
  readonly actorKey?: string | undefined;
  readonly centerX: number;
  readonly centerY: number;
}

// 이름표만 이동한다. 배지와 얼굴은 원래 좌표와 클릭 영역을 유지한다.
function placeNametags(layer: HTMLElement, faces: readonly CompanionActorProjection[], area: CompanionWorkArea): void {
  const tags = Array.from(layer.querySelectorAll<HTMLElement>("[data-companion-nametag]"));
  if (tags.length === 0) return;
  const bounds = layer.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;

  const sx = bounds.width / area.width;
  const sy = bounds.height / area.height;
  const faceBoxes: ProjectedFaceBox[] = faces.map(({ actorKey, hitX, hitY, hitRadius }) => ({
    actorKey,
    left: bounds.left + (hitX - hitRadius) * sx,
    right: bounds.left + (hitX + hitRadius) * sx,
    top: bounds.top + (hitY - hitRadius) * sy,
    bottom: bounds.top + (hitY + hitRadius) * sy,
    centerX: bounds.left + hitX * sx,
    centerY: bounds.top + hitY * sy,
  }));
  const faceByKey = new Map<string, ProjectedFaceBox>();
  for (const box of faceBoxes) {
    if (box.actorKey) faceByKey.set(box.actorKey, box);
  }

  const blocked: NametagObstacleRect[] = [...faceBoxes];
  for (const row of layer.querySelectorAll(".companion-overlay-badge-row")) {
    blocked.push(row.getBoundingClientRect());
  }

  // 호버 이름표를 먼저 배치해 요청 동작·질문 정보가 주변 상시 이름표에 밀리지 않게 하고,
  // 나머지 상시 이름표는 좌표 순으로 안정적으로 배치한다.
  tags.sort((a, b) => {
    const aHover = a.dataset.nametagMode === "hover" ? 0 : 1;
    const bHover = b.dataset.nametagMode === "hover" ? 0 : 1;
    if (aHover !== bHover) return aHover - bHover;
    const aKey = a.parentElement?.dataset.companionActorKey ?? "";
    const bKey = b.parentElement?.dataset.companionActorKey ?? "";
    const aFace = faceByKey.get(aKey);
    const bFace = faceByKey.get(bKey);
    if (aFace && bFace) {
      if (Math.abs(aFace.centerY - bFace.centerY) > 1) return aFace.centerY - bFace.centerY;
      if (Math.abs(aFace.centerX - bFace.centerX) > 1) return aFace.centerX - bFace.centerX;
    }
    return aKey.localeCompare(bKey);
  });

  for (const tag of tags) {
    const actorKey = tag.parentElement?.dataset.companionActorKey;
    const ownerFace = actorKey ? faceByKey.get(actorKey) : undefined;
    const count = tag.querySelector<HTMLElement>("[data-ask-count]");
    const name = tag.querySelector<HTMLElement>(".companion-overlay-nametag-text");
    if (count && name) {
      count.hidden = false;
      // 이름과 서버 표시를 줄여 가며 질문 수를 넣지 않는다.
      count.hidden = name.scrollWidth > name.clientWidth || tag.scrollWidth > tag.clientWidth;
    }
    let placed = positionNametag(tag, bounds, layer, blocked, faceBoxes, ownerFace);
    if (count && !count.hidden && !placed) {
      count.hidden = true;
      placed = positionNametag(tag, bounds, layer, blocked, faceBoxes, ownerFace);
    }
    if (placed) {
      blocked.push(placed);
    }
  }
}

function positionNametag(
  tag: HTMLElement,
  bounds: DOMRect,
  layer: HTMLElement,
  blocked: readonly NametagObstacleRect[],
  faceBoxes: readonly ProjectedFaceBox[],
  ownerFace: ProjectedFaceBox | undefined,
): NametagObstacleRect | null {
  tag.style.translate = "";
  tag.style.visibility = "";
  const rect = tag.getBoundingClientRect();
  const scale = layer.clientWidth > 0 ? bounds.width / layer.clientWidth : 1;
  const gap = 3 * scale;
  const margin = OVERLAY_MARKER_EDGE_MARGIN_PX * scale;
  const x0 = rect.left;
  const y0 = rect.top;
  const clampX = (x: number) => Math.max(bounds.left + margin, Math.min(x, bounds.right - margin - rect.width));
  const clampY = (y: number) => Math.max(bounds.top + margin, Math.min(y, bounds.bottom - margin - rect.height));
  const otherFaces = ownerFace ? faceBoxes.filter((f) => f !== ownerFace) : [];

  // 각 장애물 위·아래와 본인 몽글 주변에서 가장 가까운 가로 빈틈을 찾는다.
  const ys = [
    clampY(y0),
    ...(ownerFace
      ? [
          ownerFace.top - gap - rect.height,
          ownerFace.bottom + gap,
          clampY(ownerFace.centerY - rect.height / 2),
        ]
      : []),
    ...blocked.flatMap((b) => [b.top - gap - rect.height, b.bottom + gap]),
  ];
  let best = Infinity;
  let bestLeft = x0;
  let bestTop = y0;
  let dx = 0;
  let dy = 0;
  for (const y of ys) {
    if (clampY(y) !== y) continue;
    const row = blocked.filter((b) => y < b.bottom + gap && y + rect.height > b.top - gap);
    const xs = [
      clampX(x0),
      ...(ownerFace
        ? [
            clampX(ownerFace.centerX - rect.width / 2),
            clampX(ownerFace.left),
            clampX(ownerFace.right - rect.width),
          ]
        : []),
      ...row.flatMap((b) => [b.left - gap - rect.width, b.right + gap]),
    ];
    for (const x of xs) {
      if (clampX(x) !== x) continue;
      if (row.some((b) => x < b.right + gap && x + rect.width > b.left - gap)) continue;
      let score = Math.hypot(x - x0, y - y0);
      if (ownerFace) {
        const cx = x + rect.width / 2;
        const cy = y + rect.height / 2;
        const distOwn = Math.hypot(cx - ownerFace.centerX, cy - ownerFace.centerY);
        score += distOwn * 0.25;
        if (otherFaces.length > 0) {
          let minDistOther = Infinity;
          for (const other of otherFaces) {
            const d = Math.hypot(cx - other.centerX, cy - other.centerY);
            if (d < minDistOther) minDistOther = d;
          }
          // 이웃 몽글 쪽으로 더 가까워지는 후보는 강하게 감점해 소속 구분을 유지한다.
          if (distOwn >= minDistOther) {
            score += 10_000 + (distOwn - minDistOther) * 4;
          }
        }
      }
      if (score >= best) continue;
      best = score;
      bestLeft = x;
      bestTop = y;
      dx = (x - x0) / scale;
      dy = (y - y0) / scale;
    }
  }
  if (!Number.isFinite(best)) {
    tag.style.visibility = "hidden";
    return null;
  }
  tag.style.translate = `${dx}px ${dy}px`;
  tag.style.visibility = "";
  return {
    left: bestLeft,
    right: bestLeft + rect.width,
    top: bestTop,
    bottom: bestTop + rect.height,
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
  callbacks,
  initialRoamDelayMs,
  roamConfig,
  onSourceReady,
  onRuntimeReady,
}: CompanionOverlayStageProps) {
  const t = getCompanionT(locale);
  const tables = useRoundtables(workArea, callbacks, transport);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const motionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const layoutTriggerRef = useRef<HTMLButtonElement | null>(null);
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  const sourceRef = useRef<CompanionCommodoreSource | null>(null);
  const setTableHover = useCallback((active: boolean) => runtimeRef.current?.setBadgeHovering(active), []);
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
  const hideAdmiral = effectivePreferences.hideAdmiral === true;
  const hideAdmiralRef = useRef(hideAdmiral);
  useLayoutEffect(() => {
    if (hideAdmiralRef.current === hideAdmiral) return;
    hideAdmiralRef.current = hideAdmiral;
    const actors = sourceRef.current?.getActors() ?? [];
    runtimeRef.current?.syncActors(hideAdmiral ? actors.filter(actor => actor.actorKind !== "admiral") : actors);
  }, [hideAdmiral]);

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
    initialRoamDelayMs,
    roamConfig,
  });

  const [isHoveringActor, setIsHoveringActor] = useState(false);
  const [isDraggingActor, setIsDraggingActor] = useState(false);
  const [overlayMarkers, setOverlayMarkers] = useState<readonly CompanionOverlayMarker[]>([]);
  const [waiting, setWaiting] = useState(new Map<string, ReturnType<CompanionCommodoreSource["getWaitingActions"]>>());
  const waitingBounds = useRef<{ key: string; left: number; right: number; top: number; bottom: number } | null>(null);
  const markerLayerRef = useRef<HTMLDivElement | null>(null);
  const facesRef = useRef<readonly CompanionActorProjection[]>([]);
  useLayoutEffect(() => {
    waitingBounds.current = null;
    const layer = markerLayerRef.current;
    if (!layer) return;
    placeNametags(layer, facesRef.current, workArea);
    const tag = layer.querySelector<HTMLElement>("[data-waiting]");
    const key = tag?.parentElement?.dataset.companionActorKey;
    if (!tag || !key || tag.style.visibility === "hidden") return;
    const area = layer.getBoundingClientRect();
    const label = tag.getBoundingClientRect();
    if (area.width && area.height) waitingBounds.current = {
      key,
      left: (label.left - area.left) * workArea.width / area.width,
      right: (label.right - area.left) * workArea.width / area.width,
      top: (label.top - area.top) * workArea.height / area.height,
      bottom: (label.bottom - area.top) * workArea.height / area.height,
    };
  }, [overlayMarkers, waiting, workArea, selectedCommodoreId, selectedConnectionId, visible, effectivePreferences.alwaysShowNametag]);

  const [contextMenu, setContextMenu] = useState<OverlayContextMenuState | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<"motion" | "layout" | null>(null);
  const [submenuPos, setSubmenuPos] = useState<{ readonly leftPx: number; readonly topPx: number } | null>(null);

  const [opensLeft, setOpensLeft] = useState(false);
  const lastMenuPoint = useRef<{ x: number; y: number } | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const cancelMenuHover = (): void => {
    window.clearTimeout(hoverTimer.current);
    lastMenuPoint.current = null;
  };
  useLayoutEffect(() => () => window.clearTimeout(hoverTimer.current), [contextMenu, openSubmenu]);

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

  const handleMenuMove = (event: React.MouseEvent<HTMLDivElement>): void => {
    const previous = lastMenuPoint.current;
    const { clientX: x, clientY: y } = event;
    lastMenuPoint.current = { x, y };
    window.clearTimeout(hoverTimer.current);
    const row = event.target instanceof Element ? event.target.closest("button") : null;
    if (!row) return;
    const kind = row === motionTriggerRef.current ? "motion" : row === layoutTriggerRef.current ? "layout" : null;
    if (openSubmenu === kind) return;

    const activate = (): void => {
      if (kind === null) {
        setOpenSubmenu(null);
      } else {
        submenuHoverOpenedRef.current = { kind, at: performance.now() };
        openSubmenuFor(kind);
      }
    };
    // 실제 하위 메뉴의 가까운 변을 향하는 동안만 이웃 행 호버를 유예한다.
    if (previous && submenuRef.current) {
      const rect = submenuRef.current.getBoundingClientRect();
      const edge = opensLeft ? rect.right : rect.left;
      const fraction = (x - previous.x) / (edge - previous.x);
      const projectedY = previous.y + (y - previous.y) / fraction;
      if (fraction > 0 && fraction <= 1 && projectedY >= rect.top - 6 && projectedY <= rect.bottom + 6) {
        hoverTimer.current = window.setTimeout(activate, 300);
        return;
      }
    }
    activate();
  };

  const handleSubmenuTriggerClick = (kind: "motion" | "layout"): void => {
    cancelMenuHover();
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
    setOpensLeft(nextPos.leftPx < contextMenu.leftPx);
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
    setOpensLeft(computeSubmenuPosFor(contextMenu, "motion").leftPx < contextMenu.leftPx);
    if (Math.abs(nextPos.leftPx - contextMenu.leftPx) >= 1 || Math.abs(nextPos.topPx - contextMenu.topPx) >= 1) {
      setContextMenu((prev) => (prev ? { ...prev, leftPx: nextPos.leftPx, topPx: nextPos.topPx } : null));
    }
  }, [contextMenu, locale, workArea.width, workArea.height, tables.rooms.length]);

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
      retainHover(key, x, y, face) {
        const label = waitingBounds.current;
        if (!label || label.key !== key) return false;
        // 이름표와 얼굴 사이의 이동 경로만 유지한다. 빈 곳의 클릭 대상은 바꾸지 않는다.
        const gap = (at: number) => Math.max(label.top - at, at - label.bottom, 0);
        const progress = 1 - Math.min(1, Math.max(0, gap(y) - face.hitRadius) / Math.max(1, gap(face.hitY)));
        const left = face.hitX + (label.left - face.hitX) * progress;
        const right = face.hitX + (label.right - face.hitX) * progress;
        return x >= left - face.hitRadius && x <= right + face.hitRadius
          && y >= Math.min(face.hitY - face.hitRadius, label.top - 3)
          && y <= Math.max(face.hitY + face.hitRadius, label.bottom + 3);
      },
      onOverlayMarkersChange(markers, faces) {
        facesRef.current = faces;
        setOverlayMarkers(markers);
      },
      callbacks: {
        onPointerPassthroughChange(passthrough) {
          setIsHoveringActor(!passthrough);
          callbacksRef.current?.onPointerPassthroughChange?.(passthrough);
        },
        onSelectCommodore(selection: CompanionActorSelection) {
          const actions = sourceRef.current?.getWaitingActions(selection.connectionId, selection.commodoreId) ?? [];
          const action = selection.openMode
            ? actions.find(item => item.mode === selection.openMode)
            : actions.find(item => item.impact) ?? (actions.length === 1 ? actions[0] : undefined);
          callbacksRef.current?.onSelectCommodore?.(action?.id
            ? { ...selection, openMode: action.mode, openAsk: action.mode === "ask", targetId: action.id }
            : selection);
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
      onRoomsChanged: tables.setRooms,
      onActorsChanged(actors) {
        const commodores = actors.filter(actor => actor.actorKind !== "admiral");
        tables.setActors(commodores);
        runtime.syncActors(hideAdmiralRef.current ? commodores : actors);
        const next = new Map<string, ReturnType<CompanionCommodoreSource["getWaitingActions"]>>();
        for (const actor of commodores) {
          if (actor.askCount || actor.hasObjectiveAttention) {
            next.set(buildCompanionActorKey(actor.connectionId, actor.commodoreId), source.getWaitingActions(actor.connectionId, actor.commodoreId));
          }
        }
        setWaiting(next);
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
        cb?.onOpenConsole
        || cb?.onSnooze
        || cb?.onGatherToEdge
        || cb?.onResetPositions
        || cb?.onPreferencesChange,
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
  const selectedActorKey = selectedCommodoreId
    ? buildCompanionActorKey(selectedConnectionId ?? homeConnectionId ?? "", selectedCommodoreId)
    : null;

  const isAdmiral = contextMenu?.target.commodoreId === COMPANION_ADMIRAL_ACTOR_ID;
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
      {visible && tables.render(locale, setTableHover)}
      {visible && overlayMarkers.length > 0 && (
        <div ref={markerLayerRef} className="companion-overlay-markers">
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
            // V1: 클릭 직후 채팅이 열린 대상 몽글에서는 중복 이름표 잔류를 억제한다.
            const actions = waiting.get(markerKey);
            const hasActions = !!actions?.length;
            const showHoverDetails = marker.isHovered && !isSelected;
            const showAlwaysNametag = effectivePreferences.alwaysShowNametag && !isSelected;
            const showNametag = showHoverDetails || showAlwaysNametag;
            const isRemoteConnection =
              marker.connectionKind !== undefined && marker.connectionKind !== "home";
            const showRemoteServerSuffix =
              showHoverDetails
              && isRemoteConnection
              && typeof marker.connectionLabel === "string"
              && marker.connectionLabel.length > 0;
            // V1: 비호버 상태에서도 원격/WSL 사령관을 미세 표식으로 구분(우클릭 옵션 토글).
            const showRemoteIndicator =
              isRemoteConnection
              && !showHoverDetails
              && effectivePreferences.remoteIndicatorEnabled;

            const askCountLabel = isKo ? `질문 ${marker.askCount}건` : `${marker.askCount} ${marker.askCount === 1 ? "question" : "questions"}`;
            const askAriaLabel = isKo
              ? `${marker.name}: ${askCountLabel} 답변 열기`
              : `${marker.name}: Open ${askCountLabel}`;
            const approvalAriaLabel = isKo
              ? `${marker.name}: 도구 실행 승인 열기`
              : `${marker.name}: Open tool approval`;
            const objectiveAriaLabel = isKo
              ? `${marker.name}: 목표 검토 열기`
              : `${marker.name}: Open objective review`;
            const errorAriaLabel = isKo
              ? `${marker.name}: 오류 원인·재시도 열기`
              : `${marker.name}: Open error details and retry`;

            return (
              <div
                key={markerKey}
                className="companion-overlay-marker"
                data-companion-marker={marker.commodoreId}
                data-companion-actor-key={markerKey}
                data-companion-hovered={showHoverDetails ? "true" : "false"}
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
                    data-nametag-mode={showHoverDetails ? "hover" : "always"}
                    aria-hidden={showHoverDetails && hasActions ? undefined : true}
                    data-waiting={(showHoverDetails && hasActions) || undefined}
                  >
                    <span className="companion-overlay-nametag-text">{marker.name}</span>
                    {showRemoteServerSuffix && (
                      <span className="companion-overlay-nametag-server">{marker.connectionLabel}</span>
                    )}
                    {showHoverDetails && hasAsk && !hasActions && <span data-ask-count="">{askCountLabel}</span>}
                    {showHoverDetails && actions?.map(action => (
                      <button
                        type="button"
                        className="companion-overlay-waiting"
                        key={action.mode}
                        data-companion-badge-button={action.mode === "ask" ? "waiting-ask" : "waiting-review"}
                        title={action.label}
                        onPointerEnter={handleBadgePointerEnter}
                        onPointerLeave={handleBadgePointerLeave}
                        onPointerDown={event => event.stopPropagation()}
                        onClick={event => handleBadgeClick(event, markerKey, action.mode)}
                      >
                        <b>{action.mode === "ask" ? "?" : "!"}</b>
                        <span>{action.label}</span>
                        {action.impact && <strong>{action.impact}</strong>}
                      </button>
                    ))}
                  </span>
                )}
                {(hasAsk || hasToolApproval || hasObjective || hasErrorState || showRemoteIndicator) && (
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
            onMouseMove={handleMenuMove}
            onMouseLeave={cancelMenuHover}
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
              data-companion-menu-action="step-aside"
              onClick={() => {
                const { target, clientX, clientY } = contextMenu;
                closeContextMenu();
                runtimeRef.current?.stepAsideActor(target.commodoreId, clientX, clientY, target.connectionId);
              }}
            >
              {t("companion.menu.stepAside")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="companion-overlay-menu-item"
              data-companion-menu-action="gather-to-edge"
              onClick={() => {
                closeContextMenu();
                if (effectivePreferences.roamRange !== "edge-band") {
                  applyPreferencesPatch({ roamRange: "edge-band" });
                }
                if (callbacks?.onGatherToEdge) {
                  callbacks.onGatherToEdge();
                } else {
                  runtimeRef.current?.gatherToEdge();
                }
              }}
            >
              {t("companion.menu.gatherToEdge")}
            </button>
            <div className="companion-overlay-menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="companion-overlay-menu-item"
              data-companion-menu-action="open-chat"
              onClick={() => {
                const targetKey = contextMenu.target.actorKey;
                closeContextMenu();
                runtimeRef.current?.selectActorByKey(targetKey, "chat");
              }}
            >
              {t("companion.menu.openChat")}
            </button>
            {callbacks?.onOpenConsole && (
              <button
                type="button"
                role="menuitem"
                className="companion-overlay-menu-item"
                data-companion-menu-action="open-console"
                onClick={() => {
                  const { connectionId, commodoreId } = contextMenu.target;
                  closeContextMenu();
                  if (isAdmiral) callbacks.onOpenConsole?.(connectionId, commodoreId, true);
                  else callbacks.onOpenConsole?.(connectionId, commodoreId);
                }}
              >
                {t("companion.menu.openConsole")}
              </button>
            )}
            {!isAdmiral && tables.menu(contextMenu.target, locale)}
            {(isAdmiral || hideAdmiral) && (
              <button
                type="button"
                role="menuitem"
                className="companion-overlay-menu-item"
                data-companion-menu-action={hideAdmiral ? "show-admiral" : "hide-admiral"}
                onClick={() => {
                  closeContextMenu();
                  applyPreferencesPatch({ hideAdmiral: !hideAdmiral });
                }}
              >
                {t(hideAdmiral ? "companion.menu.showAdmiral" : "companion.menu.hideAdmiral")}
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
              onClick={() => handleSubmenuTriggerClick("motion")}
            >
              <span>{t("companion.menu.motionSubmenu")}</span>
              <span className="companion-overlay-menu-chevron" aria-hidden="true">{opensLeft ? "◂" : "▸"}</span>
            </button>
            <button
              ref={layoutTriggerRef}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openSubmenu === "layout"}
              className={`companion-overlay-menu-item${openSubmenu === "layout" ? " is-submenu-open" : ""}`}
              data-companion-menu-submenu-trigger="layout"
              onClick={() => handleSubmenuTriggerClick("layout")}
            >
              <span>{t("companion.menu.layoutSubmenu")}</span>
              <span className="companion-overlay-menu-chevron" aria-hidden="true">{opensLeft ? "◂" : "▸"}</span>
            </button>
            {callbacks?.onSnooze && (
              <>
                <div className="companion-overlay-menu-sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="companion-overlay-menu-item"
                  data-companion-menu-action="snooze"
                  onClick={() => {
                    closeContextMenu();
                    callbacks.onSnooze?.();
                  }}
                >
                  {t("companion.menu.snooze")}
                </button>
              </>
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
                <span>{isAdmiral
                  ? t(isTargetActorPinned ? "companion.menu.unpinAdmiral" : "companion.menu.pinAdmiral")
                  : t("companion.menu.pinActor")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {isTargetActorPinned ? "✓" : ""}
                </span>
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
                aria-checked={effectivePreferences.alwaysShowNametag}
                className="companion-overlay-menu-item companion-overlay-menu-toggle"
                data-companion-menu-action="toggle-always-show-nametag"
                onClick={() => applyPreferencesPatch({ alwaysShowNametag: !effectivePreferences.alwaysShowNametag })}
              >
                <span>{t("companion.menu.alwaysShowNametag")}</span>
                <span className="companion-overlay-menu-check" aria-hidden="true">
                  {effectivePreferences.alwaysShowNametag ? "✓" : ""}
                </span>
              </button>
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
  syncExternalPointer(pointer: { readonly x: number; readonly y: number } | null): void;
  gatherToEdge(): void;
  resetPositions(): void;
  getSummonAdmiral(waitForSettings?: boolean): ReturnType<CompanionCommodoreSource["getSummonAdmiral"]>;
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
            const badgeButtons = container.querySelectorAll<HTMLElement>("[data-companion-badge-button], [data-companion-room]");
            for (const btn of badgeButtons) {
              const r = btn.getBoundingClientRect();
              if (btn.dataset.moving === "true" || (clientX >= r.left - 3 && clientX <= r.right + 3 && clientY >= r.top - 3 && clientY <= r.bottom + 3)) {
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
    getSummonAdmiral(waitForSettings) {
      return activeSource?.getSummonAdmiral(waitForSettings);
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
      pendingExternalPointer = null;
      root.unmount();
    },
  };
}
