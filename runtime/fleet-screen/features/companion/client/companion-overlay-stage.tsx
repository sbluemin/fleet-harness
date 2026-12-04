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
  readonly onSourceReady?: ((source: CompanionCommodoreSource | null) => void) | undefined;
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
  onSourceReady,
}: CompanionOverlayStageProps) {
  const t = getCompanionT(locale);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  const sourceRef = useRef<CompanionCommodoreSource | null>(null);
  const callbacksRef = useRef<CompanionOverlayHostCallbacks | undefined>(callbacks);
  callbacksRef.current = callbacks;
  const onSourceReadyRef = useRef<((source: CompanionCommodoreSource | null) => void) | undefined>(onSourceReady);
  onSourceReadyRef.current = onSourceReady;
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
  });

  const [isHoveringActor, setIsHoveringActor] = useState(false);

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

    const onWindowPointerMove = (event: PointerEvent): void => {
      const rect = canvas.getBoundingClientRect();
      runtime.handlePointerMove(event.clientX - rect.left, event.clientY - rect.top);
    };

    const onDocumentLeave = (): void => {
      runtime.handlePointerLeave();
    };

    const onCanvasPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      const rect = canvas.getBoundingClientRect();
      runtime.handlePointerClick(event.clientX - rect.left, event.clientY - rect.top);
    };

    const onWindowResize = (): void => {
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
    window.addEventListener("blur", onDocumentLeave);
    window.addEventListener("resize", onWindowResize);
    document.documentElement.addEventListener("mouseleave", onDocumentLeave);
    canvas.addEventListener("pointerdown", onCanvasPointerDown);

    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("blur", onDocumentLeave);
      window.removeEventListener("resize", onWindowResize);
      document.documentElement.removeEventListener("mouseleave", onDocumentLeave);
      canvas.removeEventListener("pointerdown", onCanvasPointerDown);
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
}

export interface CompanionOverlayMountHandle {
  update(patch: Partial<CompanionOverlayMountState>): void;
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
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
  const pendingInvalidations = new Set<CompanionAppearanceInvalidationKind>();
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
        onSourceReady={handleSourceReady}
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
    getPerfStats() {
      if (typeof window === "undefined") return null;
      return window.__fleetCompanionPerf?.() ?? null;
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      activeSource = null;
      pendingInvalidations.clear();
      root.unmount();
    },
  };
}
