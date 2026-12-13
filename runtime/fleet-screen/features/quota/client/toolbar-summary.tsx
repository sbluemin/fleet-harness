import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from "react";

import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import {
  getConsoleAreaPopupRoot,
  getConsoleAreaRect,
  getFixedOrigin,
  subscribeConsoleAreaResize,
} from "@fleet-console/ui/console-area";
import {
  PopupPortal,
  getOwnerWindow,
  usePopupDismiss,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { getViewModeSnapshot } from "../../../core/client/src/integration/view-mode-store.js";
import { openSettingsSurface, closeSettingsModal } from "../../settings/client/settings-door.js";
import { pluginSettingsSectionId } from "../../settings/client/settings-entry.js";
import { QUOTA_PLUGIN_ID, QUOTA_USAGE_SECTION_ID } from "./section-id.js";
import { useAnchoredPopover } from "@fleet-console/ui/anchored-popover";
import { useStoreSnapshot } from "@fleet-console/ui/store";

import type { ProviderDto, QuotaSummaryDto, QuotaWindow } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { isHostQuotaProvider, sanitizeProviderOrder, type ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { accountLabels } from "./codex-accounts.js";
import { displayPercent, isFinitePercent } from "./meter.js";
import { providerGlyph } from "./cli-glyphs.js";
import { getT, type QuotaMessageKey } from "./i18n/index.js";
import { blockMessage, formatSpendSummary, isSpendProvider, spendSeverity } from "./spend-section.js";
import {
  displayPlanName,
  elapsed,
  elapsedMarkPercent,
  formatCountdown,
  formatUpdatedAgo,
  hasReadableWindows,
  isMeasuredWindow,
  isUnqueriedHostProvider,
  meterSeverity,
  mostUrgentWindow,
  NO_SUBSCRIPTION_KEY,
  projectedSpan,
  providerName,
  QuotaPanel,
  riskNote,
  windowLabel,
  type MeasuredQuotaWindow,
} from "./quota-panel.js";
import { getQuotaApi, getQuotaSummarySnapshot, holdQuotaSummary, providerDtoOf, subscribeQuotaApi, subscribeQuotaSummary } from "./summary-store.js";
import { getQuotaToolbarSetting, setQuotaProviderOrder, subscribeQuotaToolbarSetting } from "./toolbar-setting.js";

/** 사용량 요약 — 데스크톱 사령관·지휘관 대화의 입력창 위 한 줄 오른쪽 끝에 선다. 평상시에는 공급자 글리프를 정밀 원형 링으로 감싸 공간을 줄이고,
 * 경고·위험 압박에 들어간 공급자만 캡슐 안에 2층 퍼센트를 상시 표출한다. 호버 시 공유 글라이딩 카드로
 * 전 창·리셋·지출을, 클릭 시 전체 사용 한도 팝업을 연다. */

/** Claude의 세션 창(5시간) — 기간을 싣지 않은 세션 창을 짧은 쪽에 세우는 기준. */
const SESSION_FALLBACK_MS = 5 * 3_600_000;

/** 원형 링 기하(viewBox 0 0 24 24) — 1~4% 미세 사용량도 12시 방향 최소 호(4%)로 존재감을 지킨다. */
const RING_RADIUS = 10.3;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_MIN_VISIBLE_PERCENT = 4;

/** 호버 프리뷰 의도 지연과 이웃 링 간 글라이드 유예(ToolbarTipLayer와 같은 리듬). */
const HOVER_SHOW_DELAY_MS = 80;
const HOVER_HANDOFF_GRACE_MS = 260;
const HOVER_EXIT_UNMOUNT_MS = 180;
const HOVER_GAP = 10;
const HOVER_ARROW_INSET = 14;

/** 레일 링 끌기 시작 임계값과 열 끝 여유. 이 거리 전에는 일반 클릭(상세 팝오버)으로 다룬다. */
const RAIL_DRAG_THRESHOLD_PX = 5;
const RAIL_DRAG_BOUND_SLACK_PX = 6;

type T = Translate<QuotaMessageKey>;
type RingSeverity = "normal" | "warning" | "critical";

const SEVERITY_RANK: Readonly<Record<RingSeverity, number>> = {
  normal: 0,
  warning: 1,
  critical: 2,
};

interface PillLine {
  readonly percent: number;
  readonly severity: RingSeverity;
}

export interface QuotaToolbarReading {
  readonly account?: { readonly id: string; readonly name: string; readonly quota: ProviderDto; readonly selected: boolean };
  readonly id: ProviderId;
  /**
   * 사용률을 아는 창만 싣는다. 비어 있으면 아직 읽지 못했거나 읽을 수 없거나 모든 창의 사용률을 모르는
   * 공급자다 — 칸은 남기고 빈 링으로 상태를 알린다.
   */
  readonly lines: readonly MeasuredQuotaWindow[];
  /**
   * 창이 아니라 금액으로만 아는 공급자(Gemini·Anthropic)의 예산 사용률. 창을 만들지 않고 이 칸에만 싣는다 —
   * 지출을 QuotaWindow로 만들면 routing이 그것으로 압박도를 계산한다.
   */
  readonly spendPercent?: number;
}

export interface RingPresentation {
  readonly id: ProviderId;
  readonly provider: ProviderDto | undefined;
  readonly windows: readonly QuotaWindow[];
  readonly loading: boolean;
  readonly disconnected: boolean;
  readonly stale: boolean;
  readonly exhausted: boolean;
  readonly percent: number | null;
  readonly severity: RingSeverity;
  /** 경고·위험 공급자 캡슐의 2층 퍼센트(최대 2줄). 평상시 링 ↔ 캡슐 전환 모션이 끊기지 않도록 읽을 수 있을 때 채워 둔다. */
  readonly pillLines: readonly PillLine[];
  readonly elevated: boolean;
  /** 레일에서는 읽을 수 있는 모든 링이 평상시에도 퍼센트를 상시 표출한다(캡슐 바탕 강조는 `elevated`만 유지). */
  readonly showPercent: boolean;
}

function readableWindows(id: ProviderId, provider: ProviderDto | undefined): readonly QuotaWindow[] {
  if (!hasReadableWindows(id, provider)) return [];
  // 집계 창은 형제 풀의 합이다 — 풀이 있으면 그 풀들이 공급자를 대변한다.
  const windows = provider?.windows ?? [];
  const pools = windows.filter((window) => window.isAggregate !== true);
  return pools.length > 0 ? pools : windows;
}

/**
 * 레일에서 보이는 공급자끼리의 상대 순서만 바꾼다.
 * 숨긴 공급자는 전체 `providerOrder` 안의 원래 자리를 그대로 지킨다.
 */
export function reorderVisibleProviders(
  order: readonly ProviderId[],
  visibleIds: readonly ProviderId[],
  sourceId: ProviderId,
  targetIndex: number,
): ProviderId[] {
  const full = sanitizeProviderOrder(order);
  const visibleSet = new Set(visibleIds);
  const currentVisible = full.filter((id) => visibleSet.has(id));
  const fromIndex = currentVisible.indexOf(sourceId);
  if (fromIndex < 0 || currentVisible.length <= 1) return full;
  const clampedTarget = Math.max(0, Math.min(currentVisible.length - 1, targetIndex));
  if (clampedTarget === fromIndex) return full;
  const reorderedVisible = currentVisible.slice();
  reorderedVisible.splice(fromIndex, 1);
  reorderedVisible.splice(clampedTarget, 0, sourceId);
  let cursor = 0;
  return full.map((id) => (visibleSet.has(id) ? reorderedVisible[cursor++]! : id));
}

interface RailDragSlot {
  readonly id: ProviderId;
  readonly top: number;
  readonly height: number;
  readonly centerY: number;
}

interface RailDragSession {
  readonly pointerId: number;
  readonly sourceId: ProviderId;
  readonly fromIndex: number;
  readonly startX: number;
  readonly startY: number;
  readonly startScrollTop: number;
  readonly scrollContainer: HTMLElement | null;
  readonly slots: readonly RailDragSlot[];
  readonly minDragY: number;
  readonly maxDragY: number;
  readonly dragging: boolean;
  readonly dragY: number;
  readonly targetIndex: number;
}

interface PendingFlip {
  readonly tops: ReadonlyMap<ProviderId, number>;
  readonly draggedId: ProviderId;
}

function computeDragTargetIndex(
  slots: readonly RailDragSlot[],
  fromIndex: number,
  dragCenterY: number,
): number {
  let target = 0;
  for (let index = 0; index < slots.length; index += 1) {
    if (index === fromIndex) continue;
    // 여러 계정이 한 슬롯이면 슬롯 높이가 다르다. 작은 이웃을 통과할 때 긴 슬롯의 반대 끝까지 끌 필요는 없다.
    const other = slots[index]!;
    const offset = Math.max(0, slots[fromIndex]!.height - other.height) / 2;
    if (other.centerY < dragCenterY + (index > fromIndex ? offset : -offset)) target += 1;
  }
  return target;
}

function computeSiblingShifts(
  slots: readonly RailDragSlot[],
  fromIndex: number,
  targetIndex: number,
): ReadonlyMap<ProviderId, number> {
  const shifts = new Map<ProviderId, number>();
  if (slots.length <= 1 || fromIndex === targetIndex) return shifts;
  const preview = slots.slice();
  const [moved] = preview.splice(fromIndex, 1);
  if (!moved) return shifts;
  preview.splice(targetIndex, 0, moved);
  const gap = slots[1]!.top - (slots[0]!.top + slots[0]!.height);
  let cursorY = slots[0]!.top;
  for (const item of preview) {
    if (item.id !== moved.id) {
      const shift = cursorY - item.top;
      if (Math.abs(shift) >= 0.5) shifts.set(item.id, shift);
    }
    cursorY += item.height + gap;
  }
  return shifts;
}

function prefersReducedMotion(element: HTMLElement | null): boolean {
  const doc = element?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (doc?.documentElement.dataset.stateMotion === "stepped") return true;
  const win = doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
  return typeof win?.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function dragTransformOf(dragY: number, reducedMotion: boolean): string {
  return reducedMotion
    ? `translate3d(0, ${dragY}px, 0)`
    : `translate3d(0, ${dragY}px, 0) scale(1.04)`;
}

/** 고른 공급자마다 한 칸 — 사용자 순서를 따른다. 값이 없어도 칸은 선다(켜고 끈 것만 폭을 바꾼다). */
export function toolbarReadings(
  data: QuotaSummaryDto | null,
  shown: readonly ProviderId[],
  order: readonly ProviderId[],
): readonly QuotaToolbarReading[] {
  return sanitizeProviderOrder(order)
    .filter((id) => shown.includes(id))
    .map((id) => {
      const provider = providerDtoOf(data, id);
      const lines = summaryLines(readableWindows(id, provider));
      const spendPercent = lines.length === 0 && provider?.spend?.budget !== undefined ? provider.spend.usedPercent : undefined;
      return { id, lines, ...(isFinitePercent(spendPercent) ? { spendPercent } : {}) };
    });
}

/** 공급자가 풀을 나눠 재면 풀마다 한 줄 — 풀마다 가장 급한 창 하나.
 *  한 풀이 소진돼도 다른 풀의 숫자에 묻히지 않는다. 그 밖에는 두 줄 — 가장 짧은 창 하나와, 남은 창 중 가장 급한 하나.
 *  사용률을 모르는 창은 줄로 세우지 않는다(호버 카드와 패널에서 `–`로 보인다). */
export function summaryLines(all: readonly QuotaWindow[]): readonly MeasuredQuotaWindow[] {
  const windows = all.filter(isMeasuredWindow);
  if (windows.length <= 1) return windows;
  const byPool = new Map<string, readonly MeasuredQuotaWindow[]>();
  for (const window of windows) {
    // 범위 없는 창은 공급자 공통 한도다 — 풀 하나로 묶어 한 줄로 대표한다.
    const pool = window.scope?.startsWith("pool:") ? window.scope : "";
    byPool.set(pool, [...(byPool.get(pool) ?? []), window]);
  }
  if ([...byPool.keys()].some((pool) => pool !== "")) {
    return [...byPool.values()].flatMap((pool) => {
      const urgent = mostUrgentWindow(pool);
      return urgent === null ? [] : [urgent];
    });
  }
  const duration = (window: MeasuredQuotaWindow) => window.period?.durationMs ?? (window.id === "session" ? SESSION_FALLBACK_MS : Number.POSITIVE_INFINITY);
  const short = windows.reduce((shortest, window) => (duration(window) < duration(shortest) ? window : shortest));
  const long = mostUrgentWindow(windows.filter((window) => window !== short));
  return long === null ? [short] : [short, long];
}

function pillLinesOf(reading: QuotaToolbarReading, readable: boolean): readonly PillLine[] {
  if (!readable) return [];
  if (reading.lines.length > 0) {
    const entries = reading.lines.map((window, index) => ({
      index,
      percent: displayPercent(window.usedPercent),
      rawPercent: window.usedPercent,
      severity: meterSeverity(window),
    }));
    const selected = entries.length <= 2
      ? entries
      : [...entries]
        .sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || (b.rawPercent - a.rawPercent))
        .slice(0, 2)
        .sort((a, b) => a.index - b.index);
    return selected.map(({ percent, severity }) => ({ percent, severity }));
  }
  if (reading.spendPercent !== undefined) {
    return [{ percent: displayPercent(reading.spendPercent), severity: spendSeverity(reading.spendPercent) }];
  }
  return [];
}

export function ringPresentationOf(
  reading: QuotaToolbarReading,
  data: QuotaSummaryDto | null,
  placement: QuotaSummaryPlacement = "top",
): RingPresentation {
  const provider = reading.account?.quota ?? providerDtoOf(data, reading.id);
  const loading = data === null;
  const status = provider?.status;
  const readable = !loading && hasReadableWindows(reading.id, provider);
  const windows = readable ? readableWindows(reading.id, provider) : [];
  const primary = mostUrgentWindow(windows);

  const percent = primary !== null
    ? primary.usedPercent
    : (readable && reading.spendPercent !== undefined ? reading.spendPercent : null);
  const severity: RingSeverity = primary !== null
    ? meterSeverity(primary)
    : (percent !== null ? spendSeverity(percent) : "normal");
  const pillLines = pillLinesOf(reading, readable);
  const elevated = readable && severity !== "normal" && pillLines.length > 0;
  const showPercent = elevated || (placement === "rail" && readable && pillLines.length > 0);

  return {
    id: reading.id,
    provider,
    windows,
    loading,
    disconnected: !loading && !readable,
    stale: !loading && readable && status !== "ok",
    exhausted: readable && percent !== null && percent >= 100,
    percent,
    severity,
    pillLines,
    elevated,
    showPercent,
  };
}

function ringArcOffset(percent: number): number {
  const clamped = Math.min(100, Math.max(0, percent));
  if (clamped <= 0) return RING_CIRCUMFERENCE;
  const visual = Math.max(clamped, RING_MIN_VISIBLE_PERCENT);
  return RING_CIRCUMFERENCE * (1 - visual / 100);
}

function readingAriaLabel(
  reading: QuotaToolbarReading,
  data: QuotaSummaryDto | null,
  mobile: boolean,
  t: T,
): string {
  const name = reading.account?.name ?? providerName(reading.id, mobile);
  if (data === null) return `${name} · ${t("quota.toolbar.empty")}`;
  if (isUnqueriedHostProvider(reading.id, providerDtoOf(data, reading.id))) {
    return `${name} · ${t("quota.toolbar.antigravity.unqueried")}`;
  }
  const windowsText = reading.lines.length === 0
    ? (reading.spendPercent !== undefined
      ? t("quota.gemini.budget.used", { pct: displayPercent(reading.spendPercent) })
      : "–")
    : reading.lines.map((window) => `${windowLabel(window, t)} ${t("quota.meter.used", { pct: displayPercent(window.usedPercent) })}`).join(" · ");
  return t("quota.toolbar.reading", { provider: name, windows: windowsText });
}

function currentLocale(): ConsoleLocale {
  return document.documentElement.lang === "ko" ? "ko" : "en";
}

export const QUOTA_PANEL_OPEN_EVENT = "fleet:quota-panel-open";

function openProviderConnections(win: Window): void {
  win.dispatchEvent(new CustomEvent("fleet:open-models-page", { detail: { section: "providers" } }));
}

/** 채팅에서 시작한 로그인은 공급자 연결에서 이어간다. 폰은 사용량 설정, 요약이 없는 창은 상주 로그인 패널을 쓴다. */
export function requestQuotaPanelOpen(): void {
  if (getViewModeSnapshot().effective === "mobile") {
    openSettingsSurface(pluginSettingsSectionId(QUOTA_PLUGIN_ID, QUOTA_USAGE_SECTION_ID));
    return;
  }
  closeSettingsModal();
  window.setTimeout(() => {
    const visible = (element: HTMLElement | null): element is HTMLElement => element !== null && element.getClientRects().length > 0;
    const summary = document.querySelector<HTMLElement>(".quota-toolbar-summary");
    if (visible(summary)) {
      openProviderConnections(window);
      return;
    }
    window.dispatchEvent(new Event(QUOTA_PANEL_OPEN_EVENT));
  }, 0);
}

/** 요약이 서는 자리. `top`은 입력창 위 한 줄, `capsule`은 입력 캡슐 안, `rail`은 데스크톱 컨텍스트 레일 카드 맨 아래(브라우저 칩 아래)의 세로 열이다. */
export type QuotaSummaryPlacement = "top" | "capsule" | "rail";

export interface QuotaToolbarSummaryProps {
  /** 생략하면 데스크톱으로 다룬다. */
  readonly layout?: "mobile" | "desktop";
  readonly placement?: QuotaSummaryPlacement;
  /** 상세 팝업을 여는 닻 요소. 버튼 포커스는 요약이 소유한다. */
  readonly popoverAnchorRef: RefObject<HTMLElement | null>;
}

export function QuotaToolbarSummary({ popoverAnchorRef, layout, placement = "top" }: QuotaToolbarSummaryProps) {
  const mobile = layout === "mobile";
  const inCapsule = placement === "capsule";
  // 레일 자리는 링 모양 그대로 세로로 서고, 공급자 사이에 짧은 디바이더를 둔다. 상세 카드·팝업은 레일 왼쪽으로 열린다.
  const inRail = placement === "rail";
  const placementClass = inCapsule ? " quota-toolbar-summary--capsule" : inRail ? " quota-toolbar-summary--rail" : "";
  const { toolbarProviders: shown, providerOrder, loaded } = useStoreSnapshot(subscribeQuotaToolbarSetting, getQuotaToolbarSetting);
  const snapshot = useStoreSnapshot(subscribeQuotaSummary, getQuotaSummarySnapshot);
  const api = useStoreSnapshot(subscribeQuotaApi, getQuotaApi);
  const [active, setActive] = useState<{
    id: string;
    anchor: HTMLButtonElement;
    value: { providerId: ProviderId | null; accountId: string | null };
  } | null>(null);
  const open = active !== null;
  const { present, surfaceRef } = useAnchoredPopover({
    active: inRail && loaded && api !== null ? active : null,
    side: "right",
    onSuperseded: () => setActive(null),
  });
  const popup = inRail ? present : active;
  useLayoutEffect(() => {
    if (inRail && (!loaded || !api)) setActive(null);
  }, [inRail, loaded, api]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [cardState, setCardState] = useState<{
    readonly ringKey: string;
    readonly anchor: HTMLButtonElement;
    readonly visible: boolean;
    readonly gliding: boolean;
  } | null>(null);

  const summaryRef = useRef<HTMLElement | null>(null);
  const ringRefs = useRef(new Map<ProviderId, HTMLElement>());
  const showTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);
  const hiddenAtRef = useRef(0);
  const visibleRef = useRef(false);
  visibleRef.current = cardState?.visible === true;

  const [dragSession, setDragSession] = useState<RailDragSession | null>(null);
  const dragSessionRef = useRef<RailDragSession | null>(null);
  const detachDragListenersRef = useRef<(() => void) | null>(null);
  const pendingFlipRef = useRef<PendingFlip | null>(null);
  const flipFrameRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const escapedPointerCleanupRef = useRef<(() => void) | null>(null);

  const readings = loaded ? toolbarReadings(snapshot.data, shown, providerOrder) : [];
  const visibleIds = readings.map((reading) => reading.id);
  const orderKey = visibleIds.join(",");
  const providerOrderRef = useRef(providerOrder);
  providerOrderRef.current = providerOrder;
  const visibleIdsRef = useRef<readonly ProviderId[]>(visibleIds);
  visibleIdsRef.current = visibleIds;

  const popoverId = useId();
  const hoverCardId = useId();

  const clearHoverTimers = useCallback(() => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, []);

  const hideHover = useCallback((immediate = false) => {
    clearHoverTimers();
    if (visibleRef.current) hiddenAtRef.current = performance.now();
    setHoveredId(null);
    if (immediate) {
      setCardState(null);
      return;
    }
    setCardState((current) => (current === null ? null : { ...current, visible: false, gliding: false }));
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setCardState((current) => (current?.visible === false ? null : current));
    }, HOVER_EXIT_UNMOUNT_MS);
  }, [clearHoverTimers]);

  const requestHover = useCallback((id: string, anchor: HTMLButtonElement, immediate = false) => {
    if (open) return;
    clearHoverTimers();
    setHoveredId(id);
    const alreadyVisible = visibleRef.current;
    const withinGrace = performance.now() - hiddenAtRef.current < HOVER_HANDOFF_GRACE_MS;
    const showNow = () => {
      setCardState((current) => ({
        ringKey: id,
        anchor,
        visible: true,
        gliding: current !== null && current.visible && current.ringKey !== id,
      }));
    };
    if (immediate || alreadyVisible || withinGrace) {
      showNow();
      return;
    }
    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null;
      showNow();
    }, HOVER_SHOW_DELAY_MS);
  }, [open, clearHoverTimers]);

  // 뷰포트 변화·창 블러·Escape에서는 떠 있는 호버 카드를 즉시 거둔다.
  useEffect(() => {
    if (cardState === null) return;
    const onDismiss = () => hideHover(true);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      hideHover(false);
    };
    window.addEventListener("blur", onDismiss);
    const unsubResize = subscribeConsoleAreaResize(onDismiss);
    window.addEventListener("scroll", onDismiss, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", onDismiss);
      unsubResize();
      window.removeEventListener("scroll", onDismiss, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [cardState !== null, hideHover]);

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers]);

  const clearSuppressClick = useCallback(() => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    if (escapedPointerCleanupRef.current !== null) {
      escapedPointerCleanupRef.current();
      escapedPointerCleanupRef.current = null;
    }
    suppressClickRef.current = false;
  }, []);

  const armSuppressClick = useCallback((waitForPointerId?: number) => {
    clearSuppressClick();
    suppressClickRef.current = true;
    const scheduleRelease = () => {
      if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = window.setTimeout(() => {
        suppressClickTimerRef.current = null;
        suppressClickRef.current = false;
      }, 0);
    };
    if (waitForPointerId === undefined) {
      scheduleRelease();
      return;
    }
    // Escape로 끌기를 취소한 뒤 아직 버튼을 누르고 있으면, 그 포인터가 떨어질 때까지 클릭 누출을 막는다.
    const cleanup = () => {
      window.removeEventListener("pointerup", onDone, true);
      window.removeEventListener("pointercancel", onDone, true);
      window.removeEventListener("blur", onBlur);
      escapedPointerCleanupRef.current = null;
    };
    const onDone = (event: PointerEvent) => {
      if (event.pointerId !== waitForPointerId) return;
      cleanup();
      scheduleRelease();
    };
    const onBlur = () => {
      cleanup();
      suppressClickRef.current = false;
    };
    window.addEventListener("pointerup", onDone, true);
    window.addEventListener("pointercancel", onDone, true);
    window.addEventListener("blur", onBlur);
    escapedPointerCleanupRef.current = cleanup;
  }, [clearSuppressClick]);

  const cancelInFlightFlip = useCallback(() => {
    const win = getOwnerWindow(summaryRef.current) ?? window;
    if (flipFrameRef.current !== null) {
      win.cancelAnimationFrame(flipFrameRef.current);
      flipFrameRef.current = null;
    }
    pendingFlipRef.current = null;
    for (const node of ringRefs.current.values()) {
      node.style.transition = "";
      node.style.transform = "";
    }
  }, []);

  const releaseDragCapture = useCallback((sourceId: ProviderId, pointerId: number) => {
    const node = ringRefs.current.get(sourceId);
    if (!node || typeof node.hasPointerCapture !== "function") return;
    try {
      if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId);
    } catch {
      /* 이미 해제된 캡처는 무시한다. */
    }
  }, []);

  const detachDragListeners = useCallback(() => {
    if (detachDragListenersRef.current !== null) {
      detachDragListenersRef.current();
      detachDragListenersRef.current = null;
    }
  }, []);

  const finishRailDrag = useCallback((commit: boolean, viaEscape: boolean) => {
    const snap = dragSessionRef.current;
    detachDragListeners();
    if (snap === null) return;
    releaseDragCapture(snap.sourceId, snap.pointerId);
    if (snap.dragging) {
      const tops = new Map<ProviderId, number>();
      for (const [id, node] of ringRefs.current) {
        tops.set(id, node.getBoundingClientRect().top);
      }
      pendingFlipRef.current = { tops, draggedId: snap.sourceId };
      armSuppressClick(viaEscape ? snap.pointerId : undefined);
    }
    dragSessionRef.current = null;
    setDragSession(null);
    if (commit && snap.dragging && snap.targetIndex !== snap.fromIndex) {
      const nextOrder = reorderVisibleProviders(
        providerOrderRef.current,
        visibleIdsRef.current,
        snap.sourceId,
        snap.targetIndex,
      );
      void setQuotaProviderOrder(nextOrder);
    }
  }, [detachDragListeners, releaseDragCapture, armSuppressClick]);

  useEffect(() => () => {
    detachDragListeners();
    clearSuppressClick();
    cancelInFlightFlip();
  }, [detachDragListeners, clearSuppressClick, cancelInFlightFlip]);

  // 끌기 중 공급자 구성이나 배치가 바뀌면 끌기를 안전하게 접는다.
  useEffect(() => {
    const current = dragSessionRef.current;
    if (current === null) return;
    const slotsOrderKey = current.slots.map((slot) => slot.id).join(",");
    if (!inRail || open || visibleIdsRef.current.length <= 1 || slotsOrderKey !== orderKey) {
      detachDragListeners();
      releaseDragCapture(current.sourceId, current.pointerId);
      const node = ringRefs.current.get(current.sourceId);
      if (node) node.style.transform = "";
      dragSessionRef.current = null;
      setDragSession(null);
    }
  }, [inRail, open, orderKey, detachDragListeners, releaseDragCapture]);

  // 놓기·취소 직후 DOM 재배치에서 이웃 링이 역방향으로 튀지 않게 잡고, 남은 거리만 FLIP으로 안착시킨다.
  useLayoutEffect(() => {
    const pending = pendingFlipRef.current;
    if (pending === null) return;
    pendingFlipRef.current = null;
    const win = getOwnerWindow(summaryRef.current);
    if (flipFrameRef.current !== null && win) {
      win.cancelAnimationFrame(flipFrameRef.current);
      flipFrameRef.current = null;
    }
    const reduced = prefersReducedMotion(summaryRef.current);
    const nodes: HTMLElement[] = [];
    const inverted: Array<{ readonly node: HTMLElement; readonly transform: string }> = [];
    for (const [id] of pending.tops) {
      const node = ringRefs.current.get(id);
      if (!node) continue;
      nodes.push(node);
      node.style.transition = "none";
      node.style.transform = "";
    }
    for (const [id, prevTop] of pending.tops) {
      const node = ringRefs.current.get(id);
      if (!node) continue;
      const deltaY = prevTop - node.getBoundingClientRect().top;
      if (reduced) continue;
      if (id === pending.draggedId) {
        inverted.push({ node, transform: `translate3d(0, ${deltaY}px, 0) scale(1.04)` });
      } else if (Math.abs(deltaY) >= 0.5) {
        inverted.push({ node, transform: `translate3d(0, ${deltaY}px, 0)` });
      }
    }
    if (inverted.length > 0) {
      for (const { node, transform } of inverted) {
        node.style.transform = transform;
      }
      summaryRef.current?.getBoundingClientRect();
    }
    const release = () => {
      flipFrameRef.current = null;
      for (const node of nodes) {
        if (!node.isConnected) continue;
        node.style.transition = "";
        node.style.transform = "";
      }
    };
    if (win && typeof win.requestAnimationFrame === "function") {
      flipFrameRef.current = win.requestAnimationFrame(release);
    } else {
      release();
    }
  }, [dragSession, orderKey]);

  // 저장값을 읽기 전에는 그리지 않는다 — 전부(기본)로 그렸다가 저장된 선택으로 줄어드는 깜빡임을 막는다.
  if (!loaded) return null;
  const locale = currentLocale();
  const t = getT(locale, mobile);
  // 저장된 선호는 그대로 두고, 지원하는 공급자만 표시한다.
  const glyphOnly = shown.length === 0;

  const togglePopoverFor = (providerId: ProviderId | null, trigger: HTMLButtonElement, accountId: string | null = null) => {
    hideHover(true);
    if (inRail && !api) return;
    // 모든 링은 한 창을 토글한다. 다른 링으로 닫아도 처음 연 링이 접힘의 기준이다.
    setActive((current) => current ? null : {
      id: accountId ? `codex:${accountId}` : providerId ?? "summary",
      anchor: trigger,
      value: { providerId, accountId },
    });
  };

  const beginRailDrag = (event: ReactPointerEvent<HTMLButtonElement>, sourceId: ProviderId) => {
    hideHover(true);
    clearSuppressClick();
    if (!inRail || open || !event.isPrimary || event.button !== 0) return;
    if (visibleIds.length <= 1) return;
    const fromIndex = visibleIds.indexOf(sourceId);
    if (fromIndex < 0) return;
    cancelInFlightFlip();
    const slots: RailDragSlot[] = [];
    for (const id of visibleIds) {
      const node = ringRefs.current.get(id);
      if (!node) return;
      // :active의 scale(0.93) 같은 transform 오차를 피하려고 레이아웃 좌표(offsetTop/offsetHeight)로 슬롯을 잰다.
      const top = node.offsetTop;
      const height = node.offsetHeight;
      slots.push({ id, top, height, centerY: top + height / 2 });
    }
    const first = slots[0]!;
    const last = slots[slots.length - 1]!;
    const dragged = slots[fromIndex]!;
    const scrollContainer = summaryRef.current?.closest<HTMLElement>(".context-rail-stack") ?? null;
    detachDragListeners();
    const pointerId = event.pointerId;
    dragSessionRef.current = {
      pointerId,
      sourceId,
      fromIndex,
      startX: event.clientX,
      startY: event.clientY,
      startScrollTop: scrollContainer?.scrollTop ?? 0,
      scrollContainer,
      slots,
      minDragY: first.top - dragged.top - RAIL_DRAG_BOUND_SLACK_PX,
      maxDragY: (last.top + last.height) - (dragged.top + dragged.height) + RAIL_DRAG_BOUND_SLACK_PX,
      dragging: false,
      dragY: 0,
      targetIndex: fromIndex,
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const current = dragSessionRef.current;
      if (current === null) return;
      if (moveEvent.pointerType === "mouse" && moveEvent.buttons === 0) {
        finishRailDrag(false, false);
        return;
      }
      if (!current.dragging) {
        const distance = Math.hypot(moveEvent.clientX - current.startX, moveEvent.clientY - current.startY);
        if (distance < RAIL_DRAG_THRESHOLD_PX) return;
        hideHover(true);
        const dragNode = ringRefs.current.get(current.sourceId);
        if (dragNode && typeof dragNode.setPointerCapture === "function") {
          try {
            dragNode.setPointerCapture(moveEvent.pointerId);
          } catch {
            /* 합성 포인터 등 캡처 미지원 환경에서도 window 리스너로 이어간다. */
          }
        }
      }
      moveEvent.preventDefault();
      const scrollDelta = current.scrollContainer ? current.scrollContainer.scrollTop - current.startScrollTop : 0;
      const rawDeltaY = (moveEvent.clientY - current.startY) + scrollDelta;
      const dragY = Math.max(current.minDragY, Math.min(current.maxDragY, rawDeltaY));
      const dragCenterY = current.slots[current.fromIndex]!.centerY + rawDeltaY;
      const targetIndex = computeDragTargetIndex(current.slots, current.fromIndex, dragCenterY);
      const next: RailDragSession = { ...current, dragging: true, dragY, targetIndex };
      dragSessionRef.current = next;
      const dragNode = ringRefs.current.get(current.sourceId);
      if (dragNode) {
        dragNode.style.transform = dragTransformOf(dragY, prefersReducedMotion(summaryRef.current));
      }
      if (!current.dragging || targetIndex !== current.targetIndex) {
        setDragSession(next);
      }
    };
    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      finishRailDrag(true, false);
    };
    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      finishRailDrag(false, false);
    };
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape" || dragSessionRef.current?.dragging !== true) return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      finishRailDrag(false, true);
    };
    const onBlur = () => finishRailDrag(false, false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    detachDragListenersRef.current = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  };

  const reordering = dragSession?.dragging === true;
  const reorderableRail = inRail && visibleIds.length > 1;
  const siblingShifts = reordering
    ? computeSiblingShifts(dragSession.slots, dragSession.fromIndex, dragSession.targetIndex)
    : null;
  const reducedMotion = reordering ? prefersReducedMotion(summaryRef.current) : false;

  const fullSummaryLabel = glyphOnly
    ? t("quota.panel.title")
    : snapshot.data === null
      ? t("quota.toolbar.empty")
      : readings.map((reading) => readingAriaLabel(reading, snapshot.data, mobile, t)).join(" / ");

  // 계정은 공급자 한 칸으로 함께 이동하지만 링·말풍선·사용 한도 진입점은 같은 계정의 자료를 쓴다.
  const accounts = inRail ? snapshot.data?.codexAccounts : undefined;
  const groups = readings.map((reading) => {
    const rows = reading.id === "codex" ? accounts?.rows : undefined;
    const entries: QuotaToolbarReading[] = rows?.length
      ? [...rows].sort((a, b) => Number(b.id === accounts?.selectedId) - Number(a.id === accounts?.selectedId)).map((row) => {
          const selected = row.id === accounts?.selectedId;
          const identity = accountLabels(row, t, rows).name;
          const state = selected ? t("quota.accounts.using") : !accounts?.selectedId ? t("quota.accounts.none") : null;
          const name = [providerName("codex", mobile), identity, state].filter(Boolean).join(" · ");
          return {
            id: "codex", account: { id: row.id, name, quota: row.quota, selected },
            lines: summaryLines(readableWindows("codex", row.quota)),
          };
        })
      : [reading];
    return {
      id: reading.id,
      entries: entries.map((entry) => ({
        key: entry.account ? `codex:${entry.account.id}` : entry.id,
        reading: entry,
        ring: ringPresentationOf(entry, snapshot.data, placement),
      })),
    };
  });
  const presentations = groups.flatMap((group) => group.entries);
  const activeHoverReading = presentations.find((entry) => entry.key === cardState?.ringKey)?.reading ?? null;
  const peakEntry = presentations
    .filter(({ ring }) => !ring.disconnected && !ring.loading && ring.percent !== null)
    .sort((a, b) => (SEVERITY_RANK[b.ring.severity] - SEVERITY_RANK[a.ring.severity]) || ((b.ring.percent ?? 0) - (a.ring.percent ?? 0)))[0] ?? null;

  // 모바일 390px 폭에서는 7개 링이 컴포저 동작 칩과 충돌해 잘린다 — 단일 요약 알약으로 접고 누르면 전체 사용량 팝오버를 연다.
  const mobileCompact = mobile && !glyphOnly;
  const mobilePeak = mobileCompact ? peakEntry?.ring ?? null : null;

  const renderDial = (id: ProviderId, ring: RingPresentation) => {
    const showArc = !ring.disconnected && !ring.loading && ring.percent !== null && ring.percent > 0;
    return (
      <span className="quota-toolbar-summary__dial" aria-hidden="true">
        <svg className="quota-toolbar-summary__svg" viewBox="0 0 24 24">
          {ring.exhausted ? <circle className="quota-toolbar-summary__exhaust" cx="12" cy="12" r="9.3" /> : null}
          <circle
            className={`quota-toolbar-summary__track${ring.disconnected || ring.loading ? " quota-toolbar-summary__track--dotted" : ""}`}
            cx="12"
            cy="12"
            r={RING_RADIUS}
            strokeWidth="1.6"
          />
          {showArc && ring.percent !== null ? (
            <circle
              className={`quota-toolbar-summary__arc quota-toolbar-summary__arc--${ring.severity}`}
              cx="12"
              cy="12"
              r={RING_RADIUS}
              strokeWidth="1.8"
              strokeDasharray={RING_CIRCUMFERENCE.toFixed(2)}
              strokeDashoffset={ringArcOffset(ring.percent).toFixed(2)}
            />
          ) : null}
        </svg>
        <span className={`quota-toolbar-summary__glyph quota-provider__mark quota-provider__mark--${id}`}>
          {providerGlyph(id)}
        </span>
        {ring.stale ? (
          <span className="quota-toolbar-summary__pip quota-toolbar-summary__pip--stale" />
        ) : null}
      </span>
    );
  };

  return (
    <>
      {glyphOnly ? null : <QuotaSummaryHold />}
      {mobileCompact ? (
        <button
          ref={(node) => { summaryRef.current = node; }}
          type="button"
          className={`quota-toolbar-summary quota-toolbar-summary--mobile-pill${placementClass}${mobilePeak ? ` quota-toolbar-summary--${mobilePeak.severity}` : ""}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          aria-label={fullSummaryLabel}
          onClick={(event) => togglePopoverFor(null, event.currentTarget)}
        >
          <QuotaBarsGlyph />
          {mobilePeak && mobilePeak.percent !== null ? <span className="quota-toolbar-summary__mobile-pct">{displayPercent(mobilePeak.percent)}%</span> : null}
        </button>
      ) : glyphOnly ? (
        <button
          ref={(node) => { summaryRef.current = node; }}
          type="button"
          className={`quota-toolbar-summary quota-toolbar-summary--glyph${placementClass}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          aria-label={fullSummaryLabel}
          data-tip={open ? undefined : fullSummaryLabel}
          title={open ? undefined : fullSummaryLabel}
          onClick={(event) => togglePopoverFor(null, event.currentTarget)}
        >
          <QuotaBarsGlyph />
        </button>
      ) : (
        <div
          ref={(node) => { summaryRef.current = node; }}
          className={`quota-toolbar-summary${placementClass}${reorderableRail ? " quota-toolbar-summary--reorderable" : ""}${reordering ? " is-reordering" : ""}${hoveredId !== null ? " is-hovering" : ""}${open ? " is-open" : ""}`}
          role="group"
          aria-label={t("quota.toolbar.group")}
          onPointerLeave={() => {
            if (dragSessionRef.current !== null) return;
            if (hoveredId !== null || cardState !== null) hideHover(false);
          }}
        >
          {groups.map(({ id, entries }, index) => {
            const grouped = Boolean(entries[0]?.reading.account);
            const isDragging = reordering && dragSession.sourceId === id;
            const shiftY = !isDragging ? siblingShifts?.get(id) : undefined;
            const ringStyle: CSSProperties | undefined = isDragging
              ? { transform: dragTransformOf(dragSessionRef.current?.dragY ?? dragSession.dragY, reducedMotion) }
              : shiftY !== undefined
                ? { transform: `translate3d(0, ${shiftY}px, 0)` }
                : undefined;
            const slotRef = (node: HTMLElement | null) => {
              if (node) ringRefs.current.set(id, node);
              else ringRefs.current.delete(id);
            };
            const buttons = entries.map(({ key, reading, ring }) => {
              const ariaLabel = readingAriaLabel(reading, snapshot.data, mobile, t);
              const hovered = hoveredId === key;
              const ringClassName = [
                "quota-toolbar-summary__ring",
                reading.account && !reading.account.selected ? "quota-toolbar-summary__ring--child" : "",
                ring.elevated ? "quota-toolbar-summary__ring--elevated" : "",
                ring.showPercent && !ring.elevated ? "quota-toolbar-summary__ring--percent" : "",
                ring.disconnected || ring.loading ? "quota-toolbar-summary__ring--muted" : "",
                ring.stale ? "quota-toolbar-summary__ring--stale" : "",
                hovered ? "is-hovered" : "",
                isDragging ? "is-dragging" : "",
              ].filter(Boolean).join(" ");
              return (
                <button
                  key={key}
                  ref={grouped ? undefined : slotRef}
                  type="button"
                  data-provider={reading.id}
                  className={ringClassName}
                  style={grouped ? undefined : ringStyle}
                  aria-haspopup="dialog"
                  aria-expanded={open}
                  aria-controls={open ? popoverId : undefined}
                  aria-describedby={cardState?.visible && cardState.ringKey === key ? hoverCardId : undefined}
                  aria-label={ariaLabel}
                  onPointerEnter={(event) => {
                    if (event.pointerType === "touch" || dragSessionRef.current !== null) return;
                    requestHover(key, event.currentTarget, false);
                  }}
                  onPointerDown={(event) => beginRailDrag(event, reading.id)}
                  onFocus={(event) => {
                    if (dragSessionRef.current !== null || !event.currentTarget.matches(":focus-visible")) return;
                    requestHover(key, event.currentTarget, true);
                  }}
                  onBlur={() => {
                    if (hoveredId === key) hideHover(false);
                  }}
                  onClick={(event) => {
                    if (suppressClickRef.current) {
                      clearSuppressClick();
                      event.preventDefault();
                      event.stopPropagation();
                      return;
                    }
                    togglePopoverFor(reading.id, event.currentTarget, reading.account?.id);
                  }}
                >
                  {renderDial(reading.id, ring)}
                  <span className="quota-toolbar-summary__pill-slot" aria-hidden="true">
                    <span className="quota-toolbar-summary__pill-lines">
                      {ring.pillLines.map((line, index) => (
                        <span key={index} className={`quota-toolbar-summary__pct quota-toolbar-summary__pct--${line.severity}`}>
                          {line.percent}%
                        </span>
                      ))}
                    </span>
                  </span>
                </button>
              );
            });
            return (
              <Fragment key={id}>
                {inRail && index > 0 ? <hr className="quota-toolbar-summary__divider" aria-hidden="true" /> : null}
                {grouped ? (
                  <div ref={slotRef} style={ringStyle} className={`quota-toolbar-summary__accounts${isDragging ? " is-dragging" : ""}`}>
                    {buttons}
                  </div>
                ) : buttons}
              </Fragment>
            );
          })}
          {inCapsule ? (
            // 좁은 캡슐(420px 이하)에서 링 대신 서는 막대 글리프 — 누르면 전체 사용 한도를 연다.
            <button
              type="button"
              className="quota-toolbar-summary__compact-glyph"
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-controls={open ? popoverId : undefined}
              aria-label={fullSummaryLabel}
              onClick={(event) => togglePopoverFor(null, event.currentTarget)}
            >
              <QuotaBarsGlyph />
            </button>
          ) : null}
        </div>
      )}
      {!popup && cardState !== null && activeHoverReading !== null ? (
        <QuotaHoverCard
          id={hoverCardId}
          anchor={cardState.anchor}
          visible={cardState.visible}
          gliding={cardState.gliding}
          reading={activeHoverReading}
          data={snapshot.data}
          locale={locale}
          mobile={mobile}
          t={t}
          side={inRail}
        />
      ) : null}
      {popup && api ? (
        <QuotaPopover
          api={api}
          id={popoverId}
          anchorRef={summaryRef}
          placementAnchorRef={popoverAnchorRef}
          inCapsule={inCapsule}
          railRef={inRail ? surfaceRef : null}
          open={open}
          locale={locale}
          mobile={mobile}
          spotlightProvider={popup.value.providerId}
          spotlightAccount={popup.value.accountId}
          onClose={(restoreFocus) => {
            setActive(null);
            if (restoreFocus) {
              const target = popup.anchor.isConnected ? popup.anchor : summaryRef.current?.querySelector("button") ?? summaryRef.current;
              if (inRail) target?.focus({ preventScroll: true });
              else target?.focus();
            }
          }}
        />
      ) : null}
    </>
  );
}

/**
 * 개별 공급자 링 위에 부드럽게 떠오르는 공유 호버 카드.
 * 이웃 링으로 커서를 옮겨도 노드를 재마운트하지 않고 transform으로 수평 글라이드한다.
 */
function QuotaHoverCard({
  id,
  anchor,
  visible,
  gliding,
  reading,
  data,
  locale,
  mobile,
  t,
  side = false,
}: {
  readonly id: string;
  readonly anchor: HTMLButtonElement;
  readonly visible: boolean;
  readonly gliding: boolean;
  readonly reading: QuotaToolbarReading;
  readonly data: QuotaSummaryDto | null;
  readonly locale: ConsoleLocale;
  readonly mobile: boolean;
  readonly t: T;
  /** 레일 자리 — 카드가 링 위가 아니라 레일 왼쪽, 링 높이에 뜬다. */
  readonly side?: boolean;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [entered, setEntered] = useState(false);
  const [placement, setPlacement] = useState<"above" | "below" | "left">(side ? "left" : "above");
  const [now, setNow] = useState(Date.now());
  const ring = ringPresentationOf(reading, data);
  const provider = ring.provider;
  const name = reading.account?.name ?? providerName(reading.id, mobile);
  const hostRead = isHostQuotaProvider(reading.id);

  useEffect(() => {
    setNow(Date.now());
    const ticker = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(ticker);
  }, [reading.id, provider?.fetchedAt]);

  useLayoutEffect(() => {
    const element = cardRef.current;
    const win = getOwnerWindow(element) ?? getOwnerWindow(anchor);
    if (element === null || !win || !anchor.isConnected) return;
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(element);
    const rect = anchor.getBoundingClientRect();
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (side) {
      // 레일 열의 왼쪽 끝(링이 아니라 열)에서 띄워 열린 카드가 이웃 링을 가리지 않는다. 세로는 링 가운데에 맞추고 영역 안에 가둔다.
      const column = anchor.closest(".context-rail-quota") ?? anchor;
      const left = column.getBoundingClientRect().left - HOVER_GAP - width;
      const top = Math.max(area.top + VIEWPORT_MARGIN, Math.min(rect.top + rect.height / 2 - height / 2, area.bottom - height - VIEWPORT_MARGIN));
      element.style.setProperty("--quota-hover-x", `${Math.round(Math.max(area.left + VIEWPORT_MARGIN, left) - origin.x)}px`);
      element.style.setProperty("--quota-hover-y", `${Math.round(top - origin.y)}px`);
      element.style.setProperty("--quota-hover-arrow-y", `${Math.round(Math.max(HOVER_ARROW_INSET, Math.min(rect.top + rect.height / 2 - top, height - HOVER_ARROW_INSET)))}px`);
      setPlacement("left");
      return;
    }
    const center = rect.left + rect.width / 2;
    const winLeft = Math.max(area.left + VIEWPORT_MARGIN, Math.min(center - width / 2, area.right - width - VIEWPORT_MARGIN));
    const aboveTop = rect.top - HOVER_GAP - height;
    const below = aboveTop < area.top + VIEWPORT_MARGIN;
    const winTop = below
      ? Math.min(rect.bottom + HOVER_GAP, area.bottom - height - VIEWPORT_MARGIN)
      : aboveTop;
    const arrowX = Math.max(HOVER_ARROW_INSET, Math.min(center - winLeft, width - HOVER_ARROW_INSET));
    element.style.setProperty("--quota-hover-x", `${Math.round(winLeft - origin.x)}px`);
    element.style.setProperty("--quota-hover-y", `${Math.round(winTop - origin.y)}px`);
    element.style.setProperty("--quota-hover-arrow-x", `${Math.round(arrowX)}px`);
    setPlacement(below ? "below" : "above");
  }, [anchor, reading.id, data, visible, side]);

  // 첫 등장은 (0,0)에서 날아오지 않도록 위치를 잡은 다음 프레임에 부드럽게 떠오른다.
  useEffect(() => {
    if (!visible) {
      setEntered(false);
      return;
    }
    const win = getOwnerWindow(anchor);
    if (!win) { setEntered(true); return undefined; }
    const frame = win.requestAnimationFrame(() => setEntered(true));
    return () => win.cancelAnimationFrame(frame);
  }, [anchor, visible]);

  const statusNote = (): string => {
    if (ring.loading) return t("quota.hover.loading");
    if (isUnqueriedHostProvider(reading.id, provider)) return t("quota.hover.antigravity.unqueried");
    switch (provider?.status) {
      case "expired": return t("quota.hover.expired");
      case "no_subscription": return t(NO_SUBSCRIPTION_KEY[reading.id]);
      case "error": return t("quota.hover.error");
      default: return t("quota.hover.disconnected");
    }
  };

  const spendProvider = !ring.loading && !ring.disconnected && isSpendProvider(reading.id) && provider?.spend !== undefined
    ? reading.id
    : undefined;
  const spend = spendProvider !== undefined ? provider?.spend : undefined;
  const spendPct = spend?.budget !== undefined && isFinitePercent(spend.usedPercent) ? spend.usedPercent : undefined;
  const spendSev: RingSeverity = spendPct !== undefined ? spendSeverity(spendPct) : "normal";
  const spendText = spendProvider !== undefined && spend !== undefined
    ? formatSpendSummary(spendProvider, spend, locale, t)
    : null;

  const isShown = visible && entered;

  return (
    <PopupPortal open mode="passive">
      <div
        ref={cardRef}
        id={id}
        role="tooltip"
        data-placement={placement}
        aria-hidden={!isShown || undefined}
        className={`quota-hover-card${isShown ? " is-visible" : ""}${gliding ? " is-gliding" : ""}`}
      >
      <div className="quota-hover-card__head">
        <span className={`quota-hover-card__mark quota-provider__mark quota-provider__mark--${reading.id}${ring.disconnected || ring.loading ? " is-muted" : ""}`}>
          {providerGlyph(reading.id)}
        </span>
        <strong className="quota-hover-card__name">{name}</strong>
        {provider?.plan ? (
          <span className="quota-plan">{displayPlanName(reading.id, provider.plan)}</span>
        ) : null}
      </div>

      {ring.loading || ring.disconnected ? (
        <p className="quota-hover-card__status">{statusNote()}</p>
      ) : (
        <div className="quota-hover-card__rows">
          {spend !== undefined && spendText !== null ? (
            <div className={`quota-hover-card__row quota-hover-card__row--${spendSev}`}>
              <div className={`quota-hover-card__row-top${spendPct === undefined ? " quota-hover-card__row-top--solo" : ""}`}>
                <span className="quota-hover-card__label quota-hover-card__spend">{spendText}</span>
                {spendPct !== undefined ? (
                  <span className="quota-hover-card__val">{displayPercent(spendPct)}%</span>
                ) : null}
              </div>
              {spendPct !== undefined ? (
                <div className="quota-hover-card__bar">
                  <span className="quota-hover-card__fill" style={{ width: `${Math.min(100, Math.max(0, spendPct))}%` }} />
                </div>
              ) : null}
            </div>
          ) : null}

          {ring.windows.map((window, index) => {
            const severity = meterSeverity(window);
            const label = windowLabel(window, t);
            const used = isMeasuredWindow(window) ? window.usedPercent : undefined;
            const note = riskNote(window, now, t);
            const projection = projectedSpan(window, now);
            const elapsedMark = elapsedMarkPercent(window);
            const reset = window.resetsAt !== undefined
              ? t("quota.meter.resets", { t: formatCountdown(window.resetsAt, now) })
              : null;
            return (
              <div key={`${window.id}-${window.label ?? index}`} className={`quota-hover-card__row quota-hover-card__row--${severity}`}>
                <div className="quota-hover-card__row-top">
                  <span className="quota-hover-card__label">{label}</span>
                  <span className="quota-hover-card__val">{used === undefined ? "–" : `${displayPercent(used)}%`}</span>
                </div>
                {/* 사용률을 모르는 창은 막대 없이 빈 값(–)과 리셋 시각만 둔다. */}
                {used !== undefined ? (
                  <div className="quota-hover-card__bar">
                    {projection !== null ? (
                      <span
                        className="quota-hover-card__projection"
                        style={{ left: `${projection.left}%`, width: `${projection.width}%` }}
                      />
                    ) : null}
                    <span className="quota-hover-card__fill" style={{ width: `${Math.min(100, Math.max(0, used))}%` }} />
                    {elapsedMark !== null ? (
                      <span className="quota-hover-card__elapsed" style={{ left: `${elapsedMark}%` }} />
                    ) : null}
                  </div>
                ) : null}
                <div className="quota-hover-card__meta">
                  <span className={note !== null ? "quota-hover-card__alert" : undefined}>
                    {note ?? (elapsedMark !== null ? t("quota.meter.elapsed", { pct: elapsedMark }) : "")}
                  </span>
                  {reset !== null ? <span>{reset}</span> : null}
                </div>
              </div>
            );
          })}

          {spendProvider !== undefined && provider?.block !== undefined ? (
            <p className="quota-hover-card__notice quota-hover-card__notice--error">
              {blockMessage(spendProvider, provider.block, t)}
            </p>
          ) : null}

          {hostRead && provider?.status === "error" && provider.fetchedAt !== undefined ? (
            <p className="quota-hover-card__notice quota-hover-card__notice--error">
              {t("quota.hover.antigravity.errorCached", { t: elapsed(provider.fetchedAt, now) })}
            </p>
          ) : ring.stale ? (
            <p className="quota-hover-card__notice quota-hover-card__notice--stale">
              {t("quota.hover.stale", { t: elapsed(provider?.fetchedAt, now) })}
            </p>
          ) : hostRead && provider?.fetchedAt !== undefined ? (
            <p className="quota-hover-card__status">
              {formatUpdatedAgo(provider.fetchedAt, now, t)}
            </p>
          ) : null}
        </div>
      )}

      <div className="quota-hover-card__foot">
        <span>{t("quota.hover.openAll")}</span>
        <span className="quota-hover-card__enter" aria-hidden="true">↵</span>
      </div>
      <span className="quota-hover-card__arrow" aria-hidden="true" />
      </div>
    </PopupPortal>
  );
}

/** 링 요약이 서 있는 동안 요약 폴링을 쥔다. 글리프만 선 상태에서는 읽을 숫자가 없으니 묻지 않는다. */
function QuotaSummaryHold() {
  useEffect(() => holdQuotaSummary(), []);
  return null;
}

const POPOVER_WIDTH = 364;
const POPOVER_GAP = 6;
const VIEWPORT_MARGIN = 8;

interface PopoverPlacement {
  readonly left: number;
  readonly width: number;
  readonly maxHeight: number;
  /** 아래로 열면 top, 위로 열면 bottom(뷰포트 아래 끝에서의 거리). */
  readonly top?: number;
  readonly bottom?: number;
}

/**
 * 요약(입력창 위 줄 또는 캡슐 안 알약)에서 위로 연다. 폭과 높이를 뷰포트 안으로 제한하고,
 * 높이가 낮으면 팝업 안에서 스크롤한다.
 */
export function placePopover(
  anchor: { readonly left: number; readonly width: number; readonly top: number; readonly bottom: number },
  viewport: { readonly width: number; readonly height: number },
  align: "start" | "end" = "start",
): PopoverPlacement {
  const width = Math.max(0, Math.min(POPOVER_WIDTH, viewport.width - VIEWPORT_MARGIN * 2));
  const preferredLeft = align === "end" ? anchor.left + anchor.width - width : anchor.left;
  const left = Math.max(VIEWPORT_MARGIN, Math.min(preferredLeft, viewport.width - width - VIEWPORT_MARGIN));
  const edge = Math.max(VIEWPORT_MARGIN, Math.min(anchor.top - POPOVER_GAP, viewport.height - VIEWPORT_MARGIN));
  return { left, width, maxHeight: Math.max(0, edge - VIEWPORT_MARGIN), bottom: viewport.height - edge };
}

/** 레일 옆에서는 위아래 여백 사이를 모두 쓴다. 내용이 길어질 때만 열의 아래 끝을 넘긴다. */
function placeRailPopover(
  anchor: { readonly left: number; readonly width: number; readonly top: number; readonly bottom: number },
  viewport: { readonly width: number; readonly height: number },
  panelHeight: number,
): PopoverPlacement {
  const width = Math.max(0, Math.min(POPOVER_WIDTH, anchor.left - POPOVER_GAP * 2 - VIEWPORT_MARGIN));
  const left = Math.max(VIEWPORT_MARGIN, anchor.left - POPOVER_GAP * 2 - width);
  // 레일을 위로 스크롤해도 내용이 들어갈 만큼 닻 아래로 내려서 머리와 본문을 모두 보인다.
  const edge = Math.min(viewport.height - VIEWPORT_MARGIN, Math.max(anchor.bottom, VIEWPORT_MARGIN + panelHeight));
  return { left, width, maxHeight: Math.max(0, viewport.height - VIEWPORT_MARGIN * 2), bottom: viewport.height - edge };
}

function measurePopoverAnchor(anchor: HTMLElement, inCapsule: boolean): { readonly left: number; readonly width: number; readonly height: number; readonly top: number; readonly bottom: number } {
  const rect = anchor.getBoundingClientRect();
  if (!inCapsule) return rect;
  const capsule = anchor.closest(".fc-composer-capsule")?.getBoundingClientRect();
  return capsule ? { left: rect.left, width: rect.width, height: capsule.height, top: capsule.top, bottom: capsule.bottom } : rect;
}

/**
 * 사용 한도 팝업 — document.body로 포털해 컴포저의 덱·스크롤 경계에서 잘리지 않게 한다.
 * 자리는 호스트가 준 요약 줄의 화면 좌표로 잡고, 창 크기나 닻 상자가 바뀌면 다시 잡는다.
 * Console 어디든(팝업과 요약 자신은 빼고) 누르면 닫히고, Esc로 닫으면 포커스가 버튼으로 돌아간다.
 */
function QuotaPopover({ api, id, anchorRef, placementAnchorRef, inCapsule, railRef, open, locale, mobile, spotlightProvider, spotlightAccount, onClose }: {
  readonly api: NonNullable<ReturnType<typeof getQuotaApi>>;
  readonly id: string;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly placementAnchorRef: RefObject<HTMLElement | null>;
  readonly inCapsule: boolean;
  /** 레일 자리 — 레일 링 열의 왼쪽으로, 열 아래 끝에 맞춰 위로 연다. */
  readonly railRef: RefObject<HTMLDivElement | null> | null;
  readonly open: boolean;
  readonly locale: ConsoleLocale;
  readonly mobile: boolean;
  readonly spotlightProvider: ProviderId | null;
  readonly spotlightAccount: string | null;
  readonly onClose: (restoreFocus: boolean) => void;
}) {
  const layerId = usePopupLayerId();
  const localRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = railRef ?? localRef;
  const inRail = railRef !== null;
  const computePlacement = (anchor: HTMLElement, win: Window): { readonly key: string; readonly placement: PopoverPlacement } => {
    const rect = measurePopoverAnchor(anchor, inCapsule);
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(popoverRef.current ?? getConsoleAreaPopupRoot());
    const localAnchor = {
      left: rect.left - area.left,
      top: rect.top - area.top,
      bottom: rect.bottom - area.top,
      width: rect.width,
    };
    const panelHeight = inRail ? popoverRef.current?.offsetHeight ?? 0 : 0;
    const placed = inRail
      ? placeRailPopover(localAnchor, { width: area.width, height: area.height }, panelHeight)
      : placePopover(localAnchor, { width: area.width, height: area.height }, "end");
    return {
      key: `${rect.left},${rect.top},${rect.width},${rect.height},${area.left},${area.top},${area.width},${area.height},${origin.x},${origin.y},${panelHeight}`,
      placement: { ...placed, left: placed.left + area.left - origin.x },
    };
  };
  // 첫 렌더부터 자리를 갖고 선다 — 숨은 채로 한 번 그리면 열자마자 주는 포커스가 그 상자에 앉지 못한다.
  const [placement, setPlacement] = useState<PopoverPlacement | null>(() => {
    const anchor = placementAnchorRef.current ?? anchorRef.current;
    const win = getOwnerWindow(anchor);
    return anchor === null || win === null ? null : computePlacement(anchor, win).placement;
  });
  const labelId = `${id}-title`;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const anchor = placementAnchorRef.current ?? anchorRef.current;
    const win = getOwnerWindow(anchor);
    if (!anchor || !win) return;
    // 요약은 크기가 그대로인 채 자리만 옮겨 갈 수 있다. 창 크기·요약 크기 신호로는 그 이동을 듣지 못하므로,
    // 열려 있는 동안만 프레임마다 닻 상자와 Console 영역을 비교해 달라졌을 때만 다시 잡는다.
    let last = "";
    let frame = 0;
    const track = () => {
      const next = computePlacement(anchor, win);
      if (next.key !== last) {
        last = next.key;
        setPlacement(next.placement);
      }
      frame = win.requestAnimationFrame(track);
    };
    track();
    return () => win.cancelAnimationFrame(frame);
  }, [anchorRef, placementAnchorRef, inCapsule, inRail, popoverRef]);

  const placed = placement !== null;
  useEffect(() => {
    if (placed && open) popoverRef.current?.focus({ preventScroll: true });
  }, [placed, open, popoverRef]);

  usePopupDismiss({
    open,
    layerId,
    surfaceRef: popoverRef,
    anchorRefs: [anchorRef],
    outsidePolicy: "topmost",
    onDismiss: (reason) => closeRef.current(reason === "escape"),
  });

  const openProviderModels = useCallback(() => {
    const win = getOwnerWindow(popoverRef.current) ?? window;
    closeRef.current(false);
    openProviderConnections(win);
  }, [popoverRef]);

  const panel = (
    <QuotaPanel
      api={api}
      locale={locale}
      labelId={labelId}
      mobile={mobile}
      spotlightProvider={spotlightProvider}
      spotlightAccount={spotlightAccount}
      onOpenProviderModels={openProviderModels}
      onClose={() => closeRef.current(true)}
    />
  );
  return (
    <PopupPortal open layerId={layerId} mode={open ? "modal" : "passive"}>
      <div
        ref={popoverRef}
        id={id}
        className={`quota-popover${inRail ? " anchored-popover" : placement?.bottom !== undefined ? " quota-popover--above" : ""}`}
        inert={!open}
        aria-hidden={!open || undefined}
        role="dialog"
        aria-labelledby={labelId}
        tabIndex={-1}
        style={placement === null
          ? { visibility: "hidden" }
          : {
            left: placement.left,
            width: placement.width,
            maxHeight: placement.maxHeight,
            ...(placement.top !== undefined ? { top: placement.top } : { bottom: placement.bottom }),
          }}
      >
        {inRail ? (
          <div className="anchored-popover-window">
            <div className="anchored-popover-content">{panel}</div>
          </div>
        ) : panel}
      </div>
    </PopupPortal>
  );
}

/** 고른 공급자가 없을 때와 좁은 캡슐 폴백의 표식 — 막대 글리프. */
function QuotaBarsGlyph() {
  return (
    <svg viewBox="0 0 18 18" stroke="currentColor" fill="none" strokeWidth="1.2" aria-hidden="true">
      <path d="M3 14.5V9m4 5.5V5m4 9.5V7m4 7.5V3.5" />
    </svg>
  );
}
