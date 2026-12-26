import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore, type ComponentType } from "react";

import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { WorldForegroundContext } from "../shared/world-types.js";
import type { TheWorldBootstrapDeps, TheWorldClientDeps } from "./deps.js";
import "./portal-entry.css";
import { getPortalT } from "./portal-i18n.js";
import { PortalDockEntry, TheWorldGlyph } from "./surfaces/portal-dock-entry.js";
export { TheWorldGlyph };
import { startWormholeCanvas, type WormholeCanvasDynamicState, type WormholeCanvasMode } from "./wormhole-canvas.js";
import {
  closeActorInteraction,
  closeStandup,
  enterTheWorld,
  exitTheWorld,
  getLastWorldAdmiralScreenSpot,
  getWorldStoreSnapshot,
  isWorldForegroundLifecycle,
  isWorldLoadedLifecycle,
  openAdmiralCommandRoom,
  readWorldAdmiralScreenSpot,
  reportWorldEntryProgress,
  requestSidebarFocusCommodore,
  requestSidebarFocusObjective,
  requestSidebarOpenTaskforce,
  resolveWorldForegroundContext,
  setWorldAdmiralHandoffHidden,
  subscribeWorldStore,
  suspendTheWorld,
  unloadTheWorld,
  useWorldLoaded,
  useWorldServerKey,
  useWorldStore,
  type WorldAdmiralScreenSpot,
  type WorldAdmiralSpotReading,
  type WorldEntryStage,
  type WorldStoreSnapshot,
} from "./world-store.js";

export const THE_WORLD_PLUGIN_ID = "the-world";

function WarnGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  );
}

const ENTRY_RING_RADIUS = 46;
const ENTRY_RING_CIRCUMFERENCE = 2 * Math.PI * ENTRY_RING_RADIUS;

const ENTRY_STAGE_ORDER: readonly Exclude<WorldEntryStage, "idle" | "revealing" | "ready">[] = [
  "loading_module",
  "building_scene",
  "compiling_shaders",
  "loading_buildings",
];

function resolveEntryStageLabel(
  stage: WorldEntryStage,
  completedCount: number,
  totalCount: number,
  t: ReturnType<typeof getPortalT>,
): string {
  switch (stage) {
    case "loading_module":
      return t("stage.stepModule");
    case "building_scene":
      return totalCount > 0
        ? `${t("stage.stepScene")} (${Math.min(completedCount, totalCount)}/${totalCount})`
        : t("stage.stepScene");
    case "compiling_shaders":
      return t("stage.stepShaders");
    case "loading_buildings":
      return totalCount > 0
        ? `${t("stage.stepBuildings")} (${Math.min(completedCount, totalCount)}/${totalCount})`
        : t("stage.stepBuildings");
    case "revealing":
      return t("stage.stepOpening");
    default:
      return t("stage.loadingSub");
  }
}

function WorldEntryVeilInner({
  deps,
  store,
}: {
  readonly deps: TheWorldBootstrapDeps;
  readonly store: WorldStoreSnapshot;
}) {
  const t = getPortalT(deps.commodore.language());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotion = deps.isReducedMotion();
  const isResumeEdge = store.resumeDive;
  const isRevealing = store.entryStage === "revealing";
  const veilMode: WormholeCanvasMode = isResumeEdge
    ? "resume-dive"
    : isRevealing
      ? "reveal"
      : "loading";

  const dynamicStateRef = useRef<WormholeCanvasDynamicState>({
    mode: veilMode,
    progress: store.entryProgress,
  });
  dynamicStateRef.current = {
    mode: veilMode,
    progress: store.entryProgress,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return startWormholeCanvas(canvas, {
      mode: isResumeEdge ? "resume-dive" : "loading",
      reducedMotion,
      getState: () => dynamicStateRef.current,
    });
  }, [isResumeEdge, reducedMotion]);

  const progressRatio = Math.max(0, Math.min(1, store.entryProgress));
  const progressPct = Math.round(progressRatio * 100);
  const dashOffset = ENTRY_RING_CIRCUMFERENCE * (1 - progressRatio);
  const activeStageIndex = ENTRY_STAGE_ORDER.indexOf(
    store.entryStage as (typeof ENTRY_STAGE_ORDER)[number],
  );
  const stepLabel = resolveEntryStageLabel(
    store.entryStage,
    store.entryCompletedCount,
    store.entryTotalCount,
    t,
  );

  return (
    <div
      className={`the-world-wormhole-splash${isRevealing ? " is-revealing" : ""}${isResumeEdge ? " is-resume-edge" : ""}`}
      data-motion-scope="independent"
      data-entry-stage={store.entryStage}
      data-entry-mode={veilMode}
      data-entry-progress={progressPct}
      role={isResumeEdge || isRevealing ? undefined : "status"}
      aria-live={isResumeEdge || isRevealing ? undefined : "polite"}
      aria-hidden={isResumeEdge || isRevealing ? "true" : undefined}
    >
      <canvas ref={canvasRef} className="the-world-wormhole-canvas" aria-hidden="true" />
      {!isResumeEdge ? (
        <>
          <div className="the-world-wormhole-stage" aria-hidden="true">
            <div className="the-world-wormhole-core">
              <span className="the-world-wormhole-core-halo" />
              <svg
                className="the-world-wormhole-progress-ring"
                viewBox="0 0 116 116"
                width="116"
                height="116"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="the-world-entry-ring-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="var(--mongle-cerulean)" />
                    <stop offset="65%" stopColor="var(--mongle-teal)" />
                    <stop offset="100%" stopColor="var(--mongle-amber)" />
                  </linearGradient>
                </defs>
                <circle
                  className="the-world-wormhole-progress-track"
                  cx="58"
                  cy="58"
                  r={ENTRY_RING_RADIUS}
                />
                <circle
                  className="the-world-wormhole-progress-arc"
                  cx="58"
                  cy="58"
                  r={ENTRY_RING_RADIUS}
                  stroke="url(#the-world-entry-ring-grad)"
                  strokeDasharray={ENTRY_RING_CIRCUMFERENCE}
                  strokeDashoffset={dashOffset}
                />
              </svg>
              <span className="the-world-wormhole-core-sigil">
                <TheWorldGlyph size={26} />
              </span>
              <span className="the-world-wormhole-core-pct">{progressPct}%</span>
            </div>
          </div>
          <div className="the-world-wormhole-caption">
            <h2 className="the-world-wormhole-title">{t("stage.loadingTitle")}</h2>
            <p className="the-world-wormhole-sub" data-entry-step-label="">{stepLabel}</p>
            <div className="the-world-wormhole-steps" aria-hidden="true">
              {ENTRY_STAGE_ORDER.map((stepKey, idx) => {
                const stateClass = isRevealing || (activeStageIndex >= 0 && idx < activeStageIndex)
                  ? " is-done"
                  : idx === activeStageIndex
                    ? " is-active"
                    : "";
                return <span key={stepKey} className={`the-world-wormhole-step-dot${stateClass}`} />;
              })}
            </div>
            <button
              type="button"
              className="the-world-wormhole-cancel"
              onClick={() => exitTheWorld({ reducedMotion: true })}
            >
              <span>{t("stage.returnConsole")}</span>
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function WorldEntryVeil({ deps }: { readonly deps: TheWorldBootstrapDeps }) {
  const store = useWorldStore();
  const isEntryActive =
    store.lifecycle === "diving"
    && store.entryStage !== "ready"
    && store.entryStage !== "idle";
  if (!isEntryActive) return null;
  return <WorldEntryVeilInner deps={deps} store={store} />;
}

function WorldErrorVeil({
  deps,
  onRetry,
}: {
  readonly deps: TheWorldBootstrapDeps;
  readonly onRetry: () => void;
}) {
  const t = getPortalT(deps.commodore.language());
  return (
    <div className="the-world-fallback-veil" role="alert">
      <div className="the-world-fallback-card">
        <span className="the-world-fallback-icon is-warn" aria-hidden="true">
          <WarnGlyph />
        </span>
        <h2 className="the-world-fallback-title">{t("stage.errorTitle")}</h2>
        <p className="the-world-fallback-sub">{t("stage.errorSub")}</p>
        <div className="the-world-fallback-actions">
          <button type="button" className="the-world-fallback-btn is-primary" onClick={onRetry}>
            <span>{t("stage.retry")}</span>
          </button>
          <button
            type="button"
            className="the-world-fallback-btn"
            onClick={() => exitTheWorld({ reducedMotion: true })}
          >
            <span>{t("stage.returnConsole")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface TheWorldClient {
  readonly descriptor: ClientFeatureDescriptor;
  readonly Layer: () => React.JSX.Element | null;
  readonly isEnabled: () => boolean;
  readonly subscribeEnabled: (listener: () => void) => () => void;
  /** 현재 화면 포그라운드가 더 월드(`"world"`)인지 여부. 백그라운드 상주(`suspended`) 중에는 false. */
  readonly isActive: () => boolean;
  readonly subscribeActive: (listener: () => void) => () => void;
  /** 현재 포그라운드 컨텍스트(`"console"` | `"world"`). */
  readonly getContext: () => WorldForegroundContext;
  readonly subscribeContext: (listener: () => void) => () => void;
  /** 3D 씬·WebGL 리소스가 메모리에 상주 중인지 여부(`open` | `diving` | `suspended` | `escaping`). */
  readonly isLoaded: () => boolean;
  readonly subscribeLoaded: (listener: () => void) => () => void;
  /** 백그라운드 절전 상주로 전환한다(리소스는 유지, 포그라운드만 즉시 `"console"`로 전환). */
  readonly suspend: () => void;
  /** WebGL 컨텍스트·지오메트리·텍스처·리스너를 즉시 완전 언로드(`closed`)한다. */
  readonly unload: () => void;
  /** 기존 호환 별칭 — 백그라운드 절전 상주로 내린다. */
  readonly close: () => void;
  readonly focusCommodore: (commodoreId: string) => void;
  readonly enterCommodoreVillage: (commodoreId: string) => void;
  readonly focusObjective: (commodoreId: string, objectiveId: string) => void;
  readonly enterObjectiveQuest: (commodoreId: string, objectiveId: string) => void;
  readonly openTaskforce: (taskforceId: string) => void;
  readonly enterTaskforceRoundtable: (taskforceId: string) => void;
  readonly openAdmiralCommandRoom: () => void;
  readonly readAdmiralScreenSpot: () => WorldAdmiralSpotReading;
  readonly getLastAdmiralScreenSpot: () => WorldAdmiralScreenSpot | null;
  readonly setAdmiralHandoffHidden: (hidden: boolean) => void;
  readonly toggleShortcut: () => boolean;
}

function CommodoreVillageMenuItem({
  deps,
  commodoreId,
  language,
  onClose,
  onEnter,
}: {
  readonly deps: TheWorldBootstrapDeps;
  readonly commodoreId: string;
  readonly language: "en" | "ko";
  readonly onClose: () => void;
  readonly onEnter: (commodoreId: string) => void;
}) {
  const enabled = useSyncExternalStore(deps.subscribeEnabled, deps.isEnabled, deps.isEnabled);
  if (!enabled || !commodoreId || commodoreId.startsWith("taskforce:")) return null;
  const t = getPortalT(language);
  return (
    <button
      type="button"
      role="menuitem"
      className="theater-menu-item"
      data-testid="commodore-world-village-shortcut"
      data-commodore-id={commodoreId}
      onClick={() => {
        onClose();
        onEnter(commodoreId);
      }}
    >
      <span className="theater-menu-check" aria-hidden="true">
        <TheWorldGlyph strokeWidth={1.3} />
      </span>
      <span className="theater-menu-label">{t("portal.continueInVillage")}</span>
    </button>
  );
}

export function createTheWorldClient(deps: TheWorldBootstrapDeps): TheWorldClient {
  let stagePromise: Promise<{ default: ComponentType }> | null = null;
  let stageLoaded = false;
  const loadStage = (): Promise<{ default: ComponentType }> => {
    if (!stagePromise) {
      reportWorldEntryProgress({ stage: "loading_module", progress: 0.08 });
      stagePromise = Promise.all([
        import("./surfaces/world-stage.js"),
        deps.loadBridge().then(async (bridgeDeps) => {
          // 최초 진입 시 Theater 지표가 아직 비어 있으면 웜홀 로딩 중 선조회해
          // 마운트 직후 Tier 0 → 실제 Tier로 2회 연속 전체 씬 리빌드가 도는 병목을 제거한다(최대 180ms 상한).
          if (Object.keys(bridgeDeps.readTheaterMetrics()).length === 0) {
            await Promise.race([
              bridgeDeps.ensureTheaterMetrics().catch(() => undefined),
              new Promise<void>((resolve) => {
                window.setTimeout(resolve, 180);
              }),
            ]);
          }
          return bridgeDeps;
        }),
      ]).then(
        ([stageMod, bridgeDeps]) => {
          stageLoaded = true;
          reportWorldEntryProgress({ stage: "building_scene", progress: 0.20 });
          const Stage = stageMod.default;
          const mergedDeps: TheWorldClientDeps = { ...deps, ...bridgeDeps };
          const BoundWorldStage: ComponentType = () => <Stage deps={mergedDeps} />;
          return { default: BoundWorldStage };
        },
        (err) => {
          stageLoaded = false;
          stagePromise = null;
          LazyWorldStage = lazy(loadStage);
          throw err;
        },
      );
    }
    return stagePromise;
  };
  let LazyWorldStage = lazy(loadStage);

  const descriptor: ClientFeatureDescriptor = {
    id: THE_WORLD_PLUGIN_ID,
    sidebarTopEntries: [
      {
        id: "portal",
        render: ({ compact }) => <PortalDockEntry deps={deps} compact={compact} />,
      },
    ],
    theaterContributions: [
      {
        id: "village-chat",
        menu: ({ theater, language, onClose }) => (
          <CommodoreVillageMenuItem
            deps={deps}
            commodoreId={theater.id}
            language={language}
            onClose={onClose}
            onEnter={enterCommodoreVillage}
          />
        ),
      },
    ],
  };

  function Layer() {
    const serverKey = useWorldServerKey();
    const enabled = useSyncExternalStore(deps.subscribeEnabled, deps.isEnabled, deps.isEnabled);
    const worldLoaded = useWorldLoaded();
    const [retryKey, setRetryKey] = useState(0);
    useEffect(() => {
      if (!enabled && worldLoaded) {
        unloadTheWorld();
      }
    }, [enabled, worldLoaded]);
    useEffect(() => {
      if (!enabled || !worldLoaded) return;
      const snap = getWorldStoreSnapshot();
      if (snap.lifecycle === "diving" && !snap.resumeDive) {
        reportWorldEntryProgress(
          stageLoaded
            ? { stage: "building_scene", progress: 0.20 }
            : { stage: "loading_module", progress: 0.08 },
        );
      }
    }, [enabled, worldLoaded, retryKey]);
    if (!enabled || !worldLoaded) return null;
    const StageComponent = LazyWorldStage;
    return (
      <FeatureErrorBoundary
        key={`${serverKey}:${retryKey}`}
        fallback={(
          <WorldErrorVeil
            deps={deps}
            onRetry={() => {
              stageLoaded = false;
              stagePromise = null;
              LazyWorldStage = lazy(loadStage);
              setRetryKey((n) => n + 1);
            }}
          />
        )}
      >
        <Suspense fallback={null}>
          <StageComponent />
        </Suspense>
        <WorldEntryVeil deps={deps} />
      </FeatureErrorBoundary>
    );
  }

  function isActive(): boolean {
    return deps.isEnabled() && isWorldForegroundLifecycle(getWorldStoreSnapshot().lifecycle);
  }

  function getContext(): WorldForegroundContext {
    if (!deps.isEnabled()) return "console";
    return resolveWorldForegroundContext(getWorldStoreSnapshot().lifecycle);
  }

  function isLoaded(): boolean {
    return deps.isEnabled() && isWorldLoadedLifecycle(getWorldStoreSnapshot().lifecycle);
  }

  function subscribeActive(listener: () => void): () => void {
    const unsubEnabled = deps.subscribeEnabled(listener);
    const unsubStore = subscribeWorldStore(listener);
    return () => {
      unsubEnabled();
      unsubStore();
    };
  }

  function suspend(): void {
    suspendTheWorld();
  }

  function unload(): void {
    unloadTheWorld();
  }

  function close(): void {
    suspendTheWorld();
  }

  function focusCommodore(commodoreId: string): void {
    if (!isActive()) return;
    requestSidebarFocusCommodore(commodoreId);
  }

  function enterCommodoreVillage(commodoreId: string): void {
    if (!deps.isEnabled() || !commodoreId) return;
    closeStandup();
    const lifecycle = getWorldStoreSnapshot().lifecycle;
    if (lifecycle !== "open" && lifecycle !== "diving") {
      deps.closeCommandBoard?.();
      closeActorInteraction();
      enterTheWorld({ reducedMotion: deps.isReducedMotion() });
    }
    requestSidebarFocusCommodore(commodoreId);
  }

  function focusObjective(commodoreId: string, objectiveId: string): void {
    if (!isActive()) return;
    requestSidebarFocusObjective(commodoreId, objectiveId);
  }

  function enterObjectiveQuest(commodoreId: string, objectiveId: string): void {
    if (!deps.isEnabled() || !objectiveId) return;
    const resolvedCommodoreId =
      commodoreId
      || deps.clusters.get().find((cluster) => cluster.root === objectiveId || cluster.id === objectiveId)?.commodoreId
      || deps.readObjectiveRecords().find((record) => record.id === objectiveId)?.commodoreId
      || "";
    if (!isActive()) {
      deps.closeCommandBoard?.();
      closeActorInteraction();
      enterTheWorld({ reducedMotion: deps.isReducedMotion() });
    }
    requestSidebarFocusObjective(resolvedCommodoreId, objectiveId);
  }

  function openTaskforce(taskforceId: string): void {
    if (!isActive()) return;
    requestSidebarOpenTaskforce(taskforceId);
  }

  function enterTaskforceRoundtable(taskforceId: string): void {
    if (!deps.isEnabled() || !taskforceId) return;
    if (!isActive()) {
      deps.closeCommandBoard?.();
      closeActorInteraction();
      enterTheWorld({ reducedMotion: deps.isReducedMotion() });
    }
    requestSidebarOpenTaskforce(taskforceId);
  }

  function toggleShortcut(): boolean {
    if (!deps.isEnabled()) return false;
    const current = getWorldStoreSnapshot().lifecycle;
    if (current === "closed" || current === "suspended") {
      deps.closeCommandBoard?.();
      enterTheWorld({ reducedMotion: deps.isReducedMotion() });
      return true;
    }
    if (current === "open" || current === "diving") {
      suspendTheWorld();
      return true;
    }
    return false;
  }

  return {
    descriptor,
    Layer,
    isEnabled: deps.isEnabled,
    subscribeEnabled: deps.subscribeEnabled,
    isActive,
    subscribeActive,
    getContext,
    subscribeContext: subscribeActive,
    isLoaded,
    subscribeLoaded: subscribeActive,
    suspend,
    unload,
    close,
    focusCommodore,
    enterCommodoreVillage,
    focusObjective,
    enterObjectiveQuest,
    openTaskforce,
    enterTaskforceRoundtable,
    openAdmiralCommandRoom: () => openAdmiralCommandRoom(),
    readAdmiralScreenSpot: readWorldAdmiralScreenSpot,
    getLastAdmiralScreenSpot: getLastWorldAdmiralScreenSpot,
    setAdmiralHandoffHidden: setWorldAdmiralHandoffHidden,
    toggleShortcut,
  };
}
