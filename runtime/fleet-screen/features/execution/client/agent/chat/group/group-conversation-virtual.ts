import type { AgentConversationEntry } from "../../../../shared/chat-renderer.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "../../../../shared/conversation/types.js";
import type { DispatchTimelineItem } from "./dispatch-flow-model.js";

export type MessageEntry = Extract<GroupTimelineEntry, { kind: "message" }>;
export type DelegationEntry = Extract<GroupTimelineEntry, { kind: "delegation" }>;

/**
 * 화면의 한 줄 — 원장 줄 하나, 또는 턴 접기의 진행 칩 하나. `report` 는 그 말풍선 머리로 옮긴 구성원 보고 줄이다.
 * 칩은 줄이 아니므로 앞뒤 말풍선의 이어짐(머리 생략)을 끊는다.
 */
export type TimelineItem =
  | { readonly kind: "entry"; readonly entry: AgentConversationEntry; readonly report?: DelegationEntry }
  | { readonly kind: "notes"; readonly id: string; readonly speaker: ConversationSpeaker; readonly notes: readonly MessageEntry[]; readonly writing: MessageEntry | null; readonly anchor: MessageEntry };

export type GroupConversationItem = TimelineItem | DispatchTimelineItem;

/** 이 항목 수 이하인 짧은 대화는 가상화 간격 상자 없이 그대로 마운트한다. */
export const VIRTUALIZE_MIN_ITEMS = 28;
/** 첫 레이아웃 전(clientHeight 미확정) 가상 창 계산에 쓰는 기본 뷰포트 높이(px). */
export const DEFAULT_VIEWPORT_HEIGHT = 760;
/** `.group-chat-column` 의 기본 행 간격(`--space-3`) 대체값(px). */
export const DEFAULT_COLUMN_GAP = 12;
/** 보이는 화면 위·아래로 미리 마운트해 둘 여유 높이(px). */
export const OVERSCAN_PX = 800;
/** 스크롤 중 보이는 영역이 마운트 경계에서 이 거리 안으로 들어올 때만 창을 옮긴다(px). */
export const RECOMPUTE_MARGIN_PX = 250;
/** 큰 말풍선에서도 위·아래로 최소 이 개수만큼 여유 행을 마운트한다. */
export const MIN_OVERSCAN_ITEMS = 4;

export const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "textarea:not(:disabled)",
  "select:not(:disabled)",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** 말풍선이 서는 말인가 — 문면이 없는 말은 흐르는 중일 때만 「쓰는 중」으로 선다(`MessageBubble` 과 같은 규칙). */
export const bubbleShown = (entry: Extract<GroupTimelineEntry, { kind: "message" }>): boolean =>
  entry.streaming || entry.text.trim().length > 0 || !!entry.readMedia?.length || !!entry.attachments?.length;

/** 실제 DOM 행을 그리는 항목인가 — 비어 있고 완성된 메시지는 `MessageBubble` 이 null 을 돌려주므로 간격도 세지 않는다. */
export function isRenderableVirtualItem(item: GroupConversationItem): boolean {
  return item.kind === "entry" && item.entry.kind === "message" ? bubbleShown(item.entry) : true;
}

/** 이전 기록 prepend·append 에도 변하지 않는 항목의 안정 React 키. */
export function virtualItemKey(item: GroupConversationItem): string {
  if (item.kind === "dispatch-group") return `${item.group.hub.commodoreId ?? ""}:${item.id}`;
  // 보고 글은 라이브에서 확정 줄로 바뀌어도 같은 말풍선과 펼침 동작을 이어 간다.
  if (item.kind === "entry" && item.entry.kind === "message" && item.entry.report) return `report:${item.entry.report.blockId}`;
  if (item.kind === "entry") return item.entry.id;
  return item.id;
}

/** 스트리밍 토큰마다 변하지 않은 과거 항목의 높이 추정을 재사용하기 위한 내부 불변 페이로드 참조. */
export function virtualItemPayloadRef(item: GroupConversationItem): object {
  if (item.kind === "entry") return item.entry;
  if (item.kind === "dispatch-group") return item.group;
  if (item.kind === "exchange") return item.exchange;
  if (item.kind === "alert-note") return item.entry;
  return item;
}

/** `reveal.entryId` 를 품고 있는 항목의 인덱스를 찾는다. 없으면 -1. */
export function findItemIndexForEntryId(items: readonly GroupConversationItem[], entryId: string): number {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    switch (item.kind) {
      case "entry":
        if (
          item.entry.id === entryId
          || (item.entry.kind === "note" && item.entry.entryIds?.includes(entryId))
          || ("report" in item && item.report?.id === entryId)
        ) return i;
        break;
      case "notes":
        if (item.id === entryId || item.writing?.id === entryId || item.notes.some((note) => note.id === entryId)) return i;
        break;
      case "dispatch-group":
        if (item.id === entryId || item.group.entryIds.includes(entryId)) return i;
        break;
      case "exchange":
        if (item.id === entryId || item.exchange.entryIds.includes(entryId)) return i;
        break;
      case "alert-note":
        if (item.id === entryId || item.entry.id === entryId) return i;
        break;
    }
  }
  return -1;
}

export interface EstimateItemHeightOptions {
  readonly hasTimeBreak: boolean;
  readonly hasDispatchHead: boolean;
  readonly fold: boolean;
  readonly containerWidth: number;
}

export interface CachedEstimatedHeight {
  readonly payload: object;
  readonly hasTimeBreak: boolean;
  readonly hasDispatchHead: boolean;
  readonly fold: boolean;
  readonly containerWidth: number;
  readonly height: number;
}

/** 미측정 항목의 초기 높이 추정(px). 실제 마운트 뒤 `ResizeObserver` 실측값으로 대체된다. */
export function estimateVirtualItemHeight(item: GroupConversationItem, options: EstimateItemHeightOptions): number {
  if (!isRenderableVirtualItem(item)) return 0;
  const timeExtra = options.hasTimeBreak ? 28 : 0;
  switch (item.kind) {
    case "notes":
      return 34 + timeExtra;
    case "dispatch-group": {
      const headExtra = options.hasDispatchHead ? 22 : 0;
      const expanded = item.group.forceOpen || item.group.defaultExpanded;
      return (expanded ? 80 + item.group.targets.length * 76 : 44) + headExtra + timeExtra;
    }
    case "exchange":
      return (item.exchange.kind === "consult" && !item.exchange.failureText ? 44 : 124) + timeExtra;
    case "alert-note":
      return 64 + timeExtra;
    case "entry": {
      const { entry } = item;
      switch (entry.kind) {
        case "message": {
          const width = Math.max(220, Math.min(options.containerWidth || 720, 680) - 28);
          const charsPerLine = Math.max(22, Math.floor(width / 7.5));
          const text = entry.text;
          let lines = 1;
          if (text.length > 0) {
            let nl = 0;
            for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) nl += 1;
            lines = Math.max(nl + 1, Math.ceil(text.length / charsPerLine) + Math.floor(nl * 0.5));
          }
          const attachmentsExtra = entry.attachments?.length ? 56 : 0;
          const reportGoals = entry.speaker.kind === "commodore" && !entry.via ? entry.report?.objectives : undefined;
          let reportExtra = 0;
          if (reportGoals && reportGoals.length > 0) {
            const totalChars = reportGoals.reduce((sum, goal) => sum + goal.title.length + (goal.state ? 10 : 4), 0);
            const reportLines = Math.max(1, Math.ceil(totalChars / Math.max(18, Math.floor(width / 10))));
            reportExtra = reportLines * 22 + 6;
          }
          const headerExtra = entry.speaker.kind === "human" ? 24 : 46;
          const raw = headerExtra + reportExtra + attachmentsExtra + lines * 22;
          const cap = options.fold && entry.speaker.kind === "member" ? 370 : 1600;
          return Math.max(44, Math.round(Math.min(raw, cap))) + timeExtra;
        }
        case "delegation":
        case "plugin-notice":
          return 40 + timeExtra;
        case "board-action":
          return 30 + timeExtra;
        case "member-joined":
        case "member-left":
        case "note":
        case "session-error":
          return 28 + timeExtra;
        case "decision-answer":
          return 88 + entry.answers.length * 44 + timeExtra;
      }
    }
  }
}

/**
 * 페이로드 참조 기반 추정 높이 캐시 조회. 스트리밍 델타에서 변하지 않은 과거 항목은
 * 본문 문자열을 다시 순회하지 않고 O(1) 캐시를 재사용한다.
 */
export function resolveCachedEstimatedHeight(
  cache: Map<string, CachedEstimatedHeight>,
  key: string,
  item: GroupConversationItem,
  options: EstimateItemHeightOptions,
  estimator: (item: GroupConversationItem, options: EstimateItemHeightOptions) => number = estimateVirtualItemHeight,
): number {
  const payload = virtualItemPayloadRef(item);
  const cached = cache.get(key);
  if (
    cached &&
    cached.payload === payload &&
    cached.hasTimeBreak === options.hasTimeBreak &&
    cached.hasDispatchHead === options.hasDispatchHead &&
    cached.fold === options.fold &&
    cached.containerWidth === options.containerWidth
  ) {
    return cached.height;
  }
  const height = estimator(item, options);
  cache.set(key, {
    payload,
    hasTimeBreak: options.hasTimeBreak,
    hasDispatchHead: options.hasDispatchHead,
    fold: options.fold,
    containerWidth: options.containerWidth,
    height,
  });
  return height;
}

export interface VirtualLayout {
  readonly count: number;
  readonly heights: readonly number[];
  readonly offsets: readonly number[];
  readonly renderable: readonly boolean[];
  readonly totalHeight: number;
  readonly firstRenderable: number;
  readonly lastRenderable: number;
}

/** 항목 높이 배열과 행 간격으로 누적 오프셋 표를 만든다. 비렌더 항목(높이 0)은 간격을 차지하지 않는다. */
export function buildVirtualLayout(
  keys: readonly string[],
  measuredHeights: ReadonlyMap<string, number>,
  estimatedHeights: readonly number[],
  gap: number,
): VirtualLayout {
  const count = keys.length;
  const heights = new Array<number>(count);
  const offsets = new Array<number>(count);
  const renderable = new Array<boolean>(count);
  let y = 0;
  let firstRenderable = -1;
  let lastRenderable = -1;

  for (let i = 0; i < count; i += 1) {
    const est = estimatedHeights[i] ?? 0;
    if (est <= 0) {
      heights[i] = 0;
      offsets[i] = y;
      renderable[i] = false;
      continue;
    }
    const measured = measuredHeights.get(keys[i]!);
    const h = measured !== undefined && measured > 0 ? measured : est;
    if (firstRenderable === -1) firstRenderable = i;
    else y += gap;
    offsets[i] = y;
    heights[i] = h;
    renderable[i] = true;
    y += h;
    lastRenderable = i;
  }

  return { count, heights, offsets, renderable, totalHeight: y, firstRenderable, lastRenderable };
}

/** `targetOffset` 이 걸치는 첫 렌더 항목 인덱스를 이진 탐색으로 찾는다. */
export function findIndexAtOffset(layout: VirtualLayout, targetOffset: number): number {
  if (layout.firstRenderable === -1) return 0;
  if (targetOffset <= 0) return layout.firstRenderable;
  if (targetOffset >= layout.totalHeight) return layout.lastRenderable;

  let lo = layout.firstRenderable;
  let hi = layout.lastRenderable;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (layout.offsets[mid]! + layout.heights[mid]! <= targetOffset) lo = mid + 1;
    else hi = mid;
  }
  while (lo < layout.lastRenderable && !layout.renderable[lo]) lo += 1;
  return lo;
}

export interface VirtualRange {
  readonly start: number;
  readonly end: number;
}

export type VirtualAnchorMode =
  | { readonly kind: "tail" }
  | { readonly kind: "scroll"; readonly scrollTop: number }
  | { readonly kind: "index"; readonly index: number };

export interface ComputeVirtualRangeInput {
  readonly layout: VirtualLayout;
  readonly viewportHeight: number;
  readonly mode: VirtualAnchorMode;
  readonly prevRange?: VirtualRange | null;
  readonly overscanPx?: number;
  readonly recomputeMarginPx?: number;
  readonly minOverscanItems?: number;
}

function stepBackwardRenderable(layout: VirtualLayout, fromIndex: number, minItems: number, minTop: number): number {
  let idx = fromIndex;
  let steps = 0;
  while (idx > layout.firstRenderable) {
    if (steps >= minItems && layout.offsets[idx]! <= minTop) break;
    idx -= 1;
    if (layout.renderable[idx]) steps += 1;
  }
  return Math.max(layout.firstRenderable, idx);
}

function stepForwardRenderable(layout: VirtualLayout, fromIndex: number, minItems: number, maxBottom: number): number {
  let idx = fromIndex;
  let steps = 0;
  while (idx < layout.lastRenderable) {
    if (steps >= minItems && layout.offsets[idx]! + layout.heights[idx]! >= maxBottom) break;
    idx += 1;
    if (layout.renderable[idx]) steps += 1;
  }
  return Math.min(layout.lastRenderable, idx);
}

/** 현재 스크롤·고정 기준에 맞는 마운트 구간 `[start, end]`(포함)을 계산한다. */
export function computeVirtualRange({
  layout,
  viewportHeight,
  mode,
  prevRange = null,
  overscanPx = OVERSCAN_PX,
  recomputeMarginPx = RECOMPUTE_MARGIN_PX,
  minOverscanItems = MIN_OVERSCAN_ITEMS,
}: ComputeVirtualRangeInput): VirtualRange {
  if (layout.count === 0 || layout.firstRenderable === -1) return { start: 0, end: -1 };
  const vh = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;

  if (mode.kind === "tail") {
    const end = layout.lastRenderable;
    const minTop = Math.max(0, layout.totalHeight - vh - overscanPx);
    return { start: stepBackwardRenderable(layout, end, minOverscanItems + 6, minTop), end };
  }

  if (mode.kind === "index") {
    const clamped = Math.max(layout.firstRenderable, Math.min(layout.lastRenderable, mode.index));
    const centerY = layout.offsets[clamped]! + layout.heights[clamped]! / 2;
    const minTop = Math.max(0, centerY - vh / 2 - overscanPx);
    const maxBottom = Math.min(layout.totalHeight, centerY + vh / 2 + overscanPx);
    return {
      start: stepBackwardRenderable(layout, clamped, minOverscanItems, minTop),
      end: stepForwardRenderable(layout, clamped, minOverscanItems, maxBottom),
    };
  }

  const top = Math.max(0, mode.scrollTop);
  const bottom = top + vh;

  if (
    prevRange &&
    prevRange.start >= layout.firstRenderable &&
    prevRange.end <= layout.lastRenderable &&
    prevRange.start <= prevRange.end
  ) {
    const prevTop = layout.offsets[prevRange.start]!;
    const prevBottom = layout.offsets[prevRange.end]! + layout.heights[prevRange.end]!;
    const topOk = prevRange.start <= layout.firstRenderable || prevTop <= top - recomputeMarginPx;
    const bottomOk = prevRange.end >= layout.lastRenderable || prevBottom >= bottom + recomputeMarginPx;
    if (topOk && bottomOk) return prevRange;
  }

  const visStart = findIndexAtOffset(layout, top);
  const visEnd = findIndexAtOffset(layout, bottom);
  return {
    start: stepBackwardRenderable(layout, visStart, minOverscanItems, Math.max(0, top - overscanPx)),
    end: stepForwardRenderable(layout, visEnd, minOverscanItems, Math.min(layout.totalHeight, bottom + overscanPx)),
  };
}

export type VirtualSegment =
  | { readonly kind: "spacer"; readonly key: string; readonly start: number; readonly end: number; readonly height: number; readonly hiddenCount: number }
  | { readonly kind: "item"; readonly index: number };

/**
 * 마운트 구간과 고정 핀(포커스·선택·펼침·reveal) 인덱스를 원래 문서 순서 그대로 세그먼트 배열로 묶는다.
 * 비마운트 구간은 하나의 간격 상자(`spacer`)로 합쳐 flex `gap` 을 포함한 정확한 높이를 보존한다.
 */
export function buildMountedSegments(
  layout: VirtualLayout,
  range: VirtualRange,
  pinnedIndices: ReadonlySet<number>,
  disabled: boolean,
): readonly VirtualSegment[] {
  if (layout.count === 0 || layout.firstRenderable === -1) return [];

  if (disabled) {
    const all: VirtualSegment[] = [];
    for (let i = 0; i < layout.count; i += 1) {
      if (layout.renderable[i]) all.push({ kind: "item", index: i });
    }
    return all;
  }

  const mountedSet = new Set<number>();
  const rStart = Math.max(0, range.start);
  const rEnd = Math.min(layout.count - 1, range.end);
  for (let i = rStart; i <= rEnd; i += 1) if (layout.renderable[i]) mountedSet.add(i);
  for (const idx of pinnedIndices) if (idx >= 0 && idx < layout.count && layout.renderable[idx]) mountedSet.add(idx);

  const sorted = Array.from(mountedSet).sort((a, b) => a - b);
  const segments: VirtualSegment[] = [];

  const pushSpacerForGap = (gapStart: number, gapEnd: number) => {
    let firstR = -1;
    let lastR = -1;
    let hiddenCount = 0;
    for (let i = gapStart; i <= gapEnd; i += 1) {
      if (!layout.renderable[i]) continue;
      if (firstR === -1) firstR = i;
      lastR = i;
      hiddenCount += 1;
    }
    if (firstR === -1) return;
    const height = Math.max(0, (layout.offsets[lastR]! + layout.heights[lastR]!) - layout.offsets[firstR]!);
    if (height <= 0) return;
    segments.push({ kind: "spacer", key: `spacer:${firstR}:${lastR}`, start: firstR, end: lastR, height, hiddenCount });
  };

  let cursor = 0;
  for (const index of sorted) {
    if (index > cursor) pushSpacerForGap(cursor, index - 1);
    segments.push({ kind: "item", index });
    cursor = index + 1;
  }
  if (cursor < layout.count) pushSpacerForGap(cursor, layout.count - 1);

  return segments;
}

/** 선택 시작·끝 항목 키 사이에 걸친 모든 항목 키 집합을 구한다(역방향 드래그 포함). */
export function computeSelectionKeyRange(keys: readonly string[], anchorKey: string | null, focusKey: string | null): Set<string> {
  const result = new Set<string>();
  if (!anchorKey && !focusKey) return result;
  let aIdx = -1;
  let fIdx = -1;
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i] === anchorKey) aIdx = i;
    if (keys[i] === focusKey) fIdx = i;
  }
  if (aIdx === -1 && fIdx === -1) return result;
  if (aIdx === -1) { result.add(keys[fIdx]!); return result; }
  if (fIdx === -1) { result.add(keys[aIdx]!); return result; }
  for (let i = Math.min(aIdx, fIdx); i <= Math.max(aIdx, fIdx); i += 1) result.add(keys[i]!);
  return result;
}

/* ── DOM 측정·앵커·포커스 유틸 ─────────────────────────────────────────── */

export interface VisualAnchor {
  readonly key: string;
  readonly offsetTop: number;
  readonly scrollTop: number;
}

export function stringSetsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

export function virtualRangesEqual(a: VirtualRange | null, b: VirtualRange | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.start === b.start && a.end === b.end;
}

export function readSelectionRowKeys(log: HTMLElement | null, keys: readonly string[]): ReadonlySet<string> {
  if (!log || keys.length === 0 || typeof window === "undefined" || typeof window.getSelection !== "function") {
    return EMPTY_STRING_SET;
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return EMPTY_STRING_SET;
  const range = sel.getRangeAt(0);
  const keyOf = (node: Node | null): string | null => {
    const el = node instanceof Element ? node : node?.parentElement ?? null;
    if (!el || !log.contains(el)) return null;
    return el.closest("[data-virtual-key]")?.getAttribute("data-virtual-key") ?? null;
  };
  const startKey = keyOf(range.startContainer);
  const endKey = keyOf(range.endContainer);
  if (startKey && endKey) return computeSelectionKeyRange(keys, startKey, endKey);
  if (startKey) return computeSelectionKeyRange(keys, startKey, keys[keys.length - 1]!);
  if (endKey) return computeSelectionKeyRange(keys, keys[0]!, endKey);
  return EMPTY_STRING_SET;
}

export function queryFocusableElements(container: Element): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.tabIndex < 0) return false;
    if (el.closest('[inert], [aria-hidden="true"], [hidden]')) return false;
    const closedDetails = el.closest("details:not([open])");
    if (closedDetails) {
      const summary = el.closest("summary");
      if (!summary || summary.parentElement !== closedDetails) return false;
    }
    return true;
  });
}

export function measureHeaderOffset(column: Element | null, gap: number): number {
  if (!column) return 0;
  let offset = 0;
  for (const child of Array.from(column.children)) {
    if (child.hasAttribute("data-virtual-row") || child.hasAttribute("data-virtual-spacer")) break;
    if (child.hasAttribute("data-virtual-a11y-expand")) continue;
    const rect = child.getBoundingClientRect();
    const h = rect.height > 0 ? rect.height : (child instanceof HTMLElement ? child.offsetHeight : 0);
    if (h > 0) offset += h + gap;
  }
  return offset;
}

export function readColumnGap(column: Element | null): number {
  if (!column || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return DEFAULT_COLUMN_GAP;
  }
  const parsed = Number.parseFloat(window.getComputedStyle(column).rowGap);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_COLUMN_GAP;
}

export function readCurrentVisualAnchor(log: HTMLElement | null): VisualAnchor | null {
  if (!log || log.closest("[inert]") || log.clientHeight === 0) return null;
  const column = log.firstElementChild;
  if (!column) return null;
  const logRect = log.getBoundingClientRect();
  if (logRect.height <= 0) return null;
  for (const child of Array.from(column.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const key = child.dataset.virtualKey;
    if (!key) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > logRect.top + 1 && rect.top < logRect.bottom) {
      return { key, offsetTop: rect.top - logRect.top, scrollTop: log.scrollTop };
    }
  }
  return null;
}

/** 기준 행의 실제 화면 위치 편차를 보정한다. 외부 스크롤로 scrollTop 이 이미 바뀐 경우나 실측 기하가 없으면 false 를 돌려준다. */
export function compensateAnchorScroll(
  log: HTMLElement,
  anchorRef: { current: VisualAnchor | null },
  rowElements: ReadonlyMap<string, HTMLElement>,
  programmaticTop: { current: number | null },
  allowClampedScrollTop = false,
): boolean {
  const anchor = anchorRef.current;
  if (!anchor) return false;
  if (!allowClampedScrollTop && Math.abs(log.scrollTop - anchor.scrollTop) >= 1) return false;
  const anchorEl = rowElements.get(anchor.key);
  if (!anchorEl?.isConnected) return false;
  const rect = anchorEl.getBoundingClientRect();
  const logRect = log.getBoundingClientRect();
  if (rect.height <= 0 || logRect.height <= 0) return false;
  const delta = (rect.top - logRect.top) - anchor.offsetTop;
  if (Math.abs(delta) >= 0.5) {
    const maxScroll = Math.max(0, log.scrollHeight - log.clientHeight);
    log.scrollTop = Math.min(maxScroll, Math.max(0, log.scrollTop + delta));
    programmaticTop.current = log.scrollTop;
    anchorRef.current = { key: anchor.key, offsetTop: anchor.offsetTop, scrollTop: log.scrollTop };
  }
  return true;
}
