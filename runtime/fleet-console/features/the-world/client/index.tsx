import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore, type ComponentType } from "react";

import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { TheWorldBootstrapDeps, TheWorldClientDeps } from "./deps.js";
import "./portal-entry.css";
import { getPortalT } from "./portal-i18n.js";
import { PortalDockEntry, TheWorldGlyph } from "./surfaces/portal-dock-entry.js";
export { TheWorldGlyph };
import {
  enterTheWorld,
  exitTheWorld,
  getWorldStoreSnapshot,
  requestSidebarFocusCommodore,
  requestSidebarFocusObjective,
  subscribeWorldStore,
} from "./world-store.js";

export const THE_WORLD_PLUGIN_ID = "the-world";

function readWorldOpen(): boolean {
  return getWorldStoreSnapshot().lifecycle !== "closed";
}

function SparkleGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z" />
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
    <div className="the-world-fallback-veil" role="status" aria-live="polite">
      <div className="the-world-fallback-card">
        <span className="the-world-fallback-icon" aria-hidden="true">
          <SparkleGlyph />
        </span>
        <h2 className="the-world-fallback-title">{t("stage.loadingTitle")}</h2>
        <p className="the-world-fallback-sub">{t("stage.loadingSub")}</p>
        <div className="the-world-fallback-actions">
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
  readonly isActive: () => boolean;
  readonly subscribeActive: (listener: () => void) => () => void;
  readonly close: () => void;
  readonly focusCommodore: (commodoreId: string) => void;
  readonly focusObjective: (commodoreId: string, objectiveId: string) => void;
  readonly toggleShortcut: () => boolean;
}

export function createTheWorldClient(deps: TheWorldBootstrapDeps): TheWorldClient {
  let stagePromise: Promise<{ default: ComponentType }> | null = null;
  const loadStage = (): Promise<{ default: ComponentType }> => {
    if (!stagePromise) {
      stagePromise = Promise.all([
        import("./surfaces/world-stage.js"),
        deps.loadBridge(),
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
    const enabled = useSyncExternalStore(deps.subscribeEnabled, deps.isEnabled, deps.isEnabled);
    const worldOpen = useSyncExternalStore(subscribeWorldStore, readWorldOpen, readWorldOpen);
    const [retryKey, setRetryKey] = useState(0);
    useEffect(() => {
      if (!enabled && worldOpen) {
        exitTheWorld({ reducedMotion: true });
      }
    }, [enabled, worldOpen]);
    if (!enabled || !worldOpen) return null;
    const StageComponent = LazyWorldStage;
    return (
      <FeatureErrorBoundary
        key={retryKey}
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
    return deps.isEnabled() && getWorldStoreSnapshot().lifecycle !== "closed";
  }

  function subscribeActive(listener: () => void): () => void {
    const unsubEnabled = deps.subscribeEnabled(listener);
    const unsubStore = subscribeWorldStore(listener);
    return () => {
      unsubEnabled();
      unsubStore();
    };
  }

  function close(): void {
    if (getWorldStoreSnapshot().lifecycle !== "closed") {
      exitTheWorld({ reducedMotion: deps.isReducedMotion() });
    }
  }

  function focusCommodore(commodoreId: string): void {
    if (!isActive()) return;
    requestSidebarFocusCommodore(commodoreId);
  }

  function focusObjective(commodoreId: string, objectiveId: string): void {
    if (!isActive()) return;
    requestSidebarFocusObjective(commodoreId, objectiveId);
  }

  function toggleShortcut(): boolean {
    if (!deps.isEnabled()) return false;
    const current = getWorldStoreSnapshot().lifecycle;
    if (current === "closed") {
      deps.closeCommandBoard?.();
      enterTheWorld({ reducedMotion: deps.isReducedMotion() });
      return true;
    }
    if (current === "open") {
      exitTheWorld({ reducedMotion: deps.isReducedMotion() });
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
    close,
    focusCommodore,
    focusObjective,
    toggleShortcut,
  };
}
