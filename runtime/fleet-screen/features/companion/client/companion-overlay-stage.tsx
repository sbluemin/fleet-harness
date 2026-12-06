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
  CompanionAttentionKind,
  CompanionConnectionDescriptor,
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
const CONTEXT_MENU_ESTIMATED_WIDTH_PX = 168;
const CONTEXT_MENU_ESTIMATED_HEIGHT_PX = 152;
const CONTEXT_MENU_EDGE_MARGIN_PX = 10;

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
  readonly leftPx: number;
  readonly topPx: number;
}

export interface CompanionOverlayStageProps {
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly transport: CompanionHostTransport;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly selectedCommodoreId: string | null;
  readonly selectedConnectionId?: string | null | undefined;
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
  connections,
  transport,
  workArea,
  visible,
  theme,
  locale,
  selectedCommodoreId,
  selectedConnectionId,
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
  const menuRef = useRef<HTMLDivElement | null>(null);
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
    connections,
    transport,
    workArea,
    visible,
    theme,
    locale,
    selectedCommodoreId,
    selectedConnectionId,
    commodoreGifts,
    actorPositions,
    initialRoamDelayMs,
    roamConfig,
  });

  const [isHoveringActor, setIsHoveringActor] = useState(false);
  const [isDraggingActor, setIsDraggingActor] = useState(false);
  const [overlayMarkers, setOverlayMarkers] = useState<readonly CompanionOverlayMarker[]>([]);
  const [contextMenu, setContextMenu] = useState<OverlayContextMenuState | null>(null);

  const closeContextMenu = (): void => {
    setContextMenu(null);
  };

  useEffect(() => {
    runtimeRef.current?.setInteractionLocked(contextMenu !== null);
  }, [contextMenu]);

  useEffect(() => {
    if (!visible && contextMenu !== null) {
      setContextMenu(null);
    }
  }, [visible, contextMenu]);

  useEffect(() => {
    if (contextMenu === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        setContextMenu(null);
      }
    };
    const onPointerDownOutside = (event: PointerEvent): void => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      setContextMenu(null);
    };
    const onWindowBlurClose = (): void => {
      setContextMenu(null);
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
      connections: initial.connections,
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
      const hasMenuCallbacks = Boolean(cb?.onSnooze || cb?.onGatherToEdge || cb?.onResetPositions);
      if (!hasMenuCallbacks) {
        runtime.handleContextMenu(localX, localY);
        return;
      }
      const picked = runtime.pickActorTargetAt(localX, localY);
      if (!picked) {
        setContextMenu(null);
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(1, rect.width || workAreaRef.current.width);
      const cssH = Math.max(1, rect.height || workAreaRef.current.height);
      const rawLeft = event.clientX - rect.left;
      const rawTop = event.clientY - rect.top;
      const leftPx = Math.max(
        CONTEXT_MENU_EDGE_MARGIN_PX,
        Math.min(cssW - CONTEXT_MENU_ESTIMATED_WIDTH_PX - CONTEXT_MENU_EDGE_MARGIN_PX, rawLeft),
      );
      const topPx = Math.max(
        CONTEXT_MENU_EDGE_MARGIN_PX,
        Math.min(cssH - CONTEXT_MENU_ESTIMATED_HEIGHT_PX - CONTEXT_MENU_EDGE_MARGIN_PX, rawTop),
      );
      setContextMenu({
        target: picked,
        clientX: localX,
        clientY: localY,
        leftPx,
        topPx,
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

  const isKo = resolveCompanionLocale(locale) === "ko";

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
            const hasSecondary = marker.hasObjectiveAttention === true || (marker.approvalCount ?? 0) > 0;
            const attentionKind: CompanionAttentionKind | null = marker.attentionKind
              ?? (marker.needsAttention
                ? marker.askCount > 0 && hasSecondary
                  ? "both"
                  : marker.askCount > 0
                    ? "ask"
                    : "objective"
                : null);
            const hasErrorState = marker.hasErrorState === true;
            const badgeAriaLabel = attentionKind === "both"
              ? (isKo ? `${marker.name}: 질문 및 승인 확인 대기` : `${marker.name}: Question and approval waiting`)
              : attentionKind === "ask"
                ? (isKo ? `${marker.name}: 질문 답변 대기` : `${marker.name}: Question waiting for reply`)
                : attentionKind === "objective"
                  ? (isKo ? `${marker.name}: 목표·승인 확인 대기` : `${marker.name}: Objective or approval awaiting review`)
                  : undefined;
            const errorAriaLabel = hasErrorState
              ? (isKo ? `${marker.name}: 오류 또는 재시도 대기` : `${marker.name}: Error or retrying`)
              : undefined;
            const showRemoteServerSuffix =
              marker.isHovered
              && marker.connectionKind !== undefined
              && marker.connectionKind !== "home"
              && typeof marker.connectionLabel === "string"
              && marker.connectionLabel.length > 0;
            const markerKey = marker.actorKey ?? marker.commodoreId;

            return (
              <div
                key={markerKey}
                className="companion-overlay-marker"
                data-companion-marker={marker.commodoreId}
                data-companion-actor-key={markerKey}
                data-edge-x={layout.edgeX}
                data-edge-y={layout.edgeY}
                data-has-hat={marker.hasHat ? "true" : "false"}
                style={layout.style}
              >
                {marker.isHovered && (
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
                {(attentionKind !== null || hasErrorState) && (
                  <span className="companion-overlay-badge-row">
                    {attentionKind === "both" ? (
                      <span
                        className="companion-overlay-attention-compound"
                        data-companion-attention-badge={marker.commodoreId}
                        data-attention-kind="both"
                        role="img"
                        aria-label={badgeAriaLabel}
                      >
                        <span
                          className="companion-overlay-attention-badge"
                          data-attention-kind="ask"
                          aria-hidden="true"
                        >
                          ?
                        </span>
                        <span
                          className="companion-overlay-attention-badge"
                          data-attention-kind="objective"
                          aria-hidden="true"
                        >
                          !
                        </span>
                      </span>
                    ) : attentionKind !== null ? (
                      <span
                        className="companion-overlay-attention-badge"
                        data-companion-attention-badge={marker.commodoreId}
                        data-attention-kind={attentionKind}
                        role="img"
                        aria-label={badgeAriaLabel}
                      >
                        {attentionKind === "ask" ? "?" : "!"}
                      </span>
                    ) : null}
                    {hasErrorState && (
                      <span
                        className="companion-overlay-error-badge"
                        data-companion-error-badge={marker.commodoreId}
                        role="img"
                        aria-label={errorAriaLabel}
                      >
                        !
                      </span>
                    )}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {visible && contextMenu !== null && (
        <div
          ref={menuRef}
          className="companion-overlay-context-menu"
          role="menu"
          aria-label={t("companion.menu.aria")}
          data-companion-context-menu={contextMenu.target.commodoreId}
          style={{ left: `${contextMenu.leftPx}px`, top: `${contextMenu.topPx}px` }}
        >
          {callbacks?.onSnooze && (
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
          )}
          <button
            type="button"
            role="menuitem"
            className="companion-overlay-menu-item"
            data-companion-menu-action="gather-to-edge"
            onClick={() => {
              closeContextMenu();
              runtimeRef.current?.gatherToEdge();
              callbacks?.onGatherToEdge?.();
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
              runtimeRef.current?.resetPositions();
              callbacks?.onResetPositions?.();
            }}
          >
            {t("companion.menu.resetPositions")}
          </button>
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
        </div>
      )}
    </div>
  );
}

export interface CompanionOverlayMountState {
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly selectedCommodoreId: string | null;
  readonly selectedConnectionId?: string | null | undefined;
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
        transport={options.transport}
        workArea={state.workArea}
        visible={state.visible}
        theme={state.theme}
        locale={state.locale}
        selectedCommodoreId={state.selectedCommodoreId}
        selectedConnectionId={state.selectedConnectionId}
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
      pendingExternalPointer = null;
      root.unmount();
    },
  };
}
