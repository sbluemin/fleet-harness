import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from "react";

import type { PageSlot, PageSurface } from "../../../slots/index.js";
import type { KeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";
import {
  getTransitionalSlots,
  getTransitionalStorage,
  hasTransitionalStorage,
} from "../../../core/client/src/runtime/transitional/index.js";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import {
  BROWSER_COLUMN_MIN_WIDTH_PX,
  canResizeBrowserColumn,
  clampBrowserColumnWidth,
  maxBrowserColumnWidth,
  readBrowserColumnWidth,
  resizeBrowserColumnWithKeyboard,
  writeBrowserColumnWidth,
} from "./browser-pane-width.js";
import { samePageSurface, usePagePresentation } from "./browser-page-slot.js";
import {
  resolveActiveBrowserPageSurface,
  setBrowserColumnOpen,
  useBrowserColumnOpen,
} from "./browser-surface.js";
import { getT as getBrowserT } from "./i18n.js";
import "./browser-column.css";

export interface BrowserColumnProps {
  /** `slots.pages`. null이면 칸과 구분선을 전혀 그리지 않는다. */
  readonly pages: PageSlot | null;
  /** 지금 보이는 서버의 브라우저 표면(`{ connectionId, surfaceId }`). null이면 닫힘. */
  readonly surface: PageSurface | null;
  /** 제어 모드 열림 상태. 생략하면 `pages.onHostRequest`와 `presentation`에 따라 자체 관리한다. */
  readonly open?: boolean;
  /** 열림 상태가 바뀔 때(외부 요청·떼어내기 접힘 포함) 호출된다. */
  readonly onOpenChange?: (open: boolean) => void;
  /** 기기 저장소(`storage.device`). `fleet-console.browser.columnWidth` 읽기·쓰기. */
  readonly widthStorage?: KeyValueStore | null;
  /** 바깥 수평 분할 컨테이너 폭(px). 생략 시 부모 요소의 `clientWidth`를 관찰한다. */
  readonly containerWidth?: number;
  /** 구분선 접근성 라벨. */
  readonly dividerLabel?: string;
}

/**
 * 콘솔 오른쪽에 서는 Fleet Browser 분할 칸 + 끌기 구분선(계약 6.4).
 *
 * - `pages === null`이거나 닫혀 있으면 `null`을 반환해 콘솔이 전체 폭을 차지한다.
 * - 열리면 `host` `<div>`에 `pages.attach(surface, host)`를 붙이고, 접히거나 언마운트될 때 `detach()`를 호출한다.
 * - `pages.presentation(surface)`가 `"detached"`가 되거나 `"attached"`에서 `"none"`으로 바뀌면 즉시 칸을 접는다.
 * - `pages.onHostRequest`의 `"show"`에는 칸을 열어 `attach`, `"hide"`에는 칸을 접어 `detach`로 답한다.
 */
export function BrowserColumn({
  pages,
  surface,
  open: controlledOpen,
  onOpenChange,
  widthStorage = null,
  containerWidth: providedContainerWidth,
  dividerLabel = "Resize Fleet Browser column",
}: BrowserColumnProps): ReactElement | null {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChangeRef.current?.(next);
    },
    [isControlled],
  );

  const [desiredWidth, setDesiredWidth] = useState<number>(() => readBrowserColumnWidth(widthStorage));
  const [measuredContainerWidth, setMeasuredContainerWidth] = useState<number>(0);
  const [dragging, setDragging] = useState(false);

  const splitRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ readonly pointerId: number; readonly startX: number; readonly startWidth: number } | null>(null);
  const widthRef = useRef(desiredWidth);
  widthRef.current = desiredWidth;

  // 저장소가 바뀔 때 저장된 폭을 다시 읽는다.
  useEffect(() => {
    setDesiredWidth(readBrowserColumnWidth(widthStorage));
  }, [widthStorage]);

  const effectiveContainerWidth = providedContainerWidth ?? measuredContainerWidth;
  const effectiveWidth = clampBrowserColumnWidth(desiredWidth, effectiveContainerWidth);
  const resizable = effectiveContainerWidth <= 0 || canResizeBrowserColumn(effectiveContainerWidth);
  const maxWidth = effectiveContainerWidth > 0 ? maxBrowserColumnWidth(effectiveContainerWidth) : effectiveWidth;

  const presentation = usePagePresentation(pages, surface);
  const observedAttachedRef = useRef(false);

  // 표면이 바뀌거나 칸이 닫히면 이전 붙임 관측을 비운다.
  const connectionId = surface?.connectionId ?? null;
  const surfaceId = surface?.surfaceId ?? null;
  useEffect(() => {
    if (!open || connectionId === null || surfaceId === null) {
      observedAttachedRef.current = false;
    }
  }, [open, connectionId, surfaceId]);

  // 계약 6.4 규칙 5: 런타임이 show/hide를 요청하면 칸을 열거나 접어 attach/detach로 답한다.
  useEffect(() => {
    if (pages === null || connectionId === null || surfaceId === null) return;
    const expected: PageSurface = { connectionId, surfaceId };
    return pages.onHostRequest((request) => {
      if (!samePageSurface(request.surface, expected)) return;
      if (request.action === "show") setOpen(true);
      else if (request.action === "hide") setOpen(false);
    });
  }, [pages, connectionId, surfaceId, setOpen]);

  // 계약 6.4 규칙 5: 창으로 떼어내기(`detached`)나 외부 닫힘(`attached` → `none`) 시 host를 접는다.
  useEffect(() => {
    if (!open) return;
    if (presentation === "attached") {
      observedAttachedRef.current = true;
      return;
    }
    if (presentation === "detached") {
      observedAttachedRef.current = false;
      setOpen(false);
      return;
    }
    if (presentation === "none" && observedAttachedRef.current) {
      observedAttachedRef.current = false;
      setOpen(false);
    }
  }, [open, presentation, setOpen]);

  // 부모 분할 컨테이너 폭 실측(`containerWidth`가 외부에서 주어지지 않았을 때).
  useEffect(() => {
    if (!open || providedContainerWidth !== undefined) return;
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
  }, [open, providedContainerWidth]);

  // 열려 있는 동안 host div에 PageSlot 표면을 붙이고, 접히거나 언마운트되면 detach를 호출한다.
  useEffect(() => {
    if (!open || pages === null || connectionId === null || surfaceId === null) return;
    const host = hostRef.current;
    if (host === null) return;
    const detach = pages.attach({ connectionId, surfaceId }, host);
    return () => {
      detach();
    };
  }, [open, pages, connectionId, surfaceId]);

  if (pages === null || surface === null || !open) return null;

  const commitWidth = (next: number) => {
    const clamped = clampBrowserColumnWidth(next, effectiveContainerWidth);
    widthRef.current = clamped;
    setDesiredWidth(clamped);
    writeBrowserColumnWidth(widthStorage, clamped);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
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

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    const next = clampBrowserColumnWidth(
      active.startWidth + (active.startX - event.clientX),
      effectiveContainerWidth,
    );
    widthRef.current = next;
    setDesiredWidth(next);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // ignore
    }
    writeBrowserColumnWidth(widthStorage, widthRef.current);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!resizable) return;
    const next = resizeBrowserColumnWithKeyboard(
      effectiveWidth,
      event.key,
      effectiveContainerWidth,
      event.shiftKey,
    );
    if (next === effectiveWidth) return;
    event.preventDefault();
    commitWidth(next);
  };

  return (
    <div ref={splitRef} className="browser-column-split" data-browser-column="open">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={dividerLabel}
        aria-valuenow={effectiveWidth}
        aria-valuemin={resizable ? BROWSER_COLUMN_MIN_WIDTH_PX : effectiveWidth}
        aria-valuemax={resizable ? maxWidth : effectiveWidth}
        aria-disabled={resizable ? undefined : true}
        tabIndex={resizable ? 0 : -1}
        className={`browser-column-divider${dragging ? " is-dragging" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onKeyDown={handleKeyDown}
      />
      <div
        ref={hostRef}
        className="browser-column-host"
        data-browser-surface-id={surface.surfaceId}
        style={{ width: `${effectiveWidth}px` }}
      />
    </div>
  );
}

/**
 * `App` 최상위 수평 분할에서 콘솔 본문 오른쪽에 프롭 없이 한 줄로 꽂는 호스트 컴포넌트(계약 6.4).
 * - `slots.pages === null`이거나 활성 서버가 없으면 아무것도 그리지 않고 어떤 리스너도 걸지 않는다(웹·모바일 0px).
 * - 표면 식별(`PageSurface`)은 `resolveActiveBrowserPageSurface()` 한 곳에서 활성 서버의 `connectionId`로 정한다.
 */
export function BrowserColumnHost(): ReactElement | null {
  const pages = getTransitionalSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages === null || surface === null) return null;
  return <MountedBrowserColumnHost pages={pages} surface={surface} />;
}

function MountedBrowserColumnHost({
  pages,
  surface,
}: {
  readonly pages: PageSlot;
  readonly surface: PageSurface;
}): ReactElement | null {
  const open = useBrowserColumnOpen(surface);
  const widthStorage = hasTransitionalStorage() ? getTransitionalStorage().device : null;
  const dividerLabel = getBrowserT(useConsoleLocale())("terminal.browser.resizeColumn");
  const { connectionId, surfaceId } = surface;
  const handleOpenChange = useCallback(
    (next: boolean) => {
      setBrowserColumnOpen({ connectionId, surfaceId }, next);
    },
    [connectionId, surfaceId],
  );
  return (
    <BrowserColumn
      pages={pages}
      surface={surface}
      open={open}
      onOpenChange={handleOpenChange}
      widthStorage={widthStorage}
      dividerLabel={dividerLabel}
    />
  );
}
