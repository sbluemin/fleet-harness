// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CompanionChatHop, flyChatSeat } from "../core/client/src/app/companion-chat-hop.js";

vi.mock("../features/admiral/client/admiral-avatar.js", () => ({
  AdmiralAvatar: () => <div className="admiral-avatar" data-star-renderer="fallback" />,
}));

afterEach(() => {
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
    return () => act(() => root.unmount());
  };
  const fly = () => flyChatSeat(shell, { to: "corner", durationMs: 1, onLeft: () => undefined, onLanded: () => undefined });
  return { open, fly };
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
