// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { openFlowMotion, startFlowMotion } from "../core/client/src/app/companion-flow-motion.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it.each(["shown", "refused", "never shown"])("clears the copies once the real screen beneath them is %s", async (outcome) => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 80));
  // jsdom has no animations. `ready` stands for the moment the compositor has put the real screen up.
  const signals: { show: () => void; refuse: (reason: Error) => void }[] = [];
  const clocks: { onfinish: (() => void) | null }[] = [];
  const animate = vi.fn(() => {
    const animation = { currentTime: 0, cancel: vi.fn(), updatePlaybackRate: vi.fn(), onfinish: null, ready: new Promise<void>((show, refuse) => { signals.push({ show, refuse }); }) };
    clocks.push(animation);
    return animation;
  });
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  document.body.innerHTML = `
    <div class="companion-chat-shell">
      <div id="chat"></div>
      <div id="flow"><article data-command-board-card="a"></article><article data-command-board-card="b"></article></div>
      <button id="admiral"></button><div id="air"></div>
    </div>`;
  const part = (id: string) => document.getElementById(id)!;
  const ended = vi.fn();
  const motion = startFlowMotion(
    { shell: document.querySelector<HTMLElement>(".companion-chat-shell")!, chat: part("chat"), flow: part("flow"), admiral: part("admiral"), air: part("air") },
    "flow", { pieces: [], admiral: null }, true, ended,
  );
  const copies = () => ([...part("air").children] as HTMLElement[]).map(({ style }) => style.opacity);
  expect(copies()).toEqual(["1", "1"]);
  const clock = clocks[0]!;

  // Turning around while the real screen is still coming up keeps the copies: they are what is seen on the way back.
  clock.onfinish!();
  motion.turn();
  signals.at(-1)!.show();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(copies()).toEqual(["1", "1"]);
  motion.turn();

  clock.onfinish!();
  await vi.advanceTimersByTimeAsync(900);
  expect(copies()).toEqual(["1", "1"]);
  expect(ended).not.toHaveBeenCalled();
  if (outcome === "shown") signals.at(-1)!.show();
  if (outcome === "refused") signals.at(-1)!.refuse(new Error("cancelled"));
  await vi.advanceTimersByTimeAsync(outcome === "never shown" ? 200 : 50);
  expect(copies()).toEqual([]);
  expect(ended).toHaveBeenCalledExactlyOnceWith("flow");
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
});

it("deals the cards once the Admiral has left, and without it when it never leaves", async () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 80));
  const animate = vi.fn(() => ({ currentTime: 0, cancel: vi.fn(), updatePlaybackRate: vi.fn(), onfinish: null }));
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  const open = (state: string) => {
    document.body.innerHTML = `
      <div class="companion-chat-shell" ${state}>
        <div id="chat"></div>
        <div id="flow"><article data-command-board-card="a"></article>
          <div class="command-board-done-more"><p class="commodore-objective-panel-section-head"></p></div></div>
        <button id="admiral"></button><div id="air"></div>
      </div>`;
    const part = (id: string) => document.getElementById(id)!;
    const shell = document.querySelector<HTMLElement>(".companion-chat-shell")!;
    const motion = openFlowMotion({ shell, chat: part("chat"), flow: part("flow"), admiral: part("admiral"), air: part("air") }, () => undefined);
    return { shell, motion, dealt: () => part("air").children.length };
  };

  const late = open("data-hop-opening");
  await vi.advanceTimersByTimeAsync(1_500);
  expect(late.dealt()).toBe(0);
  expect(late.shell.dataset.flowMoving).toBe("wait");
  late.shell.dataset.hopFlying = "true";
  await vi.advanceTimersByTimeAsync(300);
  // The row that shows more finished goals travels with the cards.
  expect(late.dealt()).toBe(2);
  late.motion.stop();

  // The companion keeps waiting for an Admiral that cannot be drawn. The board does not.
  const stuck = open("data-hop-opening");
  await vi.advanceTimersByTimeAsync(2_100);
  expect(stuck.dealt()).toBe(2);
  stuck.motion.stop();

  // A flight that is called off must not leave the board empty.
  const calledOff = open("data-hop-opening");
  await vi.advanceTimersByTimeAsync(100);
  delete calledOff.shell.dataset.hopOpening;
  await vi.advanceTimersByTimeAsync(0);
  expect(calledOff.dealt()).toBe(2);
  calledOff.motion.stop();

  const without = open("");
  await vi.advanceTimersByTimeAsync(100);
  expect(without.dealt()).toBe(2);
  without.motion.stop();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
});
