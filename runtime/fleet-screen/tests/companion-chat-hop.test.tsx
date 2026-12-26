// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CompanionChatHop, flyChatSeat } from "../core/client/src/app/companion-chat-hop.js";

vi.mock("../features/admiral/client/admiral-avatar.js", () => ({
  AdmiralAvatar: () => <div className="admiral-avatar" data-star-renderer="fallback" />,
}));

/** Layers a test leaves open. One still waiting for its Admiral to be drawn would keep polling after the page is gone. */
const openLayers = new Set<() => void>();

afterEach(() => {
  for (const close of openLayers) close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** The window's shell outlives the flight layer: closing the companion's chat takes only the layer down. */
function setShell() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 58, 58));
  document.body.innerHTML = '<div id="shell"><div class="companion-flow-admiral"><i class="admiral-avatar"></i></div><i data-testid="admiral-header-avatar"></i></div>';
  const shell = document.querySelector<HTMLElement>("#shell")!;
  const open = () => {
    const root = createRoot(shell.appendChild(document.createElement("div")));
    act(() => root.render(
      <StrictMode>
        <CompanionChatHop shellRef={{ current: shell }} request={{ phase: "idle", seq: 0, anchor: null }} admiralFace={{ state: "idle" }} />
      </StrictMode>,
    ));
    const close = () => {
      openLayers.delete(close);
      act(() => root.unmount());
    };
    openLayers.add(close);
    return close;
  };
  const fly = () => flyChatSeat(shell, { to: "corner", durationMs: 1, onLeft: () => undefined, onLanded: () => undefined });
  return { shell, open, fly };
}

it("still flies between the chat and Flow each time the window is closed and opened again", () => {
  const { open, fly } = setShell();
  for (let i = 0; i < 3; i += 1) {
    const close = open();
    expect(fly()).toBe(true);
    close();
    expect(fly()).toBe(false);
  }
});

it("keeps the newer flight layer when the older one is taken down after it", () => {
  const { open, fly } = setShell();
  const closeOlder = open();
  open();
  closeOlder();
  expect(fly()).toBe(true);
});

it("waits at the place it leaves from, not where the flight before it ended", async () => {
  const { shell } = setShell();
  shell.querySelector<HTMLElement>('[data-testid="admiral-header-avatar"]')!.dataset.starRenderer = "fallback";
  const root = createRoot(shell.appendChild(document.createElement("div")));
  const shellRef = { current: shell };
  const drawn = vi.fn();
  const landed = vi.fn();
  const gone = vi.fn();
  // The two Admirals live in different windows. Frames drawn here say nothing about what is on the screen yet.
  let presentedNow = () => undefined as void;
  vi.stubGlobal("PerformanceObserver", class {
    static supportedEntryTypes = ["element"];
    constructor(callback: (list: { getEntries(): unknown[] }) => void) {
      presentedNow = () => callback({ getEntries: () => [...shell.querySelectorAll("[elementtiming]")].map((element) => ({ element })) });
    }
    observe() {}
    disconnect() {}
  });
  // The desktop Admiral is still getting back on its feet. Two Admirals in different poses must not share the spot.
  let stand = () => undefined as void;
  const leaving = vi.fn(() => new Promise<void>((resolve) => { stand = resolve; }));
  const show = (phase: "idle" | "open" | "close", seq: number, x: number) => act(() => root.render(
    <CompanionChatHop shellRef={shellRef} request={{ phase, seq, anchor: { x, y: 300, actorSize: 58 } }} admiralFace={{ state: "idle" }} acrossWindows onLeaving={leaving} onDrawn={drawn} onLanded={landed} onGone={gone} />,
  ));
  show("open", 1, 900);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(shell.querySelector<HTMLElement>(".companion-chat-hop-actor")!.dataset.waitingPaint).toBe("true");
  stand();
  await vi.waitFor(() => expect(shell.querySelector("[elementtiming]")).not.toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(drawn).not.toHaveBeenCalled();
  presentedNow();
  await vi.waitFor(() => expect(drawn).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(landed).toHaveBeenCalled(), { timeout: 3_000 });
  show("idle", 1, 900);
  // Closing leaves from the seat only once the flight that brought the Admiral there has been put away.
  await vi.waitFor(() => expect(shell.querySelector<HTMLElement>(".companion-chat-hop-layer")!.style.visibility).toBe("hidden"));
  show("close", 2, 900);
  // Nothing reports this one. Closing still finishes.
  await vi.waitFor(() => expect(shell.querySelector("[elementtiming]")).not.toBeNull());
  expect(gone).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(gone).toHaveBeenCalled(), { timeout: 3_000 });
  expect(shell.querySelector("[elementtiming]")).toBeNull();
  show("idle", 2, 900);
  // The window is narrower now. With the last flight's offset left on, the Admiral would wait off the screen and never be drawn.
  show("open", 3, 200);
  const { left, transform } = shell.querySelector<HTMLElement>(".companion-chat-hop-actor")!.style;
  expect(Number.parseFloat(left) + 56).toBeCloseTo(200, 0);
  expect(Number(/translate\(([-\d.]+)px/.exec(transform)?.[1] ?? 0)).toBeCloseTo(0, 1);
  act(() => root.unmount());
});
