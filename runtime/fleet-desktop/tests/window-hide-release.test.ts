import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWindowVisibility, HIDE_RELEASE_MS } from "../src/window-hide-release.js";

const ORIGINAL = { x: 100, y: 50, width: 3200, height: 1303 };

function fakeBase() {
  const state = { bounds: { ...ORIGINAL }, visible: true, viewVisible: true, blank: false, opacity: 1, ignoresMouse: false, minimum: [900, 560] };
  const smallest: number[] = [];
  const base = {
    on: vi.fn(),
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isMinimized: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    getBounds: () => ({ ...state.bounds }),
    getContentBounds: () => ({ ...state.bounds }),
    getNormalBounds: () => ({ ...state.bounds }),
    getMinimumSize: () => state.minimum,
    setBounds: (bounds: typeof ORIGINAL) => { state.bounds = { ...bounds }; smallest.push(bounds.width); },
    setMinimumSize: (width: number, height: number) => { state.minimum = [width, height]; },
    setIgnoreMouseEvents: (ignore: boolean) => { state.ignoresMouse = ignore; },
    setOpacity: (opacity: number) => { state.opacity = opacity; },
    show: () => { state.visible = true; },
    showInactive: () => { state.visible = true; },
    hide: () => { state.visible = false; },
  };
  const view = { setVisible: (visible: boolean) => { state.viewVisible = visible; } };
  const setBlank = async (blank: boolean) => { state.blank = blank; };
  return { base, view, state, smallest, setBlank };
}

describe("hidden window buffer release", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("reports the original window while it shrinks, then hides at the original size", async () => {
    const { base, view, state, smallest, setBlank } = fakeBase();
    const shell = createWindowVisibility(base as never, { view, displayBounds: (bounds) => bounds, setBlank, painted: async () => undefined });
    const seen: boolean[] = [];
    shell.onVisibilityChange((visible) => seen.push(visible));

    shell.hide();
    expect(seen).toEqual([false]);
    expect(shell.isVisible()).toBe(false);
    // 뷰를 가리면 더 그리지 않으므로 빈 화면이 그려진 뒤에 가린다.
    expect(state).toMatchObject({ blank: true, viewVisible: true, opacity: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.viewVisible).toBe(false);
    expect(state.bounds.width).toBeLessThan(900);
    expect(shell.getBounds()).toEqual(ORIGINAL);
    expect(shell.getNormalBounds()).toEqual(ORIGINAL);

    await vi.advanceTimersByTimeAsync(HIDE_RELEASE_MS);
    expect(Math.min(...smallest)).toBeLessThan(900);
    expect(state).toEqual({ bounds: ORIGINAL, visible: false, viewVisible: false, blank: false, opacity: 1, ignoresMouse: false, minimum: [900, 560] });

    shell.show();
    await vi.advanceTimersByTimeAsync(HIDE_RELEASE_MS);
    expect(seen).toEqual([false, true]);
    expect(state).toMatchObject({ bounds: ORIGINAL, visible: true, viewVisible: true, opacity: 1 });
  });

  it("returns to a usable window when it is shown before the hide finishes", async () => {
    const { base, view, state } = fakeBase();
    // 렌더러가 끝내 답하지 않아도 창은 숨고 돌아온다.
    const silent = () => new Promise(() => undefined);
    const shell = createWindowVisibility(base as never, { view, displayBounds: (bounds) => bounds, setBlank: silent, painted: silent });
    const seen: boolean[] = [];
    shell.onVisibilityChange((visible) => seen.push(visible));

    shell.hide();
    await vi.advanceTimersByTimeAsync(HIDE_RELEASE_MS / 2);
    shell.show();
    await vi.advanceTimersByTimeAsync(HIDE_RELEASE_MS * 2);

    expect(seen).toEqual([false, true]);
    expect(shell.isVisible()).toBe(true);
    expect(state).toEqual({ bounds: ORIGINAL, visible: true, viewVisible: true, blank: false, opacity: 1, ignoresMouse: false, minimum: [900, 560] });
  });
});
