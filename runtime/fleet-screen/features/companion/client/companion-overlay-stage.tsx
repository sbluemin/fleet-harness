import { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  DEFAULT_AVATAR_FUZZ,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import "./companion-overlay.css";
import type { WorldCommodoreGifts } from "../../the-world/shared/world-actor-identity.js";
import type {
  CompanionActorSelection,
  CompanionHostTransport,
  CompanionOverlayHostCallbacks,
  CompanionRenderPerfStats,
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
import { getCompanionT } from "./i18n.js";

export interface CompanionOverlayStageProps {
  readonly homeConnectionId: string | null;
  readonly transport: CompanionHostTransport;
  readonly workArea: CompanionWorkArea;
  readonly visible: boolean;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly selectedCommodoreId: string | null;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly lockWorkAreaToProps?: boolean | undefined;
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
  callbacks,
  initialRoamDelayMs,
  roamConfig,
  lockWorkAreaToProps = false,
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
  const lockWorkAreaRef = useRef<boolean>(lockWorkAreaToProps);
  lockWorkAreaRef.current = lockWorkAreaToProps;

  const initialPropsRef = useRef({
    homeConnectionId,
    transport,
    workArea,
    visible,
    theme,
    locale,
    selectedCommodoreId,
    commodoreGifts,
    initialRoamDelayMs,
    roamConfig,
  });

  const [isHoveringActor, setIsHoveringActor] = useState(false);
  const [isDraggingActor, setIsDraggingActor] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const initial = initialPropsRef.current;
    const runtime = createCompanion3dRuntime({
      canvas,
      workArea: initial.workArea,
      theme: initial.theme,
      visible: initial.visible,
      fuzz: DEFAULT_AVATAR_FUZZ,
      initialRoamDelayMs: initial.initialRoamDelayMs,
      roamConfig: initial.roamConfig,
      onDragStateChange(dragging) {
        setIsDraggingActor(dragging);
      },
      callbacks: {
        onPointerPassthroughChange(passthrough) {
          setIsHoveringActor(!passthrough);
          callbacksRef.current?.onPointerPassthroughChange?.(passthrough);
        },
        onSelectCommodore(selection: CompanionActorSelection) {
          callbacksRef.current?.onSelectCommodore?.(selection);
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
      // 고정 작업 영역을 축소해서 표시해도 히트 테스트는 원래 DIP 좌표로 한다.
      if (!lockWorkAreaRef.current || !rect.width || !rect.height) return [x, y];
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

    const onWindowResize = (): void => {
      if (lockWorkAreaRef.current) return;
      const width = Math.max(120, Math.round(window.innerWidth));
      const height = Math.max(120, Math.round(window.innerHeight));
      const dpr = window.devicePixelRatio || workAreaRef.current.scaleFactor || 1;
      runtime.setWorkArea({
        x: workAreaRef.current.x,
        y: workAreaRef.current.y,
        width,
        height,
        scaleFactor: dpr,
      });
    };

    window.addEventListener("pointermove", onWindowPointerMove, { passive: true });
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("resize", onWindowResize);
    document.documentElement.addEventListener("mouseleave", onDocumentLeave);
    canvas.addEventListener("pointerdown", onCanvasPointerDown);
    canvas.addEventListener("contextmenu", onCanvasContextMenu);

    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("resize", onWindowResize);
      document.documentElement.removeEventListener("mouseleave", onDocumentLeave);
      canvas.removeEventListener("pointerdown", onCanvasPointerDown);
      canvas.removeEventListener("contextmenu", onCanvasContextMenu);
      releasePointerCaptureSafe(capturedPointerId);
      setIsDraggingActor(false);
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

  return (
    <div
      className="companion-overlay-stage"
      data-companion-hover={isHoveringActor ? "true" : "false"}
      data-companion-dragging={isDraggingActor ? "true" : "false"}
      data-companion-visible={visible ? "true" : "false"}
    >
      <canvas
        ref={canvasRef}
        className="companion-overlay-canvas"
        aria-label={t("companion.overlay.canvasAria")}
      />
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
}

export interface CompanionOverlayMountOptions {
  readonly transport: CompanionHostTransport;
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly lockWorkAreaToProps?: boolean | undefined;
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
        callbacks={options.callbacks}
        initialRoamDelayMs={options.initialRoamDelayMs}
        roamConfig={options.roamConfig}
        lockWorkAreaToProps={options.lockWorkAreaToProps}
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
