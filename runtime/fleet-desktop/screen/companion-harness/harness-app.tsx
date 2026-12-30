import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { WORLD_ADMIRAL_HATS, type WorldAdmiralHat } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type {
  Companion3dRuntimeHandle,
  CompanionRenderPerfStats,
  CompanionWorkArea,
  QuickAdmiralBubbleMessage,
} from "@fleet-console/screen/companion";

import {
  mountCompanionOverlayDocument,
  type CompanionOverlayDocumentHandle,
} from "../companion-overlay";
import { createHarnessBridge, type HarnessBridgeController, type HarnessBridgeSnapshot } from "./bridge";
import "./companion-harness.css";
import { QUICK_BUBBLE_PRESETS, QuickBubblesPreview, type QuickBubblePreset } from "./quick-bubbles-preview";
import { replayExternalPointerExit, replayPointerExit, type ReplayEventStep } from "./replay";
import { createHarnessTransport, HARNESS_COMMODORE, HARNESS_HOME_CONNECTION_ID, HARNESS_REPLIES, type HarnessNotices, type HarnessReply, type HarnessTransportController } from "./transport";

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

const ADMIRAL_HAT_LABELS: Readonly<Record<WorldAdmiralHat, { readonly ko: string; readonly en: string }>> = {
  admiral: { ko: "제독 모자", en: "Admiral Cap" },
  crown: { ko: "황금 왕관", en: "Gold Crown" },
  explorer: { ko: "탐험가 모자", en: "Explorer Hat" },
  flower_crown: { ko: "들꽃 화관", en: "Wildflower Crown" },
  none: { ko: "모자 없음", en: "No Hat" },
};

const HARNESS_ROAM_SEED = 0x5f3759df;
const HARNESS_LONG_DELAY_MS = 3_600_000;
const HARNESS_WALK_SPEED_PX_PER_SEC = 20;
const HARNESS_TELEMETRY_MS = 100;
const HARNESS_ARM_HOLD_MS = 200;

interface ReplayOutcome {
  readonly point: { readonly x: number; readonly y: number };
  readonly observedHovered: boolean;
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

const ADMIRAL_STATES: readonly (AdmiralStarState | "off")[] = ["idle", "working", "complete", "attention", "off"];
const ADMIRAL_TRICKS = ["tumble", "spin", "barrel_roll", "star_hop", "wave"] as const;

export function HarnessApp() {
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

  const [admiralState, setAdmiralState] = useState<AdmiralStarState | "off">("idle");
  const [admiralHat, setAdmiralHat] = useState<WorldAdmiralHat>("admiral");
  const [bridgeSnapshot, setBridgeSnapshot] = useState<HarnessBridgeSnapshot | null>(null);
  const [perfStats, setPerfStats] = useState<CompanionRenderPerfStats | null>(null);
  const [replayArmed, setReplayArmed] = useState(false);
  const [replayOutcome, setReplayOutcome] = useState<ReplayOutcome | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickClosing, setQuickClosing] = useState(false);
  const [quickPreset, setQuickPreset] = useState<QuickBubblePreset>("default3");
  const [quickMessages, setQuickMessages] = useState<readonly QuickAdmiralBubbleMessage[]>(() => QUICK_BUBBLE_PRESETS.default3);
  const [quickWithNotice, setQuickWithNotice] = useState(false);
  const [quickReducedMotion, setQuickReducedMotion] = useState(false);
  const [quickSpotRatio, setQuickSpotRatio] = useState<{ readonly id: string; readonly xRatio: number; readonly yRatio: number } | null>(null);
  const [bgClickCount, setBgClickCount] = useState(0);
  const [commodoreOut, setCommodoreOut] = useState(false);
  const [replyPreset, setReplyPreset] = useState<HarnessReply>("long");
  const [replyFixed, setReplyFixed] = useState(false);
  const quickOpenRef = useRef(false);
  quickOpenRef.current = quickOpen;
  const streamTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const liveSeqRef = useRef(0);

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

  const isKo = locale === "ko";

  const executePointerExitReplay = useCallback(
    (triggerClientPos: { readonly x: number; readonly y: number } | null): void => {
      const handle = overlayHandleRef.current;
      const bridge = bridgeRef.current;
      const hostEl = overlayHostRef.current;
      if (!handle || !bridge || !hostEl) return;

      const admiral = handle.mount.getPerfStats()?.admiral;
      if (!admiral) return;

      const targetEl = hostEl.querySelector<HTMLElement>(".companion-overlay-surface") ?? hostEl;
      const replayResult = replayPointerExit({
        target: targetEl,
        emitPointerChanged: bridge.emitPointerChanged,
        point: { x: admiral.hitX, y: admiral.hitY },
      });

      externalPointerActiveRef.current = true;
      replayTriggerPosRef.current = triggerClientPos;

      const readObserved = (): ReplayOutcome | null => {
        const afterPerf = handle.mount.getPerfStats();
        if (!afterPerf) return null;
        setPerfStats(afterPerf);
        const observedHovered = afterPerf.admiral?.hovered === true;
        const observedPassthrough = afterPerf.pointerPassthrough;
        return {
          point: replayResult.point,
          observedHovered,
          observedPassthrough,
          preserved: observedHovered && !observedPassthrough,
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
    const transportCtrl = createHarnessTransport();
    const bridgeCtrl = createHarnessBridge({
      workArea: initial.workArea,
      theme: initial.theme,
      locale: initial.locale,
      ...(quickSpotRatio ? { position: { xRatio: quickSpotRatio.xRatio, yRatio: quickSpotRatio.yRatio } } : {}),
      commodoreOut,
      connections: multiConnectionEnabled
        ? [
            { id: HARNESS_HOME_CONNECTION_ID, kind: "home", label: "Home" },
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

    // 리마운트 시 이전 microtask unmount 완료 전 같은 hostEl에 createRoot()를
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
            ...(quickSpotRatio ? { initialPosition: { xRatio: quickSpotRatio.xRatio, yRatio: quickSpotRatio.yRatio } } : {}),
            random: seededRandom,
          }
        : {
            ...(quickSpotRatio ? { initialPosition: { xRatio: quickSpotRatio.xRatio, yRatio: quickSpotRatio.yRatio } } : {}),
            walkSpeedPxPerSec: HARNESS_WALK_SPEED_PX_PER_SEC,
            restMinMs: HARNESS_LONG_DELAY_MS,
            restMaxMs: HARNESS_LONG_DELAY_MS,
            random: seededRandom,
          },
      onRuntimeReady(rt) {
        runtimeRef.current = rt;
        if (quickOpenRef.current) rt?.setSelected(true);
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

      const { admiral } = stats;
      if (
        !autonomousRoamEnabled && !quickOpenRef.current && admiral
        && !admiral.moving && !admiral.dragging && !admiral.hovered && !admiral.selected
      ) {
        runtimeRef.current?.triggerBehavior("walk");
      }

      if (!replayArmedRef.current || !admiral?.hovered) {
        armHoverSinceRef.current = null;
        return;
      }
      armHoverSinceRef.current ??= Date.now();
      if (Date.now() - armHoverSinceRef.current < HARNESS_ARM_HOLD_MS) return;
      armHoverSinceRef.current = null;
      replayArmedRef.current = false;
      setReplayArmed(false);
      executePointerExitReplay(lastUserPointerRef.current);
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
  }, [mountGeneration, multiConnectionEnabled, autonomousRoamEnabled, quickSpotRatio, commodoreOut, executePointerExitReplay]);

  // Propagate display, theme, and locale updates via real bridge events without remounting.
  useEffect(() => {
    bridgeRef.current?.emitDisplayChanged(workArea);
  }, [workArea]);

  useEffect(() => {
    bridgeRef.current?.emitThemeChanged(theme);
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (quickReducedMotion) document.documentElement.dataset.reduceMotion = "on";
    else delete document.documentElement.dataset.reduceMotion;
    return () => { delete document.documentElement.dataset.reduceMotion; };
  }, [quickReducedMotion]);

  useEffect(() => {
    runtimeRef.current?.setSelected(quickOpen);
  }, [quickOpen]);

  useEffect(() => () => {
    if (streamTimerRef.current !== null) window.clearInterval(streamTimerRef.current);
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, []);

  const openQuickPreview = (): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setQuickClosing(false);
    setQuickOpen(true);
  };

  const closeQuickPreview = (): void => {
    if (!quickOpen || quickClosing) return;
    if (quickReducedMotion) {
      setQuickOpen(false);
      setQuickClosing(false);
      return;
    }
    setQuickClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setQuickOpen(false);
      setQuickClosing(false);
    }, 240);
  };

  const toggleQuickPreview = (): void => {
    if (quickOpen && !quickClosing) closeQuickPreview();
    else openQuickPreview();
  };

  const applyQuickPreset = (preset: QuickBubblePreset): void => {
    if (streamTimerRef.current !== null) {
      window.clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    setQuickPreset(preset);
    setQuickMessages(QUICK_BUBBLE_PRESETS[preset]);
  };

  const triggerStreamingMessage = (): void => {
    if (streamTimerRef.current !== null) {
      window.clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    if (!quickOpen) openQuickPreview();
    const seq = ++liveSeqRef.current;
    const id = `turn:stream-${seq}:0`;
    const samples = [
      "방금 Mac·Windows 앱 검사가 모두 끝났어요. 영상도 바로 정리해 둘게요.",
      "보리가 방금 새 커밋을 올렸습니다. 경계 잘림 없이 통과했어요.",
      "확인했어요. 남은 항목만 정리하고 바로 보고드릴게요.",
    ];
    const full = samples[(seq - 1) % samples.length]!;
    let cursor = 6;
    setQuickMessages((prev) => [...prev, { id, text: full.slice(0, cursor), hasCard: false, streaming: true }]);
    streamTimerRef.current = window.setInterval(() => {
      cursor += 8;
      const done = cursor >= full.length;
      setQuickMessages((prev) =>
        prev.map((item) => item.id === id ? { ...item, text: full.slice(0, cursor), streaming: !done } : item),
      );
      if (done && streamTimerRef.current !== null) {
        window.clearInterval(streamTimerRef.current);
        streamTimerRef.current = null;
      }
    }, 65);
  };

  useEffect(() => {
    bridgeRef.current?.emitLocaleChanged(locale);
  }, [locale]);

  useEffect(() => {
    overlayHandleRef.current?.mount.update({ batteryStillActive });
  }, [batteryStillActive]);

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

  const applyAdmiral = (state: AdmiralStarState | "off"): void => {
    setAdmiralState(state);
    transportRef.current?.setAdmiral(state === "off" ? null : state);
  };

  const handleReset = (): void => {
    setReplayArmed(false);
    setReplayOutcome(null);
    setAdmiralState("idle");
    setAdmiralHat("admiral");
    setMountGeneration((generation) => generation + 1);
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

  const lastRequest = bridgeSnapshot?.talks.at(-1);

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
              onClick={quickOpen ? () => setBgClickCount((c) => c + 1) : undefined}
            />
            <QuickBubblesPreview
              open={quickOpen}
              closing={quickClosing}
              workArea={workArea}
              anchor={perfStats?.admiral ? { x: Math.round(perfStats.admiral.hitX), y: Math.round(perfStats.admiral.restY), actorSize: Math.round(perfStats.admiral.actorSizePx) } : null}
              theme={theme}
              locale={locale}
              reducedMotion={quickReducedMotion}
              messages={quickMessages}
              withNoticeStrip={quickWithNotice}
              speaker={commodoreOut ? HARNESS_COMMODORE.name : undefined}
            />
            {bridgeSnapshot && bridgeSnapshot.talk.form !== "away" && lastRequest?.anchor && (
              <div
                className="companion-harness-chat-anchor"
                data-testid="harness-chat-anchor"
                data-anchor-placement={lastRequest.anchor.y > workArea.height - 76 ? "side" : "below"}
                style={{ left: lastRequest.anchor.x, top: lastRequest.anchor.y }}
              >
                {isKo ? "제독 채팅" : "Admiral chat"} @ {lastRequest.anchor.x},{lastRequest.anchor.y}
              </div>
            )}
          </div>
        </div>
      </main>

      <aside className="companion-harness-panel">
        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "장면 초기화 · 이탈 재생" : "Scene Reset & Exit Replay"}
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
              {isKo ? "제독 위 이탈 재생" : "Replay Exit on Admiral"}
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
                  : "Armed (hover the Admiral)…"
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
                  ? "제독 위에 실제 포인터를 올리면 이탈 신호를 재생합니다."
                  : "Hover the real pointer over the Admiral to replay exit signals."}
              </span>
            ) : replayOutcome ? (
              <>
                <strong>
                  {replayOutcome.preserved ? "PASS" : "FAIL"} @ (
                  {Math.round(replayOutcome.point.x)}, {Math.round(replayOutcome.point.y)})
                </strong>
                <span>
                  hovered={String(replayOutcome.observedHovered)} · passthrough=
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
            {isKo ? "채팅 요청 · 실시간 상태" : "Chat Requests & Live State"}
          </h2>
          <div className="companion-harness-stat-grid">
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">{isKo ? "채팅 요청 횟수" : "Chat Requests"}</span>
              <span className="companion-harness-stat-value" data-testid="harness-selection-count">
                {bridgeSnapshot?.talks.length ?? 0}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">{isKo ? "저장된 자리" : "Saved Position"}</span>
              <span className="companion-harness-stat-value" data-testid="harness-position">
                {bridgeSnapshot?.position
                  ? `${bridgeSnapshot.position.xRatio}, ${bridgeSnapshot.position.yRatio}`
                  : "none"}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">{isKo ? "호버 (perf)" : "Hovered (perf)"}</span>
              <span className="companion-harness-stat-value" data-testid="harness-hovered">
                {String(perfStats?.admiral?.hovered === true)}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "클릭 통과 (perf)" : "Passthrough (perf)"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-passthrough">
                {String(perfStats?.pointerPassthrough ?? true)}
              </span>
            </div>
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">
                {isKo ? "목표 FPS / 절전" : "Target FPS / Idle"}
              </span>
              <span className="companion-harness-stat-value" data-testid="harness-target-fps">
                {perfStats
                  ? `${perfStats.targetFps === "display" ? "display " : perfStats.targetFps}fps${perfStats.idleThrottled ? " (idle)" : ""}`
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
            {bridgeSnapshot?.links.map((url, index) => <li key={`link-${index}`} data-testid="harness-opened-link">↗ {url}</li>)}
            {bridgeSnapshot?.talks.map((request, index) => (
              <li key={index}>
                #{index + 1} {request.event.type} · {request.connectionId}{request.event.type === "pick" ? `/${request.event.notice.kind}/${request.event.notice.id}` : ""}{request.anchor ? ` @ ${request.anchor.x},${request.anchor.y}` : ""}
              </li>
            ))}
          </ul>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">{isKo ? "제독" : "Admiral"}</h2>
          <div className="companion-harness-btn-row">
            <button type="button" className="companion-harness-btn" data-testid="harness-summon"
              onClick={() => bridgeRef.current?.summon()}>
              Alt+Shift+M
            </button>
            {ADMIRAL_STATES.map((state) => (
              <button key={state} type="button" className="companion-harness-btn"
                data-testid={`harness-admiral-${state}`}
                data-active={admiralState === state ? "true" : "false"}
                onClick={() => applyAdmiral(state)}>
                {state}
              </button>
            ))}
          </div>
          <div className="companion-harness-btn-row">
            {ADMIRAL_TRICKS.map((trick) => (
              <button key={trick} type="button" className="companion-harness-btn"
                data-testid={`harness-admiral-${trick}`}
                disabled={perfStats?.admiral?.starState !== "idle"}
                onClick={() => runtimeRef.current?.triggerBehavior(trick)}>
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
                  {isKo ? ADMIRAL_HAT_LABELS[hat].ko : ADMIRAL_HAT_LABELS[hat].en} ({hat})
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">{isKo ? "끝난 답" : "Finished Replies"}</h2>
          <label className="companion-harness-field">
            <span>{isKo ? "답" : "Reply"}</span>
            <select data-testid="harness-reply-preset" value={replyPreset} onChange={(event) => setReplyPreset(event.target.value as HarnessReply)}>
              <option value="long">{isKo ? "꾸밈이 섞인 긴 답" : "Long, mixed markdown"}</option>
              <option value="short">{isKo ? "한 줄 답" : "One line"}</option>
              <option value="list">{isKo ? "띄어 쓴 목록" : "Loose list"}</option>
              <option value="table">{isKo ? "열이 많은 표" : "Wide tables"}</option>
              <option value="fence">{isKo ? "빈 줄이 든 코드" : "Code with a blank line"}</option>
            </select>
          </label>
          <div className="companion-harness-btn-row">
            <button type="button" className="companion-harness-btn" data-testid="harness-commodore-out" data-active={commodoreOut ? "true" : "false"} onClick={() => setCommodoreOut((value) => !value)}>
              {isKo ? "사령관 꺼내기" : "Commodore Out"}
            </button>
            <button type="button" className="companion-harness-btn" data-testid="harness-reply-fixed" data-active={replyFixed ? "true" : "false"} onClick={() => setReplyFixed((value) => !value)}>
              {isKo ? "바로잡은 말" : "With Fix"}
            </button>
            <button type="button" className="companion-harness-btn" data-testid="harness-reply-admiral" onClick={() => transportRef.current?.reply("admiral", HARNESS_REPLIES[replyPreset], replyFixed ? 1 : 0)}>
              {isKo ? "제독의 답" : "Admiral Reply"}
            </button>
            <button type="button" className="companion-harness-btn" data-testid="harness-reply-commodore" disabled={!commodoreOut} onClick={() => transportRef.current?.reply("commodore", HARNESS_REPLIES[replyPreset])}>
              {isKo ? "사령관의 답" : "Commodore Reply"}
            </button>
          </div>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">{isKo ? "창과 연결" : "Window & Connections"}</h2>
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-reset-position"
              onClick={() => bridgeRef.current?.resetPosition()}
            >
              {isKo ? "위치 초기화" : "Reset Position"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-close-chat"
              onClick={() => bridgeRef.current?.closeChat()}
            >
              {isKo ? "채팅 닫기" : "Close Chat"}
            </button>
            {(["completed", "failed"] as const).map((status) => (
              <button
                key={status}
                type="button"
                className="companion-harness-btn"
                data-testid={`harness-finish-${status}`}
                onClick={() => transportRef.current?.finishWork(status)}
              >
                {status === "completed" ? (isKo ? "일 하나 끝내기" : "Finish One") : (isKo ? "일 하나 실패" : "Fail One")}
              </button>
            ))}
            <select
              data-testid="harness-notices"
              aria-label={isKo ? "소식" : "Notices"}
              defaultValue="none"
              onChange={(event) => transportRef.current?.setNotices(event.target.value as HarnessNotices)}
            >
              <option value="none">{isKo ? "소식 없음" : "No notices"}</option>
              <option value="direct">{isKo ? "직접 시킨 일만" : "Direct work only"}</option>
              <option value="many">{isKo ? "소식 12건" : "12 notices"}</option>
            </select>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-multi-conn-toggle"
              data-active={multiConnectionEnabled ? "true" : "false"}
              onClick={() => setMultiConnectionEnabled((prev) => !prev)}
            >
              {isKo ? "다중 서버" : "Multi-Server"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-autonomous-toggle"
              data-active={autonomousRoamEnabled ? "true" : "false"}
              onClick={() => setAutonomousRoamEnabled((prev) => !prev)}
            >
              {isKo ? "자율 산책" : "Autonomous Stroll"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-power-paused-toggle"
              data-active={bridgeSnapshot?.powerPaused ? "true" : "false"}
              onClick={() => bridgeRef.current?.emitPowerPaused(!bridgeSnapshot?.powerPaused)}
            >
              {isKo ? "잠금·절전 정지" : "Power Paused"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-battery-still-toggle"
              data-active={batteryStillActive ? "true" : "false"}
              onClick={() => setBatteryStillActive((prev) => !prev)}
            >
              {isKo ? "배터리 절전 힌트" : "Battery Saver Hint"}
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
            {isKo ? "제독 실시간 상태 (getPerfStats)" : "Live Admiral Telemetry (getPerfStats)"}
          </h2>
          <ul className="companion-harness-log" data-testid="harness-actors-status">
            {perfStats?.admiral ? (
              <li
                data-testid="harness-admiral-status"
                data-moving={perfStats.admiral.moving ? "true" : "false"}
                data-state={perfStats.admiral.starState}
                data-behavior={perfStats.admiral.behaviorKind}
              >
                {perfStats.admiral.behaviorKind} · state={perfStats.admiral.starState} ·{" "}
                {perfStats.admiral.worldAnim}/{perfStats.admiral.expression} · hat={perfStats.admiral.hat} ·
                hit=({Math.round(perfStats.admiral.hitX)},{Math.round(perfStats.admiral.hitY)})
              </li>
            ) : (
              <li>{isKo ? "바탕화면에 제독이 없어요." : "No Admiral on the desktop."}</li>
            )}
          </ul>
        </section>

        <section className="companion-harness-section">
          <h2 className="companion-harness-section-title">
            {isKo ? "퀵 입력 말풍선 미리보기" : "Quick Input Bubbles Preview"}
          </h2>
          <div className="companion-harness-btn-row">
            <button
              type="button"
              className="companion-harness-btn companion-harness-btn-primary"
              data-testid="harness-quick-toggle"
              onClick={toggleQuickPreview}
            >
              {quickOpen && !quickClosing ? (isKo ? "퀵 입력 닫기" : "Close Quick") : (isKo ? "퀵 입력 열기" : "Open Quick")}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-quick-stream"
              onClick={triggerStreamingMessage}
            >
              {isKo ? "새 말 도착" : "Stream New"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-quick-notice-toggle"
              data-active={quickWithNotice ? "true" : "false"}
              onClick={() => setQuickWithNotice((v) => !v)}
            >
              {isKo ? "질문·승인" : "Notice Strip"}
            </button>
            <button
              type="button"
              className="companion-harness-btn"
              data-testid="harness-quick-calm-toggle"
              data-active={quickReducedMotion ? "true" : "false"}
              onClick={() => setQuickReducedMotion((v) => !v)}
            >
              {isKo ? "동작 줄이기" : "Reduce Motion"}
            </button>
          </div>
          <label className="companion-harness-field">
            <span>{isKo ? "말풍선 프리셋" : "Bubble Preset"}</span>
            <select
              data-testid="harness-quick-preset"
              value={quickPreset}
              onChange={(event) => applyQuickPreset(event.target.value as QuickBubblePreset)}
            >
              <option value="markdown">{isKo ? "꾸밈이 섞인 답" : "Markdown replies"}</option>
              <option value="default3">{isKo ? "최근 3개 (기본)" : "3 messages (default)"}</option>
              <option value="long5">{isKo ? "긴 대화 5개 (3개 표시)" : "5 messages (shows 3)"}</option>
              <option value="longText">{isKo ? "긴 말 + OpenUI 카드" : "Long text + OpenUI"}</option>
              <option value="cut3">{isKo ? "잘린 말 3개" : "3 cut messages"}</option>
              <option value="veryLong">{isKo ? "아주 긴 말" : "Very long"}</option>
              <option value="single">{isKo ? "1개" : "1 message"}</option>
              <option value="empty">{isKo ? "말 없음 (0개)" : "Empty (0)"}</option>
            </select>
          </label>
          <div className="companion-harness-btn-row">
            {([
              ["auto", isKo ? "기본" : "Default", null],
              ["tl", isKo ? "좌상" : "Top-Left", { id: "tl", xRatio: 0.06, yRatio: 0.09 }],
              ["tr", isKo ? "우상" : "Top-Right", { id: "tr", xRatio: 0.94, yRatio: 0.09 }],
              ["tc", isKo ? "상단" : "Top-Mid", { id: "tc", xRatio: 0.5, yRatio: 0.08 }],
              ["bl", isKo ? "좌하" : "Bot-Left", { id: "bl", xRatio: 0.06, yRatio: 0.9 }],
              ["br", isKo ? "우하" : "Bot-Right", { id: "br", xRatio: 0.94, yRatio: 0.9 }],
            ] as const).map(([key, label, spot]) => (
              <button
                key={key}
                type="button"
                className="companion-harness-btn"
                data-testid={`harness-quick-spot-${key}`}
                data-active={(spot === null ? quickSpotRatio === null : quickSpotRatio?.id === spot.id) ? "true" : "false"}
                onClick={() => setQuickSpotRatio(spot)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="companion-harness-stat-grid">
            <div className="companion-harness-stat">
              <span className="companion-harness-stat-label">{isKo ? "배경 클릭 통과" : "Bg Click-Through"}</span>
              <span className="companion-harness-stat-value" data-testid="harness-bg-clicks">{bgClickCount}</span>
            </div>
          </div>
        </section>
      </aside>
    </div>
  );
}
