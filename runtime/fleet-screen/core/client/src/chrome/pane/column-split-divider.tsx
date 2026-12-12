import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { KeyValueStore } from "../../runtime/screen-storage.js";
import {
  canResizeColumnSplit,
  clampColumnSplitWidth,
  maxColumnSplitWidth,
  readColumnSplitWidth,
  resizeColumnSplitWithKeyboard,
  writeColumnSplitWidth,
  type ColumnSplitWidthSpec,
} from "./column-split-width.js";
import "./column-split-divider.css";

export interface UseColumnSplitWidthOptions {
  /** 폭 클램프·저장 키·키보드 보폭 규격. */
  readonly spec: ColumnSplitWidthSpec;
  /** 기기 저장소(`storage.device`). 생략 시 세션 메모리만 유지한다. */
  readonly widthStorage?: KeyValueStore | null;
  /** 바깥 수평 분할 컨테이너 폭(px). 생략 시 `splitRef` 부모 요소의 `clientWidth`를 관찰한다. */
  readonly containerWidth?: number;
  /** 분할 칸이 현재 열려 있는지(부모 폭 관찰 여부). */
  readonly active: boolean;
  /** 분할 래퍼 ref (`parentElement.clientWidth` 실측 대상). */
  readonly splitRef: RefObject<HTMLElement | null>;
}

export interface ColumnSplitDividerHandlers {
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

export interface UseColumnSplitWidthResult {
  readonly effectiveWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly resizable: boolean;
  readonly dragging: boolean;
  readonly handlers: ColumnSplitDividerHandlers;
}

/**
 * 오른쪽 분할 칸의 폭 상태·컨테이너 폭 실측·포인터 캡처 드래그·키보드 조절·기기 저장소 영속화를
 * 하나로 묶어 Fleet Browser 분할 칸과 사령관 목표 패널이 동일한 동작을 공유하도록 한다.
 */
export function useColumnSplitWidth({
  spec,
  widthStorage = null,
  containerWidth: providedContainerWidth,
  active,
  splitRef,
}: UseColumnSplitWidthOptions): UseColumnSplitWidthResult {
  const [desiredWidth, setDesiredWidth] = useState<number>(() => readColumnSplitWidth(widthStorage, spec));
  const [measuredContainerWidth, setMeasuredContainerWidth] = useState<number>(0);
  const [dragging, setDragging] = useState(false);

  const dragRef = useRef<{ readonly pointerId: number; readonly startX: number; readonly startWidth: number } | null>(null);
  const widthRef = useRef(desiredWidth);
  widthRef.current = desiredWidth;

  // 저장소나 키가 바뀔 때 저장된 폭을 다시 읽고, 같은 탭·다른 인스턴스 쓰기를 구독한다.
  useEffect(() => {
    const syncWidth = () => {
      const next = readColumnSplitWidth(widthStorage, spec);
      widthRef.current = next;
      setDesiredWidth((current) => (current === next ? current : next));
    };
    syncWidth();
    return widthStorage?.subscribe?.(spec.storageKey, syncWidth);
  }, [widthStorage, spec]);

  // 분할 칸이 닫히거나 비활성화되면 진행 중인 드래그 표식을 정리한다.
  useEffect(() => {
    if (!active) {
      dragRef.current = null;
      setDragging(false);
    }
  }, [active]);

  // 부모 분할 컨테이너 폭 실측(`containerWidth`가 외부에서 주어지지 않았을 때).
  useEffect(() => {
    if (!active || providedContainerWidth !== undefined) return;
    const parent = splitRef.current?.parentElement;
    if (!parent) return;
    const measure = () => {
      setMeasuredContainerWidth(parent.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [active, providedContainerWidth, splitRef]);

  const effectiveContainerWidth = providedContainerWidth ?? measuredContainerWidth;
  const effectiveWidth = clampColumnSplitWidth(desiredWidth, effectiveContainerWidth, spec);
  const resizable = effectiveContainerWidth <= 0 || canResizeColumnSplit(effectiveContainerWidth, spec);
  const maxWidth = effectiveContainerWidth > 0 ? maxColumnSplitWidth(effectiveContainerWidth, spec) : effectiveWidth;

  const commitWidth = (next: number) => {
    const clamped = clampColumnSplitWidth(next, effectiveContainerWidth, spec);
    widthRef.current = clamped;
    setDesiredWidth(clamped);
    writeColumnSplitWidth(widthStorage, clamped, spec);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!resizable || event.button !== 0) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // jsdom 등 포인터 캡처 미지원 환경에서도 드래그 상태는 이어 간다.
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: effectiveWidth,
    };
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const activeDrag = dragRef.current;
    if (activeDrag === null || activeDrag.pointerId !== event.pointerId) return;
    const next = clampColumnSplitWidth(
      activeDrag.startWidth + (activeDrag.startX - event.clientX),
      effectiveContainerWidth,
      spec,
    );
    widthRef.current = next;
    setDesiredWidth(next);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const activeDrag = dragRef.current;
    if (activeDrag === null || activeDrag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // ignore
    }
    writeColumnSplitWidth(widthStorage, widthRef.current, spec);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!resizable) return;
    const next = resizeColumnSplitWithKeyboard(
      effectiveWidth,
      event.key,
      effectiveContainerWidth,
      spec,
      event.shiftKey,
    );
    if (next === effectiveWidth) return;
    event.preventDefault();
    commitWidth(next);
  };

  return {
    effectiveWidth,
    minWidth: spec.minWidthPx,
    maxWidth,
    resizable,
    dragging,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finishDrag,
      onPointerCancel: finishDrag,
      onKeyDown,
    },
  };
}

export interface ColumnSplitDividerProps {
  /** 접근성 라벨(`aria-label`). */
  readonly label: string;
  /** `useColumnSplitWidth`가 반환한 분할 상태. */
  readonly split: UseColumnSplitWidthResult;
  /** 호출부 식별용 추가 클래스(예: `browser-column-divider`). */
  readonly className?: string;
}

/**
 * 오른쪽 분할 칸 왼쪽에 서는 공용 수직 구분선(4px 트랙 + 양쪽 3px 히트 슬롭 + 포인터 캡처 + 키보드 조절).
 */
export function ColumnSplitDivider({ label, split, className }: ColumnSplitDividerProps): ReactElement {
  const classes = [
    "column-split-divider",
    className,
    split.dragging ? "is-dragging" : "",
  ].filter(Boolean).join(" ");

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={split.effectiveWidth}
      aria-valuemin={split.resizable ? split.minWidth : split.effectiveWidth}
      aria-valuemax={split.resizable ? split.maxWidth : split.effectiveWidth}
      aria-disabled={split.resizable ? undefined : true}
      tabIndex={split.resizable ? 0 : -1}
      className={classes}
      onPointerDown={split.handlers.onPointerDown}
      onPointerMove={split.handlers.onPointerMove}
      onPointerUp={split.handlers.onPointerUp}
      onPointerCancel={split.handlers.onPointerCancel}
      onKeyDown={split.handlers.onKeyDown}
    />
  );
}
