import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ReactNode } from "react";
import { registerConnectionSwitchReset } from "../../runtime/store-classification.js";

export type UnifiedViewerContext =
  | "chat-file"
  | "evidence"
  | "shared-folder"
  | "attachment"
  | "composer-attachment"
  | "chat-attachment";

export interface UnifiedViewerEditorHandle {
  /** Return true when the editor consumed the key event (e.g., menu close, text cancel, undo/redo). */
  readonly handleKeyDown?: (event: KeyboardEvent) => boolean;
}

export interface UnifiedViewerImageEditorContext {
  readonly item: Extract<UnifiedViewerItem, { readonly kind: "image" }>;
  readonly language: ConsoleLocale;
  readonly dirty: boolean;
  readonly setDirty: (dirty: boolean) => void;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly exitEdit: () => void;
  readonly requestExitEdit: () => void;
  readonly registerHandle: (handle: UnifiedViewerEditorHandle | null) => void;
}

export interface UnifiedViewerImageEdit {
  readonly label: string;
  readonly buttonText?: string;
  readonly disabled?: boolean;
  readonly confirm: {
    readonly message: string;
    readonly discardLabel: string;
    readonly keepLabel: string;
  };
  readonly renderEditor: (context: UnifiedViewerImageEditorContext) => ReactNode;
}

export type UnifiedViewerItem =
  | {
    readonly id: string;
    readonly kind: "image";
    readonly title: string;
    readonly subtitle?: string;
    readonly path?: string;
    readonly src: string;
    readonly thumbSrc?: string;
    readonly recording?: true;
    readonly downloadUrl?: string;
    readonly downloadName?: string;
    readonly width?: number;
    readonly height?: number;
    readonly bytes?: number;
    readonly capturedAt?: number;
    readonly note?: string;
    readonly badge?: string;
    readonly groupLabel?: string;
    readonly onError?: () => void;
    readonly action?: ReactNode;
    readonly edit?: UnifiedViewerImageEdit;
  }
  | {
    readonly id: string;
    readonly kind: "video";
    readonly title: string;
    readonly subtitle?: string;
    readonly path?: string;
    readonly src: string;
    readonly downloadUrl?: string;
    readonly downloadName?: string;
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
    readonly downloadName?: string;
    readonly bytes?: number;
    readonly capturedAt?: number;
    readonly note?: string;
    readonly badge?: string;
    readonly groupLabel?: string;
    readonly renderMode?: "code" | "markdown" | "plain";
    /** 읽어 온 원문을 `onText` 로 알리면 머리의 「복사」가 그 글을 복사한다. */
    readonly renderContent?: (onText: (text: string) => void) => ReactNode;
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
    readonly downloadUrl?: string;
    readonly downloadName?: string;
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
  /** Mounted only for this session; owns live subscriptions and server requests. */
  readonly renderSource?: (language: ConsoleLocale) => ReactNode;
  readonly sourceId?: string;
}

export interface OpenUnifiedViewerRequest extends Omit<UnifiedViewerState, "activeIndex" | "opener"> {
  readonly activeIndex?: number;
  readonly opener?: HTMLElement | null;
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
  const previous = state;
  const opener = request.opener ?? previous?.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  state = { ...request, activeIndex, opener };
  previous?.onClose?.(previous.items[previous.activeIndex] ?? null, previous.activeIndex);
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
  const { onSelect } = state;
  state = { ...state, activeIndex: nextIndex };
  emit();
  onSelect?.(nextItem, nextIndex);
}

export function closeUnifiedViewer(): void {
  if (!state) return;
  const current = state;
  const lastItem = current.items[current.activeIndex] ?? null;
  state = null;
  emit();
  current.onClose?.(lastItem, current.activeIndex);
}

export function resetUnifiedViewer(): void {
  if (!state) return;
  state = null;
  emit();
}

registerConnectionSwitchReset("core:unified-media-viewer", resetUnifiedViewer);
