// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { startFlowMotion } from "../core/client/src/app/companion-flow-motion.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("keeps cards that already landed in sight when the way back starts before all are dealt", () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 80));
  // jsdom has no animations. Only what stays after they end is checked here.
  const animate = vi.fn(() => ({ currentTime: 0, cancel: vi.fn(), updatePlaybackRate: vi.fn(), onfinish: null }));
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  document.body.innerHTML = `
    <div class="companion-chat-shell">
      <div id="chat"></div>
      <div id="flow"><article data-command-board-card="a"></article><article data-command-board-card="b"></article></div>
      <button id="admiral"></button><div id="air"></div>
    </div>`;
  const part = (id: string) => document.getElementById(id)!;
  const motion = startFlowMotion(
    { shell: document.querySelector<HTMLElement>(".companion-chat-shell")!, chat: part("chat"), flow: part("flow"), admiral: part("admiral"), air: part("air") },
    "flow", { pieces: [], admiral: null }, false, () => undefined,
  );
  vi.advanceTimersByTime(400);
  const copies = [...part("air").children] as HTMLElement[];
  expect(copies).toHaveLength(2);
  // Once a card has landed its copy steps aside for the real one.
  expect(copies.map(({ style }) => style.opacity)).toEqual(["", ""]);
  // Going back hides the real cards at once, so the copies stand in for all of them.
  motion.turn();
  expect(copies.map(({ style }) => style.opacity)).toEqual(["1", "1"]);
  motion.turn();
  expect(copies.map(({ style }) => style.opacity)).toEqual(["", ""]);
  motion.stop();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
});
