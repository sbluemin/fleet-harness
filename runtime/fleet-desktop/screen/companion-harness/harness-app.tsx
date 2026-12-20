import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import {
  DEFAULT_WORLD_WEATHER_MODE,
  WORLD_WEATHER_MODES,
  isWorldWeatherMode,
  type WorldWeatherMode,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  WORLD_ADMIRAL_HATS,
  isWorldAdmiralHat,
  type WorldAdmiralHat,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  COMPANION_ADMIRAL_ACTOR_ID,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type Companion3dRuntimeHandle,
  type CompanionCommandReactionKind,
  type CompanionRenderPerfStats,
  type CompanionWorkArea,
} from "@fleet-console/screen/companion";

import {
  mountCompanionOverlayDocument,
  type CompanionOverlayDocumentHandle,
} from "../companion-overlay";
import {
  createHarnessBridge,
  type HarnessBridgeController,
  type HarnessBridgeSnapshot,
} from "./bridge";
import "./companion-harness.css";
import {
  replayExternalPointerExit,
  replayPointerExit,
  type ReplayEventStep,
} from "./replay";
import {
  getDefaultHarnessRoster,
  parseHarnessRosterJson,
  type HarnessRoster,
} from "./roster";
import {
  createHarnessTransport,
  type HarnessCommodoreStateKind,
  type HarnessTransportController,
} from "./transport";

type BackgroundPreset = "dark-desktop" | "light-desktop" | "wallpaper-grid" | "high-contrast";

interface MonitorPreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

const MONITOR_PRESETS: readonly MonitorPreset[] = [
  { id: "480x800", label: "480 × 800 (Narrow)", width: 480, height: 800 },
  { id: "960x540", label: "960 × 540 (Compact)", width: 960, height: 540 },
  { id: "1280x720", label: "1280 × 720 (HD)", width: 1280, height: 720 },
  { id: "1440x900", label: "1440 × 900 (MacBook)", width: 1440, height: 900 },
  { id: "1920x1080", label: "1920 × 1080 (FHD)", width: 1920, height: 1080 },
  { id: "2560x1440", label: "2560 × 1440 (QHD)", width: 2560, height: 1440 },
  { id: "3200x900", label: "3200 × 900 (Ultrawide)", width: 3200, height: 900 },
];

const SCALE_OPTIONS: readonly number[] = [1, 1.5, 2];

const GIFT_HAT_LABELS: Readonly<Record<WorldAdmiralHat, { readonly ko: string; readonly en: string }>> = {
  admiral: { ko: "제독 모자", en: "Admiral Cap" },
  crown: { ko: "황금 왕관", en: "Gold Crown" },
  explorer: { ko: "탐험가 모자", en: "Explorer Hat" },
  flower_crown: { ko: "들꽃 화관", en: "Wildflower Crown" },
  none: { ko: "모자 없음", en: "No Hat" },
};

const WEATHER_MODE_LABELS: Readonly<Record<WorldWeatherMode, { readonly ko: string; readonly en: string }>> = {
  clear: { ko: "맑음", en: "Clear" },
  sakura: { ko: "벚꽃", en: "Sakura" },
  rain: { ko: "비", en: "Rain" },
  snow: { ko: "눈 (산타모자)", en: "Snow (Santa Hat)" },
};

const HARNESS_ROAM_SEED = 0x5f3759df;
const HARNESS_LONG_DELAY_MS = 3_600_000;
const HARNESS_WALK_SPEED_PX_PER_SEC = 20;
const HARNESS_TELEMETRY_MS = 100;
const HARNESS_ARM_HOLD_MS = 200;

interface ReplayOutcome {
  readonly targetCommodoreId: string;
  readonly point: { readonly x: number; readonly y: number };
  readonly observedHoveredId: string | null;
  readonly observedPassthrough: boolean;
  readonly preserved: boolean;
  readonly steps: readonly ReplayEventStep[];
  readonly at: number;
}

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampDimension(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(320, Math.min(3840, Math.round(raw)));
}

function formatReplaySteps(steps: readonly ReplayEventStep[]): string {
  return steps.map((step) => `${step.target}:${step.type}`).join(" -> ");
}

export function HarnessApp() {
  const [roster, setRoster] = useState<HarnessRoster>(() => getDefaultHarnessRoster());
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [mountGeneration, setMountGeneration] = useState(0);

  const [bgPreset, setBgPreset] = useState<BackgroundPreset>("dark-desktop");
  const [monitorPresetId, setMonitorPresetId] = useState<string>("960x540");
  const [monitorWidth, setMonitorWidth] = useState<number>(960);
  const [monitorHeight, setMonitorHeight] = useState<number>(540);
  const [scaleFactor, setScaleFactor] = useState<number>(1);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [locale, setLocale] = useState<"ko" | "en">("ko");
  const [multiConnectionEnabled, setMultiConnectionEnabled] = useState(false);
  const [batteryStillActive, setBatteryStillActive] = useState(false);
  const [autonomousRoamEnabled, setAutonomousRoamEnabled] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return new URLSearchParams(window.location.search).get("autonomous") === "1";
    } catch {
      return false;
    }
  });

  const [targetCommodoreId, setTargetCommodoreId] = useState<string>(
    () => roster.commodores[1]?.commodoreId ?? roster.commodores[0]?.commodoreId ?? "",
  );
  const [injectedStates, setInjectedStates] = useState<Readonly<Record<string, HarnessCommodoreStateKind>>>({});
  const [injectedGifts, setInjectedGifts] = useState<Readonly<Record<string, WorldAdmiralHat>>>({});
  const [admiralHat, setAdmiralHat] = useState<WorldAdmiralHat>("admiral");
  const [weatherMode, setWeatherMode] = useState<WorldWeatherMode>(DEFAULT_WORLD_WEATHER_MODE);

  const [bridgeSnapshot, setBridgeSnapshot] = useState<HarnessBridgeSnapshot>({
    lastConsoleTarget: null,
    selectionRequests: [],
    selectionCount: 0,
    lastSelectedCommodoreId: null,
    selectedCommodoreId: null,
    chatAnchor: null,
    pointerPassthrough: true,
    lastExternalPointer: null,
    actorPositions: {},
    preferences: { ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES },
    displays: [],
    powerPaused: false,
  });
  const [perfStats, setPerfStats] = useState<CompanionRenderPerfStats | null>(null);
  const [replayArmed, setReplayArmed] = useState(false);
  const [replayOutcome, setReplayOutcome] = useState<ReplayOutcome | null>(null);

  const fitAreaRef = useRef<HTMLDivElement>(null);
  // Scale the preview, not the simulated work area or its framebuffer.
  useLayoutEffect(() => {
    const box = fitAreaRef.current;
    if (!box) return;
    const fit = () => box.style.setProperty("--stage-fit", String(Math.min(
      1, box.clientWidth / monitorWidth, box.clientHeight / monitorHeight,
    )));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [monitorWidth, monitorHeight]);

  const overlayHostRef = useRef<HTMLDivElement | null>(null);
  const overlayHandleRef = useRef<CompanionOverlayDocumentHandle | null>(null);
  const runtimeRef = useRef<Companion3dRuntimeHandle | null>(null);
  const bridgeRef = useRef<HarnessBridgeController | null>(null);
  const transportRef = useRef<HarnessTransportController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const externalPointerActiveRef = useRef(false);
  const replayTriggerPosRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const lastUserPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const replayArmedRef = useRef(false);
  replayArmedRef.current = replayArmed;
  const armHoverSinceRef = useRef<number | null>(null);

  const workArea: CompanionWorkArea = useMemo(
    () => ({
      x: 0,
      y: 0,
      width: monitorWidth,
      height: monitorHeight,
      scaleFactor,
    }),
    [monitorWidth, monitorHeight, scaleFactor],
  );

  const latestSettingsRef = useRef({ workArea, theme, locale, batteryStillActive });
  latestSettingsRef.current = { workArea, theme, locale, batteryStillActive };

  const movingActorId = useMemo(
    () => roster.commodores[1]?.commodoreId ?? roster.commodores[0]?.commodoreId ?? null,
    [roster],
  );
  const movingActorIdRef = useRef<string | null>(movingActorId);
  movingActorIdRef.current = movingActorId;

  const isKo = locale === "ko";

  // Keep targetCommodoreId valid when roster changes.
  useEffect(() => {
    const valid = roster.commodores.some((entry) => entry.commodoreId === targetCommodoreId);
    if (!valid) {
      setTargetCommodoreId(roster.commodores[1]?.commodoreId ?? roster.commodores[0]?.commodoreId ?? "");
    }
  }, [roster, targetCommodoreId]);

  const executePointerExitReplay = useCallback(
    (triggerClientPos: { readonly x: number; readonly y: number } | null): void => {
      const handle = overlayHandleRef.current;
      const bridge = bridgeRef.current;
      const hostEl = overlayHostRef.current;
      if (!handle || !bridge || !hostEl) return;

      const beforePerf = handle.mount.getPerfStats();
      if (!beforePerf || beforePerf.actors.length === 0) return;

      const preferredId = movingActorIdRef.current;
      const targetActor =
        (preferredId ? beforePerf.actors.find((actor) => actor.commodoreId === preferredId) : undefined)
        ?? beforePerf.actors[1]
        ?? beforePerf.actors[0];
      if (!targetActor) return;

      const targetEl = hostEl.querySelector<HTMLElement>("canvas.companion-overlay-canvas") ?? hostEl;
      const replayResult = replayPointerExit({
        target: targetEl,
        emitPointerChanged: bridge.emitPointerChanged,
        point: { x: targetActor.hitX, y: targetActor.hitY },
      });

      externalPointerActiveRef.current = true;
      replayTriggerPosRef.current = triggerClientPos;

      const readObserved = (): ReplayOutcome | null => {
        const afterPerf = handle.mount.getPerfStats();
        if (!afterPerf) return null;
        setPerfStats(afterPerf);
        const observedHoveredId = afterPerf.hoveredCommodoreId;
        const observedPassthrough = afterPerf.pointerPassthrough;
        return {
          targetCommodoreId: targetActor.commodoreId,
          point: replayResult.point,
          observedHoveredId,
          observedPassthrough,
          preserved: observedHoveredId === targetActor.commodoreId && observedPassthrough === false,
          steps: replayResult.steps,
          at: Date.now(),
        };
      };

      const immediate = readObserved();
      if (immediate) {
        setReplayOutcome(immediate);
      }

      // Re-confirm on the next animation frame while external pointer remains active.
      requestAnimationFrame(() => {
        if (!externalPointerActiveRef.current || overlayHandleRef.current !== handle) return;
        const settled = readObserved();
        if (settled) {
          setReplayOutcome(settled);
        }
      });
    },
    [],
  );

  // Mount the real Desktop companion overlay document with in-memory transport & fake bridge.
  useEffect(() => {
    const hostEl = overlayHostRef.current;
    if (!hostEl) return undefined;

    const initial = latestSettingsRef.current;
    const transportCtrl = createHarnessTransport(roster);
    const bridgeCtrl = createHarnessBridge({
      workArea: initial.workArea,
      theme: initial.theme,
      locale: initial.locale,
      connections: multiConnectionEnabled
        ? [
            { id: "companion-harness-local", kind: "home", label: "Home" },
            { id: "companion-harness-remote", kind: "remote", label: "Remote-1" },
          ]
        : undefined,
    });

    transportRef.current = transportCtrl;
    bridgeRef.current = bridgeCtrl;
    externalPointerActiveRef.current = false;
    replayTriggerPosRef.current = null;
    armHoverSinceRef.current = null;

    setBridgeSnapshot(bridgeCtrl.getSnapshot());
    const unsubscribeSnapshot = bridgeCtrl.subscribeSnapshot((snap) => {
      setBridgeSnapshot(snap);
    });

    // 고칠 것 11: 리마운트 시 이전 microtask unmount 완료 전 같은 hostEl에 createRoot()를
    // 재호출하던 경고를 막기 위해 마운트 세대마다 독립 자식 컨테이너를 만들어 붙이고 정리 시 즉시 분리한다.
    const mountEl = document.createElement("div");
    mountEl.style.position = "relative";
    mountEl.style.width = "100%";
    mountEl.style.height = "100%";
    hostEl.appendChild(mountEl);

    const seededRandom = createSeededRandom(HARNESS_ROAM_SEED);
    const docHandle = mountCompanionOverlayDocument(mountEl, bridgeCtrl.bridge, {
      transport: transportCtrl.transport,
      initialRoamDelayMs: autonomousRoamEnabled ? 600 : HARNESS_LONG_DELAY_MS,
      roamConfig: autonomousRoamEnabled
        ? {
            random: seededRandom,
          }
        : {
            walkSpeedPxPerSec: HARNESS_WALK_SPEED_PX_PER_SEC,
            restMinMs: HARNESS_LONG_DELAY_MS,
            restMaxMs: HARNESS_LONG_DELAY_MS,
            random: seededRandom,
          },
      onRuntimeReady(rt) {
        runtimeRef.current = rt;
      },
    });
    overlayHandleRef.current = docHandle;
    if (initial.batteryStillActive) {
      docHandle.mount.update({ batteryStillActive: true });
    }

    // Real pointer movement cleans up any stale external cursor emitted by prior replay
    // before CompanionOverlayStage's bubble-phase window pointermove handler runs.
    const onCapturePointerMove = (event: PointerEvent): void => {
      lastUserPointerRef.current = { x: event.clientX, y: event.clientY };
      if (!externalPointerActiveRef.current) return;
      const origin = replayTriggerPosRef.current;
      const movedEnough =
        origin === null || Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 4;
      if (!movedEnough) return;
      externalPointerActiveRef.current = false;
      replayTriggerPosRef.current = null;
      replayExternalPointerExit(bridgeCtrl.emitPointerChanged);
    };
    window.addEventListener("pointermove", onCapturePointerMove, { capture: true, passive: true });

    const intervalId = window.setInterval(() => {
      const stats = docHandle.mount.getPerfStats();
      if (!stats) return;
      setPerfStats(stats);

      const rt = runtimeRef.current;
      const secondId = movingActorIdRef.current;
      if (!autonomousRoamEnabled && rt && secondId && roster.commodores.length >= 2) {
        const secondActor = stats.actors.find((actor) => actor.commodoreId === secondId);
        if (
          secondActor
          && !secondActor.moving
          && !secondActor.dragging
          && !secondActor.needsAttention
          && stats.selectedCommodoreId !== secondId
          && stats.hoveredCommodoreId !== secondId
        ) {
          rt.triggerActorBehavior(secondId, "walk");
        }
      }

      if (replayArmedRef.current && secondId) {
        if (stats.hoveredCommodoreId === secondId) {
          const now = Date.now();
          if (armHoverSinceRef.current === null) {
            armHoverSinceRef.current = now;
          } else if (now - armHoverSinceRef.current >= HARNESS_ARM_HOLD_MS) {
            armHoverSinceRef.current = null;
            replayArmedRef.current = false;
            setReplayArmed(false);
            executePointerExitReplay(lastUserPointerRef.current);
          }
        } else {
          armHoverSinceRef.current = null;
        }
      } else {
        armHoverSinceRef.current = null;
      }
    }, HARNESS_TELEMETRY_MS);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("pointermove", onCapturePointerMove, { capture: true });
      unsubscribeSnapshot();
      if (externalPointerActiveRef.current) {
        externalPointerActiveRef.current = false;
        replayExternalPointerExit(bridgeCtrl.emitPointerChanged);
      }
      transportCtrl.closeStreams();
      if (overlayHandleRef.current === docHandle) overlayHandleRef.current = null;
      if (bridgeRef.current === bridgeCtrl) bridgeRef.current = null;
      if (transportRef.current === transportCtrl) transportRef.current = null;
      runtimeRef.current = null;
      mountEl.remove();
      queueMicrotask(() => {
        docHandle.dispose();
      });
    };
  }, [roster, mountGeneration, multiConnectionEnabled, autonomousRoamEnabled, executePointerExitReplay]);

  // Propagate display, theme, and locale updates via real bridge events without remounting.
  useEffect(() => {
    bridgeRef.current?.emitDisplayChanged(workArea);
  }, [workArea]);

  useEffect(() => {
    bridgeRef.current?.emitThemeChanged(theme);
  }, [theme]);

  useEffect(() => {
    bridgeRef.current?.emitLocaleChanged(locale);
  }, [locale]);

  useEffect(() => {
    overlayHandleRef.current?.mount.update({ batteryStillActive });
  }, [batteryStillActive]);

  const handleTriggerCommandReaction = (kind: CompanionCommandReactionKind): void => {
    const rt = runtimeRef.current;
    if (!rt || !targetCommodoreId) return;
    rt.triggerCommandReaction(targetCommodoreId, kind);
  };

  const handleMonitorPresetChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const presetId = event.target.value;
    setMonitorPresetId(presetId);
    const matched = MONITOR_PRESETS.find((preset) => preset.id === presetId);
    if (matched) {
      setMonitorWidth(matched.width);
      setMonitorHeight(matched.height);
    }
  };

  const handleMonitorWidthChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = clampDimension(Number(event.target.value), monitorWidth);
    setMonitorPresetId("custom");
    setMonitorWidth(next);
  };

  const handleMonitorHeightChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = clampDimension(Number(event.target.value), monitorHeight);
    setMonitorPresetId("custom");
    setMonitorHeight(next);
  };

  const handleInjectState = (kind: HarnessCommodoreStateKind): void => {
    if (!targetCommodoreId || !transportRef.current) return;
    transportRef.current.setCommodoreState(targetCommodoreId, kind);
    setInjectedStates((prev) => ({ ...prev, [targetCommodoreId]: kind }));
  };

  const setTargetGift = (value: string): void => {
    const transport = transportRef.current;
    if (!transport || !targetCommodoreId || (value !== "" && !isWorldAdmiralHat(value))) return;
    const nextHat: WorldAdmiralHat | null = value === "" ? null : value;
    transport.setCommodoreGiftHat(targetCommodoreId, nextHat);
    setInjectedGifts((prev) => {
      const next = { ...prev };
      if (nextHat === null) delete next[targetCommodoreId];
      else next[targetCommodoreId] = nextHat;
      return next;
    });
  };

  const handleWeatherModeChange = (value: string): void => {
    if (!isWorldWeatherMode(value) || !transportRef.current) return;
    transportRef.current.setWeatherMode(value);
    setWeatherMode(value);
  };

  const handleSelectCommodore = (commodoreId: string): void => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    const actor = perfStats?.actors.find((row) => row.commodoreId === commodoreId);
    const entry = roster.commodores.find((row) => row.commodoreId === commodoreId);
    setTargetCommodoreId(commodoreId);
    bridge.emitChatTargetChanged({
      open: true,
      commodoreId,
      connectionId: bridge.bridge.bootstrap.homeConnectionId,
      anchor: actor ? { x: Math.round(actor.hitX), y: Math.round(actor.hitY) } : undefined,
      displayLabel: actor?.name ?? entry?.label ?? commodoreId,
    });
  };

  const handleClearSelection = (): void => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    bridge.emitChatTargetChanged({
      open: false,
      commodoreId: null,
      connectionId: bridge.bridge.bootstrap.homeConnectionId,
    });
  };

  const remountScene = useCallback((nextRoster?: HarnessRoster): void => {
    const activeRoster = nextRoster ?? roster;
    if (bridgeRef.current) {
      replayExternalPointerExit(bridgeRef.current.emitPointerChanged);
    }
    externalPointerActiveRef.current = false;
    replayTriggerPosRef.current = null;
    armHoverSinceRef.current = null;
    setReplayArmed(false);
    setReplayOutcome(null);
    setInjectedStates({});
    setInjectedGifts({});
    setWeatherMode(DEFAULT_WORLD_WEATHER_MODE);
    setTargetCommodoreId(
      activeRoster.commodores[1]?.commodoreId ?? activeRoster.commodores[0]?.commodoreId ?? "",
    );
    if (nextRoster) {
      setRoster(nextRoster);
    }
    setMountGeneration((gen) => gen + 1);
  }, [roster]);

  const handleReset = (): void => {
    remountScene();
  };

  const handleRosterFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseHarnessRosterJson(text, file.name);
      if (!parsed.ok) {
        setRosterError(parsed.error);
        return;
      }
      setRosterError(null);
      remountScene(parsed.roster);
    } catch (err) {
      setRosterError(err instanceof Error ? err.message : "Failed to read selected JSON file.");
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleRestoreDefaultRoster = (): void => {
    setRosterError(null);
    remountScene(getDefaultHarnessRoster());
  };

  const handleReplayRunClick = (event: MouseEvent<HTMLButtonElement>): void => {
    setReplayArmed(false);
    armHoverSinceRef.current = null;
    executePointerExitReplay({ x: event.clientX, y: event.clientY });
  };

  const handleReplayArmClick = (): void => {
    setReplayArmed((prev) => {
      const next = !prev;
      if (next) {
        setReplayOutcome(null);
      }
      return next;
    });
    armHoverSinceRef.current = null;
  };

  const replayResultState = replayArmed
    ? "armed"
    : replayOutcome
      ? replayOutcome.preserved
        ? "pass"
        : "fail"
      : "idle";

  const activeTargetState: HarnessCommodoreStateKind = injectedStates[targetCommodoreId] ?? "idle";
  const activeHomeConnId = bridgeRef.current?.bridge.bootstrap.homeConnectionId ?? "companion-harness-local";
  const activeTargetGift: WorldAdmiralHat | undefined = targetCommodoreId
    ? injectedGifts[targetCommodoreId]
    : undefined;

  return (
    <div className="companion-harness-shell" data-theme={theme}>
      <main className="companion-harness-stage-pane">
        <header className="companion-harness-stage-header">
          <h1 className="companion-harness-title">
            {isKo ? "컴패니언 브라우저 하네스" : "Companion Browser Harness"}
          </h1>
          <div className="companion-harness-stage-meta">
            <span className="companion-harness-pill">
              {workArea.width} × {workArea.height} @ {workArea.scaleFactor}x
            </span>
            <span className="companion-harness-pill">
              {isKo ? `테마 ${theme}` : `Theme ${theme}`}
            </span>
            <span className="companion-harness-pill">
              {isKo ? `언어 ${locale}` : `Locale ${locale}`}
            </span>
            <span className="companion-harness-pill" data-testid="harness-roster-summary">
              {roster.sourceLabel} ({roster.commodores.length})
            </span>
          </div>
        </header>

        <div ref={fitAreaRef} className="companion-harness-fit-area">
          <div
            className="companion-harness-stage-viewport"
            data-testid="harness-stage-viewport"
            data-harness-bg={bgPreset}
            data-work-area-width={workArea.width}
            data-work-area-height={workArea.height}
            data-scale-factor={workArea.scaleFactor}
            style={{ width: workArea.width, height: workArea.height }}
          >
            <div
              key={mountGeneration}
              ref={overlayHostRef}
              className="companion-harness-overlay-host"
              data-testid="harness-overlay-host"
            />
            {bridgeSnapshot.chatAnchor && (
              <div
                className="companion-harness-chat-anchor"
                data-testid="harness-chat-anchor"
                data-anchor-placement={bridgeSnapshot.chatAnchor.y > workArea.height - 76 ? "side" : "below"}
                style={{ left: bridgeSnapshot.chatAnchor.x, top: bridgeSnapshot.chatAnchor.y }}
              >
                {bridgeSnapshot.chatAnchor.displayLabel} ({bridgeSnapshot.chatAnchor.commodoreId}) @{" "}
                {bridgeSnapshot.chatAnchor.x},{bridgeSnapshot.chatAnchor.y}
              </div>
            )}
          </div>
        </div>
      </main>

      <aside className="companion-harness-panel">
        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "장면 초기화 · 이탈 재생 (PR #2916)" : "Scene Reset & Exit Replay (PR #2916)"}
          </h2>
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn companion-harness-btn-primary"
              data-testid="harness-reset"
              onClick={handleReset}
            >
              {isKo ? "장면 초기화" : "Reset Scene"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-replay-run"
              onClick={handleReplayRunClick}
            >
              {isKo ? "둘째 위 이탈 재생" : "Replay Exit on 2nd"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-replay-arm"
              data-active={replayArmed ? "true" : "false"}
              onClick={handleReplayArmClick}
            >
              {replayArmed
                ? isKo
                  ? "호버 대기 중…"
                  : "Armed (hover 2nd)…"
                : isKo
                  ? "호버 시 자동 재생"
                  : "Arm on Hover"}
            </button>
          </div>
          <div
            className="companion-harness-replay-box"
            data-testid="harness-replay-status"
            data-replay-result={replayResultState}
          >
            {replayArmed ? (
              <span>
                {isKo
                  ? `대기 중: ${movingActorId ?? "-"} 위에 실제 포인터를 올리면 이탈 신호를 재생합니다.`
                  : `Armed: hover real pointer over ${movingActorId ?? "-"} to replay exit signals.`}
              </span>
            ) : replayOutcome ? (
              <>
                <strong>
                  {replayOutcome.preserved ? "PASS" : "FAIL"} · target={replayOutcome.targetCommodoreId} @ (
                  {Math.round(replayOutcome.point.x)}, {Math.round(replayOutcome.point.y)})
                </strong>
                <span>
                  hovered={replayOutcome.observedHoveredId ?? "null"} · passthrough=
                  {String(replayOutcome.observedPassthrough)}
                </span>
                <span>{formatReplaySteps(replayOutcome.steps)}</span>
              </>
            ) : (
              <span>
                {isKo ? "이탈 재생 대기 전" : "Idle"}
              </span>
            )}
          </div>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "선택 요청 기록 · 실시간 호버" : "Selection Requests & Live Hover"}
          </h2>
          {bridgeSnapshot.lastConsoleTarget && (
            <div data-testid="harness-console-target">
              {isKo ? "콘솔 열기" : "Open Console"} · {bridgeSnapshot.lastConsoleTarget.connectionId} / {bridgeSnapshot.lastConsoleTarget.surface ?? bridgeSnapshot.lastConsoleTarget.commodoreId}
            </div>
          )}
          <div className="companion-harness-stat-grid">
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "선택 요청 횟수" : "Selection Count"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-selection-count">
                {bridgeSnapshot.selectionCount}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "마지막 선택 ID" : "Last Selected ID"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-last-selected-id">
                {bridgeSnapshot.lastSelectedCommodoreId ?? "none"}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "현재 호버 ID (perf)" : "Hovered ID (perf)"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-hovered-id">
                {perfStats?.hoveredCommodoreId ?? "none"}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "클릭 통과 (perf)" : "Passthrough (perf)"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-passthrough">
                {String(perfStats?.pointerPassthrough ?? bridgeSnapshot.pointerPassthrough)}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "목표 FPS / 절전" : "Target FPS / Idle"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-target-fps">
                {perfStats
                  ? `${perfStats.targetFps}fps${perfStats.idleThrottled ? " (idle)" : ""}`
                  : "-"}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "렌더 / rAF" : "Rendered / rAF"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-render-ratio">
                {perfStats ? `${perfStats.framesRendered} / ${perfStats.rafTicks}` : "-"}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "compileAsync / 배터리" : "compileAsync / Battery"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-compile-battery">
                {perfStats
                  ? `${String(perfStats.compileAsyncDone === true)} / ${String(perfStats.batteryStillActive === true)}`
                  : "-"}
              </span>
            </div>
          </div>
          <ul className="companion-harness-log" data-testid="harness-selection-log">
            {bridgeSnapshot.selectionRequests.length === 0 ? (
              <li>{isKo ? "선택 요청 기록 없음" : "No selection requests recorded"}</li>
            ) : (
              bridgeSnapshot.selectionRequests.map((record) => (
                <li key={record.seq}>
                  #{record.seq} {record.admiral ? `Admiral / ${record.openMode ?? "chat"}` : record.commodoreId} ({record.displayLabel}) @ {record.anchor.x},
                  {record.anchor.y}
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">{isKo ? "제독" : "Admiral"}</h2>
          <div className="companion-harness-btn-row">
            <button type="button" className="companion-harness-btn" data-testid="harness-summon"
              onClick={() => bridgeRef.current?.summon()}>
              Alt+Shift+M
            </button>
            {(["idle", "working", "complete", "attention", "off"] as const).map(state => (
              <button key={state} type="button" className="companion-harness-btn"
                data-testid={`harness-admiral-${state}`}
                onClick={() => transportRef.current?.setAdmiral(state === "off" ? null : state)}>
                {state}
              </button>
            ))}
          </div>
          <div className="companion-harness-btn-row">
            {(["tumble", "spin", "barrel_roll", "star_hop", "wave"] as const).map(trick => (
              <button key={trick} type="button" className="companion-harness-btn"
                data-testid={`harness-admiral-${trick}`}
                disabled={!perfStats?.actors.some(a => a.commodoreId === COMPANION_ADMIRAL_ACTOR_ID && a.state === "idle")}
                onClick={() => runtimeRef.current?.triggerActorBehavior(COMPANION_ADMIRAL_ACTOR_ID, trick, activeHomeConnId)}>
                {trick}
              </button>
            ))}
          </div>
          <label className="companion-harness-field">
            <span>{isKo ? "제독 모자" : "Admiral Hat"}</span>
            <select
              data-testid="harness-admiral-hat"
              value={admiralHat}
              onChange={(event) => {
                const next = event.target.value as WorldAdmiralHat;
                setAdmiralHat(next);
                transportRef.current?.setAdmiralHat(next);
              }}
            >
              {WORLD_ADMIRAL_HATS.map((hat) => (
                <option key={hat} value={hat}>
                  {isKo ? GIFT_HAT_LABELS[hat].ko : GIFT_HAT_LABELS[hat].en} ({hat})
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "사령관 선택 · 상태 · 선물" : "Commodore Selection, State & Gift"}
          </h2>
          <label className="companion-harness-field">
            <span>{isKo ? "대상 사령관" : "Target Commodore"}</span>
            <select
              data-testid="harness-target-commodore"
              value={targetCommodoreId}
              onChange={(event) => setTargetCommodoreId(event.target.value)}
            >
              {roster.commodores.map((entry) => (
                <option key={entry.commodoreId} value={entry.commodoreId}>
                  {entry.label} ({entry.commodoreId} · base {entry.base})
                </option>
              ))}
            </select>
          </label>
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-idle"
              data-active={activeTargetState === "idle" ? "true" : "false"}
              onClick={() => handleInjectState("idle")}
            >
              {isKo ? "대기 중" : "Idle"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-working"
              data-active={activeTargetState === "working" ? "true" : "false"}
              onClick={() => handleInjectState("working")}
            >
              {isKo ? "작업 중 (리듬)" : "Working (rhythm)"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-working-edit"
              data-active={activeTargetState === "working-edit" ? "true" : "false"}
              onClick={() => handleInjectState("working-edit")}
            >
              {isKo ? "작업 중 (edit)" : "Working (edit)"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-question"
              data-active={activeTargetState === "question" ? "true" : "false"}
              onClick={() => handleInjectState("question")}
            >
              {isKo ? "질문" : "Question"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-approval"
              data-active={activeTargetState === "approval" ? "true" : "false"}
              onClick={() => handleInjectState("approval")}
            >
              {isKo ? "승인" : "Approval"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-both"
              data-active={activeTargetState === "both" ? "true" : "false"}
              onClick={() => handleInjectState("both")}
            >
              {isKo ? "질문+승인" : "Ask+Approval"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-tool-approval"
              data-active={activeTargetState === "tool-approval" ? "true" : "false"}
              onClick={() => handleInjectState("tool-approval")}
            >
              {isKo ? "도구 승인" : "Tool Approval"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-state-error"
              data-active={activeTargetState === "error" ? "true" : "false"}
              onClick={() => handleInjectState("error")}
            >
              {isKo ? "오류" : "Error"}
            </button>
          </div>
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-gather-edge"
              onClick={() => bridgeRef.current?.emitLayoutCommand("gather-to-edge")}
            >
              {isKo ? "가장자리로 모으기" : "Gather to Edge"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-reset-positions"
              onClick={() => bridgeRef.current?.emitLayoutCommand("reset-positions")}
            >
              {isKo ? "배치 초기화" : "Reset Positions"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-multi-conn-toggle"
              data-active={multiConnectionEnabled ? "true" : "false"}
              onClick={() => setMultiConnectionEnabled((prev) => !prev)}
            >
              {isKo ? "다중 서버 (H1)" : "Multi-Server (H1)"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-autonomous-toggle"
              data-active={autonomousRoamEnabled ? "true" : "false"}
              onClick={() => setAutonomousRoamEnabled((prev) => !prev)}
            >
              {isKo ? "자율 산책·교류 (H1)" : "Autonomous Stroll (H1)"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-power-paused-toggle"
              data-active={bridgeSnapshot.powerPaused ? "true" : "false"}
              onClick={() => bridgeRef.current?.emitPowerPaused(!bridgeSnapshot.powerPaused)}
            >
              {isKo ? "잠금·절전 정지 (0Hz)" : "Power Paused (0Hz)"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-battery-still-toggle"
              data-active={batteryStillActive ? "true" : "false"}
              onClick={() => setBatteryStillActive((prev) => !prev)}
            >
              {isKo ? "배터리 절전 힌트 (P2)" : "Battery Saver Hint (P2)"}
            </button>
          </div>
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-reaction-cheer"
              disabled={!targetCommodoreId}
              onClick={() => handleTriggerCommandReaction("cheer")}
            >
              {isKo ? "V1 반응: cheer" : "V1 Reaction: cheer"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-reaction-clap"
              disabled={!targetCommodoreId}
              onClick={() => handleTriggerCommandReaction("clap")}
            >
              {isKo ? "V1 반응: clap" : "V1 Reaction: clap"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-reaction-wave"
              disabled={!targetCommodoreId}
              onClick={() => handleTriggerCommandReaction("wave")}
            >
              {isKo ? "V1 반응: wave" : "V1 Reaction: wave"}
            </button>
          </div>
          <label className="companion-harness-field">
            <span>{isKo ? "월드 날씨" : "World Weather"}</span>
            <select
              data-testid="harness-weather-select"
              value={weatherMode}
              onChange={(event) => handleWeatherModeChange(event.target.value)}
            >
              {WORLD_WEATHER_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {isKo ? WEATHER_MODE_LABELS[mode].ko : WEATHER_MODE_LABELS[mode].en} ({mode})
                </option>
              ))}
            </select>
          </label>
          <label className="companion-harness-field">
            <span>{isKo ? "선물 / 모자" : "Gift / Hat"}</span>
            <select
              data-testid="harness-gift-select"
              value={activeTargetGift ?? ""}
              disabled={!targetCommodoreId}
              onChange={(event) => setTargetGift(event.target.value)}
            >
              <option value="">{isKo ? "기본 외형" : "Default"}</option>
              {WORLD_ADMIRAL_HATS.map((hat) => (
                <option key={hat} value={hat}>
                  {isKo ? GIFT_HAT_LABELS[hat].ko : GIFT_HAT_LABELS[hat].en} ({hat})
                </option>
              ))}
            </select>
          </label>
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-gift-reset"
              disabled={!targetCommodoreId || activeTargetGift === undefined}
              onClick={() => setTargetGift("")}
            >
              {isKo ? "이 캐릭터 선물 초기화" : "Reset Character Gift"}
            </button>
          </div>
          <div className="companion-harness-btn-row">
            {roster.commodores.map((entry) => (
              <button
                key={entry.commodoreId}
                type="button"
                className="companion-harness-btn"
                data-testid={`harness-select-commodore-${entry.commodoreId}`}
                data-active={bridgeSnapshot.selectedCommodoreId === entry.commodoreId ? "true" : "false"}
                onClick={() => handleSelectCommodore(entry.commodoreId)}
              >
                {entry.label}
              </button>
            ))}
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-clear-selection"
              onClick={handleClearSelection}
            >
              {isKo ? "선택 해제" : "Clear Selection"}
            </button>
          </div>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "배경 · 모니터 · 테마 · 언어" : "Background, Monitor, Theme & Locale"}
          </h2>
          <div className="companion-harness-grid-2">
            <label className="companion-harness-field">
              <span>{isKo ? "배경 대역" : "Background"}</span>
              <select
                data-testid="harness-bg-select"
                value={bgPreset}
                onChange={(event) => setBgPreset(event.target.value as BackgroundPreset)}
              >
                <option value="dark-desktop">{isKo ? "다크 데스크톱" : "Dark Desktop"}</option>
                <option value="light-desktop">{isKo ? "라이트 데스크톱" : "Light Desktop"}</option>
                <option value="wallpaper-grid">{isKo ? "격자 패턴" : "Wallpaper Grid"}</option>
                <option value="high-contrast">{isKo ? "고대비 반반" : "High Contrast Split"}</option>
              </select>
            </label>

            <label className="companion-harness-field">
              <span>{isKo ? "배율 (DPR)" : "Scale Factor"}</span>
              <select
                data-testid="harness-scale-select"
                value={String(scaleFactor)}
                onChange={(event) => setScaleFactor(Number(event.target.value) || 1)}
              >
                {SCALE_OPTIONS.map((scale) => (
                  <option key={scale} value={String(scale)}>
                    {scale}x
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="companion-harness-field">
            <span>{isKo ? "모니터 프리셋" : "Monitor Preset"}</span>
            <select
              data-testid="harness-monitor-select"
              value={monitorPresetId}
              onChange={handleMonitorPresetChange}
            >
              {MONITOR_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
              <option value="custom">{isKo ? "사용자 지정" : "Custom"}</option>
            </select>
          </label>

          <div className="companion-harness-grid-2">
            <label className="companion-harness-field">
              <span>{isKo ? "너비 (px)" : "Width (px)"}</span>
              <input
                type="number"
                min={320}
                max={3840}
                step={10}
                data-testid="harness-monitor-width"
                value={monitorWidth}
                onChange={handleMonitorWidthChange}
              />
            </label>
            <label className="companion-harness-field">
              <span>{isKo ? "높이 (px)" : "Height (px)"}</span>
              <input
                type="number"
                min={240}
                max={2160}
                step={10}
                data-testid="harness-monitor-height"
                value={monitorHeight}
                onChange={handleMonitorHeightChange}
              />
            </label>
          </div>

          <div className="companion-harness-grid-2">
            <label className="companion-harness-field">
              <span>{isKo ? "테마" : "Theme"}</span>
              <select
                data-testid="harness-theme-select"
                value={theme}
                onChange={(event) => setTheme(event.target.value === "light" ? "light" : "dark")}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </label>
            <label className="companion-harness-field">
              <span>{isKo ? "언어" : "Locale"}</span>
              <select
                data-testid="harness-locale-select"
                value={locale}
                onChange={(event) => setLocale(event.target.value === "en" ? "en" : "ko")}
              >
                <option value="ko">한국어 (ko)</option>
                <option value="en">English (en)</option>
              </select>
            </label>
          </div>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "외부 명단 JSON (로컬 파일 전용)" : "External Roster JSON (Local File Only)"}
          </h2>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="companion-harness-file-input"
            data-testid="harness-roster-file"
            onChange={(event) => {
              void handleRosterFileChange(event);
            }}
          />
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-roster-default"
              onClick={handleRestoreDefaultRoster}
            >
              {isKo ? "기본 명단 (A·B) 복원" : "Restore Default (A/B)"}
            </button>
          </div>
          {rosterError && (
            <div className="companion-harness-error" data-testid="harness-roster-error">
              {rosterError}
            </div>
          )}
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "액터 실시간 상태 (getPerfStats)" : "Live Actor Telemetry (getPerfStats)"}
          </h2>
          <ul className="companion-harness-log" data-testid="harness-actors-status">
            {perfStats && perfStats.actors.length > 0 ? (
              perfStats.actors.map((actor) => {
                const actorGift = actor.hat ?? undefined;
                return (
                  <li
                    key={actor.actorKey ?? actor.commodoreId}
                    data-testid={`harness-actor-${actor.commodoreId}`}
                    data-moving={actor.moving ? "true" : "false"}
                    data-state={actor.state}
                    data-behavior={actor.behaviorKind}
                    data-reaction={actor.reactionKind ?? ""}
                    data-hat={actor.hat ?? ""}
                    data-weather={actor.weatherMode ?? ""}
                  >
                    <strong>{actor.name}</strong> ({actor.commodoreId}) ·{" "}
                    {actor.moving ? "moving" : "idle"} · {actor.behaviorKind} · state={actor.state}
                    {actor.reactionKind ? ` · reaction=${actor.reactionKind}` : ""}
                    {actorGift ? ` · gift=${actorGift}` : ""}
                    {actor.weatherMode ? ` · weather=${actor.weatherMode}` : ""} · {actor.worldAnim}/{actor.expression} ·
                    hit=({Math.round(actor.hitX)},{Math.round(actor.hitY)})
                  </li>
                );
              })
            ) : (
              <li>{isKo ? "렌더러 초기화 대기 중…" : "Waiting for overlay renderer…"}</li>
            )}
          </ul>
        </section>
      </aside>
    </div>
  );
}
