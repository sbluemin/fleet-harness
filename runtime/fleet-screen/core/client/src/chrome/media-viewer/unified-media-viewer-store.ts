import type { ConsoleLocale } from "@fleet-console/i18n";
import { useCallback, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";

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
  /** 창 전체를 덮지 않고 이 자리에 선다. 나머지 화면은 그대로 눌린다. */
  readonly seat?: HTMLElement | null;
  readonly onSelect?: (item: UnifiedViewerItem, index: number) => void;
  readonly onClose?: (lastItem: UnifiedViewerItem | null, lastIndex: number) => void;
  /** Mounted only for this session; owns live subscriptions and server requests. */
  readonly renderSource?: (language: ConsoleLocale) => ReactNode;
  readonly sourceId?: string;
}

export interface OpenUnifiedViewerRequest extends Omit<UnifiedViewerState, "activeIndex" | "opener" | "seat"> {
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

/** 결과를 제자리에서 보이는 화면. `root` 안에서 연 것만 받는다. */
interface ViewerSeat { readonly root: HTMLElement; readonly element: HTMLElement }
const seats = new Set<ViewerSeat>();
/** 마지막으로 누른 곳. macOS와 자판으로 연 것은 초점이, 마우스로 연 것은 이것이 어디서 열었는지 안다. */
let pressed: Element | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", ({ target }) => { pressed = target instanceof Element ? target : null; }, true);
  document.addEventListener("keydown", () => { pressed = null; }, true);
}

function seatOf(opener: HTMLElement | null): HTMLElement | null {
  const from = [pressed, opener, document.activeElement].filter((element): element is Element => element?.isConnected === true);
  for (const element of from) {
    // 플로우 팝업은 두 칸과 같은 문서에 있다. 가장 안쪽의 자리가 받는다.
    const found = [...seats].filter(({ root }) => root.contains(element)).sort((a, b) => a.root.contains(b.root) ? 1 : -1)[0];
    if (found) return found.element;
  }
  return null;
}

/** `root` 안에서 연 결과를 이 자리에 세운다. */
export function useViewerSeat(root: HTMLElement | null): { readonly viewing: boolean; readonly seatRef: (element: HTMLElement | null) => (() => void) | undefined } {
  const slot = useMemo<{ seat: ViewerSeat | null }>(() => ({ seat: null }), []);
  const seatRef = useCallback((element: HTMLElement | null) => {
    if (!element || !root) return undefined;
    const seat = { root, element };
    slot.seat = seat;
    seats.add(seat);
    return () => {
      seats.delete(seat);
      slot.seat = null;
    };
  }, [root, slot]);
  const read = (): boolean => state !== null && state.seat != null && state.seat === slot.seat?.element;
  const viewing = useSyncExternalStore(subscribeUnifiedViewer, read, () => false);
  useEffect(() => () => { if (state?.seat && !state.seat.isConnected) resetUnifiedViewer(); }, []);
  return { viewing, seatRef };
}

export function openUnifiedViewer(request: OpenUnifiedViewerRequest): void {
  const activeIndex = clampIndex(request.activeIndex ?? 0, request.items.length);
  const previous = state;
  const opener = request.opener ?? previous?.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  // 표시를 그리는 그림은 창 전체를 쓴다. 칸 안에 두면 옆의 단추로 칸을 닫을 때 저장하지 않은 표시가 확인 없이 사라진다.
  const editable = request.items.some((item) => item.kind === "image" && item.edit !== undefined);
  const seat = editable ? null : previous?.seat?.isConnected && previous.seat.contains(document.activeElement) ? previous.seat : seatOf(opener);
  state = { ...request, activeIndex, opener, seat };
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

/** `inWindow`면 창 전체를 덮은 것만 걷는다. 켜 둔 옆 칸에서 보는 결과는 남는다. */
export function resetUnifiedViewer(inWindow = false): void {
  if (!state || (inWindow && state.seat)) return;
  state = null;
  emit();
}
