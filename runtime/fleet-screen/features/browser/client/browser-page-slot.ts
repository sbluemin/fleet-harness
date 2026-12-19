import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import type { BrowserScreenshotSource } from "@fleet-console/protocol/desktop/browser-chrome";
import type { PageSlot, PageSurface } from "../../../slots/index.js";
import type { BrowserEngineState, BrowserSurfaceMode } from "./browser-engine.js";

/** 서버당 기본 전역 브라우저 표면 id(계약 6.4: 표면은 스페이스가 아니라 서버의 브라우저 표면). */
export const BROWSER_DEFAULT_SURFACE_ID = "global";

export type PagePresentationState = "attached" | "detached" | "none";

const NOOP_UNSUBSCRIBE = () => undefined;

export function createBrowserPageSurface(
  connectionId: string,
  surfaceId: string = BROWSER_DEFAULT_SURFACE_ID,
): PageSurface {
  return { connectionId, surfaceId };
}

export function samePageSurface(left: PageSurface | null, right: PageSurface | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return left.connectionId === right.connectionId && left.surfaceId === right.surfaceId;
}

/**
 * `pages.presentation(surface)` 구독 훅.
 * `pages === null`이거나 `surface === null`이면 항상 `"none"`.
 */
export function usePagePresentation(
  pages: PageSlot | null,
  surface: PageSurface | null,
): PagePresentationState {
  const connectionId = surface?.connectionId ?? null;
  const surfaceId = surface?.surfaceId ?? null;

  const subscribe = useCallback(
    (listener: () => void) => {
      if (pages === null || connectionId === null || surfaceId === null) return NOOP_UNSUBSCRIBE;
      return pages.presentation({ connectionId, surfaceId }).subscribe(listener);
    },
    [pages, connectionId, surfaceId],
  );

  const getSnapshot = useCallback((): PagePresentationState => {
    if (pages === null || connectionId === null || surfaceId === null) return "none";
    return pages.presentation({ connectionId, surfaceId }).get();
  }, [pages, connectionId, surfaceId]);

  return useSyncExternalStore(subscribe, getSnapshot, () => "none");
}

/**
 * 네이티브 페이지 뷰가 포커스를 가졌을 때 화면으로 되돌려 받을 전역 단축키 목록을 `pages.setForwardedShortcuts`에 동기화한다.
 * 이전 `POST /api/v1/browser/shortcuts` 경로를 대체한다.
 */
export function usePageShortcutsSync(
  pages: PageSlot | null,
  chords: readonly string[],
): void {
  const signature = [...new Set(chords)].sort().join("\0");
  const lastSentRef = useRef<string | null>(null);

  useEffect(() => {
    if (pages === null) {
      lastSentRef.current = null;
      return;
    }
    if (lastSentRef.current === signature) return;
    lastSentRef.current = signature;
    pages.setForwardedShortcuts(signature === "" ? [] : signature.split("\0"));
  }, [pages, signature]);

  useEffect(() => {
    if (pages === null) return;
    return () => {
      lastSentRef.current = null;
      pages.setForwardedShortcuts([]);
    };
  }, [pages]);
}

// 파일명이나 이미지 내용이 같은 다른 첨부로 출처가 옮겨가지 않도록 원본 파일 수명에만 묶는다.
export type CapturedTab = BrowserScreenshotSource & { readonly connectionId: string };
const screenshotSources = new WeakMap<Blob, CapturedTab>();

export function screenshotSource(file: Blob | undefined): CapturedTab | undefined {
  return file && screenshotSources.get(file);
}

/**
 * 런타임 브라우저 크롬이 만든 스크린샷·주석 이미지를 `pages.onAttachment`로 받아 `File`로 넘긴다.
 * 이전 Objective SSE `browser:attach` 경로를 대체한다.
 */
export function usePageAttachmentReceiver(
  pages: PageSlot | null,
  surface: PageSurface | null,
  onAttach: (file: File, kind: "screenshot" | "annotation") => boolean,
): void {
  const onAttachRef = useRef(onAttach);
  onAttachRef.current = onAttach;
  const connectionId = surface?.connectionId ?? null;
  const surfaceId = surface?.surfaceId ?? null;

  useEffect(() => {
    if (pages === null) return;
    return pages.onAttachment((attachment) => {
      if (
        connectionId !== null &&
        surfaceId !== null &&
        (attachment.surface.connectionId !== connectionId || attachment.surface.surfaceId !== surfaceId)
      ) {
        return false;
      }
      const type = attachment.image.type || "image/png";
      const file = new File(
        [attachment.image],
        `fleet-browser-${attachment.kind}-${Date.now()}.png`,
        { type },
      );
      if (attachment.kind === "screenshot" && attachment.source && connectionId && surfaceId === BROWSER_DEFAULT_SURFACE_ID) {
        screenshotSources.set(file, { ...attachment.source, connectionId });
      }
      return onAttachRef.current(file, attachment.kind);
    });
  }, [pages, connectionId, surfaceId]);
}

/** 사령관 전환 시 해당 서버 표면의 브라우저 스페이스를 고른다(닫혀 있거나 분리 창이어도 호출 가능). */
export function selectBrowserSpaceForSurface(
  pages: PageSlot | null,
  surface: PageSurface | null,
  spaceId: string,
): void {
  if (pages === null || surface === null || !spaceId.trim()) return;
  pages.selectSpace(surface, spaceId);
}

/**
 * 비네이티브 표현 보존 판정: `pages === null`(웹)이면 엔진 응답과 무관하게 항상 `"viewer"`다.
 */
export function resolveBrowserSurfaceMode(
  pages: PageSlot | null,
  serverKind: "home" | "remote",
  engine: BrowserEngineState,
): BrowserSurfaceMode {
  if (pages === null) return "viewer";
  if (engine !== null) return engine.surfaceMode;
  return serverKind === "home" ? "native" : "viewer";
}

export type BrowserSurfaceTriggerOutcome = "opened" | "closed" | "focused" | "unavailable";

/**
 * 지구본의 브라우저 열기/닫기/포커스 동작을 `PageSlot` 상태에 맞게 분기한다.
 * - `pages === null`: `"unavailable"` (비네이티브 화면에서는 열기 동작 없음)
 * - `presentation === "detached"`: `pages.focusWindow(surface)` (분리 창 포커스; 옛 셸 호환에서는 pane 닫기/원격 토글)
 * - `presentation === "attached"`: 칸 접기(`closeColumn`)
 * - `presentation === "none"`: 칸 열기(`openColumn`) → `BrowserColumn`이 `pages.attach(surface, host)` 호출
 */
export function triggerBrowserSurfaceAction(
  pages: PageSlot | null,
  surface: PageSurface | null,
  handlers: {
    readonly openColumn: () => void;
    readonly closeColumn: () => void;
  },
): BrowserSurfaceTriggerOutcome {
  if (pages === null || surface === null) return "unavailable";
  const current = pages.presentation(surface).get();
  if (current === "detached") {
    pages.focusWindow(surface);
    return "focused";
  }
  if (current === "attached") {
    handlers.closeColumn();
    return "closed";
  }
  handlers.openColumn();
  return "opened";
}
