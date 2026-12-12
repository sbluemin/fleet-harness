import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import type { PageSlot, PageSurface } from "../../../slots/index.js";
import { ColumnSplitDivider, useColumnSplitWidth } from "../../../core/client/src/chrome/pane/column-split-divider.js";
import type { KeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";
import { useOptionalScreenSlots, useOptionalScreenStorage } from "../../../core/client/src/runtime/screen-context.js";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { BROWSER_COLUMN_WIDTH_SPEC } from "./browser-pane-width.js";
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

  const splitRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  const split = useColumnSplitWidth({
    spec: BROWSER_COLUMN_WIDTH_SPEC,
    widthStorage,
    containerWidth: providedContainerWidth,
    active: open,
    allowTemporaryExpand: true,
    splitRef,
  });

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

  return (
    <div ref={splitRef} className="browser-column-split" data-browser-column="open">
      <ColumnSplitDivider
        label={dividerLabel}
        split={split}
        className="browser-column-divider"
      />
      <div
        ref={hostRef}
        className="browser-column-host"
        data-browser-surface-id={surface.surfaceId}
        style={{ width: `${split.effectiveWidth}px` }}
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
  const pages = useOptionalScreenSlots()?.pages ?? null;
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
  const widthStorage = useOptionalScreenStorage()?.device ?? null;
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
