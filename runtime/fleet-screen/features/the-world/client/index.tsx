import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type CSSProperties } from "react";

import type { ClientFeatureDescriptor } from "../../workbench/shared/feature-surfaces.js";
import type { WorldForegroundContext } from "../shared/world-types.js";
import type { TheWorldBootstrapDeps, TheWorldClientDeps } from "./deps.js";
import "./portal-entry.css";
import { getPortalT } from "./portal-i18n.js";
import { PortalDockEntry, TheWorldGlyph } from "./surfaces/portal-dock-entry.js";
export { TheWorldGlyph };
import { ensureWorldAssets, WorldAssetsError, type WorldAssetsProblem } from "./world-assets.js";
import { resolveEntrySkyPalette } from "./world-sky-palette.js";
import {
  cancelColdWorldEntry,
  closeActorInteraction,
  closeStandup,
  enterTheWorld,
  exitTheWorld,
  getLastWorldAdmiralScreenSpot,
  getWorldStoreSnapshot,
  holdWorldEntry,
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
  setWorldDocumentSkyClaim,
  subscribeWorldStore,
  suspendTheWorld,
  unloadTheWorld,
  useWorldLoaded,
  useWorldServerKey,
  useWorldStore,
  type WorldAdmiralScreenSpot,
  type WorldAdmiralSpotReading,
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

const ENTRY_QUIET_MS = 400;
const ENTRY_NOTE_FADE_IN_MS = 220;
const ENTRY_LONG_AT_MS = 6_000;
const ENTRY_GLINT_IDLE_MS = 1_000;
const ENTRY_GLINT_PERIOD_MS = 2_200;
const ENTRY_GLINT_SWEEP_MS = 1_500;
const ENTRY_SMOOTH_TAU_MS = 170;
const ENTRY_DRIFT_PX_PER_MS = 0.006;

interface EntryCloudSpec {
  readonly leftPct: number;
  readonly topPct: number;
  readonly widthPx: number;
  readonly opacity: number;
}

const ENTRY_CLOUDS: readonly EntryCloudSpec[] = [
  { leftPct: 42, topPct: 20, widthPx: 340, opacity: 0.8 },
  { leftPct: 86, topPct: 36, widthPx: 260, opacity: 0.6 },
  { leftPct: 60, topPct: 76, widthPx: 420, opacity: 0.5 },
];

interface EntryStarSpec {
  readonly leftPct: string;
  readonly topPct: string;
  readonly sizePx: string;
  readonly opacity: string;
  readonly wideOnly: boolean;
}

const ENTRY_STARS: readonly EntryStarSpec[] = (() => {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: 54 }, (_, idx) => {
    const size = 1 + rnd() * 1.4;
    return {
      leftPct: `${(rnd() * 100).toFixed(1)}%`,
      topPct: `${(rnd() * 92).toFixed(1)}%`,
      sizePx: `${size.toFixed(1)}px`,
      opacity: (0.25 + rnd() * 0.55).toFixed(2),
      wideOnly: idx >= 26,
    };
  });
})();

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function WorldEntryVeilInner({
  deps,
  store,
}: {
  readonly deps: TheWorldBootstrapDeps;
  readonly store: WorldStoreSnapshot;
}) {
  const t = getPortalT(deps.commodore.language());
  const reducedMotion = deps.isReducedMotion();
  const isResumeEdge = store.resumeDive;
  const isRevealing = store.entryStage === "revealing";
  const isCanceling = store.entryCanceling;

  const palette = useMemo(
    () => resolveEntrySkyPalette(store.timeMode, store.weatherMode),
    [store.timeMode, store.weatherMode],
  );

  // 진입 시작(`diving`) 순간부터 월드 시간에 맞춰 사이드바·제독 메뉴 색을 한 번만 전환하고,
  // 취소·오류·15초 안전장치·사령관 전환으로 내려가면 즉시 속성을 비운다.
  useLayoutEffect(() => {
    if (isCanceling) {
      setWorldDocumentSkyClaim("entry", null);
      return undefined;
    }
    setWorldDocumentSkyClaim("entry", {
      skyPhase: palette.phase,
      highContrast: store.displayContrast === "high",
    });
    return () => {
      setWorldDocumentSkyClaim("entry", null);
    };
  }, [isCanceling, palette.phase, store.displayContrast]);

  const skyRef = useRef<HTMLDivElement | null>(null);
  const driftRef = useRef<HTMLDivElement | null>(null);
  const noteRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLSpanElement | null>(null);
  const glintRef = useRef<HTMLSpanElement | null>(null);
  const skyAnimDoneRef = useRef<boolean>(reducedMotion);
  const skyOpaqueAtRef = useRef<number | null>(null);
  const skyFirstFrameAtRef = useRef<number | null>(null);

  const [isLongWait, setIsLongWait] = useState(false);

  const startMsRef = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : Date.now(),
  );
  const progressEventsRef = useRef<Array<{ readonly at: number; readonly p: number }>>([
    { at: 0, p: Math.max(0, Math.min(1, store.entryProgress)) },
  ]);
  const lastReportedProgressRef = useRef<number>(Math.max(0, Math.min(1, store.entryProgress)));
  const lastProgressChangeAtRef = useRef<number>(0);

  const stateRef = useRef({
    isResumeEdge,
    isRevealing,
    isCanceling,
    reducedMotion,
  });
  stateRef.current = { isResumeEdge, isRevealing, isCanceling, reducedMotion };

  // 실제 진행 값이 올라갈 때만 기록한다(진행 값을 꾸미지 않는다).
  const clampedProgress = Math.max(0, Math.min(1, store.entryProgress));
  if (clampedProgress > lastReportedProgressRef.current + 0.001) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const relMs = Math.max(0, now - startMsRef.current);
    progressEventsRef.current.push({ at: relMs, p: clampedProgress });
    lastReportedProgressRef.current = clampedProgress;
    lastProgressChangeAtRef.current = relMs;
  }

  useEffect(() => {
    if (isResumeEdge) return undefined;
    let disposed = false;
    let rafId = 0;
    let markedLong = false;

    const tick = (nowMs: number) => {
      if (disposed) return;
      const elapsed = Math.max(0, nowMs - startMsRef.current);
      const { isRevealing: rev, isCanceling: canc, reducedMotion: red } = stateRef.current;

      if (!markedLong && !rev && !canc && elapsed >= ENTRY_LONG_AT_MS) {
        markedLong = true;
        setIsLongWait(true);
      }

      const driftEl = driftRef.current;
      if (driftEl) {
        driftEl.style.transform = red
          ? "none"
          : `translate3d(${(-elapsed * ENTRY_DRIFT_PX_PER_MS).toFixed(2)}px, 0, 0)`;
      }

      const noteEl = noteRef.current;
      if (noteEl && !rev && !canc) {
        if (skyFirstFrameAtRef.current === null) {
          skyFirstFrameAtRef.current = nowMs;
        }
        if (skyOpaqueAtRef.current === null) {
          const skyEl = skyRef.current;
          const skyOpacity = skyEl && typeof getComputedStyle === "function"
            ? Number.parseFloat(getComputedStyle(skyEl).opacity)
            : 1;
          const animFinished =
            red
            || skyAnimDoneRef.current
            || (nowMs - skyFirstFrameAtRef.current >= 280 && skyOpacity >= 0.999);
          if (animFinished && skyOpacity >= 0.999) {
            skyOpaqueAtRef.current = nowMs;
          }
        }
        const skyOpaqueAt = skyOpaqueAtRef.current;
        const noteStartAt = skyOpaqueAt === null
          ? Number.POSITIVE_INFINITY
          : Math.max(startMsRef.current + ENTRY_QUIET_MS, skyOpaqueAt);
        const quietAlpha = clamp01((nowMs - noteStartAt) / ENTRY_NOTE_FADE_IN_MS);
        noteEl.style.opacity = quietAlpha.toFixed(3);
        noteEl.style.visibility = quietAlpha <= 0.001 ? "hidden" : "visible";
        noteEl.style.pointerEvents = quietAlpha > 0.05 ? "auto" : "none";
      }

      // 실제 진행 기록에 대한 지수 스무딩(보고된 값을 넘기지 않는다).
      const events = progressEventsRef.current;
      let smooth = 0;
      let prev = 0;
      for (let i = 0; i < events.length; i += 1) {
        const ev = events[i]!;
        if (ev.at > elapsed) break;
        smooth += (ev.p - prev) * (1 - Math.exp(-(elapsed - ev.at) / ENTRY_SMOOTH_TAU_MS));
        prev = ev.p;
      }
      const fillEl = fillRef.current;
      if (fillEl) {
        fillEl.style.transform = `scaleX(${clamp01(smooth).toFixed(4)})`;
      }

      const glintEl = glintRef.current;
      if (glintEl) {
        const idle = !rev && !canc ? Math.max(0, elapsed - lastProgressChangeAtRef.current) : 0;
        const k = ((idle - ENTRY_GLINT_IDLE_MS) % ENTRY_GLINT_PERIOD_MS) / ENTRY_GLINT_SWEEP_MS;
        const glintOn = !red && !rev && !canc && idle > ENTRY_GLINT_IDLE_MS && k >= 0 && k <= 1;
        glintEl.style.opacity = glintOn ? (Math.sin(Math.PI * k) * 0.9).toFixed(3) : "0";
        if (glintOn) {
          glintEl.style.left = `${(k * clamp01(smooth) * 100).toFixed(2)}%`;
        }
      }

      if (!disposed && typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(tick);
      }
    };

    const now0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    tick(now0);

    return () => {
      disposed = true;
      if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
    };
  }, [isResumeEdge]);

  const progressPct = Math.round(clampedProgress * 100);
  const veilMode = isCanceling
    ? "canceling"
    : isResumeEdge
      ? "resume"
      : isRevealing
        ? "reveal"
        : "loading";
  const showSkyBackdrop = !(isResumeEdge && reducedMotion);
  const skyStyle: CSSProperties = {
    backgroundImage: palette.gradient,
    "--entry-cloud-bg": palette.cloudGradient,
  } as CSSProperties;
  const noteLayerStyle: CSSProperties = {
    "--entry-ink": palette.ink,
    "--entry-track": palette.track,
    "--entry-fill": palette.fill,
    "--entry-glint": palette.glint,
    "--entry-hover": palette.hover,
  } as CSSProperties;

  return (
    <>
      {showSkyBackdrop ? (
        <div
          ref={skyRef}
          className={`the-world-entry-sky${isResumeEdge ? " is-resume" : ""}${isRevealing ? " is-revealing" : ""}${isCanceling ? " is-canceling" : ""}${reducedMotion ? " is-reduced-motion" : ""}`}
          style={skyStyle}
          data-motion-scope="independent"
          data-entry-stage={store.entryStage}
          data-entry-mode={veilMode}
          data-entry-progress={progressPct}
          data-sky-phase={palette.phase}
          aria-hidden="true"
          onAnimationEnd={(e) => {
            if (e.animationName === "the-world-entry-sky-in") {
              skyAnimDoneRef.current = true;
            }
          }}
        >
          {!isResumeEdge ? (
            <div
              ref={driftRef}
              className="the-world-entry-drift"
              style={palette.showStars ? { opacity: palette.starOpacity } : undefined}
            >
              {palette.showStars
                ? ENTRY_STARS.map((star, idx) => (
                  <span
                    key={idx}
                    className={`the-world-entry-star${star.wideOnly ? " is-wide-only" : ""}`}
                    style={{
                      left: star.leftPct,
                      top: star.topPct,
                      width: star.sizePx,
                      height: star.sizePx,
                      opacity: star.opacity,
                    }}
                  />
                ))
                : ENTRY_CLOUDS.map((cloud, idx) => (
                  <span
                    key={idx}
                    className="the-world-entry-cloud"
                    style={{
                      left: `${cloud.leftPct}%`,
                      top: `${cloud.topPct}%`,
                      width: `${cloud.widthPx}px`,
                      height: `${Math.round(cloud.widthPx * 0.26)}px`,
                      opacity: Number((cloud.opacity * palette.cloudOpacityScale).toFixed(2)),
                    }}
                  />
                ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {!isResumeEdge ? (
        <div
          className={`the-world-entry-note-layer is-ink-${palette.inkTone}${isRevealing ? " is-revealing" : ""}${isCanceling ? " is-canceling" : ""}${reducedMotion ? " is-reduced-motion" : ""}`}
          style={noteLayerStyle}
          data-motion-scope="independent"
          data-entry-stage={store.entryStage}
          data-entry-mode={veilMode}
          data-entry-progress={progressPct}
          role={isRevealing || isCanceling ? undefined : "status"}
          aria-live={isRevealing || isCanceling ? undefined : "polite"}
          aria-hidden={isRevealing || isCanceling ? "true" : undefined}
        >
          <div
            ref={noteRef}
            className="the-world-entry-note"
            style={{ opacity: 0, visibility: "hidden", pointerEvents: "none" }}
          >
            <p className="the-world-entry-text">
              {store.entryStage === "downloading" ? (
                <>
                  {t("stage.downloading")}
                  {/* 바뀔 때마다 읽어 주지 않는다. */}
                  <span className="the-world-entry-amount" aria-hidden="true">{store.entryCompletedCount} / {store.entryTotalCount} MB</span>
                </>
              ) : isLongWait ? t("stage.loadingLong") : t("stage.loadingTitle")}
            </p>
            <div className="the-world-entry-line" aria-hidden="true">
              <span ref={fillRef} className="the-world-entry-line-fill" />
              <span ref={glintRef} className="the-world-entry-line-glint" />
            </div>
            <button
              type="button"
              className="the-world-entry-cancel"
              onClick={() => cancelColdWorldEntry({ reducedMotion })}
            >
              <span>{t("stage.returnConsole")}</span>
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function WorldEntryVeil({ deps }: { readonly deps: TheWorldBootstrapDeps }) {
  const store = useWorldStore();
  const isEntryActive =
    store.lifecycle === "diving"
    && store.entryStage !== "ready"
    && store.entryStage !== "idle";
  if (!isEntryActive) return null;
  return <WorldEntryVeilInner key={store.entryGeneration} deps={deps} store={store} />;
}

function WorldErrorVeil({
  deps,
  readProblem,
  onRetry,
}: {
  readonly deps: TheWorldBootstrapDeps;
  /** 내려받다가 멈췄으면 그 까닭. */
  readonly readProblem: () => WorldAssetsProblem | null;
  readonly onRetry: () => void;
}) {
  const t = getPortalT(deps.commodore.language());
  const problem = readProblem();
  return (
    <div className="the-world-fallback-veil" role="alert">
      <div className="the-world-fallback-card">
        <span className="the-world-fallback-icon is-warn" aria-hidden="true">
          <WarnGlyph />
        </span>
        <h2 className="the-world-fallback-title">{t(problem ? "assets.errorTitle" : "stage.errorTitle")}</h2>
        <p className="the-world-fallback-sub">{t(problem ? `assets.${problem}` : "stage.errorSub")}</p>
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
  readonly setAdmiralHandoffHidden: typeof setWorldAdmiralHandoffHidden;
  readonly toggleShortcut: () => boolean;
}

function CommodoreVillageMenuItem({
  isEnabled,
  subscribeEnabled,
  commodoreId,
  language,
  onClose,
  onEnter,
}: Pick<TheWorldClient, "isEnabled" | "subscribeEnabled"> & {
  readonly commodoreId: string;
  readonly language: "en" | "ko";
  readonly onClose: () => void;
  readonly onEnter: (commodoreId: string) => void;
}) {
  const enabled = useSyncExternalStore(subscribeEnabled, isEnabled, isEnabled);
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
  let assetsProblem: WorldAssetsProblem | null = null;
  // 월드 모듈은 읽히는 순간 파일 주소를 정하므로, 파일을 다 받은 뒤에 불러온다.
  const loadAssets = async (): Promise<void> => {
    assetsProblem = null;
    try {
      await ensureWorldAssets(deps.getAssetHost?.() ?? null, (doneBytes, totalBytes) => {
        reportWorldEntryProgress({
          stage: "downloading",
          progress: totalBytes > 0 ? doneBytes / totalBytes : 0,
          completedCount: Math.floor(doneBytes / 1_000_000),
          totalCount: Math.ceil(totalBytes / 1_000_000),
        });
      });
    } catch (error) {
      assetsProblem = error instanceof WorldAssetsError ? error.problem : "unknown";
      holdWorldEntry();
      throw error;
    }
  };
  const loadStage = (): Promise<{ default: ComponentType }> => {
    if (!stagePromise) {
      reportWorldEntryProgress({ stage: "loading_module", progress: 0.08 });
      stagePromise = Promise.all([
        loadAssets().then(() => import("./surfaces/world-stage.js")),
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
  const useGathered = deps.fleet?.useGathered ?? (() => true);
  const Scope = deps.fleet?.Scope ?? Fragment;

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
            isEnabled={deps.isEnabled}
            subscribeEnabled={deps.subscribeEnabled}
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
    const worldSnap = useWorldStore();
    const gathered = useGathered();
    const entryGeneration = worldSnap.entryGeneration;
    const isColdWaitingForSky =
      worldSnap.lifecycle === "diving"
      && !worldSnap.resumeDive
      && !worldSnap.entryCanceling;
    const [retryKey, setRetryKey] = useState(0);
    const [stageReadyGen, setStageReadyGen] = useState<number>(-1);
    const stageMountedGenRef = useRef<number>(-1);
    useEffect(() => {
      if (!enabled && worldLoaded) {
        unloadTheWorld();
      }
    }, [enabled, worldLoaded]);
    useEffect(() => {
      if (!enabled || !worldLoaded || !isColdWaitingForSky) return undefined;
      if (stageReadyGen === entryGeneration) return undefined;
      let disposed = false;
      let raf1 = 0;
      let raf2 = 0;
      let fallbackTimer = 0;
      const allowNow = () => {
        if (!disposed) setStageReadyGen(entryGeneration);
      };
      // 두 번째 입장부터는 월드 청크가 이미 메모리에 있어 WorldStage 초기화가 메인 스레드를 막는다.
      // 하늘 베일이 최소 한 번 그려진 뒤(rAF 2회) WorldStage를 마운트해 하늘이 먼저 덮이게 한다.
      if (typeof requestAnimationFrame === "function") {
        raf1 = requestAnimationFrame(() => {
          if (disposed) return;
          raf2 = requestAnimationFrame(allowNow);
        });
      } else {
        fallbackTimer = window.setTimeout(allowNow, 0);
      }
      return () => {
        disposed = true;
        if (raf1 !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf1);
        if (raf2 !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf2);
        if (fallbackTimer !== 0) window.clearTimeout(fallbackTimer);
      };
    }, [enabled, entryGeneration, isColdWaitingForSky, stageReadyGen, worldLoaded]);
    useEffect(() => {
      if (!enabled || !worldLoaded) return;
      const snap = getWorldStoreSnapshot();
      if (snap.lifecycle === "diving" && !snap.resumeDive && !snap.entryCanceling) {
        reportWorldEntryProgress(
          stageLoaded
            ? { stage: "building_scene", progress: 0.20 }
            : { stage: "loading_module", progress: 0.08 },
        );
      }
    }, [enabled, worldLoaded, retryKey, entryGeneration]);
    if (!enabled || !worldLoaded) return null;
    const allowStageMount =
      worldSnap.resumeDive
      || worldSnap.lifecycle === "open"
      || worldSnap.lifecycle === "escaping"
      || (worldSnap.lifecycle === "suspended" && stageMountedGenRef.current === entryGeneration)
      || (!worldSnap.entryCanceling && gathered && stageReadyGen === entryGeneration);
    if (allowStageMount) {
      stageMountedGenRef.current = entryGeneration;
    }
    const StageComponent = LazyWorldStage;
    return (
      <FeatureErrorBoundary
        key={`${serverKey}:${retryKey}:${entryGeneration}`}
        fallback={(
          <WorldErrorVeil
            deps={deps}
            readProblem={() => assetsProblem}
            onRetry={() => {
              stageLoaded = false;
              stagePromise = null;
              LazyWorldStage = lazy(loadStage);
              setRetryKey((n) => n + 1);
            }}
          />
        )}
      >
        <Scope>
          <WorldEntryVeil deps={deps} />
          {allowStageMount ? (
            <Suspense fallback={null}>
              <StageComponent />
            </Suspense>
          ) : null}
        </Scope>
      </FeatureErrorBoundary>
    );
  }

  function isActive(): boolean {
    const snap = getWorldStoreSnapshot();
    return deps.isEnabled() && !snap.entryCanceling && isWorldForegroundLifecycle(snap.lifecycle);
  }

  const openFleetWorld = (): boolean => isActive() || deps.fleet?.open() !== false;

  function getContext(): WorldForegroundContext {
    if (!deps.isEnabled()) return "console";
    const snap = getWorldStoreSnapshot();
    if (snap.entryCanceling) return "console";
    return resolveWorldForegroundContext(snap.lifecycle);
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
    if (!deps.isEnabled() || !commodoreId || !openFleetWorld()) return;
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
    if (!deps.isEnabled() || !objectiveId || !openFleetWorld()) return;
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
    if (!deps.isEnabled() || !taskforceId || !openFleetWorld()) return;
    if (!isActive()) {
      deps.closeCommandBoard?.();
      closeActorInteraction();
      enterTheWorld({ reducedMotion: deps.isReducedMotion() });
    }
    requestSidebarOpenTaskforce(taskforceId);
  }

  function toggleShortcut(): boolean {
    if (!deps.isEnabled() || !openFleetWorld()) return false;
    const snap = getWorldStoreSnapshot();
    const current = snap.lifecycle;
    if (current === "closed" || current === "suspended" || (current === "diving" && snap.entryCanceling)) {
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
