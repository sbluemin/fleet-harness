import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore, type ComponentType } from "react";

import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { WorldForegroundContext } from "../shared/world-types.js";
import type { TheWorldBootstrapDeps, TheWorldClientDeps } from "./deps.js";
import "./portal-entry.css";
import { getPortalT } from "./portal-i18n.js";
import { PortalDockEntry, TheWorldGlyph } from "./surfaces/portal-dock-entry.js";
export { TheWorldGlyph };
import {
  enterTheWorld,
  exitTheWorld,
  getWorldStoreSnapshot,
  isWorldForegroundLifecycle,
  isWorldLoadedLifecycle,
  requestSidebarFocusCommodore,
  requestSidebarFocusObjective,
  requestSidebarOpenTaskforce,
  resolveWorldForegroundContext,
  subscribeWorldStore,
  suspendTheWorld,
  unloadTheWorld,
  useWorldLoaded,
  useWorldServerKey,
} from "./world-store.js";

export const THE_WORLD_PLUGIN_ID = "the-world";

const WORMHOLE_RING_INDICES = [0, 1, 2, 3, 4, 5] as const;
const WORMHOLE_STREAK_RAYS = Array.from({ length: 16 }, (_, idx) => {
  const rad = (idx * 22.5 * Math.PI) / 180;
  const innerR = idx % 2 === 0 ? 44 : 62;
  const outerR = idx % 2 === 0 ? 186 : 164;
  return {
    key: idx,
    x1: +(200 + Math.cos(rad) * innerR).toFixed(2),
    y1: +(200 + Math.sin(rad) * innerR).toFixed(2),
    x2: +(200 + Math.cos(rad) * outerR).toFixed(2),
    y2: +(200 + Math.sin(rad) * outerR).toFixed(2),
    warm: idx % 3 === 0,
  };
});

function WormholeStreaksSvg({ className }: { readonly className: string }) {
  return (
    <svg className={className} viewBox="0 0 400 400" fill="none" aria-hidden="true">
      {WORMHOLE_STREAK_RAYS.map((ray) => (
        <line
          key={ray.key}
          x1={ray.x1}
          y1={ray.y1}
          x2={ray.x2}
          y2={ray.y2}
          className={ray.warm ? "the-world-wormhole-streak is-warm" : "the-world-wormhole-streak"}
        />
      ))}
    </svg>
  );
}

function WarnGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  );
}

function WorldLoadingVeil({ deps }: { readonly deps: TheWorldBootstrapDeps }) {
  const t = getPortalT(deps.commodore.language());
  return (
    <div
      className="the-world-wormhole-splash"
      data-motion-scope="independent"
      role="status"
      aria-live="polite"
    >
      <div className="the-world-wormhole-stage" aria-hidden="true">
        <div className="the-world-wormhole-vortex is-outer" />
        <div className="the-world-wormhole-vortex is-inner" />
        <WormholeStreaksSvg className="the-world-wormhole-streaks is-wave-a" />
        <WormholeStreaksSvg className="the-world-wormhole-streaks is-wave-b" />
        {WORMHOLE_RING_INDICES.map((idx) => (
          <span
            key={idx}
            className={`the-world-wormhole-ring${idx % 2 === 1 ? " is-warm" : ""}`}
            style={{ animationDelay: `${(-idx * 0.35).toFixed(2)}s` }}
          />
        ))}
        <div className="the-world-wormhole-core">
          <span className="the-world-wormhole-core-halo" />
          <span className="the-world-wormhole-core-sigil">
            <TheWorldGlyph size={28} />
          </span>
        </div>
      </div>
      <div className="the-world-wormhole-caption">
        <h2 className="the-world-wormhole-title">{t("stage.loadingTitle")}</h2>
        <p className="the-world-wormhole-sub">{t("stage.loadingSub")}</p>
        <button
          type="button"
          className="the-world-wormhole-cancel"
          onClick={() => exitTheWorld({ reducedMotion: true })}
        >
          <span>{t("stage.returnConsole")}</span>
        </button>
      </div>
    </div>
  );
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
  readonly focusObjective: (commodoreId: string, objectiveId: string) => void;
  readonly openTaskforce: (taskforceId: string) => void;
  readonly toggleShortcut: () => boolean;
}

export function createTheWorldClient(deps: TheWorldBootstrapDeps): TheWorldClient {
  let stagePromise: Promise<{ default: ComponentType }> | null = null;
  const loadStage = (): Promise<{ default: ComponentType }> => {
    if (!stagePromise) {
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
          const Stage = stageMod.default;
          const mergedDeps: TheWorldClientDeps = { ...deps, ...bridgeDeps };
          const BoundWorldStage: ComponentType = () => <Stage deps={mergedDeps} />;
          return { default: BoundWorldStage };
        },
        (err) => {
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
    if (!enabled || !worldLoaded) return null;
    const StageComponent = LazyWorldStage;
    return (
      <FeatureErrorBoundary
        key={`${serverKey}:${retryKey}`}
        fallback={(
          <WorldErrorVeil
            deps={deps}
            onRetry={() => {
              stagePromise = null;
              LazyWorldStage = lazy(loadStage);
              setRetryKey((n) => n + 1);
            }}
          />
        )}
      >
        <Suspense fallback={<WorldLoadingVeil deps={deps} />}>
          <StageComponent />
        </Suspense>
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

  function focusObjective(commodoreId: string, objectiveId: string): void {
    if (!isActive()) return;
    requestSidebarFocusObjective(commodoreId, objectiveId);
  }

  function openTaskforce(taskforceId: string): void {
    if (!isActive()) return;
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
    focusObjective,
    openTaskforce,
    toggleShortcut,
  };
}
