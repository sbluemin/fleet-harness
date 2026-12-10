import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import "./floating-share-card.css";

export type ShareCardDimensions = {
  readonly width: number;
  readonly height: number;
};

export type ShareCardOffset = {
  readonly x: number;
  readonly y: number;
};

export type ShareCardParentMetrics = {
  readonly width: number;
  readonly height: number;
  readonly inset: number;
  readonly baseBottom: number;
  readonly baseRight: number;
};

export const EMPTY_SHARE_CARD_PARENT_METRICS: ShareCardParentMetrics = {
  width: 0,
  height: 0,
  inset: 0,
  baseBottom: 12,
  baseRight: 12,
};

export type ShareCardResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export type ShareCardStatusTone = "neutral" | "active" | "warn" | "danger";

/**
 * 공용 공유화면 카드가 노출하는 확장 상태 칩 인터페이스.
 * 브라우저·컴퓨터 유스 등 각 기능이 꼭 필요한 상태만 채워 넣고, 공용 카드가 일관된 은은한 모양으로 그린다.
 */
export interface ShareCardStatus {
  readonly label: string;
  readonly title?: string | undefined;
  readonly tone?: ShareCardStatusTone | undefined;
  readonly pulse?: boolean | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
  readonly labelClassName?: string | undefined;
  readonly dataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
}

export interface ShareCardAction {
  readonly key: string;
  readonly label: string;
  readonly title?: string | undefined;
  readonly icon: ReactNode;
  readonly pressed?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onClick: () => void;
}

export interface FloatingShareCardProps {
  readonly cardRef?: ((node: HTMLElement | null) => void) | undefined;
  readonly className?: string | undefined;
  readonly stageClassName?: string | undefined;
  readonly headClassName?: string | undefined;
  readonly titleClassName?: string | undefined;
  readonly subtitleClassName?: string | undefined;
  readonly maximizeClassName?: string | undefined;
  readonly resizeClassName?: string | undefined;
  readonly dataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
  readonly ariaLabel: string;
  readonly actor?: ReactNode | undefined;
  readonly title?: string | null | undefined;
  readonly titleTooltip?: string | null | undefined;
  readonly subtitle?: string | null | undefined;
  readonly subtitleTooltip?: string | null | undefined;
  readonly actions?: readonly ShareCardAction[] | undefined;
  readonly trailingControl?: ReactNode | undefined;
  readonly showMaximize?: boolean | undefined;
  readonly maximizeLabel: string;
  readonly restoreLabel: string;
  readonly onMaximizeChange?: ((maximized: boolean) => void) | undefined;
  readonly hasMedia?: boolean | undefined;
  readonly status?: ShareCardStatus | null | undefined;
  readonly stageOverlay?: ReactNode | undefined;
  readonly children: ReactNode;
  readonly defaultWidth: number;
  readonly defaultStageRatio?: number | undefined;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxStackCardMinHeight?: number | undefined;
  readonly aspectRatio?: number | null | undefined;
  readonly portraitCompact?: boolean | undefined;
  readonly cardGap?: number | undefined;
  readonly edgeMargin?: number | undefined;
  readonly index: number;
  readonly total: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rightCssVar?: string | undefined;
  readonly bottomCssVar?: string | undefined;
  readonly resizable?: boolean | undefined;
  readonly resizeLabel: string;
  readonly onReportMetrics?: ((metrics: ShareCardParentMetrics) => void) | undefined;
  readonly onReportSize?: ((size: ShareCardDimensions) => void) | undefined;
}

const DEFAULT_EDGE_MARGIN = 12;
const DEFAULT_CARD_GAP = 10;
const DEFAULT_STAGE_RATIO = 16 / 10;
const KEYBOARD_RESIZE_STEP = 16;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function chromeTopInset(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).getPropertyValue("--m-chrome-top")) || 0;
}

/**
 * 카드가 놓인 위치에서 가장 넓은 빈 공간 쪽 모서리를 고른다.
 * 기본 우하단 배치(`position === null`)에서는 좌상단(`top-left`)을 반환한다.
 */
export function resolveOpenSpaceResizeCorner(
  position: { readonly x: number; readonly y: number } | null,
  size: ShareCardDimensions,
  parentWidth: number,
  parentHeight: number,
  topInset: number,
): ShareCardResizeCorner {
  if (!position || parentWidth <= 0 || parentHeight <= 0) return "top-left";
  const leftSpace = position.x;
  const rightSpace = Math.max(0, parentWidth - (position.x + size.width));
  const topSpace = Math.max(0, position.y - topInset);
  const bottomSpace = Math.max(0, parentHeight - (position.y + size.height));
  const horizontal = rightSpace > leftSpace ? "right" : "left";
  const vertical = bottomSpace > topSpace ? "bottom" : "top";
  return `${vertical}-${horizontal}` as ShareCardResizeCorner;
}

/**
 * 여러 공유화면 카드가 겹치지 않도록 우·하 기준 초기 오프셋(px)을 계산한다.
 * 오른쪽에서 왼쪽으로 채우고, 넘치면 위 행으로 올린다.
 */
export function computeFloatingShareCardOffsets(
  ids: readonly string[],
  metrics: ShareCardParentMetrics,
  cardSizes: Readonly<Record<string, ShareCardDimensions>>,
  options: {
    readonly defaultWidth: number;
    readonly defaultHeight: number;
    readonly gap?: number | undefined;
    readonly edgeMargin?: number | undefined;
    readonly reserveRight?: number | undefined;
    readonly reserveBottom?: number | undefined;
  },
): readonly ShareCardOffset[] {
  const gap = options.gap ?? DEFAULT_CARD_GAP;
  const edgeMargin = options.edgeMargin ?? DEFAULT_EDGE_MARGIN;
  const reserveRight = options.reserveRight ?? 0;
  const reserveBottom = options.reserveBottom ?? 0;
  if (ids.length <= 1) return ids.map(() => ({ x: reserveRight, y: reserveBottom }));

  const availableWidth = metrics.width > 0
    ? Math.max(options.defaultWidth, metrics.width - metrics.baseRight - reserveRight - edgeMargin)
    : 0;

  const placements: ShareCardOffset[] = [];
  let cursorX = 0;
  let rowY = 0;
  let rowMaxHeight = 0;

  for (let index = 0; index < ids.length; index += 1) {
    const dim = cardSizes[ids[index]!] ?? { width: options.defaultWidth, height: options.defaultHeight };
    if (cursorX > 0 && availableWidth > 0 && cursorX + dim.width > availableWidth) {
      cursorX = 0;
      rowY += rowMaxHeight + gap;
      rowMaxHeight = 0;
    }
    let y = reserveBottom + rowY;
    if (rowY > 0 && metrics.height > 0) {
      const maxY = Math.max(
        reserveBottom + 28,
        metrics.height - metrics.baseBottom - metrics.inset - dim.height - edgeMargin,
      );
      y = Math.min(y, maxY);
    }
    placements.push({ x: reserveRight + cursorX, y });
    cursorX += dim.width + gap;
    rowMaxHeight = Math.max(rowMaxHeight, dim.height);
  }
  return placements;
}

function ResizeCornerGlyph({ corner }: { readonly corner: ShareCardResizeCorner }) {
  // 빈 공간 쪽 모서리를 따라 꺾이는 미세한 각진 아크 — 각 모서리에 맞춰 방향만 돌린다.
  const path = corner === "top-left"
    ? "M10.5 3.5H5.5a2 2 0 0 0-2 2v5"
    : corner === "top-right"
      ? "M5.5 3.5h5a2 2 0 0 1 2 2v5"
      : corner === "bottom-left"
        ? "M3.5 5.5v5a2 2 0 0 0 2 2h5"
        : "M12.5 5.5v5a2 2 0 0 1-2 2h-5";
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

function MaximizeGlyph({ maximized }: { readonly maximized: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {maximized
        ? <><path d="M5 5V2h9v9h-3" /><rect x="2" y="5" width="9" height="9" rx="1" /></>
        : <path d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4" />}
    </svg>
  );
}

function ShareCardStatusPill({ status }: { readonly status: ShareCardStatus }) {
  const tone = status.tone ?? "neutral";
  const className = [
    "fc-share-card-status",
    status.pulse ? "is-pulsing" : "",
    status.className ?? "",
  ].filter(Boolean).join(" ");
  const labelClassName = [
    "fc-share-card-status-label",
    status.labelClassName ?? "",
  ].filter(Boolean).join(" ");
  const dataAttrs = status.dataAttributes ?? {};
  const tooltip = status.title ?? status.label;

  const content = (
    <>
      <span className="fc-share-card-status-dot" aria-hidden="true" />
      <span className={labelClassName}>{status.label}</span>
    </>
  );

  if (status.onClick) {
    return (
      <button
        type="button"
        className={className}
        data-status-tone={tone}
        title={tooltip}
        aria-label={status.ariaLabel ?? status.label}
        {...dataAttrs}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          status.onClick?.();
        }}
      >
        {content}
      </button>
    );
  }

  return (
    <span
      className={className}
      data-status-tone={tone}
      title={tooltip}
      {...dataAttrs}
    >
      {content}
    </span>
  );
}

/**
 * 사령관 채팅·더 월드·모바일에서 플릿 브라우저 미리보기와 컴퓨터 유스 화면공유가 공유하는
 * 단일 부유 카드 컴포넌트(SSOT).
 *
 * - 기본 우하단 배치에서는 빈 공간 쪽 모서리(좌상단)에 크기 조절 손잡이를 두고, 카드를 다른 사분면으로 옮기면
 *   손잡이도 가장 넓은 빈 공간 쪽 모서리로 따라간다.
 * - 리사이즈는 포인터·키보드 모두 반대쪽 모서리를 고정한 채 크기를 늘리거나 줄인다.
 * - 하단 중앙 상태 표시는 `status` 인터페이스(`ShareCardStatus`)로 주입받아 브라우저·컴퓨터 유스가 확장한다.
 */
export function FloatingShareCard({
  cardRef,
  className,
  stageClassName,
  headClassName,
  titleClassName,
  subtitleClassName,
  maximizeClassName,
  resizeClassName,
  dataAttributes,
  ariaLabel,
  actor,
  title,
  titleTooltip,
  subtitle,
  subtitleTooltip,
  actions,
  trailingControl,
  showMaximize = true,
  maximizeLabel,
  restoreLabel,
  onMaximizeChange,
  hasMedia = true,
  status = null,
  stageOverlay,
  children,
  defaultWidth,
  defaultStageRatio = DEFAULT_STAGE_RATIO,
  minWidth,
  minHeight,
  maxStackCardMinHeight,
  aspectRatio = null,
  portraitCompact = false,
  cardGap = DEFAULT_CARD_GAP,
  edgeMargin = DEFAULT_EDGE_MARGIN,
  index,
  total,
  offsetX,
  offsetY,
  rightCssVar = "--share-card-right",
  bottomCssVar = "--share-card-bottom",
  resizable = true,
  resizeLabel,
  onReportMetrics,
  onReportSize,
}: FloatingShareCardProps) {
  const internalRef = useRef<HTMLElement | null>(null);
  const headRef = useRef<HTMLDivElement | null>(null);
  const setCombinedRef = useCallback((node: HTMLElement | null) => {
    internalRef.current = node;
    cardRef?.(node);
  }, [cardRef]);

  const initialStageHeight = Math.round(defaultWidth / defaultStageRatio);
  const [size, setSize] = useState<ShareCardDimensions>({ width: defaultWidth, height: initialStageHeight });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const preferredSize = useRef<ShareCardDimensions | null>(null);
  const [position, setPosition] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const positionRef = useRef(position);
  positionRef.current = position;
  const lastBaseBottomRef = useRef(edgeMargin);
  const lastBaseRightRef = useRef(edgeMargin);
  const [parentSize, setParentSize] = useState<{ readonly width: number; readonly height: number; readonly inset: number }>({
    width: 0,
    height: 0,
    inset: 0,
  });
  const [dragging, setDragging] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [activeResizeCorner, setActiveResizeCorner] = useState<ShareCardResizeCorner | null>(null);
  const activeResizeCornerRef = useRef<ShareCardResizeCorner | null>(null);
  const setLockedResizeCorner = useCallback((corner: ShareCardResizeCorner | null) => {
    activeResizeCornerRef.current = corner;
    setActiveResizeCorner(corner);
  }, []);

  const drag = useRef<{
    readonly id: number;
    readonly x: number;
    readonly y: number;
    readonly left: number;
    readonly top: number;
    readonly anchorRight: number;
    readonly anchorBottom: number;
    readonly scaleX: number;
    readonly scaleY: number;
    readonly resizing: boolean;
    readonly corner: ShareCardResizeCorner;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const effectiveMaximized = maximized && hasMedia;
  const hasActor = actor !== undefined && actor !== null && actor !== false;
  const hasTitle = typeof title === "string" && title.length > 0;
  const hasSubtitle = typeof subtitle === "string" && subtitle.length > 0;
  const hasExtraActions = Boolean(actions && actions.length > 0);
  const hasTrailingControl = trailingControl !== undefined && trailingControl !== null && trailingControl !== false;
  const hasHeader = hasActor || hasTitle || hasSubtitle || hasExtraActions || hasTrailingControl;
  const canResize = resizable && hasMedia && !effectiveMaximized;

  const computedCorner = resolveOpenSpaceResizeCorner(
    position,
    size,
    parentSize.width,
    parentSize.height,
    parentSize.inset,
  );
  const resizeCorner: ShareCardResizeCorner = activeResizeCorner ?? computedCorner;

  useEffect(() => {
    const element = internalRef.current;
    const parent = element?.parentElement;
    if (!element || !parent) return undefined;

    const resize = () => {
      const ratio = aspectRatio && aspectRatio > 0 ? aspectRatio : defaultStageRatio;
      const headHeight = hasHeader ? (headRef.current?.offsetHeight || 0) : 0;
      const preferred = preferredSize.current;
      const inset = chromeTopInset(element);

      if (index === 0 && positionRef.current === null) {
        const computed = getComputedStyle(element);
        const rawBottom = Number.parseFloat(computed.bottom);
        const rawRight = Number.parseFloat(computed.right);
        if (Number.isFinite(rawBottom) && rawBottom - offsetY > 0) lastBaseBottomRef.current = rawBottom - offsetY;
        if (Number.isFinite(rawRight) && rawRight - offsetX > 0) lastBaseRightRef.current = rawRight - offsetX;
      }
      const baseBottom = lastBaseBottomRef.current;
      const baseRight = lastBaseRightRef.current;

      setParentSize((prev) => (
        prev.width === parent.clientWidth && prev.height === parent.clientHeight && prev.inset === inset
          ? prev
          : { width: parent.clientWidth, height: parent.clientHeight, inset }
      ));

      if (index === 0 && onReportMetrics) {
        onReportMetrics({
          width: parent.clientWidth,
          height: parent.clientHeight,
          inset,
          baseBottom,
          baseRight,
        });
      }

      const hasParentWidth = parent.clientWidth > 0;
      const hasParentHeight = parent.clientHeight > 0;
      const availableWidth = hasParentWidth ? Math.max(minWidth, parent.clientWidth - edgeMargin * 2) : defaultWidth;
      const availableHeight = hasParentHeight ? Math.max(minHeight, parent.clientHeight - edgeMargin * 2 - inset) : Number.POSITIVE_INFINITY;

      let autoWidth = defaultWidth;
      let autoStageHeight = defaultWidth / ratio;
      if (portraitCompact && ratio < 1) {
        const targetStageHeight = clamp(Math.round(defaultWidth / Math.max(0.75, ratio)), 176, 260);
        autoStageHeight = targetStageHeight;
        autoWidth = clamp(Math.round(targetStageHeight * ratio), 204, defaultWidth);
      } else if (!portraitCompact && ratio < 1) {
        autoWidth = Math.min(defaultWidth, defaultWidth * ratio);
        autoStageHeight = autoWidth / ratio;
      }

      let width = preferred
        ? clamp(preferred.width, minWidth, hasParentWidth ? availableWidth : preferred.width)
        : clamp(autoWidth, minWidth, availableWidth);
      let height = preferred
        ? clamp(preferred.height, minHeight, availableHeight)
        : clamp(headHeight + autoStageHeight, Math.min(minHeight, headHeight + autoStageHeight), availableHeight);

      // 좁은 화면(모바일 등)에서 여러 장이 세로로 쌓일 때 서로 가리지 않게 높이를 맞춘다.
      const singleColumn = hasParentWidth && parent.clientWidth - edgeMargin * 2 < defaultWidth * 2 + cardGap;
      if (total > 1 && singleColumn && !preferred && hasParentHeight) {
        const availableStackHeight = parent.clientHeight - baseBottom - inset - cardGap * (total - 1) - edgeMargin;
        const floorHeight = maxStackCardMinHeight ?? minHeight;
        const maxPerCardHeight = Math.max(floorHeight, Math.floor(availableStackHeight / total));
        if (height > maxPerCardHeight) {
          height = maxPerCardHeight;
          const stageH = Math.max(56, height - headHeight);
          width = clamp(Math.round(stageH * ratio), minWidth, availableWidth);
        }
      }

      const nextSize: ShareCardDimensions = hasHeader
        ? { width: Math.round(width), height: Math.round(height) }
        : { width: Math.round(width), height };
      setSize((previous) => (
        Math.abs(previous.width - nextSize.width) < 0.001 && Math.abs(previous.height - nextSize.height) < 0.001
          ? previous
          : nextSize
      ));

      if (total > 1 && onReportSize) {
        const measuredHeight = hasMedia ? Math.round(nextSize.height) : (element.offsetHeight || Math.round(initialStageHeight));
        onReportSize({ width: Math.round(nextSize.width), height: measuredHeight });
      }

      if (hasParentWidth && hasParentHeight) {
        setPosition((previous) => previous ? {
          x: Math.max(0, Math.min(previous.x, parent.clientWidth - nextSize.width)),
          y: Math.max(inset, Math.min(previous.y, parent.clientHeight - nextSize.height)),
        } : null);
      }
    };

    resize();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    if (headRef.current) observer.observe(headRef.current);
    return () => observer.disconnect();
  }, [
    aspectRatio,
    cardGap,
    defaultStageRatio,
    defaultWidth,
    edgeMargin,
    hasHeader,
    hasMedia,
    index,
    initialStageHeight,
    maxStackCardMinHeight,
    minHeight,
    minWidth,
    offsetX,
    offsetY,
    onReportMetrics,
    onReportSize,
    portraitCompact,
    total,
  ]);

  useEffect(() => {
    if (!effectiveMaximized) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMaximized(false);
        onMaximizeChange?.(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [effectiveMaximized, onMaximizeChange]);

  useEffect(() => {
    if (!canResize) setLockedResizeCorner(null);
  }, [canResize, setLockedResizeCorner]);

  const toggleMaximize = useCallback(() => {
    const next = !effectiveMaximized;
    setLockedResizeCorner(null);
    onMaximizeChange?.(next);
    setMaximized(next);
  }, [effectiveMaximized, onMaximizeChange, setLockedResizeCorner]);

  const handleKeyboardResize = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    const delta = {
      ArrowRight: [KEYBOARD_RESIZE_STEP, 0],
      ArrowLeft: [-KEYBOARD_RESIZE_STEP, 0],
      ArrowDown: [0, KEYBOARD_RESIZE_STEP],
      ArrowUp: [0, -KEYBOARD_RESIZE_STEP],
    }[event.key];
    const element = internalRef.current;
    const parent = element?.parentElement;
    if (!delta || !element || !parent) return;
    event.preventDefault();
    event.stopPropagation();

    const bounds = parent.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const scaleX = parent.offsetWidth > 0 && bounds.width > 0 ? bounds.width / parent.offsetWidth : 1;
    const scaleY = parent.offsetHeight > 0 && bounds.height > 0 ? bounds.height / parent.offsetHeight : 1;
    const currentLeft = positionRef.current?.x ?? ((rect.left - bounds.left) / scaleX);
    const currentTop = positionRef.current?.y ?? ((rect.top - bounds.top) / scaleY);
    const currentWidth = sizeRef.current.width;
    const currentHeight = sizeRef.current.height;
    const anchorRight = currentLeft + currentWidth;
    const anchorBottom = currentTop + currentHeight;
    const topInset = chromeTopInset(element);

    const corner = activeResizeCornerRef.current ?? resizeCorner;
    if (activeResizeCornerRef.current === null) {
      setLockedResizeCorner(corner);
    }
    const fromLeft = corner.includes("left");
    const fromTop = corner.includes("top");
    const dw = fromLeft ? -delta[0]! : delta[0]!;
    const dh = fromTop ? -delta[1]! : delta[1]!;

    const maxWidth = fromLeft
      ? (anchorRight > 0 ? Math.max(minWidth, anchorRight) : (parent.clientWidth > 0 ? Math.max(minWidth, parent.clientWidth) : Number.POSITIVE_INFINITY))
      : (parent.clientWidth > 0 ? Math.max(minWidth, parent.clientWidth - currentLeft) : Number.POSITIVE_INFINITY);
    const maxHeight = fromTop
      ? (anchorBottom > topInset ? Math.max(minHeight, anchorBottom - topInset) : (parent.clientHeight > 0 ? Math.max(minHeight, parent.clientHeight - topInset) : Number.POSITIVE_INFINITY))
      : (parent.clientHeight > 0 ? Math.max(minHeight, parent.clientHeight - currentTop) : Number.POSITIVE_INFINITY);

    const nextSize = {
      width: Math.round(clamp(currentWidth + dw, minWidth, maxWidth)),
      height: Math.round(clamp(currentHeight + dh, minHeight, maxHeight)),
    };
    preferredSize.current = nextSize;
    sizeRef.current = nextSize;
    setSize(nextSize);

    if (fromLeft || fromTop) {
      const nextLeft = fromLeft ? Math.max(0, Math.round(anchorRight - nextSize.width)) : Math.round(currentLeft);
      const nextTop = fromTop ? Math.max(topInset, Math.round(anchorBottom - nextSize.height)) : Math.round(currentTop);
      if (positionRef.current !== null || (bounds.width > 0 && bounds.height > 0)) {
        const nextPos = { x: nextLeft, y: nextTop };
        positionRef.current = nextPos;
        setPosition(nextPos);
      }
    }
  }, [minHeight, minWidth, resizeCorner, setLockedResizeCorner]);

  const cardClasses = [
    "fc-share-card",
    className ?? "",
    dragging ? "is-dragging" : "",
    effectiveMaximized ? "is-maximized" : "",
  ].filter(Boolean).join(" ");

  const cardStyle = effectiveMaximized
    ? {
        inset: "var(--m-chrome-top, 0px) 0 0 0",
        width: "100%",
        height: "calc(100% - var(--m-chrome-top, 0px))",
        maxWidth: "100%",
        maxHeight: "calc(100% - var(--m-chrome-top, 0px))",
      }
    : {
        width: hasMedia ? size.width : defaultWidth,
        height: hasMedia ? size.height : undefined,
        ...(position
          ? { left: position.x, top: position.y, right: "auto", bottom: "auto" }
          : {
              ...(offsetX > 0 ? { right: `calc(var(${rightCssVar}, .75rem) + ${offsetX}px)` } : {}),
              ...(offsetY > 0 ? { bottom: `calc(var(${bottomCssVar}, .75rem) + ${offsetY}px)` } : {}),
            }),
      };

  const maximizeButton = showMaximize && hasMedia ? (
    <button
      type="button"
      className={["fc-share-card-btn", maximizeClassName ?? ""].filter(Boolean).join(" ")}
      aria-label={effectiveMaximized ? restoreLabel : maximizeLabel}
      title={effectiveMaximized ? restoreLabel : maximizeLabel}
      aria-pressed={effectiveMaximized}
      onClick={(event) => {
        event.stopPropagation();
        toggleMaximize();
      }}
    >
      <MaximizeGlyph maximized={effectiveMaximized} />
    </button>
  ) : null;

  return (
    <aside
      ref={setCombinedRef}
      className={cardClasses}
      data-resize-corner={canResize ? resizeCorner : undefined}
      aria-label={ariaLabel}
      {...(dataAttributes ?? {})}
      style={cardStyle}
      onPointerDown={(event) => {
        const resizing = canResize && event.target instanceof Element && Boolean(event.target.closest(".fc-share-card-resize"));
        if (event.button !== 0 || effectiveMaximized || (!resizing && event.target instanceof Element && event.target.closest("button"))) return;
        const element = event.currentTarget;
        const parent = element.parentElement;
        if (!parent) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = parent.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        const scaleX = parent.offsetWidth > 0 && bounds.width > 0 ? bounds.width / parent.offsetWidth : 1;
        const scaleY = parent.offsetHeight > 0 && bounds.height > 0 ? bounds.height / parent.offsetHeight : 1;
        const left = (rect.left - bounds.left) / scaleX;
        const top = (rect.top - bounds.top) / scaleY;
        const startWidth = element.offsetWidth || size.width;
        const startHeight = element.offsetHeight || size.height;
        const corner = resizeCorner;
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          left,
          top,
          anchorRight: left + startWidth,
          anchorBottom: top + startHeight,
          scaleX,
          scaleY,
          resizing,
          corner,
          width: startWidth,
          height: startHeight,
        };
        if (resizing) {
          setLockedResizeCorner(corner);
          setPosition({ x: Math.round(left), y: Math.round(top) });
        } else {
          setLockedResizeCorner(null);
        }
        element.setPointerCapture?.(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        const element = event.currentTarget;
        const parent = element.parentElement;
        if (!start || start.id !== event.pointerId || !parent) return;
        event.stopPropagation();
        const dx = (event.clientX - start.x) / start.scaleX;
        const dy = (event.clientY - start.y) / start.scaleY;
        const topInset = chromeTopInset(element);

        if (start.resizing) {
          const fromLeft = start.corner.includes("left");
          const fromTop = start.corner.includes("top");

          const maxWidth = fromLeft
            ? Math.max(minWidth, start.anchorRight)
            : (parent.clientWidth > 0 ? Math.max(minWidth, parent.clientWidth - start.left) : Number.POSITIVE_INFINITY);
          const maxHeight = fromTop
            ? Math.max(minHeight, start.anchorBottom - topInset)
            : (parent.clientHeight > 0 ? Math.max(minHeight, parent.clientHeight - start.top) : Number.POSITIVE_INFINITY);

          const nextWidth = Math.round(clamp(fromLeft ? start.width - dx : start.width + dx, minWidth, maxWidth));
          const nextHeight = Math.round(clamp(fromTop ? start.height - dy : start.height + dy, minHeight, maxHeight));
          const nextLeft = fromLeft ? Math.max(0, Math.round(start.anchorRight - nextWidth)) : Math.round(start.left);
          const nextTop = fromTop ? Math.max(topInset, Math.round(start.anchorBottom - nextHeight)) : Math.round(start.top);

          const nextSize = { width: nextWidth, height: nextHeight };
          preferredSize.current = nextSize;
          setSize(nextSize);
          setPosition({ x: nextLeft, y: nextTop });
          return;
        }

        const elWidth = element.offsetWidth || size.width;
        const elHeight = element.offsetHeight || size.height;
        const maxX = parent.clientWidth > 0 ? Math.max(0, parent.clientWidth - elWidth) : Number.POSITIVE_INFINITY;
        const maxY = parent.clientHeight > 0 ? Math.max(topInset, parent.clientHeight - elHeight) : Number.POSITIVE_INFINITY;
        setPosition({
          x: Math.round(clamp(start.left + dx, 0, maxX)),
          y: Math.round(clamp(start.top + dy, topInset, maxY)),
        });
      }}
      onPointerUp={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        event.stopPropagation();
        drag.current = null;
        setLockedResizeCorner(null);
        setDragging(false);
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setLockedResizeCorner(null);
        setDragging(false);
      }}
      onClick={(event) => event.stopPropagation()}
    >
      {hasHeader ? (
        <div ref={headRef} className={["fc-share-card-head", headClassName ?? ""].filter(Boolean).join(" ")}>
          <div className="fc-share-card-top">
            <span className="fc-share-card-actor">{actor}</span>
            {(hasExtraActions || hasTrailingControl || maximizeButton) ? (
              <span className="fc-share-card-actions">
                {trailingControl}
                {actions?.map((action) => (
                  <button
                    key={action.key}
                    type="button"
                    className={["fc-share-card-btn", action.className ?? ""].filter(Boolean).join(" ")}
                    aria-label={action.label}
                    title={action.title ?? action.label}
                    aria-pressed={action.pressed}
                    onClick={(event) => {
                      event.stopPropagation();
                      action.onClick();
                    }}
                  >
                    {action.icon}
                  </button>
                ))}
                {maximizeButton}
              </span>
            ) : null}
          </div>
          {(hasTitle || hasSubtitle) ? (
            <div className="fc-share-card-meta">
              {hasTitle ? (
                <span className={["fc-share-card-title", titleClassName ?? ""].filter(Boolean).join(" ")} title={titleTooltip ?? title}>
                  {title}
                </span>
              ) : null}
              {hasSubtitle ? (
                <span className={["fc-share-card-subtitle", subtitleClassName ?? ""].filter(Boolean).join(" ")} title={subtitleTooltip ?? subtitle}>
                  {subtitle}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : maximizeButton ? (
        <span className="fc-share-card-floating-actions">{maximizeButton}</span>
      ) : null}

      {hasMedia ? (
        <div className={["fc-share-card-stage", stageClassName ?? ""].filter(Boolean).join(" ")}>
          {children}
          {status ? <ShareCardStatusPill status={status} /> : null}
          {stageOverlay}
        </div>
      ) : (
        <div className="fc-share-card-body">
          {children}
          {stageOverlay}
        </div>
      )}

      {canResize ? (
        <button
          type="button"
          className={["fc-share-card-resize", resizeClassName ?? ""].filter(Boolean).join(" ")}
          data-corner={resizeCorner}
          aria-label={resizeLabel}
          title={resizeLabel}
          onKeyDown={handleKeyboardResize}
          onBlur={() => {
            if (!drag.current?.resizing) setLockedResizeCorner(null);
          }}
        >
          <ResizeCornerGlyph corner={resizeCorner} />
        </button>
      ) : null}
    </aside>
  );
}
