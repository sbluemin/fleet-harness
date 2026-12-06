import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  DEFAULT_AVATAR_FUZZ,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import "./companion-overlay.css";
import type { WorldCommodoreGifts } from "../../the-world/shared/world-actor-identity.js";
import type {
  CompanionActorPositionChange,
  CompanionActorSelection,
  CompanionHostTransport,
  CompanionOverlayHostCallbacks,
  CompanionOverlayMarker,
  CompanionRenderPerfStats,
  CompanionSavedActorPosition,
  CompanionWorkArea,
} from "../shared/companion-types.js";
import {
  createCompanion3dRuntime,
  type Companion3dRuntimeHandle,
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

export interface CompanionOverlayMarkerLayout {
  readonly edgeX: "left" | "center" | "right";
  readonly edgeY: "above" | "below";
  readonly style: CSSProperties;
}

/**
 * 화면 가장자리(특히 좌/우/상/하 스냅 상태)에서도 호버 이름표와 `!` 배지가 뷰포트 밖으로 잘리지 않도록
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

export interface CompanionOverlayStageProps {
  readonly homeConnectionId: string | null;
  readonly transport: CompanionHostTransport;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly selectedCommodoreId: string | null;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>> | undefined;
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly onSourceReady?: ((source: CompanionCommodoreSource | null) => void) | undefined;
  readonly onRuntimeReady?: ((runtime: Companion3dRuntimeHandle | null) => void) | undefined;
}

export function CompanionOverlayStage({
  homeConnectionId,
  transport,
  workArea,
  visible,
  theme,
  locale,
  selectedCommodoreId,
  commodoreGifts,
  actorPositions,
  callbacks,
  initialRoamDelayMs,
  roamConfig,
  onSourceReady,
  onRuntimeReady,
}: CompanionOverlayStageProps) {
  const t = getCompanionT(locale);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  const sourceRef = useRef<CompanionCommodoreSource | null>(null);
  const callbacksRef = useRef<CompanionOverlayHostCallbacks | undefined>(callbacks);
  callbacksRef.current = callbacks;
  const onSourceReadyRef = useRef<((source: CompanionCommodoreSource | null) => void) | undefined>(onSourceReady);
  onSourceReadyRef.current = onSourceReady;
  const onRuntimeReadyRef = useRef<((runtime: Companion3dRuntimeHandle | null) => void) | undefined>(onRuntimeReady);
  onRuntimeReadyRef.current = onRuntimeReady;
  const workAreaRef = useRef<CompanionWorkArea>(workArea);
  workAreaRef.current = workArea;

  const initialPropsRef = useRef({
    homeConnectionId,
    transport,
    workArea,
    visible,
    theme,
    locale,
    selectedCommodoreId,
    commodoreGifts,
    actorPositions,
    initialRoamDelayMs,
    roamConfig,
  });

  const [isHoveringActor, setIsHoveringActor] = useState(false);
  const [isDraggingActor, setIsDraggingActor] = useState(false);
  const [overlayMarkers, setOverlayMarkers] = useState<readonly CompanionOverlayMarker[]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const initial = initialPropsRef.current;
    const mergedRoamConfig: CompanionRoamConfig | undefined = initial.actorPositions
      ? { ...initial.roamConfig, initialActorPositions: initial.actorPositions }
      : initial.roamConfig;
    const runtime = createCompanion3dRuntime({
      canvas,
      workArea: initial.workArea,
      theme: initial.theme,
      visible: initial.visible,
      fuzz: DEFAULT_AVATAR_FUZZ,
      initialRoamDelayMs: initial.initialRoamDelayMs,
      roamConfig: mergedRoamConfig,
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
      transport: initial.transport,
      locale: initial.locale,
      visible: initial.visible,
      commodoreGifts: initial.commodoreGifts,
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
      runtime.setSelectedCommodore(initial.selectedCommodoreId);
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
      runtime.handleContextMenu(...localPoint(event));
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
  }, [homeConnectionId]);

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
    runtimeRef.current?.setSelectedCommodore(selectedCommodoreId);
  }, [selectedCommodoreId]);

  useEffect(() => {
    sourceRef.current?.setCommodoreGifts(commodoreGifts);
  }, [commodoreGifts]);

  useEffect(() => {
    if (actorPositions !== undefined) {
      runtimeRef.current?.setSavedActorPositions(actorPositions);
    }
  }, [actorPositions]);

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
            const attentionKind = marker.attentionKind
              ?? (marker.needsAttention ? (marker.askCount > 0 ? "ask" : "objective") : null);
            const badgeSymbol = attentionKind === "ask" ? "?" : "!";
            const isKo = resolveCompanionLocale(locale) === "ko";
            const badgeAriaLabel = attentionKind === "ask"
              ? (isKo ? `${marker.name}: 질문 답변 대기` : `${marker.name}: Question waiting for reply`)
              : attentionKind === "objective"
                ? (isKo ? `${marker.name}: 목표 확인 대기` : `${marker.name}: Objective awaiting review`)
                : undefined;
            return (
              <div
                key={marker.commodoreId}
                className="companion-overlay-marker"
                data-companion-marker={marker.commodoreId}
                data-edge-x={layout.edgeX}
                data-edge-y={layout.edgeY}
                style={layout.style}
              >
                {marker.isHovered && (
                  <span
                    className="companion-overlay-nametag"
                    data-companion-nametag={marker.commodoreId}
                    aria-hidden="true"
                  >
                    {marker.name}
                  </span>
                )}
                {attentionKind !== null && (
                  <span
                    className="companion-overlay-attention-badge"
                    data-companion-attention-badge={marker.commodoreId}
                    data-attention-kind={attentionKind}
                    role="img"
                    aria-label={badgeAriaLabel}
                  >
                    {badgeSymbol}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface CompanionOverlayMountState {
  readonly homeConnectionId: string | null;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly selectedCommodoreId: string | null;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>> | undefined;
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
        transport={options.transport}
        workArea={state.workArea}
        visible={state.visible}
        theme={state.theme}
        locale={state.locale}
        selectedCommodoreId={state.selectedCommodoreId}
        commodoreGifts={state.commodoreGifts}
        actorPositions={state.actorPositions}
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
        activeRuntime.syncExternalPointer(pointer);
      } else {
        pendingExternalPointer = { value: pointer };
      }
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
