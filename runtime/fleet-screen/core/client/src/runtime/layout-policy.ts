import type { ShellSlot, SlotValue } from "../../../../slots/index.js";

export type LayoutPolicy = NonNullable<ShellSlot["layout"]>;
export type ResolvedViewMode = "mobile" | "desktop";

export interface ViewModeSnapshot {
  readonly viewportNarrow: boolean;
  readonly effective: ResolvedViewMode;
}

export interface LayoutPolicyStore extends SlotValue<ViewModeSnapshot> {
  readonly policy: LayoutPolicy;
  dispose(): void;
  /** 테스트 전용: 뷰포트 폭 입력을 덮어쓴다(고정 정책 `"wide"`/`"compact"`는 그대로 유지). */
  __setViewportNarrowForTests(viewportNarrow: boolean): void;
}

export const NARROW_VIEWPORT_QUERY = "(max-width: 767px)";
export const WIDE_VIEWPORT_QUERY = "(min-width: 832px)";

export function resolveEffectiveViewMode(policy: LayoutPolicy, viewportNarrow: boolean): ResolvedViewMode {
  if (policy === "wide") return "desktop";
  if (policy === "compact") return "mobile";
  return viewportNarrow ? "mobile" : "desktop";
}

export function createLayoutPolicyStore(
  policy: LayoutPolicy,
  matchMediaFn: ((query: string) => MediaQueryList) | null = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia.bind(window)
    : null,
): LayoutPolicyStore {
  const listeners = new Set<() => void>();
  let snapshot: ViewModeSnapshot = {
    viewportNarrow: false,
    effective: resolveEffectiveViewMode(policy, false),
  };

  const setNarrow = (viewportNarrow: boolean): void => {
    const effective = resolveEffectiveViewMode(policy, viewportNarrow);
    if (snapshot.viewportNarrow === viewportNarrow && snapshot.effective === effective) return;
    snapshot = { viewportNarrow, effective };
    for (const listener of listeners) listener();
  };

  let narrowQuery: MediaQueryList | null = null;
  let wideQuery: MediaQueryList | null = null;

  const updateFromQueries = (): void => {
    if (narrowQuery?.matches) setNarrow(true);
    else if (wideQuery?.matches) setNarrow(false);
  };

  if (policy === "auto" && matchMediaFn !== null) {
    narrowQuery = matchMediaFn(NARROW_VIEWPORT_QUERY);
    wideQuery = matchMediaFn(WIDE_VIEWPORT_QUERY);
    updateFromQueries();
    narrowQuery.addEventListener("change", updateFromQueries);
    wideQuery.addEventListener("change", updateFromQueries);
  }

  return {
    policy,
    get: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose(): void {
      narrowQuery?.removeEventListener("change", updateFromQueries);
      wideQuery?.removeEventListener("change", updateFromQueries);
      narrowQuery = null;
      wideQuery = null;
      listeners.clear();
    },
    __setViewportNarrowForTests(viewportNarrow: boolean): void {
      setNarrow(viewportNarrow);
    },
  };
}
