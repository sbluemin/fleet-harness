import type { ReactNode } from "react";
import { registerConnectionSwitchReset } from "../../runtime/store-classification.js";

export type UnifiedViewerContext = "chat-file" | "evidence" | "shared-folder" | "attachment";

export type UnifiedViewerItem =
  | {
    readonly id: string;
    readonly kind: "image";
    readonly title: string;
    readonly subtitle?: string;
    readonly path?: string;
    readonly src: string;
    readonly thumbSrc?: string;
    readonly downloadUrl?: string;
    readonly width?: number;
    readonly height?: number;
    readonly bytes?: number;
    readonly capturedAt?: number;
    readonly note?: string;
    readonly badge?: string;
    readonly groupLabel?: string;
  }
  | {
    readonly id: string;
    readonly kind: "text";
    readonly title: string;
    readonly subtitle?: string;
    readonly path?: string;
    readonly text?: string;
    readonly fetchUrl?: string;
    readonly line?: number;
    readonly column?: number;
    readonly downloadUrl?: string;
    readonly bytes?: number;
    readonly capturedAt?: number;
    readonly note?: string;
    readonly badge?: string;
    readonly groupLabel?: string;
    readonly renderMode?: "code" | "markdown" | "plain";
    readonly renderContent?: () => ReactNode;
  }
  | {
    readonly id: string;
    readonly kind: "external";
    readonly title: string;
    readonly subtitle?: string;
    readonly url?: string;
    readonly badge?: string;
    readonly note?: string;
    readonly groupLabel?: string;
    readonly renderBody?: () => ReactNode;
  }
  | {
    readonly id: string;
    readonly kind: "error";
    readonly title: string;
    readonly path?: string;
    readonly message: string;
    readonly badge?: string;
    readonly groupLabel?: string;
  };

export interface UnifiedViewerState {
  readonly context: UnifiedViewerContext;
  readonly heading?: string;
  readonly items: readonly UnifiedViewerItem[];
  readonly activeIndex: number;
  readonly opener: HTMLElement | null;
  readonly onSelect?: (item: UnifiedViewerItem, index: number) => void;
  readonly onClose?: (lastItem: UnifiedViewerItem | null, lastIndex: number) => void;
  /** Live source updater (e.g. objective board/shared folder updates while viewer is open). */
  readonly sourceId?: string;
}

export interface OpenUnifiedViewerRequest {
  readonly context: UnifiedViewerContext;
  readonly heading?: string;
  readonly items: readonly UnifiedViewerItem[];
  readonly activeIndex?: number;
  readonly opener?: HTMLElement | null;
  readonly onSelect?: (item: UnifiedViewerItem, index: number) => void;
  readonly onClose?: (lastItem: UnifiedViewerItem | null, lastIndex: number) => void;
  readonly sourceId?: string;
}

let state: UnifiedViewerState | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(index, length - 1));
}

export function subscribeUnifiedViewer(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getUnifiedViewerState(): UnifiedViewerState | null {
  return state;
}

export function openUnifiedViewer(request: OpenUnifiedViewerRequest): void {
  const activeIndex = clampIndex(request.activeIndex ?? 0, request.items.length);
  const opener = request.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  state = {
    context: request.context,
    ...(request.heading !== undefined ? { heading: request.heading } : {}),
    items: request.items,
    activeIndex,
    opener,
    ...(request.onSelect ? { onSelect: request.onSelect } : {}),
    ...(request.onClose ? { onClose: request.onClose } : {}),
    ...(request.sourceId !== undefined ? { sourceId: request.sourceId } : {}),
  };
  emit();
}

export function updateUnifiedViewerItems(items: readonly UnifiedViewerItem[], activeIndex?: number): void {
  if (!state) return;
  const nextIndex = clampIndex(activeIndex ?? state.activeIndex, items.length);
  state = { ...state, items, activeIndex: nextIndex };
  emit();
}

export function selectUnifiedViewerIndex(index: number): void {
  if (!state || state.items.length === 0) return;
  const nextIndex = clampIndex(index, state.items.length);
  if (nextIndex === state.activeIndex) return;
  const nextItem = state.items[nextIndex]!;
  state = { ...state, activeIndex: nextIndex };
  emit();
  state.onSelect?.(nextItem, nextIndex);
}

export function closeUnifiedViewer(): void {
  if (!state) return;
  const current = state;
  const lastItem = current.items[current.activeIndex] ?? null;
  state = null;
  emit();
  current.onClose?.(lastItem, current.activeIndex);
  if (current.opener?.isConnected && current.opener.getClientRects().length > 0 && !current.opener.closest("[hidden], [inert]")) {
    current.opener.focus({ preventScroll: true });
  }
}

export function resetUnifiedViewer(): void {
  if (!state) return;
  state = null;
  emit();
}

registerConnectionSwitchReset("core:unified-media-viewer", resetUnifiedViewer);
