import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";
import { usePointerDrag } from "@fleet-console/ui/react";
import * as React from "react";

import { useOptionalScreenStorage } from "../../../../../../core/client/src/runtime/screen-context.js";
import type { ScreenStorage } from "../../../../../../core/client/src/runtime/screen-storage.js";
import "./mission-dock.css";

export type MissionDockDirection = "vertical" | "horizontal";

export type MissionGraphRenderer = (
  direction: MissionDockDirection,
  controls: React.ReactNode,
) => React.ReactNode;

export interface MissionDockSplitProps {
  readonly children: React.ReactNode;
  readonly renderMissionGraph: MissionGraphRenderer;
  readonly language?: ConsoleLocale | undefined;
  readonly compact?: boolean;
  readonly reserveRail?: boolean;
  readonly className?: string;
}

export const MISSION_DOCK_PREFS_STORAGE_KEY = "fleet-console.commander.missionDock.v1";

interface MissionDockPrefs {
  readonly direction: MissionDockDirection;
  readonly verticalWidth: number;
  readonly horizontalHeight: number;
}

interface AxisBounds {
  readonly min: number;
  readonly max: number;
}

const DEFAULTS: MissionDockPrefs = {
  direction: "horizontal",
  verticalWidth: 344,
  horizontalHeight: 196,
};

const LIMITS = {
  minVerticalWidth: 228,
  maxVerticalWidth: 680,
  minHorizontalHeight: 142,
  maxHorizontalHeight: 540,
  minCompactHorizontalHeight: 128,
  maxCompactHorizontalHeight: 360,
  minChatWidth: 340,
  minChatHeight: 200,
  minCompactChatHeight: 140,
  separatorAllowance: 18,
  stepPx: 16,
  shiftStepPx: 48,
} as const;

const en = {
  "dock.switch.aria": "Switch mission graph layout",
  "dock.vertical.aria": "Vertical graph — full height left of the context rail",
  "dock.vertical.title": "Vertical graph (left of rail · resize width)",
  "dock.horizontal.aria": "Horizontal graph — full width above the composer",
  "dock.horizontal.title": "Horizontal graph (above composer · resize height)",
  "dock.resize.vertical": "Resize vertical mission graph width",
  "dock.resize.horizontal": "Resize horizontal mission graph height",
  "dock.region.aria": "Mission graph dock",
  "dock.announce.vertical": "Switched to vertical mission graph layout.",
  "dock.announce.horizontal": "Switched to horizontal mission graph layout.",
  "dock.announce.width": "Vertical mission graph width {px} pixels",
  "dock.announce.height": "Horizontal mission graph height {px} pixels",
} as const;

type DockMessageKey = keyof typeof en;

const ko: Record<DockMessageKey, string> = {
  "dock.switch.aria": "임무 그래프 배치 전환",
  "dock.vertical.aria": "세로 그래프 — 우측 레일 왼쪽 전체 높이",
  "dock.vertical.title": "세로 그래프 (우측 레일 왼쪽 · 너비 조절)",
  "dock.horizontal.aria": "가로 그래프 — 컴포저 위 전체 폭",
  "dock.horizontal.title": "가로 그래프 (컴포저 위 · 높이 조절)",
  "dock.resize.vertical": "세로 임무 그래프 너비 조절",
  "dock.resize.horizontal": "가로 임무 그래프 높이 조절",
  "dock.region.aria": "상시 임무 그래프",
  "dock.announce.vertical": "세로 그래프 배치로 전환했습니다.",
  "dock.announce.horizontal": "가로 그래프 배치로 전환했습니다.",
  "dock.announce.width": "세로 그래프 너비 {px}픽셀",
  "dock.announce.height": "가로 그래프 높이 {px}픽셀",
};

const translators: Record<ConsoleLocale, Translate<DockMessageKey>> = {
  en: createTranslator({ en, ko }, "en"),
  ko: createTranslator({ en, ko }, "ko"),
};

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, value)));
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

function parsePrefs(raw: string | null): MissionDockPrefs {
  if (!raw) return DEFAULTS;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return DEFAULTS;
    const direction: MissionDockDirection = parsed.direction === "horizontal"
      ? "horizontal"
      : parsed.direction === "vertical"
        ? "vertical"
        : DEFAULTS.direction;
    return {
      direction,
      verticalWidth: clampFinite(parsed.verticalWidth, LIMITS.minVerticalWidth, LIMITS.maxVerticalWidth, DEFAULTS.verticalWidth),
      horizontalHeight: clampFinite(parsed.horizontalHeight, LIMITS.minCompactHorizontalHeight, LIMITS.maxHorizontalHeight, DEFAULTS.horizontalHeight),
    };
  } catch {
    return DEFAULTS;
  }
}

function axisBounds(placement: "side" | "bottom", width: number, height: number, compact: boolean): AxisBounds {
  if (placement === "side") {
    const min = LIMITS.minVerticalWidth;
    const max = width > 0 ? Math.max(min, Math.min(LIMITS.maxVerticalWidth, Math.floor(width - LIMITS.minChatWidth - LIMITS.separatorAllowance))) : LIMITS.maxVerticalWidth;
    return { min, max };
  }
  const min = compact ? LIMITS.minCompactHorizontalHeight : LIMITS.minHorizontalHeight;
  const hardMax = compact ? LIMITS.maxCompactHorizontalHeight : LIMITS.maxHorizontalHeight;
  const minChat = compact ? LIMITS.minCompactChatHeight : LIMITS.minChatHeight;
  const max = height > 0 ? Math.max(min, Math.min(hardMax, Math.floor(height - minChat))) : hardMax;
  return { min, max };
}

function readPrefs(storage: ScreenStorage | null): MissionDockPrefs {
  try {
    return parsePrefs(storage?.device.get(MISSION_DOCK_PREFS_STORAGE_KEY) ?? null);
  } catch {
    return DEFAULTS;
  }
}

function writePrefs(storage: ScreenStorage | null, prefs: MissionDockPrefs): void {
  if (!storage) return;
  try {
    storage.device.set(MISSION_DOCK_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    storage.flush();
  } catch {
    /* 저장이 막혀도 현재 화면 상태는 유지한다. */
  }
}

function isMobileDocument(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.viewMode === "mobile";
}

function useMobileDocument(): boolean {
  const [mobile, setMobile] = React.useState(isMobileDocument);
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setMobile(isMobileDocument());
    sync();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-view-mode"] });
    return () => observer.disconnect();
  }, []);
  return mobile;
}

export function MissionDockSplit({
  children,
  renderMissionGraph,
  language,
  compact = false,
  reserveRail = true,
  className,
}: MissionDockSplitProps) {
  const t = translators[language ?? "en"];
  const storage = useOptionalScreenStorage();
  const docMobile = useMobileDocument();
  const trackDrag = usePointerDrag();

  const splitRef = React.useRef<HTMLDivElement | null>(null);
  const verticalBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const horizontalBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const suppressEchoRef = React.useRef(false);

  const [prefs, setPrefs] = React.useState<MissionDockPrefs>(() => readPrefs(storage));
  const prefsRef = React.useRef(prefs);
  prefsRef.current = prefs;

  const [size, setSize] = React.useState({ width: 0, height: 0 });
  const [dragging, setDragging] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState("");

  React.useEffect(() => {
    setPrefs(readPrefs(storage));
    if (!storage) return;
    return storage.device.subscribe(MISSION_DOCK_PREFS_STORAGE_KEY, () => {
      if (!suppressEchoRef.current) setPrefs(readPrefs(storage));
    });
  }, [storage]);

  React.useEffect(() => {
    const el = splitRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      // 레일 예약 여백은 본문과 그래프가 나누는 공간이 아니다.
      const inset = getComputedStyle(el);
      const width = Math.round(rect.width - (parseFloat(inset.paddingLeft) || 0) - (parseFloat(inset.paddingRight) || 0));
      const height = Math.round(rect.height);
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isPhone = compact || docMobile;
  const isNarrow = size.width > 0 && size.width < LIMITS.minChatWidth + LIMITS.minVerticalWidth + LIMITS.separatorAllowance;
  // 폰·좁은 서랍처럼 폭이 하단 도킹을 정하는 자리에서는 좌우/상하 분할을 고를 수 없다 — 분할 전환 버튼 2개를 그래프 머리에서 뺀다.
  // 그래프 방향은 넓은 자리에서 고른 값을 그대로 따른다.
  const dockLocked = isPhone || isNarrow;
  const placement: "side" | "bottom" = dockLocked || prefs.direction === "horizontal" ? "bottom" : "side";
  // 데스크톱 좁은 창에서 자동 스택돼도 실제 우측 레일은 보이므로 칩 영역을 계속 비운다.
  const effectiveReserveRail = !isPhone && reserveRail;

  const sideBounds = axisBounds("side", size.width, size.height, false);
  const bottomBounds = axisBounds("bottom", size.width, size.height, isPhone);
  const effectiveWidth = clamp(prefs.verticalWidth, sideBounds.min, sideBounds.max);
  const effectiveHeight = clamp(prefs.horizontalHeight, bottomBounds.min, bottomBounds.max);
  const activeBounds = placement === "side" ? sideBounds : bottomBounds;
  const activeSize = placement === "side" ? effectiveWidth : effectiveHeight;

  const persistPrefs = React.useCallback((next: MissionDockPrefs) => {
    prefsRef.current = next;
    setPrefs(next);
    suppressEchoRef.current = true;
    try {
      writePrefs(storage, next);
    } finally {
      suppressEchoRef.current = false;
    }
  }, [storage]);

  const setDirection = React.useCallback((nextDirection: MissionDockDirection, focusButton = false) => {
    const current = prefsRef.current;
    if (current.direction !== nextDirection) {
      persistPrefs({ ...current, direction: nextDirection });
      setAnnouncement(t(nextDirection === "vertical" ? "dock.announce.vertical" : "dock.announce.horizontal"));
    }
    if (focusButton) {
      (nextDirection === "vertical" ? verticalBtnRef : horizontalBtnRef).current?.focus();
    }
  }, [persistPrefs, t]);

  const onSwitchKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      setDirection(prefsRef.current.direction === "vertical" ? "horizontal" : "vertical", true);
    }
  }, [setDirection]);

  const onResizerPointerDown = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const liveBounds = axisBounds(placement, size.width, size.height, isPhone);
    const snapshot = prefsRef.current;
    const startVal = placement === "side"
      ? clamp(snapshot.verticalWidth, liveBounds.min, liveBounds.max)
      : clamp(snapshot.horizontalHeight, liveBounds.min, liveBounds.max);
    const startCoord = placement === "side" ? event.clientX : event.clientY;
    let latest = startVal;

    trackDrag(event, event.currentTarget, {
      onStart: () => setDragging(true),
      onMove: (next) => {
        // 측면은 X축만, 하단은 Y축만 반영해 대각 드래그에도 단일 축을 지킨다. 드래그 중에는 화면만 즉시 갱신한다.
        const delta = placement === "side" ? startCoord - next.clientX : startCoord - next.clientY;
        const clamped = clamp(startVal + delta, liveBounds.min, liveBounds.max);
        if (clamped === latest) return;
        latest = clamped;
        const updated: MissionDockPrefs = placement === "side"
          ? { ...prefsRef.current, verticalWidth: clamped }
          : { ...prefsRef.current, horizontalHeight: clamped };
        prefsRef.current = updated;
        setPrefs(updated);
      },
      onEnd: (end) => {
        setDragging(false);
        if (end === null) {
          prefsRef.current = snapshot;
          setPrefs(snapshot);
          return;
        }
        const finalPrefs: MissionDockPrefs = placement === "side"
          ? { ...prefsRef.current, verticalWidth: latest }
          : { ...prefsRef.current, horizontalHeight: latest };
        persistPrefs(finalPrefs);
        setAnnouncement(t(placement === "side" ? "dock.announce.width" : "dock.announce.height", { px: latest }));
      },
    });
  }, [isPhone, persistPrefs, placement, size.height, size.width, t, trackDrag]);

  const onResizerKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? LIMITS.shiftStepPx : LIMITS.stepPx;
    let target: number | null = null;
    if (placement === "side") {
      if (event.key === "ArrowLeft") target = effectiveWidth + step;
      else if (event.key === "ArrowRight") target = effectiveWidth - step;
      else if (event.key === "Home") target = sideBounds.min;
      else if (event.key === "End") target = sideBounds.max;
    } else {
      if (event.key === "ArrowUp") target = effectiveHeight + step;
      else if (event.key === "ArrowDown") target = effectiveHeight - step;
      else if (event.key === "Home") target = bottomBounds.min;
      else if (event.key === "End") target = bottomBounds.max;
    }
    if (target === null) return;
    event.preventDefault();
    const clamped = clamp(target, activeBounds.min, activeBounds.max);
    const nextPrefs: MissionDockPrefs = placement === "side"
      ? { ...prefsRef.current, verticalWidth: clamped }
      : { ...prefsRef.current, horizontalHeight: clamped };
    persistPrefs(nextPrefs);
    setAnnouncement(t(placement === "side" ? "dock.announce.width" : "dock.announce.height", { px: clamped }));
  }, [activeBounds.max, activeBounds.min, bottomBounds.max, bottomBounds.min, effectiveHeight, effectiveWidth, persistPrefs, placement, sideBounds.max, sideBounds.min, t]);

  const controls: React.ReactNode = (
    <div
      className="mission-dock-switch"
      data-glyph-switch="true"
      role="radiogroup"
      aria-label={t("dock.switch.aria")}
      onKeyDown={onSwitchKeyDown}
    >
      <button
        ref={verticalBtnRef}
        type="button"
        className="mission-dock-glyph-btn"
        data-mode-btn="vertical"
        role="radio"
        aria-checked={prefs.direction === "vertical"}
        tabIndex={prefs.direction === "vertical" ? 0 : -1}
        aria-label={t("dock.vertical.aria")}
        title={t("dock.vertical.title")}
        onClick={() => setDirection("vertical")}
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2.25" stroke="currentColor" strokeWidth="1.25" />
          <rect x="9.5" y="4" width="3" height="8" rx="1" fill="currentColor" />
        </svg>
      </button>
      <button
        ref={horizontalBtnRef}
        type="button"
        className="mission-dock-glyph-btn"
        data-mode-btn="horizontal"
        role="radio"
        aria-checked={prefs.direction === "horizontal"}
        tabIndex={prefs.direction === "horizontal" ? 0 : -1}
        aria-label={t("dock.horizontal.aria")}
        title={t("dock.horizontal.title")}
        onClick={() => setDirection("horizontal")}
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2.25" stroke="currentColor" strokeWidth="1.25" />
          <rect x="3.5" y="9.25" width="9" height="3" rx="1" fill="currentColor" />
        </svg>
      </button>
    </div>
  );

  const splitStyle = {
    "--mission-dock-v-w": `${effectiveWidth}px`,
    "--mission-dock-h-h": `${effectiveHeight}px`,
  } as React.CSSProperties;

  return (
    <div
      ref={splitRef}
      className={className ? `mission-dock-split ${className}` : "mission-dock-split"}
      data-layout-mode={prefs.direction}
      data-dock-placement={placement}
      data-compact={isPhone ? "true" : "false"}
      data-rail-reserve={effectiveReserveRail ? "true" : "false"}
      data-resizing={dragging ? "true" : undefined}
      style={splitStyle}
    >
      <div className="mission-dock-main">{children}</div>

      <div
        className={dragging ? "mission-dock-resizer is-dragging" : "mission-dock-resizer"}
        data-resize-handle="true"
        role="separator"
        tabIndex={0}
        aria-orientation={placement === "side" ? "vertical" : "horizontal"}
        aria-valuemin={activeBounds.min}
        aria-valuemax={activeBounds.max}
        aria-valuenow={activeSize}
        aria-label={t(placement === "side" ? "dock.resize.vertical" : "dock.resize.horizontal")}
        onPointerDown={onResizerPointerDown}
        onKeyDown={onResizerKeyDown}
      >
        <span className="mission-dock-resizer-pill" aria-hidden="true" />
        <span className="mission-dock-resize-readout" aria-hidden="true">{activeSize} px</span>
      </div>

      <aside
        className="mission-dock-panel"
        data-graph-dock="true"
        data-direction={prefs.direction}
        data-resizing={dragging ? "true" : undefined}
        aria-label={t("dock.region.aria")}
      >
        {renderMissionGraph(prefs.direction, dockLocked ? null : controls)}
      </aside>

      <span className="mission-dock-sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
    </div>
  );
}
