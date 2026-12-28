// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CompanionChatSeats, flyChatSeat } from "../core/client/src/app/companion-chat-seat.js";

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
  const shellRef = { current: shell };
  const open = () => {
    const root = createRoot(shell.appendChild(document.createElement("div")));
    act(() => root.render(
      <StrictMode>
        <CompanionChatSeats shellRef={shellRef} admiralFace={{ state: "idle" }} />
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
